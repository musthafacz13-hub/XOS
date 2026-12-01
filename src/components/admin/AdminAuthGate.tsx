import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  LogOut,
  Mail,
  RefreshCw,
  ShieldAlert,
  ShieldCheck
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../services/supabase';
import { normalizeAuthEmail, validateEmailAddress, validateLoginInputs } from '../../utils/authValidation';
import { XOSLogo } from '../common/XOSLogo';
import { GoogleAuthButton } from '../auth/GoogleAuthButton';
import {
  ACCENT_BUTTON_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../ui/FormControls';
import { AdminConsole } from './AdminConsole';
import { VerifiedAdminSession } from './adminTypes';

export const POST_AUTH_TARGET_KEY = 'ovelis_post_auth_target';

interface AdminAuthGateProps {
  onExitToApp: () => void;
}

type GateStatus =
  | 'checking'
  | 'unauthenticated'
  | 'authorized'
  | 'forbidden'
  | 'setup_required'
  | 'error';

interface AdminSessionApiResponse {
  authorized?: boolean;
  code?: string;
  error?: string;
  admin?: VerifiedAdminSession;
}

interface AdminRpcResponse {
  is_admin?: boolean;
  role?: 'super_admin' | 'admin' | null;
  email?: string | null;
  user_id?: string | null;
  verified_at?: string | null;
}

export const AdminAuthGate: React.FC<AdminAuthGateProps> = ({ onExitToApp }) => {
  const {
    user,
    session,
    loading: authLoading,
    isConfigured,
    loginWithPassword,
    loginWithGoogle,
    loginWithMagicLink,
    signOut
  } = useAuth();

  const [gateStatus, setGateStatus] = useState<GateStatus>('checking');
  const [verifiedAdmin, setVerifiedAdmin] = useState<VerifiedAdminSession | null>(null);
  const [gateCode, setGateCode] = useState<string>('');
  const [gateMessage, setGateMessage] = useState<string>('');

  // Sign-in form state for /admin
  const [authMode, setAuthMode] = useState<'password' | 'magic-link'>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formNotice, setFormNotice] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const loggedAccessForUserRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const verifyViaDatabaseRpc = useCallback(async (accessToken: string): Promise<void> => {
    const { data, error } = await supabase.rpc('get_my_admin_status');
    if (!mountedRef.current) return;

    if (error) {
      const msg = error.message || '';
      const code = (error as { code?: string }).code || '';
      if (
        code === 'PGRST202' ||
        code === '42883' ||
        code === '42P01' ||
        /could not find the function|does not exist/i.test(msg)
      ) {
        setGateStatus('setup_required');
        setGateCode('admin_schema_missing');
        setGateMessage(
          'Apply the Supabase admin RBAC migration (20261201_admin_role_rbac.sql) to verify administrator roles on the server.'
        );
        return;
      }

      setGateStatus('error');
      setGateCode('verification_failed');
      setGateMessage('Unable to verify administrator privileges right now. Please retry.');
      return;
    }

    const rpcResult = (data && typeof data === 'object' ? data : {}) as AdminRpcResponse;
    if (rpcResult.is_admin === true && (rpcResult.role === 'super_admin' || rpcResult.role === 'admin')) {
      const identity: VerifiedAdminSession = {
        userId: rpcResult.user_id || user?.id || '',
        email: (rpcResult.email || user?.email || '').toLowerCase(),
        role: rpcResult.role,
        verificationSource: 'database_rpc',
        verifiedAt: rpcResult.verified_at || new Date().toISOString(),
        lastSignInAt: user?.last_sign_in_at ?? null
      };
      setVerifiedAdmin(identity);
      setGateStatus('authorized');
      setGateCode('authorized');
      setGateMessage('');
      void accessToken;
      return;
    }

    setVerifiedAdmin(null);
    setGateStatus('forbidden');
    setGateCode('forbidden');
    setGateMessage('This account does not have OVELIS Administrator privileges.');
  }, [user?.email, user?.id, user?.last_sign_in_at]);

  const verifyAdminSession = useCallback(async () => {
    if (authLoading) {
      setGateStatus('checking');
      return;
    }

    if (!isConfigured) {
      setVerifiedAdmin(null);
      setGateStatus('setup_required');
      setGateCode('supabase_unconfigured');
      setGateMessage(
        'Supabase environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY) must be configured before /admin can verify administrator sessions.'
      );
      return;
    }

    if (!user || !session?.access_token) {
      setVerifiedAdmin(null);
      setGateStatus('unauthenticated');
      setGateCode('unauthorized');
      setGateMessage('');
      return;
    }

    setGateStatus('checking');
    setGateCode('');
    setGateMessage('');

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 9000);

    try {
      const response = await fetch('/api/admin/session', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          Accept: 'application/json'
        },
        signal: controller.signal
      });

      window.clearTimeout(timeoutId);
      if (!mountedRef.current) return;

      const contentType = response.headers.get('content-type') || '';
      if (response.status === 404 || !contentType.includes('application/json')) {
        await verifyViaDatabaseRpc(session.access_token);
        return;
      }

      const payload = (await response.json()) as AdminSessionApiResponse;
      if (!mountedRef.current) return;

      if (response.ok && payload.authorized && payload.admin) {
        setVerifiedAdmin(payload.admin);
        setGateStatus('authorized');
        setGateCode('authorized');
        setGateMessage('');

        if (loggedAccessForUserRef.current !== payload.admin.userId) {
          loggedAccessForUserRef.current = payload.admin.userId;
          void fetch('/api/admin/audit', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${session.access_token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              action: 'admin_console_accessed',
              targetType: 'admin_console',
              targetId: 'session',
              metadata: {
                verification_source: payload.admin.verificationSource,
                role: payload.admin.role
              }
            })
          }).catch(() => undefined);
        }
        return;
      }

      setVerifiedAdmin(null);

      if (response.status === 401) {
        setGateStatus('unauthenticated');
        setGateCode(payload.code || 'unauthorized');
        setGateMessage(payload.error || 'Please sign in with your administrator account.');
        return;
      }

      if (response.status === 403) {
        setGateStatus('forbidden');
        setGateCode(payload.code || 'forbidden');
        setGateMessage(
          payload.error || 'This account does not have OVELIS Administrator privileges.'
        );
        return;
      }

      if (response.status === 503) {
        setGateStatus('setup_required');
        setGateCode(payload.code || 'admin_schema_missing');
        setGateMessage(
          payload.error || 'Administrator verification backend setup is incomplete.'
        );
        return;
      }

      setGateStatus('error');
      setGateCode(payload.code || 'server_error');
      setGateMessage(payload.error || 'Unable to verify administrator session.');
    } catch {
      window.clearTimeout(timeoutId);
      if (!mountedRef.current) return;
      await verifyViaDatabaseRpc(session.access_token);
    }
  }, [authLoading, isConfigured, session?.access_token, user, verifyViaDatabaseRpc]);

  useEffect(() => {
    void verifyAdminSession();
  }, [verifyAdminSession]);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || googleLoading) return;
    setFormError(null);
    setFormNotice(null);

    if (authMode === 'magic-link') {
      const emailErr = validateEmailAddress(email);
      if (emailErr) {
        setFormError(emailErr);
        return;
      }
      setSubmitting(true);
      try {
        try {
          window.sessionStorage.setItem(POST_AUTH_TARGET_KEY, 'admin');
        } catch {
          // Ignore storage restrictions
        }
        const { error } = await loginWithMagicLink(normalizeAuthEmail(email));
        if (!mountedRef.current) return;
        if (error) {
          setFormError(error);
        } else {
          setFormNotice(
            'If an active account matches this email, a one-time sign-in link has been sent to your inbox.'
          );
        }
      } finally {
        if (mountedRef.current) setSubmitting(false);
      }
      return;
    }

    const validationError = validateLoginInputs(email, password);
    if (validationError) {
      setFormError(validationError);
      return;
    }

    setSubmitting(true);
    try {
      const { error } = await loginWithPassword(normalizeAuthEmail(email), password);
      if (!mountedRef.current) return;
      if (error) {
        setFormError(error);
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (submitting || googleLoading) return;
    setFormError(null);
    setFormNotice(null);
    setGoogleLoading(true);
    try {
      try {
        window.sessionStorage.setItem(POST_AUTH_TARGET_KEY, 'admin');
      } catch {
        // Ignore storage restrictions
      }
      const { error } = await loginWithGoogle();
      if (!mountedRef.current) return;
      if (error) {
        setFormError(error);
        setGoogleLoading(false);
      } else {
        window.setTimeout(() => {
          if (mountedRef.current) setGoogleLoading(false);
        }, 8000);
      }
    } catch {
      if (mountedRef.current) {
        setFormError('Unable to start Google sign-in. Please try again.');
        setGoogleLoading(false);
      }
    }
  };

  const handleSwitchAccount = async () => {
    loggedAccessForUserRef.current = null;
    await signOut();
    if (mountedRef.current) {
      setVerifiedAdmin(null);
      setGateStatus('unauthenticated');
      setFormError(null);
      setFormNotice(null);
    }
  };

  if (gateStatus === 'authorized' && verifiedAdmin) {
    return <AdminConsole verifiedAdmin={verifiedAdmin} onExitToApp={onExitToApp} />;
  }

  return (
    <div className="min-h-screen min-h-[100dvh] bg-[#f5f5f7] text-[#1d1d1f] flex flex-col justify-center items-center px-4 py-8 antialiased">
      <div className="w-full max-w-[420px] space-y-6">
        <div className="text-center space-y-2.5">
          <div className="inline-flex items-center justify-center">
            <XOSLogo size="lg" priority alt="OVELIS logo" />
          </div>
          <div>
            <p className="text-[11px] font-medium text-[#0071e3] uppercase tracking-[0.08em]">
              OVELIS Administration
            </p>
            <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[#1d1d1f] mt-1">
              {gateStatus === 'checking' && 'Verifying Administrator Access'}
              {gateStatus === 'unauthenticated' && 'Admin Console Sign In'}
              {gateStatus === 'forbidden' && 'Administrator Access Restricted'}
              {gateStatus === 'setup_required' && 'Admin Setup Required'}
              {gateStatus === 'error' && 'Verification Unavailable'}
            </h1>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-black/[0.08] shadow-sm p-6 sm:p-7">
          {gateStatus === 'checking' && (
            <div className="py-6 text-center space-y-3" aria-busy="true">
              <Loader2 className="w-7 h-7 animate-spin text-[#0071e3] mx-auto" />
              <p className="text-xs text-[#6e6e73] leading-relaxed">
                Checking your Supabase session and server-side administrator permissions...
              </p>
            </div>
          )}

          {gateStatus === 'unauthenticated' && (
            <div className="space-y-5">
              <div className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-[#6e6e73]">
                <ShieldCheck className="w-4 h-4 text-[#0071e3] shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Sign in with an authorized OVELIS Admin account. Role permissions are enforced server-side.
                </span>
              </div>

              {formError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[#c92a2a]/20 bg-[#fef2f2] px-3.5 py-2.5 flex items-start gap-2 text-xs text-[#c92a2a]"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{formError}</span>
                </div>
              )}

              {formNotice && (
                <div
                  role="status"
                  className="rounded-xl border border-[#1f7a4c]/20 bg-[#eaf6ef] px-3.5 py-2.5 flex items-start gap-2 text-xs text-[#1f7a4c]"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{formNotice}</span>
                </div>
              )}

              <GoogleAuthButton
                label="Continue with Google"
                onClick={handleGoogleSignIn}
                loading={googleLoading}
                disabled={submitting || !isConfigured}
              />

              <div className="relative flex items-center py-0.5">
                <div className="flex-grow border-t border-black/[0.08]" />
                <span className="px-3 text-[11px] font-medium text-[#86868b]">
                  or continue with email
                </span>
                <div className="flex-grow border-t border-black/[0.08]" />
              </div>

              <form onSubmit={handlePasswordSubmit} className="space-y-3.5" noValidate>
                <div>
                  <label htmlFor="admin-email" className={LABEL_CLASS}>
                    Administrator Email
                  </label>
                  <input
                    id="admin-email"
                    type="email"
                    inputMode="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="email"
                    spellCheck={false}
                    placeholder="admin@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={submitting || googleLoading}
                    className={INPUT_CLASS}
                    required
                  />
                </div>

                {authMode === 'password' && (
                  <div>
                    <label htmlFor="admin-password" className={LABEL_CLASS}>
                      Password
                    </label>
                    <div className="relative">
                      <input
                        id="admin-password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        placeholder="Enter password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        disabled={submitting || googleLoading}
                        className={`${INPUT_CLASS} pr-11`}
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-[#86868b] hover:text-[#1d1d1f] cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || googleLoading}
                  className={`${ACCENT_BUTTON_CLASS} w-full min-h-[44px] flex items-center justify-center gap-2`}
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{authMode === 'magic-link' ? 'Sending Link...' : 'Verifying...'}</span>
                    </>
                  ) : (
                    <>
                      {authMode === 'magic-link' && <Mail className="w-4 h-4" />}
                      <span>
                        {authMode === 'magic-link' ? 'Send Magic Link' : 'Sign In to Admin'}
                      </span>
                    </>
                  )}
                </button>
              </form>

              <div className="pt-1 flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode((m) => (m === 'password' ? 'magic-link' : 'password'));
                    setFormError(null);
                    setFormNotice(null);
                  }}
                  className="text-[#0071e3] hover:text-[#0077ed] font-medium cursor-pointer"
                >
                  {authMode === 'password' ? 'Use Magic Link instead' : 'Use Password instead'}
                </button>
                <a
                  href="/"
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                    e.preventDefault();
                    onExitToApp();
                  }}
                  className="text-[#6e6e73] hover:text-[#1d1d1f] inline-flex items-center gap-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Return to OVELIS</span>
                </a>
              </div>
            </div>
          )}

          {gateStatus === 'forbidden' && (
            <div className="space-y-4 text-center">
              <div className="w-11 h-11 rounded-2xl bg-[#fef2f2] text-[#c92a2a] flex items-center justify-center mx-auto">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-sm font-semibold text-[#1d1d1f]">
                  Not an Authorized Administrator
                </h2>
                <p className="text-xs text-[#6e6e73] leading-relaxed">
                  Signed in as <strong className="text-[#1d1d1f]">{user?.email || 'current user'}</strong>.{' '}
                  {gateMessage || 'This account does not have OVELIS Administrator permissions.'}
                </p>
              </div>
              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <button
                  type="button"
                  onClick={handleSwitchAccount}
                  className={`${ACCENT_BUTTON_CLASS} flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5`}
                >
                  <LogOut className="w-4 h-4" />
                  <span>Switch Account</span>
                </button>
                <button
                  type="button"
                  onClick={onExitToApp}
                  className={`${SECONDARY_BUTTON_CLASS} flex-1 min-h-[44px]`}
                >
                  Return to OVELIS
                </button>
              </div>
            </div>
          )}

          {(gateStatus === 'setup_required' || gateStatus === 'error') && (
            <div className="space-y-4 text-center">
              <div className="w-11 h-11 rounded-2xl bg-[#fef9e7] text-[#a16207] flex items-center justify-center mx-auto">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-sm font-semibold text-[#1d1d1f]">
                  {gateCode === 'admin_schema_missing'
                    ? 'Supabase Admin Migration Required'
                    : gateCode === 'supabase_unconfigured'
                      ? 'Supabase Credentials Not Configured'
                      : 'Could Not Verify Administrator Role'}
                </h2>
                <p className="text-xs text-[#6e6e73] leading-relaxed">
                  {gateMessage}
                </p>
                {user?.email && (
                  <p className="text-[11px] text-[#86868b] font-mono pt-1">
                    Signed in as: {user.email}
                  </p>
                )}
              </div>
              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => void verifyAdminSession()}
                  className={`${ACCENT_BUTTON_CLASS} flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5`}
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Retry Verification</span>
                </button>
                <button
                  type="button"
                  onClick={onExitToApp}
                  className={`${SECONDARY_BUTTON_CLASS} flex-1 min-h-[44px]`}
                >
                  Return to OVELIS
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
