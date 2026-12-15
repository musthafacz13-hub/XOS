/**
 * Authentication Context & Provider for XOS
 * Manages Supabase session, user state, and authentication flows.
 */
import React, { createContext, useContext, useEffect, useState, useMemo, useCallback, useRef } from 'react';
import type { User, Session } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabaseUrl, supabaseAnonKey } from '../services/supabaseConfig';
import { apiOptimization } from '../services/apiClient';
import {
  clearAuthUrlParams,
  getValidatedOAuthRedirectUrl,
  isSafeExternalUrl,
  normalizeAuthEmail,
  sanitizeAuthErrorMessage
} from '../utils/authValidation';
import { createThrottledRefreshTrigger } from '../utils/refreshScheduler';
import { isTurnstileEnabled } from '../components/auth/turnstileConfig';
import { connectivityManager, isLikelyNetworkFailureError } from '../services/connectivityManager';
import { offlineCache } from '../services/offlineCache';
import {
  clearStoredAuthSession,
  isNonRetryableAuthServerError,
  readValidatedOfflineAuthSession
} from '../services/offlineAuth';

let supabaseModulePromise: Promise<typeof import('../services/supabase')> | null = null;
function loadSupabaseModule(): Promise<typeof import('../services/supabase')> {
  if (!supabaseModulePromise) {
    supabaseModulePromise = import('../services/supabase');
  }
  return supabaseModulePromise;
}

let repositoryModulePromise: Promise<typeof import('../services/repository')> | null = null;
function loadRepositoryModule(): Promise<typeof import('../services/repository')> {
  if (!repositoryModulePromise) {
    repositoryModulePromise = import('../services/repository');
  }
  return repositoryModulePromise;
}

let monthlySuggestionsModulePromise: Promise<typeof import('../services/monthlySuggestionsService')> | null = null;
function loadMonthlySuggestionsModule(): Promise<typeof import('../services/monthlySuggestionsService')> {
  if (!monthlySuggestionsModulePromise) {
    monthlySuggestionsModulePromise = import('../services/monthlySuggestionsService');
  }
  return monthlySuggestionsModulePromise;
}

const authRuntimeActivators = new Set<() => void>();
export function preloadAuthRuntime(): void {
  authRuntimeActivators.forEach((activate) => activate());
}

const MAX_CLIENT_GATEWAY_TIMEOUT_MS = 15000;
const SUPABASE_PKCE_VERIFIER_STORAGE_KEY = 'xos_auth_session-code-verifier';
const usedClientCaptchaTokens = new Set<string>();

export function resetClientCaptchaTokensForTests(): void {
  usedClientCaptchaTokens.clear();
}

function createGatewayTimeoutSignal(timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timerId = setTimeout(() => {
    const timeoutErr =
      typeof DOMException !== 'undefined'
        ? new DOMException(`Authentication request timed out after ${timeoutMs}ms`, 'TimeoutError')
        : Object.assign(new Error(`Authentication request timed out after ${timeoutMs}ms`), { name: 'TimeoutError' });
    controller.abort(timeoutErr);
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timerId)
  };
}

interface PreparedPkceFlow {
  codeChallenge: string;
  codeChallengeMethod: 's256';
  serializedValue: string;
}

async function preparePkceChallengeForGateway(isPasswordRecovery = false): Promise<PreparedPkceFlow | null> {
  if (
    typeof window === 'undefined' ||
    !window.localStorage ||
    typeof crypto === 'undefined' ||
    typeof crypto.getRandomValues !== 'function' ||
    !crypto.subtle
  ) {
    return null;
  }
  try {
    const randomBytes = new Uint8Array(56);
    crypto.getRandomValues(randomBytes);
    const codeVerifier = Array.from(randomBytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
    const hashBytes = new Uint8Array(digest);
    const binary = Array.from(hashBytes, (c) => String.fromCharCode(c)).join('');
    const codeChallenge = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const storedValue = isPasswordRecovery ? `${codeVerifier}/recovery` : codeVerifier;
    const serializedValue = JSON.stringify(storedValue);
    window.localStorage.setItem(SUPABASE_PKCE_VERIFIER_STORAGE_KEY, serializedValue);
    return {
      codeChallenge,
      codeChallengeMethod: 's256',
      serializedValue
    };
  } catch {
    return null;
  }
}

function rollbackPkceVerifierIfUnused(prepared: PreparedPkceFlow | null): void {
  if (!prepared || typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    if (window.localStorage.getItem(SUPABASE_PKCE_VERIFIER_STORAGE_KEY) === prepared.serializedValue) {
      window.localStorage.removeItem(SUPABASE_PKCE_VERIFIER_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors
  }
}

function claimClientCaptchaToken(rawToken?: string): boolean {
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!token) return false;
  if (usedClientCaptchaTokens.has(token)) {
    return false;
  }
  if (usedClientCaptchaTokens.size >= 100) {
    const oldest = usedClientCaptchaTokens.values().next().value;
    if (oldest) usedClientCaptchaTokens.delete(oldest);
  }
  usedClientCaptchaTokens.add(token);
  return true;
}

function getAuthEdgeGateUrl(): string {
  return `${supabaseUrl}/functions/v1/auth-captcha-gate`;
}

function shouldUseAuthGateway(): boolean {
  if (typeof window === 'undefined') return false;
  return isSupabaseConfigured && isTurnstileEnabled();
}

export interface AuthGatewayCallDeps {
  fetchImpl?: typeof fetch;
  gatewayUrl?: string;
  anonKey?: string;
  timeoutMs?: number;
}

export interface AuthGatewayResult {
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
  error?: string;
  code?: string;
}

export async function postAuthGateway(
  payload: Record<string, unknown>,
  accessToken?: string,
  deps?: AuthGatewayCallDeps
): Promise<AuthGatewayResult> {
  const token = typeof payload.captchaToken === 'string' ? payload.captchaToken.trim() : '';
  if (!token) {
    return {
      ok: false,
      status: 400,
      data: { code: 'captcha_required' },
      code: 'captcha_required',
      error: 'Please complete the security verification check before continuing.'
    };
  }
  if (!claimClientCaptchaToken(token)) {
    return {
      ok: false,
      status: 403,
      data: { code: 'captcha_replay' },
      code: 'captcha_replay',
      error: 'Your security verification expired or was already used. Please complete the check again.'
    };
  }

  const resolvedAnonKey = deps?.anonKey ?? supabaseAnonKey;
  const resolvedFetch = deps?.fetchImpl ?? fetch;
  const resolvedUrl = deps?.gatewayUrl ?? getAuthEdgeGateUrl();
  const timeoutMs = deps?.timeoutMs ?? MAX_CLIENT_GATEWAY_TIMEOUT_MS;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: resolvedAnonKey,
    Authorization: `Bearer ${accessToken || resolvedAnonKey}`
  };

  let res: Response;
  const timeoutControl = createGatewayTimeoutSignal(timeoutMs);
  try {
    res = await resolvedFetch(resolvedUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: timeoutControl.signal
    });
  } catch (err) {
    const isTimeout =
      (err instanceof Error && err.name === 'TimeoutError') ||
      timeoutControl.signal.aborted;
    return {
      ok: false,
      status: isTimeout ? 504 : 503,
      data: { code: isTimeout ? 'gateway_timeout' : 'upstream_unavailable' },
      code: isTimeout ? 'gateway_timeout' : 'upstream_unavailable',
      error: sanitizeAuthErrorMessage(
        isTimeout ? { name: 'TimeoutError', code: 'gateway_timeout', message: 'Authentication request timed out' } : err
      ) || 'Authentication service is temporarily unavailable. Please try again in a moment.'
    };
  } finally {
    timeoutControl.cleanup();
  }

  let parsedData: Record<string, unknown> = {};
  let validJsonObject = false;
  try {
    const rawText = await res.text();
    if (rawText.trim()) {
      const parsed = JSON.parse(rawText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedData = parsed as Record<string, unknown>;
        validJsonObject = true;
      }
    }
  } catch {
    validJsonObject = false;
  }

  if (!res.ok) {
    const serverCode =
      typeof parsedData.code === 'string' && parsedData.code.trim()
        ? parsedData.code.trim()
        : typeof parsedData.error_code === 'string' && parsedData.error_code.trim()
          ? parsedData.error_code.trim()
          : '';
    const serverMsg = [parsedData.error, parsedData.msg, parsedData.message, parsedData.error_description]
      .find((candidate): candidate is string => typeof candidate === 'string' && candidate.trim().length > 0)
      ?.trim() || '';

    const fallbackError =
      res.status === 429
        ? 'Too many attempts. Please wait a moment before trying again.'
        : res.status === 404 || res.status >= 500
          ? 'Authentication service is temporarily unavailable. Please try again in a moment.'
          : res.status === 401
            ? 'Incorrect email or password. Please verify and try again.'
            : 'Authentication request could not be completed. Please try again.';

    return {
      ok: false,
      status: res.status,
      data: parsedData,
      ...(serverCode ? { code: serverCode } : {}),
      error: sanitizeAuthErrorMessage({
        message: serverMsg || fallbackError,
        status: res.status,
        ...(serverCode ? { code: serverCode } : {})
      })
    };
  }

  if (!validJsonObject || parsedData.ok === false) {
    return {
      ok: false,
      status: 502,
      data: { code: 'invalid_gateway_response' },
      code: 'invalid_gateway_response',
      error: 'Received an invalid response from the authentication service. Please try again.'
    };
  }

  return { ok: true, status: res.status, data: parsedData };
}

export interface PasswordLoginFlowDeps {
  useGateway: boolean;
  turnstileRequired: boolean;
  callGateway?: (payload: Record<string, unknown>) => Promise<AuthGatewayResult>;
  setSession: (tokens: { access_token: string; refresh_token: string }) => Promise<{
    data: { session: Session | null; user: User | null } | null;
    error: unknown;
  }>;
  signInWithPassword: (credentials: {
    email: string;
    password: string;
    options?: { captchaToken?: string };
  }) => Promise<{
    data: { session: Session | null; user: User | null } | null;
    error: unknown;
  }>;
  onSessionEstablished: (session: Session, user: User) => Promise<void> | void;
}

export async function executePasswordLoginFlow(
  email: string,
  password: string,
  captchaToken: string | undefined,
  deps: PasswordLoginFlowDeps
): Promise<{ error: string | null }> {
  const cleanEmail = normalizeAuthEmail(email);
  const cleanToken = typeof captchaToken === 'string' ? captchaToken.trim() : '';

  try {
    if (deps.useGateway) {
      if (deps.turnstileRequired && !cleanToken) {
        return { error: 'Please complete the security verification check before continuing.' };
      }

      const gw = await (deps.callGateway ?? ((payload) => postAuthGateway(payload)))({
        action: 'login',
        email: cleanEmail,
        password,
        captchaToken: cleanToken
      });

      if (!gw.ok) {
        return {
          error: sanitizeAuthErrorMessage({
            message: gw.error || 'Authentication request could not be completed. Please try again.',
            status: gw.status,
            code: gw.code ?? (typeof gw.data?.code === 'string' ? gw.data.code : undefined)
          })
        };
      }

      const gwSession =
        gw.data.session && typeof gw.data.session === 'object' && !Array.isArray(gw.data.session)
          ? (gw.data.session as { access_token?: unknown; refresh_token?: unknown })
          : null;
      const accessToken = typeof gwSession?.access_token === 'string' ? gwSession.access_token.trim() : '';
      const refreshToken = typeof gwSession?.refresh_token === 'string' ? gwSession.refresh_token.trim() : '';

      if (!accessToken || !refreshToken) {
        return { error: 'Unable to establish an authenticated session. Please try again.' };
      }

      const { data: setSessionData, error: sessionError } = await deps.setSession({
        access_token: accessToken,
        refresh_token: refreshToken
      });

      if (sessionError || !setSessionData?.session || !setSessionData?.user) {
        return {
          error:
            sanitizeAuthErrorMessage(sessionError) ||
            'Unable to establish an authenticated session. Please try again.'
        };
      }

      try {
        await deps.onSessionEstablished(setSessionData.session, setSessionData.user);
      } catch {
        // Post-session hydration errors are tracked inside repository state and must not negate an established session
      }
      return { error: null };
    }

    const { data, error } = await deps.signInWithPassword({
      email: cleanEmail,
      password,
      ...(cleanToken ? { options: { captchaToken: cleanToken } } : {})
    });

    if (error) {
      return { error: sanitizeAuthErrorMessage(error) };
    }

    if (!data?.session || !data?.user) {
      return { error: 'Unable to establish an authenticated session. Please try again.' };
    }

    try {
      await deps.onSessionEstablished(data.session, data.user);
    } catch {
      // Non-fatal post-login hydration error
    }

    return { error: null };
  } catch (err) {
    return { error: sanitizeAuthErrorMessage(err) || 'Network request failed.' };
  }
}

export interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  initError: string | null;
  isConfigured: boolean;
  isPasswordRecovery: boolean;
  loginWithPassword: (email: string, password: string, captchaToken?: string) => Promise<{ error: string | null }>;
  loginWithGoogle: () => Promise<{ error: string | null }>;
  signUpWithEmail: (email: string, password: string, fullName: string, captchaToken?: string) => Promise<{ error: string | null; needsEmailVerification?: boolean }>;
  loginWithMagicLink: (email: string, captchaToken?: string) => Promise<{ error: string | null }>;
  resendVerificationEmail: (email: string, captchaToken?: string) => Promise<{ error: string | null }>;
  requestPasswordReset: (email: string, captchaToken?: string) => Promise<{ error: string | null }>;
  updatePassword: (newPassword: string, captchaToken?: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  refreshSession: () => Promise<Session | null>;
  markPasswordRecovery: () => void;
  clearPasswordRecoveryFlag: () => void;
  retryInitialization: () => Promise<void>;
  dismissInitError: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

function hasPendingAuthSessionOrCallback(): boolean {
  if (typeof window === 'undefined') return false;
  const pathname = window.location.pathname || '/';
  if (pathname === '/auth/callback' || pathname.startsWith('/auth/')) {
    return true;
  }
  const search = window.location.search || '';
  const hash = window.location.hash || '';
  if (/[?&#](code|access_token|refresh_token|error|token_hash|type)=/i.test(`${search}${hash}`)) {
    return true;
  }
  try {
    return Boolean(window.localStorage?.getItem('xos_auth_session'));
  } catch {
    return false;
  }
}

function readOfflineCachedAuthSession(): Session | null {
  return readValidatedOfflineAuthSession();
}

function isNonWelcomeEntryPath(): boolean {
  if (typeof window === 'undefined') return false;
  const pathname = (window.location.pathname || '/').replace(/\/+$/, '') || '/';
  return pathname !== '/' && pathname !== '/index.html';
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState<boolean>(() =>
    isSupabaseConfigured && hasPendingAuthSessionOrCallback()
  );
  const [initError, setInitError] = useState<string | null>(null);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(false);

  const inFlightHydrationRef = useRef<{ userId: string; promise: Promise<void> } | null>(null);
  const completedUserIdRef = useRef<string | null>(null);
  const activeSessionUserIdRef = useRef<string | null>(null);
  const explicitSignOutRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const runtimeActivatedRef = useRef<boolean>(false);
  const authSubscriptionRef = useRef<{ unsubscribe: () => void } | null>(null);

  // Apply auth email & fallback display name/avatar AFTER DB hydration without overwriting persisted profile
  const applyAuthProfileFallback = useCallback(async (u: User) => {
    const { repository } = await loadRepositoryModule();
    const currentSettings = repository.getSettings();
    const meta = u.user_metadata || {};
    const metaDisplayName =
      typeof meta.display_name === 'string' ? meta.display_name.trim() : '';
    const metaFullName =
      typeof meta.full_name === 'string' ? meta.full_name.trim() : '';
    const metaName =
      typeof meta.name === 'string' ? meta.name.trim() : '';
    const fallbackName =
      metaDisplayName || metaFullName || metaName || u.email?.split('@')[0] || 'XOS User';
    const email = u.email || '';
    const nextName = currentSettings.profile.name || fallbackName;
    const fallbackAvatar =
      isSafeExternalUrl(meta.avatar_url) || isSafeExternalUrl(meta.picture);
    const nextAvatarUrl = currentSettings.profile.avatarUrl || fallbackAvatar;

    if (
      currentSettings.profile.name === nextName &&
      currentSettings.profile.email === email &&
      currentSettings.profile.avatarUrl === nextAvatarUrl
    ) {
      return;
    }

    repository.saveSettings({
      ...currentSettings,
      profile: {
        ...currentSettings.profile,
        name: nextName,
        email,
        avatarUrl: nextAvatarUrl
      }
    });
  }, []);

  // Single coordinated hydration owner with coalescing & user-switch isolation
  const ensureUserHydrated = useCallback((u: User): Promise<void> => {
    if (!isSupabaseConfigured || !u?.id) return Promise.resolve();

    if (completedUserIdRef.current === u.id) {
      return Promise.resolve();
    }

    if (inFlightHydrationRef.current && inFlightHydrationRef.current.userId === u.id) {
      return inFlightHydrationRef.current.promise;
    }

    let promise!: Promise<void>;
    promise = (async () => {
      try {
        const { repository } = await loadRepositoryModule();
        if (completedUserIdRef.current === u.id && repository.getActiveUserId() === u.id) {
          return;
        }
        const previousUserId = repository.getActiveUserId();
        if (previousUserId && previousUserId !== u.id) {
          repository.clearUserData();
          void loadMonthlySuggestionsModule().then(({ monthlySuggestionsService }) =>
            monthlySuggestionsService.clearState()
          );
        } else if (completedUserIdRef.current && completedUserIdRef.current !== u.id) {
          repository.clearUserData();
          void loadMonthlySuggestionsModule().then(({ monthlySuggestionsService }) =>
            monthlySuggestionsService.clearState()
          );
        }

        completedUserIdRef.current = null;
        repository.setActiveUserId(u.id);

        const result = await repository.fetchAllUserData(u.id);
        if (!result.stale && repository.getActiveUserId() === u.id) {
          await applyAuthProfileFallback(u);
          completedUserIdRef.current = u.id;
        }
      } finally {
        if (inFlightHydrationRef.current?.promise === promise) {
          inFlightHydrationRef.current = null;
        }
      }
    })();

    inFlightHydrationRef.current = { userId: u.id, promise };
    return promise;
  }, [applyAuthProfileFallback]);

  const clearSessionAndOfflineCache = useCallback(async (targetUserId?: string | null) => {
    const cacheUserId =
      targetUserId ||
      activeSessionUserIdRef.current ||
      completedUserIdRef.current ||
      readOfflineCachedAuthSession()?.user?.id ||
      null;
    completedUserIdRef.current = null;
    inFlightHydrationRef.current = null;
    activeSessionUserIdRef.current = null;
    if (mountedRef.current) {
      setSession(null);
      setUser(null);
      setIsPasswordRecovery(false);
    }
    apiOptimization.invalidateCache();
    if (cacheUserId) {
      await offlineCache.clearUserCache(cacheUserId);
    }
    const { repository } = await loadRepositoryModule();
    repository.clearUserData();
    const { monthlySuggestionsService } = await loadMonthlySuggestionsModule();
    monthlySuggestionsService.clearState();
  }, []);

  const initializeSession = useCallback(async () => {
    if (!isSupabaseConfigured) {
      if (mountedRef.current) {
        setInitError(null);
        setLoading(false);
      }
      return;
    }

    if (mountedRef.current) {
      setInitError(null);
      if (hasPendingAuthSessionOrCallback()) {
        setLoading(true);
      }
    }

    const restoreValidatedOfflineSession = async (): Promise<boolean> => {
      const fallbackSession = readOfflineCachedAuthSession();
      if (!fallbackSession?.user?.id) {
        return false;
      }
      explicitSignOutRef.current = false;
      activeSessionUserIdRef.current = fallbackSession.user.id;
      if (mountedRef.current) {
        setSession(fallbackSession);
        setUser(fallbackSession.user);
      }
      await ensureUserHydrated(fallbackSession.user);
      if (mountedRef.current) {
        setInitError(null);
        setLoading(false);
      }
      return true;
    };

    try {
      if (connectivityManager.isOffline()) {
        const restored = await restoreValidatedOfflineSession();
        if (!restored && mountedRef.current) {
          // Expired beyond offline validity window, missing, or corrupted session -> fail closed
          clearStoredAuthSession();
          await clearSessionAndOfflineCache();
          setInitError(null);
          setLoading(false);
        }
        return;
      }

      const { supabase } = await loadSupabaseModule();
      const { data: { session: initialSession }, error } = await apiOptimization.coalesce(
        'auth:initial_session',
        async () => supabase.auth.getSession()
      );

      if (!mountedRef.current) return;

      if (error) {
        if (isNonRetryableAuthServerError(error)) {
          clearStoredAuthSession();
          await clearSessionAndOfflineCache();
          if (mountedRef.current) {
            setInitError(null);
            setLoading(false);
          }
          return;
        }
        if (connectivityManager.isOffline() || isLikelyNetworkFailureError(error)) {
          connectivityManager.reportNetworkFailure();
          const reachable = await connectivityManager.checkConnectivityNow();
          if (!mountedRef.current) return;
          if (!reachable) {
            const restored = await restoreValidatedOfflineSession();
            if (restored) {
              return;
            }
            clearStoredAuthSession();
            await clearSessionAndOfflineCache();
            if (mountedRef.current) {
              setInitError(null);
              setLoading(false);
            }
            return;
          }
        }
        setInitError('Unable to verify your workspace session. Check your connection and try again.');
        setLoading(false);
        return;
      }

      if (initialSession?.user) {
        explicitSignOutRef.current = false;
        activeSessionUserIdRef.current = initialSession.user.id;
        setSession(initialSession);
        setUser(initialSession.user);
        await ensureUserHydrated(initialSession.user);
      } else if (connectivityManager.isOffline()) {
        const restored = await restoreValidatedOfflineSession();
        if (restored) {
          return;
        }
      }

      if (mountedRef.current) {
        setInitError(null);
        setLoading(false);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (isNonRetryableAuthServerError(err)) {
        clearStoredAuthSession();
        await clearSessionAndOfflineCache();
        if (mountedRef.current) {
          setInitError(null);
          setLoading(false);
        }
        return;
      }
      if (connectivityManager.isOffline() || isLikelyNetworkFailureError(err)) {
        connectivityManager.reportNetworkFailure();
        const reachable = await connectivityManager.checkConnectivityNow();
        if (!mountedRef.current) return;
        if (!reachable) {
          const restored = await restoreValidatedOfflineSession();
          if (restored) {
            return;
          }
        }
      }
      if (mountedRef.current) {
        setInitError('Unable to connect to your workspace right now. Check your connection and try again.');
        setLoading(false);
      }
    }
  }, [ensureUserHydrated, clearSessionAndOfflineCache]);

  const activateAuthRuntime = useCallback(async () => {
    if (!isSupabaseConfigured || !mountedRef.current || runtimeActivatedRef.current) {
      return;
    }
    runtimeActivatedRef.current = true;
    try {
      const { supabase } = await loadSupabaseModule();
      if (!mountedRef.current) return;

      // Listen to auth events synchronously; reactive effect below handles hydration outside callback tick
      const { data: { subscription } } = supabase.auth.onAuthStateChange((event, currentSession) => {
        if (!mountedRef.current) return;

        if (event === 'PASSWORD_RECOVERY' && currentSession) {
          setIsPasswordRecovery(true);
        }

        if (event === 'SIGNED_OUT') {
          const prevUserId = activeSessionUserIdRef.current || completedUserIdRef.current;
          void clearSessionAndOfflineCache(prevUserId).finally(() => {
            if (mountedRef.current) {
              setLoading(false);
            }
          });
          return;
        }

        if (!currentSession) {
          // GoTrue emits INITIAL_SESSION(null) when an expired JWT cannot be refreshed offline.
          // Preserve a validated offline session so initializeSession() controls offline recovery vs fail-closed.
          if (
            event === 'INITIAL_SESSION' &&
            !explicitSignOutRef.current &&
            readOfflineCachedAuthSession()
          ) {
            return;
          }
          completedUserIdRef.current = null;
          inFlightHydrationRef.current = null;
          activeSessionUserIdRef.current = null;
          setSession(null);
          setUser(null);
          setIsPasswordRecovery(false);
          apiOptimization.invalidateCache();
          void loadRepositoryModule().then(({ repository }) => repository.clearUserData());
          void loadMonthlySuggestionsModule().then(({ monthlySuggestionsService }) =>
            monthlySuggestionsService.clearState()
          );
          setLoading(false);
          return;
        }

        explicitSignOutRef.current = false;
        if (activeSessionUserIdRef.current && activeSessionUserIdRef.current !== currentSession.user.id) {
          completedUserIdRef.current = null;
          inFlightHydrationRef.current = null;
        }
        activeSessionUserIdRef.current = currentSession.user.id;
        setSession(currentSession);
        setUser(currentSession.user);
        setInitError(null);
      });
      authSubscriptionRef.current = subscription;

      await initializeSession();
    } catch {
      runtimeActivatedRef.current = false;
      if (mountedRef.current && hasPendingAuthSessionOrCallback()) {
        setInitError('Unable to connect to your workspace right now. Check your connection and try again.');
        setLoading(false);
      }
    }
  }, [initializeSession, clearSessionAndOfflineCache]);

  // Initialize session on mount when a session/callback exists or non-welcome auth route is active;
  // defer heavy Supabase/repository boot on anonymous public landing page until navigation or sign-in.
  useEffect(() => {
    mountedRef.current = true;

    if (!isSupabaseConfigured) {
      setLoading(false);
      return () => {
        mountedRef.current = false;
      };
    }

    const triggerActivation = () => {
      void activateAuthRuntime();
    };
    authRuntimeActivators.add(triggerActivation);

    const handleStorage = (event: StorageEvent) => {
      if (event.key === 'xos_auth_session' && event.newValue) {
        triggerActivation();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', handleStorage);
    }

    if (hasPendingAuthSessionOrCallback() || isNonWelcomeEntryPath()) {
      triggerActivation();
    }

    return () => {
      mountedRef.current = false;
      authRuntimeActivators.delete(triggerActivation);
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', handleStorage);
      }
      authSubscriptionRef.current?.unsubscribe();
      authSubscriptionRef.current = null;
    };
  }, [activateAuthRuntime]);

  // Hydrate whenever authenticated user ID transitions (coalesced; skips TOKEN_REFRESHED for same user.id)
  useEffect(() => {
    if (!isSupabaseConfigured || !user?.id) return;
    ensureUserHydrated(user);
  }, [user?.id, ensureUserHydrated]);

  // Throttled background refetch on verified reconnect or returning to visible tab without clearing loaded UI
  useEffect(() => {
    if (
      !isSupabaseConfigured ||
      !user?.id ||
      typeof window === 'undefined' ||
      typeof document === 'undefined'
    ) {
      return;
    }

    const activeId = user.id;
    const refreshTrigger = createThrottledRefreshTrigger({
      onRefresh: async () => {
        if (connectivityManager.isOffline()) {
          return;
        }
        try {
          const { supabase } = await loadSupabaseModule();
          const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) {
            if (isNonRetryableAuthServerError(sessionError)) {
              clearStoredAuthSession();
              await clearSessionAndOfflineCache(activeId);
              return;
            }
            if (isLikelyNetworkFailureError(sessionError)) {
              connectivityManager.reportNetworkFailure();
              return;
            }
          }
          if (!sessionData?.session?.user || sessionData.session.user.id !== activeId) {
            await clearSessionAndOfflineCache(activeId);
            return;
          }
          if (mountedRef.current) {
            setSession(sessionData.session);
            setUser(sessionData.session.user);
          }
        } catch (err) {
          if (isNonRetryableAuthServerError(err)) {
            clearStoredAuthSession();
            await clearSessionAndOfflineCache(activeId);
            return;
          }
          if (isLikelyNetworkFailureError(err)) {
            connectivityManager.reportNetworkFailure();
            return;
          }
        }

        const { repository } = await loadRepositoryModule();
        if (!mountedRef.current || repository.getActiveUserId() !== activeId) {
          return;
        }
        await repository.fetchAllUserData(activeId);
      }
    });

    const handleOnline = () => {
      void connectivityManager.checkConnectivityNow().then(reachable => {
        if (reachable) {
          void refreshTrigger.trigger('online');
        }
      });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !connectivityManager.isOffline()) {
        void refreshTrigger.trigger('visibility');
      }
    };

    let wasOffline = connectivityManager.isOffline();
    const unsubscribeConnectivity = connectivityManager.subscribe(snap => {
      if (wasOffline && snap.isOnline) {
        void refreshTrigger.trigger('online');
      }
      wasOffline = snap.isOffline;
    });

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      unsubscribeConnectivity();
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [user?.id, clearSessionAndOfflineCache]);

  const loginWithPassword = useCallback(async (email: string, password: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) {
      return { 
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).' 
      };
    }
    if (connectivityManager.isOffline()) {
      return { error: 'You are currently offline. Connect to the internet to sign in.' };
    }
    void activateAuthRuntime();
    const { supabase } = await loadSupabaseModule();
    const cleanEmail = normalizeAuthEmail(email);
    let credentialDigest = 5381;
    const rawCredential = `${cleanEmail}\0${password}`;
    for (let i = 0; i < rawCredential.length; i++) {
      credentialDigest = ((credentialDigest << 5) + credentialDigest) ^ rawCredential.charCodeAt(i);
    }
    // Coalesce duplicate in-flight login requests with the same credentials while isolating different passwords
    return apiOptimization.coalesce(`auth:login:${cleanEmail}:${credentialDigest >>> 0}`, () =>
      executePasswordLoginFlow(cleanEmail, password, captchaToken, {
        useGateway: shouldUseAuthGateway(),
        turnstileRequired: isTurnstileEnabled(),
        setSession: (tokens) => supabase.auth.setSession(tokens),
        signInWithPassword: (creds) => supabase.auth.signInWithPassword(creds),
        onSessionEstablished: async (establishedSession, establishedUser) => {
          setSession(establishedSession);
          setUser(establishedUser);
          apiOptimization.invalidateCache();
          await ensureUserHydrated(establishedUser);
        }
      })
    );
  }, [activateAuthRuntime, ensureUserHydrated]);

  const loginWithGoogle = useCallback(async () => {
    if (!isSupabaseConfigured) {
      return {
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).'
      };
    }
    if (connectivityManager.isOffline()) {
      return { error: 'You are currently offline. Connect to the internet to sign in with Google.' };
    }

    return apiOptimization.coalesce('auth:oauth:google', async () => {
      try {
        void activateAuthRuntime();
        const { supabase } = await loadSupabaseModule();
        const redirectTo = getValidatedOAuthRedirectUrl();
        const { data, error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo,
            queryParams: {
              prompt: 'select_account'
            }
          }
        });

        if (error) {
          return { error: sanitizeAuthErrorMessage(error) };
        }

        if (!data?.url) {
          return { error: 'Unable to start Google sign-in. Please verify OAuth configuration and try again.' };
        }

        return { error: null };
      } catch (err) {
        return { error: sanitizeAuthErrorMessage(err) || 'Unable to connect to Google sign-in.' };
      }
    });
  }, [activateAuthRuntime]);

  const signUpWithEmail = useCallback(async (email: string, password: string, fullName: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) {
      return { 
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).' 
      };
    }
    if (connectivityManager.isOffline()) {
      return { error: 'You are currently offline. Connect to the internet to create an account.' };
    }
    const cleanEmail = normalizeAuthEmail(email);
    // Coalesce duplicate in-flight registration attempts
    return apiOptimization.coalesce(`auth:signup:${cleanEmail}`, async () => {
      try {
        void activateAuthRuntime();
        const { supabase } = await loadSupabaseModule();
        const redirectUrl = getValidatedOAuthRedirectUrl();
        if (shouldUseAuthGateway()) {
          if (isTurnstileEnabled() && !captchaToken?.trim()) {
            return { error: 'Please complete the security verification check before continuing.' };
          }
          const pkce = await preparePkceChallengeForGateway(false);
          const gw = await postAuthGateway({
            action: 'signup',
            email: cleanEmail,
            password,
            fullName: fullName.trim(),
            redirectTo: redirectUrl,
            captchaToken: captchaToken?.trim(),
            ...(pkce ? { codeChallenge: pkce.codeChallenge, codeChallengeMethod: pkce.codeChallengeMethod } : {})
          });
          if (!gw.ok) {
            rollbackPkceVerifierIfUnused(pkce);
            return { error: sanitizeAuthErrorMessage(gw.error) };
          }
          const gwSession = gw.data.session as { access_token?: string; refresh_token?: string } | undefined;
          if (gwSession?.access_token && gwSession?.refresh_token) {
            rollbackPkceVerifierIfUnused(pkce);
            const { data: setSessionData, error: sessionError } = await supabase.auth.setSession({
              access_token: gwSession.access_token,
              refresh_token: gwSession.refresh_token
            });
            if (!sessionError && setSessionData?.session && setSessionData?.user) {
              setSession(setSessionData.session);
              setUser(setSessionData.user);
              apiOptimization.invalidateCache();
              await ensureUserHydrated(setSessionData.user);
              return { error: null, needsEmailVerification: false };
            }
          }
          return {
            error: null,
            needsEmailVerification: gw.data.needsEmailVerification !== false
          };
        }

        const { data, error } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            data: {
              display_name: fullName.trim(),
              full_name: fullName.trim()
            },
            emailRedirectTo: redirectUrl,
            ...(captchaToken ? { captchaToken } : {})
          }
        });

        if (error) {
          const lower = error.message.toLowerCase();
          if (lower.includes('user already registered') || lower.includes('already been registered')) {
            return { error: null, needsEmailVerification: true };
          }
          return { error: sanitizeAuthErrorMessage(error) };
        }

        // In Supabase GoTrue v2 with email confirmation enabled, signing up with an
        // already-registered email returns a user with an empty identities array and no session.
        // Preserve GoTrue's anti-enumeration guarantee by routing to the neutral verification view.
        if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0 && !data.session) {
          return { error: null, needsEmailVerification: true };
        }

        // If user created but session is null, email confirmation is required by Supabase settings
        const needsEmailVerification = !data.session;

        if (data.session && data.user) {
          setSession(data.session);
          setUser(data.user);
          apiOptimization.invalidateCache();
          await ensureUserHydrated(data.user);
        }

        return { error: null, needsEmailVerification };
      } catch (err) {
        return { error: sanitizeAuthErrorMessage(err) || 'Registration failed.' };
      }
    });
  }, [activateAuthRuntime, ensureUserHydrated]);

  const loginWithMagicLink = useCallback(async (email: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) {
      return { 
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).' 
      };
    }
    if (connectivityManager.isOffline()) {
      return { error: 'You are currently offline. Connect to the internet to send a sign-in link.' };
    }

    void activateAuthRuntime();
    const { supabase } = await loadSupabaseModule();

    // Active-session guard: NEVER send OTP/Magic Link emails if the user already has a valid session
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (sessionData?.session?.user) {
        return {
          error: 'You already have an active signed-in session. No email link is needed—return to your workspace.'
        };
      }
    } catch {
      // Fall through if session check fails transiently
    }

    const cleanEmail = normalizeAuthEmail(email);

    // Client-side rate-limit protection: 60s cooldown + 2 emails/hour rolling cap
    const rateCheck = apiOptimization.checkOtpRateLimit(cleanEmail, 'magiclink');
    if (!rateCheck.allowed) {
      if (rateCheck.reason === 'hourly_limit') {
        const waitMin = Math.max(1, Math.ceil(rateCheck.remainingMs / 60000));
        return {
          error: `Email link limit reached (max 2 per hour). Please wait ~${waitMin} minute${waitMin > 1 ? 's' : ''} or sign in with your Password or Google.`
        };
      }
      const waitSec = Math.ceil(rateCheck.remainingMs / 1000);
      return { error: `Too many requests. Please wait ${waitSec} second${waitSec > 1 ? 's' : ''} before requesting another magic link.` };
    }

    return apiOptimization.coalesce(`auth:magiclink:${cleanEmail}`, async () => {
      try {
        const redirectUrl = getValidatedOAuthRedirectUrl();
        if (shouldUseAuthGateway()) {
          if (isTurnstileEnabled() && !captchaToken?.trim()) {
            return { error: 'Please complete the security verification check before continuing.' };
          }
          const pkce = await preparePkceChallengeForGateway(false);
          const gw = await postAuthGateway({
            action: 'magic_link',
            email: cleanEmail,
            redirectTo: redirectUrl,
            captchaToken: captchaToken?.trim(),
            ...(pkce ? { codeChallenge: pkce.codeChallenge, codeChallengeMethod: pkce.codeChallengeMethod } : {})
          });
          if (!gw.ok) {
            rollbackPkceVerifierIfUnused(pkce);
            if (gw.status === 429) {
              apiOptimization.recordOtpRateLimitHit(cleanEmail, 'magiclink');
            }
            return { error: sanitizeAuthErrorMessage(gw.error) };
          }
          apiOptimization.recordOtpRequest(cleanEmail, 'magiclink');
          return { error: null };
        }

        const { error } = await supabase.auth.signInWithOtp({
          email: cleanEmail,
          options: {
            emailRedirectTo: redirectUrl,
            shouldCreateUser: false,
            ...(captchaToken ? { captchaToken } : {})
          }
        });

        if (error) {
          const lower = error.message.toLowerCase();
          const status = typeof (error as { status?: unknown }).status === 'number'
            ? Number((error as { status: number }).status)
            : 0;
          if (
            status === 429 ||
            lower.includes('over_email_send_rate_limit') ||
            lower.includes('rate limit')
          ) {
            apiOptimization.recordOtpRateLimitHit(cleanEmail, 'magiclink');
            return { error: sanitizeAuthErrorMessage(error) };
          }
          if (
            lower.includes('signups not allowed') ||
            lower.includes('signups are disabled') ||
            lower.includes('otp_disabled') ||
            lower.includes('user not found') ||
            lower.includes('not found') ||
            lower.includes('signup requires')
          ) {
            apiOptimization.recordOtpRequest(cleanEmail, 'magiclink');
            return { error: null }; // Anti-enumeration: return success for unknown emails
          }
          return { error: sanitizeAuthErrorMessage(error) };
        }

        // Record dispatch timestamp only upon successful dispatch
        apiOptimization.recordOtpRequest(cleanEmail, 'magiclink');
        return { error: null };
      } catch (err) {
        return { error: sanitizeAuthErrorMessage(err) || 'Failed to send magic link.' };
      }
    });
  }, [activateAuthRuntime]);

  const resendVerificationEmail = useCallback(async (email: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) {
      return {
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).'
      };
    }
    if (connectivityManager.isOffline()) {
      return { error: 'You are currently offline. Connect to the internet to resend the verification email.' };
    }

    void activateAuthRuntime();
    const { supabase } = await loadSupabaseModule();

    // Active-session guard: NEVER resend verification OTP if a session is already authenticated
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (sessionData?.session?.user) {
        return {
          error: 'Your account is already signed in. No verification email is needed.'
        };
      }
    } catch {
      // Fall through if session check fails transiently
    }

    const cleanEmail = normalizeAuthEmail(email);
    const rateCheck = apiOptimization.checkOtpRateLimit(cleanEmail, 'resend');
    if (!rateCheck.allowed) {
      if (rateCheck.reason === 'hourly_limit') {
        const waitMin = Math.max(1, Math.ceil(rateCheck.remainingMs / 60000));
        return {
          error: `Email link limit reached (max 2 per hour). Please wait ~${waitMin} minute${waitMin > 1 ? 's' : ''} or sign in with your Password or Google.`
        };
      }
      const waitSec = Math.ceil(rateCheck.remainingMs / 1000);
      return { error: `Too many requests. Please wait ${waitSec} second${waitSec > 1 ? 's' : ''} before resending.` };
    }

    return apiOptimization.coalesce(`auth:resend:${cleanEmail}`, async () => {
      try {
        const redirectUrl = getValidatedOAuthRedirectUrl();
        if (shouldUseAuthGateway()) {
          if (isTurnstileEnabled() && !captchaToken?.trim()) {
            return { error: 'Please complete the security verification check before continuing.' };
          }
          const pkce = await preparePkceChallengeForGateway(false);
          const gw = await postAuthGateway({
            action: 'resend_verification',
            email: cleanEmail,
            redirectTo: redirectUrl,
            captchaToken: captchaToken?.trim(),
            ...(pkce ? { codeChallenge: pkce.codeChallenge, codeChallengeMethod: pkce.codeChallengeMethod } : {})
          });
          if (!gw.ok) {
            rollbackPkceVerifierIfUnused(pkce);
            if (gw.status === 429) {
              apiOptimization.recordOtpRateLimitHit(cleanEmail, 'resend');
            }
            return { error: sanitizeAuthErrorMessage(gw.error) };
          }
          apiOptimization.recordOtpRequest(cleanEmail, 'resend');
          return { error: null };
        }

        const { error } = await supabase.auth.resend({
          type: 'signup',
          email: cleanEmail,
          options: {
            emailRedirectTo: redirectUrl,
            ...(captchaToken ? { captchaToken } : {})
          }
        });
        if (error) {
          const lower = error.message.toLowerCase();
          const status = typeof (error as { status?: unknown }).status === 'number'
            ? Number((error as { status: number }).status)
            : 0;
          if (
            status === 429 ||
            lower.includes('over_email_send_rate_limit') ||
            lower.includes('rate limit')
          ) {
            apiOptimization.recordOtpRateLimitHit(cleanEmail, 'resend');
            return { error: sanitizeAuthErrorMessage(error) };
          }
          if (lower.includes('user not found') || lower.includes('already confirmed') || lower.includes('email_confirmed')) {
            apiOptimization.recordOtpRequest(cleanEmail, 'resend');
            return { error: null };
          }
          return { error: sanitizeAuthErrorMessage(error) };
        }
        apiOptimization.recordOtpRequest(cleanEmail, 'resend');
        return { error: null };
      } catch (err) {
        return { error: sanitizeAuthErrorMessage(err) || 'Failed to resend verification email.' };
      }
    });
  }, [activateAuthRuntime]);

  const requestPasswordReset = useCallback(async (email: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) {
      return { 
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).' 
      };
    }
    if (connectivityManager.isOffline()) {
      return { error: 'You are currently offline. Connect to the internet to request a password reset.' };
    }
    const cleanEmail = normalizeAuthEmail(email);

    // Client-side rate-limit protection: prevent firing requests within 60s cooldown
    const { allowed, remainingMs } = apiOptimization.checkCooldown(`auth:reset:${cleanEmail}`, 60000);
    if (!allowed) {
      const waitSec = Math.ceil(remainingMs / 1000);
      return { error: `Too many requests. Please wait ${waitSec} second${waitSec > 1 ? 's' : ''} before requesting another reset link.` };
    }

    return apiOptimization.coalesce(`auth:reset:${cleanEmail}`, async () => {
      try {
        void activateAuthRuntime();
        const { supabase } = await loadSupabaseModule();
        const redirectUrl = `${getValidatedOAuthRedirectUrl()}?type=recovery`;
        if (shouldUseAuthGateway()) {
          if (isTurnstileEnabled() && !captchaToken?.trim()) {
            return { error: 'Please complete the security verification check before continuing.' };
          }
          const pkce = await preparePkceChallengeForGateway(true);
          const gw = await postAuthGateway({
            action: 'forgot_password',
            email: cleanEmail,
            redirectTo: redirectUrl,
            captchaToken: captchaToken?.trim(),
            ...(pkce ? { codeChallenge: pkce.codeChallenge, codeChallengeMethod: pkce.codeChallengeMethod } : {})
          });
          if (!gw.ok) {
            rollbackPkceVerifierIfUnused(pkce);
            if (gw.status === 429) {
              apiOptimization.recordAction(`auth:reset:${cleanEmail}`);
            }
            return { error: sanitizeAuthErrorMessage(gw.error) };
          }
          apiOptimization.recordAction(`auth:reset:${cleanEmail}`);
          return { error: null };
        }

        const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
          redirectTo: redirectUrl,
          ...(captchaToken ? { captchaToken } : {})
        });

        if (error) {
          const lower = error.message.toLowerCase();
          const status = typeof (error as { status?: unknown }).status === 'number'
            ? Number((error as { status: number }).status)
            : 0;
          if (status === 429 || lower.includes('over_email_send_rate_limit') || lower.includes('rate limit')) {
            apiOptimization.recordAction(`auth:reset:${cleanEmail}`);
          }
          return { error: sanitizeAuthErrorMessage(error) };
        }

        // Record cooldown timestamp only upon successful dispatch
        apiOptimization.recordAction(`auth:reset:${cleanEmail}`);
        return { error: null };
      } catch (err) {
        return { error: sanitizeAuthErrorMessage(err) || 'Failed to send reset link.' };
      }
    });
  }, [activateAuthRuntime]);

  const updatePassword = useCallback(async (newPassword: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) {
      return { 
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).' 
      };
    }
    if (connectivityManager.isOffline()) {
      return { error: 'You are currently offline. Connect to the internet to update your password.' };
    }
    if (!user || !isPasswordRecovery) {
      return {
        error: 'A verified password recovery link is required to reset your password.'
      };
    }
    return apiOptimization.coalesce('auth:update_password', async () => {
      try {
        const { supabase } = await loadSupabaseModule();
        if (shouldUseAuthGateway()) {
          if (isTurnstileEnabled() && !captchaToken?.trim()) {
            return { error: 'Please complete the security verification check before updating your password.' };
          }
          const activeAccessToken =
            session?.access_token ||
            (await supabase.auth.getSession()).data?.session?.access_token ||
            '';
          if (!activeAccessToken) {
            return { error: 'A verified password recovery link is required to reset your password.' };
          }
          const gw = await postAuthGateway(
            {
              action: 'reset_password',
              captchaToken: captchaToken?.trim()
            },
            activeAccessToken
          );
          if (!gw.ok) {
            return { error: sanitizeAuthErrorMessage(gw.error) };
          }
        }

        const { error } = await supabase.auth.updateUser({
          password: newPassword
        });

        if (error) {
          return { error: sanitizeAuthErrorMessage(error) };
        }

        setIsPasswordRecovery(false);
        return { error: null };
      } catch (err) {
        return { error: sanitizeAuthErrorMessage(err) || 'Failed to update password.' };
      }
    });
  }, [user, session, isPasswordRecovery]);

  const signOut = useCallback(async () => {
    explicitSignOutRef.current = true;
    const signingOutUserId =
      user?.id ||
      activeSessionUserIdRef.current ||
      readOfflineCachedAuthSession()?.user?.id ||
      null;
    try {
      if (isSupabaseConfigured) {
        const { supabase } = await loadSupabaseModule();
        if (connectivityManager.isOffline()) {
          await supabase.auth.signOut({ scope: 'local' });
        } else {
          await supabase.auth.signOut();
        }
      }
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.warn('Sign out caught:', err);
      }
    } finally {
      clearStoredAuthSession();
      await clearSessionAndOfflineCache(signingOutUserId);
      clearAuthUrlParams();
    }
  }, [user?.id, clearSessionAndOfflineCache]);

  const refreshSession = useCallback(async (): Promise<Session | null> => {
    if (!isSupabaseConfigured) return null;
    try {
      const { supabase } = await loadSupabaseModule();
      const { data, error } = await supabase.auth.refreshSession();
      if (error || !data?.session || !data?.user) {
        return null;
      }
      if (mountedRef.current) {
        setSession(data.session);
        setUser(data.user);
      }
      return data.session;
    } catch {
      return null;
    }
  }, []);

  const markPasswordRecovery = useCallback(() => {
    setIsPasswordRecovery(true);
  }, []);

  const clearPasswordRecoveryFlag = useCallback(() => {
    setIsPasswordRecovery(false);
  }, []);

  const retryInitialization = useCallback(async () => {
    await initializeSession();
  }, [initializeSession]);

  const dismissInitError = useCallback(() => {
    setInitError(null);
    setLoading(false);
  }, []);

  const value = useMemo(() => ({
    user,
    session,
    loading,
    initError,
    isConfigured: isSupabaseConfigured,
    isPasswordRecovery,
    loginWithPassword,
    loginWithGoogle,
    signUpWithEmail,
    loginWithMagicLink,
    resendVerificationEmail,
    requestPasswordReset,
    updatePassword,
    signOut,
    refreshSession,
    markPasswordRecovery,
    clearPasswordRecoveryFlag,
    retryInitialization,
    dismissInitError
  }), [
    user,
    session,
    loading,
    initError,
    isPasswordRecovery,
    loginWithPassword,
    loginWithGoogle,
    signUpWithEmail,
    loginWithMagicLink,
    resendVerificationEmail,
    requestPasswordReset,
    updatePassword,
    signOut,
    refreshSession,
    markPasswordRecovery,
    clearPasswordRecoveryFlag,
    retryInitialization,
    dismissInitError
  ]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const useOptionalAuth = (): AuthContextType | null => {
  return useContext(AuthContext) ?? null;
};
