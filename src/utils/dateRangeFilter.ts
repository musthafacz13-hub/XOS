import { DateFilterPreset, DateRangeFilter } from '../types';
import {
  formatHumanDate,
  formatLocalCalendarDate,
  isValidCalendarDateString,
  parseCalendarDate
} from './formatters';

export type DashboardDateFilterPreset = 'today' | 'this_month' | 'custom';

export interface DashboardDatePresetOption {
  id: DashboardDateFilterPreset;
  label: string;
}

export const DASHBOARD_DATE_FILTER_OPTIONS: ReadonlyArray<DashboardDatePresetOption> = [
  { id: 'today', label: 'Today' },
  { id: 'this_month', label: 'This Month' },
  { id: 'custom', label: 'Customize' }
];

export type CustomDateRangeValidationResult =
  | { valid: true; startDate: string; endDate: string }
  | { valid: false; error: string };

export type DefaultCustomDateRangeResult =
  | {
      valid: true;
      accountCreationDate: string;
      today: string;
      startDate: string;
      endDate: string;
    }
  | {
      valid: false;
      accountCreationDate: string | null;
      today: string;
      error: string;
    };

/**
 * Resolves the authenticated Supabase user's `created_at` timestamp into a
 * local YYYY-MM-DD calendar date without UTC midnight/prefix truncation shift.
 * Returns null if missing or invalid so callers never invent a start date.
 */
export function resolveAccountCreationDate(
  createdAt?: string | null,
  utcOffsetMinutes?: number
): string | null {
  if (typeof createdAt !== 'string') return null;
  const trimmed = createdAt.trim();
  if (!trimmed) return null;

  // Date-only inputs must not go through `new Date('YYYY-MM-DD')` (which parses as UTC midnight).
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return isValidCalendarDateString(trimmed) ? trimmed : null;
  }

  // Normalize Postgres-style space separator and short offsets (`2026-11-10 20:30:00+00` -> `+00:00`)
  let normalizedIso = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(trimmed)
    ? trimmed.replace(/\s+/, 'T')
    : trimmed;
  normalizedIso = normalizedIso
    .replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
    .replace(/([+-]\d{2})$/, '$1:00');

  const parsed = new Date(normalizedIso);
  if (isNaN(parsed.getTime())) {
    return null;
  }

  return formatLocalCalendarDate(parsed, utcOffsetMinutes);
}

/**
 * Returns today's local YYYY-MM-DD calendar date (or fixed UTC offset date in tests).
 */
export function getLocalTodayDateString(
  now: Date = new Date(),
  utcOffsetMinutes?: number
): string {
  return formatLocalCalendarDate(now, utcOffsetMinutes);
}

/**
 * Builds the default Customize date range (`From` = account creation date,
 * `To` = today) or returns a safe unavailable error when `created_at` is missing.
 */
export function getDefaultCustomDateRange(
  createdAt?: string | null,
  now: Date = new Date(),
  utcOffsetMinutes?: number
): DefaultCustomDateRangeResult {
  const accountCreationDate = resolveAccountCreationDate(createdAt, utcOffsetMinutes);
  const today = getLocalTodayDateString(now, utcOffsetMinutes);

  if (!accountCreationDate) {
    return {
      valid: false,
      accountCreationDate: null,
      today,
      error: 'Your account creation date is unavailable, so custom history bounds cannot be verified. Use Today or This Month.'
    };
  }

  if (accountCreationDate > today) {
    return {
      valid: false,
      accountCreationDate,
      today,
      error: `Your account creation date (${formatHumanDate(accountCreationDate)}) is ahead of your device clock. Please verify your system date.`
    };
  }

  return {
    valid: true,
    accountCreationDate,
    today,
    startDate: accountCreationDate,
    endDate: today
  };
}

/**
 * Validates custom From/To dashboard dates strictly against the user's
 * account creation date and local today.
 */
export function validateCustomDateRange(params: {
  startDate?: string | null;
  endDate?: string | null;
  accountCreationDate?: string | null;
  today: string;
}): CustomDateRangeValidationResult {
  const { startDate, endDate, accountCreationDate, today } = params;

  if (!accountCreationDate || !isValidCalendarDateString(accountCreationDate)) {
    return {
      valid: false,
      error: 'Your account creation date is unavailable, so custom history bounds cannot be verified.'
    };
  }

  if (!today || !isValidCalendarDateString(today)) {
    return {
      valid: false,
      error: 'Unable to determine today’s date.'
    };
  }

  const cleanStart = typeof startDate === 'string' ? startDate.trim() : '';
  const cleanEnd = typeof endDate === 'string' ? endDate.trim() : '';

  if (!cleanStart || !isValidCalendarDateString(cleanStart)) {
    return {
      valid: false,
      error: 'Please enter a valid From date.'
    };
  }

  if (!cleanEnd || !isValidCalendarDateString(cleanEnd)) {
    return {
      valid: false,
      error: 'Please enter a valid To date.'
    };
  }

  if (cleanStart < accountCreationDate) {
    return {
      valid: false,
      error: `Start date cannot be earlier than your account creation date (${formatHumanDate(accountCreationDate)}).`
    };
  }

  if (cleanStart > today || cleanEnd > today) {
    return {
      valid: false,
      error: 'Future dates cannot be selected. End date cannot be later than today.'
    };
  }

  if (cleanStart > cleanEnd) {
    return {
      valid: false,
      error: 'Start date cannot be after end date.'
    };
  }

  return {
    valid: true,
    startDate: cleanStart,
    endDate: cleanEnd
  };
}

/**
 * Restricts any incoming dashboard filter preset to the supported Dashboard presets.
 */
export function normalizeDashboardPreset(preset: DateFilterPreset): DashboardDateFilterPreset {
  if (preset === 'today' || preset === 'this_month' || preset === 'custom') {
    return preset;
  }
  return 'this_month';
}

/**
 * Formats the Dashboard period label accurately for the active dateFilter.
 */
export function formatDashboardPeriodLabel(dateFilter: DateRangeFilter): string {
  const preset = normalizeDashboardPreset(dateFilter.preset);

  if (preset === 'today') return 'Today';
  if (preset === 'this_month') return 'This Month';

  const start = dateFilter.startDate?.trim();
  const end = dateFilter.endDate?.trim();

  if (start && end && isValidCalendarDateString(start) && isValidCalendarDateString(end)) {
    if (start === end) {
      return formatHumanDate(start);
    }

    const startParsed = parseCalendarDate(start);
    const endParsed = parseCalendarDate(end);

    if (!isNaN(startParsed.getTime()) && !isNaN(endParsed.getTime())) {
      if (startParsed.getFullYear() === endParsed.getFullYear()) {
        const startCompact = startParsed.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric'
        });
        const endFull = formatHumanDate(end);
        return `${startCompact} – ${endFull}`;
      }
      return `${formatHumanDate(start)} – ${formatHumanDate(end)}`;
    }
  }

  if (start && isValidCalendarDateString(start)) {
    return `From ${formatHumanDate(start)}`;
  }

  return 'Custom Range';
}

export type DashboardQueryBoundsResult =
  | {
      valid: true;
      preset: DashboardDateFilterPreset;
      startDate: string;
      endDate: string;
      accountCreationDate: string | null;
      today: string;
    }
  | {
      valid: false;
      error: string;
    };

/**
 * Computes inclusive YYYY-MM-01 .. today (or YYYY-MM-<lastDay> when
 * clampToToday is false) local calendar bounds for the active month.
 * Clamping to today prevents unintended future-dated entries from entering
 * This Month Dashboard summaries.
 */
export function getCurrentMonthDateBounds(
  now: Date = new Date(),
  utcOffsetMinutes?: number,
  options?: { clampToToday?: boolean }
): { startDate: string; endDate: string } {
  const today = getLocalTodayDateString(now, utcOffsetMinutes);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const lastDay = new Date(year, month, 0).getDate();
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  const monthEnd = `${ym}-${String(lastDay).padStart(2, '0')}`;
  const clampToToday = options?.clampToToday !== false;
  return {
    startDate: `${ym}-01`,
    endDate: clampToToday && today < monthEnd ? today : monthEnd
  };
}

/**
 * Validates and resolves a Dashboard date filter strictly on the backend boundary
 * into inclusive YYYY-MM-DD startDate and endDate SQL bounds.
 * Rejects unsupported presets, unvalidated custom ranges, future dates, inverted ranges,
 * and ranges earlier than the authenticated user's account creation date.
 */
export function resolveDashboardQueryBounds(
  filter: DateRangeFilter,
  createdAt?: string | null,
  now: Date = new Date(),
  utcOffsetMinutes?: number,
  options?: { requireAccountCreationDateForCustom?: boolean }
): DashboardQueryBoundsResult {
  if (!filter || typeof filter !== 'object') {
    return {
      valid: false,
      error: 'A valid dashboard date filter is required.'
    };
  }

  if (filter.preset !== 'today' && filter.preset !== 'this_month' && filter.preset !== 'custom') {
    return {
      valid: false,
      error: `Unsupported dashboard date filter preset: ${String(filter.preset)}.`
    };
  }

  const today = getLocalTodayDateString(now, utcOffsetMinutes);
  const accountCreationDate = resolveAccountCreationDate(createdAt, utcOffsetMinutes);

  if (filter.preset === 'today') {
    return {
      valid: true,
      preset: 'today',
      startDate: today,
      endDate: today,
      accountCreationDate,
      today
    };
  }

  if (filter.preset === 'this_month') {
    const { startDate, endDate } = getCurrentMonthDateBounds(now, utcOffsetMinutes);
    return {
      valid: true,
      preset: 'this_month',
      startDate,
      endDate,
      accountCreationDate,
      today
    };
  }

  const requireCreationDate = options?.requireAccountCreationDateForCustom !== false;
  if (requireCreationDate) {
    const validation = validateCustomDateRange({
      startDate: filter.startDate,
      endDate: filter.endDate,
      accountCreationDate,
      today
    });
    if (!validation.valid) {
      return {
        valid: false,
        error: validation.error
      };
    }
    return {
      valid: true,
      preset: 'custom',
      startDate: validation.startDate,
      endDate: validation.endDate,
      accountCreationDate,
      today
    };
  }

  const cleanStart = typeof filter.startDate === 'string' ? filter.startDate.trim() : '';
  const cleanEnd = typeof filter.endDate === 'string' ? filter.endDate.trim() : '';
  if (!cleanStart || !isValidCalendarDateString(cleanStart)) {
    return { valid: false, error: 'Please enter a valid From date.' };
  }
  if (!cleanEnd || !isValidCalendarDateString(cleanEnd)) {
    return { valid: false, error: 'Please enter a valid To date.' };
  }
  if (cleanStart > today || cleanEnd > today) {
    return { valid: false, error: 'Future dates cannot be selected. End date cannot be later than today.' };
  }
  if (cleanStart > cleanEnd) {
    return { valid: false, error: 'Start date cannot be after end date.' };
  }

  return {
    valid: true,
    preset: 'custom',
    startDate: cleanStart,
    endDate: cleanEnd,
    accountCreationDate,
    today
  };
}

