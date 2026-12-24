import { 
  AccountBalancesSummary,
  AccountTransfer,
  AttendanceDayType,
  AttendanceRecord, 
  AttendanceStatus,
  DateFilterPreset,
  DebtDirection,
  DebtRecord,
  DebtRepayment,
  DebtStatus,
  DebtSummary,
  DebtType,
  Expense,
  FinancialAccountKey,
  Goal,
  INCOME_PAYMENT_METHODS,
  Income,
  IncomePaymentMethod,
  LiquidAccountKey,
  PaymentMethod,
  ResolvedDebtItem,
  SalaryConfig,
  SalaryPayout,
  SavingsGoal,
  SavingsTransaction
} from '../types';
import { formatDate, getMonthString, getTodayString, parseCalendarDate } from './formatters';

export function filterRecordsByDateRange<T extends { date: string }>(
  records: T[],
  preset: DateFilterPreset | 'all',
  customStart?: string,
  customEnd?: string,
  referenceDate: Date = new Date()
): T[] {
  if (preset === 'all') return records;
  const today = referenceDate;
  const todayIso = formatDate(today, 'YYYY-MM-DD');

  return records.filter(r => {
    if (!r.date) return false;
    const rDate = parseCalendarDate(r.date);
    if (isNaN(rDate.getTime())) return false;
    const rIso = formatDate(rDate, 'YYYY-MM-DD');

    switch (preset) {
      case 'today': {
        return rIso === todayIso;
      }
      case 'this_month': {
        return rDate.getFullYear() === today.getFullYear() && rDate.getMonth() === today.getMonth();
      }
      case 'last_month': {
        const lastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
        return rDate.getFullYear() === lastMonth.getFullYear() && rDate.getMonth() === lastMonth.getMonth();
      }
      case 'this_year': {
        return rDate.getFullYear() === today.getFullYear();
      }
      case 'custom': {
        if (customStart && rIso < customStart) return false;
        if (customEnd && rIso > customEnd) return false;
        return true;
      }
      default:
        return true;
    }
  });
}

export function filterTransactionsByDateBounds<T extends { date?: string }>(
  records: T[],
  startDate?: string,
  endDate?: string
): T[] {
  if (!startDate && !endDate) return records;
  return records.filter(record => {
    const rawDate = typeof record?.date === 'string' ? record.date.trim().slice(0, 10) : '';
    if (!rawDate) return false;
    if (startDate && rawDate < startDate) return false;
    if (endDate && rawDate > endDate) return false;
    return true;
  });
}

export function resolveAttendanceDayType(
  recordOrDayType?: AttendanceDayType | Pick<AttendanceRecord, 'status' | 'dayType'> | null
): AttendanceDayType {
  if (!recordOrDayType) return 'full_day';
  if (typeof recordOrDayType === 'string') {
    return recordOrDayType === 'half_day' ? 'half_day' : 'full_day';
  }
  if (recordOrDayType.status !== 'Present') return 'full_day';
  return recordOrDayType.dayType === 'half_day' ? 'half_day' : 'full_day';
}

export function deduplicateAttendanceByDate(records: AttendanceRecord[]): AttendanceRecord[] {
  const seenDates = new Set<string>();
  const result: AttendanceRecord[] = [];
  for (const record of records) {
    if (!record || !record.date) continue;
    if (seenDates.has(record.date)) continue;
    seenDates.add(record.date);
    result.push(record);
  }
  return result;
}

export function calculateAttendanceStatsForRecords(
  records: AttendanceRecord[],
  _expectedDailyHours?: number
) {
  const uniqueRecords = deduplicateAttendanceByDate(records);
  let presentDays = 0;
  let fullDays = 0;
  let halfDays = 0;
  let absentDays = 0;
  let leaveDays = 0;
  let holidayDays = 0;

  uniqueRecords.forEach(r => {
    if (r.status === 'Present') {
      presentDays += 1;
      if (resolveAttendanceDayType(r) === 'half_day') {
        halfDays += 1;
      } else {
        fullDays += 1;
      }
    } else if (r.status === 'Absent') {
      absentDays += 1;
    } else if (r.status === 'Leave') {
      leaveDays += 1;
    } else if (r.status === 'Holiday') {
      holidayDays += 1;
    }
  });

  return {
    presentDays,
    fullDays,
    halfDays,
    absentDays,
    leaveDays,
    holidayDays,
    totalHours: 0,
    totalRecorded: uniqueRecords.length,
    missingHoursCount: 0
  };
}

export function calculateAttendanceStats(
  records: AttendanceRecord[], 
  monthStr?: string,
  expectedDailyHours?: number
) {
  const targetMonth = monthStr || getMonthString();
  const monthRecords = records.filter(r => typeof r.date === 'string' && r.date.startsWith(targetMonth));
  return calculateAttendanceStatsForRecords(monthRecords, expectedDailyHours);
}

export function isSalaryConfigured(config?: Partial<SalaryConfig> | null): boolean {
  if (!config) return false;
  if (config.isConfigured === false) return false;
  return (
    typeof config.dailyBaseSalary === 'number' &&
    Number.isFinite(config.dailyBaseSalary) &&
    config.dailyBaseSalary >= 0
  );
}

export interface EstimatedSalaryResult {
  dailyBaseSalary?: number;
  isConfigured: boolean;
  presentDays: number;
  fullDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  holidayDays: number;
  grossSalary: number;
  netSalary: number;
  breakdown: string[];
}

export function resolveAttendanceRecordSalary(
  record: AttendanceRecord,
  fallbackConfig: Partial<SalaryConfig> = {}
): { earnedSalary: number; baseSalary: number; addonSalary: number; dayType?: AttendanceDayType; usedSnapshot: boolean } {
  if (record.status !== 'Present') {
    const savedNonPresent =
      typeof record.dailyEarnedSalary === 'number' && Number.isFinite(record.dailyEarnedSalary)
        ? Math.max(0, Number(record.dailyEarnedSalary.toFixed(2)))
        : 0;
    return {
      earnedSalary: savedNonPresent,
      baseSalary: 0,
      addonSalary: 0,
      dayType: undefined,
      usedSnapshot: savedNonPresent > 0
    };
  }

  const resolvedDayType = resolveAttendanceDayType(record);
  const effectiveAddon =
    typeof record.addonSalary === 'number' && Number.isFinite(record.addonSalary)
      ? Math.max(0, record.addonSalary)
      : typeof fallbackConfig.addonSalary === 'number' && Number.isFinite(fallbackConfig.addonSalary)
        ? Math.max(0, fallbackConfig.addonSalary)
        : 0;

  // Use saved snapshot only if it's strictly positive OR if dailyBaseSalary was explicitly 0
  const hasValidPositiveSnapshot =
    typeof record.dailyEarnedSalary === 'number' &&
    Number.isFinite(record.dailyEarnedSalary) &&
    (record.dailyEarnedSalary > 0 || record.dailyBaseSalary === 0);

  if (hasValidPositiveSnapshot) {
    const cfgBase =
      typeof fallbackConfig.dailyBaseSalary === 'number' && Number.isFinite(fallbackConfig.dailyBaseSalary)
        ? fallbackConfig.dailyBaseSalary
        : undefined;
    const rateDiffers =
      typeof record.dailyBaseSalary === 'number' &&
      (cfgBase === undefined ? record.dailyBaseSalary > 0 : Math.abs(record.dailyBaseSalary - cfgBase) > 0.01);
    const earned = Math.max(0, Number(record.dailyEarnedSalary!.toFixed(2)));
    const base = Math.max(0, Number((earned - effectiveAddon).toFixed(2)));
    return {
      earnedSalary: earned,
      baseSalary: base,
      addonSalary: effectiveAddon,
      dayType: resolvedDayType,
      usedSnapshot: rateDiffers || Boolean(record.salaryOverrideEnabled)
    };
  }

  const effectiveBase =
    typeof record.dailyBaseSalary === 'number' && Number.isFinite(record.dailyBaseSalary)
      ? record.dailyBaseSalary
      : fallbackConfig.dailyBaseSalary;

  const calculated = calculateDailyEarnedSalary('Present', resolvedDayType, {
    dailyBaseSalary: effectiveBase,
    addonSalary: effectiveAddon,
    salaryOverrideEnabled: Boolean(record.salaryOverrideEnabled),
    salaryOverrideAmount: record.salaryOverrideAmount
  });

  const cfgBase =
    typeof fallbackConfig.dailyBaseSalary === 'number' && Number.isFinite(fallbackConfig.dailyBaseSalary)
      ? fallbackConfig.dailyBaseSalary
      : undefined;
  const rateDiffers =
    typeof record.dailyBaseSalary === 'number' &&
    (cfgBase === undefined ? record.dailyBaseSalary > 0 : Math.abs(record.dailyBaseSalary - cfgBase) > 0.01);

  return {
    earnedSalary: calculated.dailyEarnedSalary,
    baseSalary: calculated.baseSalary,
    addonSalary: calculated.addonSalary,
    dayType: resolvedDayType,
    usedSnapshot: rateDiffers
  };
}

export function calculateEstimatedSalary(
  config: SalaryConfig,
  attendanceRecords: AttendanceRecord[],
  monthStr: string = getMonthString()
): EstimatedSalaryResult {
  const configured = isSalaryConfigured(config);
  const dailyBaseSalary =
    typeof config.dailyBaseSalary === 'number' && Number.isFinite(config.dailyBaseSalary)
      ? config.dailyBaseSalary
      : undefined;

  const monthRecords = deduplicateAttendanceByDate(
    attendanceRecords.filter(r => typeof r.date === 'string' && r.date.startsWith(monthStr))
  );

  let presentDays = 0;
  let fullDays = 0;
  let halfDays = 0;
  let absentDays = 0;
  let leaveDays = 0;
  let holidayDays = 0;
  let grossSalary = 0;
  let fullDaysEarned = 0;
  let halfDaysEarned = 0;
  let usedSnapshotRates = false;

  monthRecords.forEach(r => {
    if (r.status === 'Present') {
      presentDays += 1;
      const resolved = resolveAttendanceRecordSalary(r, config);
      if (resolved.usedSnapshot) usedSnapshotRates = true;
      if (resolved.dayType === 'half_day') {
        halfDays += 1;
        halfDaysEarned += resolved.earnedSalary;
      } else {
        fullDays += 1;
        fullDaysEarned += resolved.earnedSalary;
      }
      grossSalary += resolved.earnedSalary;
    } else if (r.status === 'Absent') {
      absentDays += 1;
    } else if (r.status === 'Leave') {
      leaveDays += 1;
      grossSalary += resolveAttendanceRecordSalary(r, config).earnedSalary;
    } else if (r.status === 'Holiday') {
      holidayDays += 1;
      grossSalary += resolveAttendanceRecordSalary(r, config).earnedSalary;
    }
  });

  const roundedGross = Number(grossSalary.toFixed(2));
  const breakdown: string[] = [];
  if (!configured && presentDays === 0) {
    breakdown.push('Daily salary not set yet.');
  } else {
    if (fullDays > 0) {
      breakdown.push(
        usedSnapshotRates || dailyBaseSalary === undefined
          ? `Full Days (${fullDays}) = ${fullDaysEarned.toFixed(2)}`
          : `Full Days: ${fullDays} × ${dailyBaseSalary.toFixed(2)} = ${fullDaysEarned.toFixed(2)}`
      );
    }
    if (halfDays > 0) {
      breakdown.push(
        usedSnapshotRates || dailyBaseSalary === undefined
          ? `Half Days (${halfDays}) = ${halfDaysEarned.toFixed(2)}`
          : `Half Days: ${halfDays} × ${(dailyBaseSalary * 0.5).toFixed(2)} = ${halfDaysEarned.toFixed(2)}`
      );
    }
    if (fullDays === 0 && halfDays === 0) {
      breakdown.push('No Present days logged yet.');
    }
  }

  return {
    dailyBaseSalary,
    isConfigured: configured,
    presentDays,
    fullDays,
    halfDays,
    absentDays,
    leaveDays,
    holidayDays,
    grossSalary: roundedGross,
    netSalary: roundedGross,
    breakdown
  };
}

export function resolveDebtType(debt: Pick<DebtRecord, 'direction' | 'debtType'>): DebtType {
  if (debt.debtType === 'item_debt') return 'item_debt';
  if (debt.direction === 'receive') {
    return debt.debtType === 'money_lent' ? 'money_lent' : 'receivable';
  }
  if (
    debt.debtType === 'cash_borrowed' ||
    debt.debtType === 'credit_purchase' ||
    debt.debtType === 'legacy'
  ) {
    return debt.debtType;
  }
  return 'legacy';
}

/**
 * Documented backward-compatibility fallback for historical records created before
 * income payment methods were stored (or with missing/unrecognized payment methods).
 * Historical rows are NEVER silently rewritten in storage.
 */
export const DOCUMENTED_LEGACY_FALLBACK_ACCOUNT: LiquidAccountKey = 'cash';

export function isSelectableIncomePaymentMethod(val: unknown): val is IncomePaymentMethod {
  return (
    typeof val === 'string' &&
    (INCOME_PAYMENT_METHODS as readonly string[]).includes(val.trim())
  );
}

export function sanitizeIncomePaymentMethod(
  val: unknown
): IncomePaymentMethod | 'Debit Card' | undefined {
  if (val === null || val === undefined) return undefined;
  const raw = String(val).trim();
  if (!raw) return undefined;
  const normalized = raw.toLowerCase().replace(/[\s-]+/g, '_');
  if (normalized === 'cash') return 'Cash';
  if (normalized === 'bank_transfer' || normalized === 'bank') return 'Bank Transfer';
  if (normalized === 'digital_wallet' || normalized === 'wallet') return 'Digital Wallet';
  if (normalized === 'debit_card') return 'Debit Card';
  return undefined;
}

export function isCreditCardPaymentMethod(val: unknown): boolean {
  if (typeof val !== 'string') return false;
  const normalized = val.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return normalized === 'credit_card';
}

export function formatAccountLabel(account: FinancialAccountKey): string {
  switch (account) {
    case 'cash':
      return 'Cash';
    case 'bank':
      return 'Bank';
    case 'digital_wallet':
      return 'Digital Wallet';
    case 'credit_card':
      return 'Credit Card';
  }
}

export function paymentMethodToLiquidAccount(val: unknown): LiquidAccountKey {
  const normalized = String(val || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (normalized === 'bank_transfer' || normalized === 'debit_card' || normalized === 'bank' || normalized === 'card') {
    return 'bank';
  }
  if (normalized === 'digital_wallet' || normalized === 'wallet') {
    return 'digital_wallet';
  }
  return DOCUMENTED_LEGACY_FALLBACK_ACCOUNT;
}

export function resolveExpenseAccount(paymentMethod: unknown): {
  account: FinancialAccountKey;
  usedFallback: boolean;
} {
  if (paymentMethod === null || paymentMethod === undefined) {
    return { account: DOCUMENTED_LEGACY_FALLBACK_ACCOUNT, usedFallback: true };
  }
  const normalized = String(paymentMethod).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!normalized) {
    return { account: DOCUMENTED_LEGACY_FALLBACK_ACCOUNT, usedFallback: true };
  }
  if (normalized === 'cash') {
    return { account: 'cash', usedFallback: false };
  }
  if (normalized === 'credit_card') {
    return { account: 'credit_card', usedFallback: false };
  }
  if (normalized === 'debit_card' || normalized === 'bank_transfer' || normalized === 'bank') {
    return { account: 'bank', usedFallback: false };
  }
  if (normalized === 'digital_wallet' || normalized === 'wallet') {
    return { account: 'digital_wallet', usedFallback: false };
  }
  // Legacy shorthand 'Card' maps conservatively to Bank (debit/card account) with fallback flag.
  if (normalized === 'card') {
    return { account: 'bank', usedFallback: true };
  }
  return { account: DOCUMENTED_LEGACY_FALLBACK_ACCOUNT, usedFallback: true };
}

export function resolveIncomeAccount(paymentMethod: unknown): {
  account: LiquidAccountKey | null;
  usedFallback: boolean;
} {
  if (paymentMethod === null || paymentMethod === undefined) {
    return { account: DOCUMENTED_LEGACY_FALLBACK_ACCOUNT, usedFallback: true };
  }
  const normalized = String(paymentMethod).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!normalized) {
    return { account: DOCUMENTED_LEGACY_FALLBACK_ACCOUNT, usedFallback: true };
  }
  if (normalized === 'cash') {
    return { account: 'cash', usedFallback: false };
  }
  if (normalized === 'bank_transfer' || normalized === 'debit_card' || normalized === 'bank') {
    return { account: 'bank', usedFallback: false };
  }
  if (normalized === 'digital_wallet' || normalized === 'wallet') {
    return { account: 'digital_wallet', usedFallback: false };
  }
  if (normalized === 'credit_card') {
    // Credit card purchases must never be treated as income.
    return { account: null, usedFallback: false };
  }
  return { account: DOCUMENTED_LEGACY_FALLBACK_ACCOUNT, usedFallback: true };
}

/**
 * Normalizes source-account attribution for Goals & Savings transactions.
 * Returns null for missing, empty, or unrecognized historical values so the
 * calculation NEVER silently guesses Cash for unattributed records.
 */
export function normalizeSavingsSourceAccount(val: unknown): LiquidAccountKey | null {
  if (val === null || val === undefined) return null;
  const normalized = String(val).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!normalized) return null;
  if (normalized === 'cash') return 'cash';
  if (normalized === 'bank' || normalized === 'bank_transfer' || normalized === 'debit_card') return 'bank';
  if (normalized === 'digital_wallet' || normalized === 'wallet') return 'digital_wallet';
  return null;
}

export interface FinancialTotalsOptions {
  debts?: DebtRecord[];
  debtRepayments?: DebtRepayment[];
  accountTransfers?: AccountTransfer[];
}

function roundMoney(value: number): number {
  return Number((Number.isFinite(value) ? value : 0).toFixed(2));
}

export function calculateFinancialTotals(
  incomes: Income[],
  expenses: Expense[],
  savingsGoals: SavingsGoal[],
  savingsTransactions: SavingsTransaction[],
  options?: FinancialTotalsOptions
) {
  let totalIncome = 0;
  let incomeCash = 0;
  let incomeBank = 0;
  let incomeDigitalWallet = 0;
  let legacyFallbackIncomeCount = 0;
  let legacyFallbackIncomeTotal = 0;

  for (const item of incomes) {
    const amt = Number(item?.amount) || 0;
    totalIncome += amt;
    const resolved = resolveIncomeAccount(item?.paymentMethod);
    if (resolved.usedFallback) {
      legacyFallbackIncomeCount += 1;
      legacyFallbackIncomeTotal += amt;
    }
    if (resolved.account === 'bank') {
      incomeBank += amt;
    } else if (resolved.account === 'digital_wallet') {
      incomeDigitalWallet += amt;
    } else if (resolved.account === 'cash') {
      incomeCash += amt;
    }
  }

  const totalExpenses = expenses.reduce((sum, item) => sum + (Number(item?.amount) || 0), 0);

  const debtById = new Map<string, DebtRecord>();
  const creditPurchaseDebtIds = new Set<string>();
  const originCreditExpenseIds = new Set<string>();
  const originExpenseIdToDebtId = new Map<string, string>();
  for (const d of options?.debts || []) {
    if (!d || !d.id) continue;
    debtById.set(d.id, d);
    if (resolveDebtType(d) === 'credit_purchase') {
      creditPurchaseDebtIds.add(d.id);
      if (d.originExpenseId) {
        originCreditExpenseIds.add(d.originExpenseId);
        originExpenseIdToDebtId.set(d.originExpenseId, d.id);
      }
    }
  }

  let expenseCash = 0;
  let expenseBank = 0;
  let expenseDigitalWallet = 0;
  let creditPurchaseExpenses = 0;
  let standaloneCreditCardExpenses = 0;
  let nonLiquidCreditExpenses = 0;
  let creditCardDebtOriginCharges = 0;
  let legacyFallbackExpenseCount = 0;
  let legacyFallbackExpenseTotal = 0;
  const creditCardOriginDebtIds = new Set<string>();

  // Route every expense strictly once based on payment method and debt-origin semantics:
  // - Legacy credit_purchase origin expenses count toward Expense Summary immediately,
  //   while liquid outflow occurs when repaid.
  // - Standalone Credit Card expenses count toward Expense Summary AND increase
  //   Credit Card Outstanding WITHOUT reducing Cash, Bank, Digital Wallet, or Available Money.
  // - Money Lent (money_lent) origin expenses in category 'Debt' ARE immediate liquid outflows
  //   from the chosen payment method account.
  for (const e of expenses) {
    const amt = Number(e?.amount) || 0;
    const isCreditPurchaseOrigin =
      originCreditExpenseIds.has(e.id) ||
      Boolean(
        e.debtOriginId &&
          (creditPurchaseDebtIds.has(e.debtOriginId) ||
            (!debtById.has(e.debtOriginId) && e.category !== 'Debt'))
      );

    const resolved = resolveExpenseAccount(e?.paymentMethod);
    if (resolved.usedFallback) {
      legacyFallbackExpenseCount += 1;
      legacyFallbackExpenseTotal += amt;
    }

    if (isCreditPurchaseOrigin) {
      creditPurchaseExpenses += amt;
      nonLiquidCreditExpenses += amt;
      if (resolved.account === 'credit_card') {
        creditCardDebtOriginCharges += amt;
        const linkedDebtId = e.debtOriginId || originExpenseIdToDebtId.get(e.id);
        if (linkedDebtId) {
          creditCardOriginDebtIds.add(linkedDebtId);
        }
      }
      continue;
    }

    if (resolved.account === 'credit_card') {
      standaloneCreditCardExpenses += amt;
      nonLiquidCreditExpenses += amt;
      continue;
    }

    if (resolved.account === 'bank') {
      expenseBank += amt;
    } else if (resolved.account === 'digital_wallet') {
      expenseDigitalWallet += amt;
    } else {
      expenseCash += amt;
    }
  }

  // Backward-compatible name: liquid (non-credit-card, non-credit-purchase) operating expenses.
  const cashExpenses = Math.max(0, totalExpenses - nonLiquidCreditExpenses);

  // Route unlinked pay-direction repayments on non-item_debt records (e.g. legacy credit_purchase)
  // to the exact liquid account used to repay them.
  let debtRepaymentOutflow = 0;
  let debtRepayCash = 0;
  let debtRepayBank = 0;
  let debtRepayDigitalWallet = 0;
  let creditPurchaseCardRepayments = 0;

  for (const rep of options?.debtRepayments || []) {
    if (!rep || rep.linkedExpenseId || rep.linkedIncomeId) continue;
    const parentDebt = debtById.get(rep.debtId);
    if (!parentDebt || parentDebt.direction !== 'pay') continue;
    const dType = resolveDebtType(parentDebt);
    if (dType === 'item_debt') continue;

    const amt = Number(rep.amount) || 0;
    debtRepaymentOutflow += amt;

    const repAccount = resolveExpenseAccount(rep.paymentMethod);
    if (repAccount.account === 'bank') {
      debtRepayBank += amt;
    } else if (repAccount.account === 'digital_wallet') {
      debtRepayDigitalWallet += amt;
    } else {
      debtRepayCash += amt;
    }

    if (dType === 'credit_purchase' && creditCardOriginDebtIds.has(parentDebt.id)) {
      creditPurchaseCardRepayments += amt;
    }
  }

  // Account transfers (including standalone Credit Card repayments):
  // Transfers NEVER count as Income or Expense.
  let transferInCash = 0;
  let transferOutCash = 0;
  let transferInBank = 0;
  let transferOutBank = 0;
  let transferInDigitalWallet = 0;
  let transferOutDigitalWallet = 0;
  let transferCreditCardRepayments = 0;
  let transferCreditCardOut = 0;

  let transferToSavings = 0;
  let transferFromSavings = 0;

  const normalizeTransferKey = (raw: unknown): string => {
    const k = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (k === 'wallet' || k === 'digital_wallet') return 'digital_wallet';
    if (k === 'bank_transfer' || k === 'bank') return 'bank';
    if (k === 'credit_card') return 'credit_card';
    return k;
  };

  for (const tx of options?.accountTransfers || []) {
    if (!tx) continue;
    const fromAcc = normalizeTransferKey(tx.fromAccount);
    const toAcc = normalizeTransferKey(tx.toAccount);
    if (!fromAcc || !toAcc || fromAcc === toAcc) continue;
    const amt = Math.max(0, Number(tx.amount) || 0);
    if (amt <= 0) continue;

    if (fromAcc === 'cash') transferOutCash += amt;
    else if (fromAcc === 'bank') transferOutBank += amt;
    else if (fromAcc === 'digital_wallet') transferOutDigitalWallet += amt;
    else if (fromAcc === 'credit_card') transferCreditCardOut += amt;
    else if (fromAcc === 'savings' || fromAcc === 'goals') transferFromSavings += amt;

    if (toAcc === 'cash') transferInCash += amt;
    else if (toAcc === 'bank') transferInBank += amt;
    else if (toAcc === 'digital_wallet') transferInDigitalWallet += amt;
    else if (toAcc === 'credit_card') transferCreditCardRepayments += amt;
    else if (toAcc === 'savings' || toAcc === 'goals') transferToSavings += amt;
  }

  // Raw pre-reserve liquid account balances (Income - Operating Expenses - Direct Debt Repayments + Net Transfers)
  const rawCash = incomeCash - expenseCash - debtRepayCash + transferInCash - transferOutCash;
  const rawBank = incomeBank - expenseBank - debtRepayBank + transferInBank - transferOutBank;
  const rawDigitalWallet =
    incomeDigitalWallet -
    expenseDigitalWallet -
    debtRepayDigitalWallet +
    transferInDigitalWallet -
    transferOutDigitalWallet;

  const cashDeficit = Math.max(0, -rawCash);
  const bankDeficit = Math.max(0, -rawBank);
  const digitalWalletDeficit = Math.max(0, -rawDigitalWallet);
  const totalAccountDeficit = cashDeficit + bankDeficit + digitalWalletDeficit;
  const hasNegativeAccountBalances = roundMoney(totalAccountDeficit) > 0;

  // Source-account attribution for Goals & Savings reserves:
  // Deposits reduce the funding account's spendable balance; withdrawals restore to their destination account.
  // Historical records with NULL/missing sourceAccount stay unattributed (never silently assumed to be Cash).
  let totalSavingsDeposits = 0;
  let totalSavingsWithdrawals = 0;
  let reserveNetCash = 0;
  let reserveNetBank = 0;
  let reserveNetDigitalWallet = 0;
  let reserveNetUnattributed = 0;

  for (const t of savingsTransactions) {
    if (!t) continue;
    const amt = Number(t.amount) || 0;
    const signedDelta = t.type === 'deposit' ? amt : t.type === 'withdrawal' ? -amt : 0;
    if (t.type === 'deposit') totalSavingsDeposits += amt;
    else if (t.type === 'withdrawal') totalSavingsWithdrawals += amt;

    const srcAcc = normalizeSavingsSourceAccount(t.sourceAccount);
    if (srcAcc === 'cash') reserveNetCash += signedDelta;
    else if (srcAcc === 'bank') reserveNetBank += signedDelta;
    else if (srcAcc === 'digital_wallet') reserveNetDigitalWallet += signedDelta;
    else reserveNetUnattributed += signedDelta;
  }

  // Pre-reserve spendable liquid total (clamped >= 0 per account to preserve deficit transparency)
  const preReserveCash = Math.max(0, rawCash);
  const preReserveBank = Math.max(0, rawBank);
  const preReserveDigitalWallet = Math.max(0, rawDigitalWallet);
  const totalLiquidBeforeSavings = preReserveCash + preReserveBank + preReserveDigitalWallet;
  const rawTotalLiquidBeforeSavings = rawCash + rawBank + rawDigitalWallet;

  // Actual spendable balances after subtracting each account's attributed Savings reserve
  const netCashAfterReserve = rawCash - reserveNetCash;
  const netBankAfterReserve = rawBank - reserveNetBank;
  const netDigitalWalletAfterReserve = rawDigitalWallet - reserveNetDigitalWallet;

  const spendableCash = Math.max(0, netCashAfterReserve);
  const spendableBank = Math.max(0, netBankAfterReserve);
  const spendableDigitalWallet = Math.max(0, netDigitalWalletAfterReserve);
  const totalLiquidAfterAttributedSavings = spendableCash + spendableBank + spendableDigitalWallet;

  const attributedReserveShortfall =
    Math.max(0, reserveNetCash - preReserveCash) +
    Math.max(0, reserveNetBank - preReserveBank) +
    Math.max(0, reserveNetDigitalWallet - preReserveDigitalWallet);

  const creditCardCharges = standaloneCreditCardExpenses + creditCardDebtOriginCharges + transferCreditCardOut;
  const creditCardRepayments = transferCreditCardRepayments + creditPurchaseCardRepayments;
  const creditCardOutstanding = Math.max(0, creditCardCharges - creditCardRepayments);
  const creditCardOverpayment = Math.max(0, creditCardRepayments - creditCardCharges);

  // Current balance in savings
  const currentSavingsBalance = savingsGoals.reduce((sum, g) => sum + (Number(g.currentAmount) || 0), 0);

  // Net Goal/Savings Allocations & Total Cash Outflow:
  // Liquid Operating Expenses + Goal/Savings Allocations + Direct Debt Repayments + Credit Card Repayments
  const netSavingsTransfer = Math.max(0, totalSavingsDeposits - totalSavingsWithdrawals);
  // Safeguard against double deduction: if any account_transfer already moved funds from Cash/Bank/Wallet
  // to a savings/goals destination, subtract only the remaining un-transferred unattributed reserve.
  const transferDeductedSavingsNet = Math.max(0, transferToSavings - transferFromSavings);
  const unattributedSavingsReserve = Math.max(
    0,
    Math.max(0, reserveNetUnattributed) - transferDeductedSavingsNet
  );
  const creditCardRepaymentOutflow = transferCreditCardRepayments;
  const totalOutflow = cashExpenses + netSavingsTransfer + debtRepaymentOutflow + creditCardRepaymentOutflow;

  // Reconciliation identity:
  //   spendableCash = max(0, rawCash - reserveNetCash)
  //   spendableBank = max(0, rawBank - reserveNetBank)
  //   spendableDigitalWallet = max(0, rawDigitalWallet - reserveNetDigitalWallet)
  //   availableBalance = max(0, spendableCash + spendableBank + spendableDigitalWallet - unattributedSavingsReserve)
  // Money reserved in Goals/Savings cannot be spent as ordinary Available Money, and is deducted at most once.
  const availableBalance = Math.max(0, totalLiquidAfterAttributedSavings - unattributedSavingsReserve);
  const unattributedReserveShortfall = Math.max(
    0,
    unattributedSavingsReserve - totalLiquidAfterAttributedSavings
  );
  const savingsReserveShortfall = attributedReserveShortfall + unattributedReserveShortfall;
  const netCashFlow = totalIncome - (cashExpenses + debtRepaymentOutflow + creditCardRepaymentOutflow);
  const netPosition =
    availableBalance -
    savingsReserveShortfall -
    totalAccountDeficit +
    currentSavingsBalance -
    creditCardOutstanding +
    creditCardOverpayment;

  const accountBalances: AccountBalancesSummary = {
    cash: roundMoney(spendableCash),
    bank: roundMoney(spendableBank),
    digitalWallet: roundMoney(spendableDigitalWallet),
    rawCash: roundMoney(rawCash),
    rawBank: roundMoney(rawBank),
    rawDigitalWallet: roundMoney(rawDigitalWallet),
    savingsReserveAllocated: {
      cash: roundMoney(reserveNetCash),
      bank: roundMoney(reserveNetBank),
      digitalWallet: roundMoney(reserveNetDigitalWallet),
      unattributed: roundMoney(unattributedSavingsReserve),
      total: roundMoney(netSavingsTransfer)
    },
    unattributedSavingsReserve: roundMoney(unattributedSavingsReserve),
    accountDeficits: {
      cash: roundMoney(cashDeficit),
      bank: roundMoney(bankDeficit),
      digitalWallet: roundMoney(digitalWalletDeficit),
      total: roundMoney(totalAccountDeficit)
    },
    hasNegativeAccountBalances,
    totalLiquidBeforeSavings: roundMoney(totalLiquidBeforeSavings),
    totalLiquidAfterAttributedSavings: roundMoney(totalLiquidAfterAttributedSavings),
    rawTotalLiquidBeforeSavings: roundMoney(rawTotalLiquidBeforeSavings),
    creditCardCharges: roundMoney(creditCardCharges),
    creditCardRepayments: roundMoney(creditCardRepayments),
    creditCardOutstanding: roundMoney(creditCardOutstanding),
    creditCardOverpayment: roundMoney(creditCardOverpayment),
    netPosition: roundMoney(netPosition)
  };

  return {
    totalIncome: roundMoney(totalIncome),
    totalExpenses: roundMoney(totalExpenses),
    cashExpenses: roundMoney(cashExpenses),
    creditPurchaseExpenses: roundMoney(creditPurchaseExpenses),
    standaloneCreditCardExpenses: roundMoney(standaloneCreditCardExpenses),
    creditCardExpenses: roundMoney(nonLiquidCreditExpenses),
    debtRepaymentOutflow: roundMoney(debtRepaymentOutflow),
    creditCardRepaymentOutflow: roundMoney(creditCardRepaymentOutflow),
    totalSavingsDeposits: roundMoney(totalSavingsDeposits),
    totalSavingsWithdrawals: roundMoney(totalSavingsWithdrawals),
    netSavingsTransfer: roundMoney(netSavingsTransfer),
    goalAllocations: roundMoney(netSavingsTransfer),
    totalOutflow: roundMoney(totalOutflow),
    availableBalance: roundMoney(availableBalance),
    savingsReserveShortfall: roundMoney(savingsReserveShortfall),
    hasNegativeAccountBalances,
    currentSavingsBalance: roundMoney(currentSavingsBalance),
    netCashFlow: roundMoney(netCashFlow),
    netPosition: roundMoney(netPosition),
    accountBalances,
    legacyFallbackIncomeCount,
    legacyFallbackIncomeTotal: roundMoney(legacyFallbackIncomeTotal),
    legacyFallbackExpenseCount,
    legacyFallbackExpenseTotal: roundMoney(legacyFallbackExpenseTotal)
  };
}

export function calculateAccountBalances(
  incomes: Income[],
  expenses: Expense[],
  savingsGoals: SavingsGoal[] = [],
  savingsTransactions: SavingsTransaction[] = [],
  options?: FinancialTotalsOptions
): AccountBalancesSummary {
  return calculateFinancialTotals(incomes, expenses, savingsGoals, savingsTransactions, options).accountBalances;
}

export interface LiquidLedgerSnapshot {
  incomes: Income[];
  expenses: Expense[];
  savingsGoals: SavingsGoal[];
  savingsTransactions: SavingsTransaction[];
  goals?: Goal[];
  debts?: DebtRecord[];
  debtRepayments?: DebtRepayment[];
  accountTransfers?: AccountTransfer[];
}

export function getActiveSavingsGoalsFromSnapshot(
  goals: Goal[] = [],
  savingsGoals: SavingsGoal[] = []
): SavingsGoal[] {
  const archivedGoalSavingsIds = new Set(
    goals
      .filter(g => g.status === 'Archived' && g.savingsGoalId)
      .map(g => g.savingsGoalId as string)
  );
  return savingsGoals.filter(sg => !sg.isArchived && !archivedGoalSavingsIds.has(sg.id));
}

export function getLiquidAccountDisplayLabel(
  account: LiquidAccountKey,
  paymentMethod?: unknown
): string {
  const normalizedPm = String(paymentMethod || '').trim().toLowerCase();
  if (account === 'bank' && normalizedPm === 'debit card') {
    return 'Bank (Debit Card)';
  }
  return formatAccountLabel(account);
}

export function getSpendableAccountBalance(
  accountBalances: Pick<AccountBalancesSummary, 'cash' | 'bank' | 'digitalWallet'>,
  account: LiquidAccountKey
): number {
  switch (account) {
    case 'cash':
      return accountBalances.cash;
    case 'bank':
      return accountBalances.bank;
    case 'digital_wallet':
      return accountBalances.digitalWallet;
  }
}

export function getRawAccountBalance(
  accountBalances: Pick<AccountBalancesSummary, 'rawCash' | 'rawBank' | 'rawDigitalWallet'>,
  account: LiquidAccountKey
): number {
  switch (account) {
    case 'cash':
      return accountBalances.rawCash;
    case 'bank':
      return accountBalances.rawBank;
    case 'digital_wallet':
      return accountBalances.rawDigitalWallet;
  }
}

export function getAllocatedSavingsReserveForAccount(
  accountBalances: Pick<AccountBalancesSummary, 'savingsReserveAllocated'>,
  account: LiquidAccountKey
): number {
  switch (account) {
    case 'cash':
      return accountBalances.savingsReserveAllocated.cash;
    case 'bank':
      return accountBalances.savingsReserveAllocated.bank;
    case 'digital_wallet':
      return accountBalances.savingsReserveAllocated.digitalWallet;
  }
}

export function getNetAccountBalanceAfterSavingsReserve(
  accountBalances: Pick<AccountBalancesSummary, 'rawCash' | 'rawBank' | 'rawDigitalWallet' | 'savingsReserveAllocated'>,
  account: LiquidAccountKey
): number {
  return roundMoney(
    getRawAccountBalance(accountBalances, account) -
      getAllocatedSavingsReserveForAccount(accountBalances, account)
  );
}

function toCents(amount: number): number {
  return Math.round((Number.isFinite(amount) ? amount : 0) * 100);
}

function computeTotalsFromSnapshot(snapshot: LiquidLedgerSnapshot) {
  const activeSavings = snapshot.goals
    ? getActiveSavingsGoalsFromSnapshot(snapshot.goals, snapshot.savingsGoals)
    : snapshot.savingsGoals;
  return calculateFinancialTotals(
    snapshot.incomes,
    snapshot.expenses,
    activeSavings,
    snapshot.savingsTransactions,
    {
      debts: snapshot.debts,
      debtRepayments: snapshot.debtRepayments,
      accountTransfers: snapshot.accountTransfers
    }
  );
}

function isCreditPurchaseExpenseRow(
  expense: Pick<Expense, 'id' | 'category' | 'debtOriginId'>,
  debts: DebtRecord[] = []
): boolean {
  const creditDebtIds = new Set<string>();
  const originExpIds = new Set<string>();
  for (const d of debts) {
    if (!d) continue;
    if (resolveDebtType(d) === 'credit_purchase') {
      creditDebtIds.add(d.id);
      if (d.originExpenseId) originExpIds.add(d.originExpenseId);
    }
  }
  return (
    originExpIds.has(expense.id) ||
    Boolean(
      expense.debtOriginId &&
        (creditDebtIds.has(expense.debtOriginId) ||
          (!debts.some(d => d.id === expense.debtOriginId) && expense.category !== 'Debt'))
    )
  );
}

export function validateExpenseLiquidSufficiency(
  snapshot: LiquidLedgerSnapshot,
  candidate: {
    paymentMethod: unknown;
    amount: number;
    existingExpense?: Expense;
  }
): { ok: true } | { ok: false; error: string; account: LiquidAccountKey; available: number; required: number } {
  const resolved = resolveExpenseAccount(candidate.paymentMethod);
  if (resolved.account === 'credit_card') {
    return { ok: true };
  }

  const existing = candidate.existingExpense;
  if (existing && isCreditPurchaseExpenseRow(existing, snapshot.debts)) {
    return { ok: true };
  }

  const targetAccount = resolved.account;
  const requiredAmount = roundMoney(candidate.amount);
  const requiredCents = toCents(requiredAmount);

  // Exclude existing expense from baseline so updates measure exact resulting balance.
  const baselineSnapshot: LiquidLedgerSnapshot = existing
    ? {
        ...snapshot,
        expenses: snapshot.expenses.filter(e => e.id !== existing.id)
      }
    : snapshot;

  const baseBalances = computeTotalsFromSnapshot(baselineSnapshot).accountBalances;
  // Measure balance AFTER subtracting source-attributed Goals & Savings reserves for targetAccount
  const availableInTarget = getNetAccountBalanceAfterSavingsReserve(baseBalances, targetAccount);
  const availableCents = toCents(availableInTarget);

  if (!existing) {
    if (requiredCents > Math.max(0, availableCents)) {
      const displayAvailable = roundMoney(Math.max(0, availableInTarget));
      const label = getLiquidAccountDisplayLabel(targetAccount, candidate.paymentMethod);
      return {
        ok: false,
        account: targetAccount,
        available: displayAvailable,
        required: requiredAmount,
        error: `Insufficient ${label} balance (available: ${displayAvailable.toFixed(2)}, required: ${requiredAmount.toFixed(2)}). Choose another payment method or add funds first.`
      };
    }
    return { ok: true };
  }

  // For updates: allow non-worsening edits (e.g., fixing notes/date or lowering amount on same account),
  // but reject switching into or increasing outflow on an account when it creates/deepens a negative balance.
  const oldResolved = resolveExpenseAccount(existing.paymentMethod);
  const oldIsCreditPurchase = isCreditPurchaseExpenseRow(existing, snapshot.debts);
  const sameLiquidAccount = !oldIsCreditPurchase && oldResolved.account === targetAccount;
  const existingCents = toCents(existing.amount);

  if (sameLiquidAccount && requiredCents <= existingCents) {
    return { ok: true };
  }

  if (availableCents - requiredCents < 0) {
    const displayAvailable = roundMoney(Math.max(0, availableInTarget));
    const label = getLiquidAccountDisplayLabel(targetAccount, candidate.paymentMethod);
    return {
      ok: false,
      account: targetAccount,
      available: displayAvailable,
      required: requiredAmount,
      error: `Insufficient ${label} balance (available: ${displayAvailable.toFixed(2)}, required: ${requiredAmount.toFixed(2)}). Choose another payment method or add funds first.`
    };
  }

  return { ok: true };
}

export function validateIncomeUpdateLiquidSafety(
  snapshot: LiquidLedgerSnapshot,
  existingIncome: Income,
  nextAmount: number,
  nextPaymentMethod: unknown
): { ok: true } | { ok: false; error: string } {
  const oldAccount = resolveIncomeAccount(existingIncome.paymentMethod).account;
  if (!oldAccount) {
    return { ok: true };
  }
  const newAccount = resolveIncomeAccount(nextPaymentMethod).account;
  const oldCents = toCents(existingIncome.amount);
  const nextCents = toCents(nextAmount);

  // If account stayed the same and amount did not decrease, liquid safety cannot worsen.
  if (oldAccount === newAccount && nextCents >= oldCents) {
    return { ok: true };
  }

  const simulatedIncomes = snapshot.incomes.map(i =>
    i.id === existingIncome.id
      ? {
          ...i,
          amount: roundMoney(nextAmount),
          paymentMethod: nextPaymentMethod as Income['paymentMethod']
        }
      : i
  );
  const currentBalances = computeTotalsFromSnapshot(snapshot).accountBalances;
  const nextBalances = computeTotalsFromSnapshot({ ...snapshot, incomes: simulatedIncomes }).accountBalances;

  const prevOldCents = toCents(getNetAccountBalanceAfterSavingsReserve(currentBalances, oldAccount));
  const nextOldCents = toCents(getNetAccountBalanceAfterSavingsReserve(nextBalances, oldAccount));

  if (nextOldCents < 0 && nextOldCents < prevOldCents) {
    const label = formatAccountLabel(oldAccount);
    return {
      ok: false,
      error: `Cannot update this income because funds from ${label} have already been spent, transferred, or reserved for Goals & Savings.`
    };
  }

  return { ok: true };
}

export function validateAccountTransferSufficiency(
  snapshot: LiquidLedgerSnapshot,
  input: {
    fromAccount: FinancialAccountKey;
    toAccount: FinancialAccountKey;
    amount: number;
  }
): { ok: true } | { ok: false; error: string } {
  const totals = computeTotalsFromSnapshot(snapshot);
  const amountRounded = roundMoney(input.amount);
  const amountCents = toCents(amountRounded);

  if (input.toAccount === 'credit_card') {
    const outstandingCents = toCents(totals.accountBalances.creditCardOutstanding);
    if (amountCents > outstandingCents) {
      return {
        ok: false,
        error: `Credit card repayment cannot exceed outstanding balance (${totals.accountBalances.creditCardOutstanding.toFixed(2)}).`
      };
    }
  }

  if (
    input.fromAccount === 'cash' ||
    input.fromAccount === 'bank' ||
    input.fromAccount === 'digital_wallet'
  ) {
    const available = getSpendableAccountBalance(totals.accountBalances, input.fromAccount);
    const availableCents = toCents(available);
    if (amountCents > availableCents) {
      const label = formatAccountLabel(input.fromAccount);
      return {
        ok: false,
        error: `Insufficient ${label} balance (available: ${available.toFixed(2)}, required: ${amountRounded.toFixed(2)}).`
      };
    }
  }

  return { ok: true };
}

export function validateDebtLiquidSufficiency(
  snapshot: LiquidLedgerSnapshot,
  input: {
    kind: 'money_lent' | 'repayment';
    amount: number;
    paymentMethod: unknown;
    debtType?: DebtType;
    direction?: DebtDirection;
  }
): { ok: true } | { ok: false; error: string } {
  if (input.kind === 'repayment') {
    if (input.direction !== 'pay' || input.debtType === 'item_debt') {
      return { ok: true };
    }
  }
  const resolved = resolveExpenseAccount(input.paymentMethod);
  if (resolved.account === 'credit_card') {
    if (input.kind === 'repayment') {
      return {
        ok: false,
        error: 'Please pay debt using Cash, Bank Transfer, Debit Card, or Digital Wallet.'
      };
    }
    return { ok: true };
  }

  const totals = computeTotalsFromSnapshot(snapshot);
  const available = getSpendableAccountBalance(totals.accountBalances, resolved.account);
  const requiredAmount = roundMoney(input.amount);
  if (toCents(requiredAmount) > toCents(available)) {
    const label = getLiquidAccountDisplayLabel(resolved.account, input.paymentMethod);
    return {
      ok: false,
      error: `Insufficient ${label} balance (available: ${available.toFixed(2)}, required: ${requiredAmount.toFixed(2)}). Choose another payment method or add funds first.`
    };
  }

  return { ok: true };
}

export function validateSavingsDepositSufficiency(
  snapshot: LiquidLedgerSnapshot,
  depositAmount: number,
  sourceAccount?: LiquidAccountKey | null
): { ok: true } | { ok: false; error: string } {
  const requiredAmount = roundMoney(depositAmount);
  if (toCents(requiredAmount) <= 0) {
    return { ok: true };
  }
  const totals = computeTotalsFromSnapshot(snapshot);
  const normalizedSource = normalizeSavingsSourceAccount(sourceAccount);
  if (normalizedSource) {
    const accountAvailable = getSpendableAccountBalance(totals.accountBalances, normalizedSource);
    if (toCents(requiredAmount) > toCents(accountAvailable)) {
      const label = formatAccountLabel(normalizedSource);
      return {
        ok: false,
        error: `Insufficient ${label} balance (available: ${accountAvailable.toFixed(2)}, required: ${requiredAmount.toFixed(2)}) to allocate to Goals & Savings.`
      };
    }
  }
  const available = totals.availableBalance;
  if (toCents(requiredAmount) > toCents(available)) {
    return {
      ok: false,
      error: `Insufficient Available Money (available: ${available.toFixed(2)}, required: ${requiredAmount.toFixed(2)}) to allocate to Goals & Savings.`
    };
  }
  return { ok: true };
}

export function calculateMonthlyExpenseTotal(
  expenses: Expense[],
  monthStr: string = getMonthString()
): number {
  const total = expenses
    .filter(e => typeof e.date === 'string' && e.date.startsWith(monthStr))
    .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  return Number(total.toFixed(2));
}

// DAILY SALARY CALCULATIONS
export interface DailySalaryCalculationResult {
  dayType?: AttendanceDayType;
  workingHours: number;
  extraHours: number;
  baseSalary: number;
  addonSalary: number;
  dailyEarnedSalary: number;
}

export type DailySalaryCalculationConfig = Partial<SalaryConfig> & {
  salaryOverrideEnabled?: boolean;
  salaryOverrideAmount?: number;
};

export function calculateDailyEarnedSalary(
  status: AttendanceStatus,
  dayTypeOrLegacyHours: AttendanceDayType | number = 'full_day',
  config: DailySalaryCalculationConfig = {}
): DailySalaryCalculationResult {
  if (status !== 'Present') {
    return {
      dayType: undefined,
      workingHours: 0,
      extraHours: 0,
      baseSalary: 0,
      addonSalary: 0,
      dailyEarnedSalary: 0
    };
  }

  const resolvedDayType: AttendanceDayType =
    dayTypeOrLegacyHours === 'half_day' ? 'half_day' : 'full_day';

  const dailyBase =
    typeof config.dailyBaseSalary === 'number' && Number.isFinite(config.dailyBaseSalary)
      ? Math.max(0, config.dailyBaseSalary)
      : 0;

  const hasManualOverride =
    config.salaryOverrideEnabled === true &&
    typeof config.salaryOverrideAmount === 'number' &&
    Number.isFinite(config.salaryOverrideAmount);

  const multiplier = resolvedDayType === 'half_day' ? 0.5 : 1;
  const formulaSalary = dailyBase * multiplier;

  const baseSalary = hasManualOverride
    ? Number(Math.max(0, config.salaryOverrideAmount!).toFixed(2))
    : Number(formulaSalary.toFixed(2));

  const addonSalary =
    config.addonEnabled !== false &&
    typeof config.addonSalary === 'number' &&
    Number.isFinite(config.addonSalary)
      ? Number(Math.max(0, config.addonSalary).toFixed(2))
      : 0;

  const dailyEarnedSalary = Number((baseSalary + addonSalary).toFixed(2));

  return {
    dayType: resolvedDayType,
    workingHours: 0,
    extraHours: 0,
    baseSalary,
    addonSalary,
    dailyEarnedSalary
  };
}

export function getMonthDateBounds(monthStr: string): { periodStart: string; periodEnd: string } {
  const match = /^(\d{4})-(\d{2})$/.exec(monthStr);
  if (!match) {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const lastDay = new Date(y, m, 0).getDate();
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    return { periodStart: `${ym}-01`, periodEnd: `${ym}-${String(lastDay).padStart(2, '0')}` };
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    periodStart: `${monthStr}-01`,
    periodEnd: `${monthStr}-${String(lastDay).padStart(2, '0')}`
  };
}

export function payoutMatchesMonth(payout: SalaryPayout, monthStr: string): boolean {
  if (!payout.periodStart) return false;
  return payout.periodStart.startsWith(monthStr);
}

export function calculatePeriodSalarySummary(
  attendanceRecords: AttendanceRecord[],
  payouts: SalaryPayout[],
  config: SalaryConfig,
  preset: DateFilterPreset | 'all' = 'this_month',
  customStart?: string,
  customEnd?: string,
  referenceDate: Date = new Date()
) {
  const periodRecords = deduplicateAttendanceByDate(
    filterRecordsByDateRange(attendanceRecords, preset, customStart, customEnd, referenceDate)
  );

  let presentDays = 0;
  let fullDays = 0;
  let halfDays = 0;
  let leaveDays = 0;
  let absentDays = 0;
  let holidayDays = 0;
  let totalEarned = 0;

  periodRecords.forEach(r => {
    if (r.status === 'Present') {
      presentDays += 1;
      const resolved = resolveAttendanceRecordSalary(r, config);
      if (resolved.dayType === 'half_day') {
        halfDays += 1;
      } else {
        fullDays += 1;
      }
      totalEarned += resolved.earnedSalary;
    } else if (r.status === 'Leave') {
      leaveDays += 1;
      totalEarned += resolveAttendanceRecordSalary(r, config).earnedSalary;
    } else if (r.status === 'Absent') {
      absentDays += 1;
      totalEarned += resolveAttendanceRecordSalary(r, config).earnedSalary;
    } else if (r.status === 'Holiday') {
      holidayDays += 1;
      totalEarned += resolveAttendanceRecordSalary(r, config).earnedSalary;
    }
  });

  const periodPayouts = filterRecordsByDateRange(
    payouts.map(p => ({ ...p, date: p.periodStart })),
    preset,
    customStart,
    customEnd,
    referenceDate
  );
  const salaryReceived = periodPayouts.reduce((sum, p) => sum + (p.amountPaid || 0), 0);
  const earnedSalary = Number(totalEarned.toFixed(2));
  const remainingSalary = Math.max(0, Number((earnedSalary - salaryReceived).toFixed(2)));
  const overpaidAmount = Math.max(0, Number((salaryReceived - earnedSalary).toFixed(2)));

  return {
    earnedSalary,
    salaryReceived: Number(salaryReceived.toFixed(2)),
    remainingSalary,
    overpaidAmount,
    presentDays,
    fullDays,
    halfDays,
    leaveDays,
    absentDays,
    holidayDays,
    totalWorkingHours: 0,
    totalExtraHours: 0,
    recordCount: periodRecords.length,
    isConfigured: isSalaryConfigured(config)
  };
}

export function calculateMonthlySalarySummary(
  attendanceRecords: AttendanceRecord[],
  payouts: SalaryPayout[],
  config: SalaryConfig,
  monthStr: string = getMonthString()
) {
  const monthRecords = deduplicateAttendanceByDate(
    attendanceRecords.filter(r => typeof r.date === 'string' && r.date.startsWith(monthStr))
  );

  let presentDays = 0;
  let fullDays = 0;
  let halfDays = 0;
  let leaveDays = 0;
  let absentDays = 0;
  let holidayDays = 0;
  let totalEarned = 0;
  let customizedDaysCount = 0;

  monthRecords.forEach(r => {
    if (r.status === 'Present') {
      presentDays += 1;
      const resolved = resolveAttendanceRecordSalary(r, config);
      if (resolved.dayType === 'half_day') {
        halfDays += 1;
      } else {
        fullDays += 1;
      }
      if (resolved.usedSnapshot) {
        customizedDaysCount += 1;
      }
      totalEarned += resolved.earnedSalary;
    } else if (r.status === 'Leave') {
      leaveDays += 1;
      totalEarned += resolveAttendanceRecordSalary(r, config).earnedSalary;
    } else if (r.status === 'Absent') {
      absentDays += 1;
      totalEarned += resolveAttendanceRecordSalary(r, config).earnedSalary;
    } else if (r.status === 'Holiday') {
      holidayDays += 1;
      totalEarned += resolveAttendanceRecordSalary(r, config).earnedSalary;
    }
  });

  const monthPayouts = payouts.filter(p => payoutMatchesMonth(p, monthStr));
  const salaryReceived = monthPayouts.reduce((sum, p) => sum + (p.amountPaid || 0), 0);
  const earnedSalary = Number(totalEarned.toFixed(2));
  const remainingSalary = Math.max(0, Number((earnedSalary - salaryReceived).toFixed(2)));
  const overpaidAmount = Math.max(0, Number((salaryReceived - earnedSalary).toFixed(2)));

  return {
    periodMonth: monthStr,
    earnedSalary,
    salaryReceived: Number(salaryReceived.toFixed(2)),
    remainingSalary,
    overpaidAmount,
    presentDays,
    fullDays,
    halfDays,
    leaveDays,
    absentDays,
    holidayDays,
    totalWorkingHours: 0,
    totalExtraHours: 0,
    customizedDaysCount,
    recordCount: monthRecords.length,
    isConfigured: isSalaryConfigured(config)
  };
}

export interface ResolvedGoalItem {
  goal: Goal;
  savingsGoal?: SavingsGoal;
  savedAmount: number;
  targetAmount: number;
  remainingAmount: number;
  progressPercentage: number;
  isCompleted: boolean;
  isPaused: boolean;
  isArchived: boolean;
  isActive: boolean;
  hasValidSavingsLink: boolean;
}

export function resolveGoalsWithSavings(
  goals: Goal[],
  savingsGoals: SavingsGoal[]
): ResolvedGoalItem[] {
  const savingsById = new Map<string, SavingsGoal>();
  for (const sg of savingsGoals) {
    if (sg && sg.id && !savingsById.has(sg.id)) {
      savingsById.set(sg.id, sg);
    }
  }

  const claimedSavingsIds = new Set<string>();
  const resolved: ResolvedGoalItem[] = [];

  for (const goal of goals) {
    if (!goal || goal.status === 'Archived') {
      continue;
    }

    const sgId = typeof goal.savingsGoalId === 'string' ? goal.savingsGoalId.trim() : '';
    const candidateSg = sgId && !claimedSavingsIds.has(sgId) ? savingsById.get(sgId) : undefined;
    if (candidateSg) {
      claimedSavingsIds.add(candidateSg.id);
    }

    const savedAmount = candidateSg ? Math.max(0, Number(candidateSg.currentAmount) || 0) : 0;
    const rawTarget = goal.targetAmount ?? candidateSg?.targetAmount ?? 0;
    const targetAmount = Math.max(0, Number(rawTarget) || 0);
    const remainingAmount = Math.max(0, Number((targetAmount - savedAmount).toFixed(2)));
    const isPaused = goal.status === 'Paused';

    let progressPercentage = 0;
    if (candidateSg && targetAmount > 0) {
      progressPercentage = Math.min(100, Math.max(0, Math.round((savedAmount / targetAmount) * 100)));
    } else if (targetAmount > 0 && savedAmount > 0) {
      progressPercentage = Math.min(100, Math.max(0, Math.round((savedAmount / targetAmount) * 100)));
    } else if (goal.status === 'Completed' && targetAmount <= 0) {
      progressPercentage = 100;
    } else if (!candidateSg && targetAmount <= 0) {
      progressPercentage = Math.min(100, Math.max(0, Math.round(goal.progressPercentage || 0)));
    }

    const isCompleted =
      !isPaused &&
      (targetAmount > 0 ? savedAmount >= targetAmount : goal.status === 'Completed');

    const isActive = !isPaused && !isCompleted;

    resolved.push({
      goal,
      savingsGoal: candidateSg,
      savedAmount: Number(savedAmount.toFixed(2)),
      targetAmount: Number(targetAmount.toFixed(2)),
      remainingAmount,
      progressPercentage,
      isCompleted,
      isPaused,
      isArchived: false,
      isActive,
      hasValidSavingsLink: Boolean(candidateSg)
    });
  }

  return resolved;
}

export function calculateUnifiedGoalTotals(items: ResolvedGoalItem[]) {
  const nonArchived = items.filter(i => !i.isArchived);
  const totalTargetAmount = nonArchived.reduce((sum, i) => sum + i.targetAmount, 0);
  const totalSavedAmount = nonArchived.reduce((sum, i) => sum + i.savedAmount, 0);
  const totalRemainingAmount = Math.max(0, Number((totalTargetAmount - totalSavedAmount).toFixed(2)));
  const overallProgress =
    totalTargetAmount > 0
      ? Math.min(100, Math.round((totalSavedAmount / totalTargetAmount) * 100))
      : 0;

  let activeGoalsCount = 0;
  let completedGoalsCount = 0;
  for (const item of nonArchived) {
    if (item.isCompleted) {
      completedGoalsCount += 1;
    } else if (item.isActive) {
      activeGoalsCount += 1;
    }
  }

  return {
    totalCount: nonArchived.length,
    totalTargetAmount: Number(totalTargetAmount.toFixed(2)),
    totalSavedAmount: Number(totalSavedAmount.toFixed(2)),
    totalRemainingAmount,
    overallProgress,
    activeGoalsCount,
    completedGoalsCount
  };
}

export function calculateGoalStats(goals: Goal[], savingsGoals?: SavingsGoal[]) {
  if (Array.isArray(savingsGoals)) {
    const resolved = resolveGoalsWithSavings(goals, savingsGoals);
    const totals = calculateUnifiedGoalTotals(resolved);
    const averageProgress =
      resolved.length > 0
        ? Math.round(resolved.reduce((sum, i) => sum + i.progressPercentage, 0) / resolved.length)
        : 0;

    return {
      total: totals.totalCount,
      activeCount: totals.activeGoalsCount,
      completedCount: totals.completedGoalsCount,
      averageProgress,
      completionPercentage:
        totals.totalCount > 0 ? Math.round((totals.completedGoalsCount / totals.totalCount) * 100) : 0
    };
  }

  const visibleGoals = goals.filter(g => g.status !== 'Archived');
  const activeGoals = visibleGoals.filter(g => g.status === 'In Progress' || g.status === 'Not Started');
  const completedGoals = visibleGoals.filter(g => g.status === 'Completed');
  const averageProgress = visibleGoals.length > 0
    ? Math.round(visibleGoals.reduce((sum, g) => sum + Math.max(0, Math.min(100, g.progressPercentage || 0)), 0) / visibleGoals.length)
    : 0;

  return {
    total: visibleGoals.length,
    activeCount: activeGoals.length,
    completedCount: completedGoals.length,
    averageProgress,
    completionPercentage: visibleGoals.length > 0 ? Math.round((completedGoals.length / visibleGoals.length) * 100) : 0
  };
}

export type DashboardRecentActivityType =
  | 'income'
  | 'expense'
  | 'savings_deposit'
  | 'savings_withdrawal'
  | 'debt_receive'
  | 'debt_pay';

export interface DashboardRecentActivityItem {
  id: string;
  title: string;
  amount: number;
  date: string;
  createdAt?: string;
  type: DashboardRecentActivityType;
  category: string;
}

export function buildDashboardRecentActivity(
  params: {
    expenses: Expense[];
    incomes: Income[];
    savingsTransactions: SavingsTransaction[];
    savingsGoals: SavingsGoal[];
    goals: Goal[];
    debts?: DebtRecord[];
    debtRepayments?: DebtRepayment[];
  },
  limit: number = 6
): DashboardRecentActivityItem[] {
  const goalNameBySavingsId = new Map<string, string>();
  for (const sg of params.savingsGoals) {
    if (sg && sg.id && sg.name && sg.name.trim()) {
      goalNameBySavingsId.set(sg.id, sg.name.trim());
    }
  }
  for (const g of params.goals) {
    const sgId = typeof g?.savingsGoalId === 'string' ? g.savingsGoalId.trim() : '';
    if (sgId && !goalNameBySavingsId.has(sgId) && g.title && g.title.trim()) {
      goalNameBySavingsId.set(sgId, g.title.trim());
    }
  }

  const debtById = new Map<string, DebtRecord>();
  for (const d of params.debts || []) {
    if (d && d.id) debtById.set(d.id, d);
  }
  const presentExpenseIds = new Set(params.expenses.map((e) => e.id));
  const presentExpenseDebtOriginIds = new Set(
    params.expenses.map((e) => e.debtOriginId).filter((id): id is string => Boolean(id))
  );
  const presentIncomeIds = new Set(params.incomes.map((i) => i.id));
  const presentIncomeDebtOriginIds = new Set(
    params.incomes.map((i) => i.debtOriginId).filter((id): id is string => Boolean(id))
  );

  const items: DashboardRecentActivityItem[] = [
    ...params.expenses.map((e) => {
      const originDebt = e.debtOriginId ? debtById.get(e.debtOriginId) : undefined;
      const originLabel =
        originDebt && resolveDebtType(originDebt) === 'money_lent'
          ? 'Money Lent'
          : originDebt && resolveDebtType(originDebt) === 'credit_purchase'
            ? 'Credit Purchase'
            : e.category === 'Debt'
              ? 'Money Lent'
              : 'Credit Purchase';
      return {
        id: `expense:${e.id}`,
        title: e.title,
        amount: -Math.abs(e.amount),
        date: e.date,
        createdAt: e.createdAt,
        type: 'expense' as const,
        category: e.debtOriginId
          ? `${e.category} · ${originLabel}`
          : e.debtRepaymentId
            ? `${e.category} · Repayment`
            : e.category
      };
    }),
    ...params.incomes.map((i) => ({
      id: `income:${i.id}`,
      title: i.title,
      amount: Math.abs(i.amount),
      date: i.date,
      createdAt: i.createdAt,
      type: 'income' as const,
      category: i.debtOriginId
        ? `${i.source} · Cash Borrowed`
        : i.debtRepaymentId
          ? `${i.source} · Collection`
          : i.source
    })),
    ...params.savingsTransactions.map((tx) => {
      const isWithdrawal = tx.type === 'withdrawal';
      const resolvedName = goalNameBySavingsId.get(tx.savingsGoalId) || 'Saved Goal';
      const note = tx.note?.trim();
      return {
        id: `savings:${tx.id}`,
        title: isWithdrawal ? `Withdrawn from ${resolvedName}` : `Added to ${resolvedName}`,
        amount: isWithdrawal ? -Math.abs(tx.amount) : Math.abs(tx.amount),
        date: tx.date,
        createdAt: tx.createdAt,
        type: (isWithdrawal ? 'savings_withdrawal' : 'savings_deposit') as DashboardRecentActivityType,
        category: note
          ? `${isWithdrawal ? 'Goal Withdrawal' : 'Goal Contribution'} · ${note}`
          : isWithdrawal
            ? 'Goal Withdrawal'
            : 'Goal Contribution'
      };
    }),
    ...(params.debts || [])
      .filter((d) => {
        if (!d || d.isArchived) return false;
        const dType = resolveDebtType(d);
        if (dType === 'item_debt') {
          return false;
        }
        if (
          dType === 'cash_borrowed' &&
          (presentIncomeDebtOriginIds.has(d.id) ||
            (d.originIncomeId ? presentIncomeIds.has(d.originIncomeId) : false))
        ) {
          return false;
        }
        if (
          (dType === 'credit_purchase' || dType === 'money_lent') &&
          (presentExpenseDebtOriginIds.has(d.id) ||
            (d.originExpenseId ? presentExpenseIds.has(d.originExpenseId) : false))
        ) {
          return false;
        }
        return true;
      })
      .map((d) => {
        const dType = resolveDebtType(d);
        return {
          id: `debt:${d.id}`,
          title:
            dType === 'money_lent'
              ? `Money Lent: ${d.personName}`
              : d.direction === 'receive'
                ? `To Receive: ${d.personName}`
                : dType === 'cash_borrowed'
                  ? `Cash Borrowed: ${d.personName}`
                  : dType === 'credit_purchase'
                    ? `Credit Purchase: ${d.itemTitle || d.personName}`
                    : `To Pay: ${d.personName}`,
          amount: d.direction === 'receive' ? Math.abs(d.originalAmount) : -Math.abs(d.originalAmount),
          date: d.date,
          createdAt: d.createdAt,
          type: (d.direction === 'receive' ? 'debt_receive' : 'debt_pay') as DashboardRecentActivityType,
          category:
            dType === 'money_lent'
              ? `Money Lent · ${d.status}`
              : d.direction === 'receive'
                ? `Receivable · ${d.status}`
                : dType === 'cash_borrowed'
                  ? `Cash Borrowed · ${d.status}`
                  : dType === 'credit_purchase'
                    ? `Credit Purchase · ${d.status}`
                    : `Payable · ${d.status}`
        };
      }),
    ...(params.debtRepayments || [])
      .filter((rep) => {
        if (!rep || rep.linkedExpenseId || rep.linkedIncomeId) return false;
        const parent = debtById.get(rep.debtId);
        return Boolean(
          parent &&
            !parent.isArchived &&
            parent.direction === 'pay' &&
            resolveDebtType(parent) !== 'item_debt'
        );
      })
      .map((rep) => {
        const parent = debtById.get(rep.debtId);
        return {
          id: `debt_rep:${rep.id}`,
          title: `Repaid ${parent?.personName || 'Debt'}`,
          amount: -Math.abs(rep.amount),
          date: rep.date,
          createdAt: rep.createdAt,
          type: 'debt_pay' as const,
          category: `Debt Repayment · ${rep.paymentMethod}`
        };
      })
  ];

  items.sort((a, b) => {
    const dateDiff = (b.date || '').localeCompare(a.date || '');
    if (dateDiff !== 0) return dateDiff;
    const createdDiff = (b.createdAt || '').localeCompare(a.createdAt || '');
    if (createdDiff !== 0) return createdDiff;
    return b.id.localeCompare(a.id);
  });

  return items.slice(0, Math.max(0, limit));
}

export function deriveDebtStatus(originalAmount: number, totalPaid: number): DebtStatus {
  const safeOriginal = Number(Math.max(0, originalAmount).toFixed(2));
  const safePaid = Number(Math.max(0, totalPaid).toFixed(2));
  if (safeOriginal > 0 && safePaid >= safeOriginal) {
    return 'Paid';
  }
  if (safePaid > 0) {
    return 'Partially Paid';
  }
  return 'Pending';
}

export function resolveDebtsWithRepayments(
  debts: DebtRecord[],
  repayments: DebtRepayment[],
  referenceDateStr: string = getTodayString()
): ResolvedDebtItem[] {
  const seenRepaymentIds = new Set<string>();
  const byDebtId = new Map<string, DebtRepayment[]>();
  for (const rep of repayments) {
    if (!rep || !rep.debtId) continue;
    if (rep.id) {
      if (seenRepaymentIds.has(rep.id)) continue;
      seenRepaymentIds.add(rep.id);
    }
    const list = byDebtId.get(rep.debtId);
    if (list) {
      list.push(rep);
    } else {
      byDebtId.set(rep.debtId, [rep]);
    }
  }

  return debts.map((debt) => {
    const linkedReps = [...(byDebtId.get(debt.id) || [])].sort((a, b) => {
      const dateDiff = (b.date || '').localeCompare(a.date || '');
      if (dateDiff !== 0) return dateDiff;
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    });

    const originalAmount = Number(Math.max(0, Number(debt.originalAmount) || 0).toFixed(2));
    const totalPaidRaw = linkedReps.reduce((sum, r) => sum + Math.max(0, Number(r.amount) || 0), 0);
    const totalPaid = Number(Math.min(originalAmount, totalPaidRaw).toFixed(2));
    const remainingBalance = Number(Math.max(0, originalAmount - totalPaid).toFixed(2));
    const progressPercentage =
      originalAmount > 0 ? Math.min(100, Math.max(0, Math.round((totalPaid / originalAmount) * 100))) : 0;
    const status = deriveDebtStatus(originalAmount, totalPaid);
    const isOverdue =
      !debt.isArchived &&
      status !== 'Paid' &&
      Boolean(debt.dueDate) &&
      String(debt.dueDate) < referenceDateStr;

    return {
      debt: {
        ...debt,
        status
      },
      repayments: linkedReps,
      originalAmount,
      totalPaid,
      remainingBalance,
      progressPercentage,
      status,
      isOverdue
    };
  });
}

export function calculateDebtSummary(
  debts: DebtRecord[],
  repayments: DebtRepayment[]
): DebtSummary {
  const resolved = resolveDebtsWithRepayments(debts, repayments);

  let totalToReceive = 0;
  let totalCollected = 0;
  let outstandingReceivables = 0;
  let totalToPay = 0;
  let totalPaidOut = 0;
  let outstandingPayables = 0;
  let activeReceivableCount = 0;
  let activePayableCount = 0;
  let archivedCount = 0;

  for (const item of resolved) {
    if (item.debt.isArchived) {
      archivedCount += 1;
      continue;
    }

    if (item.debt.direction === 'receive') {
      activeReceivableCount += 1;
      totalToReceive += item.originalAmount;
      totalCollected += item.totalPaid;
      outstandingReceivables += item.remainingBalance;
    } else {
      activePayableCount += 1;
      totalToPay += item.originalAmount;
      totalPaidOut += item.totalPaid;
      outstandingPayables += item.remainingBalance;
    }
  }

  return {
    totalToReceive: Number(totalToReceive.toFixed(2)),
    totalCollected: Number(totalCollected.toFixed(2)),
    outstandingReceivables: Number(outstandingReceivables.toFixed(2)),
    totalToPay: Number(totalToPay.toFixed(2)),
    totalPaidOut: Number(totalPaidOut.toFixed(2)),
    outstandingPayables: Number(outstandingPayables.toFixed(2)),
    netDebtPosition: Number((outstandingReceivables - outstandingPayables).toFixed(2)),
    activeReceivableCount,
    activePayableCount,
    archivedCount
  };
}

export function resolveMonthFilterState(
  monthStr: string,
  referenceDate: Date = new Date()
): { preset: DateFilterPreset | 'all'; customStart: string; customEnd: string } {
  const trimmed = String(monthStr || '').trim();
  if (!/^\d{4}-\d{2}$/.test(trimmed)) {
    return { preset: 'all', customStart: '', customEnd: '' };
  }
  const thisMonth = getMonthString(referenceDate);
  if (trimmed === thisMonth) {
    return { preset: 'this_month', customStart: '', customEnd: '' };
  }
  const prevMonthDate = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - 1, 1);
  const lastMonth = getMonthString(prevMonthDate);
  if (trimmed === lastMonth) {
    return { preset: 'last_month', customStart: '', customEnd: '' };
  }
  const bounds = getMonthDateBounds(trimmed);
  return {
    preset: 'custom',
    customStart: bounds.periodStart,
    customEnd: bounds.periodEnd
  };
}

export function getActiveMonthFromDateFilter(
  preset: DateFilterPreset | 'all',
  customStart?: string,
  customEnd?: string,
  referenceDate: Date = new Date()
): string {
  if (preset === 'this_month') {
    return getMonthString(referenceDate);
  }
  if (preset === 'last_month') {
    return getMonthString(new Date(referenceDate.getFullYear(), referenceDate.getMonth() - 1, 1));
  }
  if (
    preset === 'custom' &&
    typeof customStart === 'string' &&
    typeof customEnd === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(customStart) &&
    /^\d{4}-\d{2}-\d{2}$/.test(customEnd) &&
    customStart.slice(0, 7) === customEnd.slice(0, 7)
  ) {
    const monthStr = customStart.slice(0, 7);
    const bounds = getMonthDateBounds(monthStr);
    if (customStart === bounds.periodStart && customEnd === bounds.periodEnd) {
      return monthStr;
    }
  }
  return '';
}

export interface AttendanceOverviewSummary {
  jobsCompleted: number;
  daysWorked: number;
  fullDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  holidayDays: number;
  totalRecordedDays: number;
  totalEarnings: number;
  totalSalaryPaid: number;
  pendingSalary: number;
  overpaidSalary: number;
  payoutCount: number;
  isSalaryConfigured: boolean;
  hasMultipleJobsPerDay: boolean;
}

export interface DateWiseAttendanceRow {
  date: string;
  primaryRecord: AttendanceRecord;
  records: AttendanceRecord[];
  jobsCount: number;
  status: AttendanceStatus;
  dayType?: AttendanceDayType;
  earnedSalary: number;
  baseSalary: number;
  addonSalary: number;
  notes: string;
}

export function buildDateWiseAttendanceSummary(
  records: AttendanceRecord[],
  config: Partial<SalaryConfig> = {}
): DateWiseAttendanceRow[] {
  const byDate = new Map<string, AttendanceRecord[]>();
  for (const record of records) {
    if (!record || !record.date) continue;
    const list = byDate.get(record.date);
    if (list) {
      list.push(record);
    } else {
      byDate.set(record.date, [record]);
    }
  }

  const rows: DateWiseAttendanceRow[] = [];
  for (const [date, group] of byDate.entries()) {
    const primaryRecord = group[0];
    const resolved = resolveAttendanceRecordSalary(primaryRecord, config);
    const jobsCount = group.filter((r) => r.status === 'Present').length;
    const combinedNotes = group
      .map((r) => (r.notes || '').trim())
      .filter(Boolean)
      .join(' · ');

    rows.push({
      date,
      primaryRecord,
      records: group,
      jobsCount,
      status: primaryRecord.status,
      dayType: primaryRecord.status === 'Present' ? resolved.dayType : undefined,
      earnedSalary: resolved.earnedSalary,
      baseSalary: resolved.baseSalary,
      addonSalary: resolved.addonSalary,
      notes: combinedNotes
    });
  }

  rows.sort((a, b) => b.date.localeCompare(a.date));
  return rows;
}

export function calculateAttendanceOverviewSummary(
  attendanceRecords: AttendanceRecord[],
  payouts: SalaryPayout[],
  config: SalaryConfig,
  preset: DateFilterPreset | 'all' = 'this_month',
  customStart?: string,
  customEnd?: string,
  referenceDate: Date = new Date()
): AttendanceOverviewSummary {
  const rawPeriodRecords = filterRecordsByDateRange(
    attendanceRecords,
    preset,
    customStart,
    customEnd,
    referenceDate
  );

  const salarySummary = calculatePeriodSalarySummary(
    attendanceRecords,
    payouts,
    config,
    preset,
    customStart,
    customEnd,
    referenceDate
  );

  const periodPayouts = filterRecordsByDateRange(
    payouts.map((p) => ({ ...p, date: p.periodStart })),
    preset,
    customStart,
    customEnd,
    referenceDate
  );

  const presentByDate = new Map<string, number>();
  let jobsCompleted = 0;
  for (const rec of rawPeriodRecords) {
    if (rec && rec.status === 'Present') {
      jobsCompleted += 1;
      if (rec.date) {
        presentByDate.set(rec.date, (presentByDate.get(rec.date) || 0) + 1);
      }
    }
  }

  const hasMultipleJobsPerDay = Array.from(presentByDate.values()).some((count) => count > 1);

  return {
    jobsCompleted,
    daysWorked: salarySummary.presentDays,
    fullDays: salarySummary.fullDays,
    halfDays: salarySummary.halfDays,
    absentDays: salarySummary.absentDays,
    leaveDays: salarySummary.leaveDays,
    holidayDays: salarySummary.holidayDays,
    totalRecordedDays: salarySummary.recordCount,
    totalEarnings: salarySummary.earnedSalary,
    totalSalaryPaid: salarySummary.salaryReceived,
    pendingSalary: salarySummary.remainingSalary,
    overpaidSalary: salarySummary.overpaidAmount,
    payoutCount: periodPayouts.length,
    isSalaryConfigured: salarySummary.isConfigured,
    hasMultipleJobsPerDay
  };
}

export interface PeriodDebtSummary {
  totalDebtGiven: number;
  totalDebtTaken: number;
  repaymentsReceived: number;
  repaymentsMade: number;
  outstandingReceivable: number;
  outstandingPayable: number;
  overallOutstandingReceivable: number;
  overallOutstandingPayable: number;
  netPeriodPosition: number;
  periodReceivableCount: number;
  periodPayableCount: number;
  repaymentsReceivedCount: number;
  repaymentsMadeCount: number;
  activeReceivableCount: number;
  activePayableCount: number;
  archivedCount: number;
}

export function calculatePeriodDebtSummary(
  debts: DebtRecord[],
  repayments: DebtRepayment[],
  preset: DateFilterPreset | 'all' = 'all',
  customStart?: string,
  customEnd?: string,
  referenceDate: Date = new Date()
): PeriodDebtSummary {
  const periodDebts = filterRecordsByDateRange(debts, preset, customStart, customEnd, referenceDate);
  const periodCalc = calculateDebtSummary(periodDebts, repayments);
  const allCalc = calculateDebtSummary(debts, repayments);

  const debtById = new Map<string, DebtRecord>();
  for (const debt of debts) {
    if (debt && debt.id && !debtById.has(debt.id)) {
      debtById.set(debt.id, debt);
    }
  }

  // Deduplicate repayments by ID and group by debtId so partial/full repayments are capped
  // strictly at parent debt's originalAmount and never double-counted.
  const seenRepaymentIds = new Set<string>();
  const repaymentsByDebtId = new Map<string, DebtRepayment[]>();
  for (const rep of repayments) {
    if (!rep || !rep.id || !rep.debtId) continue;
    if (seenRepaymentIds.has(rep.id)) continue;
    seenRepaymentIds.add(rep.id);
    const bucket = repaymentsByDebtId.get(rep.debtId);
    if (bucket) {
      bucket.push(rep);
    } else {
      repaymentsByDebtId.set(rep.debtId, [rep]);
    }
  }

  let repaymentsReceived = 0;
  let repaymentsMade = 0;
  let repaymentsReceivedCount = 0;
  let repaymentsMadeCount = 0;

  for (const [debtId, list] of repaymentsByDebtId.entries()) {
    const parentDebt = debtById.get(debtId);
    if (!parentDebt || parentDebt.isArchived) continue;

    const sortedList = [...list].sort((a, b) => {
      const dateDiff = (a.date || '').localeCompare(b.date || '');
      if (dateDiff !== 0) return dateDiff;
      const createdDiff = (a.createdAt || '').localeCompare(b.createdAt || '');
      if (createdDiff !== 0) return createdDiff;
      return a.id.localeCompare(b.id);
    });

    let remainingPrincipal = Number(Math.max(0, Number(parentDebt.originalAmount) || 0).toFixed(2));
    for (const rep of sortedList) {
      const rawAmt = Math.max(0, Number(rep.amount) || 0);
      const effectiveAmt = Number(Math.min(remainingPrincipal, rawAmt).toFixed(2));
      remainingPrincipal = Number(Math.max(0, remainingPrincipal - effectiveAmt).toFixed(2));
      if (effectiveAmt <= 0) continue;

      const inPeriod =
        preset === 'all' ||
        filterRecordsByDateRange([rep], preset, customStart, customEnd, referenceDate).length > 0;
      if (!inPeriod) continue;

      // Exclusively use existing DebtRecord.direction field (never labels or numeric signs)
      if (parentDebt.direction === 'receive') {
        repaymentsReceived += effectiveAmt;
        repaymentsReceivedCount += 1;
      } else if (parentDebt.direction === 'pay') {
        repaymentsMade += effectiveAmt;
        repaymentsMadeCount += 1;
      }
    }
  }

  return {
    totalDebtGiven: periodCalc.totalToReceive,
    totalDebtTaken: periodCalc.totalToPay,
    repaymentsReceived: Number(repaymentsReceived.toFixed(2)),
    repaymentsMade: Number(repaymentsMade.toFixed(2)),
    outstandingReceivable: periodCalc.outstandingReceivables,
    outstandingPayable: periodCalc.outstandingPayables,
    overallOutstandingReceivable: allCalc.outstandingReceivables,
    overallOutstandingPayable: allCalc.outstandingPayables,
    netPeriodPosition: Number((periodCalc.outstandingReceivables - periodCalc.outstandingPayables).toFixed(2)),
    periodReceivableCount: periodCalc.activeReceivableCount,
    periodPayableCount: periodCalc.activePayableCount,
    repaymentsReceivedCount,
    repaymentsMadeCount,
    activeReceivableCount: allCalc.activeReceivableCount,
    activePayableCount: allCalc.activePayableCount,
    archivedCount: allCalc.archivedCount
  };
}

export type DebtHistoryEventKind =
  | 'debt_given'
  | 'debt_taken'
  | 'repayment_received'
  | 'repayment_made';

export interface DateWiseDebtHistoryEntry {
  id: string;
  debtId: string;
  repaymentId?: string;
  date: string;
  createdAt?: string;
  kind: DebtHistoryEventKind;
  direction: DebtDirection;
  debtType: DebtType;
  personName: string;
  itemTitle?: string;
  expenseCategory?: string;
  amount: number;
  originalDebtAmount: number;
  remainingDebtBalance: number;
  paymentMethod?: PaymentMethod;
  notes?: string;
  isArchived: boolean;
}

export function buildDateWiseDebtHistory(
  debts: DebtRecord[],
  repayments: DebtRepayment[],
  referenceDateStr: string = getTodayString()
): DateWiseDebtHistoryEntry[] {
  const resolved = resolveDebtsWithRepayments(debts, repayments, referenceDateStr);
  const resolvedByDebtId = new Map<string, ResolvedDebtItem>();
  for (const item of resolved) {
    if (item && item.debt?.id) {
      resolvedByDebtId.set(item.debt.id, item);
    }
  }

  const entries: DateWiseDebtHistoryEntry[] = [];

  for (const item of resolved) {
    const { debt, originalAmount, remainingBalance } = item;
    if (!debt || !debt.id) continue;
    const dType = resolveDebtType(debt);
    entries.push({
      id: `origination:${debt.id}`,
      debtId: debt.id,
      date: debt.date,
      createdAt: debt.createdAt,
      kind: debt.direction === 'receive' ? 'debt_given' : 'debt_taken',
      direction: debt.direction,
      debtType: dType,
      personName: debt.personName,
      itemTitle: debt.itemTitle,
      expenseCategory: debt.expenseCategory,
      amount: originalAmount,
      originalDebtAmount: originalAmount,
      remainingDebtBalance: remainingBalance,
      notes: debt.notes,
      isArchived: Boolean(debt.isArchived)
    });
  }

  const seenRepaymentIds = new Set<string>();
  for (const rep of repayments) {
    if (!rep || !rep.id || !rep.debtId) continue;
    if (seenRepaymentIds.has(rep.id)) continue;
    seenRepaymentIds.add(rep.id);
    const parentResolved = resolvedByDebtId.get(rep.debtId);
    if (!parentResolved) continue;
    const parentDebt = parentResolved.debt;
    const dType = resolveDebtType(parentDebt);
    const safeAmount = Number(Math.max(0, Number(rep.amount) || 0).toFixed(2));
    entries.push({
      id: `repayment:${rep.id}`,
      debtId: parentDebt.id,
      repaymentId: rep.id,
      date: rep.date,
      createdAt: rep.createdAt,
      kind: parentDebt.direction === 'receive' ? 'repayment_received' : 'repayment_made',
      direction: parentDebt.direction,
      debtType: dType,
      personName: parentDebt.personName,
      itemTitle: parentDebt.itemTitle,
      expenseCategory: parentDebt.expenseCategory,
      amount: safeAmount,
      originalDebtAmount: parentResolved.originalAmount,
      remainingDebtBalance: parentResolved.remainingBalance,
      paymentMethod: rep.paymentMethod,
      notes: rep.notes,
      isArchived: Boolean(parentDebt.isArchived)
    });
  }

  entries.sort((a, b) => {
    const dateDiff = (b.date || '').localeCompare(a.date || '');
    if (dateDiff !== 0) return dateDiff;
    const createdDiff = (b.createdAt || '').localeCompare(a.createdAt || '');
    if (createdDiff !== 0) return createdDiff;
    // On identical date & timestamp, list repayments above originations so settlement reads cleanly
    if (a.repaymentId && !b.repaymentId) return -1;
    if (!a.repaymentId && b.repaymentId) return 1;
    return b.id.localeCompare(a.id);
  });

  return entries;
}



