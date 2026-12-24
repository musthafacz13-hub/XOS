import React, { useState, useMemo, lazy, Suspense } from 'react';
import { BarChart3, FileText } from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, BarChart, Bar, CartesianGrid, PieChart, Pie, Cell, Legend } from 'recharts';
import { useXOSData } from '../../hooks/useXOSData';
import { DateFilterPreset } from '../../types';
import {
  calculateAttendanceStatsForRecords,
  calculateDebtSummary,
  calculateFinancialTotals,
  calculatePeriodSalarySummary,
  filterRecordsByDateRange,
  isSalaryConfigured,
  resolveDebtType,
  resolveDebtsWithRepayments,
  resolveExpenseAccount,
  resolveGoalsWithSavings
} from '../../utils/calculations';
import { formatCurrency, formatHumanDate, getMonthString } from '../../utils/formatters';
import { EmptyState } from '../common/EmptyState';
import { SectionErrorState, getSectionFetchError } from '../common/SectionErrorState';
import { XOSModuleIcon } from '../icons/XOSIcons';
import {
  INPUT_CLASS,
  MetricCard,
  PRIMARY_BUTTON_CLASS,
  PageHeader,
  SectionCard,
  SegmentedControl
} from '../ui';

const PDFExportModal = lazy(() =>
  import('../modals/PDFExportModal').then(m => ({ default: m.PDFExportModal }))
);

const PERIOD_OPTIONS = [
  { id: 'today' as const, label: 'Today' },
  { id: 'this_month' as const, label: 'This Month' },
  { id: 'last_month' as const, label: 'Last Month' },
  { id: 'this_year' as const, label: 'This Year' },
  { id: 'custom' as const, label: 'Custom' }
];

export const ReportsView: React.FC = () => {
  const data = useXOSData();

  const [periodPreset, setPeriodPreset] = useState<DateFilterPreset>('this_month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  const [isPDFModalOpen, setIsPDFModalOpen] = useState(false);
  const [hasOpenedPDFModal, setHasOpenedPDFModal] = useState(false);

  const openPDFModal = () => {
    setHasOpenedPDFModal(true);
    setIsPDFModalOpen(true);
  };

  const filteredIncomes = useMemo(
    () => filterRecordsByDateRange(data.incomes, periodPreset, customStart, customEnd),
    [data.incomes, periodPreset, customStart, customEnd]
  );

  const filteredExpenses = useMemo(
    () => filterRecordsByDateRange(data.expenses, periodPreset, customStart, customEnd),
    [data.expenses, periodPreset, customStart, customEnd]
  );

  const filteredAttendance = useMemo(
    () => filterRecordsByDateRange(data.attendance, periodPreset, customStart, customEnd),
    [data.attendance, periodPreset, customStart, customEnd]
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

  const filteredSavingsTransactions = useMemo(
    () => filterRecordsByDateRange(data.savingsTransactions, periodPreset, customStart, customEnd),
    [data.savingsTransactions, periodPreset, customStart, customEnd]
  );

  const filteredDebtRepayments = useMemo(
    () => filterRecordsByDateRange(data.debtRepayments, periodPreset, customStart, customEnd),
    [data.debtRepayments, periodPreset, customStart, customEnd]
  );

  const filteredAccountTransfers = useMemo(
    () => filterRecordsByDateRange(data.accountTransfers, periodPreset, customStart, customEnd),
    [data.accountTransfers, periodPreset, customStart, customEnd]
  );

  const totals = useMemo(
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

  const currentMonth = getMonthString();

  const attStats = useMemo(
    () => calculateAttendanceStatsForRecords(filteredAttendance),
    [filteredAttendance]
  );

  const periodSalary = useMemo(
    () =>
      calculatePeriodSalarySummary(
        data.attendance,
        data.salaryPayouts,
        data.settings.salaryConfig,
        periodPreset,
        customStart,
        customEnd
      ),
    [data.attendance, data.salaryPayouts, data.settings.salaryConfig, periodPreset, customStart, customEnd]
  );

  const activeGoalsSummary = useMemo(() => {
    const resolved = resolveGoalsWithSavings(data.goals, data.savingsGoals);
    const active = resolved.filter(item => item.isActive);
    const completed = resolved.filter(item => item.isCompleted);
    return {
      activeCount: active.length,
      completedCount: completed.length
    };
  }, [data.goals, data.savingsGoals]);

  const cashFlowTimelineData = useMemo(() => {
    const dateMap: Record<string, { date: string; income: number; expense: number }> = {};
    const debtById = new Map(data.debts.map(d => [d.id, d]));
    const creditOriginExpenseIds = new Set(
      data.debts
        .filter(d => resolveDebtType(d) === 'credit_purchase' && d.originExpenseId)
        .map(d => d.originExpenseId as string)
    );

    filteredIncomes.forEach(i => {
      if (!dateMap[i.date]) dateMap[i.date] = { date: i.date, income: 0, expense: 0 };
      dateMap[i.date].income += i.amount;
    });

    filteredExpenses.forEach(e => {
      const originDebt = e.debtOriginId ? debtById.get(e.debtOriginId) : undefined;
      const isCreditPurchaseOrigin =
        creditOriginExpenseIds.has(e.id) ||
        (originDebt
          ? resolveDebtType(originDebt) === 'credit_purchase'
          : Boolean(e.debtOriginId && e.category !== 'Debt'));
      if (isCreditPurchaseOrigin) return;
      if (resolveExpenseAccount(e.paymentMethod).account === 'credit_card') return;
      if (!dateMap[e.date]) dateMap[e.date] = { date: e.date, income: 0, expense: 0 };
      dateMap[e.date].expense += e.amount;
    });

    filteredDebtRepayments.forEach(rep => {
      if (!rep || rep.linkedExpenseId || rep.linkedIncomeId) return;
      const parent = debtById.get(rep.debtId);
      if (!parent || parent.direction !== 'pay' || resolveDebtType(parent) === 'item_debt') return;
      if (!dateMap[rep.date]) dateMap[rep.date] = { date: rep.date, income: 0, expense: 0 };
      dateMap[rep.date].expense += rep.amount;
    });

    filteredAccountTransfers.forEach(tx => {
      if (!tx || tx.toAccount !== 'credit_card' || tx.fromAccount === 'credit_card') return;
      if (!dateMap[tx.date]) dateMap[tx.date] = { date: tx.date, income: 0, expense: 0 };
      dateMap[tx.date].expense += tx.amount;
    });

    return Object.values(dateMap).sort((a, b) => a.date.localeCompare(b.date));
  }, [filteredIncomes, filteredExpenses, filteredDebtRepayments, filteredAccountTransfers, data.debts]);

  const categoryData = useMemo(() => {
    const catMap: Record<string, number> = {};
    filteredExpenses.forEach(e => {
      catMap[e.category] = (catMap[e.category] || 0) + e.amount;
    });

    return Object.entries(catMap)
      .map(([name, value]) => ({
        name,
        amount: Number(value.toFixed(2))
      }))
      .sort((a, b) => b.amount - a.amount);
  }, [filteredExpenses]);

  const attendancePieData = useMemo(
    () =>
      [
        { name: 'Full Day', count: attStats.fullDays, fill: '#0071e3' },
        { name: 'Half Day', count: attStats.halfDays, fill: '#5ac8fa' },
        { name: 'Absent', count: attStats.absentDays, fill: '#6e6e73' },
        { name: 'Holiday', count: attStats.holidayDays, fill: '#1d1d1f' },
        ...(attStats.leaveDays > 0
          ? [{ name: 'Leave (Legacy)', count: attStats.leaveDays, fill: '#aeaeb2' }]
          : [])
      ].filter(d => d.count > 0),
    [attStats.fullDays, attStats.halfDays, attStats.absentDays, attStats.holidayDays, attStats.leaveDays]
  );

  const debtSummary = useMemo(
    () => calculateDebtSummary(data.debts, data.debtRepayments),
    [data.debts, data.debtRepayments]
  );

  const activeDebts = useMemo(
    () =>
      resolveDebtsWithRepayments(data.debts, data.debtRepayments).filter(
        item => !item.debt.isArchived
      ),
    [data.debts, data.debtRepayments]
  );

  const hasData =
    data.incomes.length > 0 ||
    data.expenses.length > 0 ||
    data.attendance.length > 0 ||
    data.debts.length > 0;
  const salaryConfigured = isSalaryConfigured(data.settings.salaryConfig);

  const tooltipStyle = {
    backgroundColor: '#ffffff',
    color: '#1d1d1f',
    borderRadius: '12px',
    fontSize: '12px',
    border: '1px solid rgba(0,0,0,0.08)',
    boxShadow: '0 8px 24px rgba(0,0,0,0.08)'
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Analytics & Reports"
        description="Monitor cash flow dynamics, expense allocations, and attendance breakdown."
        actions={
          <button
            onClick={openPDFModal}
            type="button"
            className={PRIMARY_BUTTON_CLASS}
          >
            <FileText className="w-4 h-4" />
            <span>Export PDF Report</span>
          </button>
        }
      />

      {(() => {
        const reportsLoadError = getSectionFetchError(data.fetchErrors, [
          'incomes',
          'expenses',
          'attendance_records',
          'debts',
          'debt_repayments',
          'salary_payouts',
          'savings_goals',
          'savings_transactions'
        ]);
        if (reportsLoadError && !hasData) {
          return (
            <SectionErrorState
              title="Could not load report data"
              message={reportsLoadError}
              onRetry={data.retryFetchData}
            />
          );
        }
        return (
          <>
            {reportsLoadError && hasData && (
              <SectionErrorState
                variant="banner"
                title="Some report data could not refresh"
                message={reportsLoadError}
                onRetry={data.retryFetchData}
              />
            )}
            {!hasData ? (
              <EmptyState
                icon={BarChart3}
                iconName="reports"
                title="Add records to see your financial reports"
                description="Log income, track expenses, or mark attendance to generate detailed cash flow analytics and visual breakdown charts."
              />
            ) : (
              <>
          {/* Date Range Controls */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <SegmentedControl
              options={PERIOD_OPTIONS}
              value={periodPreset}
              onChange={(val) => setPeriodPreset(val)}
              ariaLabel="Select report period"
            />

            {periodPreset === 'custom' && (
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  aria-label="Custom start date"
                  className={`${INPUT_CLASS} sm:w-40`}
                />
                <span className="text-xs text-[#6e6e73] shrink-0">to</span>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  aria-label="Custom end date"
                  className={`${INPUT_CLASS} sm:w-40`}
                />
              </div>
            )}
          </div>

          {/* Unified Executive Analytics Stage */}
          <section aria-label="Period Summary" className="rounded-3xl bg-[#f5f5f7] p-4 sm:p-5">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
              <div className="lg:col-span-4 rounded-2xl bg-white border border-black/[0.06] p-5 sm:p-6 flex flex-col justify-between gap-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#6e6e73]">Net Cash Flow</span>
                  <span className="text-[#0071e3]">
                    <XOSModuleIcon name="reports" isActive size={16} />
                  </span>
                </div>
                <div>
                  <div
                    className={`text-[28px] sm:text-[32px] font-semibold font-mono tabular-nums tracking-[-0.03em] leading-tight ${
                      totals.netCashFlow >= 0 ? 'text-[#1d1d1f]' : 'text-[#c92a2a]'
                    }`}
                  >
                    {formatCurrency(totals.netCashFlow, data.settings.currency)}
                  </div>
                  <p className="mt-1.5 text-xs text-[#86868b]">
                    {totals.creditCardExpenses > 0 || totals.debtRepaymentOutflow > 0 || totals.creditCardRepaymentOutflow > 0
                      ? 'Period Income minus Cash Outflow'
                      : 'Period Income minus Expense'}
                  </p>
                </div>
              </div>

              <div className="lg:col-span-8 rounded-2xl bg-white border border-black/[0.06] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 divide-y sm:divide-y-0 overflow-hidden">
                <div className="p-4 sm:p-5 sm:border-b sm:border-r border-black/[0.06] flex flex-col justify-between gap-1.5">
                  <span className="text-xs font-medium text-[#6e6e73]">Period Revenue</span>
                  <div className="text-xl font-semibold font-mono tabular-nums tracking-[-0.02em] text-[#1f7a4c]">
                    {formatCurrency(totals.totalIncome, data.settings.currency)}
                  </div>
                  <span className="text-xs text-[#86868b]">
                    {filteredIncomes.length} {filteredIncomes.length === 1 ? 'entry' : 'entries'} logged
                  </span>
                </div>

                <div className="p-4 sm:p-5 sm:border-b lg:border-r border-black/[0.06] flex flex-col justify-between gap-1.5">
                  <span className="text-xs font-medium text-[#6e6e73]">Period Expenses</span>
                  <div className="text-xl font-semibold font-mono tabular-nums tracking-[-0.02em] text-[#1d1d1f]">
                    {formatCurrency(totals.totalExpenses, data.settings.currency)}
                  </div>
                  <span className="text-xs text-[#86868b]">
                    {filteredExpenses.length} {filteredExpenses.length === 1 ? 'transaction' : 'transactions'}
                    {totals.creditCardExpenses > 0
                      ? ` · ${formatCurrency(totals.creditCardExpenses, data.settings.currency)} on credit`
                      : ''}
                  </span>
                </div>

                <div className="p-4 sm:p-5 sm:border-b sm:border-r lg:border-r-0 border-black/[0.06] flex flex-col justify-between gap-1.5">
                  <span className="text-xs font-medium text-[#6e6e73]">Total Reserves</span>
                  <div className="text-xl font-semibold font-mono tabular-nums tracking-[-0.02em] text-[#1d1d1f]">
                    {formatCurrency(totals.currentSavingsBalance, data.settings.currency)}
                  </div>
                  <span className="text-xs text-[#86868b]">Across {activeSavingsGoals.length} funds</span>
                </div>

                <div className="p-4 sm:p-5 sm:border-b lg:border-b-0 lg:border-r border-black/[0.06] flex flex-col justify-between gap-1.5">
                  <span className="text-xs font-medium text-[#6e6e73]">Earned Salary</span>
                  <div className="text-xl font-semibold font-mono tabular-nums tracking-[-0.02em] text-[#1d1d1f]">
                    {!salaryConfigured && periodSalary.earnedSalary === 0 ? (
                      <span className="text-base font-medium text-[#6e6e73] font-sans">Not configured</span>
                    ) : (
                      formatCurrency(periodSalary.earnedSalary, data.settings.currency)
                    )}
                  </div>
                  <span className="text-xs text-[#86868b] font-mono tabular-nums">
                    {!salaryConfigured && periodSalary.earnedSalary === 0
                      ? 'Configure in Finance Settings'
                      : `${periodSalary.fullDays} Full · ${periodSalary.halfDays} Half Day`}
                  </span>
                </div>

                <div className="p-4 sm:p-5 sm:border-r border-black/[0.06] flex flex-col justify-between gap-1.5">
                  <span className="text-xs font-medium text-[#6e6e73]">Active Goals</span>
                  <div className="text-xl font-semibold font-mono tabular-nums tracking-[-0.02em] text-[#0071e3]">
                    {activeGoalsSummary.activeCount}
                  </div>
                  <span className="text-xs text-[#86868b]">
                    {activeGoalsSummary.completedCount} completed
                  </span>
                </div>

                <div className="p-4 sm:p-5 flex flex-col justify-between gap-1.5">
                  <span className="text-xs font-medium text-[#6e6e73]">Attendance Days</span>
                  <div className="text-xl font-semibold font-mono tabular-nums tracking-[-0.02em] text-[#1d1d1f]">
                    {attStats.presentDays}
                  </div>
                  <span className="text-xs text-[#86868b]">
                    {attStats.absentDays} absent · {attStats.holidayDays} holiday
                  </span>
                </div>
              </div>
            </div>

            <div
              aria-label="Current Account Balances"
              className="mt-4 rounded-2xl bg-white border border-black/[0.06] grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-black/[0.06] overflow-hidden"
            >
              <div className="p-4 flex flex-col justify-between gap-1 border-r border-black/[0.06] lg:border-r-0">
                <span className="text-xs font-medium text-[#6e6e73]">Available Money</span>
                <div className="text-[15px] font-semibold font-mono tabular-nums tracking-[-0.01em] text-[#1d1d1f]">
                  {formatCurrency(globalTotals.availableBalance, data.settings.currency)}
                </div>
              </div>
              <div className="p-4 flex flex-col justify-between gap-1">
                <span className="text-xs font-medium text-[#6e6e73]">Cash</span>
                <div className="text-[15px] font-semibold font-mono tabular-nums tracking-[-0.01em] text-[#1d1d1f]">
                  {formatCurrency(globalTotals.accountBalances.cash, data.settings.currency)}
                </div>
              </div>
              <div className="p-4 flex flex-col justify-between gap-1 border-r border-black/[0.06] lg:border-r-0">
                <span className="text-xs font-medium text-[#6e6e73]">Bank</span>
                <div className="text-[15px] font-semibold font-mono tabular-nums tracking-[-0.01em] text-[#1d1d1f]">
                  {formatCurrency(globalTotals.accountBalances.bank, data.settings.currency)}
                </div>
              </div>
              <div className="p-4 flex flex-col justify-between gap-1">
                <span className="text-xs font-medium text-[#6e6e73]">Digital Wallet</span>
                <div className="text-[15px] font-semibold font-mono tabular-nums tracking-[-0.01em] text-[#1d1d1f]">
                  {formatCurrency(globalTotals.accountBalances.digitalWallet, data.settings.currency)}
                </div>
              </div>
              <div className="col-span-2 lg:col-span-1 p-4 flex flex-col justify-between gap-1">
                <span className="text-xs font-medium text-[#6e6e73]">Credit Card Due</span>
                <div
                  className={`text-[15px] font-semibold font-mono tabular-nums tracking-[-0.01em] ${
                    globalTotals.accountBalances.creditCardOutstanding > 0
                      ? 'text-[#a16207]'
                      : 'text-[#1d1d1f]'
                  }`}
                >
                  {formatCurrency(globalTotals.accountBalances.creditCardOutstanding, data.settings.currency)}
                </div>
              </div>
            </div>
          </section>

          {/* Cash Flow Timeline */}
          <SectionCard
            title="Income vs Expense Timeline"
            subtitle="Net cash flow across the selected period"
          >
            {cashFlowTimelineData.length === 0 ? (
              <div className="h-60 flex items-center justify-center text-xs text-[#86868b]">
                No activity records exist for the selected date range.
              </div>
            ) : (
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={cashFlowTimelineData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.06)" />
                    <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#6e6e73' }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 11, fill: '#6e6e73' }} axisLine={false} tickLine={false} />
                    <Tooltip
                      formatter={(val: any) => [formatCurrency(Number(val || 0), data.settings.currency)]}
                      contentStyle={tooltipStyle}
                    />
                    <Area type="monotone" dataKey="income" stroke="#0071e3" fill="#0071e3" fillOpacity={0.16} name="Income" />
                    <Area type="monotone" dataKey="expense" stroke="#1d1d1f" fill="#1d1d1f" fillOpacity={0.08} name="Expense" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </SectionCard>

          {/* Dual Column Analytics */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <SectionCard title="Expense Category Breakdown">
              {categoryData.length === 0 ? (
                <div className="h-44 flex items-center justify-center text-xs text-[#86868b]">
                  No categorized expenses recorded in this period.
                </div>
              ) : (
                <div className="h-44 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={categoryData} layout="vertical" margin={{ top: 5, right: 10, left: 30, bottom: 5 }}>
                      <XAxis type="number" tick={{ fontSize: 11, fill: '#6e6e73' }} axisLine={false} tickLine={false} />
                      <YAxis type="category" dataKey="name" tick={{ fontSize: 11, fill: '#1d1d1f' }} width={80} axisLine={false} tickLine={false} />
                      <Tooltip
                        formatter={(val: any) => [formatCurrency(Number(val || 0), data.settings.currency), 'Amount']}
                        contentStyle={tooltipStyle}
                      />
                      <Bar dataKey="amount" fill="#0071e3" radius={[0, 6, 6, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </SectionCard>

            <SectionCard
              title={`Attendance Breakdown (${periodPreset === 'this_month' ? currentMonth : periodPreset.replace('_', ' ')})`}
              action={
                <span className="text-xs text-[#6e6e73] font-mono tabular-nums">
                  {!salaryConfigured && periodSalary.earnedSalary === 0
                    ? 'Salary: Not configured'
                    : `Earned Salary: ${formatCurrency(periodSalary.earnedSalary, data.settings.currency)}`}
                </span>
              }
            >
              {attendancePieData.length === 0 ? (
                <div className="h-44 flex items-center justify-center text-xs text-[#86868b]">
                  No attendance records logged for the selected period.
                </div>
              ) : (
                <div className="h-44 w-full flex items-center justify-center">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={attendancePieData}
                        cx="50%"
                        cy="50%"
                        innerRadius={40}
                        outerRadius={60}
                        dataKey="count"
                      >
                        {attendancePieData.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={entry.fill} />
                        ))}
                      </Pie>
                      <Tooltip contentStyle={tooltipStyle} />
                      <Legend wrapperStyle={{ fontSize: '11px', color: '#6e6e73' }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
            </SectionCard>
          </div>

          {/* Debt & Obligations Summary */}
          <SectionCard
            title="Debt & Obligations Summary"
            subtitle="Active receivables and payables (cash repayments & collections reflect inside Income/Expense cash flow above)"
          >
            <div className="space-y-4">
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
                  sublabel={`${debtSummary.activeReceivableCount} active`}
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
                  sublabel={`${debtSummary.activePayableCount} active`}
                  tone={debtSummary.outstandingPayables > 0 ? 'negative' : 'default'}
                />
              </div>

              {activeDebts.length === 0 ? (
                <p className="text-xs text-[#86868b]">
                  No active debts recorded.
                </p>
              ) : (
                <div className="overflow-x-auto border border-black/[0.06] rounded-xl bg-white">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-black/[0.06] text-[#6e6e73]">
                        <th className="py-2.5 px-3 font-medium">Person</th>
                        <th className="py-2.5 px-3 font-medium">Direction</th>
                        <th className="py-2.5 px-3 font-medium">Date</th>
                        <th className="py-2.5 px-3 font-medium text-right">Original</th>
                        <th className="py-2.5 px-3 font-medium text-right">Paid / Recv</th>
                        <th className="py-2.5 px-3 font-medium text-right">Remaining</th>
                        <th className="py-2.5 px-3 font-medium text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/[0.05]">
                      {activeDebts.slice(0, 8).map(item => {
                        const dType = resolveDebtType(item.debt);
                        return (
                          <tr key={item.debt.id} className="text-[#1d1d1f]">
                            <td className="py-2.5 px-3 font-medium">
                              <div>{item.debt.personName}</div>
                              {(dType === 'item_debt' || dType === 'credit_purchase') && item.debt.itemTitle && (
                                <div className="text-[11px] font-normal text-[#6e6e73]">{item.debt.itemTitle}</div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-[#6e6e73]">
                              {dType === 'money_lent'
                                ? 'Money Lent'
                                : dType === 'receivable'
                                  ? 'Money to Receive'
                                  : dType === 'cash_borrowed'
                                    ? 'Cash Borrowed'
                                    : dType === 'item_debt'
                                      ? item.debt.expenseCategory
                                        ? `Item · ${item.debt.expenseCategory}`
                                        : 'Item Purchase'
                                      : dType === 'credit_purchase'
                                        ? 'Credit Purchase'
                                        : 'Money to Pay'}
                            </td>
                          <td className="py-2.5 px-3 text-[#6e6e73] whitespace-nowrap">
                            {formatHumanDate(item.debt.date)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            {formatCurrency(item.originalAmount, data.settings.currency)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#6e6e73]">
                            {formatCurrency(item.totalPaid, data.settings.currency)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                            {formatCurrency(item.remainingBalance, data.settings.currency)}
                          </td>
                          <td className="py-2.5 px-3 text-right text-[#6e6e73] whitespace-nowrap">
                            {item.status}
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </SectionCard>
              </>
            )}
          </>
        );
      })()}

      {hasOpenedPDFModal && (
        <Suspense fallback={null}>
          <PDFExportModal
            isOpen={isPDFModalOpen}
            onClose={() => setIsPDFModalOpen(false)}
            defaultPreset={periodPreset}
          />
        </Suspense>
      )}
    </div>
  );
};
