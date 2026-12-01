import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Lock, RefreshCw, ShieldCheck, UserPlus } from 'lucide-react';
import { AdminRoleAccount, LiveAdminAuditLog, VerifiedAdminSession } from '../adminTypes';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingState,
  AdminStatusLabel
} from '../components/AdminPrimitives';

interface SecurityAuditScreenProps {
  accessToken: string;
  liveAuditLogs: LiveAdminAuditLog[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  verifiedAdmin: VerifiedAdminSession;
}

function formatDateTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

export const SecurityAuditScreen: React.FC<SecurityAuditScreenProps> = ({
  accessToken,
  liveAuditLogs,
  loading,
  error,
  onRefresh,
  verifiedAdmin
}) => {
  const [admins, setAdmins] = useState<AdminRoleAccount[]>([]);
  const [ownerEmail, setOwnerEmail] = useState<string>(verifiedAdmin.email);
  const [rolesLoading, setRolesLoading] = useState(true);
  const [rolesError, setRolesError] = useState<string | null>(null);
  const [roleActionError, setRoleActionError] = useState<string | null>(null);

  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminNotes, setNewAdminNotes] = useState('');
  const [submittingRole, setSubmittingRole] = useState(false);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadRoles = useCallback(async () => {
    if (!accessToken) return;
    setRolesLoading(true);
    setRolesError(null);
    try {
      const res = await fetch('/api/admin/roles', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        }
      });
      const payload = (await res.json().catch(() => ({}))) as {
        admins?: AdminRoleAccount[];
        ownerEmail?: string;
        error?: string;
      };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setRolesError(payload.error || 'Failed to load administrator directory.');
        return;
      }
      setAdmins(Array.isArray(payload.admins) ? payload.admins : []);
      if (payload.ownerEmail) setOwnerEmail(payload.ownerEmail);
    } catch {
      if (mountedRef.current) {
        setRolesError('Network error while querying /api/admin/roles.');
      }
    } finally {
      if (mountedRef.current) {
        setRolesLoading(false);
      }
    }
  }, [accessToken]);

  useEffect(() => {
    void loadRoles();
  }, [loadRoles]);

  const handleAssignAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !newAdminEmail.trim() || submittingRole) return;
    setRoleActionError(null);
    setSubmittingRole(true);
    try {
      const res = await fetch('/api/admin/roles', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          email: newAdminEmail.trim(),
          role: 'admin',
          notes: newAdminNotes.trim()
        })
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setRoleActionError(payload.error || 'Unable to assign administrator role.');
        return;
      }
      setNewAdminEmail('');
      setNewAdminNotes('');
      await loadRoles();
      onRefresh();
    } catch {
      if (mountedRef.current) {
        setRoleActionError('Network error while assigning administrator role.');
      }
    } finally {
      if (mountedRef.current) {
        setSubmittingRole(false);
      }
    }
  };

  const handleToggleActive = async (account: AdminRoleAccount) => {
    if (!accessToken || submittingRole) return;
    setRoleActionError(null);
    setSubmittingRole(true);
    try {
      const res = await fetch('/api/admin/roles', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          userId: account.user_id,
          isActive: !account.is_active
        })
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setRoleActionError(payload.error || 'Unable to update administrator status.');
        return;
      }
      await loadRoles();
      onRefresh();
    } catch {
      if (mountedRef.current) {
        setRoleActionError('Network error while updating administrator status.');
      }
    } finally {
      if (mountedRef.current) {
        setSubmittingRole(false);
      }
    }
  };

  return (
    <div className="space-y-6">
      {/* Live Enforcement Summary */}
      <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#e8f2ff] text-[#0071e3] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4.5 h-4.5" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[#1d1d1f]">
                Server-Verified Administrator Security
              </h2>
              <p className="text-xs text-[#6e6e73]">
                Verified account: <strong className="text-[#1d1d1f]">{verifiedAdmin.email}</strong> ·{' '}
                app_metadata.role = <span className="font-mono">{verifiedAdmin.appMetadataRole}</span>
              </p>
            </div>
          </div>

          <AdminStatusLabel label="RLS + Server Auth Enforced" tone="positive" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] p-3.5 space-y-1">
            <div className="font-semibold text-[#1d1d1f] flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-[#0071e3]" />
              <span>Trusted Role Claim</span>
            </div>
            <p className="text-[#6e6e73] leading-relaxed">
              Authorization checks Supabase server-managed <span className="font-mono">app_metadata.role = &quot;super_admin&quot;</span> and ignores client-editable <span className="font-mono">user_metadata</span>.
            </p>
          </div>
          <div className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] p-3.5 space-y-1">
            <div className="font-semibold text-[#1d1d1f]">API Gatekeeping</div>
            <p className="text-[#6e6e73] leading-relaxed">
              Every <span className="font-mono">/api/admin/*</span> endpoint validates Bearer JWTs server-side and fails closed with 401/403 for non-admins.
            </p>
          </div>
          <div className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] p-3.5 space-y-1">
            <div className="font-semibold text-[#1d1d1f]">Database Isolation</div>
            <p className="text-[#6e6e73] leading-relaxed">
              <span className="font-mono">admin_users</span> and <span className="font-mono">admin_audit_logs</span> block client writes via RLS; telemetry RPCs require <span className="font-mono">is_ovelis_admin()</span>.
            </p>
          </div>
        </div>
      </section>

      {/* Admin Accounts & Role Management */}
      <section className="rounded-2xl border border-black/[0.08] bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-black/[0.06] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold text-[#1d1d1f]">
              Admin Accounts &amp; Role Directory
            </h3>
            <p className="text-xs text-[#6e6e73] mt-0.5">
              Synced with <span className="font-mono">public.admin_users</span>. Owner{' '}
              <span className="font-mono">{ownerEmail}</span> is strictly protected as <span className="font-mono">super_admin</span>.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadRoles()}
            disabled={rolesLoading}
            className="min-h-[36px] px-3 rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] text-xs font-medium text-[#1d1d1f] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${rolesLoading ? 'animate-spin' : ''}`} />
            <span>Refresh Roles</span>
          </button>
        </div>

        <form onSubmit={(e) => void handleAssignAdmin(e)} className="p-5 border-b border-black/[0.06] grid grid-cols-1 md:grid-cols-4 gap-3">
          <input
            type="email"
            required
            value={newAdminEmail}
            onChange={(e) => setNewAdminEmail(e.target.value)}
            placeholder="Existing user email to assign admin..."
            className="md:col-span-2 min-h-[40px] px-3.5 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f]"
          />
          <input
            type="text"
            maxLength={300}
            value={newAdminNotes}
            onChange={(e) => setNewAdminNotes(e.target.value)}
            placeholder="Assignment notes (optional)"
            className="min-h-[40px] px-3.5 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f]"
          />
          <button
            type="submit"
            disabled={submittingRole || !newAdminEmail.trim()}
            className="min-h-[40px] px-4 rounded-xl bg-[#0071e3] hover:bg-[#0077ed] text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>{submittingRole ? 'Updating...' : 'Assign Admin'}</span>
          </button>
        </form>

        {roleActionError && (
          <div className="mx-5 mt-4 rounded-xl border border-[#c92a2a]/20 bg-[#fef2f2] px-3.5 py-2.5 text-xs text-[#c92a2a]">
            {roleActionError}
          </div>
        )}

        {rolesLoading && admins.length === 0 ? (
          <div className="p-4">
            <AdminLoadingState label="Loading administrator accounts..." />
          </div>
        ) : rolesError ? (
          <div className="p-4">
            <AdminErrorState message={rolesError} onRetry={() => void loadRoles()} />
          </div>
        ) : admins.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#6e6e73]">
            No administrator records found in <span className="font-mono">public.admin_users</span>.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-black/[0.06] bg-[#fbfbfd] text-[11px] font-semibold text-[#6e6e73] uppercase tracking-[0.04em]">
                  <th className="py-3 px-4">Email</th>
                  <th className="py-3 px-3">Role</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3">Assigned By</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.06] text-xs">
                {admins.map((acct) => {
                  const isOwner = acct.email.trim().toLowerCase() === ownerEmail.trim().toLowerCase();
                  return (
                    <tr key={acct.id} className="hover:bg-[#fbfbfd]">
                      <td className="py-3 px-4 font-medium text-[#1d1d1f]">
                        {acct.email}
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px] text-[#0071e3]">
                        {acct.role}
                      </td>
                      <td className="py-3 px-3">
                        <AdminStatusLabel
                          label={acct.is_active ? 'Active' : 'Disabled'}
                          tone={acct.is_active ? 'positive' : 'danger'}
                        />
                      </td>
                      <td className="py-3 px-3 text-[#6e6e73]">
                        {acct.assigned_by || 'migration'}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {isOwner ? (
                          <span className="text-[11px] font-mono text-[#86868b]">Owner Protected</span>
                        ) : (
                          <button
                            type="button"
                            disabled={submittingRole}
                            onClick={() => void handleToggleActive(acct)}
                            className="min-h-[32px] px-3 rounded-lg border border-black/[0.08] bg-white hover:bg-[#f5f5f7] text-xs font-medium text-[#1d1d1f] cursor-pointer disabled:opacity-50"
                          >
                            {acct.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Live Audit Logs Table */}
      <section className="rounded-2xl border border-black/[0.08] bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-black/[0.06] flex items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold text-[#1d1d1f]">
              Live Admin Audit Logs
            </h3>
            <p className="text-xs text-[#6e6e73] mt-0.5">
              Real rows recorded in <span className="font-mono">public.admin_audit_logs</span>.
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="min-h-[36px] px-3 rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] text-xs font-medium text-[#1d1d1f] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {loading && liveAuditLogs.length === 0 ? (
          <div className="p-4">
            <AdminLoadingState label="Loading live admin audit logs from Supabase..." />
          </div>
        ) : error ? (
          <div className="p-4">
            <AdminErrorState message={error} onRetry={onRefresh} />
          </div>
        ) : liveAuditLogs.length === 0 ? (
          <div className="p-4">
            <AdminEmptyState
              icon={<ShieldCheck className="w-5 h-5" />}
              title="No audit events recorded yet"
              description="Administrative actions such as console sign-ins, role updates, and exports will appear here automatically."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-black/[0.06] bg-[#fbfbfd] text-[11px] font-semibold text-[#6e6e73] uppercase tracking-[0.04em]">
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-3">Actor</th>
                  <th className="py-3 px-3">Action</th>
                  <th className="py-3 px-4">Target</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.06] text-xs">
                {liveAuditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#fbfbfd]">
                    <td className="py-3 px-4 font-mono text-[11px] text-[#6e6e73] whitespace-nowrap">
                      {formatDateTime(log.created_at)}
                    </td>
                    <td className="py-3 px-3 text-[#1d1d1f] font-medium">
                      {log.actor_email || log.actor_user_id || 'System'}
                    </td>
                    <td className="py-3 px-3 font-mono text-[11px] text-[#0071e3]">
                      {log.action}
                    </td>
                    <td className="py-3 px-4 text-[#6e6e73]">
                      {[log.target_type, log.target_id].filter(Boolean).join(' · ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
