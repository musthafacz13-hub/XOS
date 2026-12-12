/**
 * OVELIS Supabase Edge Function: auth-captcha-gate
 * Verifies Cloudflare Turnstile tokens exclusively server-side using Supabase Secrets
 * (`TURNSTILE_SECRET_KEY`), enforces atomic single-use token replay protection and
 * rate limits in PostgreSQL, validates allowed hostnames, and proxies verified
 * authentication requests to Supabase GoTrue.
 */

declare const Deno:
  | {
      env: { get(key: string): string | undefined };
      serve?: (handler: (req: Request) => Response | Promise<Response>) => void;
    }
  | undefined;

export type AuthGatewayAction =
  | 'login'
  | 'signup'
  | 'magic_link'
  | 'forgot_password'
  | 'resend_verification'
  | 'reset_password';

export interface EdgeAuthDeps {
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  allowedHostnames?: string[];
  maxTokenAgeMs?: number;
  now?: () => number;
}

const SUPPORTED_ACTIONS: ReadonlySet<string> = new Set<AuthGatewayAction>([
  'login',
  'signup',
  'magic_link',
  'forgot_password',
  'resend_verification',
  'reset_password'
]);

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const MAX_JSON_BYTES = 16 * 1024;
const MAX_TOKEN_LENGTH = 4096;
const DEFAULT_MAX_TOKEN_AGE_MS = 300_000;
const CONSUMED_TTL_MS = 600_000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const localConsumedTokens = new Map<string, number>();
const localRateBuckets = new Map<string, { count: number; windowResetAt: number; blockedUntil: number }>();

export function resetEdgeAuthSecurityStateForTests(): void {
  localConsumedTokens.clear();
  localRateBuckets.clear();
}

function getEnv(key: string, deps?: EdgeAuthDeps): string {
  if (deps?.env && Object.prototype.hasOwnProperty.call(deps.env, key)) {
    return String(deps.env[key] ?? '').trim();
  }
  if (typeof Deno !== 'undefined' && Deno?.env?.get) {
    return String(Deno.env.get(key) ?? '').trim();
  }
  return '';
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function stripForbiddenKeys(value: unknown, depth = 0): unknown {
  if (depth > 16 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => stripForbiddenKeys(item, depth + 1));
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    clean[k] = stripForbiddenKeys(v, depth + 1);
  }
  return clean;
}

const PRODUCTION_HOSTNAME = 'xos-chi.vercel.app';
const PROJECT_VERCEL_PREVIEW_REGEX = /^xos-[a-z0-9-]+\.vercel\.app$/;
const DEDICATED_PREVIEW_HOSTNAMES = new Set<string>([
  'ais-dev-zael5qenhzfmt5i63xak64-592094643529.asia-east1.run.app',
  'ais-pre-zael5qenhzfmt5i63xak64-592094643529.asia-east1.run.app'
]);

function getConfiguredHostnames(deps?: EdgeAuthDeps): Set<string> {
  const hosts = new Set<string>(['localhost', '127.0.0.1', PRODUCTION_HOSTNAME]);
  for (const dedicated of DEDICATED_PREVIEW_HOSTNAMES) {
    hosts.add(dedicated);
  }

  const csv = getEnv('TURNSTILE_ALLOWED_HOSTNAMES', deps);
  if (csv) {
    for (const part of csv.split(',')) {
      const clean = part.trim().toLowerCase();
      if (clean && clean !== 'aistudio.google.com') {
        hosts.add(clean);
      }
    }
  }

  const siteUrl = getEnv('SITE_URL', deps);
  if (siteUrl) {
    try {
      const u = new URL(siteUrl.startsWith('http') ? siteUrl : `https://${siteUrl}`);
      const h = u.hostname.toLowerCase();
      if (h && h !== 'aistudio.google.com') {
        hosts.add(h);
      }
    } catch {
      // Ignore malformed SITE_URL
    }
  }

  return hosts;
}

function isProjectHostnameAllowed(hostname: string, deps?: EdgeAuthDeps): boolean {
  const h = hostname.trim().toLowerCase();
  if (!h || h === 'aistudio.google.com') return false;
  if (getConfiguredHostnames(deps).has(h)) return true;
  if (PROJECT_VERCEL_PREVIEW_REGEX.test(h)) return true;
  return false;
}

function isAllowedCorsOrigin(origin: string, deps?: EdgeAuthDeps): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1')) {
      return true;
    }
    if (parsed.protocol === 'https:' && isProjectHostnameAllowed(host, deps)) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function buildHeaders(origin: string, deps?: EdgeAuthDeps, extra?: Record<string, string>): HeadersInit {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    Vary: 'Origin'
  };
  if (isAllowedCorsOrigin(origin, deps)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, x-client-info, apikey';
  }
  if (extra) {
    Object.assign(headers, extra);
  }
  return headers;
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  origin: string,
  deps?: EdgeAuthDeps,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: buildHeaders(origin, deps, extraHeaders)
  });
}

export function resolveAllowedEdgeHostnames(origin: string, deps?: EdgeAuthDeps): string[] {
  if (Array.isArray(deps?.allowedHostnames) && deps.allowedHostnames.length > 0) {
    return deps.allowedHostnames.map(h => h.trim().toLowerCase()).filter(Boolean);
  }

  const hosts = getConfiguredHostnames(deps);

  if (origin) {
    try {
      const u = new URL(origin);
      const h = u.hostname.toLowerCase();
      if (isProjectHostnameAllowed(h, deps)) {
        hosts.add(h);
      }
    } catch {
      // Ignore malformed origin
    }
  }

  return Array.from(hosts);
}

function validateSafeRedirectTo(rawRedirect: unknown, origin: string, deps?: EdgeAuthDeps): string {
  const defaultRedirect = `https://${PRODUCTION_HOSTNAME}/auth/callback`;
  if (typeof rawRedirect !== 'string' || !rawRedirect.trim()) {
    if (isAllowedCorsOrigin(origin, deps)) {
      return `${new URL(origin).origin}/auth/callback`;
    }
    return defaultRedirect;
  }
  try {
    const parsed = new URL(rawRedirect.trim());
    const h = parsed.hostname.toLowerCase();
    const isLocal = parsed.protocol === 'http:' && (h === 'localhost' || h === '127.0.0.1');
    const isAllowed =
      parsed.protocol === 'https:' &&
      !parsed.username &&
      !parsed.password &&
      isProjectHostnameAllowed(h, deps);
    if ((isLocal || isAllowed) && parsed.pathname === '/auth/callback') {
      const cleanType = parsed.searchParams.get('type') === 'recovery' ? '?type=recovery' : '';
      return `${parsed.origin}/auth/callback${cleanType}`;
    }
  } catch {
    // Fall back to canonical default callback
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

interface UpstreamFailureClassification {
  httpStatus: number;
  code: string;
  error: string;
  isCaptchaFailure: boolean;
  auditReason: string;
}

function classifyGoTrueFailure(
  status: number,
  data: Record<string, unknown>,
  rawMsg: string,
  isEmailAction: boolean,
  defaultCode: string
): UpstreamFailureClassification {
  const errorCode = String(data?.error_code || data?.error || '').trim().toLowerCase();
  const lowerMsg = rawMsg.toLowerCase();

  if (
    errorCode === 'captcha_failed' ||
    lowerMsg.includes('captcha protection') ||
    lowerMsg.includes('captcha_token') ||
    lowerMsg.includes('captcha verification') ||
    lowerMsg.includes('captcha_failed')
  ) {
    if (lowerMsg.includes('invalid-input-secret') || lowerMsg.includes('missing-input-secret')) {
      return {
        httpStatus: 503,
        code: 'captcha_unavailable',
        error: 'Security verification is misconfigured on the server.',
        isCaptchaFailure: true,
        auditReason: 'captcha_secret_invalid'
      };
    }
    if (lowerMsg.includes('timeout-or-duplicate') || lowerMsg.includes('expired')) {
      return {
        httpStatus: 403,
        code: 'captcha_expired',
        error: 'Your security verification expired or was already used. Please complete it again.',
        isCaptchaFailure: true,
        auditReason: 'captcha_expired'
      };
    }
    if (status >= 500 || lowerMsg.includes('unavailable')) {
      return {
        httpStatus: 503,
        code: 'captcha_unavailable',
        error: 'Security verification provider is temporarily unavailable. Please try again.',
        isCaptchaFailure: true,
        auditReason: 'captcha_unavailable'
      };
    }
    return {
      httpStatus: 403,
      code: 'captcha_failed',
      error: 'Security verification failed. Please complete the check again.',
      isCaptchaFailure: true,
      auditReason: 'captcha_failed'
    };
  }

  if (
    status === 429 ||
    errorCode === 'over_email_send_rate_limit' ||
    errorCode === 'over_request_rate_limit' ||
    lowerMsg.includes('over_email_send_rate_limit') ||
    lowerMsg.includes('rate limit')
  ) {
    return {
      httpStatus: 429,
      code: 'rate_limited',
      error: sanitizeUpstreamMessage(rawMsg || 'over_request_rate_limit'),
      isCaptchaFailure: false,
      auditReason: 'rate_limited'
    };
  }

  if (isEmailAction) {
    if (
      errorCode === 'email_address_not_authorized' ||
      lowerMsg.includes('not authorized')
    ) {
      return {
        httpStatus: 400,
        code: 'email_not_authorized',
        error: 'Email delivery for this address could not be completed under current sender restrictions.',
        isCaptchaFailure: false,
        auditReason: 'email_not_authorized'
      };
    }
    if (errorCode === 'email_provider_disabled') {
      return {
        httpStatus: 400,
        code: 'email_delivery_failed',
        error: 'Email sign-in delivery could not be completed because email delivery is disabled on the server.',
        isCaptchaFailure: false,
        auditReason: 'email_provider_disabled'
      };
    }
    if (
      status >= 500 ||
      lowerMsg.includes('error sending') ||
      lowerMsg.includes('smtp') ||
      lowerMsg.includes('mailer')
    ) {
      return {
        httpStatus: 502,
        code: 'email_delivery_failed',
        error: 'Email delivery failed and could not be completed right now. Please try again shortly or sign in with Password / Google.',
        isCaptchaFailure: false,
        auditReason: 'email_delivery_failed'
      };
    }
  }

  if (status >= 500) {
    return {
      httpStatus: 503,
      code: 'upstream_unavailable',
      error: 'Authentication service is temporarily unavailable. Please try again.',
      isCaptchaFailure: false,
      auditReason: 'upstream_unavailable'
    };
  }

  if (!isEmailAction && (errorCode === 'email_not_confirmed' || lowerMsg.includes('email not confirmed'))) {
    return {
      httpStatus: 403,
      code: 'email_not_confirmed',
      error: 'Please verify your email address before logging in. Check your inbox for the confirmation link.',
      isCaptchaFailure: false,
      auditReason: 'email_not_confirmed'
    };
  }

  if (
    !isEmailAction &&
    (errorCode === 'invalid_credentials' ||
      errorCode === 'invalid_grant' ||
      lowerMsg.includes('invalid login credentials') ||
      lowerMsg.includes('invalid_grant'))
  ) {
    return {
      httpStatus: 401,
      code: 'invalid_credentials',
      error: 'Incorrect email or password. Please verify and try again.',
      isCaptchaFailure: false,
      auditReason: 'invalid_credentials'
    };
  }

  return {
    httpStatus: status === 401 ? 401 : 400,
    code: defaultCode,
    error: sanitizeUpstreamMessage(rawMsg),
    isCaptchaFailure: false,
    auditReason: defaultCode
  };
}

async function parseUpstreamJsonObject(
  res: Response
): Promise<{ okJson: boolean; data: Record<string, unknown> }> {
  const raw = await res.text().catch(() => '');
  if (!raw.trim()) {
    return { okJson: false, data: {} };
  }
  try {
    const parsed = stripForbiddenKeys(JSON.parse(raw));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { okJson: true, data: parsed as Record<string, unknown> };
    }
    return { okJson: false, data: {} };
  } catch {
    return { okJson: false, data: {} };
  }
}

const MAX_LOCAL_CACHE_ENTRIES = 5000;

function pruneAndCapLocalCaches(nowMs: number): void {
  if (localConsumedTokens.size >= MAX_LOCAL_CACHE_ENTRIES) {
    for (const [k, exp] of localConsumedTokens.entries()) {
      if (exp <= nowMs) localConsumedTokens.delete(k);
    }
    if (localConsumedTokens.size >= MAX_LOCAL_CACHE_ENTRIES) {
      localConsumedTokens.clear();
    }
  }
  if (localRateBuckets.size >= MAX_LOCAL_CACHE_ENTRIES) {
    for (const [k, bucket] of localRateBuckets.entries()) {
      if (bucket.windowResetAt <= nowMs && bucket.blockedUntil <= nowMs) {
        localRateBuckets.delete(k);
      }
    }
    if (localRateBuckets.size >= MAX_LOCAL_CACHE_ENTRIES) {
      localRateBuckets.clear();
    }
  }
}

function checkLocalMemoryRate(key: string, maxRequests: number, windowSec: number, blockSec: number, nowMs: number) {
  pruneAndCapLocalCaches(nowMs);
  const existing = localRateBuckets.get(key);
  if (existing && existing.blockedUntil > nowMs) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((existing.blockedUntil - nowMs) / 1000)) };
  }
  if (!existing || existing.windowResetAt <= nowMs) {
    localRateBuckets.set(key, { count: 1, windowResetAt: nowMs + windowSec * 1000, blockedUntil: 0 });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (existing.count >= maxRequests) {
    existing.blockedUntil = Math.max(existing.blockedUntil, nowMs + (blockSec > 0 ? blockSec : windowSec) * 1000);
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((existing.blockedUntil - nowMs) / 1000)) };
  }
  existing.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

async function recordSecurityEvent(
  event: { action: string; outcome: string; reason?: string; ipHash?: string; identifierHash?: string },
  supabaseUrl: string,
  serviceRoleKey: string,
  fetchImpl: typeof fetch
): Promise<void> {
  if (!supabaseUrl || !serviceRoleKey) return;
  try {
    await fetchImpl(`${supabaseUrl}/rest/v1/auth_security_events`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal'
      },
      body: JSON.stringify({
        action: event.action,
        outcome: event.outcome,
        reason: event.reason || null,
        client_ip_hash: event.ipHash || null,
        identifier_hash: event.identifierHash || null
      }),
      signal: AbortSignal.timeout(2500)
    });
  } catch {
    // Non-blocking audit telemetry
  }
}

export async function handleAuthCaptchaEdgeRequest(
  req: Request,
  deps: EdgeAuthDeps = {}
): Promise<Response> {
  const origin = req.headers.get('origin') || '';
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowMs = (deps.now ?? (() => Date.now()))();

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildHeaders(origin, deps) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed.', code: 'method_not_allowed' }, origin, deps, {
      Allow: 'POST'
    });
  }

  const contentType = (req.headers.get('content-type') || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    return jsonResponse(415, { error: 'Content-Type must be application/json.', code: 'invalid_request' }, origin, deps);
  }

  const rawText = await req.text();
  if (!rawText.trim()) {
    return jsonResponse(400, { error: 'Request body cannot be empty.', code: 'invalid_request' }, origin, deps);
  }
  if (new TextEncoder().encode(rawText).byteLength > MAX_JSON_BYTES) {
    return jsonResponse(413, { error: 'Request payload is too large.', code: 'payload_too_large' }, origin, deps);
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = stripForbiddenKeys(JSON.parse(rawText));
  } catch {
    return jsonResponse(400, { error: 'Malformed JSON request body.', code: 'invalid_request' }, origin, deps);
  }

  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    return jsonResponse(
      400,
      { error: 'Invalid authentication request payload.', code: 'invalid_request' },
      origin,
      deps
    );
  }

  const body = parsedRaw as Record<string, unknown>;
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (!SUPPORTED_ACTIONS.has(action)) {
    return jsonResponse(400, { error: 'Unsupported authentication action.', code: 'invalid_action' }, origin, deps);
  }

  const typedAction = action as AuthGatewayAction;
  const supabaseUrl = getEnv('SUPABASE_URL', deps).replace(/\/+$/, '');
  const supabaseAnonKey = getEnv('SUPABASE_ANON_KEY', deps);
  const serviceRoleKey = getEnv('SUPABASE_SERVICE_ROLE_KEY', deps);
  const turnstileSecret = getEnv('TURNSTILE_SECRET_KEY', deps);

  if (!supabaseUrl || !supabaseAnonKey) {
    return jsonResponse(
      503,
      { error: 'Authentication service is not configured on the server.', code: 'service_unavailable' },
      origin,
      deps
    );
  }

  if (typedAction === 'reset_password' && !turnstileSecret) {
    return jsonResponse(
      503,
      { error: 'Security verification is not configured on the server.', code: 'captcha_unavailable' },
      origin,
      deps
    );
  }

  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (typedAction !== 'reset_password' && (rawEmail.length > 254 || !EMAIL_PATTERN.test(rawEmail))) {
    return jsonResponse(400, { error: 'Please enter a valid email address.', code: 'invalid_email' }, origin, deps);
  }

  let pkcePayload: { code_challenge: string; code_challenge_method: 's256' } | null = null;
  if (
    typedAction === 'signup' ||
    typedAction === 'magic_link' ||
    typedAction === 'forgot_password' ||
    typedAction === 'resend_verification'
  ) {
    const rawChallenge = typeof body.codeChallenge === 'string' ? body.codeChallenge.trim() : '';
    const hasChallengeField = body.codeChallenge !== undefined && body.codeChallenge !== null && rawChallenge !== '';
    if (hasChallengeField) {
      const rawMethod =
        typeof body.codeChallengeMethod === 'string' && body.codeChallengeMethod.trim()
          ? body.codeChallengeMethod.trim().toLowerCase()
          : 's256';
      if (!PKCE_CHALLENGE_PATTERN.test(rawChallenge) || rawMethod !== 's256') {
        return jsonResponse(400, { error: 'Invalid PKCE challenge parameters.', code: 'invalid_pkce_challenge' }, origin, deps);
      }
      pkcePayload = {
        code_challenge: rawChallenge,
        code_challenge_method: 's256'
      };
    }
  }

  const clientIp = (
    req.headers.get('cf-connecting-ip') ||
    req.headers.get('x-forwarded-for')?.split(',')[0] ||
    req.headers.get('x-real-ip') ||
    'unknown'
  ).trim();
  const ipHash = (await sha256Hex(clientIp || 'unknown')).slice(0, 24);

  let recoveryUserId = '';
  if (typedAction === 'reset_password') {
    const authHeader = (req.headers.get('authorization') || '').trim();
    const match = /^Bearer\s+([^\s]+)$/i.exec(authHeader);
    if (!match?.[1]) {
      return jsonResponse(401, { error: 'A verified recovery session is required.', code: 'unauthorized' }, origin, deps);
    }
    const userRes = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${match[1]}` },
      signal: AbortSignal.timeout(5000)
    }).catch(() => null);
    if (!userRes || !userRes.ok) {
      return jsonResponse(401, { error: 'A verified recovery session is required.', code: 'unauthorized' }, origin, deps);
    }
    const userJson = (await userRes.json().catch(() => ({}))) as { id?: string };
    if (!userJson?.id) {
      return jsonResponse(401, { error: 'A verified recovery session is required.', code: 'unauthorized' }, origin, deps);
    }
    recoveryUserId = String(userJson.id);
  }

  if (typedAction === 'login') {
    if (typeof body.password !== 'string' || !body.password || body.password.length > 1024) {
      return jsonResponse(400, { error: 'Please enter your password.', code: 'invalid_password' }, origin, deps);
    }
  } else if (typedAction === 'signup') {
    const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!fullName || fullName.length > 120) {
      return jsonResponse(400, { error: 'Please enter a valid full name.', code: 'invalid_name' }, origin, deps);
    }
    if (password.length < 8 || password.length > 1024) {
      return jsonResponse(400, { error: 'Password must be at least 8 characters long.', code: 'weak_password' }, origin, deps);
    }
  }

  // Never trust client-supplied captchaVerified=true flags; require raw single-use Turnstile token
  // Check presence/format BEFORE mutating any rate-limit buckets so bots lacking tokens cannot DoS victim emails.
  const rawToken = typeof body.captchaToken === 'string' ? body.captchaToken.trim() : '';
  if (!rawToken || rawToken.length > MAX_TOKEN_LENGTH || /\s/.test(rawToken)) {
    return jsonResponse(
      400,
      { error: 'Please complete the security verification check before continuing.', code: 'captcha_required' },
      origin,
      deps
    );
  }

  const identifierHash = (await sha256Hex(typedAction === 'reset_password' ? recoveryUserId : rawEmail)).slice(0, 24);

  type RateRule = { key: string; max: number; win: number; blk: number; msg: string };

  const preVerificationIpRules: RateRule[] =
    typedAction === 'login'
      ? [
          { key: `auth:login:ip:${ipHash}`, max: 20, win: 900, blk: 900, msg: 'Too many login attempts from this network. Please wait before trying again.' },
          { key: `auth:login:id:${ipHash}:${identifierHash}`, max: 8, win: 900, blk: 900, msg: 'Too many login attempts for this account. Please wait a moment before trying again.' }
        ]
      : typedAction === 'signup'
      ? [
          { key: `auth:signup:ip:${ipHash}`, max: 8, win: 3600, blk: 1800, msg: 'Too many registration attempts. Please wait before trying again.' }
        ]
      : typedAction === 'reset_password'
      ? [
          { key: `auth:reset_password:ip:${ipHash}`, max: 10, win: 900, blk: 900, msg: 'Too many password update attempts. Please wait a moment and try again.' }
        ]
      : [
          { key: `auth:${typedAction}:ip:${ipHash}`, max: 6, win: 3600, blk: 900, msg: 'Too many email requests. Please wait before requesting another link.' }
        ];

  const postVerificationIdentifierRules: RateRule[] =
    typedAction === 'login'
      ? []
      : typedAction === 'signup'
      ? [
          { key: `auth:signup:id:${identifierHash}`, max: 3, win: 3600, blk: 1800, msg: 'Too many registration attempts for this email. Please wait before trying again.' }
        ]
      : typedAction === 'reset_password'
      ? [
          { key: `auth:reset_password:id:${identifierHash}`, max: 5, win: 900, blk: 900, msg: 'Too many password update attempts. Please wait before trying again.' }
        ]
      : [
          { key: `auth:${typedAction}:cd:${identifierHash}`, max: 1, win: 60, blk: 60, msg: 'Please wait 60 seconds before requesting another email link.' },
          { key: `auth:${typedAction}:hr:${identifierHash}`, max: 2, win: 3600, blk: 3600, msg: 'Email sending limit reached (2 emails/hour on the current plan). Please wait before requesting another email.' }
        ];

  const enforceRules = async (rulesToCheck: RateRule[]): Promise<Response | null> => {
    for (const rule of rulesToCheck) {
      let checkedPg = false;
      if (serviceRoleKey) {
        const rlRes = await fetchImpl(`${supabaseUrl}/rest/v1/rpc/xos_check_auth_rate_limit`, {
          method: 'POST',
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            p_bucket_key: rule.key,
            p_max_requests: rule.max,
            p_window_seconds: rule.win,
            p_block_seconds: rule.blk
          }),
          signal: AbortSignal.timeout(4000)
        }).catch(() => null);
        if (rlRes && rlRes.ok) {
          const rows = (await rlRes.json().catch(() => [])) as Array<{ allowed?: boolean; retry_after_seconds?: number }>;
          const row = Array.isArray(rows) ? rows[0] : rows;
          if (row && typeof row.allowed === 'boolean') {
            checkedPg = true;
            if (!row.allowed) {
              const retryAfter = Math.max(1, Number(row.retry_after_seconds || 60));
              void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: 'rate_limited', ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
              return jsonResponse(429, { error: rule.msg, code: 'rate_limited', retryAfterSeconds: retryAfter }, origin, deps, { 'Retry-After': String(retryAfter) });
            }
          }
        }
      }
      if (!checkedPg) {
        const mem = checkLocalMemoryRate(rule.key, rule.max, rule.win, rule.blk, nowMs);
        if (!mem.allowed) {
          void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: 'rate_limited', ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
          return jsonResponse(429, { error: rule.msg, code: 'rate_limited', retryAfterSeconds: mem.retryAfterSec }, origin, deps, { 'Retry-After': String(mem.retryAfterSec) });
        }
      }
    }
    return null;
  };

  const preBlocked = await enforceRules(preVerificationIpRules);
  if (preBlocked) return preBlocked;

  pruneAndCapLocalCaches(nowMs);
  const tokenHash = await sha256Hex(rawToken);
  const existingExp = localConsumedTokens.get(tokenHash);
  if (existingExp && existingExp > nowMs) {
    void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: 'captcha_replay', ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
    return jsonResponse(403, { error: 'This security verification token has already been used. Please verify again.', code: 'captcha_replay' }, origin, deps);
  }
  localConsumedTokens.set(tokenHash, nowMs + CONSUMED_TTL_MS);

  let originHostname: string | null = null;
  if (origin) {
    try {
      originHostname = new URL(origin).hostname.toLowerCase().slice(0, 253) || null;
    } catch {
      originHostname = null;
    }
  }

  if (serviceRoleKey) {
    const claimRes = await fetchImpl(`${supabaseUrl}/rest/v1/rpc/xos_consume_auth_captcha_token`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        p_token_hash: tokenHash,
        p_action: typedAction,
        p_hostname: originHostname,
        p_ip_hash: ipHash,
        p_ttl_seconds: 600
      }),
      signal: AbortSignal.timeout(4000)
    }).catch(() => null);

    if (!claimRes || !claimRes.ok) {
      return jsonResponse(503, { error: 'Security verification service is temporarily unavailable. Please try again.', code: 'captcha_unavailable' }, origin, deps);
    }
    const claimed = await claimRes.json().catch(() => false);
    if (claimed !== true) {
      void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: 'captcha_replay', ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
      return jsonResponse(403, { error: 'This security verification token has already been used. Please verify again.', code: 'captcha_replay' }, origin, deps);
    }
  }

  if (origin && !isAllowedCorsOrigin(origin, deps)) {
    void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: 'captcha_hostname_mismatch', ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
    return jsonResponse(403, { error: 'Security verification hostname could not be validated.', code: 'captcha_hostname_mismatch' }, origin, deps);
  }

  if (typedAction === 'reset_password') {
    const formBody = new URLSearchParams({
      secret: turnstileSecret,
      response: rawToken,
      idempotency_key: crypto.randomUUID()
    });
    if (clientIp && clientIp !== 'unknown') {
      formBody.set('remoteip', clientIp);
    }

    const verifyRes = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody.toString(),
      signal: AbortSignal.timeout(5000)
    }).catch(() => null);

    if (!verifyRes || !verifyRes.ok) {
      return jsonResponse(503, { error: 'Security verification provider is temporarily unavailable. Please try again.', code: 'captcha_unavailable' }, origin, deps);
    }

    const verifyJson = (await verifyRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (!verifyJson || verifyJson.success !== true) {
      const errorCodes = Array.isArray(verifyJson?.['error-codes'])
        ? verifyJson['error-codes'].map(c => String(c).toLowerCase())
        : [];
      if (errorCodes.includes('invalid-input-secret') || errorCodes.includes('missing-input-secret')) {
        void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: 'captcha_secret_invalid', ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
        return jsonResponse(503, { error: 'Security verification is misconfigured on the server.', code: 'captcha_unavailable' }, origin, deps);
      }
      if (errorCodes.includes('timeout-or-duplicate')) {
        void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: 'captcha_expired', ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
        return jsonResponse(403, { error: 'Your security verification expired or was already used. Please complete it again.', code: 'captcha_expired' }, origin, deps);
      }
      void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: 'captcha_failed', ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
      return jsonResponse(403, { error: 'Security verification failed. Please complete the check again.', code: 'captcha_failed' }, origin, deps);
    }

    const returnedAction = typeof verifyJson.action === 'string' ? verifyJson.action.trim() : '';
    if (returnedAction && returnedAction !== typedAction) {
      void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: 'captcha_action_mismatch', ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
      return jsonResponse(403, { error: 'Security verification does not match this action. Please complete it again.', code: 'captcha_action_mismatch' }, origin, deps);
    }

    const returnedHostname = typeof verifyJson.hostname === 'string' ? verifyJson.hostname.trim().toLowerCase() : '';
    if (returnedHostname && !resolveAllowedEdgeHostnames(origin, deps).includes(returnedHostname)) {
      void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: 'captcha_hostname_mismatch', ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
      return jsonResponse(403, { error: 'Security verification hostname could not be validated.', code: 'captcha_hostname_mismatch' }, origin, deps);
    }

    const challengeTs = typeof verifyJson.challenge_ts === 'string' ? verifyJson.challenge_ts.trim() : '';
    if (challengeTs) {
      const parsedTs = Date.parse(challengeTs);
      const maxAgeMs = deps.maxTokenAgeMs ?? DEFAULT_MAX_TOKEN_AGE_MS;
      if (!Number.isFinite(parsedTs) || nowMs - parsedTs > maxAgeMs || parsedTs - nowMs > 60_000) {
        void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: 'captcha_expired', ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
        return jsonResponse(403, { error: 'Your security verification has expired. Please complete the check again.', code: 'captcha_expired' }, origin, deps);
      }
    }

    const postBlocked = await enforceRules(postVerificationIdentifierRules);
    if (postBlocked) return postBlocked;

    return jsonResponse(200, { ok: true, verified: true }, origin, deps);
  }

  const redirectTo = validateSafeRedirectTo(body.redirectTo, origin, deps);
  const goTrueHeaders = {
    apikey: supabaseAnonKey,
    Authorization: `Bearer ${supabaseAnonKey}`,
    'Content-Type': 'application/json'
  };
  const goTrueSecurityPayload = { gotrue_meta_security: { captcha_token: rawToken } };

  try {
    if (typedAction === 'login') {
      const upstream = await fetchImpl(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: goTrueHeaders,
        body: JSON.stringify({
          email: rawEmail,
          password: String(body.password),
          ...goTrueSecurityPayload
        }),
        signal: AbortSignal.timeout(10000)
      });
      const { okJson, data } = await parseUpstreamJsonObject(upstream);
      if (!upstream.ok) {
        const msg = String(data?.error_description || data?.msg || data?.message || '');
        const failure = classifyGoTrueFailure(upstream.status, data, msg, false, 'invalid_credentials');
        if (failure.isCaptchaFailure) {
          void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: failure.auditReason, ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
          return jsonResponse(failure.httpStatus, { error: failure.error, code: failure.code }, origin, deps);
        }
        const extraHeaders: Record<string, string> | undefined =
          failure.code === 'rate_limited'
            ? { 'Retry-After': String(Math.max(1, Number(upstream.headers.get('retry-after')) || 60)) }
            : undefined;
        return jsonResponse(
          failure.httpStatus,
          { error: failure.error, code: failure.code },
          origin,
          deps,
          extraHeaders
        );
      }

      const accessToken = typeof data.access_token === 'string' ? data.access_token.trim() : '';
      const refreshToken = typeof data.refresh_token === 'string' ? data.refresh_token.trim() : '';
      const sessionUser =
        data.user && typeof data.user === 'object' && !Array.isArray(data.user)
          ? (data.user as Record<string, unknown>)
          : null;

      if (!okJson || !accessToken || !refreshToken || !sessionUser) {
        return jsonResponse(
          502,
          { error: 'Unable to establish an authenticated session. Please try again.', code: 'invalid_session_response' },
          origin,
          deps
        );
      }

      return jsonResponse(200, {
        ok: true,
        session: {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: data.expires_in,
          expires_at: data.expires_at,
          token_type: data.token_type
        },
        user: sessionUser
      }, origin, deps);
    }

    if (typedAction === 'signup') {
      const fullName = String(body.fullName).trim();
      const upstream = await fetchImpl(`${supabaseUrl}/auth/v1/signup?redirect_to=${encodeURIComponent(redirectTo)}`, {
        method: 'POST',
        headers: goTrueHeaders,
        body: JSON.stringify({
          email: rawEmail,
          password: String(body.password),
          data: { display_name: fullName, full_name: fullName },
          ...goTrueSecurityPayload,
          ...(pkcePayload ?? {})
        }),
        signal: AbortSignal.timeout(10000)
      });
      const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      if (!upstream.ok) {
        const msg = String(data?.msg || data?.message || data?.error_description || '');
        const failure = classifyGoTrueFailure(upstream.status, data, msg, true, 'signup_failed');
        if (failure.isCaptchaFailure) {
          void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: failure.auditReason, ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
          return jsonResponse(failure.httpStatus, { error: failure.error, code: failure.code }, origin, deps);
        }
        const postBlocked = await enforceRules(postVerificationIdentifierRules);
        if (postBlocked) return postBlocked;
        const lower = msg.toLowerCase();
        if (lower.includes('already registered') || lower.includes('already been registered')) {
          return jsonResponse(200, { ok: true, needsEmailVerification: true }, origin, deps);
        }
        if (failure.auditReason === 'email_delivery_failed' || failure.auditReason === 'email_not_authorized' || failure.auditReason === 'email_provider_disabled') {
          void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: failure.auditReason, ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
        }
        return jsonResponse(failure.httpStatus, { error: failure.error, code: failure.code }, origin, deps);
      }
      const postBlocked = await enforceRules(postVerificationIdentifierRules);
      if (postBlocked) return postBlocked;
      const identities = Array.isArray((data?.user as { identities?: unknown[] } | undefined)?.identities)
        ? (data.user as { identities: unknown[] }).identities
        : Array.isArray(data?.identities)
        ? (data.identities as unknown[])
        : null;
      if (identities && identities.length === 0 && !data?.access_token) {
        return jsonResponse(200, { ok: true, needsEmailVerification: true }, origin, deps);
      }
      if (data?.access_token && data?.user) {
        return jsonResponse(200, {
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
        }, origin, deps);
      }
      return jsonResponse(200, { ok: true, needsEmailVerification: true }, origin, deps);
    }

    if (typedAction === 'magic_link') {
      const upstream = await fetchImpl(`${supabaseUrl}/auth/v1/otp?redirect_to=${encodeURIComponent(redirectTo)}`, {
        method: 'POST',
        headers: goTrueHeaders,
        body: JSON.stringify({
          email: rawEmail,
          create_user: false,
          ...goTrueSecurityPayload,
          ...(pkcePayload ?? {})
        }),
        signal: AbortSignal.timeout(10000)
      });
      if (!upstream.ok) {
        const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
        const msg = String(data?.msg || data?.message || data?.error_description || '');
        const failure = classifyGoTrueFailure(upstream.status, data, msg, true, 'otp_failed');
        if (failure.isCaptchaFailure) {
          void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: failure.auditReason, ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
          return jsonResponse(failure.httpStatus, { error: failure.error, code: failure.code }, origin, deps);
        }
        const postBlocked = await enforceRules(postVerificationIdentifierRules);
        if (postBlocked) return postBlocked;
        const lower = msg.toLowerCase();
        if (upstream.status !== 429 && (lower.includes('signups not allowed') || lower.includes('otp_disabled') || lower.includes('user not found') || lower.includes('not found'))) {
          return jsonResponse(200, { ok: true }, origin, deps);
        }
        if (failure.auditReason === 'email_delivery_failed' || failure.auditReason === 'email_not_authorized' || failure.auditReason === 'email_provider_disabled') {
          void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: failure.auditReason, ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
        }
        return jsonResponse(failure.httpStatus, { error: failure.error, code: failure.code }, origin, deps);
      }
      const postBlocked = await enforceRules(postVerificationIdentifierRules);
      if (postBlocked) return postBlocked;
      return jsonResponse(200, { ok: true }, origin, deps);
    }

    if (typedAction === 'forgot_password') {
      const upstream = await fetchImpl(`${supabaseUrl}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`, {
        method: 'POST',
        headers: goTrueHeaders,
        body: JSON.stringify({
          email: rawEmail,
          ...goTrueSecurityPayload,
          ...(pkcePayload ?? {})
        }),
        signal: AbortSignal.timeout(10000)
      });
      if (!upstream.ok) {
        const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
        const msg = String(data?.msg || data?.message || data?.error_description || '');
        const failure = classifyGoTrueFailure(upstream.status, data, msg, true, 'recover_failed');
        if (failure.isCaptchaFailure) {
          void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: failure.auditReason, ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
          return jsonResponse(failure.httpStatus, { error: failure.error, code: failure.code }, origin, deps);
        }
        const postBlocked = await enforceRules(postVerificationIdentifierRules);
        if (postBlocked) return postBlocked;
        const lower = msg.toLowerCase();
        if (upstream.status !== 429 && (lower.includes('user not found') || lower.includes('not found'))) {
          return jsonResponse(200, { ok: true }, origin, deps);
        }
        if (failure.auditReason === 'email_delivery_failed' || failure.auditReason === 'email_not_authorized' || failure.auditReason === 'email_provider_disabled') {
          void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: failure.auditReason, ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
        }
        return jsonResponse(failure.httpStatus, { error: failure.error, code: failure.code }, origin, deps);
      }
      const postBlocked = await enforceRules(postVerificationIdentifierRules);
      if (postBlocked) return postBlocked;
      return jsonResponse(200, { ok: true }, origin, deps);
    }

    const upstream = await fetchImpl(`${supabaseUrl}/auth/v1/resend?redirect_to=${encodeURIComponent(redirectTo)}`, {
      method: 'POST',
      headers: goTrueHeaders,
      body: JSON.stringify({
        type: 'signup',
        email: rawEmail,
        ...goTrueSecurityPayload,
        ...(pkcePayload ?? {})
      }),
      signal: AbortSignal.timeout(10000)
    });
    if (!upstream.ok) {
      const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      const msg = String(data?.msg || data?.message || data?.error_description || '');
      const failure = classifyGoTrueFailure(upstream.status, data, msg, true, 'resend_failed');
      if (failure.isCaptchaFailure) {
        void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: failure.auditReason, ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
        return jsonResponse(failure.httpStatus, { error: failure.error, code: failure.code }, origin, deps);
      }
      const postBlocked = await enforceRules(postVerificationIdentifierRules);
      if (postBlocked) return postBlocked;
      const lower = msg.toLowerCase();
      if (upstream.status !== 429 && (lower.includes('user not found') || lower.includes('already confirmed') || lower.includes('email_confirmed'))) {
        return jsonResponse(200, { ok: true }, origin, deps);
      }
      if (failure.auditReason === 'email_delivery_failed' || failure.auditReason === 'email_not_authorized' || failure.auditReason === 'email_provider_disabled') {
        void recordSecurityEvent({ action: typedAction, outcome: 'blocked', reason: failure.auditReason, ipHash, identifierHash }, supabaseUrl, serviceRoleKey, fetchImpl);
      }
      return jsonResponse(failure.httpStatus, { error: failure.error, code: failure.code }, origin, deps);
    }
    const postBlocked = await enforceRules(postVerificationIdentifierRules);
    if (postBlocked) return postBlocked;
    return jsonResponse(200, { ok: true }, origin, deps);
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === 'TimeoutError' ||
        err.message.toLowerCase().includes('timed out') ||
        err.message.toLowerCase().includes('timeout'));
    return jsonResponse(
      isTimeout ? 504 : 503,
      {
        error: isTimeout
          ? 'Authentication request timed out. Please try again.'
          : 'Authentication service is temporarily unavailable. Please try again.',
        code: isTimeout ? 'gateway_timeout' : 'upstream_unavailable'
      },
      origin,
      deps
    );
  }
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  Deno.serve((req: Request) => handleAuthCaptchaEdgeRequest(req));
}
