import type { Session } from '@supabase/supabase-js';
import { isLikelyNetworkFailureError } from './connectivityManager';

export const OFFLINE_SESSION_STORAGE_KEY = 'xos_auth_session';
// Allow offline read-only viewing of cached workspace data for up to 24 hours past access-token expiry.
export const OFFLINE_AUTH_MAX_STALE_MS = 24 * 60 * 60 * 1000;

export function isNonRetryableAuthServerError(err: unknown): boolean {
  if (!err || isLikelyNetworkFailureError(err)) {
    return false;
  }

  const rec = typeof err === 'object' ? (err as { name?: unknown; status?: unknown; code?: unknown; message?: unknown }) : null;
  const name = typeof rec?.name === 'string' ? rec.name : '';
  const status = typeof rec?.status === 'number' ? rec.status : 0;
  const code = typeof rec?.code === 'string' ? rec.code.toLowerCase() : '';
  const msg = typeof rec?.message === 'string' ? rec.message.toLowerCase() : String(err).toLowerCase();

  if (name === 'AuthSessionMissingError' || name === 'AuthInvalidJwtError') {
    return true;
  }

  if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return true;
  }

  if (
    /invalid_grant|refresh_token_not_found|refresh_token_already_used|session_not_found|session_expired|bad_jwt|invalid jwt|user_not_found|user_banned/.test(
      `${code} ${msg}`
    )
  ) {
    return true;
  }

  return name === 'AuthApiError';
}

function normalizeExpiresAtMs(rawExpiresAt: unknown): number | null {
  if (typeof rawExpiresAt !== 'number' || !Number.isFinite(rawExpiresAt) || rawExpiresAt <= 0) {
    return null;
  }
  // Supabase GoTrue stores `expires_at` in Unix seconds; normalize to milliseconds.
  return rawExpiresAt < 1e12 ? rawExpiresAt * 1000 : rawExpiresAt;
}

export function validateOfflineSessionCandidate(
  candidate: unknown,
  nowMs: number = Date.now(),
  maxStaleMs: number = OFFLINE_AUTH_MAX_STALE_MS
): Session | null {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return null;
  }

  const unwrapped =
    'currentSession' in candidate
      ? (candidate as { currentSession?: unknown }).currentSession
      : candidate;

  if (!unwrapped || typeof unwrapped !== 'object' || Array.isArray(unwrapped)) {
    return null;
  }

  const sess = unwrapped as Partial<Session>;
  const userId = typeof sess.user?.id === 'string' ? sess.user.id.trim() : '';
  const accessToken = typeof sess.access_token === 'string' ? sess.access_token.trim() : '';
  const refreshToken = typeof sess.refresh_token === 'string' ? sess.refresh_token.trim() : '';

  if (!userId || !accessToken || !refreshToken) {
    return null;
  }

  const expiresAtMs = normalizeExpiresAtMs(sess.expires_at);
  if (expiresAtMs === null) {
    return null;
  }

  if (expiresAtMs + maxStaleMs < nowMs) {
    return null;
  }

  return sess as Session;
}

export function readValidatedOfflineAuthSession(
  nowMs: number = Date.now(),
  maxStaleMs: number = OFFLINE_AUTH_MAX_STALE_MS
): Session | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage?.getItem(OFFLINE_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return validateOfflineSessionCandidate(parsed, nowMs, maxStaleMs);
  } catch {
    return null;
  }
}

export function readValidatedOfflineUserId(
  nowMs: number = Date.now(),
  maxStaleMs: number = OFFLINE_AUTH_MAX_STALE_MS
): string | null {
  return readValidatedOfflineAuthSession(nowMs, maxStaleMs)?.user?.id ?? null;
}

export function clearStoredAuthSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.removeItem(OFFLINE_SESSION_STORAGE_KEY);
    window.localStorage?.removeItem(`${OFFLINE_SESSION_STORAGE_KEY}-user`);
    window.localStorage?.removeItem(`${OFFLINE_SESSION_STORAGE_KEY}-code-verifier`);
  } catch {
    // Ignore storage access restrictions
  }
}
