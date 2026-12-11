/**
 * OVELIS Supabase Edge Function: auth-captcha-gate
 * Deployable alternative/backup edge gateway verifying Cloudflare Turnstile tokens,
 * enforcing atomic single-use token replay protection and rate limits in PostgreSQL,
 * and forwarding verified authentication actions to Supabase GoTrue.
 */

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve: (handler: (req: Request) => Response | Promise<Response>) => void;
};

type AuthGatewayAction =
  | 'login'
  | 'signup'
  | 'magic_link'
  | 'forgot_password'
  | 'resend_verification'
  | 'reset_password';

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
const MAX_TOKEN_AGE_MS = 300_000;
const CONSUMED_TTL_MS = 600_000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const localConsumedTokens = new Map<string, number>();
const localRateBuckets = new Map<string, { count: number; windowResetAt: number; blockedUntil: number }>();

function getEnv(key: string): string {
  return String(Deno.env.get(key) ?? '').trim();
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

function isAllowedCorsOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1')) {
      return true;
    }
    if (parsed.protocol === 'https:' && (host === 'xos-chi.vercel.app' || host.endsWith('.vercel.app') || host.endsWith('.run.app'))) {
      return true;
    }
    const configuredSite = getEnv('APP_URL') || getEnv('VITE_SITE_URL') || getEnv('SITE_URL');
    if (configuredSite) {
      const configuredParsed = new URL(configuredSite.startsWith('http') ? configuredSite : `https://${configuredSite}`);
      if (parsed.origin === configuredParsed.origin) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function buildHeaders(origin: string, extra?: Record<string, string>): HeadersInit {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    Vary: 'Origin'
  };
  if (isAllowedCorsOrigin(origin)) {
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
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: buildHeaders(origin, extraHeaders)
  });
}

function resolveAllowedHostnames(origin: string): string[] {
  const hosts = new Set<string>(['localhost', '127.0.0.1', 'xos-chi.vercel.app']);
  const csv = getEnv('TURNSTILE_ALLOWED_HOSTNAMES');
  if (csv) {
    for (const part of csv.split(',')) {
      const clean = part.trim().toLowerCase();
      if (clean) hosts.add(clean);
    }
  }
  for (const key of ['APP_URL', 'VITE_SITE_URL', 'SITE_URL']) {
    const raw = getEnv(key);
    if (!raw || raw === 'MY_APP_URL') continue;
    try {
      const u = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
      if (u.hostname) hosts.add(u.hostname.toLowerCase());
    } catch {
      // Ignore malformed env host
    }
  }
  if (origin) {
    try {
      const u = new URL(origin);
      const h = u.hostname.toLowerCase();
      if (h === 'xos-chi.vercel.app' || h === 'localhost' || h === '127.0.0.1' || h.endsWith('.vercel.app') || h.endsWith('.run.app')) {
        hosts.add(h);
      }
    } catch {
      // Ignore malformed origin
    }
  }
  return Array.from(hosts);
}

function validateSafeRedirectTo(rawRedirect: unknown, origin: string): string {
  const defaultRedirect = 'https://xos-chi.vercel.app/auth/callback';
  if (typeof rawRedirect !== 'string' || !rawRedirect.trim()) {
    if (isAllowedCorsOrigin(origin)) {
      return `${new URL(origin).origin}/auth/callback`;
    }
    return defaultRedirect;
  }
  try {
    const parsed = new URL(rawRedirect.trim());
    const h = parsed.hostname.toLowerCase();
    const isLocal = parsed.protocol === 'http:' && (h === 'localhost' || h === '127.0.0.1');
    const isAllowed = parsed.protocol === 'https:' && (h === 'xos-chi.vercel.app' || h.endsWith('.vercel.app') || h.endsWith('.run.app'));
    if ((isLocal || isAllowed) && parsed.pathname === '/auth/callback') {
      const cleanType = parsed.searchParams.get('type') === 'recovery' ? '?type=recovery' : '';
      return `${parsed.origin}/auth/callback${cleanType}`;
    }
  } catch {
    // Fall back to default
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

function checkLocalMemoryRate(key: string, maxRequests: number, windowSec: number, blockSec: number, nowMs: number) {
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

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin') || '';

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildHeaders(origin) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed.', code: 'method_not_allowed' }, origin, { Allow: 'POST' });
  }

  const contentType = (req.headers.get('content-type') || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    return jsonResponse(415, { error: 'Content-Type must be application/json.', code: 'invalid_request' }, origin);
  }

  const rawText = await req.text();
  if (!rawText.trim()) {
    return jsonResponse(400, { error: 'Request body cannot be empty.', code: 'invalid_request' }, origin);
  }
  if (new TextEncoder().encode(rawText).byteLength > MAX_JSON_BYTES) {
    return jsonResponse(413, { error: 'Request payload is too large.', code: 'payload_too_large' }, origin);
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = stripForbiddenKeys(JSON.parse(rawText));
  } catch {
    return jsonResponse(400, { error: 'Malformed JSON request body.', code: 'invalid_request' }, origin);
  }

  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    return jsonResponse(400, { error: 'Invalid authentication request payload.', code: 'invalid_request' }, origin);
  }

  const body = parsedRaw as Record<string, unknown>;
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (!SUPPORTED_ACTIONS.has(action)) {
    return jsonResponse(400, { error: 'Unsupported authentication action.', code: 'invalid_action' }, origin);
  }

  const typedAction = action as AuthGatewayAction;
  const supabaseUrl = getEnv('SUPABASE_URL').replace(/\/+$/, '');
  const supabaseAnonKey = getEnv('SUPABASE_ANON_KEY');
  const serviceRoleKey = getEnv('SUPABASE_SERVICE_ROLE_KEY');
  const turnstileSecret = getEnv('TURNSTILE_SECRET_KEY');

  if (!supabaseUrl || !supabaseAnonKey || !turnstileSecret) {
    return jsonResponse(503, { error: 'Security verification is not configured on the server.', code: 'captcha_unavailable' }, origin);
  }

  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (typedAction !== 'reset_password' && !EMAIL_PATTERN.test(rawEmail)) {
    return jsonResponse(400, { error: 'Please enter a valid email address.', code: 'invalid_email' }, origin);
  }

  const clientIp =
    (req.headers.get('cf-connecting-ip') ||
      req.headers.get('x-forwarded-for')?.split(',')[0] ||
      req.headers.get('x-real-ip') ||
      'unknown').trim();
  const ipHash = (await sha256Hex(clientIp || 'unknown')).slice(0, 24);

  let recoveryUserId = '';
  if (typedAction === 'reset_password') {
    const authHeader = (req.headers.get('authorization') || '').trim();
    const match = /^Bearer\s+([^\s]+)$/i.exec(authHeader);
    if (!match?.[1]) {
      return jsonResponse(401, { error: 'A verified recovery session is required.', code: 'unauthorized' }, origin);
    }
    const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${match[1]}` },
      signal: AbortSignal.timeout(5000)
    }).catch(() => null);
    if (!userRes || !userRes.ok) {
      return jsonResponse(401, { error: 'A verified recovery session is required.', code: 'unauthorized' }, origin);
    }
    const userJson = (await userRes.json().catch(() => ({}))) as { id?: string };
    if (!userJson?.id) {
      return jsonResponse(401, { error: 'A verified recovery session is required.', code: 'unauthorized' }, origin);
    }
    recoveryUserId = String(userJson.id);
  }

  const identifierHash = (await sha256Hex(typedAction === 'reset_password' ? recoveryUserId : rawEmail)).slice(0, 24);
  const nowMs = Date.now();

  const rules =
    typedAction === 'login'
      ? [
          { key: `auth:login:ip:${ipHash}`, max: 20, win: 900, blk: 900, msg: 'Too many login attempts from this network. Please wait before trying again.' },
          { key: `auth:login:id:${ipHash}:${identifierHash}`, max: 8, win: 900, blk: 900, msg: 'Too many login attempts for this account. Please wait a moment before trying again.' }
        ]
      : typedAction === 'signup'
      ? [
          { key: `auth:signup:ip:${ipHash}`, max: 8, win: 3600, blk: 1800, msg: 'Too many registration attempts. Please wait before trying again.' },
          { key: `auth:signup:id:${identifierHash}`, max: 3, win: 3600, blk: 1800, msg: 'Too many registration attempts for this email. Please wait before trying again.' }
        ]
      : typedAction === 'reset_password'
      ? [
          { key: `auth:reset_password:ip:${ipHash}`, max: 10, win: 900, blk: 900, msg: 'Too many password update attempts. Please wait a moment and try again.' },
          { key: `auth:reset_password:id:${identifierHash}`, max: 5, win: 900, blk: 900, msg: 'Too many password update attempts. Please wait before trying again.' }
        ]
      : [
          { key: `auth:${typedAction}:ip:${ipHash}`, max: 6, win: 3600, blk: 900, msg: 'Too many email requests. Please wait before requesting another link.' },
          { key: `auth:${typedAction}:cd:${identifierHash}`, max: 1, win: 60, blk: 60, msg: 'Please wait 60 seconds before requesting another email link.' },
          { key: `auth:${typedAction}:hr:${identifierHash}`, max: 2, win: 3600, blk: 3600, msg: 'Email sending limit reached (2 emails/hour on the current plan). Please wait before requesting another email.' }
        ];

  for (const rule of rules) {
    let checkedPg = false;
    if (serviceRoleKey) {
      const rlRes = await fetch(`${supabaseUrl}/rest/v1/rpc/xos_check_auth_rate_limit`, {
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
            return jsonResponse(429, { error: rule.msg, code: 'rate_limited', retryAfterSeconds: retryAfter }, origin, { 'Retry-After': String(retryAfter) });
          }
        }
      }
    }
    if (!checkedPg) {
      const mem = checkLocalMemoryRate(rule.key, rule.max, rule.win, rule.blk, nowMs);
      if (!mem.allowed) {
        return jsonResponse(429, { error: rule.msg, code: 'rate_limited', retryAfterSeconds: mem.retryAfterSec }, origin, { 'Retry-After': String(mem.retryAfterSec) });
      }
    }
  }

  const rawToken = typeof body.captchaToken === 'string' ? body.captchaToken.trim() : '';
  if (!rawToken || rawToken.length > MAX_TOKEN_LENGTH || /\s/.test(rawToken)) {
    return jsonResponse(400, { error: 'Please complete the security verification check before continuing.', code: 'captcha_required' }, origin);
  }

  const tokenHash = await sha256Hex(rawToken);
  const existingExp = localConsumedTokens.get(tokenHash);
  if (existingExp && existingExp > nowMs) {
    return jsonResponse(403, { error: 'This security verification token has already been used. Please verify again.', code: 'captcha_replay' }, origin);
  }
  localConsumedTokens.set(tokenHash, nowMs + CONSUMED_TTL_MS);

  if (serviceRoleKey) {
    const claimRes = await fetch(`${supabaseUrl}/rest/v1/rpc/xos_consume_auth_captcha_token`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        p_token_hash: tokenHash,
        p_action: typedAction,
        p_hostname: null,
        p_ip_hash: ipHash,
        p_ttl_seconds: 600
      }),
      signal: AbortSignal.timeout(4000)
    }).catch(() => null);

    if (!claimRes || !claimRes.ok) {
      return jsonResponse(503, { error: 'Security verification service is temporarily unavailable. Please try again.', code: 'captcha_unavailable' }, origin);
    }
    const claimed = await claimRes.json().catch(() => false);
    if (claimed !== true) {
      return jsonResponse(403, { error: 'This security verification token has already been used. Please verify again.', code: 'captcha_replay' }, origin);
    }
  }

  const formBody = new URLSearchParams({
    secret: turnstileSecret,
    response: rawToken,
    idempotency_key: crypto.randomUUID()
  });
  if (clientIp && clientIp !== 'unknown') {
    formBody.set('remoteip', clientIp);
  }

  const verifyRes = await fetch(TURNSTILE_VERIFY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formBody.toString(),
    signal: AbortSignal.timeout(5000)
  }).catch(() => null);

  if (!verifyRes || !verifyRes.ok) {
    return jsonResponse(503, { error: 'Security verification provider is temporarily unavailable. Please try again.', code: 'captcha_unavailable' }, origin);
  }

  const verifyJson = (await verifyRes.json().catch(() => null)) as Record<string, unknown> | null;
  if (!verifyJson || verifyJson.success !== true) {
    const errorCodes = Array.isArray(verifyJson?.['error-codes'])
      ? verifyJson['error-codes'].map(c => String(c).toLowerCase())
      : [];
    if (errorCodes.includes('timeout-or-duplicate')) {
      return jsonResponse(403, { error: 'Your security verification expired or was already used. Please complete it again.', code: 'captcha_expired' }, origin);
    }
    return jsonResponse(403, { error: 'Security verification failed. Please complete the check again.', code: 'captcha_failed' }, origin);
  }

  const returnedAction = typeof verifyJson.action === 'string' ? verifyJson.action.trim() : '';
  if (returnedAction && returnedAction !== typedAction) {
    return jsonResponse(403, { error: 'Security verification does not match this action. Please complete it again.', code: 'captcha_action_mismatch' }, origin);
  }

  const returnedHostname = typeof verifyJson.hostname === 'string' ? verifyJson.hostname.trim().toLowerCase() : '';
  if (returnedHostname && !resolveAllowedHostnames(origin).includes(returnedHostname)) {
    return jsonResponse(403, { error: 'Security verification hostname could not be validated.', code: 'captcha_hostname_mismatch' }, origin);
  }

  const challengeTs = typeof verifyJson.challenge_ts === 'string' ? verifyJson.challenge_ts.trim() : '';
  if (challengeTs) {
    const parsedTs = Date.parse(challengeTs);
    if (!Number.isFinite(parsedTs) || nowMs - parsedTs > MAX_TOKEN_AGE_MS || parsedTs - nowMs > 60_000) {
      return jsonResponse(403, { error: 'Your security verification has expired. Please complete the check again.', code: 'captcha_expired' }, origin);
    }
  }

  if (typedAction === 'reset_password') {
    return jsonResponse(200, { ok: true, verified: true }, origin);
  }

  const forwardCaptcha = getEnv('AUTH_FORWARD_TURNSTILE_TO_GOTRUE') === 'true';
  const redirectTo = validateSafeRedirectTo(body.redirectTo, origin);

  if (typedAction === 'login') {
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password) {
      return jsonResponse(400, { error: 'Please enter your password.', code: 'invalid_password' }, origin);
    }
    const upstream = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: rawEmail,
        password,
        ...(forwardCaptcha ? { gotrue_meta_security: { captcha_token: rawToken } } : {})
      }),
      signal: AbortSignal.timeout(10000)
    });
    const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    if (!upstream.ok || !data?.access_token || !data?.user) {
      const msg = String(data?.error_description || data?.msg || data?.message || 'Invalid login credentials');
      return jsonResponse(upstream.status === 429 ? 429 : 401, { error: sanitizeUpstreamMessage(msg), code: upstream.status === 429 ? 'rate_limited' : 'invalid_credentials' }, origin);
    }
    return jsonResponse(200, {
      ok: true,
      session: {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_in: data.expires_in,
        expires_at: data.expires_at,
        token_type: data.token_type
      },
      user: data.user
    }, origin);
  }

  if (typedAction === 'signup') {
    const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!fullName) return jsonResponse(400, { error: 'Please enter your full name.', code: 'invalid_name' }, origin);
    if (password.length < 8) return jsonResponse(400, { error: 'Password must be at least 8 characters long.', code: 'weak_password' }, origin);

    const upstream = await fetch(`${supabaseUrl}/auth/v1/signup?redirect_to=${encodeURIComponent(redirectTo)}`, {
      method: 'POST',
      headers: { apikey: supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: rawEmail,
        password,
        data: { display_name: fullName, full_name: fullName },
        ...(forwardCaptcha ? { gotrue_meta_security: { captcha_token: rawToken } } : {})
      }),
      signal: AbortSignal.timeout(10000)
    });
    const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    if (!upstream.ok) {
      const msg = String(data?.msg || data?.message || data?.error_description || '');
      const lower = msg.toLowerCase();
      if (lower.includes('already registered') || lower.includes('already been registered')) {
        return jsonResponse(200, { ok: true, needsEmailVerification: true }, origin);
      }
      return jsonResponse(upstream.status === 429 ? 429 : 400, { error: sanitizeUpstreamMessage(msg), code: upstream.status === 429 ? 'rate_limited' : 'signup_failed' }, origin);
    }
    const identities = Array.isArray((data?.user as { identities?: unknown[] } | undefined)?.identities)
      ? (data.user as { identities: unknown[] }).identities
      : Array.isArray(data?.identities)
      ? (data.identities as unknown[])
      : null;
    if (identities && identities.length === 0 && !data?.access_token) {
      return jsonResponse(200, { ok: true, needsEmailVerification: true }, origin);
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
      }, origin);
    }
    return jsonResponse(200, { ok: true, needsEmailVerification: true }, origin);
  }

  if (typedAction === 'magic_link') {
    const upstream = await fetch(`${supabaseUrl}/auth/v1/otp?redirect_to=${encodeURIComponent(redirectTo)}`, {
      method: 'POST',
      headers: { apikey: supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: rawEmail,
        create_user: false,
        ...(forwardCaptcha ? { gotrue_meta_security: { captcha_token: rawToken } } : {})
      }),
      signal: AbortSignal.timeout(10000)
    });
    if (!upstream.ok) {
      const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      const msg = String(data?.msg || data?.message || data?.error_description || '');
      const lower = msg.toLowerCase();
      if (upstream.status !== 429 && (lower.includes('signups not allowed') || lower.includes('otp_disabled') || lower.includes('user not found') || lower.includes('not found'))) {
        return jsonResponse(200, { ok: true }, origin);
      }
      return jsonResponse(upstream.status === 429 ? 429 : 400, { error: sanitizeUpstreamMessage(msg), code: upstream.status === 429 ? 'rate_limited' : 'otp_failed' }, origin);
    }
    return jsonResponse(200, { ok: true }, origin);
  }

  if (typedAction === 'forgot_password') {
    const upstream = await fetch(`${supabaseUrl}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`, {
      method: 'POST',
      headers: { apikey: supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: rawEmail,
        ...(forwardCaptcha ? { gotrue_meta_security: { captcha_token: rawToken } } : {})
      }),
      signal: AbortSignal.timeout(10000)
    });
    if (!upstream.ok) {
      const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      const msg = String(data?.msg || data?.message || data?.error_description || '');
      const lower = msg.toLowerCase();
      if (upstream.status !== 429 && (lower.includes('user not found') || lower.includes('not found'))) {
        return jsonResponse(200, { ok: true }, origin);
      }
      return jsonResponse(upstream.status === 429 ? 429 : 400, { error: sanitizeUpstreamMessage(msg), code: upstream.status === 429 ? 'rate_limited' : 'recover_failed' }, origin);
    }
    return jsonResponse(200, { ok: true }, origin);
  }

  const upstream = await fetch(`${supabaseUrl}/auth/v1/resend?redirect_to=${encodeURIComponent(redirectTo)}`, {
    method: 'POST',
    headers: { apikey: supabaseAnonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'signup',
      email: rawEmail,
      ...(forwardCaptcha ? { gotrue_meta_security: { captcha_token: rawToken } } : {})
    }),
    signal: AbortSignal.timeout(10000)
  });
  if (!upstream.ok) {
    const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    const msg = String(data?.msg || data?.message || data?.error_description || '');
    const lower = msg.toLowerCase();
    if (upstream.status !== 429 && (lower.includes('user not found') || lower.includes('already confirmed') || lower.includes('email_confirmed'))) {
      return jsonResponse(200, { ok: true }, origin);
    }
    return jsonResponse(upstream.status === 429 ? 429 : 400, { error: sanitizeUpstreamMessage(msg), code: upstream.status === 429 ? 'rate_limited' : 'resend_failed' }, origin);
  }
  return jsonResponse(200, { ok: true }, origin);
});
