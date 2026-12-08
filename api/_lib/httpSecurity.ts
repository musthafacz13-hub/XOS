import { createHash } from 'node:crypto';

export const MAX_AI_JSON_BODY_BYTES = 4.5 * 1024 * 1024;
const AI_RATE_WINDOW_MS = 60_000;
const AI_RATE_MAX_IP_REQUESTS = 90;
const AI_RATE_MAX_USER_REQUESTS = 60;
const MAX_RATE_BUCKETS = 5000;

interface RateBucket {
  count: number;
  resetAt: number;
}

const rateBuckets = new Map<string, RateBucket>();

export function resetAiRateLimitBucketsForTests(): void {
  rateBuckets.clear();
}

export interface HeaderWriterLike {
  setHeader: (name: string, value: string) => void;
}

export interface RequestLike {
  method?: string;
  body?: unknown;
  ip?: string;
  socket?: { remoteAddress?: string };
  headers: Record<string, string | string[] | undefined>;
}

export function applyApiSecurityHeaders(res: HeaderWriterLike): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(direct)) {
    return typeof direct[0] === 'string' ? direct[0] : '';
  }
  return typeof direct === 'string' ? direct : '';
}

export function extractClientIp(req: RequestLike): string {
  const xff = getHeaderValue(req.headers, 'x-forwarded-for');
  if (xff) {
    const firstIp = xff.split(',')[0]?.trim();
    if (firstIp) return firstIp.slice(0, 128);
  }
  const realIp = getHeaderValue(req.headers, 'x-real-ip').trim();
  if (realIp) return realIp.slice(0, 128);
  if (typeof req.ip === 'string' && req.ip.trim()) {
    return req.ip.trim().slice(0, 128);
  }
  const sockIp = req.socket?.remoteAddress?.trim();
  return sockIp ? sockIp.slice(0, 128) : 'unknown';
}

const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function stripDangerousKeys<T>(value: T, depth: number = 0): T {
  if (depth > 24 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => stripDangerousKeys(item, depth + 1)) as unknown as T;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_JSON_KEYS.has(k)) continue;
    clean[k] = stripDangerousKeys(v, depth + 1);
  }
  return clean as T;
}

export type ParsedJsonBodyResult =
  | { ok: true; body: unknown }
  | { ok: false; status: number; body: Record<string, unknown> };

export function parseAndValidateJsonRequest(req: RequestLike): ParsedJsonBodyResult {
  const contentType = getHeaderValue(req.headers, 'content-type').trim().toLowerCase();
  if (!contentType.startsWith('application/json')) {
    return {
      ok: false,
      status: 415,
      body: {
        error: 'Content-Type must be application/json.',
        code: 'invalid_request',
        category: 'invalid_request',
        stage: 'validation'
      }
    };
  }

  const contentLengthRaw = getHeaderValue(req.headers, 'content-length').trim();
  if (contentLengthRaw) {
    const contentLength = Number(contentLengthRaw);
    if (Number.isFinite(contentLength) && contentLength > MAX_AI_JSON_BODY_BYTES) {
      return {
        ok: false,
        status: 413,
        body: {
          error: 'Request payload is too large.',
          code: 'invalid_request',
          category: 'invalid_request',
          stage: 'validation'
        }
      };
    }
  }

  const raw = req.body;
  if (Buffer.isBuffer(raw)) {
    if (raw.byteLength > MAX_AI_JSON_BODY_BYTES) {
      return {
        ok: false,
        status: 413,
        body: {
          error: 'Request payload is too large.',
          code: 'invalid_request',
          category: 'invalid_request',
          stage: 'validation'
        }
      };
    }
    const text = raw.toString('utf8').trim();
    if (!text) {
      return {
        ok: false,
        status: 400,
        body: {
          error: 'Request body cannot be empty.',
          code: 'invalid_request',
          category: 'invalid_request',
          stage: 'validation'
        }
      };
    }
    try {
      return { ok: true, body: stripDangerousKeys(JSON.parse(text)) };
    } catch {
      return {
        ok: false,
        status: 400,
        body: {
          error: 'Malformed JSON request body.',
          code: 'invalid_request',
          category: 'invalid_request',
          stage: 'validation'
        }
      };
    }
  }

  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw, 'utf8') > MAX_AI_JSON_BODY_BYTES) {
      return {
        ok: false,
        status: 413,
        body: {
          error: 'Request payload is too large.',
          code: 'invalid_request',
          category: 'invalid_request',
          stage: 'validation'
        }
      };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return {
        ok: false,
        status: 400,
        body: {
          error: 'Request body cannot be empty.',
          code: 'invalid_request',
          category: 'invalid_request',
          stage: 'validation'
        }
      };
    }
    try {
      return { ok: true, body: stripDangerousKeys(JSON.parse(trimmed)) };
    } catch {
      return {
        ok: false,
        status: 400,
        body: {
          error: 'Malformed JSON request body.',
          code: 'invalid_request',
          category: 'invalid_request',
          stage: 'validation'
        }
      };
    }
  }

  if (raw === undefined || raw === null) {
    return {
      ok: false,
      status: 400,
      body: {
        error: 'Request body cannot be empty.',
        code: 'invalid_request',
        category: 'invalid_request',
        stage: 'validation'
      }
    };
  }

  return { ok: true, body: stripDangerousKeys(raw) };
}

function consumeBucket(key: string, maxRequests: number, now: number): { allowed: boolean; retryAfterSec: number } {
  const existing = rateBuckets.get(key);
  if (!existing || now >= existing.resetAt) {
    if (rateBuckets.size >= MAX_RATE_BUCKETS) {
      for (const [k, b] of rateBuckets.entries()) {
        if (now >= b.resetAt) {
          rateBuckets.delete(k);
        }
      }
      if (rateBuckets.size >= MAX_RATE_BUCKETS) {
        rateBuckets.clear();
      }
    }
    rateBuckets.set(key, { count: 1, resetAt: now + AI_RATE_WINDOW_MS });
    return { allowed: true, retryAfterSec: 0 };
  }

  if (existing.count >= maxRequests) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000))
    };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

export function enforceAiRateLimit(
  req: RequestLike,
  res: HeaderWriterLike,
  now: number = Date.now()
): { allowed: true } | { allowed: false; status: number; body: Record<string, unknown> } {
  const clientIp = extractClientIp(req);
  const ipResult = consumeBucket(`ip:${clientIp}`, AI_RATE_MAX_IP_REQUESTS, now);
  if (!ipResult.allowed) {
    res.setHeader('Retry-After', String(ipResult.retryAfterSec));
    return {
      allowed: false,
      status: 429,
      body: {
        error: 'Too many AI requests. Please wait a moment before trying again.',
        code: 'rate_limited',
        category: 'rate_limited',
        stage: 'validation'
      }
    };
  }

  const authHeader = getHeaderValue(req.headers, 'authorization').trim();
  const bearerMatch = /^Bearer\s+([^\s]+)$/i.exec(authHeader);
  if (bearerMatch?.[1]) {
    const tokenHash = createHash('sha256').update(bearerMatch[1]).digest('hex').slice(0, 24);
    const userResult = consumeBucket(`tok:${tokenHash}`, AI_RATE_MAX_USER_REQUESTS, now);
    if (!userResult.allowed) {
      res.setHeader('Retry-After', String(userResult.retryAfterSec));
      return {
        allowed: false,
        status: 429,
        body: {
          error: 'Too many AI requests. Please wait a moment before trying again.',
          code: 'rate_limited',
          category: 'rate_limited',
          stage: 'validation'
        }
      };
    }
  }

  return { allowed: true };
}
