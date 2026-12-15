/**
 * XOS High-Performance API & Network Optimization Layer
 * Features:
 * 1. Request Coalescing (Deduplicates identical concurrent in-flight requests)
 * 2. In-Memory SWR/TTL Response Caching (Reduces redundant network traffic)
 * 3. Exponential Backoff & Retry with Jitter (Handles transient network blips)
 * 4. Client-side Rate-Limit & Throttle Protection (Guards auth and OTP endpoints)
 * 5. Automatic Timeout & AbortController Handling (Prevents hung requests)
 */
import { connectivityManager, isLikelyNetworkFailureError } from './connectivityManager';

interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl: number;
}

class ApiOptimizationService {
  // In-flight promise map for request deduplication
  private inFlightRequests = new Map<string, Promise<any>>();
  
  // In-memory response cache
  private cache = new Map<string, CacheEntry<any>>();

  // Cooldown tracker for rate-limited endpoints (email, OTP, password recovery)
  private cooldowns = new Map<string, number>();

  // Rolling 1-hour OTP/email dispatch history keyed by non-PII email hash
  private otpDispatchMemory = new Map<string, { timestamps: number[]; serverBlockedUntil: number }>();

  private static readonly OTP_STORAGE_KEY = 'ovelis:otp_rl:v1';
  private static readonly OTP_WINDOW_MS = 60 * 60 * 1000; // 1 hour
  private static readonly OTP_COOLDOWN_MS = 60 * 1000; // 60 seconds
  private static readonly OTP_HOURLY_MAX = 2; // Supabase Free Plan 2 emails/hour limit

  private hashOtpIdentifier(email: string): string {
    const normalized = email.trim().toLowerCase();
    let hash = 2166136261;
    for (let i = 0; i < normalized.length; i++) {
      hash ^= normalized.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `h_${(hash >>> 0).toString(36)}`;
  }

  private readOtpStore(): Record<string, { timestamps: number[]; serverBlockedUntil: number }> {
    const result: Record<string, { timestamps: number[]; serverBlockedUntil: number }> = {};
    for (const [k, v] of this.otpDispatchMemory.entries()) {
      result[k] = { timestamps: [...v.timestamps], serverBlockedUntil: v.serverBlockedUntil };
    }
    if (typeof window === 'undefined' || !window.localStorage) {
      return result;
    }
    try {
      const raw = window.localStorage.getItem(ApiOptimizationService.OTP_STORAGE_KEY);
      if (!raw) return result;
      const parsed = JSON.parse(raw) as Record<string, { timestamps?: unknown; serverBlockedUntil?: unknown }>;
      if (!parsed || typeof parsed !== 'object') return result;
      for (const [k, entry] of Object.entries(parsed)) {
        if (!entry || typeof entry !== 'object') continue;
        const timestamps = Array.isArray(entry.timestamps)
          ? entry.timestamps.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
          : [];
        const serverBlockedUntil =
          typeof entry.serverBlockedUntil === 'number' && Number.isFinite(entry.serverBlockedUntil)
            ? entry.serverBlockedUntil
            : 0;
        const existing = result[k];
        if (existing) {
          const merged = Array.from(new Set([...existing.timestamps, ...timestamps])).sort((a, b) => a - b);
          result[k] = {
            timestamps: merged,
            serverBlockedUntil: Math.max(existing.serverBlockedUntil, serverBlockedUntil)
          };
        } else {
          result[k] = { timestamps, serverBlockedUntil };
        }
      }
    } catch {
      // Ignore storage access errors in restricted/SSR contexts
    }
    return result;
  }

  private writeOtpStore(store: Record<string, { timestamps: number[]; serverBlockedUntil: number }>): void {
    const now = Date.now();
    const pruned: Record<string, { timestamps: number[]; serverBlockedUntil: number }> = {};
    this.otpDispatchMemory.clear();

    for (const [k, entry] of Object.entries(store)) {
      const recent = entry.timestamps.filter((ts) => now - ts < ApiOptimizationService.OTP_WINDOW_MS);
      const blocked = entry.serverBlockedUntil > now ? entry.serverBlockedUntil : 0;
      if (recent.length > 0 || blocked > 0) {
        pruned[k] = { timestamps: recent, serverBlockedUntil: blocked };
        this.otpDispatchMemory.set(k, pruned[k]);
      }
    }

    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    try {
      if (Object.keys(pruned).length === 0) {
        window.localStorage.removeItem(ApiOptimizationService.OTP_STORAGE_KEY);
      } else {
        window.localStorage.setItem(ApiOptimizationService.OTP_STORAGE_KEY, JSON.stringify(pruned));
      }
    } catch {
      // Ignore storage quota / privacy mode failures
    }
  }

  /**
   * Checks both the 60s cooldown and the 2-email/hour Supabase Free Plan rolling cap
   * using a non-PII FNV-1a hashed identifier and numeric timestamps only.
   */
  checkOtpRateLimit(
    email: string,
    action: 'magiclink' | 'resend',
    now: number = Date.now()
  ): {
    allowed: boolean;
    reason?: 'cooldown' | 'hourly_limit';
    remainingMs: number;
    remainingHourlyQuota: number;
  } {
    const cooldownRes = this.checkCooldown(
      `auth:${action}:${email.trim().toLowerCase()}`,
      ApiOptimizationService.OTP_COOLDOWN_MS,
      now
    );
    const idHash = this.hashOtpIdentifier(email);
    const store = this.readOtpStore();
    const entry = store[idHash] || { timestamps: [], serverBlockedUntil: 0 };
    const recent = entry.timestamps
      .filter((ts) => now - ts < ApiOptimizationService.OTP_WINDOW_MS)
      .sort((a, b) => a - b);

    if (entry.serverBlockedUntil > now) {
      return {
        allowed: false,
        reason: 'hourly_limit',
        remainingMs: entry.serverBlockedUntil - now,
        remainingHourlyQuota: 0
      };
    }

    if (recent.length >= ApiOptimizationService.OTP_HOURLY_MAX) {
      const oldestInWindow = recent[0];
      const remainingMs = Math.max(1000, ApiOptimizationService.OTP_WINDOW_MS - (now - oldestInWindow));
      return {
        allowed: false,
        reason: 'hourly_limit',
        remainingMs,
        remainingHourlyQuota: 0
      };
    }

    if (!cooldownRes.allowed) {
      return {
        allowed: false,
        reason: 'cooldown',
        remainingMs: cooldownRes.remainingMs,
        remainingHourlyQuota: Math.max(0, ApiOptimizationService.OTP_HOURLY_MAX - recent.length)
      };
    }

    const latestTs = recent[recent.length - 1];
    if (latestTs && now - latestTs < ApiOptimizationService.OTP_COOLDOWN_MS) {
      return {
        allowed: false,
        reason: 'cooldown',
        remainingMs: ApiOptimizationService.OTP_COOLDOWN_MS - (now - latestTs),
        remainingHourlyQuota: Math.max(0, ApiOptimizationService.OTP_HOURLY_MAX - recent.length)
      };
    }

    return {
      allowed: true,
      remainingMs: 0,
      remainingHourlyQuota: Math.max(0, ApiOptimizationService.OTP_HOURLY_MAX - recent.length)
    };
  }

  recordOtpRequest(email: string, action: 'magiclink' | 'resend', now: number = Date.now()): void {
    this.cooldowns.set(`auth:${action}:${email.trim().toLowerCase()}`, now);
    const idHash = this.hashOtpIdentifier(email);
    const store = this.readOtpStore();
    const existing = store[idHash] || { timestamps: [], serverBlockedUntil: 0 };
    const recent = existing.timestamps.filter((ts) => now - ts < ApiOptimizationService.OTP_WINDOW_MS);
    recent.push(now);
    store[idHash] = { timestamps: recent, serverBlockedUntil: existing.serverBlockedUntil };
    this.writeOtpStore(store);
  }

  recordOtpRateLimitHit(email: string, action: 'magiclink' | 'resend', blockMs: number = 15 * 60 * 1000, now: number = Date.now()): void {
    this.cooldowns.set(`auth:${action}:${email.trim().toLowerCase()}`, now);
    const idHash = this.hashOtpIdentifier(email);
    const store = this.readOtpStore();
    const existing = store[idHash] || { timestamps: [], serverBlockedUntil: 0 };
    store[idHash] = {
      timestamps: existing.timestamps.filter((ts) => now - ts < ApiOptimizationService.OTP_WINDOW_MS),
      serverBlockedUntil: Math.max(existing.serverBlockedUntil, now + blockMs)
    };
    this.writeOtpStore(store);
  }

  /**
   * Request Coalescing:
   * If an identical asynchronous operation is already running, return its existing promise
   * instead of initiating a duplicate HTTP request.
   */
  async coalesce<T>(key: string, requestFn: () => Promise<T>): Promise<T> {
    if (this.inFlightRequests.has(key)) {
      return this.inFlightRequests.get(key) as Promise<T>;
    }

    const promise = requestFn()
      .finally(() => {
        this.inFlightRequests.delete(key);
      });

    this.inFlightRequests.set(key, promise);
    return promise;
  }

  /**
   * Cached Request with TTL & Coalescing:
   * Checks the cache first. If valid, returns cached data immediately without hitting the network.
   * If expired or missing, executes coalesced request and caches the result.
   */
  async fetchWithCache<T>(
    key: string,
    requestFn: () => Promise<T>,
    ttlMs: number = 30000 // default 30s TTL
  ): Promise<T> {
    const cached = this.cache.get(key);
    const now = Date.now();

    if (cached && now - cached.timestamp < cached.ttl) {
      return cached.data as T;
    }

    return this.coalesce(key, async () => {
      const result = await requestFn();
      this.cache.set(key, {
        data: result,
        timestamp: Date.now(),
        ttl: ttlMs
      });
      return result;
    });
  }

  /**
   * Invalidate specific cache keys or key prefixes
   */
  invalidateCache(keyPrefix?: string): void {
    if (!keyPrefix) {
      this.cache.clear();
      return;
    }
    for (const key of this.cache.keys()) {
      if (key.startsWith(keyPrefix)) {
        this.cache.delete(key);
      }
    }
  }

  /**
   * Client-side rate-limit guard.
   * Prevents firing requests if a cooldown period is active.
   * Returns remaining cooldown in milliseconds (0 if allowed).
   */
  checkCooldown(
    actionKey: string,
    cooldownDurationMs: number = 60000,
    now: number = Date.now()
  ): { allowed: boolean; remainingMs: number } {
    const lastExecuted = this.cooldowns.get(actionKey);

    if (lastExecuted && now - lastExecuted < cooldownDurationMs) {
      const remainingMs = cooldownDurationMs - (now - lastExecuted);
      return { allowed: false, remainingMs };
    }

    return { allowed: true, remainingMs: 0 };
  }

  /**
   * Record that an action with cooldown was executed.
   */
  recordAction(actionKey: string): void {
    this.cooldowns.set(actionKey, Date.now());
  }

  /**
   * Execute with exponential backoff and jitter for transient errors (e.g. 5xx or network drop).
   */
  async withRetry<T>(
    operation: () => Promise<T>,
    maxRetries: number = 2,
    baseDelayMs: number = 300
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await operation();
      } catch (err: any) {
        lastError = err;
        
        // Don't retry client errors (4xx) like invalid credentials
        const status = err?.status || err?.statusCode || 0;
        if (status >= 400 && status < 500 && status !== 429) {
          throw err;
        }

        if (attempt < maxRetries) {
          // Exponential delay + random jitter
          const delay = baseDelayMs * Math.pow(2, attempt) + Math.random() * 100;
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
    }
    throw lastError;
  }

  /**
   * Optimized custom fetch implementation for Supabase global.fetch
   * - In-flight GET request deduplication (only when no caller-specific AbortSignal is attached)
   * - Independent per-request AbortController lifecycle (no shared cancellation across mutations)
   * - Separate read timeout (default 12s) and write timeout (default 45s) with explicit TimeoutError
   */
  createOptimizedFetch(timeoutMs: number = 12000, writeTimeoutMs: number = 45000): typeof fetch {
    return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const requestObj = typeof Request !== 'undefined' && input instanceof Request ? input : null;
      const method = (init?.method || requestObj?.method || 'GET').toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const parentSignal = init?.signal ?? requestObj?.signal;

      const headersSource = init?.headers ?? requestObj?.headers;
      let authMarker = 'anon';
      if (headersSource) {
        if (headersSource instanceof Headers) {
          authMarker = headersSource.get('authorization')?.slice(-16) || 'anon';
        } else if (Array.isArray(headersSource)) {
          const found = headersSource.find(([k]) => k.toLowerCase() === 'authorization');
          authMarker = found?.[1]?.slice(-16) || 'anon';
        } else {
          const rec = headersSource as Record<string, string>;
          authMarker = (rec.Authorization || rec.authorization || '').slice(-16) || 'anon';
        }
      }

      const isSafeRead = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
      const effectiveTimeoutMs = isSafeRead ? timeoutMs : Math.max(timeoutMs, writeTimeoutMs);

      // Only coalesce safe idempotent GET requests that do not carry a caller-specific AbortSignal
      const isCoalesceable = method === 'GET' && !parentSignal;
      const coalesceKey = isCoalesceable ? `fetch:${authMarker}:${url}` : null;

      const performFetch = async (): Promise<Response> => {
        if (parentSignal?.aborted) {
          throw parentSignal.reason ?? new DOMException('Fetch is aborted', 'AbortError');
        }

        if (connectivityManager.isOffline()) {
          throw new TypeError('Failed to fetch');
        }

        const controller = new AbortController();
        let timedOut = false;
        const timeoutId =
          effectiveTimeoutMs > 0
            ? setTimeout(() => {
                timedOut = true;
                const timeoutErr = new DOMException(
                  `Request timed out after ${effectiveTimeoutMs}ms`,
                  'TimeoutError'
                );
                controller.abort(timeoutErr);
              }, effectiveTimeoutMs)
            : null;

        const onParentAbort = () => {
          controller.abort(parentSignal?.reason);
        };

        try {
          if (parentSignal) {
            parentSignal.addEventListener('abort', onParentAbort, { once: true });
          }

          const response =
            requestObj && !init
              ? await fetch(new Request(requestObj.clone(), { signal: controller.signal }))
              : await fetch(input, {
                  ...init,
                  signal: controller.signal
                });

          if (response.status >= 502 && response.status <= 504) {
            connectivityManager.reportNetworkFailure();
          } else if (response.status > 0 && response.status < 500) {
            connectivityManager.reportNetworkSuccess();
          }

          return response;
        } catch (err) {
          if (timedOut) {
            connectivityManager.reportNetworkFailure();
            throw new DOMException(
              `Request timed out after ${effectiveTimeoutMs}ms`,
              'TimeoutError'
            );
          }
          if (!parentSignal?.aborted && isLikelyNetworkFailureError(err)) {
            connectivityManager.reportNetworkFailure();
          }
          throw err;
        } finally {
          if (timeoutId !== null) {
            clearTimeout(timeoutId);
          }
          if (parentSignal) {
            parentSignal.removeEventListener('abort', onParentAbort);
          }
        }
      };

      if (coalesceKey) {
        // Clone response because a Response body stream can only be read once
        const res = await this.coalesce(coalesceKey, performFetch);
        return res.clone();
      }

      return performFetch();
    };
  }
}

export const apiOptimization = new ApiOptimizationService();
