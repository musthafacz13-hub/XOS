/**
 * Authentication Context & Provider for XOS
 * Manages Supabase session, user state, and authentication flows.
 */
import React, { createContext, useContext, useEffect, useState, useMemo, useCallback, useRef } from 'react';
import type { User, Session } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured, supabaseUrl, supabaseAnonKey } from '../services/supabase';
import { repository } from '../services/repository';
import { apiOptimization } from '../services/apiClient';
import {
  clearAuthUrlParams,
  getValidatedOAuthRedirectUrl,
  isSafeExternalUrl,
  normalizeAuthEmail,
  sanitizeAuthErrorMessage
} from '../utils/authValidation';
import { createThrottledRefreshTrigger } from '../utils/refreshScheduler';
import { isTurnstileEnabled } from '../components/auth/TurnstileWidget';

const MAX_CLIENT_GATEWAY_TIMEOUT_MS = 12000;
const SUPABASE_PKCE_VERIFIER_STORAGE_KEY = 'xos_auth_session-code-verifier';
const usedClientCaptchaTokens = new Set<string>();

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

async function postAuthGateway(
  payload: Record<string, unknown>,
  accessToken?: string
): Promise<{ ok: boolean; status: number; data: Record<string, unknown>; error?: string }> {
  const token = typeof payload.captchaToken === 'string' ? payload.captchaToken.trim() : '';
  if (!claimClientCaptchaToken(token)) {
    return {
      ok: false,
      status: 403,
      data: { code: 'captcha_replay' },
      error: 'Your security verification expired or was already used. Please complete the check again.'
    };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: supabaseAnonKey,
    Authorization: `Bearer ${accessToken || supabaseAnonKey}`
  };

  let res: Response;
  try {
    res = await fetch(getAuthEdgeGateUrl(), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(MAX_CLIENT_GATEWAY_TIMEOUT_MS)
    });
  } catch (err) {
    return {
      ok: false,
      status: 503,
      data: { code: 'captcha_unavailable' },
      error: sanitizeAuthErrorMessage(err) || 'Security verification is temporarily unavailable. Please try again in a moment.'
    };
  }

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const serverCode = typeof data.code === 'string' ? data.code.trim() : '';
    const serverMsg = typeof data.error === 'string' && data.error.trim() ? data.error.trim() : '';
    const fallbackError =
      res.status === 404 || res.status >= 500
        ? 'Security verification is temporarily unavailable. Please try again in a moment.'
        : 'Security verification failed. Please complete the check again.';
    return {
      ok: false,
      status: res.status,
      data,
      error: serverMsg || (serverCode ? `${serverCode}: ${fallbackError}` : fallbackError)
    };
  }

  return { ok: true, status: res.status, data };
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

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [initError, setInitError] = useState<string | null>(null);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(false);

  const inFlightHydrationRef = useRef<{ userId: string; promise: Promise<void> } | null>(null);
  const completedUserIdRef = useRef<string | null>(null);
  const mountedRef = useRef<boolean>(true);

  // Apply auth email & fallback display name/avatar AFTER DB hydration without overwriting persisted profile
  const applyAuthProfileFallback = useCallback((u: User) => {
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

    if (completedUserIdRef.current === u.id && repository.getActiveUserId() === u.id) {
      return Promise.resolve();
    }

    if (inFlightHydrationRef.current && inFlightHydrationRef.current.userId === u.id) {
      return inFlightHydrationRef.current.promise;
    }

    const previousUserId = repository.getActiveUserId();
    if (previousUserId && previousUserId !== u.id) {
      repository.clearUserData();
    } else if (completedUserIdRef.current && completedUserIdRef.current !== u.id) {
      repository.clearUserData();
    }

    completedUserIdRef.current = null;
    repository.setActiveUserId(u.id);

    let promise!: Promise<void>;
    promise = (async () => {
      try {
        const result = await repository.fetchAllUserData(u.id);
        if (!result.stale && repository.getActiveUserId() === u.id) {
          applyAuthProfileFallback(u);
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
      setLoading(true);
    }

    try {
      const { data: { session: initialSession }, error } = await apiOptimization.coalesce(
        'auth:initial_session',
        async () => supabase.auth.getSession()
      );

      if (!mountedRef.current) return;

      if (error) {
        setInitError('Unable to verify your workspace session. Check your connection and try again.');
        setLoading(false);
        return;
      }

      if (initialSession?.user) {
        setSession(initialSession);
        setUser(initialSession.user);
        await ensureUserHydrated(initialSession.user);
      }

      if (mountedRef.current) {
        setInitError(null);
        setLoading(false);
      }
    } catch {
      if (mountedRef.current) {
        setInitError('Unable to connect to your workspace right now. Check your connection and try again.');
        setLoading(false);
      }
    }
  }, [ensureUserHydrated]);

  // Initialize session and listen for auth changes (never await DB calls inside onAuthStateChange!)
  useEffect(() => {
    mountedRef.current = true;

    if (!isSupabaseConfigured) {
      setLoading(false);
      return () => {
        mountedRef.current = false;
      };
    }

    // Listen to auth events synchronously; reactive effect below handles hydration outside callback tick
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, currentSession) => {
      if (!mountedRef.current) return;

      if (event === 'PASSWORD_RECOVERY' && currentSession) {
        setIsPasswordRecovery(true);
      }

      if (event === 'SIGNED_OUT' || !currentSession) {
        completedUserIdRef.current = null;
        inFlightHydrationRef.current = null;
        setSession(null);
        setUser(null);
        setIsPasswordRecovery(false);
        apiOptimization.invalidateCache();
        repository.clearUserData();
        setLoading(false);
        return;
      }

      setSession(currentSession);
      setUser(currentSession.user);
      setInitError(null);
    });

    initializeSession();

    return () => {
      mountedRef.current = false;
      subscription.unsubscribe();
    };
  }, [ensureUserHydrated, initializeSession]);

  // Hydrate whenever authenticated user ID transitions (coalesced; skips TOKEN_REFRESHED for same user.id)
  useEffect(() => {
    if (!isSupabaseConfigured || !user?.id) return;
    ensureUserHydrated(user);
  }, [user?.id, ensureUserHydrated]);

  // Throttled background refetch on reconnect or returning to visible tab without clearing loaded UI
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
        if (!mountedRef.current || repository.getActiveUserId() !== activeId) {
          return;
        }
        await repository.fetchAllUserData(activeId);
      }
    });

    const handleOnline = () => {
      void refreshTrigger.trigger('online');
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshTrigger.trigger('visibility');
      }
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [user?.id]);

  const loginWithPassword = useCallback(async (email: string, password: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) {
      return { 
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).' 
      };
    }
    const cleanEmail = normalizeAuthEmail(email);
    let credentialDigest = 5381;
    const rawCredential = `${cleanEmail}\0${password}`;
    for (let i = 0; i < rawCredential.length; i++) {
      credentialDigest = ((credentialDigest << 5) + credentialDigest) ^ rawCredential.charCodeAt(i);
    }
    // Coalesce duplicate in-flight login requests with the same credentials while isolating different passwords
    return apiOptimization.coalesce(`auth:login:${cleanEmail}:${credentialDigest >>> 0}`, async () => {
      try {
        if (shouldUseAuthGateway()) {
          if (isTurnstileEnabled() && !captchaToken?.trim()) {
            return { error: 'Please complete the security verification check before continuing.' };
          }
          const gw = await postAuthGateway({
            action: 'login',
            email: cleanEmail,
            password,
            captchaToken: captchaToken?.trim()
          });
          if (!gw.ok) {
            return { error: sanitizeAuthErrorMessage(gw.error) };
          }
          const gwSession = gw.data.session as { access_token?: string; refresh_token?: string } | undefined;
          if (!gwSession?.access_token || !gwSession?.refresh_token) {
            return { error: 'Unable to establish an authenticated session. Please try again.' };
          }
          const { data: setSessionData, error: sessionError } = await supabase.auth.setSession({
            access_token: gwSession.access_token,
            refresh_token: gwSession.refresh_token
          });
          if (sessionError || !setSessionData?.session || !setSessionData?.user) {
            return { error: sanitizeAuthErrorMessage(sessionError) || 'Unable to establish an authenticated session. Please try again.' };
          }
          setSession(setSessionData.session);
          setUser(setSessionData.user);
          apiOptimization.invalidateCache();
          await ensureUserHydrated(setSessionData.user);
          return { error: null };
        }

        const { data, error } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
          ...(captchaToken ? { options: { captchaToken } } : {})
        });

        if (error) {
          return { error: sanitizeAuthErrorMessage(error) };
        }

        if (!data.session || !data.user) {
          return { error: 'Unable to establish an authenticated session. Please try again.' };
        }

        setSession(data.session);
        setUser(data.user);
        apiOptimization.invalidateCache();
        await ensureUserHydrated(data.user);

        return { error: null };
      } catch (err) {
        return { error: sanitizeAuthErrorMessage(err) || 'Network request failed.' };
      }
    });
  }, [ensureUserHydrated]);

  const loginWithGoogle = useCallback(async () => {
    if (!isSupabaseConfigured) {
      return {
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).'
      };
    }

    return apiOptimization.coalesce('auth:oauth:google', async () => {
      try {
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
  }, []);

  const signUpWithEmail = useCallback(async (email: string, password: string, fullName: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) {
      return { 
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).' 
      };
    }
    const cleanEmail = normalizeAuthEmail(email);
    // Coalesce duplicate in-flight registration attempts
    return apiOptimization.coalesce(`auth:signup:${cleanEmail}`, async () => {
      try {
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
  }, [ensureUserHydrated]);

  const loginWithMagicLink = useCallback(async (email: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) {
      return { 
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).' 
      };
    }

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
  }, []);

  const resendVerificationEmail = useCallback(async (email: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) {
      return {
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).'
      };
    }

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
  }, []);

  const requestPasswordReset = useCallback(async (email: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) {
      return { 
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).' 
      };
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
  }, []);

  const updatePassword = useCallback(async (newPassword: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) {
      return { 
        error: 'Supabase credentials are not yet configured in environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).' 
      };
    }
    if (!user || !isPasswordRecovery) {
      return {
        error: 'A verified password recovery link is required to reset your password.'
      };
    }
    return apiOptimization.coalesce('auth:update_password', async () => {
      try {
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
    try {
      if (isSupabaseConfigured) {
        await supabase.auth.signOut();
      }
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.warn('Sign out caught:', err);
      }
    } finally {
      completedUserIdRef.current = null;
      inFlightHydrationRef.current = null;
      setUser(null);
      setSession(null);
      setIsPasswordRecovery(false);
      apiOptimization.invalidateCache();
      repository.clearUserData();
      clearAuthUrlParams();
    }
  }, []);

  const refreshSession = useCallback(async (): Promise<Session | null> => {
    if (!isSupabaseConfigured) return null;
    try {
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
