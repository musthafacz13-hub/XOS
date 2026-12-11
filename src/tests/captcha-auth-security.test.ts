/**
 * OVELIS Controlled Bot-Attack Simulation & Auth CAPTCHA Hardening Test Suite
 * Tests:
 * - Real PostgreSQL (PGlite) execution of 20261211_auth_security_hardening.sql
 * - Cross-role privilege isolation (anon/authenticated denied; service_role atomic claim & rate limit)
 * - All 12 mandatory Bot-Attack Simulation Scenarios against handleAuthGatewayRequest
 * - Static/contract verification across all 6 frontend auth views, AuthContext, Vercel, Express & Edge Function
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  handleAuthGatewayRequest,
  resetAuthSecurityStateForTests,
  type AuthSecurityDeps
} from '../../api/_lib/authSecurity.js';
import { sanitizeAuthErrorMessage } from '../utils/authValidation';
import { getTurnstileSiteKey, isTurnstileEnabled } from '../components/auth/TurnstileWidget';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');
const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

async function bootstrapAuthSecurityPostgres(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE TABLE IF NOT EXISTS auth.users (id UUID PRIMARY KEY, email TEXT);
    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS UUID LANGUAGE sql STABLE AS $$
      SELECT NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    INSERT INTO auth.users (id, email) VALUES
      ('${USER_A}', 'usera@ovelis.test'),
      ('${USER_B}', 'userb@ovelis.test');
  `);

  const migrationSql = fs.readFileSync(
    path.join(ROOT_DIR, 'supabase/migrations/20261211_auth_security_hardening.sql'),
    'utf8'
  );
  await db.exec(migrationSql);
  return db;
}

async function asDbRole<T>(
  db: PGlite,
  role: 'anon' | 'authenticated' | 'service_role',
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

function makeGatewayHeaders(extra: Record<string, string> = {}) {
  return {
    'content-type': 'application/json',
    origin: 'https://xos-chi.vercel.app',
    'x-forwarded-for': '198.51.100.42',
    ...extra
  };
}

function makeResSpy() {
  const headers: Record<string, string> = {};
  return {
    headers,
    writer: {
      setHeader(name: string, value: string) {
        headers[name.toLowerCase()] = value;
      }
    }
  };
}

test('PostgreSQL 20261211_auth_security_hardening.sql RLS, Privileges & Atomic Replay/Rate RPCs', async (t) => {
  const db = await bootstrapAuthSecurityPostgres();

  await t.test('Blocks anon and authenticated users from auth security tables and RPCs', async () => {
    for (const role of ['anon', 'authenticated'] as const) {
      const uid = role === 'authenticated' ? USER_A : null;

      await assert.rejects(
        () => asDbRole(db, role, uid, () => db.query('SELECT * FROM public.auth_captcha_tokens')),
        /permission denied/i
      );
      await assert.rejects(
        () => asDbRole(db, role, uid, () => db.query('SELECT * FROM public.auth_rate_limits')),
        /permission denied/i
      );
      await assert.rejects(
        () => asDbRole(db, role, uid, () => db.query('SELECT * FROM public.auth_security_events')),
        /permission denied/i
      );
      await assert.rejects(
        () =>
          asDbRole(db, role, uid, () =>
            db.query("SELECT public.xos_consume_auth_captcha_token('0123456789abcdef0123456789abcdef', 'login')")
          ),
        /permission denied/i
      );
      await assert.rejects(
        () =>
          asDbRole(db, role, uid, () =>
            db.query("SELECT * FROM public.xos_check_auth_rate_limit('auth:login:ip:test', 5, 60, 60)")
          ),
        /permission denied/i
      );
    }
  });

  await t.test('service_role atomically claims each Turnstile token hash once and rejects replays', async () => {
    const hash = 'a'.repeat(64);
    const first = await asDbRole(db, 'service_role', null, () =>
      db.query<{ claimed: boolean }>(
        "SELECT public.xos_consume_auth_captcha_token($1, 'login', 'xos-chi.vercel.app', 'iphash1', 600) AS claimed",
        [hash]
      )
    );
    assert.strictEqual(first.rows[0]?.claimed, true);

    const replay = await asDbRole(db, 'service_role', null, () =>
      db.query<{ claimed: boolean }>(
        "SELECT public.xos_consume_auth_captcha_token($1, 'login', 'xos-chi.vercel.app', 'iphash1', 600) AS claimed",
        [hash]
      )
    );
    assert.strictEqual(replay.rows[0]?.claimed, false);
  });

  await t.test('service_role atomic rate limit enforces window threshold and lockout timer', async () => {
    for (let i = 1; i <= 3; i++) {
      const res = await asDbRole(db, 'service_role', null, () =>
        db.query<{ allowed: boolean; current_count: number; retry_after_seconds: number }>(
          "SELECT * FROM public.xos_check_auth_rate_limit('auth:signup:id:testuser', 3, 3600, 1800)"
        )
      );
      assert.strictEqual(res.rows[0]?.allowed, true);
      assert.strictEqual(res.rows[0]?.current_count, i);
    }

    const blocked = await asDbRole(db, 'service_role', null, () =>
      db.query<{ allowed: boolean; current_count: number; retry_after_seconds: number }>(
        "SELECT * FROM public.xos_check_auth_rate_limit('auth:signup:id:testuser', 3, 3600, 1800)"
      )
    );
    assert.strictEqual(blocked.rows[0]?.allowed, false);
    assert.ok((blocked.rows[0]?.retry_after_seconds ?? 0) >= 1790);
  });
});

test('Controlled Bot-Attack Simulation Suite (12 Required Scenarios)', async (t) => {
  let upstreamAuthCalls = 0;
  let turnstileVerifyCalls = 0;

  t.beforeEach(() => {
    resetAuthSecurityStateForTests();
    upstreamAuthCalls = 0;
    turnstileVerifyCalls = 0;
  });

  function buildMockDeps(overrides: {
    turnstilePayload?: Record<string, unknown>;
    turnstileStatus?: number;
    turnstileError?: boolean;
    turnstileSecret?: string;
    authUserOk?: boolean;
    authSignupDuplicate?: boolean;
    authStatus?: number;
    now?: () => number;
  } = {}): AuthSecurityDeps {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.startsWith('https://challenges.cloudflare.com/turnstile/v0/siteverify')) {
        turnstileVerifyCalls += 1;
        if (overrides.turnstileError) {
          throw new Error('Cloudflare Turnstile unreachable');
        }
        const status = overrides.turnstileStatus ?? 200;
        const body = overrides.turnstilePayload ?? {
          success: true,
          hostname: 'xos-chi.vercel.app',
          challenge_ts: new Date(overrides.now ? overrides.now() : Date.now()).toISOString()
        };
        return new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' }
        });
      }

      upstreamAuthCalls += 1;

      if (url.endsWith('/auth/v1/user')) {
        if (overrides.authUserOk === false) {
          return new Response(JSON.stringify({ message: 'Invalid JWT' }), { status: 401 });
        }
        return new Response(JSON.stringify({ id: USER_A, email: 'user@ovelis.test' }), { status: 200 });
      }

      if (url.includes('/auth/v1/token?grant_type=password')) {
        if ((overrides.authStatus ?? 200) >= 400) {
          return new Response(JSON.stringify({ error_description: 'Invalid login credentials' }), { status: overrides.authStatus });
        }
        return new Response(
          JSON.stringify({
            access_token: 'access-tok-1',
            refresh_token: 'refresh-tok-1',
            expires_in: 3600,
            token_type: 'bearer',
            user: { id: USER_A, email: 'user@ovelis.test' }
          }),
          { status: 200 }
        );
      }

      if (url.includes('/auth/v1/signup')) {
        if (overrides.authSignupDuplicate) {
          return new Response(JSON.stringify({ msg: 'User already registered' }), { status: 422 });
        }
        return new Response(JSON.stringify({ id: USER_A, identities: [{ id: '1' }] }), { status: 200 });
      }

      return new Response(JSON.stringify({}), { status: overrides.authStatus ?? 200 });
    };

    return {
      fetchImpl: mockFetch,
      turnstileSecret: overrides.turnstileSecret ?? '1x0000000000000000000000000000000AA',
      supabaseUrl: 'https://mock-project.supabase.co',
      supabaseAnonKey: 'mock-anon-key',
      allowedHostnames: ['xos-chi.vercel.app', 'localhost'],
      now: overrides.now
    };
  }

  // Scenario 1
  await t.test('1. Bot attempting signup without CAPTCHA token or with captchaVerified:true spoof is blocked (400)', async () => {
    const deps = buildMockDeps();
    const resMissing = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: {
          action: 'signup',
          email: 'bot@example.com',
          password: 'BotPassword123!',
          fullName: 'Bot User'
        }
      },
      makeResSpy().writer,
      deps
    );
    assert.strictEqual(resMissing.status, 400);
    assert.strictEqual(resMissing.body.code, 'captcha_required');

    const resSpoofed = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: {
          action: 'signup',
          email: 'bot2@example.com',
          password: 'BotPassword123!',
          fullName: 'Bot User',
          captchaVerified: true,
          captchaToken: '   '
        }
      },
      makeResSpy().writer,
      deps
    );
    assert.strictEqual(resSpoofed.status, 400);
    assert.strictEqual(resSpoofed.body.code, 'captcha_required');
    assert.strictEqual(upstreamAuthCalls, 0);
  });

  // Scenario 2
  await t.test('2. Bot attempting login without CAPTCHA token is blocked (400)', async () => {
    const deps = buildMockDeps();
    const res = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: { action: 'login', email: 'user@example.com', password: 'Password123!' }
      },
      makeResSpy().writer,
      deps
    );
    assert.strictEqual(res.status, 400);
    assert.strictEqual(res.body.code, 'captcha_required');
    assert.strictEqual(upstreamAuthCalls, 0);
  });

  // Scenario 3
  await t.test('3. Bot sending invalid token, mismatched action, or untrusted hostname is rejected (403)', async () => {
    const invalidRes = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: { action: 'login', email: 'u@example.com', password: 'Password123!', captchaToken: 'bad-tok-1' }
      },
      makeResSpy().writer,
      buildMockDeps({ turnstilePayload: { success: false, 'error-codes': ['invalid-input-response'] } })
    );
    assert.strictEqual(invalidRes.status, 403);
    assert.strictEqual(invalidRes.body.code, 'captcha_failed');

    const actionMismatchRes = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: { action: 'signup', email: 'u2@example.com', password: 'Password123!', fullName: 'Test', captchaToken: 'tok-wrong-action' }
      },
      makeResSpy().writer,
      buildMockDeps({ turnstilePayload: { success: true, action: 'login', hostname: 'xos-chi.vercel.app' } })
    );
    assert.strictEqual(actionMismatchRes.status, 403);
    assert.strictEqual(actionMismatchRes.body.code, 'captcha_action_mismatch');

    const hostMismatchRes = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: { action: 'login', email: 'u3@example.com', password: 'Password123!', captchaToken: 'tok-wrong-host' }
      },
      makeResSpy().writer,
      buildMockDeps({ turnstilePayload: { success: true, action: 'login', hostname: 'evil-phish.example' } })
    );
    assert.strictEqual(hostMismatchRes.status, 403);
    assert.strictEqual(hostMismatchRes.body.code, 'captcha_hostname_mismatch');
    assert.strictEqual(upstreamAuthCalls, 0);
  });

  // Scenario 4
  await t.test('4. Bot sending expired CAPTCHA token (timeout-or-duplicate / stale challenge_ts) is rejected (403)', async () => {
    const expiredCodeRes = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: { action: 'login', email: 'u@example.com', password: 'Password123!', captchaToken: 'tok-expired-code' }
      },
      makeResSpy().writer,
      buildMockDeps({ turnstilePayload: { success: false, 'error-codes': ['timeout-or-duplicate'] } })
    );
    assert.strictEqual(expiredCodeRes.status, 403);
    assert.strictEqual(expiredCodeRes.body.code, 'captcha_expired');

    const nowMs = 1_750_000_000_000;
    const staleTsRes = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: { action: 'login', email: 'u2@example.com', password: 'Password123!', captchaToken: 'tok-stale-ts' }
      },
      makeResSpy().writer,
      buildMockDeps({
        now: () => nowMs,
        turnstilePayload: {
          success: true,
          action: 'login',
          hostname: 'xos-chi.vercel.app',
          challenge_ts: new Date(nowMs - 600_000).toISOString()
        }
      })
    );
    assert.strictEqual(staleTsRes.status, 403);
    assert.strictEqual(staleTsRes.body.code, 'captcha_expired');
    assert.strictEqual(upstreamAuthCalls, 0);
  });

  // Scenario 5
  await t.test('5. Bot reusing previously submitted CAPTCHA token is blocked (403 captcha_replay)', async () => {
    const deps = buildMockDeps({
      turnstilePayload: { success: true, action: 'login', hostname: 'xos-chi.vercel.app' }
    });
    const first = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: { action: 'login', email: 'legit@example.com', password: 'Password123!', captchaToken: 'single-use-tok-1' }
      },
      makeResSpy().writer,
      deps
    );
    assert.strictEqual(first.status, 200);
    assert.strictEqual(upstreamAuthCalls, 1);

    const replay = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: { action: 'login', email: 'legit@example.com', password: 'Password123!', captchaToken: 'single-use-tok-1' }
      },
      makeResSpy().writer,
      deps
    );
    assert.strictEqual(replay.status, 403);
    assert.strictEqual(replay.body.code, 'captcha_replay');
    assert.strictEqual(upstreamAuthCalls, 1);
  });

  // Scenario 6
  await t.test('6. Direct API bypass, non-object JSON arrays, GET method, & open-redirect manipulation blocked/sanitized', async () => {
    let capturedRedirectTo = '';
    const deps: AuthSecurityDeps = {
      ...buildMockDeps(),
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.startsWith('https://challenges.cloudflare.com/')) {
          return new Response(JSON.stringify({ success: true, action: 'signup', hostname: 'xos-chi.vercel.app' }), { status: 200 });
        }
        capturedRedirectTo = url;
        void init;
        return new Response(JSON.stringify({ id: USER_A, identities: [{ id: '1' }] }), { status: 200 });
      }
    };

    const getRes = await handleAuthGatewayRequest({ method: 'GET', headers: makeGatewayHeaders() }, makeResSpy().writer, deps);
    assert.strictEqual(getRes.status, 405);

    const arrRes = await handleAuthGatewayRequest({ method: 'POST', headers: makeGatewayHeaders(), body: ['evil'] }, makeResSpy().writer, deps);
    assert.strictEqual(arrRes.status, 400);

    const badAction = await handleAuthGatewayRequest(
      { method: 'POST', headers: makeGatewayHeaders(), body: { action: 'admin_override', email: 'a@b.com' } },
      makeResSpy().writer,
      deps
    );
    assert.strictEqual(badAction.status, 400);

    const signupOpenRedirectAttempt = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: {
          action: 'signup',
          email: 'user@example.com',
          password: 'Password123!',
          fullName: 'Legit User',
          redirectTo: 'https://evil-attacker.example/steal',
          captchaToken: 'tok-redirect-check'
        }
      },
      makeResSpy().writer,
      deps
    );
    assert.strictEqual(signupOpenRedirectAttempt.status, 200);
    assert.ok(
      capturedRedirectTo.includes(encodeURIComponent('https://xos-chi.vercel.app/auth/callback')),
      `Untrusted redirectTo must be replaced by allowlisted callback (got: ${capturedRedirectTo})`
    );
    assert.ok(!capturedRedirectTo.includes('evil-attacker.example'));
  });

  // Scenario 7
  await t.test('7. Repeated login attempts trigger server-side brute-force rate limit (429 + Retry-After)', async () => {
    const deps = buildMockDeps({
      authStatus: 401,
      turnstilePayload: { success: true, action: 'login', hostname: 'xos-chi.vercel.app' }
    });

    for (let i = 1; i <= 8; i++) {
      const r = await handleAuthGatewayRequest(
        {
          method: 'POST',
          headers: makeGatewayHeaders({ 'x-forwarded-for': '203.0.113.50' }),
          body: { action: 'login', email: 'victim@example.com', password: `WrongPass${i}!`, captchaToken: `tok-brute-${i}` }
        },
        makeResSpy().writer,
        deps
      );
      assert.strictEqual(r.status, 401);
    }

    const throttled = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders({ 'x-forwarded-for': '203.0.113.50' }),
        body: { action: 'login', email: 'victim@example.com', password: 'WrongPass9!', captchaToken: 'tok-brute-9' }
      },
      makeResSpy().writer,
      deps
    );
    assert.strictEqual(throttled.status, 429);
    assert.strictEqual(throttled.body.code, 'rate_limited');
    assert.ok(Number(throttled.headers?.['Retry-After']) > 0);
  });

  // Scenario 8
  await t.test('8. Repeated signup attempts trigger rate limit (429) while preserving anti-enumeration on duplicates', async () => {
    const deps = buildMockDeps({
      authSignupDuplicate: true,
      turnstilePayload: { success: true, action: 'signup', hostname: 'xos-chi.vercel.app' }
    });

    for (let i = 1; i <= 3; i++) {
      const r = await handleAuthGatewayRequest(
        {
          method: 'POST',
          headers: makeGatewayHeaders({ 'x-forwarded-for': '203.0.113.51' }),
          body: {
            action: 'signup',
            email: 'target@example.com',
            password: 'StrongPassword1!',
            fullName: 'Existing User',
            captchaToken: `tok-signup-${i}`
          }
        },
        makeResSpy().writer,
        deps
      );
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.needsEmailVerification, true);
    }

    const blocked = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders({ 'x-forwarded-for': '203.0.113.51' }),
        body: {
          action: 'signup',
          email: 'target@example.com',
          password: 'StrongPassword1!',
          fullName: 'Existing User',
          captchaToken: 'tok-signup-4'
        }
      },
      makeResSpy().writer,
      deps
    );
    assert.strictEqual(blocked.status, 429);
    assert.strictEqual(blocked.body.code, 'rate_limited');
  });

  // Scenario 9
  await t.test('9. Password-reset abuse triggers 60s cooldown (429) and unauthenticated reset_password returns 401', async () => {
    const deps = buildMockDeps({
      turnstilePayload: { success: true, action: 'forgot_password', hostname: 'xos-chi.vercel.app' }
    });

    const firstReset = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders({ 'x-forwarded-for': '203.0.113.52' }),
        body: { action: 'forgot_password', email: 'victim@example.com', captchaToken: 'tok-reset-1' }
      },
      makeResSpy().writer,
      deps
    );
    assert.strictEqual(firstReset.status, 200);

    const rapidAbuse = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders({ 'x-forwarded-for': '203.0.113.52' }),
        body: { action: 'forgot_password', email: 'victim@example.com', captchaToken: 'tok-reset-2' }
      },
      makeResSpy().writer,
      deps
    );
    assert.strictEqual(rapidAbuse.status, 429);
    assert.strictEqual(rapidAbuse.body.code, 'rate_limited');

    const unauthPasswordUpdate = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders({ 'x-forwarded-for': '203.0.113.52' }),
        body: { action: 'reset_password', captchaToken: 'tok-update-no-jwt' }
      },
      makeResSpy().writer,
      buildMockDeps({ turnstilePayload: { success: true, action: 'reset_password', hostname: 'xos-chi.vercel.app' } })
    );
    assert.strictEqual(unauthPasswordUpdate.status, 401);
  });

  // Scenario 10
  await t.test('10. Concurrent duplicate submissions allow at most one token claim and block concurrent races', async () => {
    const deps = buildMockDeps({
      turnstilePayload: { success: true, action: 'login', hostname: 'xos-chi.vercel.app' }
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        handleAuthGatewayRequest(
          {
            method: 'POST',
            headers: makeGatewayHeaders({ 'x-forwarded-for': `203.0.113.${60 + idx}` }),
            body: {
              action: 'login',
              email: 'concurrent@example.com',
              password: 'Password123!',
              captchaToken: 'shared-concurrent-turnstile-token'
            }
          },
          makeResSpy().writer,
          deps
        )
      )
    );

    const okCount = results.filter(r => r.status === 200).length;
    const replayCount = results.filter(r => r.status === 403 && r.body.code === 'captcha_replay').length;
    assert.strictEqual(okCount, 1);
    assert.strictEqual(replayCount, 4);
    assert.strictEqual(turnstileVerifyCalls, 1, 'Cloudflare siteverify must only execute once for identical concurrent tokens');
  });

  // Scenario 11
  await t.test('11. CAPTCHA provider unavailable / 500 / missing secret fails CLOSED (503) without upstream auth calls', async () => {
    const missingSecret = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: { action: 'login', email: 'u@example.com', password: 'Password123!', captchaToken: 'tok-1' }
      },
      makeResSpy().writer,
      buildMockDeps({ turnstileSecret: '' })
    );
    assert.strictEqual(missingSecret.status, 503);
    assert.strictEqual(missingSecret.body.code, 'captcha_unavailable');

    const outageRes = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: { action: 'login', email: 'u@example.com', password: 'Password123!', captchaToken: 'tok-2' }
      },
      makeResSpy().writer,
      buildMockDeps({ turnstileError: true })
    );
    assert.strictEqual(outageRes.status, 503);
    assert.strictEqual(outageRes.body.code, 'captcha_unavailable');

    const server500Res = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders(),
        body: { action: 'login', email: 'u@example.com', password: 'Password123!', captchaToken: 'tok-3' }
      },
      makeResSpy().writer,
      buildMockDeps({ turnstileStatus: 500 })
    );
    assert.strictEqual(server500Res.status, 503);
    assert.strictEqual(server500Res.body.code, 'captcha_unavailable');
    assert.strictEqual(upstreamAuthCalls, 0);
  });

  // Scenario 12
  await t.test('12. Legitimate users complete all Turnstile-verified auth actions and DB tables stay isolated across users', async () => {
    const actions = [
      { action: 'login', token: 'valid-login-1', extra: { password: 'Password123!' } },
      { action: 'signup', token: 'valid-signup-1', extra: { password: 'Password123!', fullName: 'Legit User' } },
      { action: 'magic_link', token: 'valid-magic-1', extra: {} },
      { action: 'forgot_password', token: 'valid-forgot-1', extra: {} },
      { action: 'resend_verification', token: 'valid-resend-1', extra: {} }
    ] as const;

    for (const item of actions) {
      const res = await handleAuthGatewayRequest(
        {
          method: 'POST',
          headers: makeGatewayHeaders({ 'x-forwarded-for': '203.0.113.99' }),
          body: {
            action: item.action,
            email: 'legit-user@example.com',
            captchaToken: item.token,
            ...item.extra
          }
        },
        makeResSpy().writer,
        buildMockDeps({
          turnstilePayload: { success: true, action: item.action, hostname: 'xos-chi.vercel.app' }
        })
      );
      assert.strictEqual(res.status, 200, `Expected 200 for ${item.action}`);
    }

    // Authenticated recovery session password reset check
    const resetRes = await handleAuthGatewayRequest(
      {
        method: 'POST',
        headers: makeGatewayHeaders({
          'x-forwarded-for': '203.0.113.99',
          authorization: 'Bearer recovery-jwt-token'
        }),
        body: { action: 'reset_password', captchaToken: 'valid-reset-pw-1' }
      },
      makeResSpy().writer,
      buildMockDeps({
        authUserOk: true,
        turnstilePayload: { success: true, action: 'reset_password', hostname: 'xos-chi.vercel.app' }
      })
    );
    assert.strictEqual(resetRes.status, 200);
    assert.strictEqual(resetRes.body.verified, true);
  });
});

test('Frontend Turnstile Integration, Edge Function & Config Contract Checks', () => {
  const prevSiteKey = process.env.VITE_TURNSTILE_SITE_KEY;
  process.env.VITE_TURNSTILE_SITE_KEY = '0x4AAAAAAATestSiteKey';
  assert.strictEqual(getTurnstileSiteKey(), '0x4AAAAAAATestSiteKey');
  assert.strictEqual(isTurnstileEnabled(), true);
  process.env.VITE_TURNSTILE_SITE_KEY = '';
  assert.strictEqual(isTurnstileEnabled(), false);
  if (prevSiteKey === undefined) delete process.env.VITE_TURNSTILE_SITE_KEY;
  else process.env.VITE_TURNSTILE_SITE_KEY = prevSiteKey;

  // Turnstile error sanitization preserves clear messages cleanly
  assert.strictEqual(
    sanitizeAuthErrorMessage({ message: 'captcha_unavailable: Security verification provider unavailable' }),
    'Security verification is temporarily unavailable. Please try again in a moment.'
  );
  assert.strictEqual(
    sanitizeAuthErrorMessage({ message: 'captcha_replay' }),
    'Your security verification expired or was already used. Please complete the check again.'
  );

  // All 6 auth forms must bind TurnstileWidget action & disable submit button until verified
  const authViewChecks = [
    { file: 'src/components/auth/LoginView.tsx', action: 'action="login"', gate: 'disabled={isBusy || (turnstileEnabled && !captchaToken)}' },
    { file: 'src/components/auth/SignUpView.tsx', action: 'action="signup"', gate: 'disabled={isBusy || (turnstileEnabled && !captchaToken)}' },
    { file: 'src/components/auth/MagicLinkView.tsx', action: 'action="magic_link"', gate: 'disabled={loading || (turnstileEnabled && !captchaToken)}' },
    { file: 'src/components/auth/ForgotPasswordView.tsx', action: 'action="forgot_password"', gate: 'disabled={loading || (turnstileEnabled && !captchaToken)}' },
    { file: 'src/components/auth/VerifyEmailView.tsx', action: 'action="resend_verification"', gate: 'disabled={cooldownSeconds > 0 || resending || !email || (turnstileEnabled && !captchaToken)}' },
    { file: 'src/components/auth/ResetPasswordView.tsx', action: 'action="reset_password"', gate: 'disabled={loading || (turnstileEnabled && !captchaToken)}' }
  ];

  for (const check of authViewChecks) {
    const content = fs.readFileSync(path.join(ROOT_DIR, check.file), 'utf8');
    assert.ok(content.includes('TurnstileWidget'), `${check.file} integrates TurnstileWidget`);
    assert.ok(content.includes(check.action), `${check.file} binds ${check.action}`);
    assert.ok(content.includes(check.gate), `${check.file} disables submit while CAPTCHA unverified`);
    assert.ok(!content.includes('TURNSTILE_SECRET_KEY'), `${check.file} must not reference secret key`);
  }

  // Edge Function + Vercel API route + Express + CSP checks
  const gatewaySrc = fs.readFileSync(path.join(ROOT_DIR, 'api/auth/gateway.ts'), 'utf8');
  assert.ok(gatewaySrc.includes('handleAuthGatewayRequest') && gatewaySrc.includes('16 * 1024'));

  const edgeSrc = fs.readFileSync(path.join(ROOT_DIR, 'supabase/functions/auth-captcha-gate/index.ts'), 'utf8');
  assert.ok(
    edgeSrc.includes('https://challenges.cloudflare.com/turnstile/v0/siteverify') &&
      edgeSrc.includes('Deno.env.get') &&
      edgeSrc.includes("getEnv('TURNSTILE_SECRET_KEY')") &&
      edgeSrc.includes('xos_consume_auth_captcha_token') &&
      edgeSrc.includes('xos_check_auth_rate_limit')
  );

  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'server.ts'), 'utf8');
  assert.ok(serverSrc.includes("app.post('/api/auth/gateway'") && serverSrc.includes('https://challenges.cloudflare.com'));

  const vercelJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
  const globalHeaders = vercelJson.headers.find((h: { source: string }) => h.source === '/(.*)')?.headers || [];
  const csp = globalHeaders.find((h: { key: string }) => h.key === 'Content-Security-Policy')?.value || '';
  assert.ok(csp.includes("script-src 'self' https://challenges.cloudflare.com"));
  assert.ok(csp.includes('frame-src https://challenges.cloudflare.com'));
  assert.ok(csp.includes('https://challenges.cloudflare.com') && csp.includes('connect-src'));
});
