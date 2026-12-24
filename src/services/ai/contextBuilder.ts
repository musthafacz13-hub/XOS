import {
  AccountTransfer,
  AttendanceRecord,
  DebtRecord,
  DebtRepayment,
  Expense,
  Goal,
  Income,
  SalaryPayout,
  SavingsGoal,
  SavingsTransaction,
  UserSettings
} from '../../types';
import {
  calculateAttendanceStats,
  calculateDebtSummary,
  calculateFinancialTotals,
  calculateMonthlyExpenseTotal,
  calculateMonthlySalarySummary,
  calculateUnifiedGoalTotals,
  isSalaryConfigured,
  resolveAttendanceRecordSalary,
  resolveDebtType,
  resolveDebtsWithRepayments,
  resolveGoalsWithSavings
} from '../../utils/calculations';
import { formatCurrency, getIstTodayString, getMonthString } from '../../utils/formatters';
import { EntryCatalog } from './transactionSchemas';
import { XosModuleKey } from './xosKnowledge';

export interface XOSReadOnlySnapshot {
  settings: UserSettings;
  goals: Goal[];
  expenses: Expense[];
  incomes: Income[];
  attendance: AttendanceRecord[];
  savingsGoals: SavingsGoal[];
  savingsTransactions: SavingsTransaction[];
  salaryPayouts: SalaryPayout[];
  debts?: DebtRecord[];
  debtRepayments?: DebtRepayment[];
  accountTransfers?: AccountTransfer[];
}

export interface DataAvailabilityInfo {
  isHydrated: boolean;
  isHydrating: boolean;
  fetchErrorTables: string[];
}

export interface SessionTurnMemory {
  role: 'user' | 'model';
  text: string;
  modules?: XosModuleKey[];
}

export type TimeScope =
  | 'today'
  | 'this_month'
  | 'last_month'
  | 'this_year'
  | 'all'
  | 'compare_months';

export interface DetectedIntent {
  modules: XosModuleKey[];
  timeScope: TimeScope;
  explicitMonth?: string; // YYYY-MM
  wantsComparison: boolean;
  readOnlyMutationRequested: boolean;
  detectedLanguage: 'ml' | 'en' | 'mixed';
}

const MODULE_KEYWORDS: Record<XosModuleKey, string[]> = {
  expenses: [
    'expense', 'expenses', 'spend', 'spent', 'spending', 'cost', 'costs', 'bill', 'bills', 'recurring',
    'chelav', 'chelavu', 'chilavu', 'chilav', 'poyathu', 'paisa poyi',
    'ചെലവ്', 'ചെലവ', 'ചിലവ്', 'ചിലവ'
  ],
  income: [
    'income', 'incomes', 'earn', 'earned', 'earning', 'earnings', 'revenue', 'inflow', 'cash in', 'freelance',
    'varavu', 'kittiya', 'varumanam',
    'വരവ്', 'വരവ', 'വരുമാനം', 'വരുമാന', 'കിട്ടിയ'
  ],
  attendance: [
    'attendance', 'work', 'worked', 'working', 'shift', 'shifts', 'hours', 'overtime', 'ot',
    'present', 'absent', 'leave', 'holiday', 'check in', 'check out', 'checkin', 'checkout',
    'joli', 'hazir', 'divasam', 'manikkoor', 'cheythu',
    'ജോലി', 'അറ്റൻഡൻസ്', 'ഹാജർ', 'ദിവസം', 'മണിക്കൂർ', 'ഓവർടൈം', 'അവധി'
  ],
  salary: [
    'salary', 'salaries', 'pay', 'payout', 'payouts', 'wage', 'wages', 'payroll', 'base salary', 'addon',
    'add-on', 'hourly', 'rate', 'remaining salary',
    'shambalam', 'sambalam', 'shambala', 'kittanulla salary',
    'ശമ്പളം', 'ശമ്പള', 'വേതനം', 'സാലറി'
  ],
  savings: [
    'saving', 'savings', 'reserve', 'reserves', 'deposit', 'deposits', 'withdraw', 'withdrawal',
    'emergency fund', 'fund', 'funds',
    'sampadyam', 'neekkiveppu',
    'സേവിംഗ്സ്', 'സേവിങ്സ്', 'സേവിങ്', 'സേവിംഗ്', 'സമ്പാദ്യം', 'സമ്പാദ്യ', 'നീക്കിവെപ്പ്'
  ],
  goals: [
    'goal', 'goals', 'financial goal', 'financial goals', 'target', 'targets', 'dream', 'dreams',
    'milestone', 'milestones', 'progress',
    'lakshyam', 'lakshyangal',
    'ലക്ഷ്യം', 'ലക്ഷ്യ', 'ഗോൾ', 'ഗോളു'
  ],
  debt: [
    'debt', 'debts', 'loan', 'loans', 'borrow', 'borrowed', 'lend', 'lent', 'owe', 'owed',
    'receivable', 'receivables', 'payable', 'payables', 'repay', 'repayment', 'overdue',
    'kadam', 'kadangal', 'kodukkanulla', 'kittanulla',
    'കടം', 'കടങ്ങൾ', 'ലോൺ', 'തിരിച്ചു കിട്ടാൻ', 'തിരിച്ചു കൊടുക്കാൻ', 'കിട്ടാനുള്ള', 'കൊടുക്കാനുള്ള'
  ],
  overview: [
    'overview', 'summary', 'balance', 'available money', 'available balance', 'cash flow', 'cashflow',
    'net', 'status', 'financial health', 'how am i doing', 'dashboard', 'overall', 'total',
    'enganeyundu', 'balans',
    'ബാലൻസ്', 'ആകെ', 'സമ്മറി', 'എങ്ങനെയുണ്ട്', 'സ്ഥിതി'
  ],
  app_help: [
    'how does', 'how do i', 'how to', 'what is xos', 'what is ovelis', 'ovelis', 'explain', 'feature', 'module', 'settings',
    'export', 'pdf', 'backup', 'reset', 'currency', 'timezone', 'ist', 'help', 'guide',
    'engane', 'enthanu',
    'എങ്ങനെ', 'എന്താണ്', 'സഹായം', 'സെറ്റിംഗ്സ്'
  ]
};

const COMPARE_KEYWORDS = [
  'compare', 'comparison', 'vs', 'versus', 'difference', 'more than last', 'less than last',
  'better than', 'worse than', 'change from', 'trend',
  'tharatamyam', 'vyathyasam', 'munnathe',
  'താരതമ്യം', 'വ്യത്യാസം', 'മുൻപത്തെ'
];

const LAST_MONTH_KEYWORDS = [
  'last month', 'previous month', 'prev month', 'prior month',
  'kazhinja masam', 'kazhinja maasam',
  'കഴിഞ്ഞ മാസം', 'കഴിഞ്ഞമാസം'
];

const THIS_MONTH_KEYWORDS = [
  'this month', 'current month', 'monthly',
  'ee masam', 'ee maasam', 'ee month',
  'ഈ മാസം', 'ഈമാസം'
];

const TODAY_KEYWORDS = ['today', 'innu', 'ഇന്ന്'];
const THIS_YEAR_KEYWORDS = ['this year', 'yearly', 'annual', 'ee varsham', 'ഈ വർഷം'];
const ALL_TIME_KEYWORDS = ['all time', 'all-time', 'overall history', 'ever', 'ആകെ എല്ലാം'];

const MUTATION_KEYWORDS = [
  'add ', 'create ', 'log ', 'record ', 'delete ', 'remove ', 'erase ', 'edit ', 'update ', 'change ', 'reset ',
  'ചേർക്ക', 'ഡിലീറ്റ്', 'നീക്കം', 'മാറ്റു', 'റീസെറ്റ്'
];

const ASCII_ONLY_REGEX = /^[\x00-\x7F]+$/;
const BOUNDARY_REGEX_CACHE = new Map<string, RegExp>();

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasKeywordMatch(haystack: string, keyword: string): boolean {
  if (ASCII_ONLY_REGEX.test(keyword)) {
    const trimmed = keyword.trim();
    if (!trimmed) return false;
    let regex = BOUNDARY_REGEX_CACHE.get(trimmed);
    if (!regex) {
      regex = new RegExp(`\\b${escapeRegex(trimmed)}\\b`, 'i');
      BOUNDARY_REGEX_CACHE.set(trimmed, regex);
    }
    return regex.test(haystack);
  }
  return haystack.includes(keyword);
}

function containsAny(haystack: string, needles: string[]): boolean {
  return needles.some(keyword => hasKeywordMatch(haystack, keyword));
}

function getPreviousMonthString(monthStr: string): string {
  const [yStr, mStr] = monthStr.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    return getMonthString();
  }
  const d = new Date(Date.UTC(year, month - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

const UNRELIABLE_PROFILE_NAMES = new Set([
  'xos user',
  'ovelis user',
  'my workspace',
  'workspace',
  'user',
  'guest',
  'admin',
  'default user'
]);

export function extractReliableProfileName(rawName: unknown): {
  fullName?: string;
  firstName?: string;
} {
  if (typeof rawName !== 'string') return {};
  const cleaned = rawName.replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.includes('@') || UNRELIABLE_PROFILE_NAMES.has(cleaned.toLowerCase())) {
    return {};
  }
  const firstToken = cleaned.split(/\s+/)[0]?.replace(/^[^\p{L}]+|[^\p{L}'’-]+$/gu, '') || '';
  if (firstToken.length < 2 || firstToken.length > 30 || !/\p{L}/u.test(firstToken)) {
    return {};
  }
  return {
    fullName: cleaned.slice(0, 60),
    firstName: firstToken
  };
}

const MANGLISH_HINTS = [
  'ee', 'ente', 'ethra', 'aanu', 'aayi', 'und', 'undu', 'undo', 'cheythu',
  'chelav', 'chilav', 'shambalam', 'sambalam', 'kittan', 'kittanund',
  'varavu', 'varumanam', 'paisa', 'enganeyundu', 'engane', 'enthanu',
  'masam', 'maasam', 'masathile', 'kazhinja', 'tharan', 'kodukkan', 'joli',
  'namaskaram', 'sukhamano', 'parayu', 'sahayikk', 'divasam',
  'innu', 'innale', 'rupa', 'cheyyu', 'cherkku', 'adichu'
];

function detectLanguageFromText(text: string): 'ml' | 'en' | 'mixed' {
  const hasMalayalamScript = /[\u0D00-\u0D7F]/.test(text);
  const hasLatin = /[A-Za-z]{2,}/.test(text);
  if (hasMalayalamScript && hasLatin) return 'mixed';
  if (hasMalayalamScript) return 'ml';
  if (containsAny(text, MANGLISH_HINTS)) {
    return 'mixed';
  }
  return 'en';
}

export function detectQueryIntent(
  query: string,
  previousTurnModules: XosModuleKey[] = []
): DetectedIntent {
  const normalized = query.trim().toLowerCase();
  const matched = new Set<XosModuleKey>();

  (Object.keys(MODULE_KEYWORDS) as XosModuleKey[]).forEach((mod) => {
    if (containsAny(normalized, MODULE_KEYWORDS[mod])) {
      matched.add(mod);
    }
  });

  // Avoid pulling overview solely from generic "total" when a specific module already matched
  if (matched.size > 1 && matched.has('overview') && /\btotal\b/i.test(normalized)) {
    const hasDedicatedOverviewCue = containsAny(normalized, [
      'overview', 'summary', 'available money', 'available balance', 'cash flow', 'cashflow',
      'financial health', 'how am i doing', 'dashboard', 'overall', 'net'
    ]);
    if (!hasDedicatedOverviewCue) {
      matched.delete('overview');
    }
  }

  // Salary queries benefit from attendance context
  if (matched.has('salary')) {
    matched.add('attendance');
  }

  const wantsComparison = containsAny(normalized, COMPARE_KEYWORDS);
  let timeScope: TimeScope = 'this_month';
  let explicitMonth: string | undefined;

  const isoMonthMatch = /\b(20\d{2})-(0[1-9]|1[0-2])\b/.exec(normalized);
  if (isoMonthMatch) {
    explicitMonth = `${isoMonthMatch[1]}-${isoMonthMatch[2]}`;
    timeScope = 'this_month';
  } else if (wantsComparison) {
    timeScope = 'compare_months';
  } else if (containsAny(normalized, LAST_MONTH_KEYWORDS)) {
    timeScope = 'last_month';
  } else if (containsAny(normalized, TODAY_KEYWORDS)) {
    timeScope = 'today';
  } else if (containsAny(normalized, THIS_YEAR_KEYWORDS)) {
    timeScope = 'this_year';
  } else if (containsAny(normalized, ALL_TIME_KEYWORDS)) {
    timeScope = 'all';
  } else if (containsAny(normalized, THIS_MONTH_KEYWORDS)) {
    timeScope = 'this_month';
  }

  // Follow-up topic inheritance when the current query is a brief refinement (e.g., "what about last month?")
  if (matched.size === 0 && previousTurnModules.length > 0) {
    const isShortFollowUp =
      normalized.length <= 90 &&
      (wantsComparison ||
        timeScope !== 'this_month' ||
        containsAny(normalized, [
          'what about', 'how about', 'and', 'that', 'those', 'more', 'details', 'breakdown', 'why',
          'അത്', 'കൂടുതൽ', 'വിവരങ്ങൾ', 'എന്തുകൊണ്ട്', 'ബാക്കി', 'pinne', 'athu'
        ]));
    if (isShortFollowUp) {
      previousTurnModules.forEach(m => matched.add(m));
    }
  }

  // Greeting or broad overview query without specific module
  const isGreetingOnly = /^(hi|hello|hey|good morning|good afternoon|good evening|namaskaram|ഹായ്|ഹലോ|നമസ്കാരം)[!.\s?]*$/i.test(
    query.trim()
  );

  if (matched.size === 0) {
    matched.add('overview');
  }

  // Keep greeting context lightweight
  const modules: XosModuleKey[] = isGreetingOnly ? ['overview'] : Array.from(matched);

  const readOnlyMutationRequested =
    !normalized.startsWith('how ') &&
    !normalized.includes('how do i') &&
    !normalized.includes('how to') &&
    !normalized.includes('എങ്ങനെ') &&
    containsAny(normalized, MUTATION_KEYWORDS);

  return {
    modules,
    timeScope,
    explicitMonth,
    wantsComparison,
    readOnlyMutationRequested,
    detectedLanguage: detectLanguageFromText(query)
  };
}

export interface SelectiveXosContext {
  selectedModules: XosModuleKey[];
  intent: DetectedIntent;
  groundedContext: Record<string, unknown>;
}

function summarizeExpensesByCategory(
  items: Expense[],
  fmt: (amount: number) => string
): Array<{ category: string; total: number; totalFormatted: string; count: number }> {
  const categoryMap = new Map<string, { total: number; count: number }>();
  for (const exp of items) {
    const cat = exp.category || 'Other';
    const entry = categoryMap.get(cat) || { total: 0, count: 0 };
    entry.total += Number(exp.amount) || 0;
    entry.count += 1;
    categoryMap.set(cat, entry);
  }
  return Array.from(categoryMap.entries())
    .map(([category, info]) => ({
      category,
      total: Number(info.total.toFixed(2)),
      totalFormatted: fmt(info.total),
      count: info.count
    }))
    .sort((a, b) => b.total - a.total);
}

export function buildSelectiveXosContext(params: {
  query: string;
  data: XOSReadOnlySnapshot;
  recentTurns?: SessionTurnMemory[];
  now?: Date;
  dataAvailability?: DataAvailabilityInfo;
}): SelectiveXosContext {
  const now = params.now || new Date();
  const todayIst = getIstTodayString(now);
  const currentMonth = todayIst.slice(0, 7);
  const currentYear = todayIst.slice(0, 4);
  const lastMonth = getPreviousMonthString(currentMonth);
  const currency = params.data.settings.currency || 'INR';

  const lastUserTurnWithModules = [...(params.recentTurns || [])]
    .reverse()
    .find(t => t.role === 'user' && Array.isArray(t.modules) && t.modules.length > 0);

  const intent = detectQueryIntent(params.query, lastUserTurnWithModules?.modules || []);
  const targetMonth =
    intent.explicitMonth || (intent.timeScope === 'last_month' ? lastMonth : currentMonth);

  const fmt = (amount: number) => formatCurrency(amount, currency);

  // Exclude savings linked to archived goals (consistent with DashboardView & ReportsView)
  const archivedGoalSavingsIds = new Set(
    params.data.goals
      .filter(g => g.status === 'Archived' && g.savingsGoalId)
      .map(g => g.savingsGoalId as string)
  );
  const activeSavingsGoals = params.data.savingsGoals.filter(
    sg => !sg.isArchived && !archivedGoalSavingsIds.has(sg.id)
  );

  const modulesSet = new Set<XosModuleKey>(intent.modules);
  const reliableName = extractReliableProfileName(params.data.settings.profile.name);
  const [curYearNum, curMonthNum, curDayNum] = todayIst.split('-').map(Number);
  const daysInCurrentMonth =
    Number.isInteger(curYearNum) && Number.isInteger(curMonthNum)
      ? new Date(Date.UTC(curYearNum, curMonthNum, 0)).getUTCDate()
      : 30;
  const currentMonthInProgress = Number.isInteger(curDayNum) ? curDayNum < daysInCurrentMonth : true;
  const debtsList = params.data.debts || [];
  const debtRepaymentsList = params.data.debtRepayments || [];
  const accountTransfersList = params.data.accountTransfers || [];

  const payload: Record<string, unknown> = {
    workspace: {
      ...(reliableName.fullName ? { userName: reliableName.fullName } : {}),
      ...(reliableName.firstName ? { firstName: reliableName.firstName } : {}),
      currency,
      todayIst,
      currentMonth,
      currentMonthInProgress,
      monthDayProgress: `${curDayNum || 1}/${daysInCurrentMonth}`,
      lastMonth,
      targetMonth,
      timeScope: intent.timeScope,
      selectedModules: intent.modules,
      readOnlyMutationRequested: intent.readOnlyMutationRequested,
      ...(params.dataAvailability ? { dataAvailability: params.dataAvailability } : {})
    }
  };

  if (modulesSet.has('overview')) {
    const globalTotals = calculateFinancialTotals(
      params.data.incomes,
      params.data.expenses,
      activeSavingsGoals,
      params.data.savingsTransactions,
      { debts: debtsList, debtRepayments: debtRepaymentsList, accountTransfers: accountTransfersList }
    );
    const monthExpensesList = params.data.expenses.filter(
      e => typeof e.date === 'string' && e.date.startsWith(targetMonth)
    );
    const monthIncomesList = params.data.incomes.filter(
      i => typeof i.date === 'string' && i.date.startsWith(targetMonth)
    );
    const monthSavingsTxList = params.data.savingsTransactions.filter(
      tx => typeof tx.date === 'string' && tx.date.startsWith(targetMonth)
    );
    const monthDebtRepaymentsList = debtRepaymentsList.filter(
      rep => typeof rep.date === 'string' && rep.date.startsWith(targetMonth)
    );
    const monthTransfersList = accountTransfersList.filter(
      tx => typeof tx.date === 'string' && tx.date.startsWith(targetMonth)
    );
    const monthTotals = calculateFinancialTotals(
      monthIncomesList,
      monthExpensesList,
      activeSavingsGoals,
      monthSavingsTxList,
      { debts: debtsList, debtRepayments: monthDebtRepaymentsList, accountTransfers: monthTransfersList }
    );
    const monthExpenses = monthTotals.totalExpenses;
    const lastMonthExpenses = calculateMonthlyExpenseTotal(params.data.expenses, lastMonth);
    const monthIncomes = monthTotals.totalIncome;
    const lastMonthIncomes = params.data.incomes
      .filter(i => typeof i.date === 'string' && i.date.startsWith(lastMonth))
      .reduce((sum, i) => sum + (Number(i.amount) || 0), 0);
    const salarySummary = calculateMonthlySalarySummary(
      params.data.attendance,
      params.data.salaryPayouts,
      params.data.settings.salaryConfig,
      currentMonth
    );
    const resolvedGoals = resolveGoalsWithSavings(params.data.goals, params.data.savingsGoals);
    const goalTotals = calculateUnifiedGoalTotals(resolvedGoals);
    const debtSummary = calculateDebtSummary(debtsList, debtRepaymentsList);

    payload.overview = {
      availableBalance: globalTotals.availableBalance,
      availableBalanceFormatted: fmt(globalTotals.availableBalance),
      totalLiquidBeforeSavings: globalTotals.accountBalances.totalLiquidBeforeSavings,
      totalLiquidBeforeSavingsFormatted: fmt(globalTotals.accountBalances.totalLiquidBeforeSavings),
      totalSavingsBalance: globalTotals.currentSavingsBalance,
      totalSavingsBalanceFormatted: fmt(globalTotals.currentSavingsBalance),
      allTimeTotalIncome: globalTotals.totalIncome,
      allTimeTotalIncomeFormatted: fmt(globalTotals.totalIncome),
      allTimeTotalExpenses: globalTotals.totalExpenses,
      allTimeTotalExpensesFormatted: fmt(globalTotals.totalExpenses),
      allTimeCashExpenses: globalTotals.cashExpenses,
      allTimeCashExpensesFormatted: fmt(globalTotals.cashExpenses),
      allTimeCreditPurchaseExpenses: globalTotals.creditPurchaseExpenses,
      allTimeCreditPurchaseExpensesFormatted: fmt(globalTotals.creditPurchaseExpenses),
      allTimeDebtRepaymentOutflow: globalTotals.debtRepaymentOutflow,
      allTimeDebtRepaymentOutflowFormatted: fmt(globalTotals.debtRepaymentOutflow),
      allTimeCreditCardExpenses: globalTotals.creditCardExpenses,
      allTimeCreditCardExpensesFormatted: fmt(globalTotals.creditCardExpenses),
      allTimeCreditCardRepaymentOutflow: globalTotals.creditCardRepaymentOutflow,
      allTimeCreditCardRepaymentOutflowFormatted: fmt(globalTotals.creditCardRepaymentOutflow),
      accountBalances: {
        cash: globalTotals.accountBalances.cash,
        cashFormatted: fmt(globalTotals.accountBalances.cash),
        bank: globalTotals.accountBalances.bank,
        bankFormatted: fmt(globalTotals.accountBalances.bank),
        digitalWallet: globalTotals.accountBalances.digitalWallet,
        digitalWalletFormatted: fmt(globalTotals.accountBalances.digitalWallet),
        creditCardOutstanding: globalTotals.accountBalances.creditCardOutstanding,
        creditCardOutstandingFormatted: fmt(globalTotals.accountBalances.creditCardOutstanding),
        savingsReserveAllocated: globalTotals.accountBalances.savingsReserveAllocated,
        unattributedSavingsReserve: globalTotals.accountBalances.unattributedSavingsReserve,
        hasNegativeAccountBalances: globalTotals.hasNegativeAccountBalances,
        ...(globalTotals.hasNegativeAccountBalances
          ? {
              rawCash: globalTotals.accountBalances.rawCash,
              rawBank: globalTotals.accountBalances.rawBank,
              rawDigitalWallet: globalTotals.accountBalances.rawDigitalWallet,
              accountDeficits: globalTotals.accountBalances.accountDeficits
            }
          : {}),
        ...(globalTotals.savingsReserveShortfall > 0
          ? { savingsReserveShortfall: globalTotals.savingsReserveShortfall }
          : {})
      },
      allTimeGoalAllocations: globalTotals.goalAllocations,
      allTimeGoalAllocationsFormatted: fmt(globalTotals.goalAllocations),
      allTimeTotalOutflow: globalTotals.totalOutflow,
      allTimeTotalOutflowFormatted: fmt(globalTotals.totalOutflow),
      allTimeNetCashFlow: globalTotals.netCashFlow,
      allTimeNetCashFlowFormatted: fmt(globalTotals.netCashFlow),
      targetMonthIncome: monthTotals.totalIncome,
      targetMonthIncomeFormatted: fmt(monthIncomes),
      lastMonthIncome: Number(lastMonthIncomes.toFixed(2)),
      lastMonthIncomeFormatted: fmt(lastMonthIncomes),
      targetMonthExpenses: monthExpenses,
      targetMonthExpensesFormatted: fmt(monthExpenses),
      targetMonthCashExpenses: monthTotals.cashExpenses,
      targetMonthCashExpensesFormatted: fmt(monthTotals.cashExpenses),
      targetMonthCreditPurchaseExpenses: monthTotals.creditPurchaseExpenses,
      targetMonthCreditPurchaseExpensesFormatted: fmt(monthTotals.creditPurchaseExpenses),
      targetMonthDebtRepaymentOutflow: monthTotals.debtRepaymentOutflow,
      targetMonthDebtRepaymentOutflowFormatted: fmt(monthTotals.debtRepaymentOutflow),
      lastMonthExpenses,
      lastMonthExpensesFormatted: fmt(lastMonthExpenses),
      targetMonthNetCashFlow: monthTotals.netCashFlow,
      targetMonthNetCashFlowFormatted: fmt(monthTotals.netCashFlow),
      activeGoalsCount: goalTotals.activeGoalsCount,
      completedGoalsCount: goalTotals.completedGoalsCount,
      salaryConfigured: isSalaryConfigured(params.data.settings.salaryConfig),
      currentMonthEarnedSalary: salarySummary.earnedSalary,
      currentMonthEarnedSalaryFormatted: fmt(salarySummary.earnedSalary),
      currentMonthFullDays: salarySummary.fullDays,
      currentMonthHalfDays: salarySummary.halfDays,
      ...(debtsList.length > 0
        ? {
            debtOverview: {
              outstandingReceivables: debtSummary.outstandingReceivables,
              outstandingReceivablesFormatted: fmt(debtSummary.outstandingReceivables),
              outstandingPayables: debtSummary.outstandingPayables,
              outstandingPayablesFormatted: fmt(debtSummary.outstandingPayables),
              activeReceivableCount: debtSummary.activeReceivableCount,
              activePayableCount: debtSummary.activePayableCount
            }
          }
        : {}),
      recordCounts: {
        expenses: params.data.expenses.length,
        incomes: params.data.incomes.length,
        attendance: params.data.attendance.length,
        savingsGoals: activeSavingsGoals.length,
        goals: resolvedGoals.length,
        debts: debtsList.length,
        debtRepayments: debtRepaymentsList.length
      }
    };
  }

  if (modulesSet.has('expenses')) {
    const scopeFilter =
      intent.timeScope === 'today'
        ? 'today'
        : intent.timeScope === 'this_year'
          ? 'this_year'
          : intent.timeScope === 'all'
            ? 'all'
            : null;

    const targetExpenses =
      scopeFilter === 'today'
        ? params.data.expenses.filter(e => e.date === todayIst)
        : scopeFilter === 'this_year'
          ? params.data.expenses.filter(e => typeof e.date === 'string' && e.date.startsWith(currentYear))
          : scopeFilter === 'all'
            ? params.data.expenses
            : params.data.expenses.filter(e => typeof e.date === 'string' && e.date.startsWith(targetMonth));

    const total = Number(
      targetExpenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0).toFixed(2)
    );
    const allTimeTotal = Number(
      params.data.expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0).toFixed(2)
    );
    const prevMonthTotal = calculateMonthlyExpenseTotal(params.data.expenses, lastMonth);
    const currentMonthTotal = calculateMonthlyExpenseTotal(params.data.expenses, currentMonth);

    const debtById = new Map(debtsList.map(d => [d.id, d]));
    let recurringCount = 0;
    let debtLinkedExpenseCount = 0;
    let debtLinkedExpenseTotal = 0;
    let moneyLentOriginCount = 0;
    let moneyLentOriginTotal = 0;
    let creditPurchaseOriginCount = 0;
    let creditPurchaseOriginTotal = 0;
    for (const exp of targetExpenses) {
      if (exp.isRecurring) recurringCount += 1;
      if (exp.debtRepaymentId) {
        debtLinkedExpenseCount += 1;
        debtLinkedExpenseTotal += Number(exp.amount) || 0;
      }
      if (exp.debtOriginId) {
        const originDebt = debtById.get(exp.debtOriginId);
        const isMoneyLentOrigin = originDebt
          ? resolveDebtType(originDebt) === 'money_lent'
          : exp.category === 'Debt';
        if (isMoneyLentOrigin) {
          moneyLentOriginCount += 1;
          moneyLentOriginTotal += Number(exp.amount) || 0;
        } else {
          creditPurchaseOriginCount += 1;
          creditPurchaseOriginTotal += Number(exp.amount) || 0;
        }
      }
    }

    const byCategory = summarizeExpensesByCategory(targetExpenses, fmt);

    const recentTransactions = [...targetExpenses]
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .slice(0, 15)
      .map(e => ({
        title: e.title,
        amount: e.amount,
        amountFormatted: fmt(e.amount),
        category: e.category,
        date: e.date,
        paymentMethod: e.paymentMethod,
        isRecurring: Boolean(e.isRecurring),
        fromNote: Boolean(e.sourceNoteId),
        linkedToDebtRepayment: Boolean(e.debtRepaymentId),
        linkedToDebtOrigin: Boolean(e.debtOriginId)
      }));

    const recentAllTimeTransactions =
      targetExpenses.length === 0 && params.data.expenses.length > 0
        ? [...params.data.expenses]
            .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
            .slice(0, 8)
            .map(e => ({
              title: e.title,
              amount: e.amount,
              amountFormatted: fmt(e.amount),
              category: e.category,
              date: e.date,
              paymentMethod: e.paymentMethod,
              isRecurring: Boolean(e.isRecurring),
              fromNote: Boolean(e.sourceNoteId),
              linkedToDebtRepayment: Boolean(e.debtRepaymentId),
              linkedToDebtOrigin: Boolean(e.debtOriginId)
            }))
        : undefined;

    payload.expenses = {
      scope: scopeFilter || targetMonth,
      transactionCount: targetExpenses.length,
      omittedTransactionsCount: Math.max(0, targetExpenses.length - recentTransactions.length),
      total,
      totalFormatted: fmt(total),
      recurringTransactionsCount: recurringCount,
      ...(debtLinkedExpenseCount > 0
        ? {
            debtRepaymentLinkedCount: debtLinkedExpenseCount,
            debtRepaymentLinkedTotalFormatted: fmt(debtLinkedExpenseTotal)
          }
        : {}),
      ...(moneyLentOriginCount > 0
        ? {
            moneyLentOriginCount,
            moneyLentOriginTotalFormatted: fmt(moneyLentOriginTotal)
          }
        : {}),
      ...(creditPurchaseOriginCount > 0
        ? {
            creditPurchaseOriginCount,
            creditPurchaseOriginTotalFormatted: fmt(creditPurchaseOriginTotal)
          }
        : {}),
      byCategory,
      allTime: {
        transactionCount: params.data.expenses.length,
        total: allTimeTotal,
        totalFormatted: fmt(allTimeTotal),
        topCategories: summarizeExpensesByCategory(params.data.expenses, fmt).slice(0, 8)
      },
      monthComparison: {
        currentMonth,
        currentMonthInProgress,
        currentMonthTotal,
        currentMonthTotalFormatted: fmt(currentMonthTotal),
        lastMonth,
        lastMonthTotal: prevMonthTotal,
        lastMonthTotalFormatted: fmt(prevMonthTotal),
        differenceFromLastMonth: Number((currentMonthTotal - prevMonthTotal).toFixed(2)),
        differenceFormatted: fmt(currentMonthTotal - prevMonthTotal)
      },
      recentTransactions,
      ...(recentAllTimeTransactions ? { recentAllTimeTransactions } : {})
    };
  }

  if (modulesSet.has('income')) {
    const scopeFilter =
      intent.timeScope === 'today'
        ? 'today'
        : intent.timeScope === 'this_year'
          ? 'this_year'
          : intent.timeScope === 'all'
            ? 'all'
            : null;

    const targetIncomes =
      scopeFilter === 'today'
        ? params.data.incomes.filter(i => i.date === todayIst)
        : scopeFilter === 'this_year'
          ? params.data.incomes.filter(i => typeof i.date === 'string' && i.date.startsWith(currentYear))
          : scopeFilter === 'all'
            ? params.data.incomes
            : params.data.incomes.filter(i => typeof i.date === 'string' && i.date.startsWith(targetMonth));

    const total = Number(
      targetIncomes.reduce((sum, i) => sum + (Number(i.amount) || 0), 0).toFixed(2)
    );
    const allTimeTotal = Number(
      params.data.incomes.reduce((sum, i) => sum + (Number(i.amount) || 0), 0).toFixed(2)
    );
    const salaryLinkedTotal = Number(
      targetIncomes
        .filter(i => Boolean(i.salaryPayoutId) || i.source === 'Salary')
        .reduce((sum, i) => sum + (Number(i.amount) || 0), 0)
        .toFixed(2)
    );
    const otherIncomeTotal = Number((total - salaryLinkedTotal).toFixed(2));
    const prevMonthTotal = Number(
      params.data.incomes
        .filter(i => typeof i.date === 'string' && i.date.startsWith(lastMonth))
        .reduce((sum, i) => sum + (Number(i.amount) || 0), 0)
        .toFixed(2)
    );
    const currentMonthTotal = Number(
      params.data.incomes
        .filter(i => typeof i.date === 'string' && i.date.startsWith(currentMonth))
        .reduce((sum, i) => sum + (Number(i.amount) || 0), 0)
        .toFixed(2)
    );

    const sourceMap = new Map<string, { total: number; count: number }>();
    for (const inc of targetIncomes) {
      const src = inc.source || 'Other';
      const entry = sourceMap.get(src) || { total: 0, count: 0 };
      entry.total += Number(inc.amount) || 0;
      entry.count += 1;
      sourceMap.set(src, entry);
    }

    const bySource = Array.from(sourceMap.entries())
      .map(([source, info]) => ({
        source,
        total: Number(info.total.toFixed(2)),
        totalFormatted: fmt(info.total),
        count: info.count
      }))
      .sort((a, b) => b.total - a.total);

    const recentEntries = [...targetIncomes]
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .slice(0, 12)
      .map(i => ({
        title: i.title,
        amount: i.amount,
        amountFormatted: fmt(i.amount),
        source: i.source,
        date: i.date,
        paymentMethod: i.paymentMethod || 'Unassigned (Cash fallback)',
        syncedFromSalaryPayout: Boolean(i.salaryPayoutId),
        linkedToDebtRepayment: Boolean(i.debtRepaymentId),
        linkedToDebtOrigin: Boolean(i.debtOriginId)
      }));

    const recentAllTimeEntries =
      targetIncomes.length === 0 && params.data.incomes.length > 0
        ? [...params.data.incomes]
            .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
            .slice(0, 8)
            .map(i => ({
              title: i.title,
              amount: i.amount,
              amountFormatted: fmt(i.amount),
              source: i.source,
              date: i.date,
              syncedFromSalaryPayout: Boolean(i.salaryPayoutId),
              linkedToDebtRepayment: Boolean(i.debtRepaymentId),
              linkedToDebtOrigin: Boolean(i.debtOriginId)
            }))
        : undefined;

    const debtLinkedIncomeCount = targetIncomes.filter(i => Boolean(i.debtRepaymentId)).length;
    const debtLinkedIncomeTotal = Number(
      targetIncomes
        .filter(i => Boolean(i.debtRepaymentId))
        .reduce((sum, i) => sum + (Number(i.amount) || 0), 0)
        .toFixed(2)
    );
    const debtBorrowedOriginCount = targetIncomes.filter(i => Boolean(i.debtOriginId)).length;
    const debtBorrowedOriginTotal = Number(
      targetIncomes
        .filter(i => Boolean(i.debtOriginId))
        .reduce((sum, i) => sum + (Number(i.amount) || 0), 0)
        .toFixed(2)
    );

    payload.income = {
      scope: scopeFilter || targetMonth,
      entryCount: targetIncomes.length,
      omittedEntriesCount: Math.max(0, targetIncomes.length - recentEntries.length),
      total,
      totalFormatted: fmt(total),
      salaryLinkedTotal,
      salaryLinkedTotalFormatted: fmt(salaryLinkedTotal),
      otherIncomeTotal,
      otherIncomeTotalFormatted: fmt(otherIncomeTotal),
      ...(debtLinkedIncomeCount > 0
        ? {
            debtRepaymentLinkedCount: debtLinkedIncomeCount,
            debtRepaymentLinkedTotalFormatted: fmt(debtLinkedIncomeTotal)
          }
        : {}),
      ...(debtBorrowedOriginCount > 0
        ? {
            debtBorrowedOriginCount,
            debtBorrowedOriginTotalFormatted: fmt(debtBorrowedOriginTotal)
          }
        : {}),
      bySource,
      allTime: {
        entryCount: params.data.incomes.length,
        total: allTimeTotal,
        totalFormatted: fmt(allTimeTotal)
      },
      monthComparison: {
        currentMonth,
        currentMonthInProgress,
        currentMonthTotal,
        currentMonthTotalFormatted: fmt(currentMonthTotal),
        lastMonth,
        lastMonthTotal: prevMonthTotal,
        lastMonthTotalFormatted: fmt(prevMonthTotal)
      },
      recentEntries,
      ...(recentAllTimeEntries ? { recentAllTimeEntries } : {})
    };
  }

  if (modulesSet.has('attendance') || modulesSet.has('salary')) {
    const cfg = params.data.settings.salaryConfig;
    const configured = isSalaryConfigured(cfg);

    if (modulesSet.has('attendance')) {
      const targetStats = calculateAttendanceStats(params.data.attendance, targetMonth);
      const prevStats = calculateAttendanceStats(params.data.attendance, lastMonth);

      const recentAttendance = params.data.attendance
        .filter(r => typeof r.date === 'string' && r.date.startsWith(targetMonth))
        .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
        .slice(0, 12)
        .map(r => {
          const resolved = resolveAttendanceRecordSalary(r, cfg);
          return {
            date: r.date,
            status: r.status,
            dayType: resolved.dayType ?? null,
            dailyEarnedSalary: resolved.earnedSalary,
            dailyEarnedFormatted: fmt(resolved.earnedSalary)
          };
        });

      payload.attendance = {
        targetMonth,
        targetMonthInProgress: targetMonth === currentMonth ? currentMonthInProgress : false,
        workScheduleExpectedDaysConfigured: false,
        missingDaysNote:
          'Only logged Present (full/half), Absent, and Holiday records exist; unlogged days are NOT Leave unless status is explicitly Leave.',
        stats: targetStats,
        previousMonth: lastMonth,
        previousMonthStats: prevStats,
        recentRecords: recentAttendance
      };
    }

    if (modulesSet.has('salary')) {
      const targetSummary = calculateMonthlySalarySummary(
        params.data.attendance,
        params.data.salaryPayouts,
        cfg,
        targetMonth
      );
      const prevSummary = calculateMonthlySalarySummary(
        params.data.attendance,
        params.data.salaryPayouts,
        cfg,
        lastMonth
      );

      payload.salary = {
        isConfigured: configured,
        configuredRates: configured
          ? {
              dailySalary: cfg.dailyBaseSalary,
              dailySalaryFormatted: fmt(cfg.dailyBaseSalary || 0)
            }
          : null,
        targetMonth,
        summary: {
          earnedSalary: targetSummary.earnedSalary,
          earnedSalaryFormatted: fmt(targetSummary.earnedSalary),
          fullDays: targetSummary.fullDays,
          halfDays: targetSummary.halfDays,
          presentDays: targetSummary.presentDays,
          absentDays: targetSummary.absentDays,
          holidayDays: targetSummary.holidayDays,
          leaveDays: targetSummary.leaveDays,
          recordCount: targetSummary.recordCount
        },
        previousMonthSummary: {
          periodMonth: lastMonth,
          earnedSalary: prevSummary.earnedSalary,
          earnedSalaryFormatted: fmt(prevSummary.earnedSalary),
          fullDays: prevSummary.fullDays,
          halfDays: prevSummary.halfDays,
          absentDays: prevSummary.absentDays,
          holidayDays: prevSummary.holidayDays
        }
      };
    }
  }

  if (modulesSet.has('savings') || modulesSet.has('goals')) {
    const resolvedGoals = resolveGoalsWithSavings(params.data.goals, params.data.savingsGoals);
    const goalTotals = calculateUnifiedGoalTotals(resolvedGoals);
    const globalTotals = calculateFinancialTotals(
      params.data.incomes,
      params.data.expenses,
      activeSavingsGoals,
      params.data.savingsTransactions,
      { debts: debtsList, debtRepayments: debtRepaymentsList, accountTransfers: accountTransfersList }
    );

    if (modulesSet.has('goals')) {
      const displayedGoals = resolvedGoals.slice(0, 20);
      payload.goals = {
        totals: {
          ...goalTotals,
          totalTargetFormatted: fmt(goalTotals.totalTargetAmount),
          totalSavedFormatted: fmt(goalTotals.totalSavedAmount),
          totalRemainingFormatted: fmt(goalTotals.totalRemainingAmount),
          omittedGoalsCount: Math.max(0, resolvedGoals.length - displayedGoals.length)
        },
        items: displayedGoals.map(item => ({
          title: item.goal.title,
          category: item.goal.category,
          priority: item.goal.priority,
          status: item.goal.status,
          targetAmount: item.targetAmount,
          targetAmountFormatted: fmt(item.targetAmount),
          savedAmount: item.savedAmount,
          savedAmountFormatted: fmt(item.savedAmount),
          remainingAmount: item.remainingAmount,
          remainingAmountFormatted: fmt(item.remainingAmount),
          progressPercentage: item.progressPercentage,
          isCompleted: item.isCompleted,
          isPaused: item.isPaused,
          targetDate: item.goal.targetDate || null
        }))
      };
    }

    if (modulesSet.has('savings')) {
      const totalDeposits = params.data.savingsTransactions
        .filter(t => t.type === 'deposit')
        .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
      const totalWithdrawals = params.data.savingsTransactions
        .filter(t => t.type === 'withdrawal')
        .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);

      const displayedReserves = activeSavingsGoals.slice(0, 20);
      payload.savings = {
        totalActiveReserves: globalTotals.currentSavingsBalance,
        totalActiveReservesFormatted: fmt(globalTotals.currentSavingsBalance),
        activeReservesCount: activeSavingsGoals.length,
        omittedReservesCount: Math.max(0, activeSavingsGoals.length - displayedReserves.length),
        availableBalance: globalTotals.availableBalance,
        availableBalanceFormatted: fmt(globalTotals.availableBalance),
        availableCashAfterSavings: globalTotals.availableBalance,
        availableCashAfterSavingsFormatted: fmt(globalTotals.availableBalance),
        ...(globalTotals.savingsReserveShortfall > 0
          ? {
              savingsReserveShortfall: globalTotals.savingsReserveShortfall,
              savingsReserveShortfallFormatted: fmt(globalTotals.savingsReserveShortfall)
            }
          : {}),
        ...(globalTotals.hasNegativeAccountBalances
          ? { hasNegativeAccountBalances: true }
          : {}),
        totalDepositsAllTime: Number(totalDeposits.toFixed(2)),
        totalDepositsFormatted: fmt(totalDeposits),
        totalWithdrawalsAllTime: Number(totalWithdrawals.toFixed(2)),
        totalWithdrawalsFormatted: fmt(totalWithdrawals),
        activeReserves: displayedReserves.map(sg => ({
          name: sg.name,
          currentAmount: sg.currentAmount,
          currentAmountFormatted: fmt(sg.currentAmount),
          targetAmount: sg.targetAmount,
          targetAmountFormatted: fmt(sg.targetAmount),
          targetDate: sg.targetDate || null
        })),
        recentTransactions: [...params.data.savingsTransactions]
          .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
          .slice(0, 12)
          .map(tx => {
            const sg = params.data.savingsGoals.find(g => g.id === tx.savingsGoalId);
            return {
              fundName: sg?.name || 'Reserve',
              type: tx.type,
              amount: tx.amount,
              amountFormatted: fmt(tx.amount),
              date: tx.date,
              sourceAccount: tx.sourceAccount || null,
              note: tx.note || null
            };
          })
      };
    }
  }

  if (modulesSet.has('debt')) {
    const debtSummary = calculateDebtSummary(debtsList, debtRepaymentsList);
    const resolvedDebts = resolveDebtsWithRepayments(debtsList, debtRepaymentsList, todayIst);
    const activeDebts = resolvedDebts.filter(item => !item.debt.isArchived);
    const overdueCount = activeDebts.filter(item => item.isOverdue).length;

    const mapDebtItem = (item: (typeof activeDebts)[number]) => ({
      personName: item.debt.personName,
      direction: item.debt.direction === 'receive' ? 'to_receive' : 'to_pay',
      debtType: resolveDebtType(item.debt),
      itemTitle: item.debt.itemTitle || null,
      expenseCategory: item.debt.expenseCategory || null,
      originalAmount: item.originalAmount,
      originalAmountFormatted: fmt(item.originalAmount),
      totalPaid: item.totalPaid,
      totalPaidFormatted: fmt(item.totalPaid),
      remainingBalance: item.remainingBalance,
      remainingBalanceFormatted: fmt(item.remainingBalance),
      status: item.status,
      date: item.debt.date,
      dueDate: item.debt.dueDate || null,
      isOverdue: item.isOverdue,
      repaymentCount: item.repayments.length
    });

    payload.debt = {
      summary: {
        totalToReceive: debtSummary.totalToReceive,
        totalToReceiveFormatted: fmt(debtSummary.totalToReceive),
        totalCollected: debtSummary.totalCollected,
        totalCollectedFormatted: fmt(debtSummary.totalCollected),
        outstandingReceivables: debtSummary.outstandingReceivables,
        outstandingReceivablesFormatted: fmt(debtSummary.outstandingReceivables),
        totalToPay: debtSummary.totalToPay,
        totalToPayFormatted: fmt(debtSummary.totalToPay),
        totalPaidOut: debtSummary.totalPaidOut,
        totalPaidOutFormatted: fmt(debtSummary.totalPaidOut),
        outstandingPayables: debtSummary.outstandingPayables,
        outstandingPayablesFormatted: fmt(debtSummary.outstandingPayables),
        netDebtPosition: debtSummary.netDebtPosition,
        netDebtPositionFormatted: fmt(debtSummary.netDebtPosition),
        activeReceivableCount: debtSummary.activeReceivableCount,
        activePayableCount: debtSummary.activePayableCount,
        overdueCount,
        archivedCount: debtSummary.archivedCount
      },
      doubleCountGuard:
        'Repayments linked to Expense/Income records and origin records (cash_borrowed Debt Borrowed income / money_lent Debt expense / legacy credit_purchase item expense) are already reflected in totals and remainingBalance; item_debt rows stay exclusively inside Debt; never add linked repayments or linked origin entries on top of debt totals.',
      items: activeDebts.slice(0, 15).map(mapDebtItem)
    };
  }

  return {
    selectedModules: intent.modules,
    intent,
    groundedContext: payload
  };
}

export function buildEntryCatalog(
  data: XOSReadOnlySnapshot,
  now: Date = new Date()
): EntryCatalog {
  const todayIst = getIstTodayString(now);
  const currency = data.settings.currency || 'INR';

  const expenseCategories = Array.from(
    new Set((data.settings.customExpenseCategories || []).map(c => c.trim()).filter(Boolean))
  );
  const incomeSources = Array.from(
    new Set((data.settings.customIncomeSources || []).map(s => s.trim()).filter(Boolean))
  );

  const archivedGoalSavingsIds = new Set(
    data.goals
      .filter(g => g.status === 'Archived' && g.savingsGoalId)
      .map(g => g.savingsGoalId as string)
  );

  const activeSavingsGoals = data.savingsGoals
    .filter(sg => sg && sg.id && !sg.isArchived && !archivedGoalSavingsIds.has(sg.id))
    .slice(0, 30)
    .map(sg => ({
      id: sg.id,
      name: sg.name.trim(),
      currentAmount: Number(sg.currentAmount) || 0,
      targetAmount: Number(sg.targetAmount) || 0
    }));

  return {
    currency,
    todayIst,
    expenseCategories:
      expenseCategories.length > 0
        ? expenseCategories
        : ['Food & Dining', 'Transport', 'Utilities', 'Shopping', 'Other'],
    incomeSources:
      incomeSources.length > 0
        ? incomeSources
        : ['Salary', 'Freelance', 'Business', 'Gifts', 'Investments', 'Other'],
    activeSavingsGoals
  };
}
