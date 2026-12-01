import React from 'react';
import { LogOut, ShieldCheck } from 'lucide-react';
import { AdminDashboardPayload, VerifiedAdminSession } from '../adminTypes';
import { AdminStatusLabel } from '../components/AdminPrimitives';

interface AdminSettingsScreenProps {
  verifiedAdmin: VerifiedAdminSession;
  data: AdminDashboardPayload | null;
  onSignOut: () => void;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString();
}

export const AdminSettingsScreen: React.FC<AdminSettingsScreenProps> = ({
  verifiedAdmin,
  data,
  onSignOut
}) => {
  return (
    <div className="space-y-6">
      {/* Verified Admin Identity */}
      <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] pb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#e8f2ff] text-[#0071e3] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4.5 h-4.5" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[#1d1d1f]">
                Verified Administrator Session
              </h2>
              <p className="text-xs text-[#6e6e73]">
                Authenticated via Supabase Auth &amp; verified server-side.
              </p>
            </div>
          </div>
          <AdminStatusLabel label="Verified Admin" tone="positive" />
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] p-3.5">
            <dt className="text-[#6e6e73]">Administrator Email</dt>
            <dd className="font-mono font-semibold text-[#1d1d1f] mt-1">
              {verifiedAdmin.email}
            </dd>
          </div>
          <div className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] p-3.5">
            <dt className="text-[#6e6e73]">Trusted App Role</dt>
            <dd className="font-mono font-semibold text-[#0071e3] mt-1">
              app_metadata.role = &quot;{verifiedAdmin.appMetadataRole}&quot;
            </dd>
          </div>
          <div className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] p-3.5">
            <dt className="text-[#6e6e73]">Verification Source</dt>
            <dd className="font-mono text-[#1d1d1f] mt-1">
              {verifiedAdmin.verificationSource}
            </dd>
          </div>
          <div className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] p-3.5">
            <dt className="text-[#6e6e73]">Last Sign-In</dt>
            <dd className="font-mono text-[#1d1d1f] mt-1">
              {formatDateTime(verifiedAdmin.lastSignInAt)}
            </dd>
          </div>
        </dl>

        <div className="pt-2">
          <button
            type="button"
            onClick={onSignOut}
            className="min-h-[40px] px-4 rounded-xl border border-[#c92a2a]/25 bg-[#fef2f2] hover:bg-[#fee2e2] text-xs font-medium text-[#c92a2a] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out of Admin Console</span>
          </button>
        </div>
      </section>

      {/* Live Connection & Schema Status */}
      <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-3">
        <h3 className="text-[15px] font-semibold text-[#1d1d1f]">
          Server &amp; Database Integration Status
        </h3>
        <div className="divide-y divide-black/[0.06] text-xs">
          <div className="py-3 flex items-center justify-between">
            <span className="text-[#6e6e73]">Supabase Live Telemetry</span>
            <AdminStatusLabel
              label={data?.connection.supabaseConnected ? 'Connected' : 'Pending'}
              tone={data?.connection.supabaseConnected ? 'positive' : 'warning'}
            />
          </div>
          <div className="py-3 flex items-center justify-between">
            <span className="text-[#6e6e73]">OVELIS AI Primary Provider</span>
            <span className="font-mono text-[#1d1d1f]">
              {data ? data.aiStatus.primaryProvider : 'Checking...'}
            </span>
          </div>
          <div className="py-3 flex items-center justify-between">
            <span className="text-[#6e6e73]">Required RBAC Migration File</span>
            <span className="font-mono text-[#1d1d1f]">
              supabase/migrations/20261201_admin_role_rbac.sql
            </span>
          </div>
        </div>
      </section>
    </div>
  );
};
