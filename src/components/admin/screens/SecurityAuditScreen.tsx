import React from 'react';
import { Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import { LiveAdminAuditLog, VerifiedAdminSession } from '../adminTypes';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingState,
  AdminStatusLabel
} from '../components/AdminPrimitives';

interface SecurityAuditScreenProps {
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
  liveAuditLogs,
  loading,
  error,
  onRefresh,
  verifiedAdmin
}) => {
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
              description="Administrative actions such as console sign-ins, user directory views, and exports will appear here automatically."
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
