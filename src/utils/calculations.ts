import { 
  AttendanceDayType,
  AttendanceRecord, 
  AttendanceStatus,
  DateFilterPreset,
  DebtRecord,
  DebtRepayment,
  DebtStatus,
  DebtSummary,
  DebtType,
  Expense,
  Goal,
  Income,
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

export interface FinancialTotalsOptions {
  debts?: DebtRecord[];
  debtRepayments?: DebtRepayment[];
}

export function calculateFinancialTotals(
  incomes: Income[],
  expenses: Expense[],
  savingsGoals: SavingsGoal[],
  savingsTransactions: SavingsTransaction[],
  options?: FinancialTotalsOptions
) {
  const totalIncome = incomes.reduce((sum, item) => sum + (item.amount || 0), 0);
  const totalExpenses = expenses.reduce((sum, item) => sum + (item.amount || 0), 0);

  const debtById = new Map<string, DebtRecord>();
  const creditPurchaseDebtIds = new Set<string>();
  const originCreditExpenseIds = new Set<string>();
  for (const d of options?.debts || []) {
    if (!d || !d.id) continue;
    debtById.set(d.id, d);
    if (resolveDebtType(d) === 'credit_purchase') {
      creditPurchaseDebtIds.add(d.id);
      if (d.originExpenseId) {
        originCreditExpenseIds.add(d.originExpenseId);
      }
    }
  }

  // Legacy credit_purchase origin expenses count toward Expense Summary immediately,
  // while cash outflow occurs when repaid. Money Lent (money_lent) origin expenses
  // in category 'Debt' ARE immediate cash outflows reducing Available Money.
  const creditPurchaseExpenses = expenses
    .filter(e => {
      if (originCreditExpenseIds.has(e.id)) return true;
      if (!e.debtOriginId) return false;
      if (creditPurchaseDebtIds.has(e.debtOriginId)) return true;
      if (!debtById.has(e.debtOriginId)) {
        return e.category !== 'Debt';
      }
      return false;
    })
    .reduce((sum, e) => sum + (e.amount || 0), 0);
  const cashExpenses = Math.max(0, totalExpenses - creditPurchaseExpenses);

  // cash_borrowed & legacy repayments create linked 'Debt' Expenses (already in cashExpenses).
  // item_debt repayments stay strictly inside the Debt module without affecting Income/Expense/Cash.
  // Only unlinked pay-direction repayments on non-item_debt records (e.g. legacy credit_purchase) count here.
  const debtRepaymentOutflow = (options?.debtRepayments || [])
    .filter(rep => {
      if (!rep || rep.linkedExpenseId || rep.linkedIncomeId) return false;
      const parentDebt = debtById.get(rep.debtId);
      if (!parentDebt) return false;
      if (parentDebt.direction !== 'pay') return false;
      return resolveDebtType(parentDebt) !== 'item_debt';
    })
    .reduce((sum, rep) => sum + (rep.amount || 0), 0);

  // Net saved in savings accounts
  const totalSavingsDeposits = savingsTransactions
    .filter(t => t.type === 'deposit')
    .reduce((sum, t) => sum + (t.amount || 0), 0);
  const totalSavingsWithdrawals = savingsTransactions
    .filter(t => t.type === 'withdrawal')
    .reduce((sum, t) => sum + (t.amount || 0), 0);

  // Current balance in savings
  const currentSavingsBalance = savingsGoals.reduce((sum, g) => sum + (g.currentAmount || 0), 0);

  // Net Goal/Savings Allocations & Total Cash Outflow (Cash Expenses + Goal/Savings Allocations + Direct Debt Repayments)
  const netSavingsTransfer = Math.max(0, totalSavingsDeposits - totalSavingsWithdrawals);
  const totalOutflow = cashExpenses + netSavingsTransfer + debtRepaymentOutflow;
  // Available cash balance = Total Income - Cash Expenses - Net transferred to Savings - Direct Debt Repayments
  const availableBalance = totalIncome - totalOutflow;

  return {
    totalIncome: Number(totalIncome.toFixed(2)),
    totalExpenses: Number(totalExpenses.toFixed(2)),
    cashExpenses: Number(cashExpenses.toFixed(2)),
    creditPurchaseExpenses: Number(creditPurchaseExpenses.toFixed(2)),
    debtRepaymentOutflow: Number(debtRepaymentOutflow.toFixed(2)),
    totalSavingsDeposits: Number(totalSavingsDeposits.toFixed(2)),
    totalSavingsWithdrawals: Number(totalSavingsWithdrawals.toFixed(2)),
    netSavingsTransfer: Number(netSavingsTransfer.toFixed(2)),
    goalAllocations: Number(netSavingsTransfer.toFixed(2)),
    totalOutflow: Number(totalOutflow.toFixed(2)),
    availableBalance: Number(availableBalance.toFixed(2)),
    currentSavingsBalance: Number(currentSavingsBalance.toFixed(2)),
    netCashFlow: Number((totalIncome - (cashExpenses + debtRepaymentOutflow)).toFixed(2))
  };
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
  const byDebtId = new Map<string, DebtRepayment[]>();
  for (const rep of repayments) {
    if (!rep || !rep.debtId) continue;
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


