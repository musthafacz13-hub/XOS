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
import { TTS_MODEL } from '../../api/_lib/gemini.js';
import {
  encodeBytesToBase64,
  validateAndPrepareTtsAudio,
  wrapRawPcmAsWav
} from '../services/ai/voiceUtils.js';
import { VoiceController, VoiceStateSnapshot } from '../services/ai/voiceController.js';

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

    await assert.rejects(
      () =>
        asRoleUser(db, 'authenticated', null, () =>
          db.query('SELECT * FROM public.xos_consume_ai_daily_quota($1)', ['assistant'])
        ),
      /Authentication required/i
    );
  });

  await t.test('Verifies RLS, fixed search_path, single overload, cross-user read isolation, and idempotent migration re-apply', async () => {
    const crossUserRows = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ user_id: string }>(
        'SELECT user_id FROM public.ai_daily_usage WHERE user_id = $1',
        [USER_B]
      )
    );
    assert.strictEqual(crossUserRows.rows.length, 0);

    const meta = await db.query<{
      rls_enabled: boolean;
      overload_count: string;
      security_definer: boolean;
      proconfig: string[] | null;
      public_exec: boolean;
      anon_exec: boolean;
      auth_exec: boolean;
    }>(`
      SELECT
        c.relrowsecurity AS rls_enabled,
        (SELECT COUNT(*)::text FROM pg_proc p2 JOIN pg_namespace n2 ON n2.oid = p2.pronamespace WHERE n2.nspname = 'public' AND p2.proname = 'xos_consume_ai_daily_quota') AS overload_count,
        p.prosecdef AS security_definer,
        p.proconfig,
        has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.pronamespace = n.oid AND p.proname = 'xos_consume_ai_daily_quota'
      WHERE n.nspname = 'public' AND c.relname = 'ai_daily_usage'
    `);
    assert.strictEqual(meta.rows[0]?.rls_enabled, true);
    assert.strictEqual(meta.rows[0]?.overload_count, '1');
    assert.strictEqual(meta.rows[0]?.security_definer, true);
    assert.ok(meta.rows[0]?.proconfig?.some(cfg => cfg.startsWith('search_path=')));
    assert.strictEqual(meta.rows[0]?.public_exec, false);
    assert.strictEqual(meta.rows[0]?.anon_exec, false);
    assert.strictEqual(meta.rows[0]?.auth_exec, true);

    // Null p_endpoint default works and migration script re-runs idempotently
    const migrationSql = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/20261210_ai_daily_quota.sql'),
      'utf8'
    );
    await db.exec(migrationSql);

    const nullEndpoint = await asRoleUser(db, 'authenticated', USER_B, () =>
      db.query<{ allowed: boolean; used_count: number }>(
        'SELECT allowed, used_count FROM public.xos_consume_ai_daily_quota(NULL)'
      )
    );
    assert.strictEqual(nullEndpoint.rows[0]?.allowed, true);
    assert.strictEqual(nullEndpoint.rows[0]?.used_count, 2);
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

test('End-to-End Voice Flow with PGlite Quota Backend (Missing RPC Fail-Closed, Malayalam, English & Exhaustion)', async (t) => {
  const originalEnv = process.env;
  let db!: PGlite;

  t.beforeEach(async () => {
    process.env = { ...originalEnv };
    clearAuthVerificationCacheForTests();
    resetAiRateLimitBucketsForTests();
    process.env.NODE_ENV = 'production';
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    process.env.GROQ_API_KEY = 'test-groq-key';
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    db = await bootstrapQuotaPostgres();
  });

  t.afterEach(() => {
    process.env = originalEnv;
    clearAuthVerificationCacheForTests();
    resetAiRateLimitBucketsForTests();
  });

  const authFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ id: USER_A }), { status: 200 });

  const makeValidWavB64 = () => {
    const pcm = new Uint8Array(512);
    for (let i = 0; i < pcm.length; i++) pcm[i] = (i * 13) % 251;
    return encodeBytesToBase64(wrapRawPcmAsWav(pcm, 16000));
  };

  const makePgliteQuotaFetch = (userId: string): typeof fetch => {
    return async (_url, init) => {
      const bodyObj = JSON.parse(String(init?.body || '{}')) as { p_endpoint?: string };
      const res = await asRoleUser(db, 'authenticated', userId, () =>
        db.query<{
          allowed: boolean;
          used_count: number;
          remaining_count: number;
          daily_limit: number;
          reset_at: string;
        }>('SELECT * FROM public.xos_consume_ai_daily_quota($1)', [bodyObj.p_endpoint ?? null])
      );
      return new Response(JSON.stringify(res.rows), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    };
  };

  await t.test('Fails closed with 503 before migration (404 PGRST202) without calling Groq or Gemini', async () => {
    let providerCalls = 0;
    const missingRpcFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          code: 'PGRST202',
          message: 'Could not find the function public.xos_consume_ai_daily_quota(p_endpoint) in the schema cache'
        }),
        { status: 404, headers: { 'content-type': 'application/json' } }
      );

    const wavB64 = makeValidWavB64();
    const txRes = await handleTranscribeRequest(
      { audioBase64: wavB64, mimeType: 'audio/wav', preferredLanguage: 'ml-IN' },
      'Bearer tok-e2e-missing',
      {
        fetchImpl: authFetch,
        quotaFetchImpl: missingRpcFetch,
        groqFetchImpl: async () => {
          providerCalls += 1;
          return new Response('{}', { status: 200 });
        }
      }
    );
    const speakRes = await handleSpeakRequest(
      { text: 'ഈ മാസം ചെലവ് ₹4,500 ആണ്.' },
      'Bearer tok-e2e-missing',
      {
        fetchImpl: authFetch,
        quotaFetchImpl: missingRpcFetch,
        createClient: () => ({
          models: {
            async generateContent() {
              providerCalls += 1;
              return {};
            }
          }
        })
      }
    );

    assert.strictEqual(txRes.status, 503);
    assert.strictEqual(txRes.body.category, 'server_error');
    assert.strictEqual(speakRes.status, 503);
    assert.strictEqual(speakRes.body.category, 'server_error');
    assert.strictEqual(providerCalls, 0);
  });

  await t.test('Completes Malayalam & English Voice E2E (transcribe -> assistant -> speak -> playback) and enforces #101 block', async () => {
    const quotaFetch = makePgliteQuotaFetch(USER_A);
    const wavB64 = makeValidWavB64();
    const rawL16PcmB64 = encodeBytesToBase64(new Uint8Array(256).fill(19));

    const groqFetch: typeof fetch = async (_url, init) => {
      if (init?.body instanceof FormData) {
        const lang = init.body.get('language');
        if (lang === 'ml') {
          return new Response(
            JSON.stringify({
              text: 'ഈ മാസം ചെലവ് എത്രയാണ്?',
              language: 'malayalam',
              segments: [{ no_speech_prob: 0.04 }]
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        // Simulate Groq 503 outage on en-IN to verify Gemini transcription fallback as well
        return new Response(
          JSON.stringify({ error: { message: 'Temporary upstream outage' } }),
          { status: 503, headers: { 'content-type': 'application/json' } }
        );
      }
      const parsedChat = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ content?: string }>;
      };
      const userContent = parsedChat.messages?.[parsedChat.messages.length - 1]?.content || '';
      const isMalayalam = /[\u0D00-\u0D7F]/.test(userContent);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: isMalayalam
                  ? 'ഈ മാസം ആകെ ചെലവ് ₹4,500 ആണ്.'
                  : 'Your total expenses this month are ₹4,500.'
              }
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const geminiFactory = () => ({
      models: {
        async generateContent(args: { model?: string }) {
          if (args.model === TTS_MODEL) {
            return {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        inlineData: {
                          data: rawL16PcmB64,
                          mimeType: 'audio/L16;codec=pcm;rate=24000'
                        }
                      }
                    ]
                  }
                }
              ]
            };
          }
          return { text: 'How much did I spend this month?' };
        }
      }
    });

    // 1. Malayalam E2E: transcribe -> assistant -> speak -> VoiceController playback
    let snap!: VoiceStateSnapshot;
    const audioEl = {
      src: '',
      currentTime: 0,
      paused: true,
      ended: false,
      preload: 'auto',
      onended: null as (() => void) | null,
      onpause: null as (() => void) | null,
      onplaying: null as (() => void) | null,
      onerror: null as (() => void) | null,
      load() {},
      async play() {
        this.paused = false;
        this.ended = false;
        this.onplaying?.();
      },
      pause() {
        this.paused = true;
        this.onpause?.();
      }
    };

    const mlCtrl = new VoiceController({
      initialLanguage: 'ml-IN',
      onStateChange: (s) => {
        snap = s;
      },
      onTranscriptCompleted: () => undefined,
      adapters: {
        createAudioContext: () => null,
        createAudioElement: () => audioEl,
        createObjectUrl: () => 'blob:e2e-ml-audio',
        revokeObjectUrl: () => undefined,
        getSpeechSynthesis: () => null,
        synthesizeSpeech: async ({ text, languageHint }) => {
          const res = await handleSpeakRequest(
            { text, languageHint },
            'Bearer tok-e2e-ok',
            {
              fetchImpl: authFetch,
              quotaFetchImpl: quotaFetch,
              createClient: geminiFactory
            }
          );
          assert.strictEqual(res.status, 200);
          return {
            audioBase64: String(res.body.audioBase64),
            mimeType: String(res.body.mimeType)
          };
        }
      }
    });

    const mlTx = await handleTranscribeRequest(
      { audioBase64: wavB64, mimeType: 'audio/wav', preferredLanguage: 'ml-IN' },
      'Bearer tok-e2e-ok',
      {
        fetchImpl: authFetch,
        quotaFetchImpl: quotaFetch,
        groqFetchImpl: groqFetch,
        createClient: geminiFactory
      }
    );
    assert.strictEqual(mlTx.status, 200);
    assert.strictEqual(mlTx.body.provider, 'groq');
    assert.strictEqual(mlTx.body.transcript, 'ഈ മാസം ചെലവ് എത്രയാണ്?');

    const mlAssistant = await handleAssistantRequest(
      {
        message: String(mlTx.body.transcript),
        preferredLanguage: 'ml-IN',
        groundedContext: { workspace: { currency: 'INR' } }
      },
      'Bearer tok-e2e-ok',
      {
        fetchImpl: authFetch,
        quotaFetchImpl: quotaFetch,
        groqFetchImpl: groqFetch,
        createClient: geminiFactory
      }
    );
    assert.strictEqual(mlAssistant.status, 200);
    assert.strictEqual(mlAssistant.body.detectedLanguage, 'ml');

    await mlCtrl.speakResponse(
      String(mlAssistant.body.reply),
      'msg-ml-1',
      mlAssistant.body.detectedLanguage as 'ml' | 'en' | 'mixed',
      true
    );
    assert.strictEqual(snap.playbackPhase, 'playing');
    assert.strictEqual(snap.speakingMessageId, 'msg-ml-1');
    audioEl.ended = true;
    audioEl.onended?.();
    assert.strictEqual(snap.playbackPhase, 'completed');

    // 2. English E2E (including Gemini transcribe fallback + WAV TTS validation)
    const enTx = await handleTranscribeRequest(
      { audioBase64: wavB64, mimeType: 'audio/wav', preferredLanguage: 'en-IN' },
      'Bearer tok-e2e-ok',
      {
        fetchImpl: authFetch,
        quotaFetchImpl: quotaFetch,
        groqFetchImpl: groqFetch,
        createClient: geminiFactory
      }
    );
    assert.strictEqual(enTx.status, 200);
    assert.strictEqual(enTx.body.provider, 'gemini');
    assert.strictEqual(enTx.body.fallbackUsed, true);
    assert.strictEqual(enTx.body.transcript, 'How much did I spend this month?');

    const enAssistant = await handleAssistantRequest(
      {
        message: String(enTx.body.transcript),
        preferredLanguage: 'en-IN',
        groundedContext: { workspace: { currency: 'INR' } }
      },
      'Bearer tok-e2e-ok',
      {
        fetchImpl: authFetch,
        quotaFetchImpl: quotaFetch,
        groqFetchImpl: groqFetch,
        createClient: geminiFactory
      }
    );
    assert.strictEqual(enAssistant.status, 200);
    assert.strictEqual(enAssistant.body.detectedLanguage, 'en');

    const enSpeak = await handleSpeakRequest(
      { text: String(enAssistant.body.reply), languageHint: 'en' },
      'Bearer tok-e2e-ok',
      {
        fetchImpl: authFetch,
        quotaFetchImpl: quotaFetch,
        createClient: geminiFactory
      }
    );
    assert.strictEqual(enSpeak.status, 200);
    const preparedWav = validateAndPrepareTtsAudio(
      String(enSpeak.body.audioBase64),
      String(enSpeak.body.mimeType)
    );
    assert.ok(preparedWav !== null);
    assert.strictEqual(preparedWav.mimeType, 'audio/wav');

    // Verify 6 requests were atomically recorded in PGlite (3 Malayalam + 3 English)
    const countCheck = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ request_count: number }>('SELECT request_count FROM public.ai_daily_usage')
    );
    assert.strictEqual(countCheck.rows[0]?.request_count, 6);

    // Exhaust remaining 94 calls -> 100 total -> #101 rejected by real Postgres RPC
    for (let i = 7; i <= 100; i++) {
      await asRoleUser(db, 'authenticated', USER_A, () =>
        db.query('SELECT * FROM public.xos_consume_ai_daily_quota($1)', ['assistant'])
      );
    }

    const blockedTx = await handleTranscribeRequest(
      { audioBase64: wavB64, mimeType: 'audio/wav', preferredLanguage: 'en-IN' },
      'Bearer tok-e2e-ok',
      { fetchImpl: authFetch, quotaFetchImpl: quotaFetch, groqFetchImpl: groqFetch }
    );
    const blockedSpeak = await handleSpeakRequest(
      { text: 'Over limit check', languageHint: 'en' },
      'Bearer tok-e2e-ok',
      { fetchImpl: authFetch, quotaFetchImpl: quotaFetch, createClient: geminiFactory }
    );
    assert.strictEqual(blockedTx.status, 429);
    assert.strictEqual(blockedTx.body.code, 'daily_quota_exceeded');
    assert.strictEqual(blockedSpeak.status, 429);
    assert.strictEqual(blockedSpeak.body.code, 'daily_quota_exceeded');
    mlCtrl.destroy();
  });
});
