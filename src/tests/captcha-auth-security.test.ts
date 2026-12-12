/**
 * OVELIS Controlled Bot-Attack Simulation & Auth CAPTCHA Hardening Test Suite
 * Tests:
 * - Real PostgreSQL (PGlite) execution of 20261211_auth_security_hardening.sql
 * - Cross-role privilege isolation (anon/authenticated denied; service_role atomic claim & rate limit)
 * - All 12 mandatory Bot-Attack Simulation Scenarios directly against Supabase Edge Function
 *   (`supabase/functions/auth-captcha-gate/index.ts`)
 * - Strict environment variable hygiene (Site Key on frontend, Secret Key exclusively in Supabase Secrets)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  handleAuthCaptchaEdgeRequest,
  resetEdgeAuthSecurityStateForTests,
  resolveAllowedEdgeHostnames,
  type EdgeAuthDeps
} from '../../supabase/functions/auth-captcha-gate/index.js';
import { getValidatedOAuthRedirectUrl, sanitizeAuthErrorMessage } from '../utils/authValidation';
import { classifyTurnstileError, getTurnstileSiteKey, isTurnstileEnabled } from '../components/auth/TurnstileWidget';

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

function makeEdgeRequest(options: {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}): Request {
  const method = options.method ?? 'POST';
  const headers = new Headers({
    'content-type': 'application/json',
    origin: 'https://xos-chi.vercel.app',
    'x-forwarded-for': '198.51.100.42',
    ...options.headers
  });

  if (method === 'GET' || method === 'OPTIONS') {
    return new Request('https://mock-project.supabase.co/functions/v1/auth-captcha-gate', {
      method,
      headers
    });
  }

  return new Request('https://mock-project.supabase.co/functions/v1/auth-captcha-gate', {
    method,
    headers,
    body: typeof options.body === 'string' ? options.body : JSON.stringify(options.body ?? {})
  });
}

async function invokeEdge(
  options: { method?: string; body?: unknown; headers?: Record<string, string> },
  deps: EdgeAuthDeps
): Promise<{ status: number; headers: Headers; body: Record<string, unknown> }> {
  const res = await handleAuthCaptchaEdgeRequest(makeEdgeRequest(options), deps);
  const text = await res.text();
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { status: res.status, headers: res.headers, body };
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

  await t.test('PostgreSQL RPCs reject invalid/empty keys and clean expired tokens while preserving active locks', async () => {
    await assert.rejects(
      () =>
        asDbRole(db, 'service_role', null, () =>
          db.query("SELECT public.xos_consume_auth_captcha_token('short', 'login')")
        ),
      /Invalid token hash/i
    );
    await assert.rejects(
      () =>
        asDbRole(db, 'service_role', null, () =>
          db.query("SELECT public.xos_consume_auth_captcha_token($1, '   ')", ['b'.repeat(64)])
        ),
      /Invalid captcha action/i
    );
    await assert.rejects(
      () =>
        asDbRole(db, 'service_role', null, () =>
          db.query("SELECT * FROM public.xos_check_auth_rate_limit('   ', 5, 60, 60)")
        ),
      /Invalid rate limit bucket key/i
    );

    // Seed an expired token hash directly as owner and verify opportunistic cleanup removes only expired rows
    const expiredHash = 'c'.repeat(64);
    const activeHash = 'd'.repeat(64);
    await db.query(
      "INSERT INTO public.auth_captcha_tokens (token_hash, action, expires_at) VALUES ($1, 'login', NOW() - INTERVAL '5 minutes')",
      [expiredHash]
    );
    const activeClaim = await asDbRole(db, 'service_role', null, () =>
      db.query<{ claimed: boolean }>(
        "SELECT public.xos_consume_auth_captcha_token($1, 'login', 'xos-chi.vercel.app', 'iphash2', 600) AS claimed",
        [activeHash]
      )
    );
    assert.strictEqual(activeClaim.rows[0]?.claimed, true);

    const remainingRows = await db.query<{ token_hash: string }>(
      'SELECT token_hash FROM public.auth_captcha_tokens WHERE token_hash = $1',
      [expiredHash]
    );
    assert.strictEqual(remainingRows.rows.length, 0, 'Expired CAPTCHA hashes must be cleaned up opportunistically');
  });
});

test('Controlled Bot-Attack Simulation Suite on Edge Function (12 Required Scenarios)', async (t) => {
  let upstreamAuthCalls = 0;
  let turnstileVerifyCalls = 0;
  let capturedGoTruePayloads: Array<{ url: string; body: Record<string, unknown> }> = [];

  t.beforeEach(() => {
    resetEdgeAuthSecurityStateForTests();
    upstreamAuthCalls = 0;
    turnstileVerifyCalls = 0;
    capturedGoTruePayloads = [];
  });

  function buildEdgeDeps(overrides: {
    turnstilePayload?: Record<string, unknown>;
    turnstileStatus?: number;
    turnstileError?: boolean;
    turnstileSecret?: string;
    goTrueCaptchaFailureMsg?: string;
    goTrueCaptchaStatus?: number;
    goTrueOtpStatus?: number;
    goTrueOtpPayload?: Record<string, unknown>;
    authUserOk?: boolean;
    authSignupDuplicate?: boolean;
    authStatus?: number;
    allowedHostnamesEnv?: string;
    now?: () => number;
  } = {}): EdgeAuthDeps {
    const consumedByCloudflare = new Set<string>();

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.startsWith('https://challenges.cloudflare.com/turnstile/v0/siteverify')) {
        turnstileVerifyCalls += 1;
        if (overrides.turnstileError) {
          throw new Error('Cloudflare Turnstile unreachable');
        }
        const rawForm = new URLSearchParams(String(init?.body ?? ''));
        const formToken = rawForm.get('response') || '';
        if (formToken) {
          if (consumedByCloudflare.has(formToken)) {
            return new Response(JSON.stringify({ success: false, 'error-codes': ['timeout-or-duplicate'] }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            });
          }
          consumedByCloudflare.add(formToken);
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

      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      capturedGoTruePayloads.push({ url, body: parsedBody });

      // Simulate Supabase GoTrue native Cloudflare Turnstile CAPTCHA verification
      const captchaToken = String(
        (parsedBody.gotrue_meta_security as { captcha_token?: unknown } | undefined)?.captcha_token ?? ''
      );
      if (!captchaToken) {
        return new Response(
          JSON.stringify({
            code: 400,
            error_code: 'captcha_failed',
            msg: 'captcha protection: request disallowed (no captcha_token found)'
          }),
          { status: 400 }
        );
      }
      if (consumedByCloudflare.has(captchaToken)) {
        return new Response(
          JSON.stringify({
            code: 400,
            error_code: 'captcha_failed',
            msg: 'captcha protection: request disallowed (timeout-or-duplicate)'
          }),
          { status: 400 }
        );
      }
      consumedByCloudflare.add(captchaToken);

      if (overrides.goTrueCaptchaFailureMsg) {
        return new Response(
          JSON.stringify({
            code: overrides.goTrueCaptchaStatus ?? 400,
            error_code: 'captcha_failed',
            msg: overrides.goTrueCaptchaFailureMsg
          }),
          { status: overrides.goTrueCaptchaStatus ?? 400 }
        );
      }

      if (url.includes('/auth/v1/token?grant_type=password')) {
        if ((overrides.authStatus ?? 200) >= 400) {
          return new Response(JSON.stringify({ error_description: 'Invalid login credentials' }), {
            status: overrides.authStatus
          });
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

      if (url.includes('/auth/v1/otp') && overrides.goTrueOtpStatus) {
        return new Response(JSON.stringify(overrides.goTrueOtpPayload ?? {}), {
          status: overrides.goTrueOtpStatus
        });
      }

      return new Response(JSON.stringify({}), { status: overrides.authStatus ?? 200 });
    };

    return {
      fetchImpl: mockFetch,
      env: {
        SUPABASE_URL: 'https://mock-project.supabase.co',
        SUPABASE_ANON_KEY: 'mock-anon-key',
        TURNSTILE_SECRET_KEY: overrides.turnstileSecret ?? '1x0000000000000000000000000000000AA',
        TURNSTILE_ALLOWED_HOSTNAMES: overrides.allowedHostnamesEnv ?? 'xos-chi.vercel.app,localhost'
      },
      now: overrides.now
    };
  }

  await t.test('1. Bot attempting signup without CAPTCHA token or with captchaVerified:true spoof is blocked (400)', async () => {
    const deps = buildEdgeDeps();
    const resMissing = await invokeEdge(
      {
        body: {
          action: 'signup',
          email: 'bot@example.com',
          password: 'BotPassword123!',
          fullName: 'Bot User'
        }
      },
      deps
    );
    assert.strictEqual(resMissing.status, 400);
    assert.strictEqual(resMissing.body.code, 'captcha_required');

    const resSpoofed = await invokeEdge(
      {
        body: {
          action: 'signup',
          email: 'bot2@example.com',
          password: 'BotPassword123!',
          fullName: 'Bot User',
          captchaVerified: true,
          captchaToken: '   '
        }
      },
      deps
    );
    assert.strictEqual(resSpoofed.status, 400);
    assert.strictEqual(resSpoofed.body.code, 'captcha_required');
    assert.strictEqual(upstreamAuthCalls, 0);
  });

  await t.test('2. Bot attempting login without CAPTCHA token is blocked (400)', async () => {
    const deps = buildEdgeDeps();
    const res = await invokeEdge(
      { body: { action: 'login', email: 'user@example.com', password: 'Password123!' } },
      deps
    );
    assert.strictEqual(res.status, 400);
    assert.strictEqual(res.body.code, 'captcha_required');
    assert.strictEqual(upstreamAuthCalls, 0);
  });

  await t.test('3. Bot sending invalid token, mismatched action, or untrusted hostname/origin is rejected (403)', async () => {
    const invalidLoginRes = await invokeEdge(
      { body: { action: 'login', email: 'u@example.com', password: 'Password123!', captchaToken: 'bad-tok-1' } },
      buildEdgeDeps({
        goTrueCaptchaFailureMsg: 'captcha protection: request disallowed (invalid-input-response)'
      })
    );
    assert.strictEqual(invalidLoginRes.status, 403);
    assert.strictEqual(invalidLoginRes.body.code, 'captcha_failed');
    assert.strictEqual(turnstileVerifyCalls, 0, 'login must verify token once via GoTrue, not Cloudflare siteverify');

    const untrustedOriginRes = await invokeEdge(
      {
        headers: { origin: 'https://evil-phish.example' },
        body: { action: 'magic_link', email: 'u@example.com', captchaToken: 'tok-evil-origin' }
      },
      buildEdgeDeps()
    );
    assert.strictEqual(untrustedOriginRes.status, 403);
    assert.strictEqual(untrustedOriginRes.body.code, 'captcha_hostname_mismatch');

    const actionMismatchRes = await invokeEdge(
      {
        headers: { authorization: 'Bearer recovery-jwt-token' },
        body: { action: 'reset_password', captchaToken: 'tok-wrong-action' }
      },
      buildEdgeDeps({ turnstilePayload: { success: true, action: 'login', hostname: 'xos-chi.vercel.app' } })
    );
    assert.strictEqual(actionMismatchRes.status, 403);
    assert.strictEqual(actionMismatchRes.body.code, 'captcha_action_mismatch');

    const hostMismatchRes = await invokeEdge(
      {
        headers: { authorization: 'Bearer recovery-jwt-token' },
        body: { action: 'reset_password', captchaToken: 'tok-wrong-host' }
      },
      buildEdgeDeps({ turnstilePayload: { success: true, action: 'reset_password', hostname: 'evil-phish.example' } })
    );
    assert.strictEqual(hostMismatchRes.status, 403);
    assert.strictEqual(hostMismatchRes.body.code, 'captcha_hostname_mismatch');
  });

  await t.test('4. Bot sending expired CAPTCHA token (timeout-or-duplicate / stale challenge_ts) is rejected (403)', async () => {
    const expiredLoginRes = await invokeEdge(
      { body: { action: 'login', email: 'u@example.com', password: 'Password123!', captchaToken: 'tok-expired-login' } },
      buildEdgeDeps({
        goTrueCaptchaFailureMsg: 'captcha protection: request disallowed (timeout-or-duplicate)'
      })
    );
    assert.strictEqual(expiredLoginRes.status, 403);
    assert.strictEqual(expiredLoginRes.body.code, 'captcha_expired');
    assert.strictEqual(turnstileVerifyCalls, 0);

    const expiredResetCodeRes = await invokeEdge(
      {
        headers: { authorization: 'Bearer recovery-jwt-token' },
        body: { action: 'reset_password', captchaToken: 'tok-expired-code' }
      },
      buildEdgeDeps({ turnstilePayload: { success: false, 'error-codes': ['timeout-or-duplicate'] } })
    );
    assert.strictEqual(expiredResetCodeRes.status, 403);
    assert.strictEqual(expiredResetCodeRes.body.code, 'captcha_expired');

    const nowMs = 1_750_000_000_000;
    const staleTsRes = await invokeEdge(
      {
        headers: { authorization: 'Bearer recovery-jwt-token' },
        body: { action: 'reset_password', captchaToken: 'tok-stale-ts' }
      },
      buildEdgeDeps({
        now: () => nowMs,
        turnstilePayload: {
          success: true,
          action: 'reset_password',
          hostname: 'xos-chi.vercel.app',
          challenge_ts: new Date(nowMs - 600_000).toISOString()
        }
      })
    );
    assert.strictEqual(staleTsRes.status, 403);
    assert.strictEqual(staleTsRes.body.code, 'captcha_expired');
  });

  await t.test('5. Bot reusing previously submitted CAPTCHA token is blocked (403 captcha_replay)', async () => {
    const deps = buildEdgeDeps();
    const first = await invokeEdge(
      { body: { action: 'login', email: 'legit@example.com', password: 'Password123!', captchaToken: 'single-use-tok-1' } },
      deps
    );
    assert.strictEqual(first.status, 200);
    assert.strictEqual(upstreamAuthCalls, 1);
    assert.strictEqual(turnstileVerifyCalls, 0);
    assert.deepStrictEqual(capturedGoTruePayloads[0]?.body.gotrue_meta_security, {
      captcha_token: 'single-use-tok-1'
    });

    const replay = await invokeEdge(
      { body: { action: 'login', email: 'legit@example.com', password: 'Password123!', captchaToken: 'single-use-tok-1' } },
      deps
    );
    assert.strictEqual(replay.status, 403);
    assert.strictEqual(replay.body.code, 'captcha_replay');
    assert.strictEqual(upstreamAuthCalls, 1);
  });

  await t.test('6. Direct API bypass, non-object JSON arrays, GET method, & open-redirect manipulation blocked/sanitized', async () => {
    let capturedRedirectTo = '';
    let capturedSignupBody: Record<string, unknown> = {};
    let directVerifyCalls = 0;
    const deps: EdgeAuthDeps = {
      env: {
        SUPABASE_URL: 'https://mock-project.supabase.co',
        SUPABASE_ANON_KEY: 'mock-anon-key',
        TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA'
      },
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.startsWith('https://challenges.cloudflare.com/')) {
          directVerifyCalls += 1;
          return new Response(JSON.stringify({ success: true, action: 'signup', hostname: 'xos-chi.vercel.app' }), { status: 200 });
        }
        capturedRedirectTo = url;
        capturedSignupBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        return new Response(JSON.stringify({ id: USER_A, identities: [{ id: '1' }] }), { status: 200 });
      }
    };

    const getRes = await invokeEdge({ method: 'GET' }, deps);
    assert.strictEqual(getRes.status, 405);

    const arrRes = await invokeEdge({ body: ['evil'] }, deps);
    assert.strictEqual(arrRes.status, 400);

    const badAction = await invokeEdge({ body: { action: 'unknown_override', email: 'a@b.com' } }, deps);
    assert.strictEqual(badAction.status, 400);

    const signupOpenRedirectAttempt = await invokeEdge(
      {
        body: {
          action: 'signup',
          email: 'user@example.com',
          password: 'Password123!',
          fullName: 'Legit User',
          redirectTo: 'https://evil-attacker.example/steal',
          captchaToken: 'tok-redirect-check'
        }
      },
      deps
    );
    assert.strictEqual(signupOpenRedirectAttempt.status, 200);
    assert.strictEqual(directVerifyCalls, 0);
    assert.deepStrictEqual(capturedSignupBody.gotrue_meta_security, { captcha_token: 'tok-redirect-check' });
    assert.ok(
      capturedRedirectTo.includes(encodeURIComponent('https://xos-chi.vercel.app/auth/callback')),
      `Untrusted redirectTo must be replaced by allowlisted callback (got: ${capturedRedirectTo})`
    );
    assert.ok(!capturedRedirectTo.includes('evil-attacker.example'));
  });

  await t.test('7. Repeated login attempts trigger server-side brute-force rate limit (429 + Retry-After)', async () => {
    const deps = buildEdgeDeps({ authStatus: 401 });

    for (let i = 1; i <= 8; i++) {
      const r = await invokeEdge(
        {
          headers: { 'x-forwarded-for': '203.0.113.50' },
          body: { action: 'login', email: 'victim@example.com', password: `WrongPass${i}!`, captchaToken: `tok-brute-${i}` }
        },
        deps
      );
      assert.strictEqual(r.status, 401);
    }

    const throttled = await invokeEdge(
      {
        headers: { 'x-forwarded-for': '203.0.113.50' },
        body: { action: 'login', email: 'victim@example.com', password: 'WrongPass9!', captchaToken: 'tok-brute-9' }
      },
      deps
    );
    assert.strictEqual(throttled.status, 429);
    assert.strictEqual(throttled.body.code, 'rate_limited');
    assert.ok(Number(throttled.headers.get('retry-after')) > 0);
  });

  await t.test('8. Repeated signup attempts trigger rate limit (429) while preserving anti-enumeration on duplicates', async () => {
    const deps = buildEdgeDeps({ authSignupDuplicate: true });

    for (let i = 1; i <= 3; i++) {
      const r = await invokeEdge(
        {
          headers: { 'x-forwarded-for': '203.0.113.51' },
          body: {
            action: 'signup',
            email: 'target@example.com',
            password: 'StrongPassword1!',
            fullName: 'Existing User',
            captchaToken: `tok-signup-${i}`
          }
        },
        deps
      );
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.needsEmailVerification, true);
    }

    const blocked = await invokeEdge(
      {
        headers: { 'x-forwarded-for': '203.0.113.51' },
        body: {
          action: 'signup',
          email: 'target@example.com',
          password: 'StrongPassword1!',
          fullName: 'Existing User',
          captchaToken: 'tok-signup-4'
        }
      },
      deps
    );
    assert.strictEqual(blocked.status, 429);
    assert.strictEqual(blocked.body.code, 'rate_limited');
  });

  await t.test('9. Password-reset abuse triggers 60s cooldown (429) and unauthenticated reset_password returns 401', async () => {
    const deps = buildEdgeDeps();

    const firstReset = await invokeEdge(
      {
        headers: { 'x-forwarded-for': '203.0.113.52' },
        body: { action: 'forgot_password', email: 'victim@example.com', captchaToken: 'tok-reset-1' }
      },
      deps
    );
    assert.strictEqual(firstReset.status, 200);

    const rapidAbuse = await invokeEdge(
      {
        headers: { 'x-forwarded-for': '203.0.113.52' },
        body: { action: 'forgot_password', email: 'victim@example.com', captchaToken: 'tok-reset-2' }
      },
      deps
    );
    assert.strictEqual(rapidAbuse.status, 429);
    assert.strictEqual(rapidAbuse.body.code, 'rate_limited');

    const unauthPasswordUpdate = await invokeEdge(
      {
        headers: { 'x-forwarded-for': '203.0.113.52' },
        body: { action: 'reset_password', captchaToken: 'tok-update-no-jwt' }
      },
      buildEdgeDeps({ turnstilePayload: { success: true, action: 'reset_password', hostname: 'xos-chi.vercel.app' } })
    );
    assert.strictEqual(unauthPasswordUpdate.status, 401);
  });

  await t.test('10. Concurrent duplicate submissions allow at most one token claim and block concurrent races', async () => {
    const deps = buildEdgeDeps();

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        invokeEdge(
          {
            headers: { 'x-forwarded-for': `203.0.113.${60 + idx}` },
            body: {
              action: 'login',
              email: 'concurrent@example.com',
              password: 'Password123!',
              captchaToken: 'shared-concurrent-turnstile-token'
            }
          },
          deps
        )
      )
    );

    const okCount = results.filter(r => r.status === 200).length;
    const replayCount = results.filter(r => r.status === 403 && r.body.code === 'captcha_replay').length;
    assert.strictEqual(okCount, 1);
    assert.strictEqual(replayCount, 4);
    assert.strictEqual(upstreamAuthCalls, 1, 'GoTrue must only receive one execution for identical concurrent tokens');
    assert.strictEqual(turnstileVerifyCalls, 0, 'login must not pre-consume tokens via Cloudflare siteverify');
  });

  await t.test('11. CAPTCHA provider unavailable / 500 / missing secret fails CLOSED (503)', async () => {
    const missingSecretReset = await invokeEdge(
      {
        headers: { authorization: 'Bearer recovery-jwt-token' },
        body: { action: 'reset_password', captchaToken: 'tok-reset-missing-secret' }
      },
      buildEdgeDeps({ turnstileSecret: '' })
    );
    assert.strictEqual(missingSecretReset.status, 503);
    assert.strictEqual(missingSecretReset.body.code, 'captcha_unavailable');
    assert.strictEqual(upstreamAuthCalls, 0);

    // GoTrue-proxied actions (login/signup/magic_link) verify CAPTCHA inside GoTrue via gotrue_meta_security
    // and must NOT fail 503 solely because TURNSTILE_SECRET_KEY is absent from Edge Secrets
    const loginWithoutEdgeTurnstileSecret = await invokeEdge(
      { body: { action: 'login', email: 'u@example.com', password: 'Password123!', captchaToken: 'tok-login-no-edge-secret' } },
      buildEdgeDeps({ turnstileSecret: '' })
    );
    assert.strictEqual(loginWithoutEdgeTurnstileSecret.status, 200);
    assert.strictEqual(upstreamAuthCalls, 1);


    const outageRes = await invokeEdge(
      {
        headers: { authorization: 'Bearer recovery-jwt-token' },
        body: { action: 'reset_password', captchaToken: 'tok-2' }
      },
      buildEdgeDeps({ turnstileError: true })
    );
    assert.strictEqual(outageRes.status, 503);
    assert.strictEqual(outageRes.body.code, 'captcha_unavailable');

    const server500Res = await invokeEdge(
      {
        headers: { authorization: 'Bearer recovery-jwt-token' },
        body: { action: 'reset_password', captchaToken: 'tok-3' }
      },
      buildEdgeDeps({ turnstileStatus: 500 })
    );
    assert.strictEqual(server500Res.status, 503);
    assert.strictEqual(server500Res.body.code, 'captcha_unavailable');

    const goTrueCaptcha500 = await invokeEdge(
      { body: { action: 'magic_link', email: 'u@example.com', captchaToken: 'tok-4' } },
      buildEdgeDeps({
        goTrueCaptchaStatus: 500,
        goTrueCaptchaFailureMsg: 'captcha protection: verification provider temporarily unavailable'
      })
    );
    assert.strictEqual(goTrueCaptcha500.status, 503);
    assert.strictEqual(goTrueCaptcha500.body.code, 'captcha_unavailable');
  });

  await t.test('12. Legitimate users complete all Turnstile-verified auth actions with single authoritative CAPTCHA verification', async () => {
    const actions = [
      { action: 'login', token: 'valid-login-1', extra: { password: 'Password123!' } },
      { action: 'signup', token: 'valid-signup-1', extra: { password: 'Password123!', fullName: 'Legit User' } },
      { action: 'magic_link', token: 'valid-magic-1', extra: {} },
      { action: 'forgot_password', token: 'valid-forgot-1', extra: {} },
      { action: 'resend_verification', token: 'valid-resend-1', extra: {} }
    ] as const;

    const deps = buildEdgeDeps({
      turnstilePayload: { success: true, action: 'reset_password', hostname: 'xos-chi.vercel.app' }
    });

    for (const item of actions) {
      const res = await invokeEdge(
        {
          headers: { 'x-forwarded-for': '203.0.113.99' },
          body: {
            action: item.action,
            email: 'legit-user@example.com',
            captchaToken: item.token,
            ...item.extra
          }
        },
        deps
      );
      assert.strictEqual(res.status, 200, `Expected 200 for ${item.action}`);
    }

    assert.strictEqual(
      turnstileVerifyCalls,
      0,
      'GoTrue-proxied actions must forward token in gotrue_meta_security without pre-consuming via Cloudflare siteverify'
    );
    assert.strictEqual(capturedGoTruePayloads.length, 5);
    actions.forEach((item, idx) => {
      assert.deepStrictEqual(capturedGoTruePayloads[idx]?.body.gotrue_meta_security, {
        captcha_token: item.token
      });
    });

    const resetRes = await invokeEdge(
      {
        headers: {
          'x-forwarded-for': '203.0.113.99',
          authorization: 'Bearer recovery-jwt-token'
        },
        body: { action: 'reset_password', captchaToken: 'valid-reset-pw-1' }
      },
      deps
    );
    assert.strictEqual(resetRes.status, 200);
    assert.strictEqual(resetRes.body.verified, true);
    assert.strictEqual(turnstileVerifyCalls, 1, 'reset_password verifies via Cloudflare siteverify directly');
  });
});

test('Environment Variable Architecture Audit, Frontend Turnstile Integration & Config Hygiene', () => {
  const prevSiteKey = process.env.VITE_TURNSTILE_SITE_KEY;
  process.env.VITE_TURNSTILE_SITE_KEY = '0x4AAAAAAATestSiteKey';
  assert.strictEqual(getTurnstileSiteKey(), '0x4AAAAAAATestSiteKey');
  assert.strictEqual(isTurnstileEnabled(), true);
  process.env.VITE_TURNSTILE_SITE_KEY = '';
  assert.strictEqual(isTurnstileEnabled(), false);
  if (prevSiteKey === undefined) delete process.env.VITE_TURNSTILE_SITE_KEY;
  else process.env.VITE_TURNSTILE_SITE_KEY = prevSiteKey;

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

  // Architecture invariant: TURNSTILE_SECRET_KEY exists ONLY in Supabase Edge Function
  assert.ok(!fs.existsSync(path.join(ROOT_DIR, 'api/auth/gateway.ts')), 'Duplicate Vercel gateway.ts removed');
  assert.ok(!fs.existsSync(path.join(ROOT_DIR, 'api/_lib/authSecurity.ts')), 'Duplicate Vercel authSecurity.ts removed');

  const envExample = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8');
  assert.ok(envExample.includes('VITE_TURNSTILE_SITE_KEY='), '.env.example keeps VITE_TURNSTILE_SITE_KEY');
  assert.ok(!envExample.includes('VITE_AUTH_GATEWAY_URL'), 'Obsolete VITE_AUTH_GATEWAY_URL removed from .env.example');
  assert.ok(!/^TURNSTILE_SECRET_KEY=/m.test(envExample), 'TURNSTILE_SECRET_KEY not duplicated as Vercel env var in .env.example');
  assert.ok(!/^TURNSTILE_ALLOWED_HOSTNAMES=/m.test(envExample), 'TURNSTILE_ALLOWED_HOSTNAMES not duplicated in Vercel .env.example');

  const authCtxSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/context/AuthContext.tsx'), 'utf8');
  assert.ok(authCtxSrc.includes('/functions/v1/auth-captcha-gate'), 'AuthContext calls Supabase Edge Function auth-captcha-gate');
  assert.ok(!authCtxSrc.includes('VITE_AUTH_GATEWAY_URL'), 'AuthContext removes obsolete VITE_AUTH_GATEWAY_URL');
  assert.ok(!authCtxSrc.includes('TURNSTILE_SECRET_KEY'), 'AuthContext never references TURNSTILE_SECRET_KEY');

  const edgeSrc = fs.readFileSync(path.join(ROOT_DIR, 'supabase/functions/auth-captcha-gate/index.ts'), 'utf8');
  assert.ok(
    edgeSrc.includes('https://challenges.cloudflare.com/turnstile/v0/siteverify') &&
      edgeSrc.includes('gotrue_meta_security: { captcha_token: rawToken }') &&
      edgeSrc.includes("getEnv('TURNSTILE_SECRET_KEY', deps)") &&
      edgeSrc.includes('xos_consume_auth_captcha_token') &&
      edgeSrc.includes('xos_check_auth_rate_limit') &&
      !edgeSrc.includes('AUTH_FORWARD_TURNSTILE_TO_GOTRUE')
  );

  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'server.ts'), 'utf8');
  assert.ok(!serverSrc.includes('/api/auth/gateway'), 'Express server removes duplicate /api/auth/gateway route');
  assert.ok(serverSrc.includes('https://challenges.cloudflare.com'), 'Express CSP preserves Cloudflare Turnstile');

  const vercelJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
  assert.ok(!vercelJson.functions?.['api/auth/*.ts'], 'vercel.json removes obsolete api/auth/*.ts function config');
  const globalHeaders = vercelJson.headers.find((h: { source: string }) => h.source === '/(.*)')?.headers || [];
  const csp = globalHeaders.find((h: { key: string }) => h.key === 'Content-Security-Policy')?.value || '';
  assert.ok(csp.includes("script-src 'self' https://challenges.cloudflare.com"));
  assert.ok(csp.includes('frame-src https://challenges.cloudflare.com'));
  assert.ok(csp.includes('https://challenges.cloudflare.com') && csp.includes('https://*.supabase.co'));
});

test('Turnstile Preview Framing, Hostname Allowlist & Error Classification Hardening', async () => {
  resetEdgeAuthSecurityStateForTests();

  // 1. Dedicated AI Studio Cloud Run hostnames and production Vercel hostname allowed; broad aistudio.google.com & arbitrary subdomains rejected
  const prodHosts = resolveAllowedEdgeHostnames('https://xos-chi.vercel.app');
  assert.ok(prodHosts.includes('xos-chi.vercel.app'));
  assert.ok(prodHosts.includes('ais-dev-zael5qenhzfmt5i63xak64-592094643529.asia-east1.run.app'));
  assert.ok(prodHosts.includes('ais-pre-zael5qenhzfmt5i63xak64-592094643529.asia-east1.run.app'));
  assert.ok(!prodHosts.includes('aistudio.google.com'), 'Broad aistudio.google.com must never be allowlisted');

  const spoofedHosts = resolveAllowedEdgeHostnames('https://evil-attacker.run.app', {
    env: { TURNSTILE_ALLOWED_HOSTNAMES: 'aistudio.google.com,xos-chi.vercel.app' }
  });
  assert.ok(!spoofedHosts.includes('evil-attacker.run.app'), 'Unrelated .run.app origins must not be added dynamically');
  assert.ok(!spoofedHosts.includes('aistudio.google.com'), 'aistudio.google.com must be stripped even if configured');

  // 2. CORS preflight rejects broad aistudio.google.com and unrelated third-party .vercel.app/.run.app while allowing dedicated preview & prod
  const allowedOriginRes = await invokeEdge(
    {
      method: 'OPTIONS',
      headers: { origin: 'https://ais-dev-zael5qenhzfmt5i63xak64-592094643529.asia-east1.run.app' }
    },
    { env: { SUPABASE_URL: 'https://mock.supabase.co', SUPABASE_ANON_KEY: 'anon', TURNSTILE_SECRET_KEY: 'secret' } }
  );
  assert.strictEqual(
    allowedOriginRes.headers.get('access-control-allow-origin'),
    'https://ais-dev-zael5qenhzfmt5i63xak64-592094643529.asia-east1.run.app'
  );

  const rejectedAistudioRes = await invokeEdge(
    { method: 'OPTIONS', headers: { origin: 'https://aistudio.google.com' } },
    { env: { SUPABASE_URL: 'https://mock.supabase.co', SUPABASE_ANON_KEY: 'anon', TURNSTILE_SECRET_KEY: 'secret' } }
  );
  assert.strictEqual(rejectedAistudioRes.headers.get('access-control-allow-origin'), null);

  const rejectedEvilRunApp = await invokeEdge(
    { method: 'OPTIONS', headers: { origin: 'https://evil-clone.run.app' } },
    { env: { SUPABASE_URL: 'https://mock.supabase.co', SUPABASE_ANON_KEY: 'anon', TURNSTILE_SECRET_KEY: 'secret' } }
  );
  assert.strictEqual(rejectedEvilRunApp.headers.get('access-control-allow-origin'), null);

  // 3. invalid-input-secret from either Cloudflare siteverify (reset_password) or GoTrue (login) fails CLOSED (503 captcha_unavailable)
  const badSecretResetRes = await invokeEdge(
    {
      headers: { authorization: 'Bearer recovery-jwt-token' },
      body: { action: 'reset_password', captchaToken: 'tok-bad-secret-reset' }
    },
    {
      env: { SUPABASE_URL: 'https://mock.supabase.co', SUPABASE_ANON_KEY: 'anon', TURNSTILE_SECRET_KEY: 'wrong-secret' },
      fetchImpl: async (input) => {
        const u = String(input);
        if (u.endsWith('/auth/v1/user')) {
          return new Response(JSON.stringify({ id: USER_A, email: 'legit@example.com' }), { status: 200 });
        }
        if (u.startsWith('https://challenges.cloudflare.com/')) {
          return new Response(JSON.stringify({ success: false, 'error-codes': ['invalid-input-secret'] }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }
    }
  );
  assert.strictEqual(badSecretResetRes.status, 503);
  assert.strictEqual(badSecretResetRes.body.code, 'captcha_unavailable');

  const badSecretLoginRes = await invokeEdge(
    { body: { action: 'login', email: 'legit@example.com', password: 'Password123!', captchaToken: 'tok-bad-secret-login' } },
    {
      env: { SUPABASE_URL: 'https://mock.supabase.co', SUPABASE_ANON_KEY: 'anon', TURNSTILE_SECRET_KEY: 'secret' },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            code: 400,
            error_code: 'captcha_failed',
            msg: 'captcha protection: request disallowed (invalid-input-secret)'
          }),
          { status: 400 }
        )
    }
  );
  assert.strictEqual(badSecretLoginRes.status, 503);
  assert.strictEqual(badSecretLoginRes.body.code, 'captcha_unavailable');

  // 4. Turnstile frontend error classification & retry/iframe diagnostics
  const domainErr = classifyTurnstileError('110200', { hostname: 'ais-dev-demo.asia-east1.run.app' });
  assert.strictEqual(domainErr.kind, 'unauthorized_domain');
  assert.ok(domainErr.message.includes('ais-dev-demo.asia-east1.run.app'));

  const sitekeyErr = classifyTurnstileError('110100');
  assert.strictEqual(sitekeyErr.kind, 'invalid_sitekey');

  const iframeErr = classifyTurnstileError('300010', { isEmbedded: true });
  assert.strictEqual(iframeErr.kind, 'iframe_blocked');
  assert.ok(iframeErr.message.toLowerCase().includes('new tab'));

  const networkErr = classifyTurnstileError(null, { scriptLoadFailed: true });
  assert.strictEqual(networkErr.kind, 'network');

  // 5. server.ts allows AI Studio preview framing only on preview/dev contexts while keeping strict CSP for production
  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'server.ts'), 'utf8');
  assert.ok(serverSrc.includes('PRODUCTION_CSP_STRICT'));
  assert.ok(serverSrc.includes("frame-ancestors 'self' https://aistudio.google.com"));
  assert.ok(serverSrc.includes('isPreviewFramingContext'));

  // 6. AuthContext maps duplicate client tokens & hostname mismatch clearly and validates redirects
  const authCtxSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/context/AuthContext.tsx'), 'utf8');
  assert.ok(authCtxSrc.includes('claimClientCaptchaToken'));
  assert.ok(
    sanitizeAuthErrorMessage({ message: 'captcha_hostname_mismatch' }).includes('hostname could not be validated')
  );
  assert.strictEqual(
    getValidatedOAuthRedirectUrl('null'),
    'https://xos-chi.vercel.app/auth/callback',
    'Opaque null frame origins must safely fall back to canonical callback URL'
  );
  assert.strictEqual(
    getValidatedOAuthRedirectUrl('https://attacker.example'),
    'https://xos-chi.vercel.app/auth/callback'
  );

  // 7. ForgotPasswordView handles lowercase/mixed-case CAPTCHA & operational errors without false success dispatch
  const forgotSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/components/auth/ForgotPasswordView.tsx'), 'utf8');
  assert.ok(
    forgotSrc.includes("lowerError.includes('security verification')") &&
      forgotSrc.includes("lowerError.includes('expired')") &&
      forgotSrc.includes("lowerError.includes('unavailable')"),
    'ForgotPasswordView must classify lowercase CAPTCHA expired/unavailable errors as operational errors'
  );

  for (const viewFile of [
    'src/components/auth/LoginView.tsx',
    'src/components/auth/SignUpView.tsx',
    'src/components/auth/MagicLinkView.tsx',
    'src/components/auth/ForgotPasswordView.tsx',
    'src/components/auth/VerifyEmailView.tsx',
    'src/components/auth/ResetPasswordView.tsx'
  ]) {
    const viewSrc = fs.readFileSync(path.join(ROOT_DIR, viewFile), 'utf8');
    assert.ok(
      viewSrc.includes(".toLowerCase().includes('security verification')"),
      `${viewFile} must clear stale CAPTCHA banners case-insensitively`
    );
  }
});

test('Pre-CAPTCHA DoS Protection: Bots Without Valid CAPTCHA Cannot Lock Out Victim Emails', async () => {
  resetEdgeAuthSecurityStateForTests();
  let upstreamCalls = 0;

  const makeMockFetch = (turnstileSuccess: boolean): typeof fetch => {
    return async (input, init) => {
      const url = String(input);
      if (url.startsWith('https://challenges.cloudflare.com/')) {
        throw new Error('forgot_password must verify CAPTCHA via GoTrue gotrue_meta_security, not pre-consume siteverify');
      }
      upstreamCalls += 1;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const token = (body.gotrue_meta_security as { captcha_token?: string } | undefined)?.captcha_token;
      if (!turnstileSuccess || !token) {
        return new Response(
          JSON.stringify({
            code: 400,
            error_code: 'captcha_failed',
            msg: 'captcha protection: request disallowed (invalid-input-response)'
          }),
          { status: 400 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };
  };

  // Bot sends 4 requests without token and 4 with invalid forged tokens across IPs targeting victim@example.com
  for (let i = 0; i < 4; i++) {
    const noTok = await invokeEdge(
      {
        headers: { 'x-forwarded-for': `198.51.100.${10 + i}` },
        body: { action: 'forgot_password', email: 'victim-protected@example.com' }
      },
      {
        fetchImpl: makeMockFetch(false),
        env: { SUPABASE_URL: 'https://mock.supabase.co', SUPABASE_ANON_KEY: 'anon', TURNSTILE_SECRET_KEY: 'secret' }
      }
    );
    assert.strictEqual(noTok.status, 400);
    assert.strictEqual(noTok.body.code, 'captcha_required');

    const forgedTok = await invokeEdge(
      {
        headers: { 'x-forwarded-for': `198.51.100.${20 + i}` },
        body: { action: 'forgot_password', email: 'victim-protected@example.com', captchaToken: `forged-tok-${i}` }
      },
      {
        fetchImpl: makeMockFetch(false),
        env: { SUPABASE_URL: 'https://mock.supabase.co', SUPABASE_ANON_KEY: 'anon', TURNSTILE_SECRET_KEY: 'secret' }
      }
    );
    assert.strictEqual(forgedTok.status, 403);
    assert.strictEqual(forgedTok.body.code, 'captcha_failed');
  }
  assert.strictEqual(upstreamCalls, 4, 'Missing-token requests blocked pre-GoTrue; forged-token rejections never exhaust email quota');

  // Legitimate user with a valid Turnstile token still succeeds cleanly without being locked out by bots
  const legitRes = await invokeEdge(
    {
      headers: { 'x-forwarded-for': '203.0.113.150' },
      body: { action: 'forgot_password', email: 'victim-protected@example.com', captchaToken: 'valid-victim-tok-1' }
    },
    {
      fetchImpl: makeMockFetch(true),
      env: { SUPABASE_URL: 'https://mock.supabase.co', SUPABASE_ANON_KEY: 'anon', TURNSTILE_SECRET_KEY: 'secret' }
    }
  );
  assert.strictEqual(legitRes.status, 200);
  assert.strictEqual(upstreamCalls, 5);
});

test('PKCE Bridging, Recovery Detection, Magic Link & Email Error Distinction, & No-CAPTCHA Logout Lifecycle', async () => {
  resetEdgeAuthSecurityStateForTests();

  const forwardedBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
  let directVerifyCalls = 0;
  const validChallenge = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcdefg';
  const deps: EdgeAuthDeps = {
    env: {
      SUPABASE_URL: 'https://mock-project.supabase.co',
      SUPABASE_ANON_KEY: 'mock-anon-key',
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA'
    },
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.startsWith('https://challenges.cloudflare.com/')) {
        directVerifyCalls += 1;
        return new Response(JSON.stringify({ success: true, hostname: 'xos-chi.vercel.app' }), { status: 200 });
      }
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      forwardedBodies.push({ url, body: parsedBody });
      return new Response(JSON.stringify({ id: USER_A, identities: [{ id: '1' }] }), { status: 200 });
    }
  };

  // 1. Edge gateway forwards validated s256 PKCE code_challenge and gotrue_meta_security to GoTrue for email flows
  const pkceActions = ['signup', 'magic_link', 'forgot_password', 'resend_verification'] as const;
  for (let i = 0; i < pkceActions.length; i++) {
    const action = pkceActions[i];
    const res = await invokeEdge(
      {
        headers: { 'x-forwarded-for': `198.51.100.${100 + i}` },
        body: {
          action,
          email: `pkce-${i}@example.com`,
          ...(action === 'signup' ? { password: 'Password123!', fullName: 'PKCE User' } : {}),
          captchaToken: `pkce-tok-${i}`,
          codeChallenge: validChallenge,
          codeChallengeMethod: 's256'
        }
      },
      deps
    );
    assert.strictEqual(res.status, 200, `PKCE action ${action} should succeed`);
  }
  assert.strictEqual(directVerifyCalls, 0);
  assert.strictEqual(forwardedBodies.length, 4);
  forwardedBodies.forEach((call, idx) => {
    assert.strictEqual(call.body.code_challenge, validChallenge);
    assert.strictEqual(call.body.code_challenge_method, 's256');
    assert.deepStrictEqual(call.body.gotrue_meta_security, { captcha_token: `pkce-tok-${idx}` });
  });

  // 2. Magic Link GoTrue error classification distinguishes captcha_failed vs email_not_authorized vs SMTP email_delivery_failed
  const makeOtpErrorDeps = (status: number, payload: Record<string, unknown>): EdgeAuthDeps => ({
    env: {
      SUPABASE_URL: 'https://mock-project.supabase.co',
      SUPABASE_ANON_KEY: 'mock-anon-key',
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA'
    },
    fetchImpl: async () => new Response(JSON.stringify(payload), { status })
  });

  const magicCaptchaErr = await invokeEdge(
    { body: { action: 'magic_link', email: 'err1@example.com', captchaToken: 'tok-err-captcha' } },
    makeOtpErrorDeps(400, { code: 400, error_code: 'captcha_failed', msg: 'captcha protection: request disallowed (invalid-input-response)' })
  );
  assert.strictEqual(magicCaptchaErr.status, 403);
  assert.strictEqual(magicCaptchaErr.body.code, 'captcha_failed');

  const magicEmailRestrictedErr = await invokeEdge(
    { body: { action: 'magic_link', email: 'err2@example.com', captchaToken: 'tok-err-sender' } },
    makeOtpErrorDeps(400, { code: 400, error_code: 'email_address_not_authorized', msg: 'Email address external@example.com cannot be used as it is not authorized' })
  );
  assert.strictEqual(magicEmailRestrictedErr.status, 400);
  assert.strictEqual(magicEmailRestrictedErr.body.code, 'email_not_authorized');
  assert.ok(String(magicEmailRestrictedErr.body.error).includes('sender restrictions'));
  assert.strictEqual(
    sanitizeAuthErrorMessage(String(magicEmailRestrictedErr.body.error)),
    String(magicEmailRestrictedErr.body.error)
  );

  const magicSmtpErr = await invokeEdge(
    { body: { action: 'magic_link', email: 'err3@example.com', captchaToken: 'tok-err-smtp' } },
    makeOtpErrorDeps(500, { code: 500, msg: 'Error sending magic link email: SMTP dial failed' })
  );
  assert.strictEqual(magicSmtpErr.status, 502);
  assert.strictEqual(magicSmtpErr.body.code, 'email_delivery_failed');
  assert.ok(String(magicSmtpErr.body.error).includes('Email delivery failed'));
  assert.strictEqual(
    sanitizeAuthErrorMessage(String(magicSmtpErr.body.error)),
    String(magicSmtpErr.body.error)
  );

  // 3. Reject downgraded/plain or malformed PKCE challenge parameters before hitting Turnstile or GoTrue
  const plainDowngrade = await invokeEdge(
    {
      body: {
        action: 'magic_link',
        email: 'pkce-bad@example.com',
        captchaToken: 'pkce-tok-bad',
        codeChallenge: validChallenge,
        codeChallengeMethod: 'plain'
      }
    },
    deps
  );
  assert.strictEqual(plainDowngrade.status, 400);
  assert.strictEqual(plainDowngrade.body.code, 'invalid_pkce_challenge');

  const shortChallenge = await invokeEdge(
    {
      body: {
        action: 'forgot_password',
        email: 'pkce-short@example.com',
        captchaToken: 'pkce-tok-short',
        codeChallenge: 'too-short',
        codeChallengeMethod: 's256'
      }
    },
    deps
  );
  assert.strictEqual(shortChallenge.status, 400);
  assert.strictEqual(shortChallenge.body.code, 'invalid_pkce_challenge');

  // 4. Frontend AuthContext bridges xos_auth_session-code-verifier, AuthCallbackView checks redirectType, and errors remain distinct
  const authCtxSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/context/AuthContext.tsx'), 'utf8');
  assert.ok(
    authCtxSrc.includes('preparePkceChallengeForGateway') &&
      authCtxSrc.includes('rollbackPkceVerifierIfUnused') &&
      authCtxSrc.includes('xos_auth_session-code-verifier'),
    'AuthContext must generate and manage PKCE verifier/challenge across email gateway calls'
  );

  const callbackSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/components/auth/AuthCallbackView.tsx'), 'utf8');
  assert.ok(
    callbackSrc.includes("dataRedirectType === 'recovery'"),
    'AuthCallbackView must check PKCE redirectType === recovery alongside URL type'
  );

  const pkceMissingMsg = sanitizeAuthErrorMessage({
    message: 'PKCE code verifier not found in storage. Both auth code and code verifier should be non-empty.'
  });
  assert.ok(
    !pkceMissingMsg.includes('Google') && pkceMissingMsg.includes('same browser'),
    `Generic PKCE missing-verifier error must not blame Google Sign-In (got: ${pkceMissingMsg})`
  );
  const oauthStateMsg = sanitizeAuthErrorMessage({ message: 'flow_state_expired' });
  assert.ok(oauthStateMsg.includes('Google sign-in'));

  // 5. Logout in SettingsView calls signOut directly without gating on CAPTCHA
  const settingsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/components/settings/SettingsView.tsx'), 'utf8');
  assert.ok(settingsSrc.includes('signOut()') && !settingsSrc.includes('TurnstileWidget'));
});
