import type {
  DefaultMonthlySuggestionTemplate,
  MonthlyExpensePromptState,
  MonthlyExpenseSuggestion,
  MonthlyExpenseSuggestionInput,
  MonthlyExpenseSuggestionLog,
  MonthlySuggestionCycleItem
} from '../types/monthlySuggestions';
import { formatLocalCalendarDate, isValidCalendarDateString } from './formatters';

export const DEFAULT_MONTHLY_SUGGESTION_TEMPLATES: ReadonlyArray<DefaultMonthlySuggestionTemplate> = [
  {
    templateKey: 'house_rent',
    title: 'House rent',
    category: 'Housing',
    suggestedAmount: 15000,
    dueDay: 1,
    description: 'Monthly home or apartment rent',
    sortOrder: 1
  },
  {
    templateKey: 'electricity_bill',
    title: 'Electricity bill',
    category: 'Utilities',
    suggestedAmount: 1800,
    dueDay: 5,
    description: 'Monthly electricity utility payment',
    sortOrder: 2
  },
  {
    templateKey: 'water_bill',
    title: 'Water bill',
    category: 'Utilities',
    suggestedAmount: 500,
    dueDay: 7,
    description: 'Monthly water supply bill',
    sortOrder: 3
  },
  {
    templateKey: 'mobile_recharge',
    title: 'Mobile recharge',
    category: 'Utilities',
    suggestedAmount: 399,
    dueDay: 10,
    description: 'Monthly mobile phone plan or recharge',
    sortOrder: 4
  },
  {
    templateKey: 'internet_wifi',
    title: 'Internet / Wi-Fi',
    category: 'Utilities',
    suggestedAmount: 999,
    dueDay: 10,
    description: 'Monthly home broadband or fiber internet',
    sortOrder: 5
  },
  {
    templateKey: 'gas_cylinder',
    title: 'Gas cylinder',
    category: 'Utilities',
    suggestedAmount: 950,
    dueDay: 12,
    description: 'Cooking gas / LPG refill',
    sortOrder: 6
  },
  {
    templateKey: 'subscriptions',
    title: 'Subscriptions',
    category: 'Subscriptions',
    suggestedAmount: 650,
    dueDay: 15,
    description: 'Streaming, cloud storage, and recurring digital plans',
    sortOrder: 7
  },
  {
    templateKey: 'school_fees',
    title: 'School fees',
    category: 'Education',
    suggestedAmount: 4500,
    dueDay: 5,
    description: 'Monthly tuition or education fee',
    sortOrder: 8
  },
  {
    templateKey: 'transport',
    title: 'Transport',
    category: 'Transport',
    suggestedAmount: 2000,
    dueDay: 3,
    description: 'Monthly commute pass, fuel, or transit budget',
    sortOrder: 9
  },
  {
    templateKey: 'insurance',
    title: 'Insurance',
    category: 'Other',
    suggestedAmount: 2500,
    dueDay: 20,
    description: 'Monthly health, life, or vehicle insurance premium',
    sortOrder: 10
  }
];

export interface UserLocalCalendarContext {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  targetMonth: string; // YYYY-MM
  todayDate: string; // YYYY-MM-DD
  monthLabel: string; // e.g. December 2026
}

export function isValidTargetMonth(targetMonth: unknown): targetMonth is string {
  if (typeof targetMonth !== 'string') return false;
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(targetMonth.trim());
}

/**
 * Resolves the user's current local calendar year/month/day using either an explicit
 * IANA timeZone (e.g. 'Asia/Kolkata', 'America/Los_Angeles'), a fixed UTC offset in
 * minutes, or the browser's active local timezone.
 */
export function getUserLocalCalendarContext(
  now: Date = new Date(),
  options?: { timeZone?: string; utcOffsetMinutes?: number }
): UserLocalCalendarContext {
  let todayDate: string;
  if (options?.utcOffsetMinutes !== undefined) {
    todayDate = formatLocalCalendarDate(now, options.utcOffsetMinutes);
  } else if (options?.timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: options.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(now);
    const y = parts.find(p => p.type === 'year')?.value;
    const m = parts.find(p => p.type === 'month')?.value;
    const d = parts.find(p => p.type === 'day')?.value;
    if (!y || !m || !d) {
      throw new Error(`Could not resolve local date for timezone ${options.timeZone}.`);
    }
    todayDate = `${y}-${m}-${d}`;
  } else {
    todayDate = formatLocalCalendarDate(now);
  }

  const year = Number(todayDate.slice(0, 4));
  const month = Number(todayDate.slice(5, 7));
  const day = Number(todayDate.slice(8, 10));
  const targetMonth = `${todayDate.slice(0, 4)}-${todayDate.slice(5, 7)}`;

  return {
    year,
    month,
    day,
    targetMonth,
    todayDate,
    monthLabel: formatMonthYearLabel(targetMonth)
  };
}

export function formatMonthYearLabel(targetMonth: string): string {
  if (!isValidTargetMonth(targetMonth)) {
    return targetMonth;
  }
  const year = Number(targetMonth.slice(0, 4));
  const month = Number(targetMonth.slice(5, 7));
  const dt = new Date(Date.UTC(year, month - 1, 15));
  return dt.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
  });
}

/**
 * Resolves a suggestion's configured dueDay (1-31) to a valid YYYY-MM-DD date
 * within `targetMonth`, clamping out-of-range days (e.g. 31 -> 28/29/30).
 */
export function clampDueDayToMonth(targetMonth: string, dueDay: number): string {
  if (!isValidTargetMonth(targetMonth)) {
    throw new Error('Target month must be formatted as YYYY-MM.');
  }
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) {
    throw new Error('Due day must be a whole number between 1 and 31.');
  }
  const year = Number(targetMonth.slice(0, 4));
  const month = Number(targetMonth.slice(5, 7));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const clampedDay = Math.min(Math.max(1, dueDay), daysInMonth);
  return `${targetMonth}-${String(clampedDay).padStart(2, '0')}`;
}

export function formatShortDueDateLabel(targetMonth: string, dueDay: number): string {
  const iso = clampDueDayToMonth(targetMonth, dueDay);
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  });
}

/**
 * Resolves the expense_date to persist when adding a suggested expense for `targetMonth`.
 * If `todayDate` is in `targetMonth` and the due date is later in the month, clamps to
 * `todayDate` so the confirmed expense immediately counts in Dashboard "This Month" totals
 * (which filter `YYYY-MM-01 .. today`) while remaining in `targetMonth`.
 */
export function resolveSuggestedExpenseDate(
  targetMonth: string,
  dueDay: number,
  todayDate?: string
): string {
  const clampedDue = clampDueDayToMonth(targetMonth, dueDay);
  if (todayDate && isValidCalendarDateString(todayDate)) {
    const todayMonth = todayDate.slice(0, 7);
    if (todayMonth === targetMonth && clampedDue > todayDate) {
      return todayDate;
    }
  }
  return clampedDue;
}

export type MonthlySuggestionValidationResult =
  | {
      ok: true;
      payload: {
        title: string;
        category: string;
        suggestedAmount: number;
        dueDay: number;
        description: string | null;
        isActive: boolean;
        templateKey: string | null;
        sortOrder: number;
      };
    }
  | {
      ok: false;
      error: string;
    };

export function validateMonthlySuggestionInput(
  input: MonthlyExpenseSuggestionInput
): MonthlySuggestionValidationResult {
  const title = typeof input?.title === 'string' ? input.title.trim() : '';
  if (!title) {
    return { ok: false, error: 'Expense name is required.' };
  }
  if (title.length > 120) {
    return { ok: false, error: 'Expense name cannot exceed 120 characters.' };
  }

  const category = typeof input?.category === 'string' ? input.category.trim() : '';
  if (!category) {
    return { ok: false, error: 'Please choose an expense category.' };
  }
  if (category.length > 80) {
    return { ok: false, error: 'Category name cannot exceed 80 characters.' };
  }

  const rawAmount = Number(input?.suggestedAmount);
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    return { ok: false, error: 'Suggested amount must be greater than zero.' };
  }
  const roundedAmount = Number(rawAmount.toFixed(2));
  if (roundedAmount <= 0 || roundedAmount > 9999999999.99) {
    return { ok: false, error: 'Suggested amount must be between 0.01 and 9,999,999,999.99.' };
  }

  const rawDueDay = Number(input?.dueDay);
  if (!Number.isInteger(rawDueDay) || rawDueDay < 1 || rawDueDay > 31) {
    return { ok: false, error: 'Due day must be a whole number between 1 and 31.' };
  }

  const rawDesc = typeof input?.description === 'string' ? input.description.trim() : '';
  if (rawDesc.length > 500) {
    return { ok: false, error: 'Description cannot exceed 500 characters.' };
  }

  const rawTemplateKey =
    typeof input?.templateKey === 'string' && input.templateKey.trim()
      ? input.templateKey.trim().slice(0, 64)
      : null;

  const sortOrder =
    typeof input?.sortOrder === 'number' && Number.isInteger(input.sortOrder)
      ? input.sortOrder
      : 0;

  return {
    ok: true,
    payload: {
      title,
      category,
      suggestedAmount: roundedAmount,
      dueDay: rawDueDay,
      description: rawDesc || null,
      isActive: input?.isActive !== false,
      templateKey: rawTemplateKey,
      sortOrder
    }
  };
}

export function buildMonthlySuggestionCycleItems(
  suggestions: MonthlyExpenseSuggestion[],
  logs: MonthlyExpenseSuggestionLog[],
  targetMonth: string
): MonthlySuggestionCycleItem[] {
  if (!isValidTargetMonth(targetMonth)) {
    return [];
  }

  const logBySuggestionId = new Map<string, MonthlyExpenseSuggestionLog>();
  for (const log of logs) {
    if (log.targetMonth === targetMonth && log.status === 'added' && log.suggestionId) {
      logBySuggestionId.set(log.suggestionId, log);
    }
  }

  return suggestions
    .filter(s => s.isActive)
    .slice()
    .sort((a, b) => {
      if (a.dueDay !== b.dueDay) return a.dueDay - b.dueDay;
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.title.localeCompare(b.title);
    })
    .map(suggestion => {
      const log = logBySuggestionId.get(suggestion.id);
      return {
        suggestion,
        targetMonth,
        scheduledDueDate: clampDueDayToMonth(targetMonth, suggestion.dueDay),
        isAddedForMonth: Boolean(log),
        log
      };
    });
}

export function shouldAutoOpenMonthlySuggestionsPopup(params: {
  isAuthenticated: boolean;
  isOffline: boolean;
  isReady: boolean;
  isDashboardTab: boolean;
  targetMonth: string;
  suggestions: MonthlyExpenseSuggestion[];
  logs: MonthlyExpenseSuggestionLog[];
  promptState: MonthlyExpensePromptState | null;
}): boolean {
  if (!params.isAuthenticated || params.isOffline || !params.isReady || !params.isDashboardTab) {
    return false;
  }
  if (!isValidTargetMonth(params.targetMonth)) {
    return false;
  }
  if (params.promptState?.targetMonth === params.targetMonth && params.promptState.dismissedAt) {
    return false;
  }

  const activeSuggestions = params.suggestions.filter(s => s.isActive);
  if (activeSuggestions.length === 0) {
    // Allow showing the initial empty-state onboarding once per month until dismissed,
    // unless the user already has inactive-only suggestions they explicitly paused.
    return params.suggestions.length === 0;
  }

  const cycleItems = buildMonthlySuggestionCycleItems(
    params.suggestions,
    params.logs,
    params.targetMonth
  );
  return cycleItems.some(item => !item.isAddedForMonth);
}
