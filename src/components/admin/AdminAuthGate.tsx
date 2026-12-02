import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, LogOut, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { XOSLogo } from '../common/XOSLogo';
import { ACCENT_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from '../ui/FormControls';
import { AdminConsole } from './AdminConsole';
import { VerifiedAdminSession } from './adminTypes';

export const POST_AUTH_TARGET_KEY = 'ovelis_post_auth_target';

interface AdminAuthGateProps {
  onExitToApp: () => void;
  onRedirectToLogin: () => void;
  onRedirectNonAdmin: () => void;
}

type GateStatus = 'checking' | 'authorized' | 'denied' | 'setup_required' | 'error';

interface AdminSessionApiResponse {
  authorized?: boolean;
  code?: string;
  error?: string;
  admin?: VerifiedAdminSession;
}

const OWNER_DIAGNOSTIC_LABELS: Record<string, { title: string; hint: string }> = {
  OWNER_ROLE_MISSING: {
    title: 'Owner Auth Role Missing',
    hint: 'Run npx tsx scripts/provision-owner-admin.ts on the server, then click Retry Verification or sign out and sign back in with Password or Google.'
  },
  ADMIN_DIRECTORY_RECORD_MISSING: {
    title: 'Admin Directory Record Missing',
    hint: 'Apply supabase/migrations/20261201_admin_role_rbac.sql and run npx tsx scripts/provision-owner-admin.ts, then click Retry Verification.'
  },
  ADMIN_ACCOUNT_INACTIVE: {
    title: 'Admin Account Inactive',
    hint: 'Reactivate the owner record in public.admin_users (is_active = true) or run npx tsx scripts/provision-owner-admin.ts, then click Retry Verification.'
  },
  ADMIN_ROLE_MISMATCH: {
    title: 'Admin Role Mismatch',
    hint: 'Ensure both Auth app_metadata.role and public.admin_users.role equal super_admin, then click Retry Verification or sign back in with Password or Google.'
  },
  OWNER_EMAIL_UNCONFIRMED: {
    title: 'Owner Email Confirmation Required',
    hint: 'Verify that the owner account email is confirmed in Supabase Auth (or run scripts/provision-owner-admin.ts) without requesting repeated OTP links.'
  },
  SUPABASE_PROJECT_MISMATCH: {
    title: 'Supabase Project Mismatch',
    hint: 'Ensure server SUPABASE_URL and frontend VITE_SUPABASE_URL point to the exact same Supabase project.'
  }
};

export const AdminAuthGate: React.FC<AdminAuthGateProps> = ({
  onExitToApp,
  onRedirectToLogin,
  onRedirectNonAdmin
}) => {
  const { user, session, loading: authLoading, isConfigured, signOut, refreshSession } = useAuth();

  const [gateStatus, setGateStatus] = useState<GateStatus>('checking');
  const [verifiedAdmin, setVerifiedAdmin] = useState<VerifiedAdminSession | null>(null);
  const [gateCode, setGateCode] = useState<string>('');
  const [gateMessage, setGateMessage] = useState<string>('');

  const mountedRef = useRef(true);
  const loggedAccessForUserRef = useRef<string | null>(null);
  const refreshedForUserRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const redirectToLogin = useCallback(() => {
    try {
      window.sessionStorage.setItem(POST_AUTH_TARGET_KEY, 'admin');
    } catch {
      // Ignore storage restrictions
    }
    onRedirectToLogin();
  }, [onRedirectToLogin]);

  const redirectNonAdminAway = useCallback(() => {
    try {
      window.sessionStorage.removeItem(POST_AUTH_TARGET_KEY);
    } catch {
      // Ignore storage restrictions
    }
    onRedirectNonAdmin();
  }, [onRedirectNonAdmin]);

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
      setGateStatus('checking');
      redirectToLogin();
      return;
    }

    setGateStatus('checking');
    setGateCode('');
    setGateMessage('');

    const runSessionCheck = async (accessToken: string) => {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 9000);
      try {
        return await fetch('/api/admin/session', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json'
          },
          signal: controller.signal
        });
      } finally {
        window.clearTimeout(timeoutId);
      }
    };

    try {
      let activeToken = session.access_token;
      let response = await runSessionCheck(activeToken);
      if (!mountedRef.current) return;

      const contentType = response.headers.get('content-type') || '';
      if (response.status === 404 || !contentType.toLowerCase().includes('application/json')) {
        // Fail closed when the admin verification API endpoint is missing or returned HTML
        setVerifiedAdmin(null);
        setGateStatus('error');
        setGateCode(response.status === 404 ? 'admin_api_unavailable' : 'invalid_api_response');
        setGateMessage(
          response.status === 404
            ? 'The server-side administrator verification API (/api/admin/session) is unavailable. Administrative access is blocked.'
            : 'The server returned an unexpected response while verifying administrator privileges. Administrative access is blocked.'
        );
        return;
      }

      // Refresh JWT once on 401/403 in case session rotated or newly assigned super_admin claim is pending
      if (
        (response.status === 401 || response.status === 403) &&
        refreshedForUserRef.current !== user.id
      ) {
        refreshedForUserRef.current = user.id;
        const refreshed = await refreshSession();
        if (!mountedRef.current) return;
        if (refreshed?.access_token) {
          activeToken = refreshed.access_token;
          response = await runSessionCheck(activeToken);
          if (!mountedRef.current) return;
        }
      }

      const retryContentType = response.headers.get('content-type') || '';
      if (!retryContentType.toLowerCase().includes('application/json')) {
        setVerifiedAdmin(null);
        setGateStatus('error');
        setGateCode('invalid_api_response');
        setGateMessage(
          'Administrator verification returned a non-JSON response. Administrative access is blocked.'
        );
        return;
      }

      const payload = (await response.json()) as AdminSessionApiResponse;
      if (!mountedRef.current) return;

      if (
        response.ok &&
        payload.authorized === true &&
        payload.admin &&
        payload.admin.role === 'super_admin' &&
        payload.admin.appMetadataRole === 'super_admin'
      ) {
        try {
          window.sessionStorage.removeItem(POST_AUTH_TARGET_KEY);
        } catch {
          // Ignore storage restrictions
        }
        setVerifiedAdmin(payload.admin);
        setGateStatus('authorized');
        setGateCode('authorized');
        setGateMessage('');

        if (loggedAccessForUserRef.current !== payload.admin.userId) {
          loggedAccessForUserRef.current = payload.admin.userId;
          void fetch('/api/admin/audit', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${activeToken}`,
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
        redirectToLogin();
        return;
      }

      if (response.status === 403) {
        setGateStatus('denied');
        setGateCode(payload.code || 'forbidden');
        setGateMessage(
          payload.error ||
            'Access denied. Only the designated OVELIS owner administrator with trusted super_admin role may access /admin.'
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
      if (!mountedRef.current) return;
      // Fail closed on network failures or aborted checks — never grant access client-side
      setVerifiedAdmin(null);
      setGateStatus('error');
      setGateCode('verification_network_error');
      setGateMessage(
        'Unable to reach the server-side administrator verification API. Administrative access is blocked until server verification succeeds.'
      );
    }
  }, [
    authLoading,
    isConfigured,
    redirectToLogin,
    refreshSession,
    session?.access_token,
    user
  ]);

  useEffect(() => {
    void verifyAdminSession();
  }, [verifyAdminSession]);

  const handleSignOut = async () => {
    loggedAccessForUserRef.current = null;
    refreshedForUserRef.current = null;
    await signOut();
    if (mountedRef.current) {
      setVerifiedAdmin(null);
      redirectToLogin();
    }
  };

  if (gateStatus === 'authorized' && verifiedAdmin) {
    return (
      <AdminConsole
        verifiedAdmin={verifiedAdmin}
        onExitToApp={onExitToApp}
        onSignedOut={onRedirectToLogin}
      />
    );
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
              {gateStatus === 'denied' && '403 · Access Denied'}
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
                Checking your Supabase session and server-side super_admin permissions...
              </p>
            </div>
          )}

          {gateStatus === 'denied' && (() => {
            const ownerDiag = gateCode ? OWNER_DIAGNOSTIC_LABELS[gateCode] : undefined;
            return (
              <div className="space-y-4 text-center" role="alert">
                <div className="w-11 h-11 rounded-2xl bg-[#fef2f2] text-[#c92a2a] flex items-center justify-center mx-auto">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-sm font-semibold text-[#1d1d1f]">
                    {ownerDiag ? ownerDiag.title : 'Administrator Privileges Required'}
                  </h2>
                  <p className="text-xs text-[#6e6e73] leading-relaxed">{gateMessage}</p>
                  {ownerDiag && (
                    <div className="mt-2 rounded-xl border border-black/[0.08] bg-[#f5f5f7] px-3 py-2 text-left space-y-1">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#0071e3] font-mono">
                        Diagnostic Code: {gateCode}
                      </p>
                      <p className="text-[11px] text-[#424245] leading-relaxed">{ownerDiag.hint}</p>
                    </div>
                  )}
                  {user?.email && (
                    <p className="text-[11px] text-[#86868b] font-mono pt-1">
                      Signed in as: {user.email}
                    </p>
                  )}
                </div>
                <div className="flex flex-col sm:flex-row gap-2 pt-2">
                  {ownerDiag ? (
                    <button
                      type="button"
                      onClick={() => {
                        refreshedForUserRef.current = null;
                        void verifyAdminSession();
                      }}
                      className={`${ACCENT_BUTTON_CLASS} flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5`}
                    >
                      <RefreshCw className="w-4 h-4" />
                      <span>Retry Verification</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={redirectNonAdminAway}
                      className={`${ACCENT_BUTTON_CLASS} flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5`}
                    >
                      <span>Return to OVELIS</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    className={`${SECONDARY_BUTTON_CLASS} flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5`}
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Sign Out</span>
                  </button>
                </div>
                {ownerDiag && (
                  <button
                    type="button"
                    onClick={redirectNonAdminAway}
                    className="text-xs text-[#0071e3] hover:text-[#0077ed] font-medium cursor-pointer"
                  >
                    Return to OVELIS
                  </button>
                )}
              </div>
            );
          })()}

          {(gateStatus === 'setup_required' || gateStatus === 'error') && (
            <div className="space-y-4 text-center">
              <div className="w-11 h-11 rounded-2xl bg-[#fef9e7] text-[#a16207] flex items-center justify-center mx-auto">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-sm font-semibold text-[#1d1d1f]">
                  {gateCode === 'admin_schema_missing'
                    ? 'Supabase Admin Migration Required'
                    : gateCode === 'SUPABASE_PROJECT_MISMATCH'
                      ? 'Supabase Project Mismatch'
                      : gateCode === 'supabase_unconfigured'
                        ? 'Supabase Credentials Not Configured'
                        : 'Could Not Verify Administrator Role'}
                </h2>
                <p className="text-xs text-[#6e6e73] leading-relaxed">{gateMessage}</p>
                {gateCode === 'SUPABASE_PROJECT_MISMATCH' && (
                  <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#a16207] font-mono pt-0.5">
                    Diagnostic Code: SUPABASE_PROJECT_MISMATCH
                  </p>
                )}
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
                  <span>Retry</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className={`${SECONDARY_BUTTON_CLASS} flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5`}
                >
                  <LogOut className="w-4 h-4" />
                  <span>Sign Out</span>
                </button>
              </div>
              <button
                type="button"
                onClick={onExitToApp}
                className="text-xs text-[#0071e3] hover:text-[#0077ed] font-medium cursor-pointer"
              >
                Return to OVELIS
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
