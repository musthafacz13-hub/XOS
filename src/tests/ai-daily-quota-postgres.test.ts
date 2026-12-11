import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  clearAuthVerificationCacheForTests,
  handleAssistantRequest,
  handleAssistantStreamRequest,
  handleSpeakRequest,
  handleTranscribeRequest
} from '../../api/_lib/aiHandler.js';
import {
  enforceAiRateLimit,
  resetAiRateLimitBucketsForTests
} from '../../api/_lib/httpSecurity.js';

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

async function bootstrapQuotaPostgres(): Promise<PGlite> {
  const db = new PGlite();

  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN;
      END IF;
    END $$;

    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

    CREATE TABLE IF NOT EXISTS auth.users (
      id UUID PRIMARY KEY,
      email TEXT
    );

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS UUID
    LANGUAGE sql
    STABLE
    AS $$
      SELECT NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    INSERT INTO auth.users (id, email) VALUES
      ('${USER_A}', 'usera@ovelis.test'),
      ('${USER_B}', 'userb@ovelis.test');
  `);

  const migrationSql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261210_ai_daily_quota.sql'),
    'utf8'
  );
  await db.exec(migrationSql);
  return db;
}

async function asRoleUser<T>(
  db: PGlite,
  role: 'anon' | 'authenticated',
  userId: string | null,
  fn: () => Promise<T>
): Promise<T> {
  await db.exec('BEGIN');
  try {
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId || '']);
    await db.exec(`SET LOCAL ROLE ${role}`);
    const result = await fn();
    await db.exec('COMMIT');
    return result;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

test('AI Daily Quota PostgreSQL RLS & Atomic SECURITY DEFINER RPC Suite', async (t) => {
  const db = await bootstrapQuotaPostgres();

  await t.test('Enforces 100 requests/day per auth.uid(), blocks #101, and isolates users', async () => {
    const endpoints = ['assistant', 'transcribe', 'speak'] as const;
    for (let i = 1; i <= 100; i++) {
      const ep = endpoints[(i - 1) % endpoints.length];
      const res = await asRoleUser(db, 'authenticated', USER_A, () =>
        db.query<{
          allowed: boolean;
          used_count: number;
          remaining_count: number;
          daily_limit: number;
        }>('SELECT * FROM public.xos_consume_ai_daily_quota($1)', [ep])
      );
      assert.strictEqual(res.rows[0]?.allowed, true, `Request #${i} should be allowed`);
      assert.strictEqual(res.rows[0]?.used_count, i);
      assert.strictEqual(res.rows[0]?.remaining_count, 100 - i);
      assert.strictEqual(res.rows[0]?.daily_limit, 100);
    }

    const overLimit = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{
        allowed: boolean;
        used_count: number;
        remaining_count: number;
        daily_limit: number;
      }>('SELECT * FROM public.xos_consume_ai_daily_quota($1)', ['assistant'])
    );
    assert.strictEqual(overLimit.rows[0]?.allowed, false);
    assert.strictEqual(overLimit.rows[0]?.used_count, 100);
    assert.strictEqual(overLimit.rows[0]?.remaining_count, 0);
    assert.strictEqual(overLimit.rows[0]?.daily_limit, 100);

    // USER_B maintains an independent 100/day quota
    const userBRes = await asRoleUser(db, 'authenticated', USER_B, () =>
      db.query<{
        allowed: boolean;
        used_count: number;
        remaining_count: number;
      }>('SELECT * FROM public.xos_consume_ai_daily_quota($1)', ['speak'])
    );
    assert.strictEqual(userBRes.rows[0]?.allowed, true);
    assert.strictEqual(userBRes.rows[0]?.used_count, 1);
    assert.strictEqual(userBRes.rows[0]?.remaining_count, 99);
  });

  await t.test('Authenticated users can only read own rows and CANNOT reset, update, insert, or delete usage', async () => {
    const ownRows = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ user_id: string; request_count: number }>(
        'SELECT user_id, request_count FROM public.ai_daily_usage'
      )
    );
    assert.strictEqual(ownRows.rows.length, 1);
    assert.strictEqual(ownRows.rows[0]?.user_id, USER_A);
    assert.strictEqual(ownRows.rows[0]?.request_count, 100);

    await assert.rejects(
      () =>
        asRoleUser(db, 'authenticated', USER_A, () =>
          db.query('UPDATE public.ai_daily_usage SET request_count = 0 WHERE user_id = $1', [USER_A])
        ),
      /permission denied/i
    );

    await assert.rejects(
      () =>
        asRoleUser(db, 'authenticated', USER_A, () =>
          db.query('DELETE FROM public.ai_daily_usage WHERE user_id = $1', [USER_A])
        ),
      /permission denied/i
    );

    await assert.rejects(
      () =>
        asRoleUser(db, 'authenticated', USER_A, () =>
          db.query(
            'INSERT INTO public.ai_daily_usage (user_id, usage_date, request_count) VALUES ($1, CURRENT_DATE, 0)',
            [USER_A]
          )
        ),
      /permission denied/i
    );
  });

  await t.test('Rejects anon callers and invalid endpoint identifiers', async () => {
    await assert.rejects(
      () =>
        asRoleUser(db, 'anon', null, () =>
          db.query('SELECT * FROM public.xos_consume_ai_daily_quota($1)', ['assistant'])
        ),
      /permission denied/i
    );

    await assert.rejects(
      () =>
        asRoleUser(db, 'anon', null, () =>
          db.query('SELECT * FROM public.ai_daily_usage')
        ),
      /permission denied/i
    );

    await assert.rejects(
      () =>
        asRoleUser(db, 'authenticated', USER_A, () =>
          db.query('SELECT * FROM public.xos_consume_ai_daily_quota($1)', ['invalid_ep'])
        ),
      /Invalid AI endpoint identifier/i
    );
  });
});

test('AI Endpoints Daily Quota Enforcement & Per-Minute Rate Limit Preservation', async (t) => {
  const originalEnv = process.env;

  t.beforeEach(() => {
    process.env = { ...originalEnv };
    clearAuthVerificationCacheForTests();
    resetAiRateLimitBucketsForTests();
    process.env.NODE_ENV = 'production';
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    process.env.GROQ_API_KEY = 'test-groq-key';
    process.env.GEMINI_API_KEY = 'test-gemini-key';
  });

  t.afterEach(() => {
    process.env = originalEnv;
    clearAuthVerificationCacheForTests();
    resetAiRateLimitBucketsForTests();
  });

  const authFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ id: USER_A }), { status: 200 });

  const exhaustedQuotaFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify([
        {
          allowed: false,
          used_count: 100,
          remaining_count: 0,
          daily_limit: 100,
          reset_at: '2026-12-11T00:00:00.000Z'
        }
      ]),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );

  await t.test('Blocks /api/ai/assistant, stream, transcribe, and speak with 429 before invoking providers', async () => {
    let groqCalled = 0;
    let geminiCalled = 0;
    const groqShouldNotRun: typeof fetch = async () => {
      groqCalled += 1;
      return new Response('{}', { status: 200 });
    };
    const geminiShouldNotRun = () => ({
      models: {
        async generateContent() {
          geminiCalled += 1;
          return { text: 'unexpected' };
        }
      }
    });

    const assistantRes = await handleAssistantRequest(
      { message: 'How much did I spend today?' },
      'Bearer tok-quota-test',
      {
        fetchImpl: authFetch,
        quotaFetchImpl: exhaustedQuotaFetch,
        groqFetchImpl: groqShouldNotRun,
        createClient: geminiShouldNotRun
      }
    );
    assert.strictEqual(assistantRes.status, 429);
    assert.strictEqual(assistantRes.body.code, 'daily_quota_exceeded');
    assert.strictEqual(assistantRes.body.category, 'rate_limited');

    const streamEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
    const streamRes = await handleAssistantStreamRequest({
      payload: { message: 'Summarize my savings' },
      authHeader: 'Bearer tok-quota-test',
      deps: {
        fetchImpl: authFetch,
        quotaFetchImpl: exhaustedQuotaFetch,
        groqFetchImpl: groqShouldNotRun,
        createClient: geminiShouldNotRun
      },
      writeEvent: (event, data) => streamEvents.push({ event, data })
    });
    assert.strictEqual(streamRes.status, 429);
    assert.strictEqual(streamEvents[0]?.event, 'error');
    assert.strictEqual(streamEvents[0]?.data.code, 'daily_quota_exceeded');

    const fakeWavB64 = Buffer.alloc(128, 7).toString('base64');
    const transcribeRes = await handleTranscribeRequest(
      { audioBase64: fakeWavB64, mimeType: 'audio/wav', preferredLanguage: 'en-IN' },
      'Bearer tok-quota-test',
      {
        fetchImpl: authFetch,
        quotaFetchImpl: exhaustedQuotaFetch,
        groqFetchImpl: groqShouldNotRun,
        createClient: geminiShouldNotRun
      }
    );
    assert.strictEqual(transcribeRes.status, 429);
    assert.strictEqual(transcribeRes.body.code, 'daily_quota_exceeded');

    const speakRes = await handleSpeakRequest(
      { text: 'Hello OVELIS' },
      'Bearer tok-quota-test',
      {
        fetchImpl: authFetch,
        quotaFetchImpl: exhaustedQuotaFetch,
        createClient: geminiShouldNotRun
      }
    );
    assert.strictEqual(speakRes.status, 429);
    assert.strictEqual(speakRes.body.code, 'daily_quota_exceeded');

    assert.strictEqual(groqCalled, 0);
    assert.strictEqual(geminiCalled, 0);
  });

  await t.test('Preserves existing per-minute enforceAiRateLimit guard and Turnstile CSP directives', () => {
    const headers: Record<string, string> = {};
    const res = {
      setHeader(name: string, value: string) {
        headers[name] = value;
      }
    };
    const req = {
      headers: {
        'x-forwarded-for': '203.0.113.10',
        authorization: 'Bearer user-per-minute-token'
      }
    };

    for (let i = 0; i < 60; i++) {
      const check = enforceAiRateLimit(req, res, 1_700_000_000_000);
      assert.strictEqual(check.allowed, true);
    }
    const blocked = enforceAiRateLimit(req, res, 1_700_000_000_000);
    assert.strictEqual(blocked.allowed, false);
    if (!blocked.allowed) {
      assert.strictEqual(blocked.status, 429);
      assert.strictEqual(blocked.body.code, 'rate_limited');
    }

    const vercelJson = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf8')
    );
    const globalHeaders = vercelJson.headers.find((h: any) => h.source === '/(.*)')?.headers || [];
    const csp =
      globalHeaders.find((h: any) => h.key === 'Content-Security-Policy')?.value || '';
    assert.ok(csp.includes("script-src 'self' https://challenges.cloudflare.com"));
    assert.ok(csp.includes('frame-src https://challenges.cloudflare.com'));
  });
});
