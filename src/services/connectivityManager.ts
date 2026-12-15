import { isSupabaseConfigured, supabaseAnonKey, supabaseUrl } from './supabaseConfig';

export type ConnectivityStatus = 'online' | 'checking' | 'offline';

export interface ConnectivitySnapshot {
  status: ConnectivityStatus;
  isOnline: boolean;
  isOffline: boolean;
  isChecking: boolean;
  justReconnected: boolean;
  lastOnlineAt: string | null;
  lastCheckedAt: number | null;
  browserOnLine: boolean;
}

export class OfflineReadOnlyError extends Error {
  readonly code = 'OFFLINE_READ_ONLY' as const;

  constructor(message = 'You are currently offline. You can view only.') {
    super(message);
    this.name = 'OfflineReadOnlyError';
  }
}

export class OfflineUncachedError extends Error {
  readonly code = 'OFFLINE_UNCACHED' as const;

  constructor(message = 'This section has not been synced for offline viewing yet.') {
    super(message);
    this.name = 'OfflineUncachedError';
  }
}

export function isOfflineReadOnlyError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof OfflineReadOnlyError) return true;
  if (typeof err === 'object') {
    const rec = err as { code?: unknown; name?: unknown; message?: unknown };
    if (rec.code === 'OFFLINE_READ_ONLY' || rec.name === 'OfflineReadOnlyError') {
      return true;
    }
    if (
      typeof rec.message === 'string' &&
      /you are currently offline|you can view only|offline read-only/i.test(rec.message)
    ) {
      return true;
    }
  }
  return false;
}

export function isOfflineUncachedError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof OfflineUncachedError) return true;
  if (typeof err === 'object') {
    const rec = err as { code?: unknown; name?: unknown };
    return rec.code === 'OFFLINE_UNCACHED' || rec.name === 'OfflineUncachedError';
  }
  return false;
}

export function isLikelyNetworkFailureError(err: unknown): boolean {
  if (!err) return false;
  const rec = err as { name?: unknown; code?: unknown; message?: unknown; status?: unknown };
  const status = typeof rec.status === 'number' ? rec.status : 0;
  // Server 4xx responses (excluding 408 Request Timeout and 429) prove the server was reached
  if (status >= 400 && status < 502 && status !== 408 && status !== 429) {
    return false;
  }
  if (status >= 502 && status <= 504) {
    return true;
  }
  const name = typeof rec.name === 'string' ? rec.name : '';
  if (name === 'AuthRetryableFetchError') {
    return true;
  }
  const msg = typeof rec.message === 'string' ? rec.message : String(err);
  if (name === 'TimeoutError' || /timeout|timed out/i.test(msg)) {
    return true;
  }
  if (
    name === 'AbortError' &&
    ((typeof navigator !== 'undefined' && navigator.onLine === false) ||
      /network|offline|timeout|timed out/i.test(msg))
  ) {
    return true;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  return /failed to fetch|networkerror|network request failed|load failed|err_internet_disconnected|err_network_changed|net::err_|econnrefused|enotfound|etimedout|offline|unable to connect|fetch failed/i.test(
    msg
  );
}

type Listener = (snapshot: ConnectivitySnapshot) => void;
type ProbeFn = (timeoutMs: number) => Promise<boolean>;

export interface ConnectivityTestConfig {
  status?: ConnectivityStatus | null;
  probeFn?: ProbeFn | null;
  browserOnLine?: boolean | null;
  reconnectedBannerMs?: number | null;
}

const DEFAULT_PROBE_TIMEOUT_MS = 4000;
const DEFAULT_RECONNECTED_BANNER_MS = 3500;
const FAILURE_CONFIRM_DEBOUNCE_MS = 200;

function readBrowserOnline(): boolean {
  if (testBrowserOnLineOverride !== null) {
    return testBrowserOnLineOverride;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return navigator.onLine;
  }
  return true;
}

async function defaultNetworkProbe(timeoutMs: number): Promise<boolean> {
  if (!readBrowserOnline()) {
    return false;
  }
  if (typeof fetch !== 'function') {
    return true;
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timerId = controller
    ? setTimeout(() => {
        controller.abort();
      }, timeoutMs)
    : null;

  try {
    const cleanBase = supabaseUrl.replace(/\/+$/, '');
    const useSupabaseProbe = Boolean(isSupabaseConfigured && cleanBase && supabaseAnonKey);
    const targetUrl = useSupabaseProbe ? `${cleanBase}/auth/v1/health` : '/manifest.webmanifest';
    const headers: Record<string, string> = {
      'Cache-Control': 'no-store'
    };
    if (useSupabaseProbe) {
      headers.apikey = supabaseAnonKey;
    }

    const res = await fetch(targetUrl, {
      method: useSupabaseProbe ? 'GET' : 'HEAD',
      cache: 'no-store',
      headers,
      ...(controller ? { signal: controller.signal } : {})
    });

    // Any HTTP response below 502 proves network reachability to the server.
    return res.status > 0 && res.status < 502;
  } catch {
    return false;
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

let testStatusOverride: ConnectivityStatus | null = null;
let testProbeFnOverride: ProbeFn | null = null;
let testBrowserOnLineOverride: boolean | null = null;
let reconnectedBannerDurationMs = DEFAULT_RECONNECTED_BANNER_MS;

let listeners = new Set<Listener>();
let browserListenersAttached = false;
let currentStatus: ConnectivityStatus = readBrowserOnline() ? 'online' : 'offline';
let isCheckingState = false;
let justReconnectedState = false;
let lastOnlineAtState: string | null = currentStatus === 'online' ? new Date().toISOString() : null;
let lastCheckedAtState: number | null = null;

let inFlightProbe: Promise<boolean> | null = null;
let failureDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectedTimer: ReturnType<typeof setTimeout> | null = null;
let cachedSnapshot: ConnectivitySnapshot | null = null;

let boundHandleBrowserOnline: (() => void) | null = null;
let boundHandleBrowserOffline: (() => void) | null = null;
let boundHandleVisibilityChange: (() => void) | null = null;

function buildSnapshot(): ConnectivitySnapshot {
  const effectiveStatus: ConnectivityStatus = testStatusOverride ?? currentStatus;
  const browserOnLine = readBrowserOnline();
  const isOffline =
    testStatusOverride !== null
      ? testStatusOverride !== 'online'
      : effectiveStatus !== 'online' || !browserOnLine;
  const isOnline = !isOffline;

  return {
    status: effectiveStatus,
    isOnline,
    isOffline,
    isChecking: isCheckingState,
    justReconnected: justReconnectedState && isOnline,
    lastOnlineAt: lastOnlineAtState,
    lastCheckedAt: lastCheckedAtState,
    browserOnLine
  };
}

function invalidateSnapshot() {
  cachedSnapshot = buildSnapshot();
}

function notifyListeners() {
  invalidateSnapshot();
  const snap = cachedSnapshot!;
  listeners.forEach(listener => {
    try {
      listener(snap);
    } catch {
      // Never let a listener break connectivity notifications
    }
  });
}

function clearTimers() {
  if (failureDebounceTimer !== null) {
    clearTimeout(failureDebounceTimer);
    failureDebounceTimer = null;
  }
  if (reconnectedTimer !== null) {
    clearTimeout(reconnectedTimer);
    reconnectedTimer = null;
  }
}

function scheduleReconnectedClear() {
  if (reconnectedTimer !== null) {
    clearTimeout(reconnectedTimer);
    reconnectedTimer = null;
  }
  reconnectedTimer = setTimeout(() => {
    reconnectedTimer = null;
    if (justReconnectedState) {
      justReconnectedState = false;
      notifyListeners();
    }
  }, reconnectedBannerDurationMs);
}

function transitionToOffline() {
  if (failureDebounceTimer !== null) {
    clearTimeout(failureDebounceTimer);
    failureDebounceTimer = null;
  }
  if (reconnectedTimer !== null) {
    clearTimeout(reconnectedTimer);
    reconnectedTimer = null;
  }
  const changed = currentStatus !== 'offline' || justReconnectedState || isCheckingState;
  currentStatus = 'offline';
  isCheckingState = false;
  justReconnectedState = false;
  if (changed) {
    notifyListeners();
  }
}

function transitionToOnline() {
  const wasOffline = currentStatus === 'offline';
  const nowIso = new Date().toISOString();
  lastOnlineAtState = nowIso;
  currentStatus = 'online';
  isCheckingState = false;
  if (wasOffline) {
    justReconnectedState = true;
    scheduleReconnectedClear();
  }
  notifyListeners();
}

function ensureBrowserListeners() {
  if (browserListenersAttached || typeof window === 'undefined') {
    return;
  }
  browserListenersAttached = true;

  boundHandleBrowserOnline = () => {
    void runConnectivityCheck();
  };
  boundHandleBrowserOffline = () => {
    transitionToOffline();
  };
  boundHandleVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      if (currentStatus === 'offline' || !readBrowserOnline()) {
        void runConnectivityCheck();
      }
    }
  };

  window.addEventListener('online', boundHandleBrowserOnline);
  window.addEventListener('offline', boundHandleBrowserOffline);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', boundHandleVisibilityChange);
  }
}

function detachBrowserListeners() {
  if (!browserListenersAttached || typeof window === 'undefined') {
    browserListenersAttached = false;
    return;
  }
  if (boundHandleBrowserOnline) {
    window.removeEventListener('online', boundHandleBrowserOnline);
  }
  if (boundHandleBrowserOffline) {
    window.removeEventListener('offline', boundHandleBrowserOffline);
  }
  if (boundHandleVisibilityChange && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', boundHandleVisibilityChange);
  }
  boundHandleBrowserOnline = null;
  boundHandleBrowserOffline = null;
  boundHandleVisibilityChange = null;
  browserListenersAttached = false;
}

async function runConnectivityCheck(timeoutMs: number = DEFAULT_PROBE_TIMEOUT_MS): Promise<boolean> {
  if (inFlightProbe) {
    return inFlightProbe;
  }

  if (testStatusOverride !== null) {
    return testStatusOverride === 'online';
  }

  if (!readBrowserOnline()) {
    lastCheckedAtState = Date.now();
    transitionToOffline();
    return false;
  }

  const probe = testProbeFnOverride ?? defaultNetworkProbe;
  isCheckingState = true;
  notifyListeners();

  inFlightProbe = (async () => {
    try {
      const reachable = await probe(timeoutMs);
      lastCheckedAtState = Date.now();
      if (reachable && readBrowserOnline()) {
        transitionToOnline();
        return true;
      }
      transitionToOffline();
      return false;
    } catch {
      lastCheckedAtState = Date.now();
      transitionToOffline();
      return false;
    } finally {
      inFlightProbe = null;
    }
  })();

  return inFlightProbe;
}

invalidateSnapshot();

export const connectivityManager = {
  getSnapshot(): ConnectivitySnapshot {
    ensureBrowserListeners();
    if (!cachedSnapshot) {
      invalidateSnapshot();
    }
    return cachedSnapshot!;
  },

  subscribe(listener: Listener): () => void {
    ensureBrowserListeners();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  isOffline(): boolean {
    return this.getSnapshot().isOffline;
  },

  isOnline(): boolean {
    return this.getSnapshot().isOnline;
  },

  assertOnlineForMutation(message?: string): void {
    if (this.isOffline()) {
      throw new OfflineReadOnlyError(message);
    }
  },

  async checkConnectivityNow(timeoutMs: number = DEFAULT_PROBE_TIMEOUT_MS): Promise<boolean> {
    ensureBrowserListeners();
    return runConnectivityCheck(timeoutMs);
  },

  reportNetworkSuccess(): void {
    lastCheckedAtState = Date.now();
    if (testStatusOverride !== null) return;
    if (!readBrowserOnline()) return;
    if (failureDebounceTimer !== null) {
      clearTimeout(failureDebounceTimer);
      failureDebounceTimer = null;
    }
    if (currentStatus === 'offline') {
      transitionToOnline();
    } else {
      lastOnlineAtState = new Date().toISOString();
      notifyListeners();
    }
  },

  reportNetworkFailure(): void {
    if (testStatusOverride !== null) return;
    if (!readBrowserOnline()) {
      transitionToOffline();
      return;
    }
    if (failureDebounceTimer !== null) {
      return;
    }
    failureDebounceTimer = setTimeout(() => {
      failureDebounceTimer = null;
      void runConnectivityCheck();
    }, FAILURE_CONFIRM_DEBOUNCE_MS);
  },

  dismissReconnectedNotice(): void {
    if (reconnectedTimer !== null) {
      clearTimeout(reconnectedTimer);
      reconnectedTimer = null;
    }
    if (justReconnectedState) {
      justReconnectedState = false;
      notifyListeners();
    }
  },

  destroy(): void {
    clearTimers();
    detachBrowserListeners();
    listeners.clear();
    inFlightProbe = null;
  }
};

export function configureConnectivityForTests(config: ConnectivityTestConfig | null): void {
  clearTimers();
  inFlightProbe = null;
  if (!config) {
    testStatusOverride = null;
    testProbeFnOverride = null;
    testBrowserOnLineOverride = null;
    reconnectedBannerDurationMs = DEFAULT_RECONNECTED_BANNER_MS;
    currentStatus = readBrowserOnline() ? 'online' : 'offline';
    isCheckingState = false;
    justReconnectedState = false;
    lastCheckedAtState = null;
    lastOnlineAtState = currentStatus === 'online' ? new Date().toISOString() : null;
    notifyListeners();
    return;
  }

  if ('probeFn' in config) {
    testProbeFnOverride = config.probeFn ?? null;
  }
  if ('browserOnLine' in config) {
    testBrowserOnLineOverride = config.browserOnLine ?? null;
  }
  if ('reconnectedBannerMs' in config && typeof config.reconnectedBannerMs === 'number') {
    reconnectedBannerDurationMs = Math.max(10, config.reconnectedBannerMs);
  }
  if ('status' in config) {
    testStatusOverride = config.status ?? null;
    if (config.status) {
      currentStatus = config.status;
      if (config.status === 'online') {
        lastOnlineAtState = new Date().toISOString();
      }
      justReconnectedState = false;
      isCheckingState = config.status === 'checking';
    }
  }
  notifyListeners();
}
