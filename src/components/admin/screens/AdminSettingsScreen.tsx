import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LogOut, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import {
  AdminDashboardPayload,
  AdminPlatformSettings,
  VerifiedAdminSession
} from '../adminTypes';
import {
  AdminErrorState,
  AdminLoadingState,
  AdminStatusLabel
} from '../components/AdminPrimitives';

interface AdminSettingsScreenProps {
  accessToken: string;
  verifiedAdmin: VerifiedAdminSession;
  data: AdminDashboardPayload | null;
  onSettingsSaved?: () => void;
  onSignOut: () => void;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString();
}

export const AdminSettingsScreen: React.FC<AdminSettingsScreenProps> = ({
  accessToken,
  verifiedAdmin,
  data,
  onSettingsSaved,
  onSignOut
}) => {
  const [settings, setSettings] = useState<AdminPlatformSettings>({
    maintenance_mode: false,
    allow_new_signups: true,
    ai_assistant_enabled: true,
    support_email: verifiedAdmin.email,
    audit_retention_days: 365
  });
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSettings = useCallback(async () => {
    if (!accessToken) return;
    setLoadingSettings(true);
    setSettingsError(null);
    try {
      const res = await fetch('/api/admin/settings', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        }
      });
      const payload = (await res.json().catch(() => ({}))) as {
        settings?: AdminPlatformSettings;
        error?: string;
      };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setSettingsError(payload.error || 'Unable to load platform settings.');
        return;
      }
      if (payload.settings) {
        setSettings(payload.settings);
      }
    } catch {
      if (mountedRef.current) {
        setSettingsError('Network error while loading /api/admin/settings.');
      }
    } finally {
      if (mountedRef.current) {
        setLoadingSettings(false);
      }
    }
  }, [accessToken]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || saving) return;
    setSaveMessage(null);
    setSettingsError(null);
    setSaving(true);
    try {
      const res = await fetch('/api/admin/settings', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify(settings)
      });
      const payload = (await res.json().catch(() => ({}))) as {
        saved?: boolean;
        error?: string;
      };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setSettingsError(payload.error || 'Failed to save platform settings.');
        return;
      }
      setSaveMessage('Settings saved to Supabase and logged to audit history.');
      onSettingsSaved?.();
    } catch {
      if (mountedRef.current) {
        setSettingsError('Network error while saving settings.');
      }
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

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

      {/* Platform Operational Settings */}
      <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold text-[#1d1d1f]">
              Platform Operational Settings
            </h3>
            <p className="text-xs text-[#6e6e73] mt-0.5">
              Persisted in <span className="font-mono">public.admin_settings</span>.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadSettings()}
            disabled={loadingSettings}
            className="min-h-[36px] px-3 rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] text-xs font-medium text-[#1d1d1f] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingSettings ? 'animate-spin' : ''}`} />
            <span>Reload</span>
          </button>
        </div>

        {loadingSettings ? (
          <AdminLoadingState label="Loading admin settings from Supabase..." />
        ) : settingsError ? (
          <AdminErrorState message={settingsError} onRetry={() => void loadSettings()} />
        ) : (
          <form onSubmit={(e) => void handleSaveSettings(e)} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <label className="rounded-xl border border-black/[0.08] bg-[#fbfbfd] p-3.5 flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="font-semibold text-[#1d1d1f]">Maintenance Mode</div>
                  <div className="text-[11px] text-[#6e6e73]">Display platform notice flag</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.maintenance_mode}
                  onChange={(e) =>
                    setSettings((prev) => ({ ...prev, maintenance_mode: e.target.checked }))
                  }
                />
              </label>

              <label className="rounded-xl border border-black/[0.08] bg-[#fbfbfd] p-3.5 flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="font-semibold text-[#1d1d1f]">Allow New Signups</div>
                  <div className="text-[11px] text-[#6e6e73]">Operational registration flag</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.allow_new_signups}
                  onChange={(e) =>
                    setSettings((prev) => ({ ...prev, allow_new_signups: e.target.checked }))
                  }
                />
              </label>

              <label className="rounded-xl border border-black/[0.08] bg-[#fbfbfd] p-3.5 flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="font-semibold text-[#1d1d1f]">OVELIS AI Enabled</div>
                  <div className="text-[11px] text-[#6e6e73]">AI assistant operational toggle</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.ai_assistant_enabled}
                  onChange={(e) =>
                    setSettings((prev) => ({ ...prev, ai_assistant_enabled: e.target.checked }))
                  }
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[#6e6e73] mb-1">Support Contact Email</label>
                <input
                  type="email"
                  required
                  value={settings.support_email}
                  onChange={(e) =>
                    setSettings((prev) => ({ ...prev, support_email: e.target.value }))
                  }
                  className="w-full min-h-[40px] px-3.5 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f]"
                />
              </div>
              <div>
                <label className="block text-[#6e6e73] mb-1">Audit Retention (days)</label>
                <input
                  type="number"
                  min={30}
                  max={3650}
                  value={settings.audit_retention_days}
                  onChange={(e) =>
                    setSettings((prev) => ({
                      ...prev,
                      audit_retention_days: Number.parseInt(e.target.value || '365', 10)
                    }))
                  }
                  className="w-full min-h-[40px] px-3.5 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f] font-mono"
                />
              </div>
            </div>

            {saveMessage && (
              <div className="rounded-xl border border-[#1f7a4c]/20 bg-[#f0fdf4] px-3.5 py-2.5 text-xs text-[#1f7a4c]">
                {saveMessage}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="min-h-[40px] px-4 rounded-xl bg-[#0071e3] hover:bg-[#0077ed] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? 'Saving...' : 'Save Settings'}</span>
              </button>
            </div>
          </form>
        )}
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
            <span className="text-[#6e6e73]">Server Admin Credentials</span>
            <AdminStatusLabel
              label={data?.connection.serviceRoleConfigured ? 'Configured' : 'Not Configured'}
              tone={data?.connection.serviceRoleConfigured ? 'positive' : 'warning'}
            />
          </div>
          <div className="py-3 flex items-center justify-between">
            <span className="text-[#6e6e73]">OVELIS AI Primary Provider</span>
            <span className="font-mono text-[#1d1d1f]">
              {data ? data.aiStatus.primaryProvider : 'Checking...'}
            </span>
          </div>
          <div className="py-3 flex items-center justify-between">
            <span className="text-[#6e6e73]">RBAC &amp; Admin Module Migrations</span>
            <span className="font-mono text-[#1d1d1f] text-right">
              20261201_admin_role_rbac.sql · 20261201_admin_console_modules.sql
            </span>
          </div>
        </div>
      </section>
    </div>
  );
};
