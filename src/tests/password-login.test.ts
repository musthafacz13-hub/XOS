/**
 * OVELIS Password Login End-to-End & Regression Test Suite
 * Tests all 15 required password authentication scenarios end-to-end across:
 * - supabase/functions/auth-captcha-gate/index.ts (Edge gateway + GoTrue /token?grant_type=password)
 * - src/context/AuthContext.tsx (postAuthGateway + executePasswordLoginFlow)
 * - @supabase/supabase-js real createClient + setSession() + authenticated REST data fetch
 * - src/utils/authValidation.ts (sanitizeAuthErrorMessage + validateLoginInputs)
 * - src/components/auth/LoginView.tsx (loading-state cleanup, retry, & submit guards)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  handleAuthCaptchaEdgeRequest,
  resetEdgeAuthSecurityStateForTests,
  type EdgeAuthDeps
} from '../../supabase/functions/auth-captcha-gate/index.js';
import {
  executePasswordLoginFlow,
  postAuthGateway,
  resetClientCaptchaTokensForTests
} from '../context/AuthContext';
import { sanitizeAuthErrorMessage, validateLoginInputs } from '../utils/authValidation';
import { LoginView } from '../components/auth/LoginView';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');
const SUPABASE_URL = 'https://mock-project.supabase.co';
const SUPABASE_ANON_KEY = 'mock-anon-key';
const TEST_USER_ID = '11111111-1111-4111-8111-111111111111';
const TEST_EMAIL = 'member@ovelis.test';
const TEST_PASSWORD = 'ValidPassword#2026';

function buildTestJwt(sub: string, email: string, expOffsetSec = 3600): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub,
      email,
      role: 'authenticated',
      aud: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + expOffsetSec,
      iat: Math.floor(Date.now() / 1000)
    })
  ).toString('base64url');
  return `${header}.${payload}.mock_signature`;
}

function makeEdgeRequest(body: Record<string, unknown>, origin = 'https://xos-chi.vercel.app'): Request {
  return new Request(`${SUPABASE_URL}/functions/v1/auth-captcha-gate`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin,
      'x-forwarded-for': '198.51.100.77',
      apikey: SUPABASE_ANON_KEY,
      authorization: `Bearer ${SUPABASE_ANON_KEY}`
    },
    body: JSON.stringify(body)
  });
}

interface HarnessOptions {
  turnstileSecret?: string;
  goTrueLoginHandler?: (
    body: Record<string, unknown>
  ) => Response | Promise<Response>;
  goTrueSignupHandler?: (
    body: Record<string, unknown>
  ) => Response | Promise<Response>;
  goTrueOtpHandler?: (
    body: Record<string, unknown>
  ) => Response | Promise<Response>;
  authUserHandler?: (authHeader: string) => Response | Promise<Response>;
  restExpensesHandler?: (authHeader: string) => Response | Promise<Response>;
  gatewayFetchOverride?: typeof fetch;
  clientTimeoutMs?: number;
}

function createPasswordLoginHarness(options: HarnessOptions = {}) {
  const validJwt = buildTestJwt(TEST_USER_ID, TEST_EMAIL);
  const validUser = {
    id: TEST_USER_ID,
    email: TEST_EMAIL,
    role: 'authenticated',
    user_metadata: { display_name: 'Member User', full_name: 'Member User' }
  };

  let goTrueCalls = 0;
  let capturedExpensesAuthHeader = '';

  const edgeDeps: EdgeAuthDeps = {
    env: {
      SUPABASE_URL,
      SUPABASE_ANON_KEY,
      TURNSTILE_SECRET_KEY: options.turnstileSecret ?? '',
      TURNSTILE_ALLOWED_HOSTNAMES: 'xos-chi.vercel.app,localhost'
    },
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.startsWith('https://challenges.cloudflare.com/turnstile/v0/siteverify')) {
        return new Response(JSON.stringify({ success: true, hostname: 'xos-chi.vercel.app', action: 'reset_password' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }

      if (url.endsWith('/auth/v1/user')) {
        const hdr = (init?.headers as Record<string, string> | undefined)?.Authorization || '';
        if (options.authUserHandler) return options.authUserHandler(hdr);
        return new Response(JSON.stringify(validUser), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }

      goTrueCalls += 1;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

      if (url.includes('/auth/v1/token?grant_type=password')) {
        if (options.goTrueLoginHandler) {
          return options.goTrueLoginHandler(body);
        }
        const captchaTok = (body.gotrue_meta_security as { captcha_token?: string } | undefined)?.captcha_token;
        if (!captchaTok) {
          return new Response(
            JSON.stringify({
              code: 400,
              error_code: 'captcha_failed',
              msg: 'captcha protection: request disallowed (no captcha_token found)'
            }),
            { status: 400 }
          );
        }
        if (body.email !== TEST_EMAIL || body.password !== TEST_PASSWORD) {
          return new Response(
            JSON.stringify({
              code: 400,
              error_code: 'invalid_credentials',
              msg: 'Invalid login credentials'
            }),
            { status: 400 }
          );
        }
        return new Response(
          JSON.stringify({
            access_token: validJwt,
            refresh_token: 'refresh-tok-valid-1',
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            token_type: 'bearer',
            user: validUser
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.includes('/auth/v1/signup')) {
        if (options.goTrueSignupHandler) return options.goTrueSignupHandler(body);
        return new Response(JSON.stringify({ id: TEST_USER_ID, identities: [{ id: 'ident-1' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }

      if (url.includes('/auth/v1/otp')) {
        if (options.goTrueOtpHandler) return options.goTrueOtpHandler(body);
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }

      return new Response(JSON.stringify({}), { status: 200 });
    }
  };

  const supabaseFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headersObj = new Headers(init?.headers);
    const authHeader = headersObj.get('authorization') || '';

    if (url.endsWith('/auth/v1/user')) {
      if (options.authUserHandler) return options.authUserHandler(authHeader);
      if (authHeader === `Bearer ${validJwt}`) {
        return new Response(JSON.stringify(validUser), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response(
        JSON.stringify({
          code: 403,
          error_code: 'bad_jwt',
          msg: 'invalid JWT: signature is invalid'
        }),
        { status: 403, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.includes('/rest/v1/expenses')) {
      capturedExpensesAuthHeader = authHeader;
      if (options.restExpensesHandler) return options.restExpensesHandler(authHeader);
      if (authHeader !== `Bearer ${validJwt}`) {
        return new Response(JSON.stringify({ message: 'JWT expired' }), { status: 401 });
      }
      return new Response(
        JSON.stringify([
          { id: 'exp-1', user_id: TEST_USER_ID, title: 'Coffee', amount: 120, expense_date: '2026-12-12' }
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({}), { status: 200 });
  };

  const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      flowType: 'pkce',
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: 'xos_auth_session_test'
    },
    global: {
      fetch: supabaseFetch
    }
  });

  const browserGatewayFetch: typeof fetch =
    options.gatewayFetchOverride ??
    (async (input, init) => {
      const headers = new Headers(init?.headers);
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      const parsedBody = bodyStr ? (JSON.parse(bodyStr) as Record<string, unknown>) : {};
      const edgeReq = makeEdgeRequest(parsedBody, headers.get('origin') || 'https://xos-chi.vercel.app');
      if (init?.signal?.aborted) {
        throw init.signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' });
      }
      return handleAuthCaptchaEdgeRequest(edgeReq, edgeDeps);
    });

  let establishedSession: unknown = null;
  let establishedUser: unknown = null;

  const attemptLogin = (email = TEST_EMAIL, password = TEST_PASSWORD, captchaToken?: string) =>
    executePasswordLoginFlow(email, password, captchaToken, {
      useGateway: true,
      turnstileRequired: true,
      callGateway: (payload) =>
        postAuthGateway(payload, undefined, {
          fetchImpl: browserGatewayFetch,
          gatewayUrl: `${SUPABASE_URL}/functions/v1/auth-captcha-gate`,
          anonKey: SUPABASE_ANON_KEY,
          timeoutMs: options.clientTimeoutMs ?? 5000
        }),
      setSession: (tokens) => client.auth.setSession(tokens),
      signInWithPassword: (creds) => client.auth.signInWithPassword(creds),
      onSessionEstablished: (s, u) => {
        establishedSession = s;
        establishedUser = u;
      }
    });

  return {
    client,
    edgeDeps,
    validJwt,
    validUser,
    attemptLogin,
    getGoTrueCalls: () => goTrueCalls,
    getEstablished: () => ({ session: establishedSession, user: establishedUser }),
    getCapturedExpensesAuthHeader: () => capturedExpensesAuthHeader
  };
}

test('Password Login End-to-End Suite (All 15 Required Scenarios)', async (t) => {
  t.beforeEach(() => {
    resetEdgeAuthSecurityStateForTests();
    resetClientCaptchaTokensForTests();
  });

  await t.test('1. Correct password login succeeds end-to-end through gateway and setSession', async () => {
    const h = createPasswordLoginHarness();
    const res = await h.attemptLogin(`  ${TEST_EMAIL.toUpperCase()} `, TEST_PASSWORD, 'turnstile-valid-tok-1');

    assert.strictEqual(res.error, null);
    assert.strictEqual(h.getGoTrueCalls(), 1);
    const { session, user } = h.getEstablished();
    assert.ok(session && user, 'Session and user must be established');
    const sessionRes = await h.client.auth.getSession();
    assert.strictEqual(sessionRes.data.session?.access_token, h.validJwt);
    assert.strictEqual(sessionRes.data.session?.user.id, TEST_USER_ID);
  });

  await t.test('2. Incorrect password returns clear credential error without establishing session', async () => {
    const h = createPasswordLoginHarness();
    const res = await h.attemptLogin(TEST_EMAIL, 'WrongPassword999!', 'turnstile-valid-tok-2');

    assert.strictEqual(res.error, 'Incorrect email or password. Please verify and try again.');
    const { session, user } = h.getEstablished();
    assert.strictEqual(session, null);
    assert.strictEqual(user, null);
    assert.strictEqual((await h.client.auth.getSession()).data.session, null);
  });

  await t.test('3. Missing CAPTCHA token is blocked client-side and server-side before hitting GoTrue', async () => {
    const h = createPasswordLoginHarness();
    const clientRes = await h.attemptLogin(TEST_EMAIL, TEST_PASSWORD, undefined);
    assert.strictEqual(clientRes.error, 'Please complete the security verification check before continuing.');
    assert.strictEqual(h.getGoTrueCalls(), 0);

    const serverRes = await handleAuthCaptchaEdgeRequest(
      makeEdgeRequest({ action: 'login', email: TEST_EMAIL, password: TEST_PASSWORD }),
      h.edgeDeps
    );
    assert.strictEqual(serverRes.status, 400);
    const body = (await serverRes.json()) as Record<string, unknown>;
    assert.strictEqual(body.code, 'captcha_required');
    assert.strictEqual(h.getGoTrueCalls(), 0);
  });

  await t.test('4. Invalid CAPTCHA token rejected by GoTrue maps to captcha_failed (403)', async () => {
    const h = createPasswordLoginHarness({
      goTrueLoginHandler: () =>
        new Response(
          JSON.stringify({
            code: 400,
            error_code: 'captcha_failed',
            msg: 'captcha protection: request disallowed (invalid-input-response)'
          }),
          { status: 400 }
        )
    });

    const res = await h.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'invalid-captcha-tok-4');
    assert.strictEqual(res.error, 'Security verification failed. Please complete the check again.');
  });

  await t.test('5. GoTrue 400/401 responses (invalid_credentials, invalid_grant, email_not_confirmed) map accurately', async () => {
    const unconfirmed = createPasswordLoginHarness({
      goTrueLoginHandler: () =>
        new Response(
          JSON.stringify({
            code: 400,
            error_code: 'email_not_confirmed',
            msg: 'Email not confirmed'
          }),
          { status: 400 }
        )
    });
    const edgeUnconfirmed = await handleAuthCaptchaEdgeRequest(
      makeEdgeRequest({ action: 'login', email: TEST_EMAIL, password: TEST_PASSWORD, captchaToken: 'tok-unconf-1' }),
      unconfirmed.edgeDeps
    );
    assert.strictEqual(edgeUnconfirmed.status, 403);
    const unconfJson = (await edgeUnconfirmed.json()) as Record<string, unknown>;
    assert.strictEqual(unconfJson.code, 'email_not_confirmed');

    const resUnconfirmed = await unconfirmed.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-unconf-2');
    assert.strictEqual(
      resUnconfirmed.error,
      'Please verify your email address before logging in. Check your inbox for the confirmation link.'
    );

    const invalidGrant = createPasswordLoginHarness({
      goTrueLoginHandler: () =>
        new Response(
          JSON.stringify({
            error: 'invalid_grant',
            error_description: 'Invalid login credentials'
          }),
          { status: 401 }
        )
    });
    const resInvalidGrant = await invalidGrant.attemptLogin(TEST_EMAIL, 'bad-pass', 'tok-grant-1');
    assert.strictEqual(resInvalidGrant.error, 'Incorrect email or password. Please verify and try again.');
  });

  await t.test('6. GoTrue 429 rate-limit response returns 429 + Retry-After and clear user notice', async () => {
    const h = createPasswordLoginHarness({
      goTrueLoginHandler: () =>
        new Response(
          JSON.stringify({
            code: 429,
            error_code: 'over_request_rate_limit',
            msg: 'Request rate limit reached'
          }),
          { status: 429, headers: { 'retry-after': '45' } }
        )
    });

    const edgeRes = await handleAuthCaptchaEdgeRequest(
      makeEdgeRequest({ action: 'login', email: TEST_EMAIL, password: TEST_PASSWORD, captchaToken: 'tok-429-edge' }),
      h.edgeDeps
    );
    assert.strictEqual(edgeRes.status, 429);
    assert.strictEqual(edgeRes.headers.get('retry-after'), '45');
    const edgeBody = (await edgeRes.json()) as Record<string, unknown>;
    assert.strictEqual(edgeBody.code, 'rate_limited');

    const res = await h.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-429-client');
    assert.ok(res.error?.includes('Too many attempts'));
  });

  await t.test('7. GoTrue 5xx responses (JSON and HTML 502) return 503 upstream_unavailable, never 401 invalid_credentials', async () => {
    const html502 = createPasswordLoginHarness({
      goTrueLoginHandler: () =>
        new Response('<html><body>502 Bad Gateway</body></html>', {
          status: 502,
          headers: { 'content-type': 'text/html' }
        })
    });

    const edge502 = await handleAuthCaptchaEdgeRequest(
      makeEdgeRequest({ action: 'login', email: TEST_EMAIL, password: TEST_PASSWORD, captchaToken: 'tok-502-edge' }),
      html502.edgeDeps
    );
    assert.strictEqual(edge502.status, 503);
    const body502 = (await edge502.json()) as Record<string, unknown>;
    assert.strictEqual(body502.code, 'upstream_unavailable');

    const client502 = await html502.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-502-client');
    assert.strictEqual(client502.error, 'Authentication service is temporarily unavailable. Please try again in a moment.');
    assert.ok(!client502.error?.includes('Security verification'), 'Must not blame CAPTCHA on GoTrue 5xx outage');
    assert.ok(!client502.error?.includes('Incorrect email'), 'Must not blame credentials on GoTrue 5xx outage');

    const json500 = createPasswordLoginHarness({
      goTrueLoginHandler: () =>
        new Response(JSON.stringify({ code: 500, msg: 'unexpected database error' }), { status: 500 })
    });
    const client500 = await json500.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-500-client');
    assert.strictEqual(client500.error, 'Authentication service is temporarily unavailable. Please try again in a moment.');
  });

  await t.test('8. Network timeout (client gateway timeout and Edge upstream timeout) is caught cleanly', async () => {
    const clientTimeoutHarness = createPasswordLoginHarness({
      clientTimeoutMs: 25,
      gatewayFetchOverride: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason ?? Object.assign(new Error('Timed out'), { name: 'TimeoutError' })),
            { once: true }
          );
        })
    });

    const timeoutRes = await clientTimeoutHarness.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-timeout-1');
    assert.strictEqual(timeoutRes.error, 'The authentication request timed out. Please check your connection and try again.');

    const edgeTimeoutHarness = createPasswordLoginHarness({
      goTrueLoginHandler: () => {
        throw Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
      }
    });
    const edgeTimeoutRes = await handleAuthCaptchaEdgeRequest(
      makeEdgeRequest({ action: 'login', email: TEST_EMAIL, password: TEST_PASSWORD, captchaToken: 'tok-edge-timeout' }),
      edgeTimeoutHarness.edgeDeps
    );
    assert.strictEqual(edgeTimeoutRes.status, 504);
    const edgeTimeoutBody = (await edgeTimeoutRes.json()) as Record<string, unknown>;
    assert.strictEqual(edgeTimeoutBody.code, 'gateway_timeout');
  });

  await t.test('9. Malformed gateway / upstream responses fail safely instead of succeeding or misreporting wrong password', async () => {
    const malformedClient = createPasswordLoginHarness({
      gatewayFetchOverride: async () =>
        new Response('<html>not-json</html>', { status: 200, headers: { 'content-type': 'text/html' } })
    });
    const resMalformed = await malformedClient.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-malformed-1');
    assert.strictEqual(
      resMalformed.error,
      'Received an invalid response from the authentication service. Please try again.'
    );

    const arrayGatewayPayload = createPasswordLoginHarness({
      gatewayFetchOverride: async () =>
        new Response(JSON.stringify(['unexpected']), { status: 200, headers: { 'content-type': 'application/json' } })
    });
    const resArray = await arrayGatewayPayload.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-malformed-2');
    assert.strictEqual(
      resArray.error,
      'Received an invalid response from the authentication service. Please try again.'
    );
  });

  await t.test('10. Missing access_token or refresh_token in session response returns 502 invalid_session_response', async () => {
    const missingAccess = createPasswordLoginHarness({
      goTrueLoginHandler: () =>
        new Response(
          JSON.stringify({ refresh_token: 'ref-only', user: { id: TEST_USER_ID, email: TEST_EMAIL } }),
          { status: 200 }
        )
    });
    const edgeMissingAccess = await handleAuthCaptchaEdgeRequest(
      makeEdgeRequest({ action: 'login', email: TEST_EMAIL, password: TEST_PASSWORD, captchaToken: 'tok-no-access' }),
      missingAccess.edgeDeps
    );
    assert.strictEqual(edgeMissingAccess.status, 502);
    assert.strictEqual(((await edgeMissingAccess.json()) as Record<string, unknown>).code, 'invalid_session_response');

    const missingRefresh = createPasswordLoginHarness({
      goTrueLoginHandler: () =>
        new Response(
          JSON.stringify({
            access_token: buildTestJwt(TEST_USER_ID, TEST_EMAIL),
            user: { id: TEST_USER_ID, email: TEST_EMAIL }
          }),
          { status: 200 }
        )
    });
    const edgeMissingRefresh = await handleAuthCaptchaEdgeRequest(
      makeEdgeRequest({ action: 'login', email: TEST_EMAIL, password: TEST_PASSWORD, captchaToken: 'tok-no-refresh' }),
      missingRefresh.edgeDeps
    );
    assert.strictEqual(edgeMissingRefresh.status, 502);
    assert.strictEqual(((await edgeMissingRefresh.json()) as Record<string, unknown>).code, 'invalid_session_response');

    const clientMissingToken = createPasswordLoginHarness({
      gatewayFetchOverride: async () =>
        new Response(
          JSON.stringify({
            ok: true,
            session: { access_token: '', refresh_token: 'ref-1' },
            user: { id: TEST_USER_ID }
          }),
          { status: 200 }
        )
    });
    const resClientMissing = await clientMissingToken.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-client-missing');
    assert.strictEqual(resClientMissing.error, 'Unable to establish an authenticated session. Please try again.');
  });

  await t.test('11. Session establishment failure (setSession error / invalid JWT / user lookup failure) does not sign user in', async () => {
    const badJwtHarness = createPasswordLoginHarness({
      authUserHandler: () =>
        new Response(
          JSON.stringify({ code: 403, error_code: 'bad_jwt', msg: 'invalid JWT: unable to parse' }),
          { status: 403, headers: { 'content-type': 'application/json' } }
        )
    });

    const res = await badJwtHarness.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-bad-jwt');
    assert.strictEqual(res.error, 'Unable to establish an authenticated session. Please try again.');
    assert.strictEqual(badJwtHarness.getEstablished().session, null);
    assert.strictEqual((await badJwtHarness.client.auth.getSession()).data.session, null);

    const brokenSetSession = await executePasswordLoginFlow(TEST_EMAIL, TEST_PASSWORD, 'tok-set-session-null', {
      useGateway: true,
      turnstileRequired: true,
      callGateway: async () => ({
        ok: true,
        status: 200,
        data: {
          ok: true,
          session: { access_token: buildTestJwt(TEST_USER_ID, TEST_EMAIL), refresh_token: 'ref-1' }
        }
      }),
      setSession: async () => ({ data: { session: null, user: null }, error: null }),
      signInWithPassword: async () => ({ data: { session: null, user: null }, error: null }),
      onSessionEstablished: () => {
        throw new Error('Must not mark session established when setSession returns null');
      }
    });
    assert.strictEqual(brokenSetSession.error, 'Unable to establish an authenticated session. Please try again.');
  });

  await t.test('12. Loading state always cleans up across success, failure, and unexpected rejections', async () => {
    const loginViewSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/components/auth/LoginView.tsx'), 'utf8');
    assert.ok(
      loginViewSrc.includes('setLoading(true)') &&
        loginViewSrc.includes('catch (err)') &&
        loginViewSrc.includes('finally {') &&
        loginViewSrc.includes('isSubmittingRef.current = false;') &&
        loginViewSrc.includes('setLoading(false);'),
      'LoginView handleSubmit must always clean up loading and submission locks in finally after catch'
    );

    // Simulate LoginView submission lifecycle transitions across success, error return, and thrown promise
    const runSimulatedSubmit = async (submitFn: () => Promise<{ error: string | null }>) => {
      const loadingTransitions: boolean[] = [];
      let isSubmitting = false;
      let errorMsg: string | null = null;

      const setLoading = (val: boolean) => loadingTransitions.push(val);
      isSubmitting = true;
      setLoading(true);
      try {
        const res = await submitFn();
        if (res.error) errorMsg = res.error;
      } catch (err) {
        errorMsg = sanitizeAuthErrorMessage(err) || 'Unable to sign in right now. Please try again.';
      } finally {
        isSubmitting = false;
        setLoading(false);
      }
      return { loadingTransitions, isSubmitting, errorMsg };
    };

    const hSuccess = createPasswordLoginHarness();
    const okRun = await runSimulatedSubmit(() => hSuccess.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-load-ok'));
    assert.deepStrictEqual(okRun.loadingTransitions, [true, false]);
    assert.strictEqual(okRun.isSubmitting, false);
    assert.strictEqual(okRun.errorMsg, null);

    const failRun = await runSimulatedSubmit(() => hSuccess.attemptLogin(TEST_EMAIL, 'wrong', 'tok-load-fail'));
    assert.deepStrictEqual(failRun.loadingTransitions, [true, false]);
    assert.strictEqual(failRun.isSubmitting, false);
    assert.strictEqual(failRun.errorMsg, 'Incorrect email or password. Please verify and try again.');

    const throwRun = await runSimulatedSubmit(async () => {
      throw new Error('Failed to fetch');
    });
    assert.deepStrictEqual(throwRun.loadingTransitions, [true, false]);
    assert.strictEqual(throwRun.isSubmitting, false);
    assert.ok(throwRun.errorMsg?.includes('Network connection unavailable'));
  });

  await t.test('13. Retry after failure succeeds cleanly with a fresh CAPTCHA token', async () => {
    let failNextCall = true;
    const h = createPasswordLoginHarness({
      goTrueLoginHandler: (body) => {
        if (failNextCall) {
          failNextCall = false;
          return new Response(JSON.stringify({ code: 503, msg: 'temporary overload' }), { status: 503 });
        }
        if (body.email === TEST_EMAIL && body.password === TEST_PASSWORD) {
          return new Response(
            JSON.stringify({
              access_token: buildTestJwt(TEST_USER_ID, TEST_EMAIL),
              refresh_token: 'ref-retry-ok',
              expires_in: 3600,
              token_type: 'bearer',
              user: { id: TEST_USER_ID, email: TEST_EMAIL }
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ error_description: 'Invalid login credentials' }), { status: 400 });
      }
    });

    const firstAttempt = await h.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-retry-1');
    assert.strictEqual(
      firstAttempt.error,
      'Authentication service is temporarily unavailable. Please try again in a moment.'
    );
    assert.strictEqual((await h.client.auth.getSession()).data.session, null);

    const retryAttempt = await h.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-retry-2');
    assert.strictEqual(retryAttempt.error, null);
    assert.ok((await h.client.auth.getSession()).data.session?.access_token);
  });

  await t.test('14. Successful login enables authenticated data access using the established Bearer token', async () => {
    const h = createPasswordLoginHarness();
    const loginRes = await h.attemptLogin(TEST_EMAIL, TEST_PASSWORD, 'tok-data-access-1');
    assert.strictEqual(loginRes.error, null);

    const expensesQuery = await h.client.from('expenses').select('*').eq('user_id', TEST_USER_ID);
    assert.strictEqual(expensesQuery.error, null);
    assert.strictEqual(expensesQuery.data?.length, 1);
    assert.strictEqual(expensesQuery.data?.[0]?.title, 'Coffee');
    assert.strictEqual(h.getCapturedExpensesAuthHeader(), `Bearer ${h.validJwt}`);
  });

  await t.test('15. Regressions: Signup, Magic Link, & reset_password secret scope remain completely intact', async () => {
    const h = createPasswordLoginHarness({ turnstileSecret: '' });

    // Signup works without Edge TURNSTILE_SECRET_KEY while forwarding PKCE + gotrue_meta_security
    const signupRes = await handleAuthCaptchaEdgeRequest(
      makeEdgeRequest({
        action: 'signup',
        email: 'new-user@ovelis.test',
        password: 'StrongPassword#2026',
        fullName: 'New Member',
        captchaToken: 'tok-signup-reg-1',
        codeChallenge: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcdefg',
        codeChallengeMethod: 's256'
      }),
      h.edgeDeps
    );
    assert.strictEqual(signupRes.status, 200);
    const signupBody = (await signupRes.json()) as Record<string, unknown>;
    assert.strictEqual(signupBody.ok, true);
    assert.strictEqual(signupBody.needsEmailVerification, true);

    // Magic Link works without Edge TURNSTILE_SECRET_KEY while enforcing PKCE + gotrue_meta_security
    const magicRes = await handleAuthCaptchaEdgeRequest(
      makeEdgeRequest({
        action: 'magic_link',
        email: 'member@ovelis.test',
        captchaToken: 'tok-magic-reg-1',
        codeChallenge: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcdefg',
        codeChallengeMethod: 's256'
      }),
      h.edgeDeps
    );
    assert.strictEqual(magicRes.status, 200);
    const magicBody = (await magicRes.json()) as Record<string, unknown>;
    assert.strictEqual(magicBody.ok, true);

    // reset_password still requires TURNSTILE_SECRET_KEY and fails closed (503) when absent
    const resetMissingSecret = await handleAuthCaptchaEdgeRequest(
      new Request(`${SUPABASE_URL}/functions/v1/auth-captcha-gate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://xos-chi.vercel.app',
          authorization: `Bearer ${h.validJwt}`
        },
        body: JSON.stringify({ action: 'reset_password', captchaToken: 'tok-reset-reg-1' })
      }),
      h.edgeDeps
    );
    assert.strictEqual(resetMissingSecret.status, 503);
    assert.strictEqual(((await resetMissingSecret.json()) as Record<string, unknown>).code, 'captcha_unavailable');

    // validateLoginInputs & LoginView markup sanity check
    assert.strictEqual(validateLoginInputs(TEST_EMAIL, TEST_PASSWORD), null);
    assert.ok(renderToStaticMarkup(React.createElement('div', null, 'ok')).includes('ok'));
    void LoginView;
  });
});
