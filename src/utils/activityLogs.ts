import {
  AttendanceRecord,
  CurrencyCode,
  DebtRecord,
  DebtRepayment,
  Expense,
  Goal,
  Income,
  SalaryPayout,
  SavingsGoal,
  SavingsTransaction
} from '../types';
import { resolveDebtType } from './calculations';
import { formatCurrency, formatHumanDate } from './formatters';

export type ActivityLogSection =
  | 'expenses'
  | 'income'
  | 'debt'
  | 'savings'
  | 'attendance'
  | 'salary';

export interface ActivityLogEntry {
  id: string;
  section: ActivityLogSection;
  title: string;
  subtitle?: string;
  categoryLabel: string;
  filterKey: string;
  secondaryFilterKey?: string;
  date: string;
  timestampIso: string;
  formattedTime?: string;
  amountText?: string;
  amountTone?: 'positive' | 'negative' | 'neutral';
  metaParts: string[];
  details?: string;
}

export interface ActivityLogDataBundle {
  currency: CurrencyCode;
  expenses: Expense[];
  incomes: Income[];
  debts: DebtRecord[];
  debtRepayments: DebtRepayment[];
  savingsGoals: SavingsGoal[];
  savingsTransactions: SavingsTransaction[];
  goals: Goal[];
  attendance: AttendanceRecord[];
  salaryPayouts: SalaryPayout[];
}

export interface ActivityLogSectionMeta {
  title: string;
  subtitle: string;
  emptyTitle: string;
  emptyDescription: string;
  primaryFilterLabel: string;
  secondaryFilterLabel?: string;
}

export const SECTION_ACTIVITY_META: Record<ActivityLogSection, ActivityLogSectionMeta> = {
  expenses: {
    title: 'Expense Activity Log',
    subtitle: 'Chronological record of expenses, categories, payment methods, and linked transactions.',
    emptyTitle: 'No expense activity yet',
    emptyDescription: 'Saved expenses will appear here with timestamps, categories, and payment details.',
    primaryFilterLabel: 'Category',
    secondaryFilterLabel: 'Payment Method'
  },
  income: {
    title: 'Income Activity Log',
    subtitle: 'Chronological record of income inflows, sources, salary payouts, and debt collections.',
    emptyTitle: 'No income activity yet',
    emptyDescription: 'Saved income entries will appear here with timestamps and source attribution.',
    primaryFilterLabel: 'Source'
  },
  debt: {
    title: 'Debt Activity Log',
    subtitle: 'Complete timeline of debt creation, repayments, collections, and ledger links.',
    emptyTitle: 'No debt activity yet',
    emptyDescription: 'Debt records, repayments, and collections will appear here chronologically.',
    primaryFilterLabel: 'Event Type',
    secondaryFilterLabel: 'Direction'
  },
  savings: {
    title: 'Savings Activity Log',
    subtitle: 'Chronological record of goal savings deposits and withdrawals across connected accounts.',
    emptyTitle: 'No savings activity yet',
    emptyDescription: 'Deposits and withdrawals across your goal savings accounts will appear here.',
    primaryFilterLabel: 'Type',
    secondaryFilterLabel: 'Goal'
  },
  attendance: {
    title: 'Attendance Activity Log',
    subtitle: 'Saved attendance log entries showing daily status, shift length, add-ons, and notes.',
    emptyTitle: 'No attendance logs yet',
    emptyDescription: 'Your daily Present, Absent, and Holiday records will appear here.',
    primaryFilterLabel: 'Status'
  },
  salary: {
    title: 'Salary Activity Log',
    subtitle: 'Unified history of recorded salary payouts and daily attendance-earned salary snapshots.',
    emptyTitle: 'No salary activity yet',
    emptyDescription: 'Recorded salary payouts and daily earnings snapshots will appear here.',
    primaryFilterLabel: 'Record Type'
  }
};

function toSortableTimestamp(dateStr?: string, timeStr?: string, createdAt?: string): {
  sortKey: number;
  timestampIso: string;
  formattedTime?: string;
} {
  if (createdAt) {
    const parsedCreated = Date.parse(createdAt);
    if (!isNaN(parsedCreated)) {
      const timeLabel = timeStr
        ? formatWallTime(timeStr)
        : new Date(parsedCreated).toLocaleTimeString('en-US', {
            hour: 'numeric',
            minute: '2-digit'
          });
      const dateWeight = dateStr ? Date.parse(`${dateStr}T23:59:59`) || parsedCreated : parsedCreated;
      return {
        sortKey: Math.max(dateWeight, parsedCreated),
        timestampIso: createdAt,
        formattedTime: timeLabel
      };
    }
  }

  const normalizedDate = dateStr || '1970-01-01';
  const normalizedTime = timeStr && /^\d{2}:\d{2}/.test(timeStr) ? timeStr.slice(0, 5) : '00:00';
  const combined = Date.parse(`${normalizedDate}T${normalizedTime}:00`) || 0;
  return {
    sortKey: combined,
    timestampIso: `${normalizedDate}T${normalizedTime}:00`,
    formattedTime: timeStr ? formatWallTime(timeStr) : undefined
  };
}

function formatWallTime(timeStr?: string): string | undefined {
  if (!timeStr) return undefined;
  const match = /^(\d{2}):(\d{2})/.exec(timeStr.trim());
  if (!match) return undefined;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (isNaN(hh) || isNaN(mm) || hh > 23 || mm > 59) return undefined;
  const d = new Date(2000, 0, 1, hh, mm, 0);
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

export function formatActivityTimestampLabel(entry: ActivityLogEntry): string {
  const dateLabel = formatHumanDate(entry.date);
  return entry.formattedTime ? `${dateLabel} · ${entry.formattedTime}` : dateLabel;
}

export function buildSectionActivityLogs(
  section: ActivityLogSection,
  data: ActivityLogDataBundle
): ActivityLogEntry[] {
  const entriesWithSort: Array<{ sortKey: number; entry: ActivityLogEntry }> = [];
  const { currency } = data;

  if (section === 'expenses') {
    for (const exp of data.expenses) {
      const timing = toSortableTimestamp(exp.date, exp.time, exp.createdAt);
      const metaParts = [exp.category, exp.paymentMethod];
      if (exp.sourceNoteId) metaParts.push('From Note');
      if (exp.debtRepaymentId) metaParts.push('Debt Repayment');
      else if (exp.debtOriginId) metaParts.push('Credit Purchase');
      if (exp.isRecurring && exp.recurringFrequency && exp.recurringFrequency !== 'None') {
        metaParts.push(`Recurring · ${exp.recurringFrequency}`);
      }

      entriesWithSort.push({
        sortKey: timing.sortKey,
        entry: {
          id: `exp_${exp.id}`,
          section: 'expenses',
          title: exp.title,
          categoryLabel: exp.category,
          filterKey: exp.category,
          secondaryFilterKey: exp.paymentMethod,
          date: exp.date,
          timestampIso: timing.timestampIso,
          formattedTime: timing.formattedTime,
          amountText: `-${formatCurrency(exp.amount, currency)}`,
          amountTone: 'negative',
          metaParts,
          details: exp.notes || undefined
        }
      });
    }
  } else if (section === 'income') {
    for (const inc of data.incomes) {
      const timing = toSortableTimestamp(inc.date, inc.time, inc.createdAt);
      const metaParts = [inc.source];
      if (inc.salaryPayoutId) metaParts.push('Salary Payout');
      if (inc.debtRepaymentId) metaParts.push('Debt Collection');
      else if (inc.debtOriginId) metaParts.push('Cash Borrowed');

      entriesWithSort.push({
        sortKey: timing.sortKey,
        entry: {
          id: `inc_${inc.id}`,
          section: 'income',
          title: inc.title,
          categoryLabel: inc.source,
          filterKey: inc.source,
          date: inc.date,
          timestampIso: timing.timestampIso,
          formattedTime: timing.formattedTime,
          amountText: `+${formatCurrency(inc.amount, currency)}`,
          amountTone: 'positive',
          metaParts,
          details: inc.notes || undefined
        }
      });
    }
  } else if (section === 'debt') {
    const debtById = new Map(data.debts.map(d => [d.id, d]));

    for (const debt of data.debts) {
      const timing = toSortableTimestamp(debt.date, undefined, debt.createdAt);
      const resolvedType = resolveDebtType(debt);
      const typeLabel =
        resolvedType === 'cash_borrowed'
          ? 'Cash Borrowed'
          : resolvedType === 'money_lent'
            ? 'Money Lent'
            : resolvedType === 'item_debt'
              ? 'Item Debt'
              : resolvedType === 'credit_purchase'
                ? 'Credit Purchase'
                : resolvedType === 'receivable'
                  ? 'Receivable'
                  : 'Payable';

      const directionLabel = debt.direction === 'receive' ? 'To Receive' : 'To Pay';
      const ledgerLabel = debt.originIncomeId
        ? 'Added to Income'
        : debt.originExpenseId
          ? 'Added to Expenses'
          : 'No cash transaction';

      const metaParts = ['Debt Created', directionLabel, typeLabel, ledgerLabel];
      if (debt.isArchived) metaParts.push('Archived');

      entriesWithSort.push({
        sortKey: timing.sortKey,
        entry: {
          id: `debt_${debt.id}`,
          section: 'debt',
          title: debt.itemTitle ? `${debt.personName} · ${debt.itemTitle}` : debt.personName,
          categoryLabel: typeLabel,
          filterKey: 'Created',
          secondaryFilterKey: directionLabel,
          date: debt.date,
          timestampIso: timing.timestampIso,
          formattedTime: timing.formattedTime,
          amountText: formatCurrency(debt.originalAmount, currency),
          amountTone: debt.direction === 'receive' ? 'positive' : 'negative',
          metaParts,
          details: debt.notes || undefined
        }
      });
    }

    for (const rep of data.debtRepayments) {
      const parent = debtById.get(rep.debtId);
      const timing = toSortableTimestamp(rep.date, undefined, rep.createdAt);
      const isReceive = parent ? parent.direction === 'receive' : false;
      const directionLabel = isReceive ? 'To Receive' : 'To Pay';
      const eventLabel = isReceive ? 'Collection Received' : 'Repayment Paid';
      const ledgerLabel = rep.linkedIncomeId
        ? 'Added to Income'
        : rep.linkedExpenseId
          ? 'Added to Expenses'
          : 'No cash transaction';

      const metaParts = [eventLabel, directionLabel, rep.paymentMethod, ledgerLabel];

      entriesWithSort.push({
        sortKey: timing.sortKey,
        entry: {
          id: `rep_${rep.id}`,
          section: 'debt',
          title: parent
            ? `${eventLabel} · ${parent.personName}`
            : eventLabel,
          categoryLabel: eventLabel,
          filterKey: 'Repayments & Collections',
          secondaryFilterKey: directionLabel,
          date: rep.date,
          timestampIso: timing.timestampIso,
          formattedTime: timing.formattedTime,
          amountText: `${isReceive ? '+' : '-'}${formatCurrency(rep.amount, currency)}`,
          amountTone: isReceive ? 'positive' : 'negative',
          metaParts,
          details: rep.notes || undefined
        }
      });
    }
  } else if (section === 'savings') {
    const sgById = new Map(data.savingsGoals.map(sg => [sg.id, sg]));
    const goalBySgId = new Map(data.goals.map(g => [g.savingsGoalId, g]));

    for (const tx of data.savingsTransactions) {
      const sg = sgById.get(tx.savingsGoalId);
      const goal = goalBySgId.get(tx.savingsGoalId);
      const accountName = goal?.title || sg?.name || 'Savings Fund';
      const isDeposit = tx.type === 'deposit';
      const typeLabel = isDeposit ? 'Deposit' : 'Withdrawal';
      const timing = toSortableTimestamp(tx.date, undefined, tx.createdAt);

      entriesWithSort.push({
        sortKey: timing.sortKey,
        entry: {
          id: `sav_${tx.id}`,
          section: 'savings',
          title: accountName,
          categoryLabel: typeLabel,
          filterKey: typeLabel,
          secondaryFilterKey: accountName,
          date: tx.date,
          timestampIso: timing.timestampIso,
          formattedTime: timing.formattedTime,
          amountText: `${isDeposit ? '+' : '-'}${formatCurrency(tx.amount, currency)}`,
          amountTone: isDeposit ? 'positive' : 'negative',
          metaParts: [typeLabel, accountName],
          details: tx.note || undefined
        }
      });
    }
  } else if (section === 'attendance') {
    for (const rec of data.attendance) {
      const timing = toSortableTimestamp(rec.date);
      const dayTypeLabel =
        rec.status === 'Present'
          ? rec.dayType === 'half_day'
            ? 'Half Day'
            : 'Full Day'
          : rec.status;
      const metaParts: string[] = [rec.status];
      if (rec.status === 'Present') metaParts.push(dayTypeLabel);
      if ((rec.addonSalary || 0) > 0) {
        metaParts.push(`Add-on +${formatCurrency(rec.addonSalary || 0, currency)}`);
      }

      entriesWithSort.push({
        sortKey: timing.sortKey,
        entry: {
          id: `att_${rec.id}`,
          section: 'attendance',
          title: formatHumanDate(rec.date),
          categoryLabel: rec.status,
          filterKey: rec.status,
          date: rec.date,
          timestampIso: timing.timestampIso,
          amountText:
            typeof rec.dailyEarnedSalary === 'number' && rec.dailyEarnedSalary > 0
              ? formatCurrency(rec.dailyEarnedSalary, currency)
              : undefined,
          amountTone:
            typeof rec.dailyEarnedSalary === 'number' && rec.dailyEarnedSalary > 0
              ? 'positive'
              : 'neutral',
          metaParts,
          details: rec.notes || undefined
        }
      });
    }
  } else if (section === 'salary') {
    for (const payout of data.salaryPayouts) {
      const paidDate = payout.paidAt ? payout.paidAt.slice(0, 10) : payout.periodEnd;
      const timing = toSortableTimestamp(paidDate, undefined, payout.paidAt || payout.createdAt);
      entriesWithSort.push({
        sortKey: timing.sortKey,
        entry: {
          id: `payout_${payout.id}`,
          section: 'salary',
          title: `Salary Payout (${formatHumanDate(payout.periodStart)} – ${formatHumanDate(payout.periodEnd)})`,
          categoryLabel: 'Salary Payout',
          filterKey: 'Salary Payouts',
          date: paidDate,
          timestampIso: timing.timestampIso,
          formattedTime: timing.formattedTime,
          amountText: `+${formatCurrency(payout.amountPaid, currency)}`,
          amountTone: 'positive',
          metaParts: ['Salary Payout', `Period ${payout.periodStart.slice(0, 7)}`],
          details: payout.notes || undefined
        }
      });
    }

    for (const rec of data.attendance) {
      if (rec.status !== 'Present') continue;
      const earned = rec.dailyEarnedSalary || 0;
      const timing = toSortableTimestamp(rec.date);
      const dayLabel = rec.dayType === 'half_day' ? 'Half Day' : 'Full Day';
      const metaParts = ['Daily Earnings', dayLabel];
      if ((rec.addonSalary || 0) > 0) {
        metaParts.push(`Add-on +${formatCurrency(rec.addonSalary || 0, currency)}`);
      }
      entriesWithSort.push({
        sortKey: timing.sortKey,
        entry: {
          id: `sal_day_${rec.id}`,
          section: 'salary',
          title: `Work Earnings · ${formatHumanDate(rec.date)}`,
          categoryLabel: 'Daily Earnings',
          filterKey: 'Daily Earnings',
          date: rec.date,
          timestampIso: timing.timestampIso,
          amountText: `+${formatCurrency(earned, currency)}`,
          amountTone: 'positive',
          metaParts,
          details: rec.notes || undefined
        }
      });
    }
  }

  return entriesWithSort
    .sort((a, b) => b.sortKey - a.sortKey)
    .map(item => item.entry);
}
