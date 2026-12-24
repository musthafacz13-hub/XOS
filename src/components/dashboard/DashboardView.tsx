import React, { useEffect, useMemo, useState } from 'react';
import {
  TrendingUp,
  TrendingDown,
  Target,
  Calendar,
  CalendarCheck,
  Plus,
  ArrowUpRight,
  ArrowDownLeft,
  AlertTriangle
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useConnectivity } from '../../hooks/useOnlineStatus';
import { useMonthlySuggestions } from '../../hooks/useMonthlySuggestions';
import { useXOSData } from '../../hooks/useXOSData';
import { DateRangeFilter, LiquidAccountKey } from '../../types';
import { shouldAutoOpenMonthlySuggestionsPopup } from '../../utils/monthlySuggestions';
import {
  buildDashboardRecentActivity,
  calculateAttendanceStats,
  calculateDebtSummary,
  calculateFinancialTotals,
  calculateMonthlySalarySummary,
  filterTransactionsByDateBounds,
  getSpendableAccountBalance,
  isSalaryConfigured,
  resolveDebtsWithRepayments,
  resolveGoalsWithSavings
} from '../../utils/calculations';
import { formatCurrency, formatHumanDate, getMonthString, getTodayString } from '../../utils/formatters';
import { formatDashboardPeriodLabel, normalizeDashboardPreset } from '../../utils/dateRangeFilter';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import { EmptyState } from '../common/EmptyState';
import { SectionErrorState, getSectionFetchError } from '../common/SectionErrorState';
import { XOSModuleIcon } from '../icons/XOSIcons';
import { DashboardDateFilterControl } from '../layout/DashboardDateFilterControl';
import { MonthlySuggestionsDashboardCard } from '../monthly-suggestions/MonthlySuggestionsDashboardCard';
import { MonthlySuggestionsManagerModal } from '../monthly-suggestions/MonthlySuggestionsManagerModal';
import { MonthlySuggestionsPopupModal } from '../monthly-suggestions/MonthlySuggestionsPopupModal';
import {
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  MetricCard,
  Modal,
  PRIMARY_BUTTON_CLASS,
  PageHeader,
  SECONDARY_BUTTON_CLASS,
  SELECT_CLASS,
  SectionCard,
  SUBTLE_BUTTON_CLASS
} from '../ui';

interface DashboardViewProps {
  onOpenQuickAction: (action?: 'expense' | 'income' | 'attendance' | 'goal' | 'savings') => void;
  onNavigateTab: (tab: any) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  onOpenQuickAction,
  onNavigateTab
}) => {
  const { user } = useAuth();
  const { isOffline } = useConnectivity();
  const data = useXOSData();
  const [dateFilter, setDateFilter] = useState<DateRangeFilter>({ preset: 'this_month' });
  const [isDateCustomizeOpen, setIsDateCustomizeOpen] = useState(false);
  const activePreset = normalizeDashboardPreset(dateFilter.preset);
  const periodLabel = formatDashboardPeriodLabel(dateFilter);
  const { fetchDashboardPeriodData, dashboardPeriod } = data;
  const periodRevision = dashboardPeriod.revision;
  const isSupabaseBackend = data.backendStatus.persistenceMode === 'supabase';
  const monthlySuggestions = useMonthlySuggestions();
  const [isMonthlyPopupOpen, setIsMonthlyPopupOpen] = useState(false);
  const [isMonthlyManagerOpen, setIsMonthlyManagerOpen] = useState(false);
  const [monthlyNotice, setMonthlyNotice] = useState<string | null>(null);
  const autoPromptAttemptedKeyRef = React.useRef<string | null>(null);
  const [isPayCardOpen, setIsPayCardOpen] = useState(false);
  const [payCardFromAccount, setPayCardFromAccount] = useState<LiquidAccountKey>('bank');
  const [payCardAmount, setPayCardAmount] = useState('');
  const [payCardDate, setPayCardDate] = useState(() => getTodayString());
  const [payCardNotes, setPayCardNotes] = useState('');
  const [payCardError, setPayCardError] = useState<string | null>(null);
  const [isPayingCard, setIsPayingCard] = useState(false);

  const addedSuggestionIdsForMonth = useMemo(
    () =>
      new Set(
        monthlySuggestions.addedItems.map(item => item.suggestion.id)
      ),
    [monthlySuggestions.addedItems]
  );

  useEffect(() => {
    setMonthlyNotice(null);
  }, [user?.id, monthlySuggestions.targetMonth]);

  useEffect(() => {
    const attemptKey = `${user?.id || 'local'}:${monthlySuggestions.targetMonth}`;
    if (autoPromptAttemptedKeyRef.current === attemptKey) {
      return;
    }

    const canAutoOpen = shouldAutoOpenMonthlySuggestionsPopup({
      isAuthenticated: isSupabaseBackend ? Boolean(user?.id) : true,
      isOffline,
      isReady: monthlySuggestions.isReady,
      isDashboardTab: true,
      targetMonth: monthlySuggestions.targetMonth,
      suggestions: monthlySuggestions.suggestions,
      logs: monthlySuggestions.logs,
      promptState: monthlySuggestions.currentPromptState
    });

    if (monthlySuggestions.isReady) {
      autoPromptAttemptedKeyRef.current = attemptKey;
      if (canAutoOpen) {
        setIsMonthlyPopupOpen(true);
      }
    }
  }, [
    isSupabaseBackend,
    user?.id,
    isOffline,
    monthlySuggestions.isReady,
    monthlySuggestions.targetMonth,
    monthlySuggestions.suggestions,
    monthlySuggestions.logs,
    monthlySuggestions.currentPromptState
  ]);

  useEffect(() => {
    if (isSupabaseBackend && !user?.id) {
      return;
    }
    void fetchDashboardPeriodData({
      preset: activePreset,
      startDate: dateFilter.startDate,
      endDate: dateFilter.endDate
    }).catch(() => {
      // Handled safely via repository dashboardPeriod.error state
    });
  }, [
    fetchDashboardPeriodData,
    activePreset,
    dateFilter.startDate,
    dateFilter.endDate,
    user?.id,
    periodRevision,
    isSupabaseBackend
  ]);

  const retriedOfflinePeriodKeyRef = React.useRef<string | null>(null);
  const currentPeriodKey = `${activePreset}:${dateFilter.startDate || ''}:${dateFilter.endDate || ''}`;

  useEffect(() => {
    if (!isOffline && !data.offlineCacheState.isServingOfflineCache) {
      retriedOfflinePeriodKeyRef.current = null;
      return;
    }
    if (isSupabaseBackend && !user?.id) {
      return;
    }
    if (
      dashboardPeriod.error &&
      retriedOfflinePeriodKeyRef.current !== currentPeriodKey
    ) {
      retriedOfflinePeriodKeyRef.current = currentPeriodKey;
      void fetchDashboardPeriodData({
        preset: activePreset,
        startDate: dateFilter.startDate,
        endDate: dateFilter.endDate
      }).catch(() => {
        // Handled safely via repository dashboardPeriod.error state
      });
    }
  }, [
    isOffline,
    data.offlineCacheState.isServingOfflineCache,
    dashboardPeriod.error,
    currentPeriodKey,
    fetchDashboardPeriodData,
    activePreset,
    dateFilter.startDate,
    dateFilter.endDate,
    user?.id,
    isSupabaseBackend
  ]);

  const periodDataMatchesActiveFilter = useMemo(() => {
    const pd = dashboardPeriod.data;
    if (!pd) return false;
    if (isSupabaseBackend && user?.id && pd.userId !== user.id) return false;
    if (pd.preset !== activePreset) return false;
    if (activePreset === 'custom') {
      return (
        pd.startDate === (dateFilter.startDate?.trim() || '') &&
        pd.endDate === (dateFilter.endDate?.trim() || '')
      );
    }
    return true;
  }, [
    dashboardPeriod.data,
    isSupabaseBackend,
    user?.id,
    activePreset,
    dateFilter.startDate,
    dateFilter.endDate
  ]);

  const isPeriodLoading = dashboardPeriod.loading;
  const periodError = dashboardPeriod.error;

  const filteredIncomes = useMemo(
    () => (periodDataMatchesActiveFilter ? dashboardPeriod.data!.incomes : []),
    [periodDataMatchesActiveFilter, dashboardPeriod.data]
  );

  const filteredExpenses = useMemo(
    () => (periodDataMatchesActiveFilter ? dashboardPeriod.data!.expenses : []),
    [periodDataMatchesActiveFilter, dashboardPeriod.data]
  );

  const archivedGoalSavingsIds = useMemo(
    () =>
      new Set(
        data.goals
          .filter(g => g.status === 'Archived' && g.savingsGoalId)
          .map(g => g.savingsGoalId as string)
      ),
    [data.goals]
  );

  const activeSavingsGoals = useMemo(
    () => data.savingsGoals.filter(sg => !sg.isArchived && !archivedGoalSavingsIds.has(sg.id)),
    [data.savingsGoals, archivedGoalSavingsIds]
  );

  const filteredSavingsTransactions = useMemo(() => {
    if (!periodDataMatchesActiveFilter || !dashboardPeriod.data) {
      return [];
    }
    return filterTransactionsByDateBounds(
      data.savingsTransactions,
      dashboardPeriod.data.startDate,
      dashboardPeriod.data.endDate
    );
  }, [periodDataMatchesActiveFilter, dashboardPeriod.data, data.savingsTransactions]);

  const filteredDebtRepayments = useMemo(() => {
    if (!periodDataMatchesActiveFilter || !dashboardPeriod.data) {
      return [];
    }
    return filterTransactionsByDateBounds(
      data.debtRepayments,
      dashboardPeriod.data.startDate,
      dashboardPeriod.data.endDate
    );
  }, [periodDataMatchesActiveFilter, dashboardPeriod.data, data.debtRepayments]);

  const filteredAccountTransfers = useMemo(() => {
    if (!periodDataMatchesActiveFilter || !dashboardPeriod.data) {
      return [];
    }
    return filterTransactionsByDateBounds(
      data.accountTransfers,
      dashboardPeriod.data.startDate,
      dashboardPeriod.data.endDate
    );
  }, [periodDataMatchesActiveFilter, dashboardPeriod.data, data.accountTransfers]);

  const financialTotals = useMemo(
    () =>
      calculateFinancialTotals(
        filteredIncomes,
        filteredExpenses,
        activeSavingsGoals,
        filteredSavingsTransactions,
        {
          debts: data.debts,
          debtRepayments: filteredDebtRepayments,
          accountTransfers: filteredAccountTransfers
        }
      ),
    [
      filteredIncomes,
      filteredExpenses,
      activeSavingsGoals,
      filteredSavingsTransactions,
      data.debts,
      filteredDebtRepayments,
      filteredAccountTransfers
    ]
  );

  const globalTotals = useMemo(
    () =>
      calculateFinancialTotals(
        data.incomes,
        data.expenses,
        activeSavingsGoals,
        data.savingsTransactions,
        {
          debts: data.debts,
          debtRepayments: data.debtRepayments,
          accountTransfers: data.accountTransfers
        }
      ),
    [
      data.incomes,
      data.expenses,
      activeSavingsGoals,
      data.savingsTransactions,
      data.debts,
      data.debtRepayments,
      data.accountTransfers
    ]
  );

  const currentMonthStr = getMonthString();

  const attendanceStats = useMemo(
    () => calculateAttendanceStats(data.attendance, currentMonthStr),
    [data.attendance, currentMonthStr]
  );

  const monthlySalarySummary = useMemo(
    () =>
      calculateMonthlySalarySummary(
        data.attendance,
        data.salaryPayouts,
        data.settings.salaryConfig,
        currentMonthStr
      ),
    [data.attendance, data.salaryPayouts, data.settings.salaryConfig, currentMonthStr]
  );

  const activeGoalItems = useMemo(
    () => resolveGoalsWithSavings(data.goals, data.savingsGoals).filter(item => item.isActive),
    [data.goals, data.savingsGoals]
  );

  const debtSummary = useMemo(
    () => calculateDebtSummary(data.debts, data.debtRepayments),
    [data.debts, data.debtRepayments]
  );

  const recentDebtActivity = useMemo(() => {
    const resolvedDebts = resolveDebtsWithRepayments(data.debts, data.debtRepayments);
    const debtById = new Map(resolvedDebts.map(item => [item.debt.id, item]));

    const txEvents = data.debtRepayments
      .map(rep => {
        const parent = debtById.get(rep.debtId);
        if (!parent || parent.debt.isArchived) return null;
        return {
          id: `tx:${rep.id}`,
          title:
            parent.debt.direction === 'receive'
              ? `Collected from ${parent.debt.personName}`
              : `Repaid ${parent.debt.personName}`,
          subtitle: `${formatHumanDate(rep.date)} · Remaining ${formatCurrency(parent.remainingBalance, data.settings.currency)}`,
          amount: rep.amount,
          direction: parent.debt.direction,
          sortDate: rep.date,
          createdAt: rep.createdAt || ''
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));

    const createdEvents = resolvedDebts
      .filter(item => !item.debt.isArchived)
      .map(item => ({
        id: `debt:${item.debt.id}`,
        title:
          item.debt.direction === 'receive'
            ? `${item.debt.personName} owes you`
            : `You owe ${item.debt.personName}`,
        subtitle: `${formatHumanDate(item.debt.date)} · ${item.status} · Remaining ${formatCurrency(item.remainingBalance, data.settings.currency)}`,
        amount: item.originalAmount,
        direction: item.debt.direction,
        sortDate: item.debt.date,
        createdAt: item.debt.createdAt || ''
      }));

    return [...txEvents, ...createdEvents]
      .sort((a, b) => {
        const d = (b.sortDate || '').localeCompare(a.sortDate || '');
        if (d !== 0) return d;
        return (b.createdAt || '').localeCompare(a.createdAt || '');
      })
      .slice(0, 4);
  }, [data.debts, data.debtRepayments, data.settings.currency]);

  const recentActivity = useMemo(
    () =>
      buildDashboardRecentActivity({
        expenses: data.expenses,
        incomes: data.incomes,
        savingsTransactions: data.savingsTransactions,
        savingsGoals: data.savingsGoals,
        goals: data.goals,
        debts: data.debts,
        debtRepayments: data.debtRepayments
      }),
    [data.expenses, data.incomes, data.savingsTransactions, data.savingsGoals, data.goals, data.debts, data.debtRepayments]
  );

  const displayName = data.settings.profile.name.trim();
  const salaryConfigured = isSalaryConfigured(data.settings.salaryConfig);
  const salaryUnset = !salaryConfigured && monthlySalarySummary.earnedSalary === 0;

  const periodUnavailable = Boolean(periodError && !periodDataMatchesActiveFilter);
  const globalCashError = getSectionFetchError(data.fetchErrors, [
    'incomes',
    'expenses',
    'savings_goals',
    'savings_transactions',
    'debts',
    'debt_repayments'
  ]);
  const globalCashUnavailable = Boolean(
    globalCashError &&
      data.incomes.length === 0 &&
      data.expenses.length === 0 &&
      data.savingsGoals.length === 0 &&
      data.debts.length === 0
  );
  const savingsReservesError = getSectionFetchError(data.fetchErrors, ['savings_goals', 'goals']);
  const savingsReservesUnavailable = Boolean(
    savingsReservesError && data.savingsGoals.length === 0 && data.goals.length === 0
  );
  const workLoadError = getSectionFetchError(data.fetchErrors, [
    'attendance_records',
    'salary_payouts',
    'salary_configs'
  ]);
  const salarySummaryUnavailable = Boolean(
    workLoadError && data.attendance.length === 0 && data.salaryPayouts.length === 0
  );
  const debtLoadError = getSectionFetchError(data.fetchErrors, ['debts', 'debt_repayments']);
  const goalsLoadError = getSectionFetchError(data.fetchErrors, ['goals', 'savings_goals']);
  const activityLoadError = getSectionFetchError(data.fetchErrors, [
    'expenses',
    'incomes',
    'savings_transactions',
    'debts',
    'debt_repayments'
  ]);

  const handleRetryOverview = async () => {
    await Promise.all([
      data.retryFetchData(),
      fetchDashboardPeriodData(
        {
          preset: activePreset,
          startDate: dateFilter.startDate,
          endDate: dateFilter.endDate
        },
        { forceRefresh: true }
      ).catch(() => {})
    ]);
  };

  const openPayCardModal = () => {
    const due = globalTotals.accountBalances.creditCardOutstanding;
    setPayCardFromAccount('bank');
    setPayCardAmount(due > 0 ? due.toFixed(2) : '');
    setPayCardDate(getTodayString());
    setPayCardNotes('');
    setPayCardError(null);
    setIsPayCardOpen(true);
  };

  const handlePayCardSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isPayingCard) return;
    setPayCardError(null);

    if (isOffline) {
      setPayCardError('You are currently offline. You can view only.');
      return;
    }

    const parsedAmount = Number(payCardAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setPayCardError('Please enter a valid payment amount greater than zero.');
      return;
    }

    const due = globalTotals.accountBalances.creditCardOutstanding;
    if (parsedAmount > due + 1e-9) {
      setPayCardError(
        `Payment exceeds the outstanding Credit Card balance (${formatCurrency(due, data.settings.currency)}).`
      );
      return;
    }

    const roundedPayment = Math.round(parsedAmount * 100) / 100;
    const spendable = getSpendableAccountBalance(globalTotals.accountBalances, payCardFromAccount);
    if (Math.round(roundedPayment * 100) > Math.round(spendable * 100)) {
      const accountLabel =
        payCardFromAccount === 'bank'
          ? 'Bank'
          : payCardFromAccount === 'cash'
            ? 'Cash'
            : 'Digital Wallet';
      setPayCardError(
        `Insufficient ${accountLabel} balance (${formatCurrency(spendable, data.settings.currency)} available).`
      );
      return;
    }

    if (!payCardDate.trim()) {
      setPayCardError('Please select a payment date.');
      return;
    }

    setIsPayingCard(true);
    try {
      await data.recordCreditCardRepayment({
        fromAccount: payCardFromAccount,
        amount: Math.round(parsedAmount * 100) / 100,
        date: payCardDate.trim(),
        notes: payCardNotes.trim() || 'Credit card repayment'
      });
      setIsPayCardOpen(false);
    } catch (err) {
      setPayCardError(sanitizeDatabaseErrorMessage(err));
    } finally {
      setIsPayingCard(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={displayName ? `Welcome, ${displayName}` : 'Overview'}
        description="Your finances, daily work schedule, and savings goals in one place."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => onOpenQuickAction('expense')}
              type="button"
              disabled={isOffline}
              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
              className={`${SUBTLE_BUTTON_CLASS} disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              <Plus className="w-3.5 h-3.5 text-[#6e6e73]" />
              <span>Expense</span>
            </button>
            <button
              onClick={() => onOpenQuickAction('income')}
              type="button"
              disabled={isOffline}
              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
              className={`${SUBTLE_BUTTON_CLASS} disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              <Plus className="w-3.5 h-3.5 text-[#1f7a4c]" />
              <span>Income</span>
            </button>
            <button
              onClick={() => onOpenQuickAction('attendance')}
              type="button"
              disabled={isOffline}
              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
              className={`${SUBTLE_BUTTON_CLASS} disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              <CalendarCheck className="w-3.5 h-3.5 text-[#0071e3]" />
              <span>Attendance</span>
            </button>
          </div>
        }
      />

      {/* Home Period Filter Control */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <DashboardDateFilterControl
          dateFilter={dateFilter}
          setDateFilter={setDateFilter}
          isCustomizeOpen={isDateCustomizeOpen}
          setIsCustomizeOpen={setIsDateCustomizeOpen}
          popoverAlign="left"
        />
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6e6e73]">
          <Calendar className="w-3.5 h-3.5 text-[#86868b] shrink-0" />
          <span>{periodLabel}</span>
        </span>
      </div>

      {/* Architectural Financial Stage */}
      <section aria-label="Financial Overview" className="rounded-3xl bg-[#f5f5f7] p-4 sm:p-5">
        {activePreset === 'custom' && (
          <div className="mb-3 px-1 flex flex-wrap items-center justify-between gap-2 text-xs text-[#6e6e73]">
            <span>
              Showing <span className="font-medium text-[#1d1d1f]">{periodLabel}</span>
            </span>
            <button
              type="button"
              onClick={() => setIsDateCustomizeOpen(true)}
              className="font-medium text-[#0071e3] hover:text-[#0077ed] hover:underline cursor-pointer"
            >
              Edit dates
            </button>
          </div>
        )}
        {(periodError || globalCashError) && (
          <SectionErrorState
            variant="banner"
            title={periodError ? 'Could not load period totals' : 'Some financial data failed to refresh'}
            message={periodError || globalCashError!}
            onRetry={handleRetryOverview}
            className="mb-3"
          />
        )}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          {/* Focal Liquid Balance & Total Outflow Anchor */}
          <div className="lg:col-span-4 flex flex-col gap-3">
            <div className="flex-1 rounded-2xl bg-white border border-black/[0.06] p-5 sm:p-6 flex flex-col justify-between gap-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#6e6e73]">Available Money</span>
                <span className="text-[#0071e3]">
                  <XOSModuleIcon name="dashboard" isActive size={16} />
                </span>
              </div>
              <div>
                <div className="text-[28px] sm:text-[32px] font-semibold font-mono tabular-nums tracking-[-0.03em] text-[#1d1d1f] leading-tight">
                  {globalCashUnavailable
                    ? '—'
                    : formatCurrency(globalTotals.availableBalance, data.settings.currency)}
                </div>
                <p className="mt-1.5 text-xs text-[#86868b]">
                  {globalCashUnavailable
                    ? 'Unable to load liquid cash balance'
                    : globalTotals.savingsReserveShortfall > 0
                      ? `No spendable balance (${formatCurrency(globalTotals.savingsReserveShortfall, data.settings.currency)} reserve shortfall)`
                      : globalTotals.netSavingsTransfer > 0
                        ? 'Spendable liquid balance after Goals & Savings reserves'
                        : 'Total liquid cash balance across accounts'}
                </p>
              </div>
            </div>

            <div
              aria-busy={isPeriodLoading}
              className="rounded-2xl bg-white border border-black/[0.06] p-5 flex flex-col justify-between gap-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#6e6e73]">Total Outflow</span>
                <span className="text-[11px] text-[#86868b] truncate">{periodLabel}</span>
              </div>
              <div
                className={`text-[22px] font-semibold font-mono tabular-nums tracking-[-0.02em] text-[#1d1d1f] transition-opacity ${
                  isPeriodLoading ? 'opacity-60' : 'opacity-100'
                }`}
              >
                {isPeriodLoading && !periodDataMatchesActiveFilter ? (
                  <span className="text-base font-medium text-[#6e6e73] font-sans">Loading...</span>
                ) : periodUnavailable ? (
                  '—'
                ) : (
                  formatCurrency(financialTotals.totalOutflow, data.settings.currency)
                )}
              </div>
              <span className="text-xs text-[#86868b] font-mono tabular-nums">
                {periodUnavailable
                  ? 'Unable to load outflow for this period'
                  : financialTotals.goalAllocations > 0 ||
                      financialTotals.debtRepaymentOutflow > 0 ||
                      financialTotals.creditCardRepaymentOutflow > 0 ||
                      financialTotals.creditCardExpenses > 0 ||
                      financialTotals.creditPurchaseExpenses > 0
                    ? [
                        `Cash expenses ${formatCurrency(financialTotals.cashExpenses, data.settings.currency)}`,
                        financialTotals.goalAllocations > 0
                          ? `Goal allocations ${formatCurrency(financialTotals.goalAllocations, data.settings.currency)}`
                          : null,
                        financialTotals.debtRepaymentOutflow > 0
                          ? `Debt repayments ${formatCurrency(financialTotals.debtRepaymentOutflow, data.settings.currency)}`
                          : null,
                        financialTotals.creditCardRepaymentOutflow > 0
                          ? `Card repayments ${formatCurrency(financialTotals.creditCardRepaymentOutflow, data.settings.currency)}`
                          : null
                      ]
                        .filter(Boolean)
                        .join(' + ') +
                      (financialTotals.creditCardExpenses > 0
                        ? ` · ${formatCurrency(financialTotals.creditCardExpenses, data.settings.currency)} on credit`
                        : '')
                    : `Expenses + Goal allocations · ${periodLabel}`}
              </span>
            </div>
          </div>

          {/* Unified 4-Cell Financial Ledger Rail */}
          <div className="lg:col-span-8 rounded-2xl bg-white border border-black/[0.06] grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:grid-rows-2 overflow-hidden">
            <div
              aria-busy={isPeriodLoading}
              className="p-5 sm:border-b sm:border-r border-black/[0.06] flex flex-col justify-between gap-1.5"
            >
              <span className="text-xs font-medium text-[#6e6e73]">Income Summary</span>
              <div
                className={`text-[22px] font-semibold font-mono tabular-nums tracking-[-0.02em] text-[#1f7a4c] transition-opacity ${
                  isPeriodLoading ? 'opacity-60' : 'opacity-100'
                }`}
              >
                {isPeriodLoading && !periodDataMatchesActiveFilter ? (
                  <span className="text-base font-medium text-[#6e6e73] font-sans">Loading...</span>
                ) : periodUnavailable ? (
                  '—'
                ) : (
                  formatCurrency(financialTotals.totalIncome, data.settings.currency)
                )}
              </div>
              <span className="text-xs text-[#86868b]">
                {periodUnavailable
                  ? 'Unable to load income summary'
                  : `${filteredIncomes.length} ${filteredIncomes.length === 1 ? 'entry' : 'entries'} · ${periodLabel}`}
              </span>
            </div>

            <div
              aria-busy={isPeriodLoading}
              className="p-5 sm:border-b border-black/[0.06] flex flex-col justify-between gap-1.5"
            >
              <span className="text-xs font-medium text-[#6e6e73]">Expense Summary</span>
              <div
                className={`text-[22px] font-semibold font-mono tabular-nums tracking-[-0.02em] text-[#1d1d1f] transition-opacity ${
                  isPeriodLoading ? 'opacity-60' : 'opacity-100'
                }`}
              >
                {isPeriodLoading && !periodDataMatchesActiveFilter ? (
                  <span className="text-base font-medium text-[#6e6e73] font-sans">Loading...</span>
                ) : periodUnavailable ? (
                  '—'
                ) : (
                  formatCurrency(financialTotals.totalExpenses, data.settings.currency)
                )}
              </div>
              <span className="text-xs text-[#86868b]">
                {periodUnavailable
                  ? 'Unable to load expense summary'
                  : `${filteredExpenses.length} ${filteredExpenses.length === 1 ? 'transaction' : 'transactions'} · ${periodLabel}`}
              </span>
            </div>

            <div className="p-5 sm:border-r border-black/[0.06] flex flex-col justify-between gap-1.5">
              <span className="text-xs font-medium text-[#6e6e73]">Earned Salary ({currentMonthStr})</span>
              <div className="text-[22px] font-semibold font-mono tabular-nums tracking-[-0.02em] text-[#1d1d1f]">
                {salarySummaryUnavailable ? (
                  '—'
                ) : salaryUnset ? (
                  <span className="text-base font-medium text-[#6e6e73] font-sans">Not configured</span>
                ) : (
                  formatCurrency(monthlySalarySummary.earnedSalary, data.settings.currency)
                )}
              </div>
              <div className="text-xs text-[#86868b]">
                {salarySummaryUnavailable ? (
                  <span>Unable to load salary summary</span>
                ) : salaryUnset ? (
                  <button
                    type="button"
                    onClick={() => onNavigateTab('settings')}
                    className="text-[#0071e3] hover:text-[#0077ed] hover:underline font-medium cursor-pointer"
                  >
                    Set daily salary →
                  </button>
                ) : (
                  <span className="font-mono tabular-nums">
                    {monthlySalarySummary.fullDays} Full · {monthlySalarySummary.halfDays} Half Day
                  </span>
                )}
              </div>
            </div>

            <div className="p-5 flex flex-col justify-between gap-1.5">
              <span className="text-xs font-medium text-[#6e6e73]">Savings Reserves</span>
              <div className="text-[22px] font-semibold font-mono tabular-nums tracking-[-0.02em] text-[#0071e3]">
                {savingsReservesUnavailable
                  ? '—'
                  : formatCurrency(globalTotals.currentSavingsBalance, data.settings.currency)}
              </div>
              <span className="text-xs text-[#86868b] font-mono tabular-nums">
                {savingsReservesUnavailable
                  ? 'Unable to load savings reserves'
                  : `${activeSavingsGoals.length} active ${activeSavingsGoals.length === 1 ? 'fund' : 'funds'} · ${activeGoalItems.length} ${activeGoalItems.length === 1 ? 'goal' : 'goals'}`}
              </span>
            </div>
          </div>
        </div>

        {/* Account Balances Strip */}
        <div
          aria-label="Account Balances"
          className="mt-4 rounded-2xl bg-white border border-black/[0.06] grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-black/[0.06] overflow-hidden"
        >
          <div className="p-4 flex flex-col justify-between gap-1 border-r border-black/[0.06] lg:border-r-0">
            <span className="text-xs font-medium text-[#6e6e73]">Cash</span>
            <div className="text-[16px] font-semibold font-mono tabular-nums tracking-[-0.01em] text-[#1d1d1f]">
              {globalCashUnavailable
                ? '—'
                : formatCurrency(globalTotals.accountBalances.cash, data.settings.currency)}
            </div>
          </div>

          <div className="p-4 flex flex-col justify-between gap-1">
            <span className="text-xs font-medium text-[#6e6e73]">Bank</span>
            <div className="text-[16px] font-semibold font-mono tabular-nums tracking-[-0.01em] text-[#1d1d1f]">
              {globalCashUnavailable
                ? '—'
                : formatCurrency(globalTotals.accountBalances.bank, data.settings.currency)}
            </div>
          </div>

          <div className="p-4 flex flex-col justify-between gap-1 border-r border-black/[0.06] lg:border-r-0">
            <span className="text-xs font-medium text-[#6e6e73]">Digital Wallet</span>
            <div className="text-[16px] font-semibold font-mono tabular-nums tracking-[-0.01em] text-[#1d1d1f]">
              {globalCashUnavailable
                ? '—'
                : formatCurrency(globalTotals.accountBalances.digitalWallet, data.settings.currency)}
            </div>
          </div>

          <div className="p-4 flex items-center justify-between gap-3">
            <div className="flex flex-col justify-between gap-1 min-w-0">
              <span className="text-xs font-medium text-[#6e6e73]">Credit Card Due</span>
              <div
                className={`text-[16px] font-semibold font-mono tabular-nums tracking-[-0.01em] ${
                  !globalCashUnavailable && globalTotals.accountBalances.creditCardOutstanding > 0
                    ? 'text-[#a16207]'
                    : 'text-[#1d1d1f]'
                }`}
              >
                {globalCashUnavailable
                  ? '—'
                  : formatCurrency(globalTotals.accountBalances.creditCardOutstanding, data.settings.currency)}
              </div>
            </div>
            <button
              type="button"
              onClick={openPayCardModal}
              disabled={isOffline || globalCashUnavailable || globalTotals.accountBalances.creditCardOutstanding <= 0}
              title={
                isOffline
                  ? 'You are currently offline. You can view only.'
                  : globalTotals.accountBalances.creditCardOutstanding <= 0
                    ? 'No outstanding Credit Card balance'
                    : 'Pay Credit Card balance'
              }
              className={`${SUBTLE_BUTTON_CLASS} shrink-0 text-xs px-2.5 py-1.5 disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              Pay Card
            </button>
          </div>
        </div>

        {!globalCashUnavailable && globalTotals.hasNegativeAccountBalances && (() => {
          const deficits: string[] = [];
          if (globalTotals.accountBalances.accountDeficits.cash > 0) {
            deficits.push(
              `Cash (${formatCurrency(globalTotals.accountBalances.rawCash, data.settings.currency)}, deficit ${formatCurrency(globalTotals.accountBalances.accountDeficits.cash, data.settings.currency)})`
            );
          }
          if (globalTotals.accountBalances.accountDeficits.bank > 0) {
            deficits.push(
              `Bank (${formatCurrency(globalTotals.accountBalances.rawBank, data.settings.currency)}, deficit ${formatCurrency(globalTotals.accountBalances.accountDeficits.bank, data.settings.currency)})`
            );
          }
          if (globalTotals.accountBalances.accountDeficits.digitalWallet > 0) {
            deficits.push(
              `Digital Wallet (${formatCurrency(globalTotals.accountBalances.rawDigitalWallet, data.settings.currency)}, deficit ${formatCurrency(globalTotals.accountBalances.accountDeficits.digitalWallet, data.settings.currency)})`
            );
          }
          const missingItems: string[] = [];
          if (data.schemaDiagnostics?.missingIncomePaymentMethod) {
            missingItems.push('public.incomes.payment_method');
          }
          if (data.schemaDiagnostics?.missingAccountTransfers) {
            missingItems.push('public.account_transfers');
          }
          return (
            <div
              role="status"
              className="mt-3 rounded-2xl border border-[#a16207]/25 bg-[#fefce8] px-4 py-3 flex items-start gap-2.5 text-xs text-[#854d0e]"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#a16207]" />
              <div className="space-y-1">
                <p className="font-semibold text-[#713f12]">Historical Ledger Deficit Detected</p>
                <p className="leading-relaxed">
                  Historical transactions exceed recorded inflows in {deficits.join(', ')}. Negative balances are
                  shown as {formatCurrency(0, data.settings.currency)} without modifying historical records. Because
                  the {formatCurrency(globalTotals.accountBalances.accountDeficits.total, data.settings.currency)}{' '}
                  deficit is clamped to {formatCurrency(0, data.settings.currency)} rather than deducted from positive
                  accounts, Available Money is higher than Income minus Total Outflow by that amount.
                  {globalTotals.accountBalances.unattributedSavingsReserve > 0
                    ? ` ${formatCurrency(globalTotals.accountBalances.unattributedSavingsReserve, data.settings.currency)} in historical Savings Reserves has no recorded funding account and is deducted from Available Money.`
                    : ''}
                </p>
                {missingItems.length > 0 && (
                  <p className="leading-relaxed font-medium text-[#713f12]">
                    Possible cause: This database is missing {missingItems.join(' and ')} (migration
                    20261222_payment_method_accounting.sql). Non-cash inflows may be unassigned and counted under Cash
                    until that migration is applied.
                  </p>
                )}
              </div>
            </div>
          );
        })()}
      </section>

      {/* Monthly Suggested Expenses Plan */}
      <MonthlySuggestionsDashboardCard
        monthLabel={monthlySuggestions.calendar.monthLabel}
        currency={data.settings.currency}
        cycleItems={monthlySuggestions.cycleItems}
        totalSavedCount={monthlySuggestions.suggestions.length}
        loading={monthlySuggestions.loading}
        notice={monthlyNotice}
        onOpenPopup={() => {
          setMonthlyNotice(null);
          setIsMonthlyPopupOpen(true);
        }}
        onOpenManager={() => setIsMonthlyManagerOpen(true)}
      />

      {/* Work & Monthly Salary Overview */}
      <SectionCard
        title="Work & Monthly Salary"
        subtitle={`Summary for ${currentMonthStr}`}
        action={
          <button
            onClick={() => onNavigateTab('attendance')}
            type="button"
            className="text-xs font-medium text-[#0071e3] hover:text-[#0077ed] hover:underline cursor-pointer"
          >
            Calendar →
          </button>
        }
      >
        {workLoadError && attendanceStats.totalRecorded === 0 ? (
          <SectionErrorState
            variant="compact"
            title="Could not load attendance"
            message={workLoadError}
            onRetry={data.retryFetchData}
          />
        ) : (
          <div className="space-y-3">
            {workLoadError && (
              <SectionErrorState
                variant="banner"
                title="Could not refresh attendance"
                message={workLoadError}
                onRetry={data.retryFetchData}
              />
            )}
            {attendanceStats.totalRecorded === 0 ? (
              <div className="py-6 text-center space-y-3">
                <p className="text-sm text-[#6e6e73]">
                  No attendance recorded yet for this month.
                </p>
                <button
                  onClick={() => onOpenQuickAction('attendance')}
                  type="button"
                  disabled={isOffline}
                  title={isOffline ? 'You are currently offline. You can view only.' : undefined}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 rounded-full bg-[#1d1d1f] text-white text-xs font-medium hover:bg-black transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Log Today&apos;s Work</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <MetricCard
                  variant="subtle"
                  label="Full Days"
                  value={attendanceStats.fullDays}
                  sublabel={`${attendanceStats.halfDays} Half Day${attendanceStats.halfDays === 1 ? '' : 's'} · ${attendanceStats.presentDays} Present`}
                />

                <MetricCard
                  variant="subtle"
                  label="Absent & Holidays"
                  value={attendanceStats.absentDays + attendanceStats.holidayDays + attendanceStats.leaveDays}
                  sublabel={
                    salaryConfigured
                      ? `${attendanceStats.absentDays} Absent · ${attendanceStats.holidayDays} Holiday · Daily ${formatCurrency(data.settings.salaryConfig.dailyBaseSalary ?? 0, data.settings.currency)}`
                      : `${attendanceStats.absentDays} Absent · ${attendanceStats.holidayDays} Holiday · Daily salary unset`
                  }
                />

                <MetricCard
                  variant="subtle"
                  label={`Earned Salary (${currentMonthStr})`}
                  value={formatCurrency(monthlySalarySummary.earnedSalary, data.settings.currency)}
                  sublabel={
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono tabular-nums">
                        {salaryConfigured
                          ? `Daily: ${formatCurrency(data.settings.salaryConfig.dailyBaseSalary ?? 0, data.settings.currency)}`
                          : 'Set in Finance Settings'}
                      </span>
                      <button
                        onClick={() => onNavigateTab('salary')}
                        type="button"
                        className="font-medium text-[#0071e3] hover:text-[#0077ed] hover:underline cursor-pointer shrink-0"
                      >
                        Salary →
                      </button>
                    </div>
                  }
                />
              </div>
            )}
          </div>
        )}
      </SectionCard>

      {/* Debt & Obligations Summary */}
      <SectionCard
        title="Debt & Obligations"
        subtitle="Money to receive and money to pay tracked separately from cash totals"
        action={
          <button
            onClick={() => onNavigateTab('debt')}
            type="button"
            className="text-xs font-medium text-[#0071e3] hover:text-[#0077ed] hover:underline cursor-pointer"
          >
            Manage Debt →
          </button>
        }
      >
        {debtLoadError && data.debts.length === 0 && data.debtRepayments.length === 0 ? (
          <SectionErrorState
            variant="compact"
            title="Could not load debt summary"
            message={debtLoadError}
            onRetry={data.retryFetchData}
          />
        ) : (
          <div className="space-y-4">
            {debtLoadError && (
              <SectionErrorState
                variant="banner"
                title="Could not refresh debt summary"
                message={debtLoadError}
                onRetry={data.retryFetchData}
              />
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <MetricCard
                variant="subtle"
                label="Total Money to Receive"
                value={formatCurrency(debtSummary.totalToReceive, data.settings.currency)}
                sublabel={`Collected ${formatCurrency(debtSummary.totalCollected, data.settings.currency)}`}
                tone="positive"
              />
              <MetricCard
                variant="subtle"
                label="Outstanding Receivables"
                value={formatCurrency(debtSummary.outstandingReceivables, data.settings.currency)}
                sublabel={`${debtSummary.activeReceivableCount} active ${debtSummary.activeReceivableCount === 1 ? 'record' : 'records'}`}
                tone="accent"
              />
              <MetricCard
                variant="subtle"
                label="Total Money to Pay"
                value={formatCurrency(debtSummary.totalToPay, data.settings.currency)}
                sublabel={`Paid ${formatCurrency(debtSummary.totalPaidOut, data.settings.currency)}`}
              />
              <MetricCard
                variant="subtle"
                label="Outstanding Payables"
                value={formatCurrency(debtSummary.outstandingPayables, data.settings.currency)}
                sublabel={`${debtSummary.activePayableCount} active ${debtSummary.activePayableCount === 1 ? 'record' : 'records'}`}
                tone={debtSummary.outstandingPayables > 0 ? 'negative' : 'default'}
              />
            </div>

            {recentDebtActivity.length > 0 ? (
              <div className="rounded-xl border border-black/[0.06] bg-white px-4 divide-y divide-black/[0.06]">
                {recentDebtActivity.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onNavigateTab('debt')}
                    className="w-full py-2.5 flex items-center justify-between gap-3 text-left hover:opacity-80 transition-opacity cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {item.direction === 'receive' ? (
                        <ArrowDownLeft className="w-4 h-4 text-[#1f7a4c] shrink-0" />
                      ) : (
                        <ArrowUpRight className="w-4 h-4 text-[#b45309] shrink-0" />
                      )}
                      <div className="min-w-0">
                        <span className="text-[13px] font-medium text-[#1d1d1f] block truncate">
                          {item.title}
                        </span>
                        <span className="text-[11px] text-[#6e6e73] block truncate">
                          {item.subtitle}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`font-mono font-semibold text-[13px] tabular-nums shrink-0 ${
                        item.direction === 'receive' ? 'text-[#1f7a4c]' : 'text-[#1d1d1f]'
                      }`}
                    >
                      {formatCurrency(item.amount, data.settings.currency)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[#86868b]">
                <span>No active receivables or payables tracked yet.</span>
                <button
                  type="button"
                  onClick={() => onNavigateTab('debt')}
                  className="font-medium text-[#0071e3] hover:text-[#0077ed] hover:underline cursor-pointer"
                >
                  Open Debt Module →
                </button>
              </div>
            )}
          </div>
        )}
      </SectionCard>

      {/* Goals & Recent Activity Two-Column Split */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <SectionCard
          title={`Active Goals (${activeGoalItems.length})`}
          action={
            <button
              onClick={() => onNavigateTab('goals')}
              type="button"
              className="text-xs font-medium text-[#0071e3] hover:text-[#0077ed] hover:underline cursor-pointer"
            >
              View All →
            </button>
          }
        >
          {goalsLoadError && activeGoalItems.length === 0 ? (
            <SectionErrorState
              variant="compact"
              title="Could not load goals"
              message={goalsLoadError}
              onRetry={data.retryFetchData}
            />
          ) : (
            <div className="space-y-3">
              {goalsLoadError && (
                <SectionErrorState
                  variant="banner"
                  title="Could not refresh goals"
                  message={goalsLoadError}
                  onRetry={data.retryFetchData}
                />
              )}
              {activeGoalItems.length === 0 ? (
                <EmptyState
                  icon={Target}
                  iconName="goals"
                  title="No active goals yet"
                  description="Define a personal ambition or financial target to start tracking your progress."
                  actionLabel="Create First Goal"
                  onAction={() => onOpenQuickAction('goal')}
                  actionDisabled={isOffline}
                  actionTitle={isOffline ? 'You are currently offline. You can view only.' : undefined}
                />
              ) : (
                <div className="divide-y divide-black/[0.06] -my-2">
                  {activeGoalItems.slice(0, 4).map((item) => {
                    const { goal, savedAmount, targetAmount, progressPercentage } = item;
                    const hasAmount = targetAmount > 0;

                    return (
                      <button
                        key={goal.id}
                        type="button"
                        onClick={() => onNavigateTab('goals')}
                        className="w-full py-3.5 text-left space-y-2 hover:opacity-80 transition-opacity cursor-pointer block"
                      >
                        <div className="flex items-baseline justify-between gap-3">
                          <div className="min-w-0">
                            <h4 className="font-medium text-sm text-[#1d1d1f] truncate">{goal.title}</h4>
                            <span className="text-xs text-[#6e6e73] block mt-0.5">
                              {goal.category} · {goal.priority} priority
                            </span>
                          </div>
                          <span className="text-xs font-mono font-semibold text-[#1d1d1f] tabular-nums shrink-0">
                            {progressPercentage}%
                          </span>
                        </div>

                        <div className="w-full h-1.5 bg-black/[0.06] rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[#0071e3] rounded-full transition-all duration-300"
                            style={{ width: `${progressPercentage}%` }}
                          />
                        </div>

                        <div className="text-xs text-[#6e6e73] font-mono tabular-nums">
                          {hasAmount
                            ? `${formatCurrency(savedAmount, data.settings.currency)} / ${formatCurrency(targetAmount, data.settings.currency)}`
                            : (goal.targetDate ? formatHumanDate(goal.targetDate) : 'In progress')}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </SectionCard>

        <SectionCard
          title="Recent Activity"
          action={
            <div className="flex items-center gap-2 text-xs">
              <button
                onClick={() => onNavigateTab('expenses')}
                type="button"
                className="text-[#6e6e73] hover:text-[#1d1d1f] font-medium cursor-pointer"
              >
                Expenses
              </button>
              <span className="text-black/20" aria-hidden="true">·</span>
              <button
                onClick={() => onNavigateTab('income')}
                type="button"
                className="text-[#6e6e73] hover:text-[#1d1d1f] font-medium cursor-pointer"
              >
                Income
              </button>
              <span className="text-black/20" aria-hidden="true">·</span>
              <button
                onClick={() => onNavigateTab('goals')}
                type="button"
                className="text-[#6e6e73] hover:text-[#1d1d1f] font-medium cursor-pointer"
              >
                Goals
              </button>
            </div>
          }
        >
          {activityLoadError && recentActivity.length === 0 ? (
            <SectionErrorState
              variant="compact"
              title="Could not load recent activity"
              message={activityLoadError}
              onRetry={data.retryFetchData}
            />
          ) : recentActivity.length === 0 ? (
            <div className="py-10 text-center text-sm text-[#86868b]">
              No recent activity recorded yet.
            </div>
          ) : (
            <div className="space-y-3">
              {activityLoadError && (
                <SectionErrorState
                  variant="banner"
                  title="Some recent activity could not refresh"
                  message={activityLoadError}
                  onRetry={data.retryFetchData}
                />
              )}
              <div className="divide-y divide-black/[0.06] -my-2">
              {recentActivity.map((act) => {
                const isPositive =
                  act.type === 'income' ||
                  act.type === 'savings_deposit' ||
                  act.type === 'debt_receive';
                const toneClass =
                  act.type === 'income' || act.type === 'debt_receive'
                    ? 'text-[#1f7a4c]'
                    : act.type === 'savings_deposit'
                      ? 'text-[#0071e3]'
                      : act.type === 'savings_withdrawal' || act.type === 'debt_pay'
                        ? 'text-[#a16207]'
                        : 'text-[#1d1d1f]';

                return (
                  <div key={act.id} className="py-3 flex items-center justify-between gap-3 text-sm">
                    <div className="flex items-center gap-3 min-w-0">
                      {act.type === 'income' ? (
                        <TrendingUp className="w-4 h-4 text-[#1f7a4c] shrink-0" />
                      ) : act.type === 'savings_deposit' || act.type === 'debt_pay' ? (
                        <ArrowUpRight className={`w-4 h-4 shrink-0 ${act.type === 'debt_pay' ? 'text-[#a16207]' : 'text-[#0071e3]'}`} />
                      ) : act.type === 'savings_withdrawal' || act.type === 'debt_receive' ? (
                        <ArrowDownLeft className={`w-4 h-4 shrink-0 ${act.type === 'debt_receive' ? 'text-[#1f7a4c]' : 'text-[#a16207]'}`} />
                      ) : (
                        <TrendingDown className="w-4 h-4 text-[#86868b] shrink-0" />
                      )}
                      <div className="min-w-0">
                        <span className="font-medium text-[#1d1d1f] block truncate">{act.title}</span>
                        <span className="text-xs text-[#6e6e73] block truncate">
                          {act.category} · {formatHumanDate(act.date)}
                        </span>
                      </div>
                    </div>
                    <span className={`font-mono font-semibold text-[13px] tabular-nums shrink-0 ${toneClass}`}>
                      {isPositive ? '+' : ''}
                      {formatCurrency(act.amount, data.settings.currency)}
                    </span>
                  </div>
                );
              })}
              </div>
            </div>
          )}
        </SectionCard>
      </div>

      <MonthlySuggestionsPopupModal
        isOpen={isMonthlyPopupOpen}
        onClose={() => setIsMonthlyPopupOpen(false)}
        onMaybeLater={async () => {
          await monthlySuggestions.dismissPrompt(monthlySuggestions.targetMonth);
          setIsMonthlyPopupOpen(false);
        }}
        onOpenManager={() => {
          setIsMonthlyPopupOpen(false);
          setIsMonthlyManagerOpen(true);
        }}
        monthLabel={monthlySuggestions.calendar.monthLabel}
        targetMonth={monthlySuggestions.targetMonth}
        currency={data.settings.currency}
        cycleItems={monthlySuggestions.cycleItems}
        loading={monthlySuggestions.loading}
        error={monthlySuggestions.error}
        isOffline={isOffline}
        hasAnySuggestions={monthlySuggestions.suggestions.length > 0}
        onRetry={() => void monthlySuggestions.reload(true)}
        onInitializeDefaults={monthlySuggestions.initializeDefaults}
        onConfirmSelected={monthlySuggestions.confirmSelected}
        onCompletedNotice={(msg) => setMonthlyNotice(msg)}
      />

      <MonthlySuggestionsManagerModal
        isOpen={isMonthlyManagerOpen}
        onClose={() => setIsMonthlyManagerOpen(false)}
        currency={data.settings.currency}
        monthLabel={monthlySuggestions.calendar.monthLabel}
        expenseCategories={data.settings.customExpenseCategories}
        suggestions={monthlySuggestions.suggestions}
        addedSuggestionIdsForMonth={addedSuggestionIdsForMonth}
        isOffline={isOffline}
        onInitializeDefaults={monthlySuggestions.initializeDefaults}
        onCreateSuggestion={monthlySuggestions.createSuggestion}
        onUpdateSuggestion={monthlySuggestions.updateSuggestion}
        onToggleSuggestionActive={monthlySuggestions.toggleSuggestionActive}
        onDeleteSuggestion={monthlySuggestions.deleteSuggestion}
      />
      <Modal
        isOpen={isPayCardOpen}
        onClose={() => {
          if (!isPayingCard) setIsPayCardOpen(false);
        }}
        title="Pay Credit Card"
        subtitle="Transfer funds from a liquid account to reduce your Credit Card balance without creating a duplicate expense."
      >
        <form onSubmit={handlePayCardSubmit} className="space-y-4">
          <div className="rounded-xl bg-[#f5f5f7] px-3.5 py-2.5 flex items-center justify-between text-xs">
            <span className="text-[#6e6e73] font-medium">Outstanding Balance</span>
            <span className="font-mono font-semibold tabular-nums text-[#1d1d1f]">
              {formatCurrency(globalTotals.accountBalances.creditCardOutstanding, data.settings.currency)}
            </span>
          </div>

          <div>
            <label htmlFor="pay-card-from" className={LABEL_CLASS}>
              Pay From Account
            </label>
            <select
              id="pay-card-from"
              value={payCardFromAccount}
              onChange={(e) => {
                setPayCardFromAccount(e.target.value as LiquidAccountKey);
                if (payCardError) setPayCardError(null);
              }}
              className={SELECT_CLASS}
              disabled={isPayingCard}
            >
              <option value="bank">Bank ({formatCurrency(globalTotals.accountBalances.bank, data.settings.currency)})</option>
              <option value="cash">Cash ({formatCurrency(globalTotals.accountBalances.cash, data.settings.currency)})</option>
              <option value="digital_wallet">
                Digital Wallet ({formatCurrency(globalTotals.accountBalances.digitalWallet, data.settings.currency)})
              </option>
            </select>
            <p className="mt-1 text-[11px] text-[#6e6e73] font-mono tabular-nums">
              Available in {payCardFromAccount === 'bank' ? 'Bank' : payCardFromAccount === 'cash' ? 'Cash' : 'Digital Wallet'}:{' '}
              {formatCurrency(getSpendableAccountBalance(globalTotals.accountBalances, payCardFromAccount), data.settings.currency)}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="pay-card-amount" className={LABEL_CLASS}>
                Amount
              </label>
              <input
                id="pay-card-amount"
                type="number"
                step="0.01"
                min="0.01"
                max={globalTotals.accountBalances.creditCardOutstanding || undefined}
                required
                value={payCardAmount}
                onChange={(e) => {
                  setPayCardAmount(e.target.value);
                  if (payCardError) setPayCardError(null);
                }}
                className={MONO_INPUT_CLASS}
                placeholder="0.00"
                disabled={isPayingCard}
              />
            </div>
            <div>
              <label htmlFor="pay-card-date" className={LABEL_CLASS}>
                Payment Date
              </label>
              <input
                id="pay-card-date"
                type="date"
                required
                value={payCardDate}
                onChange={(e) => setPayCardDate(e.target.value)}
                className={INPUT_CLASS}
                disabled={isPayingCard}
              />
            </div>
          </div>

          <div>
            <label htmlFor="pay-card-notes" className={LABEL_CLASS}>
              Notes (Optional)
            </label>
            <input
              id="pay-card-notes"
              type="text"
              maxLength={500}
              value={payCardNotes}
              onChange={(e) => setPayCardNotes(e.target.value)}
              className={INPUT_CLASS}
              placeholder="e.g. Monthly statement payment"
              disabled={isPayingCard}
            />
          </div>

          {payCardError && (
            <p className="text-xs font-medium text-[#b91c1c]" role="alert">
              {payCardError}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setIsPayCardOpen(false)}
              disabled={isPayingCard}
              className={SECONDARY_BUTTON_CLASS}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isPayingCard || isOffline}
              className={PRIMARY_BUTTON_CLASS}
            >
              {isPayingCard ? 'Recording...' : 'Record Payment'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
