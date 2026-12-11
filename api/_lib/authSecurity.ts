import { createHash, randomUUID } from 'node:crypto';
import { applyApiSecurityHeaders, extractClientIp, HeaderWriterLike, RequestLike, stripDangerousKeys } from './httpSecurity.js';

export const AUTH_GATEWAY_ACTIONS = [
  'login',
  'signup',
  'magic_link',
  'forgot_password',
  'resend_verification',
  'reset_password'
] as const;

export type AuthGatewayAction = (typeof AUTH_GATEWAY_ACTIONS)[number];

export interface AuthGatewayResponse {
  status: number;
  headers?: Record<string, string>;
  body: Record<string, unknown>;
}

export interface TurnstileVerifyResult {
  ok: boolean;
  status: number;
  code: string;
  message: string;
  hostname?: string;
  action?: string;
  challengeTs?: string;
}

export interface AuthSecurityDeps {
  fetchImpl?: typeof fetch;
  turnstileSecret?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  allowedHostnames?: string[];
  forwardCaptchaToSupabase?: boolean;
  turnstileTimeoutMs?: number;
  maxTokenAgeMs?: number;
  now?: () => number;
}

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const DEFAULT_TURNSTILE_TIMEOUT_MS = 5000;
const DEFAULT_MAX_TOKEN_AGE_MS = 300_000; // 5 minutes
const CONSUMED_TOKEN_TTL_MS = 600_000; // 10 minutes
const MAX_CONSUMED_TOKEN_CACHE = 10_000;
const MAX_MEMORY_RATE_BUCKETS = 10_000;
const MAX_CAPTCHA_TOKEN_LENGTH = 4096;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

interface ConsumedTokenEntry {
  expiresAt: number;
}

interface MemoryRateBucket {
  count: number;
  windowResetAt: number;
  blockedUntil: number;
}

const consumedTokens = new Map<string, ConsumedTokenEntry>();
const memoryRateBuckets = new Map<string, MemoryRateBucket>();

export function resetAuthSecurityStateForTests(): void {
  consumedTokens.clear();
  memoryRateBuckets.clear();
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function getHeader(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string
): string {
  if (!headers) return '';
  const raw = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(raw)) {
    return typeof raw[0] === 'string' ? raw[0] : '';
  }
  return typeof raw === 'string' ? raw : '';
}

function resolveEnv(name: string): string {
  return typeof process !== 'undefined' && process.env ? String(process.env[name] || '').trim() : '';
}

function getSupabaseServerConfig(deps: AuthSecurityDeps) {
  const url = (deps.supabaseUrl ?? (resolveEnv('SUPABASE_URL') || resolveEnv('VITE_SUPABASE_URL'))).replace(/\/+$/, '');
  const anonKey = deps.supabaseAnonKey ?? (resolveEnv('SUPABASE_ANON_KEY') || resolveEnv('VITE_SUPABASE_ANON_KEY'));
  return { url, anonKey };
}

function getTurnstileSecret(deps: AuthSecurityDeps): string {
  return (deps.turnstileSecret ?? resolveEnv('TURNSTILE_SECRET_KEY')).trim();
}

export function resolveAllowedTurnstileHostnames(deps: AuthSecurityDeps, reqHeaders?: Record<string, string | string[] | undefined>): string[] {
  if (Array.isArray(deps.allowedHostnames) && deps.allowedHostnames.length > 0) {
    return deps.allowedHostnames.map(h => h.trim().toLowerCase()).filter(Boolean);
  }

  const hosts = new Set<string>(['localhost', '127.0.0.1', 'xos-chi.vercel.app']);
  const csv = resolveEnv('TURNSTILE_ALLOWED_HOSTNAMES');
  if (csv) {
    for (const part of csv.split(',')) {
      const clean = part.trim().toLowerCase();
      if (clean) hosts.add(clean);
    }
  }

  for (const envVar of ['APP_URL', 'VITE_SITE_URL', 'SITE_URL', 'VERCEL_PROJECT_PRODUCTION_URL', 'VERCEL_URL']) {
    const raw = resolveEnv(envVar);
    if (!raw || raw === 'MY_APP_URL') continue;
    try {
      const normalized = raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`;
      const parsed = new URL(normalized);
      if (parsed.hostname) hosts.add(parsed.hostname.toLowerCase());
    } catch {
      // Ignore invalid host env values
    }
  }

  const originHeader = getHeader(reqHeaders, 'origin');
  if (originHeader) {
    try {
      const parsed = new URL(originHeader);
      const h = parsed.hostname.toLowerCase();
      if (h === 'xos-chi.vercel.app' || h === 'localhost' || h === '127.0.0.1' || h.endsWith('.run.app') || h.endsWith('.vercel.app')) {
        hosts.add(h);
      }
    } catch {
      // Ignore malformed origin header
    }
  }

  return Array.from(hosts);
}

function pruneConsumedTokens(nowMs: number): void {
  if (consumedTokens.size < MAX_CONSUMED_TOKEN_CACHE) return;
  for (const [k, entry] of consumedTokens.entries()) {
    if (entry.expiresAt <= nowMs) {
      consumedTokens.delete(k);
    }
  }
  if (consumedTokens.size >= MAX_CONSUMED_TOKEN_CACHE) {
    consumedTokens.clear();
  }
}

function claimTokenInMemory(tokenHash: string, nowMs: number): boolean {
  pruneConsumedTokens(nowMs);
  const existing = consumedTokens.get(tokenHash);
  if (existing && existing.expiresAt > nowMs) {
    return false;
  }
  consumedTokens.set(tokenHash, { expiresAt: nowMs + CONSUMED_TOKEN_TTL_MS });
  return true;
}

function checkMemoryRateBucket(
  bucketKey: string,
  maxRequests: number,
  windowSeconds: number,
  blockSeconds: number,
  nowMs: number
): { allowed: boolean; retryAfterSec: number } {
  if (memoryRateBuckets.size >= MAX_MEMORY_RATE_BUCKETS) {
    for (const [k, b] of memoryRateBuckets.entries()) {
      if (b.windowResetAt <= nowMs && b.blockedUntil <= nowMs) {
        memoryRateBuckets.delete(k);
      }
    }
    if (memoryRateBuckets.size >= MAX_MEMORY_RATE_BUCKETS) {
      memoryRateBuckets.clear();
    }
  }

  const existing = memoryRateBuckets.get(bucketKey);
  if (existing && existing.blockedUntil > nowMs) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.blockedUntil - nowMs) / 1000))
    };
  }

  if (!existing || existing.windowResetAt <= nowMs) {
    memoryRateBuckets.set(bucketKey, {
      count: 1,
      windowResetAt: nowMs + windowSeconds * 1000,
      blockedUntil: 0
    });
    return { allowed: true, retryAfterSec: 0 };
  }

  if (existing.count >= maxRequests) {
    const blockUntil = blockSeconds > 0 ? nowMs + blockSeconds * 1000 : existing.windowResetAt;
    existing.blockedUntil = Math.max(existing.blockedUntil, blockUntil);
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.blockedUntil - nowMs) / 1000))
    };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

interface RateRule {
  key: string;
  maxRequests: number;
  windowSeconds: number;
  blockSeconds: number;
  message: string;
}

function buildRateRules(action: AuthGatewayAction, ipHash: string, identifierHash: string): RateRule[] {
  switch (action) {
    case 'login':
      return [
        {
          key: `auth:login:ip:${ipHash}`,
          maxRequests: 20,
          windowSeconds: 900,
          blockSeconds: 900,
          message: 'Too many login attempts from this network. Please wait before trying again.'
        },
        {
          key: `auth:login:id:${ipHash}:${identifierHash}`,
          maxRequests: 8,
          windowSeconds: 900,
          blockSeconds: 900,
          message: 'Too many login attempts for this account. Please wait a moment before trying again.'
        }
      ];
    case 'signup':
      return [
        {
          key: `auth:signup:ip:${ipHash}`,
          maxRequests: 8,
          windowSeconds: 3600,
          blockSeconds: 1800,
          message: 'Too many registration attempts. Please wait before trying again.'
        },
        {
          key: `auth:signup:id:${identifierHash}`,
          maxRequests: 3,
          windowSeconds: 3600,
          blockSeconds: 1800,
          message: 'Too many registration attempts for this email. Please wait before trying again.'
        }
      ];
    case 'magic_link':
    case 'forgot_password':
    case 'resend_verification':
      return [
        {
          key: `auth:${action}:ip:${ipHash}`,
          maxRequests: 6,
          windowSeconds: 3600,
          blockSeconds: 900,
          message: 'Too many email requests. Please wait before requesting another link.'
        },
        {
          key: `auth:${action}:cd:${identifierHash}`,
          maxRequests: 1,
          windowSeconds: 60,
          blockSeconds: 60,
          message: 'Please wait 60 seconds before requesting another email link.'
        },
        {
          key: `auth:${action}:hr:${identifierHash}`,
          maxRequests: 2,
          windowSeconds: 3600,
          blockSeconds: 3600,
          message: 'Email sending limit reached (2 emails/hour on the current plan). Please wait before requesting another email.'
        }
      ];
    case 'reset_password':
      return [
        {
          key: `auth:reset_password:ip:${ipHash}`,
          maxRequests: 10,
          windowSeconds: 900,
          blockSeconds: 900,
          message: 'Too many password update attempts. Please wait a moment and try again.'
        },
        {
          key: `auth:reset_password:id:${identifierHash}`,
          maxRequests: 5,
          windowSeconds: 900,
          blockSeconds: 900,
          message: 'Too many password update attempts. Please wait before trying again.'
        }
      ];
  }
}

function enforceRateLimits(
  action: AuthGatewayAction,
  ipHash: string,
  identifierHash: string,
  nowMs: number
): { allowed: true } | { allowed: false; retryAfterSec: number; message: string } {
  const rules = buildRateRules(action, ipHash, identifierHash);

  for (const rule of rules) {
    const memCheck = checkMemoryRateBucket(
      rule.key,
      rule.maxRequests,
      rule.windowSeconds,
      rule.blockSeconds,
      nowMs
    );
    if (!memCheck.allowed) {
      return { allowed: false, retryAfterSec: memCheck.retryAfterSec, message: rule.message };
    }
  }

  return { allowed: true };
}

export async function verifyTurnstileToken(params: {
  token: unknown;
  action: AuthGatewayAction;
  clientIp: string;
  reqHeaders?: Record<string, string | string[] | undefined>;
  deps?: AuthSecurityDeps;
}): Promise<TurnstileVerifyResult> {
  const deps = params.deps ?? {};
  const nowMs = (deps.now ?? (() => Date.now()))();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const secret = getTurnstileSecret(deps);

  if (!secret) {
    return {
      ok: false,
      status: 503,
      code: 'captcha_unavailable',
      message: 'Security verification is not configured on the server.'
    };
  }

  if (typeof params.token !== 'string') {
    return {
      ok: false,
      status: 400,
      code: 'captcha_required',
      message: 'Please complete the security verification check before continuing.'
    };
  }

  const cleanToken = params.token.trim();
  if (!cleanToken || cleanToken.length > MAX_CAPTCHA_TOKEN_LENGTH || /\s/.test(cleanToken)) {
    return {
      ok: false,
      status: 400,
      code: 'captcha_required',
      message: 'Please complete the security verification check before continuing.'
    };
  }

  const tokenHash = sha256Hex(cleanToken);

  // Atomically claim token in memory BEFORE calling Cloudflare to defeat concurrent replay races;
  // Cloudflare siteverify also enforces single-use globally via timeout-or-duplicate.
  if (!claimTokenInMemory(tokenHash, nowMs)) {
    return {
      ok: false,
      status: 403,
      code: 'captcha_replay',
      message: 'This security verification token has already been used. Please verify again.'
    };
  }

  const formBody = new URLSearchParams({
    secret,
    response: cleanToken,
    idempotency_key: randomUUID()
  });
  if (params.clientIp && params.clientIp !== 'unknown') {
    formBody.set('remoteip', params.clientIp);
  }

  let verifyRes: Response;
  try {
    verifyRes = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: formBody.toString(),
      signal: AbortSignal.timeout(deps.turnstileTimeoutMs ?? DEFAULT_TURNSTILE_TIMEOUT_MS)
    });
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'captcha_unavailable',
      message: 'Security verification provider is temporarily unavailable. Please try again.'
    };
  }

  if (!verifyRes.ok) {
    return {
      ok: false,
      status: 503,
      code: 'captcha_unavailable',
      message: 'Security verification provider is temporarily unavailable. Please try again.'
    };
  }

  let payload: Record<string, unknown>;
  try {
    payload = (await verifyRes.json()) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'captcha_unavailable',
      message: 'Security verification provider returned an invalid response.'
    };
  }

  if (!payload || payload.success !== true) {
    const errorCodes = Array.isArray(payload?.['error-codes'])
      ? payload['error-codes'].map(c => String(c).toLowerCase())
      : [];
    if (errorCodes.includes('timeout-or-duplicate')) {
      return {
        ok: false,
        status: 403,
        code: 'captcha_expired',
        message: 'Your security verification expired or was already used. Please complete it again.'
      };
    }
    return {
      ok: false,
      status: 403,
      code: 'captcha_failed',
      message: 'Security verification failed. Please complete the check again.'
    };
  }

  const returnedAction = typeof payload.action === 'string' ? payload.action.trim() : '';
  if (returnedAction && returnedAction !== params.action) {
    return {
      ok: false,
      status: 403,
      code: 'captcha_action_mismatch',
      message: 'Security verification does not match this action. Please complete it again.'
    };
  }

  const returnedHostname = typeof payload.hostname === 'string' ? payload.hostname.trim().toLowerCase() : '';
  if (returnedHostname) {
    const allowedHosts = resolveAllowedTurnstileHostnames(deps, params.reqHeaders);
    if (!allowedHosts.includes(returnedHostname)) {
      return {
        ok: false,
        status: 403,
        code: 'captcha_hostname_mismatch',
        message: 'Security verification hostname could not be validated.'
      };
    }
  }

  const challengeTs = typeof payload.challenge_ts === 'string' ? payload.challenge_ts.trim() : '';
  if (challengeTs) {
    const parsedTs = Date.parse(challengeTs);
    const maxAgeMs = deps.maxTokenAgeMs ?? DEFAULT_MAX_TOKEN_AGE_MS;
    if (!Number.isFinite(parsedTs) || nowMs - parsedTs > maxAgeMs || parsedTs - nowMs > 60_000) {
      return {
        ok: false,
        status: 403,
        code: 'captcha_expired',
        message: 'Your security verification has expired. Please complete the check again.'
      };
    }
  }

  return {
    ok: true,
    status: 200,
    code: 'verified',
    message: 'Verified',
    hostname: returnedHostname || undefined,
    action: returnedAction || undefined,
    challengeTs: challengeTs || undefined
  };
}

function validateSafeRedirectTo(rawRedirect: unknown, reqHeaders?: Record<string, string | string[] | undefined>): string {
  const defaultRedirect = 'https://xos-chi.vercel.app/auth/callback';
  if (typeof rawRedirect !== 'string' || !rawRedirect.trim()) {
    const originHeader = getHeader(reqHeaders, 'origin');
    if (originHeader) {
      try {
        const parsedOrigin = new URL(originHeader);
        return `${parsedOrigin.origin}/auth/callback`;
      } catch {
        return defaultRedirect;
      }
    }
    return defaultRedirect;
  }

  try {
    const parsed = new URL(rawRedirect.trim());
    const hostname = parsed.hostname.toLowerCase();
    const isLocal = parsed.protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1');
    const isAllowedHttps =
      parsed.protocol === 'https:' &&
      !parsed.username &&
      !parsed.password &&
      (hostname === 'xos-chi.vercel.app' || hostname.endsWith('.vercel.app') || hostname.endsWith('.run.app'));

    if ((isLocal || isAllowedHttps) && parsed.pathname === '/auth/callback') {
      const cleanType = parsed.searchParams.get('type') === 'recovery' ? '?type=recovery' : '';
      return `${parsed.origin}/auth/callback${cleanType}`;
    }
  } catch {
    // Fall through to safe default
  }

  return defaultRedirect;
}

function sanitizeUpstreamMessage(rawMsg: string): string {
  const lower = rawMsg.toLowerCase();
  if (lower.includes('invalid login credentials') || lower.includes('invalid_grant')) {
    return 'Incorrect email or password. Please verify and try again.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Please verify your email address before logging in. Check your inbox for the confirmation link.';
  }
  if (lower.includes('over_email_send_rate_limit') || lower.includes('email rate limit')) {
    return 'Email sending limit reached (2 emails/hour on the current plan). Please wait before requesting another email, or sign in with your Password or Google.';
  }
  if (lower.includes('rate limit') || lower.includes('over_request_rate_limit')) {
    return 'Too many attempts. Please wait a moment before trying again.';
  }
  if (lower.includes('weak_password') || lower.includes('at least')) {
    return 'Password must be at least 8 characters long.';
  }
  return 'Authentication request could not be completed. Please try again.';
}

async function verifyAuthenticatedRecoveryToken(
  req: RequestLike,
  supabaseUrl: string,
  supabaseAnonKey: string,
  fetchImpl: typeof fetch
): Promise<{ ok: true; userId: string } | { ok: false; status: number; message: string }> {
  const authHeader = getHeader(req.headers, 'authorization').trim();
  const match = /^Bearer\s+([^\s]+)$/i.exec(authHeader);
  if (!match?.[1]) {
    return { ok: false, status: 401, message: 'A verified recovery session is required.' };
  }

  try {
    const res = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${match[1]}`
      },
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) {
      return { ok: false, status: 401, message: 'A verified recovery session is required.' };
    }
    const userJson = (await res.json()) as { id?: string };
    if (!userJson?.id) {
      return { ok: false, status: 401, message: 'A verified recovery session is required.' };
    }
    return { ok: true, userId: String(userJson.id) };
  } catch {
    return { ok: false, status: 503, message: 'Unable to verify authentication session right now.' };
  }
}

export async function handleAuthGatewayRequest(
  req: RequestLike,
  resHeaders?: HeaderWriterLike,
  deps: AuthSecurityDeps = {}
): Promise<AuthGatewayResponse> {
  if (resHeaders) {
    applyApiSecurityHeaders(resHeaders);
  }

  if (req.method && req.method.toUpperCase() !== 'POST') {
    return {
      status: 405,
      headers: { Allow: 'POST' },
      body: { error: 'Method not allowed.', code: 'method_not_allowed' }
    };
  }

  const rawBody = stripDangerousKeys(req.body);
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return {
      status: 400,
      body: { error: 'Invalid authentication request payload.', code: 'invalid_request' }
    };
  }

  const body = rawBody as Record<string, unknown>;
  const action = typeof body.action === 'string' ? (body.action.trim() as AuthGatewayAction) : null;
  if (!action || !AUTH_GATEWAY_ACTIONS.includes(action)) {
    return {
      status: 400,
      body: { error: 'Unsupported authentication action.', code: 'invalid_action' }
    };
  }

  const nowMs = (deps.now ?? (() => Date.now()))();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const clientIp = extractClientIp(req);
  const ipHash = sha256Hex(clientIp || 'unknown').slice(0, 24);
  const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabaseServerConfig(deps);

  if (!supabaseUrl || !supabaseAnonKey) {
    return {
      status: 503,
      body: { error: 'Authentication service is not configured on the server.', code: 'auth_unconfigured' }
    };
  }

  // Never trust client-asserted CAPTCHA flags like captchaVerified=true.
  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const emailValid = action === 'reset_password' || EMAIL_PATTERN.test(rawEmail);
  if (!emailValid) {
    return {
      status: 400,
      body: { error: 'Please enter a valid email address.', code: 'invalid_email' }
    };
  }

  let recoveryUserId = '';
  if (action === 'reset_password') {
    const recoveryCheck = await verifyAuthenticatedRecoveryToken(req, supabaseUrl, supabaseAnonKey, fetchImpl);
    if (!recoveryCheck.ok) {
      return {
        status: recoveryCheck.status,
        body: { error: recoveryCheck.message, code: 'unauthorized' }
      };
    }
    recoveryUserId = recoveryCheck.userId;
  }

  if (action === 'login') {
    if (typeof body.password !== 'string' || !body.password) {
      return {
        status: 400,
        body: { error: 'Please enter your password.', code: 'invalid_password' }
      };
    }
  } else if (action === 'signup') {
    const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!fullName) {
      return {
        status: 400,
        body: { error: 'Please enter your full name.', code: 'invalid_name' }
      };
    }
    if (password.length < 8) {
      return {
        status: 400,
        body: { error: 'Password must be at least 8 characters long.', code: 'weak_password' }
      };
    }
  }

  const identifierSource = action === 'reset_password' ? recoveryUserId : rawEmail;
  const identifierHash = sha256Hex(identifierSource).slice(0, 24);

  // 1. Server-side rate limiting runs BEFORE upstream Supabase calls
  const rateCheck = enforceRateLimits(action, ipHash, identifierHash, nowMs);
  if (!rateCheck.allowed) {
    return {
      status: 429,
      headers: { 'Retry-After': String(rateCheck.retryAfterSec) },
      body: {
        error: rateCheck.message,
        code: 'rate_limited',
        retryAfterSeconds: rateCheck.retryAfterSec
      }
    };
  }

  // 2. Mandatory server-side Cloudflare Turnstile verification (fail-closed)
  const turnstileCheck = await verifyTurnstileToken({
    token: body.captchaToken,
    action,
    clientIp,
    reqHeaders: req.headers,
    deps
  });
  if (!turnstileCheck.ok) {
    return {
      status: turnstileCheck.status,
      body: {
        error: turnstileCheck.message,
        code: turnstileCheck.code
      }
    };
  }

  const forwardCaptcha =
    deps.forwardCaptchaToSupabase ?? resolveEnv('AUTH_FORWARD_TURNSTILE_TO_GOTRUE') === 'true';
  const cleanToken = String(body.captchaToken).trim();
  const redirectTo = validateSafeRedirectTo(body.redirectTo, req.headers);

  if (action === 'reset_password') {
    return {
      status: 200,
      body: { ok: true, verified: true }
    };
  }

  try {
    if (action === 'login') {
      const upstream = await fetchImpl(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: {
          apikey: supabaseAnonKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          email: rawEmail,
          password: String(body.password),
          ...(forwardCaptcha ? { gotrue_meta_security: { captcha_token: cleanToken } } : {})
        }),
        signal: AbortSignal.timeout(10000)
      });

      const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      if (!upstream.ok || !data?.access_token || !data?.user) {
        const msg = String(data?.error_description || data?.msg || data?.message || 'Invalid login credentials');
        return {
          status: upstream.status === 429 ? 429 : 401,
          body: {
            error: sanitizeUpstreamMessage(msg),
            code: upstream.status === 429 ? 'rate_limited' : 'invalid_credentials'
          }
        };
      }

      return {
        status: 200,
        body: {
          ok: true,
          session: {
            access_token: data.access_token,
            refresh_token: data.refresh_token,
            expires_in: data.expires_in,
            expires_at: data.expires_at,
            token_type: data.token_type
          },
          user: data.user
        }
      };
    }

    if (action === 'signup') {
      const fullName = String(body.fullName).trim();
      const upstream = await fetchImpl(
        `${supabaseUrl}/auth/v1/signup?redirect_to=${encodeURIComponent(redirectTo)}`,
        {
          method: 'POST',
          headers: {
            apikey: supabaseAnonKey,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            email: rawEmail,
            password: String(body.password),
            data: {
              display_name: fullName,
              full_name: fullName
            },
            ...(forwardCaptcha ? { gotrue_meta_security: { captcha_token: cleanToken } } : {})
          }),
          signal: AbortSignal.timeout(10000)
        }
      );

      const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      if (!upstream.ok) {
        const msg = String(data?.msg || data?.message || data?.error_description || '');
        const lower = msg.toLowerCase();
        if (lower.includes('already registered') || lower.includes('already been registered')) {
          return {
            status: 200,
            body: { ok: true, needsEmailVerification: true }
          };
        }
        return {
          status: upstream.status === 429 ? 429 : 400,
          body: {
            error: sanitizeUpstreamMessage(msg),
            code: upstream.status === 429 ? 'rate_limited' : 'signup_failed'
          }
        };
      }

      const identities = Array.isArray((data?.user as { identities?: unknown[] } | undefined)?.identities)
        ? (data.user as { identities: unknown[] }).identities
        : Array.isArray(data?.identities)
        ? (data.identities as unknown[])
        : null;

      if (identities && identities.length === 0 && !data?.access_token) {
        return {
          status: 200,
          body: { ok: true, needsEmailVerification: true }
        };
      }

      if (data?.access_token && data?.user) {
        return {
          status: 200,
          body: {
            ok: true,
            needsEmailVerification: false,
            session: {
              access_token: data.access_token,
              refresh_token: data.refresh_token,
              expires_in: data.expires_in,
              expires_at: data.expires_at,
              token_type: data.token_type
            },
            user: data.user
          }
        };
      }

      return {
        status: 200,
        body: { ok: true, needsEmailVerification: true }
      };
    }

    if (action === 'magic_link') {
      const upstream = await fetchImpl(
        `${supabaseUrl}/auth/v1/otp?redirect_to=${encodeURIComponent(redirectTo)}`,
        {
          method: 'POST',
          headers: {
            apikey: supabaseAnonKey,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            email: rawEmail,
            create_user: false,
            ...(forwardCaptcha ? { gotrue_meta_security: { captcha_token: cleanToken } } : {})
          }),
          signal: AbortSignal.timeout(10000)
        }
      );

      if (!upstream.ok) {
        const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
        const msg = String(data?.msg || data?.message || data?.error_description || '');
        const lower = msg.toLowerCase();
        if (
          upstream.status !== 429 &&
          (lower.includes('signups not allowed') ||
            lower.includes('otp_disabled') ||
            lower.includes('user not found') ||
            lower.includes('not found'))
        ) {
          return { status: 200, body: { ok: true } };
        }
        return {
          status: upstream.status === 429 ? 429 : 400,
          body: { error: sanitizeUpstreamMessage(msg), code: upstream.status === 429 ? 'rate_limited' : 'otp_failed' }
        };
      }

      return { status: 200, body: { ok: true } };
    }

    if (action === 'forgot_password') {
      const upstream = await fetchImpl(
        `${supabaseUrl}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`,
        {
          method: 'POST',
          headers: {
            apikey: supabaseAnonKey,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            email: rawEmail,
            ...(forwardCaptcha ? { gotrue_meta_security: { captcha_token: cleanToken } } : {})
          }),
          signal: AbortSignal.timeout(10000)
        }
      );

      if (!upstream.ok) {
        const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
        const msg = String(data?.msg || data?.message || data?.error_description || '');
        const lower = msg.toLowerCase();
        if (upstream.status !== 429 && (lower.includes('user not found') || lower.includes('not found'))) {
          return { status: 200, body: { ok: true } };
        }
        return {
          status: upstream.status === 429 ? 429 : 400,
          body: { error: sanitizeUpstreamMessage(msg), code: upstream.status === 429 ? 'rate_limited' : 'recover_failed' }
        };
      }

      return { status: 200, body: { ok: true } };
    }

    // resend_verification
    const upstream = await fetchImpl(
      `${supabaseUrl}/auth/v1/resend?redirect_to=${encodeURIComponent(redirectTo)}`,
      {
        method: 'POST',
        headers: {
          apikey: supabaseAnonKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          type: 'signup',
          email: rawEmail,
          ...(forwardCaptcha ? { gotrue_meta_security: { captcha_token: cleanToken } } : {})
        }),
        signal: AbortSignal.timeout(10000)
      }
    );

    if (!upstream.ok) {
      const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      const msg = String(data?.msg || data?.message || data?.error_description || '');
      const lower = msg.toLowerCase();
      if (
        upstream.status !== 429 &&
        (lower.includes('user not found') || lower.includes('already confirmed') || lower.includes('email_confirmed'))
      ) {
        return { status: 200, body: { ok: true } };
      }
      return {
        status: upstream.status === 429 ? 429 : 400,
        body: { error: sanitizeUpstreamMessage(msg), code: upstream.status === 429 ? 'rate_limited' : 'resend_failed' }
      };
    }

    return { status: 200, body: { ok: true } };
  } catch {
    return {
      status: 503,
      body: { error: 'Authentication service is temporarily unavailable. Please try again.', code: 'upstream_unavailable' }
    };
  }
}
