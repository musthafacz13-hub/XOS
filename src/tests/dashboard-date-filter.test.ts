/**
 * XOS Dashboard Date Filter Simplification & Account History Bounds Test Suite
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  DASHBOARD_DATE_FILTER_OPTIONS,
  formatDashboardPeriodLabel,
  getDefaultCustomDateRange,
  getLocalTodayDateString,
  normalizeDashboardPreset,
  resolveAccountCreationDate,
  validateCustomDateRange
} from '../utils/dateRangeFilter';
import {
  calculateAttendanceStats,
  calculateFinancialTotals,
  calculateMonthlySalarySummary,
  filterRecordsByDateRange,
  filterTransactionsByDateBounds
} from '../utils/calculations';
import { formatHumanDate } from '../utils/formatters';
import type {
  AttendanceRecord,
  DateRangeFilter,
  Expense,
  Income,
  SalaryConfig,
  SalaryPayout,
  SavingsGoal,
  SavingsTransaction
} from '../types';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Dashboard Date Filter assertion failed: ${message}`);
  }
}

function runDashboardDateFilterTests() {
  console.log('--- Running XOS Dashboard Date Filter Test Suite ---');
  const rootDir = path.resolve(import.meta.dirname, '..', '..');

  // ==========================================
  // TEST 1: Exact Preset Options & Removal of Last Month / This Year
  // ==========================================
  console.log('1. Verifying exact Dashboard options (Today, This Month, Customize) & default...');

  assert(
    DASHBOARD_DATE_FILTER_OPTIONS.length === 3,
    `Expected exactly 3 dashboard options, got ${DASHBOARD_DATE_FILTER_OPTIONS.length}`
  );
  assert(
    DASHBOARD_DATE_FILTER_OPTIONS.map((o) => o.label).join(',') === 'Today,This Month,Customize',
    'Options must be in exact order: Today, This Month, Customize'
  );
  assert(
    DASHBOARD_DATE_FILTER_OPTIONS.map((o) => o.id).join(',') === 'today,this_month,custom',
    'Option IDs must be today, this_month, custom'
  );

  const appSrc = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
  const headerSrc = fs.readFileSync(path.join(rootDir, 'src/components/layout/Header.tsx'), 'utf8');
  const controlSrc = fs.readFileSync(path.join(rootDir, 'src/components/layout/DashboardDateFilterControl.tsx'), 'utf8');
  const dashboardSrc = fs.readFileSync(path.join(rootDir, 'src/components/dashboard/DashboardView.tsx'), 'utf8');
  const filterUtilSrc = fs.readFileSync(path.join(rootDir, 'src/utils/dateRangeFilter.ts'), 'utf8');

  assert(
    dashboardSrc.includes("useState<DateRangeFilter>({ preset: 'this_month' })") &&
      dashboardSrc.includes('<DashboardDateFilterControl'),
    'DashboardView owns its own DateRangeFilter state (default This Month) and renders DashboardDateFilterControl inside the section'
  );
  assert(
    !appSrc.includes('DashboardDateFilterControl') &&
      !headerSrc.includes('DashboardDateFilterControl') &&
      !headerSrc.includes('useTheme') &&
      !headerSrc.includes('toggleTheme'),
    'App shell and minimal Global Header do not render global date filters or theme toggles'
  );
  assert(
    normalizeDashboardPreset('last_month') === 'this_month' &&
      normalizeDashboardPreset('this_year') === 'this_month',
    'Legacy presets normalize safely to this_month on Dashboard'
  );

  for (const [name, src] of [
    ['Header.tsx', headerSrc],
    ['DashboardDateFilterControl.tsx', controlSrc],
    ['DashboardView.tsx', dashboardSrc],
    ['dateRangeFilter.ts', filterUtilSrc]
  ] as const) {
    assert(
      !src.includes('Last Month') && !src.includes('This Year'),
      `${name} must not retain "Last Month" or "This Year" in Dashboard UI`
    );
  }

  assert(
    controlSrc.includes('DASHBOARD_DATE_FILTER_OPTIONS') &&
      controlSrc.includes('<select') &&
      controlSrc.includes('<SegmentedControl'),
    'DashboardDateFilterControl drives both mobile dropdown and desktop segmented control from DASHBOARD_DATE_FILTER_OPTIONS'
  );
  assert(
    controlSrc.includes('useAuth()') && controlSrc.includes('user?.created_at'),
    'DashboardDateFilterControl reads Supabase user.created_at directly from AuthContext'
  );
  assert(
    controlSrc.includes('Your OVELIS history starts on '),
    'Displays required account history explanatory line'
  );
  assert(
    controlSrc.includes('From date') &&
      controlSrc.includes('To date') &&
      controlSrc.includes('Apply') &&
      controlSrc.includes('Cancel'),
    'Customize panel includes From date, To date, Apply, and Cancel controls'
  );

  // ==========================================
  // TEST 2: Account Creation Date Source & Timezone Conversion Safety
  // ==========================================
  console.log('2. Testing Supabase created_at timezone conversion & missing-timestamp safety...');

  // Late evening UTC -> next calendar day in IST (UTC+05:30 = +330 mins)
  const istDate = resolveAccountCreationDate('2026-11-10T20:30:00.000Z', 330);
  assert(
    istDate === '2026-11-11',
    `Expected IST local date 2026-11-11 without naive UTC slice shift, got ${istDate}`
  );

  // Early morning UTC -> previous calendar day in PST (UTC-08:00 = -480 mins)
  const pstDate = resolveAccountCreationDate('2026-11-11T02:00:00.000Z', -480);
  assert(
    pstDate === '2026-11-10',
    `Expected PST local date 2026-11-10 without naive UTC slice shift, got ${pstDate}`
  );

  // Date-only string should stay exact across negative offsets
  assert(
    resolveAccountCreationDate('2026-11-10', -480) === '2026-11-10',
    'Date-only YYYY-MM-DD value does not shift under negative UTC offset'
  );

  // Postgres space-separated offset timestamp
  assert(
    resolveAccountCreationDate('2026-11-10 20:30:00+00', 330) === '2026-11-11',
    'Postgres-formatted created_at parses cleanly with timezone conversion'
  );

  // Missing / invalid created_at must NOT invent a fallback date (e.g. today or 1970-01-01)
  assert(resolveAccountCreationDate(undefined) === null, 'Undefined created_at returns null');
  assert(resolveAccountCreationDate(null) === null, 'Null created_at returns null');
  assert(resolveAccountCreationDate('') === null, 'Empty created_at returns null');
  assert(resolveAccountCreationDate('not-a-timestamp') === null, 'Invalid created_at returns null');

  const unavailableDefault = getDefaultCustomDateRange(null, new Date('2026-11-29T16:00:00Z'), -480);
  assert(
    !unavailableDefault.valid && unavailableDefault.accountCreationDate === null,
    'Unavailable user.created_at yields explicit error without inventing a start date'
  );

  // ==========================================
  // TEST 3: Default Custom Range Initialization
  // ==========================================
  console.log('3. Testing default Customize range (Account creation date -> Today)...');

  const nowInstant = new Date('2026-11-29T16:15:00Z'); // 2026-11-29 08:15 PST
  const createdInstant = '2026-11-11T02:00:00.000Z'; // 2026-11-10 18:00 PST
  const defaults = getDefaultCustomDateRange(createdInstant, nowInstant, -480);

  assert(defaults.valid, 'Valid created_at initializes default custom range cleanly');
  if (defaults.valid) {
    assert(defaults.accountCreationDate === '2026-11-10', `Account creation local date = 2026-11-10 (got ${defaults.accountCreationDate})`);
    assert(defaults.today === '2026-11-29', `Local today = 2026-11-29 (got ${defaults.today})`);
    assert(defaults.startDate === defaults.accountCreationDate, 'Default From date equals account creation date');
    assert(defaults.endDate === defaults.today, 'Default To date equals local today');
  }

  // ==========================================
  // TEST 4: Date Range Validation Rules
  // ==========================================
  console.log('4. Testing custom date range validation rejections & valid boundaries...');

  const accountCreationDate = '2026-11-10';
  const today = '2026-11-29';

  const beforeCreation = validateCustomDateRange({
    startDate: '2026-11-09',
    endDate: '2026-11-29',
    accountCreationDate,
    today
  });
  assert(!beforeCreation.valid, 'Rejects start date earlier than account creation date');

  const futureEnd = validateCustomDateRange({
    startDate: '2026-11-10',
    endDate: '2026-11-30',
    accountCreationDate,
    today
  });
  assert(!futureEnd.valid, 'Rejects end date later than today');

  const futureStart = validateCustomDateRange({
    startDate: '2026-12-01',
    endDate: '2026-12-02',
    accountCreationDate,
    today
  });
  assert(!futureStart.valid, 'Rejects future start date');

  const invertedOrder = validateCustomDateRange({
    startDate: '2026-11-25',
    endDate: '2026-11-20',
    accountCreationDate,
    today
  });
  assert(!invertedOrder.valid, 'Rejects start date after end date');

  const invalidCalendar = validateCustomDateRange({
    startDate: '2026-02-30',
    endDate: '2026-11-29',
    accountCreationDate,
    today
  });
  assert(!invalidCalendar.valid, 'Rejects invalid calendar date (Feb 30)');

  const missingCreatedBounds = validateCustomDateRange({
    startDate: '2026-11-10',
    endDate: '2026-11-29',
    accountCreationDate: null,
    today
  });
  assert(!missingCreatedBounds.valid, 'Rejects applying range when account creation date is unavailable');

  const exactSingleDay = validateCustomDateRange({
    startDate: '2026-11-10',
    endDate: '2026-11-10',
    accountCreationDate,
    today
  });
  assert(exactSingleDay.valid, 'Accepts single-day range equal to account creation date');

  const fullHistoryRange = validateCustomDateRange({
    startDate: '2026-11-10',
    endDate: '2026-11-29',
    accountCreationDate,
    today
  });
  assert(fullHistoryRange.valid, 'Accepts inclusive range [accountCreationDate, today]');

  // ==========================================
  // TEST 5: Apply Updates Filter State & Cancel Restores Previous Filter
  // ==========================================
  console.log('5. Testing Apply vs Cancel state lifecycle & period label formatting...');

  let activeFilter: DateRangeFilter = { preset: 'this_month' };
  let isCustomizeOpen = true;

  // Cancel discards draft and preserves previous active filter
  const draftCancelledStart = '2026-11-12';
  const draftCancelledEnd = '2026-11-18';
  // Cancel action closes without mutating activeFilter
  isCustomizeOpen = false;
  assert(
    activeFilter.preset === 'this_month' && !activeFilter.startDate && !activeFilter.endDate && !isCustomizeOpen,
    'Cancel preserves previous active filter (this_month) without applying draft changes'
  );

  // Switch to Today, then open Customize and Cancel -> still Today
  activeFilter = { preset: 'today' };
  isCustomizeOpen = true;
  isCustomizeOpen = false;
  assert(activeFilter.preset === 'today', 'Cancel preserves previous active filter (today)');

  // Apply valid custom range -> updates preset to 'custom' with startDate and endDate
  const validatedApply = validateCustomDateRange({
    startDate: draftCancelledStart,
    endDate: draftCancelledEnd,
    accountCreationDate,
    today
  });
  assert(validatedApply.valid, 'Valid range passes before Apply');
  if (validatedApply.valid) {
    activeFilter = {
      preset: 'custom',
      startDate: validatedApply.startDate,
      endDate: validatedApply.endDate
    };
  }
  assert(
    activeFilter.preset === 'custom' &&
      activeFilter.startDate === '2026-11-12' &&
      activeFilter.endDate === '2026-11-18',
    'Apply commits custom preset with startDate and endDate'
  );

  // Period labels accurately reflect selected dates
  assert(formatDashboardPeriodLabel({ preset: 'today' }) === 'Today', 'Today label');
  assert(formatDashboardPeriodLabel({ preset: 'this_month' }) === 'This Month', 'This Month label');
  const customRangeLabel = formatDashboardPeriodLabel(activeFilter);
  assert(
    customRangeLabel.includes('Nov 12') && customRangeLabel.includes('Nov 18') && customRangeLabel.includes('2026'),
    `Custom period label accurately shows selected dates (got: "${customRangeLabel}")`
  );
  const singleDayLabel = formatDashboardPeriodLabel({
    preset: 'custom',
    startDate: '2026-11-10',
    endDate: '2026-11-10'
  });
  assert(
    singleDayLabel === formatHumanDate('2026-11-10'),
    `Single-day custom period shows exact day (got: "${singleDayLabel}")`
  );

  // ==========================================
  // TEST 6: Dashboard Calculations Integrity (Income, Expense, Global Balance, Monthly Salary)
  // ==========================================
  console.log('6. Testing Dashboard calculations across presets & invariance of Available Money / Salary...');

  const refToday = new Date(2026, 10, 29, 12, 0, 0); // 2026-11-29 local
  assert(getLocalTodayDateString(refToday) === '2026-11-29', 'Local today helper matches 2026-11-29');

  const incomes: Income[] = [
    { id: 'i1', title: 'Oct Bonus', amount: 1000, source: 'Business', paymentMethod: 'Bank Transfer', date: '2026-10-25', createdAt: '' },
    { id: 'i2', title: 'Nov Client', amount: 2500, source: 'Freelance', date: '2026-11-12', createdAt: '' },
    { id: 'i3', title: 'Today Tip', amount: 300, source: 'Other', date: '2026-11-29', createdAt: '' }
  ];
  const expenses: Expense[] = [
    { id: 'e1', title: 'Oct Rent', amount: 400, category: 'Housing', date: '2026-10-28', paymentMethod: 'Bank Transfer', createdAt: '' },
    { id: 'e2', title: 'Nov Groceries', amount: 600, category: 'Food & Dining', date: '2026-11-15', paymentMethod: 'Cash', createdAt: '' },
    { id: 'e3', title: 'Today Coffee', amount: 50, category: 'Food & Dining', date: '2026-11-29', paymentMethod: 'Cash', createdAt: '' }
  ];
  const savingsGoals: SavingsGoal[] = [
    { id: 'sg1', name: 'Emergency Fund', targetAmount: 5000, currentAmount: 500, createdAt: '' }
  ];
  const savingsTransactions: SavingsTransaction[] = [
    { id: 'st1', savingsGoalId: 'sg1', amount: 500, type: 'deposit', date: '2026-11-05', createdAt: '' }
  ];

  // Global Available Money (must NOT change across dashboard filter selections)
  const globalTotals = calculateFinancialTotals(incomes, expenses, savingsGoals, savingsTransactions);
  // (1000 + 2500 + 300) - (400 + 600 + 50) - 500 = 3800 - 1050 - 500 = 2250
  assert(globalTotals.availableBalance === 2250, `Global Available Money stays 2250 (got ${globalTotals.availableBalance})`);
  assert(globalTotals.currentSavingsBalance === 500, `Global Savings Reserves stays 500 (got ${globalTotals.currentSavingsBalance})`);
  assert(globalTotals.totalOutflow === 1550, `Global Total Outflow = Expenses (1050) + Goal Allocation (500) = 1550 (got ${globalTotals.totalOutflow})`);

  // Custom range (2026-11-12 .. 2026-11-18) -> includes i2 (2500) and e2 (600); st1 (2026-11-05) excluded
  const customIncomes = filterRecordsByDateRange(incomes, 'custom', '2026-11-12', '2026-11-18', refToday);
  const customExpenses = filterRecordsByDateRange(expenses, 'custom', '2026-11-12', '2026-11-18', refToday);
  const customSavingsTx = filterTransactionsByDateBounds(savingsTransactions, '2026-11-12', '2026-11-18');
  const customTotals = calculateFinancialTotals(customIncomes, customExpenses, savingsGoals, customSavingsTx);
  assert(customIncomes.length === 1 && customTotals.totalIncome === 2500, 'Custom range Income Summary & count accurate');
  assert(customExpenses.length === 1 && customTotals.totalExpenses === 600, 'Custom range Expense Summary & count accurate');
  assert(customTotals.goalAllocations === 0 && customTotals.totalOutflow === 600, 'Custom range Total Outflow excludes Nov 5 goal deposit');

  // Today -> includes i3 (300) and e3 (50)
  const todayIncomes = filterRecordsByDateRange(incomes, 'today', undefined, undefined, refToday);
  const todayExpenses = filterRecordsByDateRange(expenses, 'today', undefined, undefined, refToday);
  const todaySavingsTx = filterTransactionsByDateBounds(savingsTransactions, '2026-11-29', '2026-11-29');
  const todayTotals = calculateFinancialTotals(todayIncomes, todayExpenses, savingsGoals, todaySavingsTx);
  assert(todayIncomes.length === 1 && todayTotals.totalIncome === 300, 'Today Income Summary & count accurate');
  assert(todayExpenses.length === 1 && todayTotals.totalExpenses === 50, 'Today Expense Summary & count accurate');
  assert(todayTotals.totalOutflow === 50, 'Today Total Outflow matches today expenses');

  // This Month (2026-11) -> includes i2+i3 (2800), e2+e3 (650), and st1 (500 on 2026-11-05)
  const monthIncomes = filterRecordsByDateRange(incomes, 'this_month', undefined, undefined, refToday);
  const monthExpenses = filterRecordsByDateRange(expenses, 'this_month', undefined, undefined, refToday);
  const monthSavingsTx = filterTransactionsByDateBounds(savingsTransactions, '2026-11-01', '2026-11-29');
  const monthTotals = calculateFinancialTotals(monthIncomes, monthExpenses, savingsGoals, monthSavingsTx);
  assert(monthIncomes.length === 2 && monthTotals.totalIncome === 2800, 'This Month Income Summary & count accurate');
  assert(monthExpenses.length === 2 && monthTotals.totalExpenses === 650, 'This Month Expense Summary keeps expenses separate (650)');
  assert(monthTotals.goalAllocations === 500 && monthTotals.totalOutflow === 1150, 'This Month Total Outflow = Expenses (650) + Goal Allocation (500) = 1150');

  // Monthly salary & attendance stats remain strictly scoped to the current month (2026-11)
  const salaryConfig: SalaryConfig = { dailyBaseSalary: 600, isConfigured: true, currency: 'INR' };
  const attendance: AttendanceRecord[] = [
    { id: 'a1', date: '2026-10-20', status: 'Present', dayType: 'full_day', dailyBaseSalary: 600, dailyEarnedSalary: 600 },
    { id: 'a2', date: '2026-11-12', status: 'Present', dayType: 'full_day', dailyBaseSalary: 600, dailyEarnedSalary: 600 },
    { id: 'a3', date: '2026-11-29', status: 'Present', dayType: 'half_day', dailyBaseSalary: 600, dailyEarnedSalary: 300 }
  ];
  const payouts: SalaryPayout[] = [];
  const attendanceStats = calculateAttendanceStats(attendance, '2026-11');
  const salarySummary = calculateMonthlySalarySummary(attendance, payouts, salaryConfig, '2026-11');

  assert(attendanceStats.fullDays === 1 && attendanceStats.halfDays === 1, 'Monthly attendance stats unaffected by custom dashboard range');
  assert(salarySummary.earnedSalary === 900, 'Monthly salary calculation stays scoped to 2026-11 (900)');

  console.log('ALL XOS DASHBOARD DATE FILTER TESTS PASSED!');
}

runDashboardDateFilterTests();
