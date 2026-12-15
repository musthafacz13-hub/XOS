import React, { useState, useEffect, useRef, useMemo, lazy, Suspense } from 'react';
import {
  Check,
  AlertCircle,
  Loader2,
  ChevronDown,
  X,
  ShieldCheck,
  Sun,
  Moon,
  RefreshCw
} from 'lucide-react';
import { useXOSData } from '../../hooks/useXOSData';
import { CURRENCIES, formatCurrency } from '../../utils/formatters';
import { isSalaryConfigured } from '../../utils/calculations';
import { CurrencyCode, DateFormat, WeekStartDay, SalaryConfig } from '../../types';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { PWAInstallButton } from '../common/PWAInstallButton';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useConnectivity } from '../../hooks/useOnlineStatus';
import { connectivityManager, OfflineReadOnlyError } from '../../services/connectivityManager';
import { repository, SettingsBundleSaveError, SettingsBundleSection } from '../../services/repository';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import {
  ABOUT_LEGAL_SUPPORT_ITEMS,
  AboutLegalSupportSection,
  SettingsInfoModalType
} from './AboutLegalSupportSection';
import { SettingsInfoModalContent } from './SettingsInfoModalContent';
import {
  INPUT_CLASS,
  LABEL_CLASS,
  Modal,
  MONO_INPUT_CLASS,
  PageHeader,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
  SELECT_CLASS,
  SUBTLE_BUTTON_CLASS
} from '../ui';

const PDFExportModal = lazy(() =>
  import('../modals/PDFExportModal').then(m => ({ default: m.PDFExportModal }))
);

const SETTINGS_SELECT_CLASS = `${SELECT_CLASS} pl-3.5 pr-9 appearance-none cursor-pointer`;

export const SettingsView: React.FC = () => {
  const data = useXOSData();
  const { user, signOut } = useAuth();
  const { theme, setTheme } = useTheme();
  const { isOffline } = useConnectivity();

  const resolvedProfileName =
    data.settings.profile.name || user?.user_metadata?.display_name || user?.user_metadata?.full_name || '';
  const resolvedCurrency = (data.settings.currency || 'INR') as CurrencyCode;
  const resolvedDateFormat = (data.settings.dateFormat || 'YYYY-MM-DD') as DateFormat;
  const resolvedWeekStartDay = (data.settings.weekStartDay || 'Monday') as WeekStartDay;
  const resolvedExpenseCategories = data.settings.customExpenseCategories || [];
  const resolvedIncomeSources = data.settings.customIncomeSources || [];
  const resolvedSalaryConfig = data.settings.salaryConfig;

  // Stable snapshot key so re-renders from local typing never overwrite unsaved user edits
  const settingsSnapshotKey = useMemo(
    () =>
      JSON.stringify({
        name: resolvedProfileName,
        currency: resolvedCurrency,
        dateFormat: resolvedDateFormat,
        weekStartDay: resolvedWeekStartDay,
        customExpenseCategories: resolvedExpenseCategories,
        customIncomeSources: resolvedIncomeSources,
        dailyBaseSalary: resolvedSalaryConfig.dailyBaseSalary,
        salaryCurrency: resolvedSalaryConfig.currency
      }),
    [
      resolvedProfileName,
      resolvedCurrency,
      resolvedDateFormat,
      resolvedWeekStartDay,
      resolvedExpenseCategories,
      resolvedIncomeSources,
      resolvedSalaryConfig.dailyBaseSalary,
      resolvedSalaryConfig.currency
    ]
  );

  // Form state
  const [profileName, setProfileName] = useState<string>(resolvedProfileName);
  const [currency, setCurrency] = useState<CurrencyCode>(resolvedCurrency);
  const [dateFormat, setDateFormat] = useState<DateFormat>(resolvedDateFormat);
  const [weekStartDay, setWeekStartDay] = useState<WeekStartDay>(resolvedWeekStartDay);

  // String numeric input prevents mid-typing snap-back and stays empty when unconfigured
  const [dailyBaseSalaryInput, setDailyBaseSalaryInput] = useState<string>(() =>
    typeof resolvedSalaryConfig.dailyBaseSalary === 'number' ? String(resolvedSalaryConfig.dailyBaseSalary) : ''
  );

  const [expenseCategories, setExpenseCategories] = useState<string[]>(resolvedExpenseCategories);
  const [newCatName, setNewCatName] = useState<string>('');
  const [catFeedback, setCatFeedback] = useState<string | null>(null);

  const [incomeSources, setIncomeSources] = useState<string[]>(resolvedIncomeSources);
  const [newIncName, setNewIncName] = useState<string>('');
  const [incFeedback, setIncFeedback] = useState<string | null>(null);

  // Save & section failure tracking
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const isSavingRef = useRef<boolean>(false);
  const [saveSuccessMessage, setSaveSuccessMessage] = useState<string | null>(null);
  const [saveErrorMessage, setSaveErrorMessage] = useState<string | null>(null);
  const failedSectionsRef = useRef<Set<SettingsBundleSection>>(new Set());
  const lastSyncedKeyRef = useRef<string>(settingsSnapshotKey);
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Modals & reset state
  const [isSignOutModalOpen, setIsSignOutModalOpen] = useState<boolean>(false);
  const [isResetModalOpen, setIsResetModalOpen] = useState<boolean>(false);
  const [isResetting, setIsResetting] = useState<boolean>(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const isResettingRef = useRef<boolean>(false);
  const [isPDFModalOpen, setIsPDFModalOpen] = useState<boolean>(false);
  const [hasOpenedPDFModal, setHasOpenedPDFModal] = useState<boolean>(false);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [activeInfoModal, setActiveInfoModal] = useState<SettingsInfoModalType | null>(null);
  const activeInfoMeta = useMemo(
    () => ABOUT_LEGAL_SUPPORT_ITEMS.find(item => item.id === activeInfoModal) ?? null,
    [activeInfoModal]
  );
  const { isInstallable, isInstalled, isIOS } = usePWAInstall();

  // Clear timers on unmount
  useEffect(() => {
    return () => {
      if (successTimerRef.current) clearTimeout(successTimerRef.current);
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    };
  }, []);

  // Sync local form state ONLY when underlying repository values actually change
  useEffect(() => {
    if (isSaving) return;
    if (settingsSnapshotKey === lastSyncedKeyRef.current) return;
    lastSyncedKeyRef.current = settingsSnapshotKey;

    if (!failedSectionsRef.current.has('profiles')) {
      setProfileName(resolvedProfileName);
    }
    if (!failedSectionsRef.current.has('user_settings')) {
      setCurrency(resolvedCurrency);
      setDateFormat(resolvedDateFormat);
      setWeekStartDay(resolvedWeekStartDay);
      setExpenseCategories(resolvedExpenseCategories);
      setIncomeSources(resolvedIncomeSources);
    }
    if (!failedSectionsRef.current.has('salary_configs')) {
      setDailyBaseSalaryInput(
        typeof resolvedSalaryConfig.dailyBaseSalary === 'number'
          ? String(resolvedSalaryConfig.dailyBaseSalary)
          : ''
      );
    }
  }, [
    isSaving,
    settingsSnapshotKey,
    resolvedProfileName,
    resolvedCurrency,
    resolvedDateFormat,
    resolvedWeekStartDay,
    resolvedExpenseCategories,
    resolvedIncomeSources,
    resolvedSalaryConfig.dailyBaseSalary
  ]);

  const parsedDailyBase = Number(dailyBaseSalaryInput.trim());
  const savedSalaryConfigured = isSalaryConfigured(resolvedSalaryConfig);

  const hasUnsavedChanges = useMemo(() => {
    const salaryChanged = savedSalaryConfigured
      ? dailyBaseSalaryInput.trim() === '' || parsedDailyBase !== resolvedSalaryConfig.dailyBaseSalary
      : dailyBaseSalaryInput.trim() !== '';

    return (
      profileName.trim() !== resolvedProfileName.trim() ||
      currency !== resolvedCurrency ||
      dateFormat !== resolvedDateFormat ||
      weekStartDay !== resolvedWeekStartDay ||
      salaryChanged ||
      JSON.stringify(expenseCategories) !== JSON.stringify(resolvedExpenseCategories) ||
      JSON.stringify(incomeSources) !== JSON.stringify(resolvedIncomeSources)
    );
  }, [
    profileName,
    resolvedProfileName,
    currency,
    resolvedCurrency,
    dateFormat,
    resolvedDateFormat,
    weekStartDay,
    resolvedWeekStartDay,
    savedSalaryConfigured,
    dailyBaseSalaryInput,
    parsedDailyBase,
    resolvedSalaryConfig.dailyBaseSalary,
    expenseCategories,
    resolvedExpenseCategories,
    incomeSources,
    resolvedIncomeSources
  ]);

  const settingsFetchErrors = data.fetchErrors.filter(
    e => e.table === 'user_settings' || e.table === 'profiles' || e.table === 'salary_configs'
  );
  const SETTINGS_TABLE_LABELS: Record<string, string> = {
    user_settings: 'Preferences',
    profiles: 'Profile',
    salary_configs: 'Salary Settings'
  };
  const connectionError =
    settingsFetchErrors.length > 0
      ? settingsFetchErrors
          .map(e => `${SETTINGS_TABLE_LABELS[e.table] || 'Settings'}: ${sanitizeDatabaseErrorMessage(e.message, 'Unable to load section.')}`)
          .join(' · ')
      : null;

  const currencySymbol = CURRENCIES[currency]?.symbol || '₹';

  const handleDiscardChanges = () => {
    failedSectionsRef.current.clear();
    setSaveErrorMessage(null);
    setSaveSuccessMessage(null);
    setCatFeedback(null);
    setIncFeedback(null);
    setProfileName(resolvedProfileName);
    setCurrency(resolvedCurrency);
    setDateFormat(resolvedDateFormat);
    setWeekStartDay(resolvedWeekStartDay);
    setDailyBaseSalaryInput(
      typeof resolvedSalaryConfig.dailyBaseSalary === 'number'
        ? String(resolvedSalaryConfig.dailyBaseSalary)
        : ''
    );
    setExpenseCategories(resolvedExpenseCategories);
    setIncomeSources(resolvedIncomeSources);
    setNewCatName('');
    setNewIncName('');
  };

  // Persist to user_settings, salary_configs, and profiles via repository
  const handleSaveSettings = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSavingRef.current || isSaving || isResetting) return;

    if (isOffline) {
      setSaveSuccessMessage(null);
      setSaveErrorMessage(new OfflineReadOnlyError().message);
      return;
    }

    setSaveSuccessMessage(null);
    setSaveErrorMessage(null);

    const hasDailySalaryInput = dailyBaseSalaryInput.trim() !== '';

    if (hasDailySalaryInput) {
      if (!Number.isFinite(parsedDailyBase) || parsedDailyBase < 0) {
        setSaveErrorMessage('Daily salary must be zero or a positive number.');
        return;
      }
    } else if (savedSalaryConfigured) {
      setSaveErrorMessage('Daily salary is required once configured.');
      return;
    }

    if (expenseCategories.length === 0) {
      setSaveErrorMessage('Keep at least one expense category.');
      return;
    }

    if (incomeSources.length === 0) {
      setSaveErrorMessage('Keep at least one income source.');
      return;
    }

    failedSectionsRef.current.clear();
    isSavingRef.current = true;
    setIsSaving(true);

    try {
      const nextSalaryConfig: SalaryConfig = hasDailySalaryInput
        ? {
            dailyBaseSalary: Number(parsedDailyBase.toFixed(2)),
            isConfigured: true,
            currency
          }
        : {
            dailyBaseSalary: undefined,
            isConfigured: false,
            currency
          };

      await data.persistSettingsBundle({
        displayName: profileName.trim(),
        currency,
        dateFormat,
        weekStartDay,
        customExpenseCategories: expenseCategories,
        customIncomeSources: incomeSources,
        widgets: data.settings.widgets,
        salaryConfig: nextSalaryConfig
      });

      failedSectionsRef.current.clear();
      setDailyBaseSalaryInput(
        typeof nextSalaryConfig.dailyBaseSalary === 'number'
          ? String(nextSalaryConfig.dailyBaseSalary)
          : ''
      );
      setSaveSuccessMessage('Settings saved');

      if (successTimerRef.current) clearTimeout(successTimerRef.current);
      successTimerRef.current = setTimeout(() => setSaveSuccessMessage(null), 3500);
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.error('Failed to save settings:', err);
      }
      if (err instanceof SettingsBundleSaveError) {
        failedSectionsRef.current = new Set(err.failedSections.map(f => f.section));
        setSaveErrorMessage(err.message);
      } else {
        failedSectionsRef.current = new Set(['user_settings', 'salary_configs', 'profiles']);
        setSaveErrorMessage(sanitizeDatabaseErrorMessage(err, 'Unable to save settings. Please try again.'));
      }
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  // Category helpers
  const handleAddCategory = () => {
    if (isOffline) return;
    const trimmed = newCatName.trim();
    if (!trimmed) return;
    if (trimmed.length > 60) {
      setCatFeedback('Category name must be 60 characters or fewer.');
      return;
    }
    if (expenseCategories.length >= 50) {
      setCatFeedback('Maximum of 50 expense categories reached.');
      return;
    }
    if (expenseCategories.some(c => c.toLowerCase() === trimmed.toLowerCase())) {
      setCatFeedback(`"${trimmed}" already exists.`);
      return;
    }
    setCatFeedback(null);
    setExpenseCategories(prev => [...prev, trimmed]);
    setNewCatName('');
  };

  const handleRemoveCategory = (cat: string) => {
    if (isOffline) return;
    if (expenseCategories.length <= 1) {
      setCatFeedback('At least one expense category is required.');
      return;
    }
    setCatFeedback(null);
    setExpenseCategories(prev => prev.filter(c => c !== cat));
  };

  const handleAddIncomeSource = () => {
    if (isOffline) return;
    const trimmed = newIncName.trim();
    if (!trimmed) return;
    if (trimmed.length > 60) {
      setIncFeedback('Income source name must be 60 characters or fewer.');
      return;
    }
    if (incomeSources.length >= 50) {
      setIncFeedback('Maximum of 50 income sources reached.');
      return;
    }
    if (incomeSources.some(s => s.toLowerCase() === trimmed.toLowerCase())) {
      setIncFeedback(`"${trimmed}" already exists.`);
      return;
    }
    setIncFeedback(null);
    setIncomeSources(prev => [...prev, trimmed]);
    setNewIncName('');
  };

  const handleRemoveIncomeSource = (src: string) => {
    if (isOffline) return;
    if (incomeSources.length <= 1) {
      setIncFeedback('At least one income source is required.');
      return;
    }
    setIncFeedback(null);
    setIncomeSources(prev => prev.filter(s => s !== src));
  };

  // Reset all app data via Supabase xos_reset_user_data() RPC
  const executeResetAccountData = async () => {
    if (isResettingRef.current || isResetting) return;
    if (isOffline) {
      setResetError(new OfflineReadOnlyError().message);
      return;
    }

    isResettingRef.current = true;
    setIsResetting(true);
    setResetError(null);

    try {
      await data.resetUserData();
      const postReset = repository.getSettings();
      const nextProfileName =
        postReset.profile.name || user?.user_metadata?.display_name || user?.user_metadata?.full_name || '';
      const nextSalary = postReset.salaryConfig;

      failedSectionsRef.current.clear();
      setProfileName(nextProfileName);
      setCurrency((postReset.currency || 'INR') as CurrencyCode);
      setDateFormat((postReset.dateFormat || 'YYYY-MM-DD') as DateFormat);
      setWeekStartDay((postReset.weekStartDay || 'Monday') as WeekStartDay);
      setExpenseCategories(postReset.customExpenseCategories || []);
      setIncomeSources(postReset.customIncomeSources || []);
      setDailyBaseSalaryInput(
        typeof nextSalary.dailyBaseSalary === 'number' ? String(nextSalary.dailyBaseSalary) : ''
      );
      lastSyncedKeyRef.current = JSON.stringify({
        name: nextProfileName,
        currency: postReset.currency || 'INR',
        dateFormat: postReset.dateFormat || 'YYYY-MM-DD',
        weekStartDay: postReset.weekStartDay || 'Monday',
        customExpenseCategories: postReset.customExpenseCategories || [],
        customIncomeSources: postReset.customIncomeSources || [],
        dailyBaseSalary: nextSalary.dailyBaseSalary,
        salaryCurrency: nextSalary.currency
      });

      setSaveErrorMessage(null);
      setSaveSuccessMessage(null);
      setCatFeedback(null);
      setIncFeedback(null);
      setNewCatName('');
      setNewIncName('');
      setIsResetModalOpen(false);
      setBannerMessage('All app data has been permanently reset and clean settings restored.');
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
      bannerTimerRef.current = setTimeout(() => setBannerMessage(null), 6000);
    } catch (err) {
      setResetError(sanitizeDatabaseErrorMessage(err, 'Failed to reset app data. Please try again.'));
    } finally {
      isResettingRef.current = false;
      setIsResetting(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto text-[#1d1d1f] space-y-6">
      <PageHeader
        title="Settings"
        description="Manage your account, preferences, daily salary, categories, and data."
        actions={
          <div className="flex items-center gap-3">
            {saveSuccessMessage && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1f7a4c]">
                <Check className="w-3.5 h-3.5 text-[#1f7a4c]" />
                <span>{saveSuccessMessage}</span>
              </span>
            )}
            {!saveSuccessMessage && hasUnsavedChanges && !saveErrorMessage && (
              <span className="text-xs text-[#6e6e73]">Unsaved changes</span>
            )}

            <button
              type="button"
              onClick={() => handleSaveSettings()}
              disabled={isOffline || isSaving || isResetting}
              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
              className={PRIMARY_BUTTON_CLASS}
            >
              {isSaving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <span>Save Settings</span>
              )}
            </button>
          </div>
        }
      />

      {isOffline && (
        <div
          role="status"
          className="p-3.5 rounded-xl bg-[#f5f5f7] border border-black/[0.08] text-[#6e6e73] text-xs sm:text-sm"
        >
          You are currently offline. You can view only — appearance, PDF export, and sign out remain available, while saving settings or resetting data requires an internet connection.
        </div>
      )}

      {/* Inline Feedback Banners */}
      {saveErrorMessage && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] text-xs sm:text-sm flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-[#c92a2a] mt-0.5 shrink-0" />
            <span>{saveErrorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSaveErrorMessage(null)}
            className="text-[#c92a2a] hover:text-[#991b1b] p-1 rounded-lg cursor-pointer shrink-0"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {bannerMessage && (
        <div
          role="status"
          className="p-3.5 rounded-xl bg-[#f5f5f7] border border-black/[0.08] text-[#1d1d1f] text-xs sm:text-sm flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5">
            <Check className="w-4 h-4 text-[#1f7a4c] shrink-0" />
            <span>{bannerMessage}</span>
          </div>
          <button
            onClick={() => setBannerMessage(null)}
            type="button"
            className="text-[#6e6e73] hover:text-[#1d1d1f] text-xs font-medium cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {connectionError && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-[#fefce8] border border-[#a16207]/20 text-[#854d0e] text-xs sm:text-sm flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertCircle className="w-4 h-4 text-[#a16207] mt-0.5 shrink-0" />
            <span>Some settings could not load from the server: {connectionError}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              void (async () => {
                const online = await connectivityManager.checkConnectivityNow();
                if (online) {
                  void data.retryFetchData();
                }
              })();
            }}
            className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 rounded-lg bg-white border border-[#a16207]/25 hover:bg-[#fef9c3] text-[#854d0e] text-xs font-semibold transition-colors cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry</span>
          </button>
        </div>
      )}

      <form onSubmit={handleSaveSettings} noValidate className="divide-y divide-black/[0.06]">
        {/* A. Account */}
        <section aria-labelledby="settings-account-heading" className="grid grid-cols-1 md:grid-cols-12 gap-5 md:gap-10 py-7 first:pt-2">
          <div className="md:col-span-4 space-y-1">
            <h3 id="settings-account-heading" className="text-[15px] font-semibold text-[#1d1d1f] tracking-[-0.01em]">
              Account
            </h3>
            <p className="text-xs text-[#6e6e73] leading-relaxed">
              Your sign-in email, display name, and session controls.
            </p>
          </div>

          <div className="md:col-span-8">
            <div className="rounded-2xl bg-white border border-black/[0.08] divide-y divide-black/[0.06]">
              <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Account Email */}
                <div>
                  <span className={LABEL_CLASS}>Account Email</span>
                  <div className="min-h-[44px] sm:min-h-[40px] px-3.5 flex items-center rounded-xl bg-[#f5f5f7] border border-black/[0.06] text-base sm:text-sm text-[#6e6e73] truncate">
                    {user?.email || 'Not signed in'}
                  </div>
                  <p className="text-xs text-[#6e6e73] mt-1.5">
                    Managed by your sign-in account.
                  </p>
                </div>

                {/* Display Name */}
                <div>
                  <label htmlFor="profile-name" className={LABEL_CLASS}>
                    Display Name
                  </label>
                  <input
                    id="profile-name"
                    type="text"
                    maxLength={80}
                    placeholder="Enter your name"
                    value={profileName}
                    disabled={isOffline}
                    onChange={(e) => setProfileName(e.target.value)}
                    className={INPUT_CLASS}
                  />
                  <p className="text-xs text-[#6e6e73] mt-1.5">
                    Shown on your dashboard and PDF reports.
                  </p>
                </div>
              </div>

              {/* Sign Out Row */}
              <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-[#1d1d1f]">Sign out</p>
                  <p className="text-xs text-[#6e6e73]">
                    End your current session on this device.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsSignOutModalOpen(true)}
                  className={`${SECONDARY_BUTTON_CLASS} self-start sm:self-auto`}
                >
                  Sign Out
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* B. Appearance */}
        <section aria-labelledby="settings-appearance-heading" className="grid grid-cols-1 md:grid-cols-12 gap-5 md:gap-10 py-7">
          <div className="md:col-span-4 space-y-1">
            <h3 id="settings-appearance-heading" className="text-[15px] font-semibold text-[#1d1d1f] tracking-[-0.01em]">
              Appearance
            </h3>
            <p className="text-xs text-[#6e6e73] leading-relaxed">
              Choose Light Mode or Dark Mode across your OVELIS workspace.
            </p>
          </div>

          <div className="md:col-span-8">
            <div className="rounded-2xl bg-white border border-black/[0.08] p-4 sm:p-5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="group" aria-label="Theme mode">
                <button
                  type="button"
                  onClick={() => setTheme('light')}
                  aria-pressed={theme === 'light'}
                  className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-left transition-all ${
                    theme === 'light'
                      ? 'bg-[#f5f5f7] border-[#0071e3] dark:border-[#2997ff] text-[#1d1d1f]'
                      : 'bg-white border-black/[0.08] text-[#6e6e73] hover:text-[#1d1d1f] hover:border-black/[0.14] dark:hover:border-white/20'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                      theme === 'light'
                        ? 'bg-[#0071e3] text-white'
                        : 'bg-[#f5f5f7] text-[#6e6e73]'
                    }`}>
                      <Sun className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#1d1d1f]">Light Mode</p>
                      <p className="text-xs text-[#6e6e73]">Clean bright surface</p>
                    </div>
                  </div>
                  {theme === 'light' && (
                    <Check className="w-4 h-4 text-[#0071e3] dark:text-[#2997ff] shrink-0" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setTheme('dark')}
                  aria-pressed={theme === 'dark'}
                  className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-left transition-all ${
                    theme === 'dark'
                      ? 'bg-[#f5f5f7] border-[#0071e3] dark:border-[#2997ff] text-[#1d1d1f]'
                      : 'bg-white border-black/[0.08] text-[#6e6e73] hover:text-[#1d1d1f] hover:border-black/[0.14] dark:hover:border-white/20'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                      theme === 'dark'
                        ? 'bg-[#0071e3] dark:bg-[#2997ff] text-white'
                        : 'bg-[#f5f5f7] text-[#6e6e73]'
                    }`}>
                      <Moon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#1d1d1f]">Dark Mode</p>
                      <p className="text-xs text-[#6e6e73]">Low-glare dark surface</p>
                    </div>
                  </div>
                  {theme === 'dark' && (
                    <Check className="w-4 h-4 text-[#0071e3] dark:text-[#2997ff] shrink-0" />
                  )}
                </button>
              </div>
              <p className="text-xs text-[#6e6e73]">
                Applies immediately across the entire app and is remembered on this device.
              </p>
            </div>
          </div>
        </section>

        {/* C. Preferences */}
        <section aria-labelledby="settings-preferences-heading" className="grid grid-cols-1 md:grid-cols-12 gap-5 md:gap-10 py-7">
          <div className="md:col-span-4 space-y-1">
            <h3 id="settings-preferences-heading" className="text-[15px] font-semibold text-[#1d1d1f] tracking-[-0.01em]">
              Preferences
            </h3>
            <p className="text-xs text-[#6e6e73] leading-relaxed">
              Regional formatting for currency, dates, and weekly calendars.
            </p>
          </div>

          <div className="md:col-span-8 grid grid-cols-1 sm:grid-cols-3 gap-4">

            {/* Primary Currency */}
            <div>
              <label htmlFor="currency-select" className={LABEL_CLASS}>
                Primary Currency
              </label>
              <div className="relative">
                <select
                  id="currency-select"
                  value={currency}
                  disabled={isOffline}
                  onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                  className={SETTINGS_SELECT_CLASS}
                >
                  {Object.entries(CURRENCIES).map(([code, info]) => (
                    <option key={code} value={code}>
                      {info.name} ({info.symbol})
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-[#86868b] pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
              </div>
              <p className="text-xs text-[#6e6e73] mt-1.5">
                Defaults to INR (₹).
              </p>
            </div>

            {/* Date Format */}
            <div>
              <label htmlFor="date-format-select" className={LABEL_CLASS}>
                Date Format
              </label>
              <div className="relative">
                <select
                  id="date-format-select"
                  value={dateFormat}
                  disabled={isOffline}
                  onChange={(e) => setDateFormat(e.target.value as DateFormat)}
                  className={SETTINGS_SELECT_CLASS}
                >
                  <option value="YYYY-MM-DD">YYYY-MM-DD</option>
                  <option value="DD/MM/YYYY">DD/MM/YYYY</option>
                  <option value="MM/DD/YYYY">MM/DD/YYYY</option>
                </select>
                <ChevronDown className="w-4 h-4 text-[#86868b] pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
              </div>
              <p className="text-xs text-[#6e6e73] mt-1.5">
                Used across logs and reports.
              </p>
            </div>

            {/* Week Starts On */}
            <div>
              <label htmlFor="week-start-select" className={LABEL_CLASS}>
                Week Starts On
              </label>
              <div className="relative">
                <select
                  id="week-start-select"
                  value={weekStartDay}
                  disabled={isOffline}
                  onChange={(e) => setWeekStartDay(e.target.value as WeekStartDay)}
                  className={SETTINGS_SELECT_CLASS}
                >
                  <option value="Monday">Monday</option>
                  <option value="Sunday">Sunday</option>
                </select>
                <ChevronDown className="w-4 h-4 text-[#86868b] pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
              </div>
              <p className="text-xs text-[#6e6e73] mt-1.5">
                Aligns the attendance calendar.
              </p>
            </div>
          </div>
        </section>

        {/* C. Finance Settings */}
        <section aria-labelledby="settings-salary-heading" className="grid grid-cols-1 md:grid-cols-12 gap-5 md:gap-10 py-7">
          <div className="md:col-span-4 space-y-1.5">
            <h3 id="settings-salary-heading" className="text-[15px] font-semibold text-[#1d1d1f] tracking-[-0.01em]">
              Finance Settings
            </h3>
            <p className="text-xs text-[#6e6e73] leading-relaxed">
              Set the daily salary amount used to calculate earnings from your attendance records.
            </p>
            {!savedSalaryConfigured && (
              <p className="text-xs font-medium text-[#86868b]">
                Not configured yet
              </p>
            )}
          </div>

          <div className="md:col-span-8 space-y-4">
            <div className="max-w-sm">
              <label htmlFor="daily-base-salary" className={LABEL_CLASS}>
                Daily Salary
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-medium text-[#86868b] pointer-events-none">
                  {currencySymbol}
                </span>
                <input
                  id="daily-base-salary"
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  placeholder="e.g. 600"
                  value={dailyBaseSalaryInput}
                  disabled={isOffline}
                  onChange={(e) => setDailyBaseSalaryInput(e.target.value)}
                  className={`${MONO_INPUT_CLASS} pl-8 placeholder:font-sans`}
                />
              </div>
              <p className="text-xs text-[#6e6e73] mt-1.5">
                Full Day earns 100%, Half Day earns 50%, and Absent or Holiday earns {formatCurrency(0, currency)}.
              </p>
            </div>

            {dailyBaseSalaryInput.trim() !== '' && Number.isFinite(parsedDailyBase) && parsedDailyBase >= 0 && (
              <div className="p-4 rounded-2xl bg-[#f5f5f7] grid grid-cols-3 gap-3 text-xs">
                <div>
                  <span className="block text-[#6e6e73]">Full Day (100%)</span>
                  <span className="mt-0.5 block font-mono font-semibold text-[#1d1d1f] tabular-nums">
                    {formatCurrency(parsedDailyBase, currency)}
                  </span>
                </div>
                <div className="border-l border-black/[0.06] pl-3">
                  <span className="block text-[#6e6e73]">Half Day (50%)</span>
                  <span className="mt-0.5 block font-mono font-semibold text-[#1d1d1f] tabular-nums">
                    {formatCurrency(parsedDailyBase * 0.5, currency)}
                  </span>
                </div>
                <div className="border-l border-black/[0.06] pl-3">
                  <span className="block text-[#6e6e73]">Absent / Holiday</span>
                  <span className="mt-0.5 block font-mono font-semibold text-[#6e6e73] tabular-nums">
                    {formatCurrency(0, currency)}
                  </span>
                </div>
              </div>
            )}

            <div className="p-4 rounded-2xl bg-white border border-black/[0.08] space-y-1 text-xs text-[#6e6e73]">
              <div className="flex items-center gap-1.5 font-semibold text-[#1d1d1f]">
                <ShieldCheck className="w-4 h-4 text-[#0071e3] shrink-0" />
                <span>Historical Record Protection</span>
              </div>
              <p className="leading-relaxed">
                Saved attendance records keep their own daily salary snapshot. Updating Daily Salary here only applies to new or newly updated entries.
              </p>
            </div>
          </div>
        </section>

        {/* D. Categories */}
        <section aria-labelledby="settings-categories-heading" className="grid grid-cols-1 md:grid-cols-12 gap-5 md:gap-10 py-7">
          <div className="md:col-span-4 space-y-1">
            <h3 id="settings-categories-heading" className="text-[15px] font-semibold text-[#1d1d1f] tracking-[-0.01em]">
              Categories
            </h3>
            <p className="text-xs text-[#6e6e73] leading-relaxed">
              Manage labels for expense tracking and income entries.
            </p>
          </div>

          <div className="md:col-span-8 space-y-6">
            {/* Expense Categories */}
            <div className="space-y-3">
              <div className="flex items-baseline justify-between">
                <label htmlFor="new-expense-category" className="text-xs font-medium text-[#6e6e73]">
                  Expense Categories
                </label>
                <span className="text-xs text-[#86868b] font-mono tabular-nums">
                  {expenseCategories.length}
                </span>
              </div>

              <div className="flex gap-2">
                <input
                  id="new-expense-category"
                  type="text"
                  maxLength={60}
                  placeholder="New expense category..."
                  value={newCatName}
                  disabled={isOffline}
                  onChange={(e) => {
                    setNewCatName(e.target.value);
                    if (catFeedback) setCatFeedback(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCategory();
                    }
                  }}
                  className={INPUT_CLASS}
                />
                <button
                  type="button"
                  onClick={handleAddCategory}
                  disabled={isOffline || !newCatName.trim()}
                  className={SUBTLE_BUTTON_CLASS}
                >
                  Add
                </button>
              </div>

              {catFeedback && (
                <p className="text-xs text-[#c92a2a]">{catFeedback}</p>
              )}

              <div className="rounded-xl border border-black/[0.08] bg-white divide-y divide-black/[0.06] sm:divide-y-0 sm:grid sm:grid-cols-2">
                {expenseCategories.map((cat) => (
                  <div
                    key={cat}
                    className="flex items-center justify-between gap-2 px-3.5 py-2 sm:border-b sm:border-black/[0.06] sm:odd:border-r text-xs text-[#1d1d1f]"
                  >
                    <span className="truncate font-medium">{cat}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveCategory(cat)}
                      disabled={isOffline || expenseCategories.length <= 1}
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[#86868b] hover:text-[#c92a2a] hover:bg-[#fef2f2] disabled:opacity-25 cursor-pointer disabled:cursor-not-allowed transition-colors shrink-0"
                      aria-label={`Remove expense category ${cat}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Income Sources */}
            <div className="space-y-3 pt-5 border-t border-black/[0.06]">
              <div className="flex items-baseline justify-between">
                <label htmlFor="new-income-source" className="text-xs font-medium text-[#6e6e73]">
                  Income Sources
                </label>
                <span className="text-xs text-[#86868b] font-mono tabular-nums">
                  {incomeSources.length}
                </span>
              </div>

              <div className="flex gap-2">
                <input
                  id="new-income-source"
                  type="text"
                  maxLength={60}
                  placeholder="New income source..."
                  value={newIncName}
                  disabled={isOffline}
                  onChange={(e) => {
                    setNewIncName(e.target.value);
                    if (incFeedback) setIncFeedback(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddIncomeSource();
                    }
                  }}
                  className={INPUT_CLASS}
                />
                <button
                  type="button"
                  onClick={handleAddIncomeSource}
                  disabled={isOffline || !newIncName.trim()}
                  className={SUBTLE_BUTTON_CLASS}
                >
                  Add
                </button>
              </div>

              {incFeedback && (
                <p className="text-xs text-[#c92a2a]">{incFeedback}</p>
              )}

              <div className="rounded-xl border border-black/[0.08] bg-white divide-y divide-black/[0.06] sm:divide-y-0 sm:grid sm:grid-cols-2">
                {incomeSources.map((src) => (
                  <div
                    key={src}
                    className="flex items-center justify-between gap-2 px-3.5 py-2 sm:border-b sm:border-black/[0.06] sm:odd:border-r text-xs text-[#1d1d1f]"
                  >
                    <span className="truncate font-medium">{src}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveIncomeSource(src)}
                      disabled={isOffline || incomeSources.length <= 1}
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[#86868b] hover:text-[#c92a2a] hover:bg-[#fef2f2] disabled:opacity-25 cursor-pointer disabled:cursor-not-allowed transition-colors shrink-0"
                      aria-label={`Remove income source ${src}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Bottom Form Save Actions */}
            {hasUnsavedChanges && (
              <div className="pt-4 border-t border-black/[0.06] flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={handleDiscardChanges}
                  disabled={isSaving || isResetting}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  Discard
                </button>
                <button
                  type="submit"
                  disabled={isOffline || isSaving || isResetting}
                  title={isOffline ? 'You are currently offline. You can view only.' : undefined}
                  className={PRIMARY_BUTTON_CLASS}
                >
                  {isSaving ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <span>Save Settings</span>
                  )}
                </button>
              </div>
            )}
          </div>
        </section>
      </form>

      {/* E. Data & Privacy */}
      <section aria-labelledby="settings-data-heading" className="grid grid-cols-1 md:grid-cols-12 gap-5 md:gap-10 py-7 border-t border-black/[0.06]">
        <div className="md:col-span-4 space-y-1">
          <h3 id="settings-data-heading" className="text-[15px] font-semibold text-[#1d1d1f] tracking-[-0.01em]">
            Data & Privacy
          </h3>
          <p className="text-xs text-[#6e6e73] leading-relaxed">
            Export your financial records or permanently reset your app data.
          </p>
        </div>

        <div className="md:col-span-8">
          <div className="border border-black/[0.08] rounded-2xl divide-y divide-black/[0.06] bg-white">
            {/* Install App Row */}
            {!isInstalled && (isInstallable || isIOS) && (
              <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <h4 className="text-sm font-medium text-[#1d1d1f]">
                    Install OVELIS on Device
                  </h4>
                  <p className="text-xs text-[#6e6e73] leading-relaxed max-w-md">
                    {isIOS
                      ? 'Add OVELIS to your iPhone Home Screen for a full-screen standalone app experience.'
                      : 'Install OVELIS for quick Home Screen launch and offline asset caching.'}
                  </p>
                </div>
                <PWAInstallButton variant="row" className="self-start sm:self-center" />
              </div>
            )}

            {/* Export PDF Report */}
            <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <h4 className="text-sm font-medium text-[#1d1d1f]">
                  Export PDF Report
                </h4>
                <p className="text-xs text-[#6e6e73] leading-relaxed max-w-md">
                  Download a formatted multi-page PDF statement covering your income, expenses, debt obligations, attendance, savings, and goals.
                </p>
              </div>
              <button
                onClick={() => {
                  setHasOpenedPDFModal(true);
                  setIsPDFModalOpen(true);
                }}
                type="button"
                className={`${SECONDARY_BUTTON_CLASS} self-start sm:self-center`}
              >
                Export PDF Report
              </button>
            </div>

            {/* Reset All App Data */}
            <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <h4 className="text-sm font-medium text-[#c92a2a]">
                  Reset All App Data
                </h4>
                <p className="text-xs text-[#6e6e73] leading-relaxed max-w-md">
                  Permanently deletes your signed-in OVELIS records (expenses, income, debts, attendance, goals, savings, notes, and payouts) and restores clean settings. Your account, profile, and active sign-in session are preserved.
                </p>
              </div>
              <button
                onClick={() => {
                  setResetError(null);
                  setIsResetModalOpen(true);
                }}
                disabled={isOffline || isResetting || isSaving}
                title={isOffline ? 'You are currently offline. You can view only.' : undefined}
                type="button"
                className="inline-flex items-center justify-center gap-2 min-h-[44px] sm:min-h-[40px] px-4 py-2 text-[13px] font-medium text-[#c92a2a] bg-white hover:bg-[#fef2f2] border border-[#c92a2a]/25 hover:border-[#c92a2a]/40 rounded-xl transition-colors whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c92a2a]/30"
              >
                {isResetting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Resetting...</span>
                  </>
                ) : (
                  <span>Reset All App Data</span>
                )}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* F. About, Legal & Support */}
      <AboutLegalSupportSection onSelect={setActiveInfoModal} />

      {/* Confirmation Dialog for Reset All App Data */}
      <ConfirmDialog
        isOpen={isResetModalOpen}
        title="Reset All App Data?"
        message="This will permanently delete all your OVELIS application data (expenses, income, debts, attendance, goals, savings, notes, and payouts) and restore clean settings. Your account, profile, and active sign-in session will remain preserved."
        confirmLabel="Reset All App Data"
        isDestructive={true}
        tone="danger"
        isLoading={isResetting}
        error={resetError}
        onConfirm={executeResetAccountData}
        onCancel={() => {
          if (!isResetting) {
            setResetError(null);
            setIsResetModalOpen(false);
          }
        }}
      />

      {/* Confirmation Dialog for Sign Out */}
      <ConfirmDialog
        isOpen={isSignOutModalOpen}
        title="Sign Out?"
        message="Are you sure you want to sign out of OVELIS on this device?"
        confirmLabel="Sign Out"
        isDestructive={false}
        onConfirm={() => {
          signOut();
          setIsSignOutModalOpen(false);
        }}
        onCancel={() => setIsSignOutModalOpen(false)}
      />

      {/* PDF Export Modal (lazy-loaded on demand) */}
      {hasOpenedPDFModal && (
        <Suspense fallback={null}>
          <PDFExportModal
            isOpen={isPDFModalOpen}
            onClose={() => setIsPDFModalOpen(false)}
            defaultPreset="all"
          />
        </Suspense>
      )}

      {/* About / Legal / FAQ Modal Dialog */}
      <Modal
        isOpen={Boolean(activeInfoModal)}
        onClose={() => setActiveInfoModal(null)}
        title={activeInfoMeta?.modalTitle ?? 'Frequently Asked Questions'}
        subtitle={activeInfoMeta?.modalSubtitle}
        maxWidth="xl"
        footer={
          <button
            onClick={() => setActiveInfoModal(null)}
            type="button"
            className={PRIMARY_BUTTON_CLASS}
          >
            Close
          </button>
        }
      >
        {activeInfoModal && <SettingsInfoModalContent modalType={activeInfoModal} />}
      </Modal>
    </div>
  );
};
