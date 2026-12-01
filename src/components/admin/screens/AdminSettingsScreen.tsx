import React, { useState } from 'react';
import { Bell, Check, Settings as SettingsIcon, User } from 'lucide-react';
import {
  ACCENT_BUTTON_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  SECONDARY_BUTTON_CLASS,
  SELECT_CLASS,
  SectionCard
} from '../../ui';
import { AdminPlaceholderNotice } from '../components/AdminPrimitives';
import { VerifiedAdminSession } from '../adminTypes';

interface AdminSettingsScreenProps {
  verifiedAdmin?: VerifiedAdminSession;
}

export const AdminSettingsScreen: React.FC<AdminSettingsScreenProps> = ({ verifiedAdmin }) => {
  const [platformName, setPlatformName] = useState('OVELIS');
  const [maintenanceBanner, setMaintenanceBanner] = useState(false);
  const [allowPublicSignups, setAllowPublicSignups] = useState(true);
  const [defaultCurrency, setDefaultCurrency] = useState('INR');

  const [operatorName, setOperatorName] = useState(
    verifiedAdmin?.role === 'super_admin' ? 'OVELIS Super Admin' : 'OVELIS Administrator'
  );
  const [operatorEmail, setOperatorEmail] = useState(
    verifiedAdmin?.email || 'muhammedmusthafalinkdin@gmail.com'
  );
  const [operatorTimezone, setOperatorTimezone] = useState('Asia/Kolkata');

  const [notifyCriticalErrors, setNotifyCriticalErrors] = useState(true);
  const [notifyHighPriorityTickets, setNotifyHighPriorityTickets] = useState(true);
  const [notifyDailyDigest, setNotifyDailyDigest] = useState(false);
  const [notifyAuthAnomalies, setNotifyAuthAnomalies] = useState(true);

  const [savedSection, setSavedSection] = useState<string | null>(null);

  const handleSave = (section: string) => (e: React.FormEvent) => {
    e.preventDefault();
    setSavedSection(`${section} saved in Phase 1 UI preview state (zero backend writes).`);
  };

  return (
    <div className="space-y-5">
      <AdminPlaceholderNotice sectionLabel="Settings" />

      {savedSection && (
        <div className="rounded-xl border border-[#1f7a4c]/20 bg-[#eaf6ef] px-3.5 py-2.5 flex items-center gap-2 text-xs text-[#1f7a4c] font-medium">
          <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{savedSection}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Platform Settings */}
        <SectionCard
          title="Platform Settings"
          subtitle="UI preview controls for workspace defaults and rollout flags"
          action={<SettingsIcon className="w-4 h-4 text-[#86868b]" aria-hidden="true" />}
          className="lg:col-span-6"
        >
          <form onSubmit={handleSave('Platform settings')} className="space-y-4">
            <div>
              <label htmlFor="adm-platform-name" className={LABEL_CLASS}>
                Application Display Name
              </label>
              <input
                id="adm-platform-name"
                type="text"
                value={platformName}
                onChange={(e) => setPlatformName(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label htmlFor="adm-default-currency" className={LABEL_CLASS}>
                Default Workspace Currency
              </label>
              <select
                id="adm-default-currency"
                value={defaultCurrency}
                onChange={(e) => setDefaultCurrency(e.target.value)}
                className={SELECT_CLASS}
              >
                <option value="INR">INR (₹)</option>
                <option value="USD">USD ($)</option>
                <option value="EUR">EUR (€)</option>
                <option value="AED">AED (د.إ)</option>
              </select>
            </div>

            <div className="space-y-2.5 pt-1">
              <label className="flex items-center justify-between gap-3 text-xs text-[#1d1d1f] cursor-pointer">
                <span>Allow public new account registrations</span>
                <input
                  type="checkbox"
                  checked={allowPublicSignups}
                  onChange={(e) => setAllowPublicSignups(e.target.checked)}
                  className="w-4 h-4 accent-[#0071e3] rounded cursor-pointer"
                />
              </label>
              <label className="flex items-center justify-between gap-3 text-xs text-[#1d1d1f] cursor-pointer">
                <span>Show scheduled maintenance notice banner</span>
                <input
                  type="checkbox"
                  checked={maintenanceBanner}
                  onChange={(e) => setMaintenanceBanner(e.target.checked)}
                  className="w-4 h-4 accent-[#0071e3] rounded cursor-pointer"
                />
              </label>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button type="submit" className={ACCENT_BUTTON_CLASS}>
                Save Platform Preview
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlatformName('OVELIS');
                  setMaintenanceBanner(false);
                  setAllowPublicSignups(true);
                  setDefaultCurrency('INR');
                  setSavedSection(null);
                }}
                className={SECONDARY_BUTTON_CLASS}
              >
                Reset
              </button>
            </div>
          </form>
        </SectionCard>

        {/* Admin Profile */}
        <SectionCard
          title="Admin Profile"
          subtitle="Verified Supabase administrator account and role binding"
          action={<User className="w-4 h-4 text-[#86868b]" aria-hidden="true" />}
          className="lg:col-span-6"
        >
          <form onSubmit={handleSave('Admin profile')} className="space-y-4">
            <div>
              <label htmlFor="adm-op-name" className={LABEL_CLASS}>
                Operator Name
              </label>
              <input
                id="adm-op-name"
                type="text"
                value={operatorName}
                onChange={(e) => setOperatorName(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label htmlFor="adm-op-email" className={LABEL_CLASS}>
                Verified Administrator Email
              </label>
              <input
                id="adm-op-email"
                type="email"
                value={operatorEmail}
                readOnly
                className={`${INPUT_CLASS} bg-[#f5f5f7] text-[#6e6e73] cursor-not-allowed`}
              />
            </div>

            <div>
              <label htmlFor="adm-op-tz" className={LABEL_CLASS}>
                Reporting Timezone
              </label>
              <select
                id="adm-op-tz"
                value={operatorTimezone}
                onChange={(e) => setOperatorTimezone(e.target.value)}
                className={SELECT_CLASS}
              >
                <option value="Asia/Kolkata">Asia/Kolkata (IST · UTC+05:30)</option>
                <option value="UTC">UTC</option>
                <option value="America/Los_Angeles">America/Los_Angeles</option>
              </select>
            </div>

            <div className="pt-1">
              <button type="submit" className={ACCENT_BUTTON_CLASS}>
                Update Profile Preview
              </button>
            </div>
          </form>
        </SectionCard>
      </div>

      {/* Notification Preferences */}
      <SectionCard
        title="Notification Preferences"
        subtitle="Configure operator alert channels and digest cadence (UI preview)"
        action={<Bell className="w-4 h-4 text-[#86868b]" aria-hidden="true" />}
      >
        <form onSubmit={handleSave('Notification preferences')} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <label className="rounded-xl border border-black/[0.08] p-3.5 flex items-start justify-between gap-3 cursor-pointer hover:bg-[#fbfbfd]">
              <div>
                <span className="block text-xs font-semibold text-[#1d1d1f]">
                  Critical AI &amp; Gateway Errors
                </span>
                <span className="block text-[11px] text-[#6e6e73] mt-0.5">
                  Alert on sustained 5xx or provider fallback threshold breaches.
                </span>
              </div>
              <input
                type="checkbox"
                checked={notifyCriticalErrors}
                onChange={(e) => setNotifyCriticalErrors(e.target.checked)}
                className="w-4 h-4 mt-0.5 accent-[#0071e3] rounded cursor-pointer shrink-0"
              />
            </label>

            <label className="rounded-xl border border-black/[0.08] p-3.5 flex items-start justify-between gap-3 cursor-pointer hover:bg-[#fbfbfd]">
              <div>
                <span className="block text-xs font-semibold text-[#1d1d1f]">
                  Urgent &amp; High Support Tickets
                </span>
                <span className="block text-[11px] text-[#6e6e73] mt-0.5">
                  Notify immediately when a user submits an urgent workspace issue.
                </span>
              </div>
              <input
                type="checkbox"
                checked={notifyHighPriorityTickets}
                onChange={(e) => setNotifyHighPriorityTickets(e.target.checked)}
                className="w-4 h-4 mt-0.5 accent-[#0071e3] rounded cursor-pointer shrink-0"
              />
            </label>

            <label className="rounded-xl border border-black/[0.08] p-3.5 flex items-start justify-between gap-3 cursor-pointer hover:bg-[#fbfbfd]">
              <div>
                <span className="block text-xs font-semibold text-[#1d1d1f]">
                  Security &amp; Auth Anomalies
                </span>
                <span className="block text-[11px] text-[#6e6e73] mt-0.5">
                  Surface repeated failed login bursts and token rejections.
                </span>
              </div>
              <input
                type="checkbox"
                checked={notifyAuthAnomalies}
                onChange={(e) => setNotifyAuthAnomalies(e.target.checked)}
                className="w-4 h-4 mt-0.5 accent-[#0071e3] rounded cursor-pointer shrink-0"
              />
            </label>

            <label className="rounded-xl border border-black/[0.08] p-3.5 flex items-start justify-between gap-3 cursor-pointer hover:bg-[#fbfbfd]">
              <div>
                <span className="block text-xs font-semibold text-[#1d1d1f]">
                  Daily Summary Digest
                </span>
                <span className="block text-[11px] text-[#6e6e73] mt-0.5">
                  Send daily signup, AI turn, and ticket rollup in IST morning hours.
                </span>
              </div>
              <input
                type="checkbox"
                checked={notifyDailyDigest}
                onChange={(e) => setNotifyDailyDigest(e.target.checked)}
                className="w-4 h-4 mt-0.5 accent-[#0071e3] rounded cursor-pointer shrink-0"
              />
            </label>
          </div>

          <button type="submit" className={ACCENT_BUTTON_CLASS}>
            Save Notification Preferences
          </button>
        </form>
      </SectionCard>
    </div>
  );
};
