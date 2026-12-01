import React, { useMemo, useState } from 'react';
import { Check, Minus, ShieldCheck } from 'lucide-react';
import { MetricCard, SectionCard, SegmentedControl } from '../../ui';
import {
  ADMIN_ROLE_PERMISSIONS,
  LiveAdminAuditLog,
  PLACEHOLDER_AUDIT_LOGS,
  PlaceholderAuditLog,
  PreviewDataMode,
  VerifiedAdminSession
} from '../adminTypes';
import {
  AdminEmptyState,
  AdminPlaceholderNotice,
  AdminStatusLabel,
  AdminTone
} from '../components/AdminPrimitives';

interface SecurityAuditScreenProps {
  dataMode: PreviewDataMode;
  onChangeDataMode: (mode: PreviewDataMode) => void;
  liveAuditLogs?: LiveAdminAuditLog[];
  verifiedAdmin?: VerifiedAdminSession;
}

const LOG_CATEGORY_OPTIONS: Array<{
  id: 'all' | PlaceholderAuditLog['category'];
  label: string;
}> = [
  { id: 'all', label: 'All Events' },
  { id: 'admin_action', label: 'Admin Activity' },
  { id: 'login_activity', label: 'Login Activity' },
  { id: 'security_event', label: 'Security Events' }
];

const OUTCOME_TONE: Record<PlaceholderAuditLog['outcome'], AdminTone> = {
  Allowed: 'positive',
  Flagged: 'warning',
  Blocked: 'danger'
};

export const SecurityAuditScreen: React.FC<SecurityAuditScreenProps> = ({
  dataMode,
  onChangeDataMode,
  liveAuditLogs = [],
  verifiedAdmin
}) => {
  const [category, setCategory] = useState<'all' | PlaceholderAuditLog['category']>('all');

  const visibleLogs = useMemo(() => {
    if (dataMode === 'empty') return [];
    return PLACEHOLDER_AUDIT_LOGS.filter((log) =>
      category === 'all' ? true : log.category === category
    );
  }, [category, dataMode]);

  if (dataMode === 'empty') {
    return (
      <div className="space-y-5">
        <AdminPlaceholderNotice
          sectionLabel="Security & Audit Logs"
          isEmpty
          onShowEmpty={() => onChangeDataMode('empty')}
          onShowSample={() => onChangeDataMode('sample')}
        />
        <AdminEmptyState
          icon={<ShieldCheck className="w-5 h-5" />}
          title="No security audit stream connected"
          description="Immutable administrative logs, PKCE sign-in telemetry, and rate-limit events will stream once backend audit tables are connected."
          actionLabel="Load sample security logs"
          onAction={() => onChangeDataMode('sample')}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <AdminPlaceholderNotice
        sectionLabel="Security & Audit Logs"
        isEmpty={false}
        onShowEmpty={() => onChangeDataMode('empty')}
        onShowSample={() => onChangeDataMode('sample')}
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <MetricCard
          label="Verified Admin Session"
          value={verifiedAdmin?.role === 'super_admin' ? 'Super Admin' : 'Admin'}
          tone="positive"
          sublabel={verifiedAdmin?.email || 'Server-verified'}
        />
        <MetricCard
          label="Live Audit Records"
          value={liveAuditLogs.length}
          tone="accent"
          sublabel="Supabase admin_audit_logs"
        />
        <MetricCard label="Security Alerts (Sample)" value={2} sublabel="UI preview stream" />
      </div>

      {liveAuditLogs.length > 0 && (
        <SectionCard
          title="Live Supabase Admin Audit Stream"
          subtitle="Verified administrative access & role events from public.admin_audit_logs"
          padding="none"
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-black/[0.06] text-[11px] font-medium text-[#86868b] bg-[#fbfbfd]">
                  <th className="py-2.5 px-4">Timestamp</th>
                  <th className="py-2.5 px-4">Administrator</th>
                  <th className="py-2.5 px-4">Action</th>
                  <th className="py-2.5 px-4 text-right">Target</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.06] text-xs">
                {liveAuditLogs.map((entry) => (
                  <tr key={entry.id} className="hover:bg-[#fbfbfd]">
                    <td className="py-3 px-4 font-mono tabular-nums text-[#6e6e73] whitespace-nowrap">
                      {new Date(entry.created_at).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 font-medium text-[#1d1d1f]">
                      {entry.actor_email || entry.actor_user_id || 'System'}
                    </td>
                    <td className="py-3 px-4 text-[#1d1d1f] font-mono">{entry.action}</td>
                    <td className="py-3 px-4 text-right text-[#6e6e73]">
                      {entry.target_type || 'admin'}
                      {entry.target_id ? ` · ${entry.target_id}` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      {/* Audit & Login Activity Table */}
      <SectionCard
        title="Activity & Security Event Stream"
        subtitle="Filter administrative actions, authentication events, and security blocks"
        action={
          <div className="overflow-x-auto max-w-full">
            <SegmentedControl
              options={LOG_CATEGORY_OPTIONS}
              value={category}
              onChange={setCategory}
              ariaLabel="Filter audit log category"
            />
          </div>
        }
        padding="none"
      >
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-black/[0.06] text-[11px] font-medium text-[#86868b] bg-[#fbfbfd]">
                <th className="py-2.5 px-4">Timestamp</th>
                <th className="py-2.5 px-4">Actor</th>
                <th className="py-2.5 px-4">Event</th>
                <th className="py-2.5 px-4">Target / Origin</th>
                <th className="py-2.5 px-4 text-right">Outcome</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.06] text-xs">
              {visibleLogs.map((log) => (
                <tr key={log.id} className="hover:bg-[#fbfbfd]">
                  <td className="py-3 px-4 font-mono tabular-nums text-[#6e6e73] whitespace-nowrap">
                    {log.timestamp}
                  </td>
                  <td className="py-3 px-4 font-medium text-[#1d1d1f]">{log.actor}</td>
                  <td className="py-3 px-4 text-[#1d1d1f]">{log.event}</td>
                  <td className="py-3 px-4 text-[#6e6e73]">
                    <span>{log.target}</span>
                    <span className="block text-[11px] font-mono text-[#86868b]">
                      {log.ipPlaceholder}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right">
                    <AdminStatusLabel label={log.outcome} tone={OUTCOME_TONE[log.outcome]} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Mobile List */}
        <div className="md:hidden divide-y divide-black/[0.06]">
          {visibleLogs.map((log) => (
            <div key={log.id} className="px-4 py-3.5 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono tabular-nums text-[#86868b]">
                  {log.timestamp}
                </span>
                <AdminStatusLabel label={log.outcome} tone={OUTCOME_TONE[log.outcome]} />
              </div>
              <p className="text-[13px] font-medium text-[#1d1d1f]">{log.event}</p>
              <p className="text-xs text-[#6e6e73]">
                {log.actor} · {log.target}
              </p>
            </div>
          ))}
        </div>
      </SectionCard>

      {/* Permission Overview Matrix */}
      <SectionCard
        title="Admin Permission Matrix"
        subtitle="Server-verified RBAC enforced via Supabase admin_users & PostgreSQL RPC"
        padding="none"
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-black/[0.06] text-[11px] font-medium text-[#86868b] bg-[#fbfbfd]">
                <th className="py-2.5 px-4">Capability</th>
                <th className="py-2.5 px-4 text-center">Super Admin</th>
                <th className="py-2.5 px-4 text-center">Support Operator</th>
                <th className="py-2.5 px-4 text-center">Analyst (Read-Only)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.06] text-xs">
              {ADMIN_ROLE_PERMISSIONS.map((perm) => (
                <tr key={perm.capability} className="hover:bg-[#fbfbfd]">
                  <td className="py-3 px-4 font-medium text-[#1d1d1f]">{perm.capability}</td>
                  {[perm.superAdmin, perm.supportOperator, perm.readOnlyAnalyst].map(
                    (allowed, idx) => (
                      <td key={idx} className="py-3 px-4 text-center">
                        {allowed ? (
                          <Check className="w-4 h-4 text-[#1f7a4c] inline" aria-label="Allowed" />
                        ) : (
                          <Minus className="w-4 h-4 text-[#86868b] inline" aria-label="Restricted" />
                        )}
                      </td>
                    )
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SectionCard>
    </div>
  );
};
