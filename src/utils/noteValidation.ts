/**
 * Validation, Formatting & Period Filtering Helpers for OVELIS Financial Planner & Notes
 */
import {
  ALLOWED_NOTE_STATUSES,
  ALLOWED_NOTE_TYPES,
  Note,
  NoteCategoryFilter,
  NoteFormInput,
  NotePeriodScope,
  NoteSortOrder,
  NoteStatus,
  NoteStatusFilter,
  NoteType,
  NoteTypeFilter,
  NotesPlannerSummary,
  ValidatedNotePayload
} from '../types/notes';
import { CurrencyCode } from '../types';
import { formatCurrency, getIstTodayString, isValidCalendarDateString } from './formatters';

export const MAX_NOTE_TITLE_LENGTH = 200;
export const MAX_NOTE_CONTENT_LENGTH = 20000;
export const MAX_NOTE_DETAILS_LENGTH = 5000;
export const MAX_NOTE_CATEGORY_LENGTH = 80;
export const MAX_ESTIMATED_AMOUNT = 9999999999.99;

export const MONTH_NAMES_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
] as const;

export const MONTH_NAMES_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
] as const;

export type NoteValidationResult =
  | { ok: true; payload: ValidatedNotePayload }
  | { ok: false; error: string };

export function normalizeNoteType(raw?: unknown): NoteType {
  if (typeof raw === 'string' && ALLOWED_NOTE_TYPES.has(raw as NoteType)) {
    return raw as NoteType;
  }
  return 'general';
}

export function normalizeNoteStatus(raw?: unknown): NoteStatus {
  if (typeof raw === 'string' && ALLOWED_NOTE_STATUSES.has(raw as NoteStatus)) {
    return raw as NoteStatus;
  }
  return 'pending';
}

export function normalizeNoteCategory(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_NOTE_CATEGORY_LENGTH);
}

export function parseOptionalEstimatedAmount(
  raw: string | number | null | undefined
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return { ok: false, error: 'Estimated amount must be a valid number.' };
    }
    if (raw < 0) {
      return { ok: false, error: 'Estimated amount cannot be negative.' };
    }
    if (raw > MAX_ESTIMATED_AMOUNT) {
      return { ok: false, error: 'Estimated amount exceeds the maximum supported amount.' };
    }
    return { ok: true, value: Number(raw.toFixed(2)) };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }

  // Allow optional ₹ prefix and thousands commas, reject negative or non-numeric garbage
  const stripped = trimmed.replace(/^₹\s*/i, '').replace(/,/g, '').trim();
  if (stripped.startsWith('-')) {
    return { ok: false, error: 'Estimated amount cannot be negative.' };
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(stripped)) {
    return { ok: false, error: 'Enter a valid non-negative estimated amount (up to 2 decimal places).' };
  }

  const parsed = Number(stripped);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { ok: false, error: 'Estimated amount must be a valid non-negative amount.' };
  }
  if (parsed > MAX_ESTIMATED_AMOUNT) {
    return { ok: false, error: 'Estimated amount exceeds the maximum supported amount.' };
  }

  return { ok: true, value: Number(parsed.toFixed(2)) };
}

export function parseOptionalTargetDate(
  raw: string | null | undefined
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  if (!isValidCalendarDateString(trimmed)) {
    return { ok: false, error: 'Please select a valid target date (YYYY-MM-DD).' };
  }
  return { ok: true, value: trimmed };
}

export function parseOptionalPlannedYear(
  raw: string | number | null | undefined
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  if (typeof raw === 'string' && !raw.trim()) {
    return { ok: true, value: null };
  }
  const num = typeof raw === 'number' ? raw : Number(raw.trim());
  if (!Number.isInteger(num) || num < 1970 || num > 2200) {
    return { ok: false, error: 'Planned year must be a valid 4-digit year (1970–2200).' };
  }
  return { ok: true, value: num };
}

export function parseOptionalPlannedMonth(
  raw: string | number | null | undefined
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  if (typeof raw === 'string' && !raw.trim()) {
    return { ok: true, value: null };
  }
  const num = typeof raw === 'number' ? raw : Number(raw.trim());
  if (!Number.isInteger(num) || num < 1 || num > 12) {
    return { ok: false, error: 'Planned month must be between 1 and 12.' };
  }
  return { ok: true, value: num };
}

export function validateNoteInput(input: NoteFormInput): NoteValidationResult {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) {
    return { ok: false, error: 'Title is required.' };
  }
  if (title.length > MAX_NOTE_TITLE_LENGTH) {
    return { ok: false, error: `Title cannot exceed ${MAX_NOTE_TITLE_LENGTH} characters.` };
  }

  // Content is optional for quick financial planner entries
  const contentRaw = typeof input.content === 'string' ? input.content : '';
  const contentTrimmed = contentRaw.trim();
  if (contentTrimmed.length > MAX_NOTE_CONTENT_LENGTH) {
    return {
      ok: false,
      error: `Notes content cannot exceed ${MAX_NOTE_CONTENT_LENGTH.toLocaleString('en-IN')} characters.`
    };
  }

  if (input.noteType !== undefined && !ALLOWED_NOTE_TYPES.has(input.noteType)) {
    return { ok: false, error: 'Please choose a valid note type.' };
  }
  const noteType = normalizeNoteType(input.noteType);

  if (input.status !== undefined && !ALLOWED_NOTE_STATUSES.has(input.status)) {
    return { ok: false, error: 'Please choose a valid status.' };
  }
  const status = normalizeNoteStatus(input.status);

  const rawCategory = typeof input.category === 'string' ? input.category.trim() : '';
  if (rawCategory.length > MAX_NOTE_CATEGORY_LENGTH) {
    return { ok: false, error: `Category cannot exceed ${MAX_NOTE_CATEGORY_LENGTH} characters.` };
  }
  const category = rawCategory ? rawCategory : null;

  const amountResult = parseOptionalEstimatedAmount(input.estimatedAmountInput);
  if (!amountResult.ok) {
    return { ok: false, error: amountResult.error };
  }

  const dateResult = parseOptionalTargetDate(input.targetDateInput);
  if (!dateResult.ok) {
    return { ok: false, error: dateResult.error };
  }

  const yearResult = parseOptionalPlannedYear(input.plannedYearInput);
  if (!yearResult.ok) {
    return { ok: false, error: yearResult.error };
  }

  const monthResult = parseOptionalPlannedMonth(input.plannedMonthInput);
  if (!monthResult.ok) {
    return { ok: false, error: monthResult.error };
  }

  let plannedYear = yearResult.value;
  let plannedMonth = monthResult.value;

  if (dateResult.value) {
    const [dYearStr, dMonthStr] = dateResult.value.split('-');
    if (plannedYear === null) plannedYear = Number(dYearStr);
    if (plannedMonth === null) plannedMonth = Number(dMonthStr);
  } else if (plannedMonth !== null && plannedYear === null) {
    plannedYear = Number(getIstTodayString().slice(0, 4));
  }

  const detailsTrimmed =
    typeof input.additionalDetailsInput === 'string' ? input.additionalDetailsInput.trim() : '';
  if (detailsTrimmed.length > MAX_NOTE_DETAILS_LENGTH) {
    return {
      ok: false,
      error: `Additional details cannot exceed ${MAX_NOTE_DETAILS_LENGTH.toLocaleString('en-IN')} characters.`
    };
  }

  return {
    ok: true,
    payload: {
      title,
      content: contentTrimmed,
      noteType,
      category,
      estimatedAmount: amountResult.value,
      targetDate: dateResult.value,
      plannedYear,
      plannedMonth,
      status,
      additionalDetails: detailsTrimmed ? detailsTrimmed : null
    }
  };
}

/**
 * Formats estimated budget when provided,
 * and explicitly displays "Not decided" when NULL/undefined (never ₹0).
 */
export function formatNoteBudget(
  estimatedAmount: number | null | undefined,
  currency: CurrencyCode = 'INR'
): string {
  if (estimatedAmount === null || estimatedAmount === undefined) {
    return 'Not decided';
  }
  return formatCurrency(estimatedAmount, currency);
}

export function formatNotePlannedPeriod(
  note: Pick<Note, 'plannedYear' | 'plannedMonth' | 'targetDate'>
): string {
  if (note.plannedYear && note.plannedMonth && note.plannedMonth >= 1 && note.plannedMonth <= 12) {
    return `${MONTH_NAMES_SHORT[note.plannedMonth - 1]} ${note.plannedYear}`;
  }
  if (note.targetDate && /^\d{4}-\d{2}-\d{2}$/.test(note.targetDate)) {
    const [y, m] = note.targetDate.split('-').map(Number);
    if (y && m >= 1 && m <= 12) {
      return `${MONTH_NAMES_SHORT[m - 1]} ${y}`;
    }
  }
  if (note.plannedYear) {
    return String(note.plannedYear);
  }
  return 'Unscheduled';
}

export function formatNoteTimestamp(isoStr: string | null | undefined): string {
  if (!isoStr) return '';
  const parsed = new Date(isoStr);
  if (isNaN(parsed.getTime())) return String(isoStr);
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
}

export function formatNoteDetailedTimestamp(isoStr: string | null | undefined): string {
  if (!isoStr) return '';
  const parsed = new Date(isoStr);
  if (isNaN(parsed.getTime())) return String(isoStr);
  return parsed.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

export function getNoteEffectiveYearMonth(
  note: Pick<Note, 'plannedYear' | 'plannedMonth' | 'targetDate' | 'createdAt'>
): { year: number; month: number } | null {
  if (
    typeof note.plannedYear === 'number' &&
    Number.isInteger(note.plannedYear) &&
    typeof note.plannedMonth === 'number' &&
    note.plannedMonth >= 1 &&
    note.plannedMonth <= 12
  ) {
    return { year: note.plannedYear, month: note.plannedMonth };
  }
  if (note.targetDate && /^\d{4}-\d{2}-\d{2}$/.test(note.targetDate)) {
    const [y, m] = note.targetDate.split('-').map(Number);
    if (Number.isInteger(y) && m >= 1 && m <= 12) {
      return { year: y, month: m };
    }
  }
  if (note.createdAt) {
    const isoDate = note.createdAt.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
      const [y, m] = isoDate.split('-').map(Number);
      if (Number.isInteger(y) && m >= 1 && m <= 12) {
        return { year: y, month: m };
      }
    }
  }
  return null;
}

export function getNoteSortableDateString(
  note: Pick<Note, 'targetDate' | 'plannedYear' | 'plannedMonth' | 'createdAt'>
): string {
  if (note.targetDate && /^\d{4}-\d{2}-\d{2}$/.test(note.targetDate)) {
    return note.targetDate;
  }
  if (note.plannedYear && note.plannedMonth) {
    return `${note.plannedYear}-${String(note.plannedMonth).padStart(2, '0')}-01`;
  }
  if (note.plannedYear) {
    return `${note.plannedYear}-01-01`;
  }
  return note.createdAt ? note.createdAt.slice(0, 10) : '';
}

export function matchesNotePeriodScope(
  note: Note,
  options: {
    periodScope?: NotePeriodScope;
    selectedYear?: number | null;
    selectedMonth?: number | null;
    customStartDate?: string;
    customEndDate?: string;
    referenceDate?: Date;
  } = {}
): boolean {
  const periodScope = options.periodScope || 'all';
  const todayIst = getIstTodayString(options.referenceDate || new Date());
  const currentYear = Number(todayIst.slice(0, 4));
  const currentMonth = Number(todayIst.slice(5, 7));
  const currentSerial = currentYear * 12 + currentMonth;
  const nextMonthSerial = currentSerial + 1;

  const effective = getNoteEffectiveYearMonth(note);
  const noteYear = note.plannedYear ?? effective?.year ?? null;
  const noteMonth = note.plannedMonth ?? effective?.month ?? null;

  // Explicit Year / Month filters apply whenever set
  if (typeof options.selectedYear === 'number' && options.selectedYear > 0) {
    if (noteYear !== options.selectedYear) return false;
  }
  if (typeof options.selectedMonth === 'number' && options.selectedMonth >= 1 && options.selectedMonth <= 12) {
    if (noteMonth !== options.selectedMonth) return false;
  }

  if (periodScope === 'all' || periodScope === 'specific_month') {
    return true;
  }

  if (periodScope === 'custom_dates') {
    const start = (options.customStartDate || '').trim();
    const end = (options.customEndDate || '').trim();
    if (!start && !end) return true;

    const noteDate = getNoteSortableDateString(note);
    if (!noteDate) return false;
    if (start && noteDate < start) return false;
    if (end && noteDate > end) return false;
    return true;
  }

  if (periodScope === 'this_year') {
    return noteYear === currentYear;
  }

  if (!effective) return false;
  const noteSerial = effective.year * 12 + effective.month;

  switch (periodScope) {
    case 'this_month':
      return noteSerial === currentSerial;
    case 'next_month':
      return noteSerial === nextMonthSerial;
    case 'past_months':
      return noteSerial < currentSerial;
    case 'future_months':
      return noteSerial > currentSerial;
    default:
      return true;
  }
}

export function filterAndSortNotes(
  notes: Note[],
  options: {
    searchQuery?: string;
    noteTypeFilter?: NoteTypeFilter;
    categoryFilter?: NoteCategoryFilter;
    statusFilter?: NoteStatusFilter;
    periodScope?: NotePeriodScope;
    selectedYear?: number | null;
    selectedMonth?: number | null;
    customStartDate?: string;
    customEndDate?: string;
    sortOrder?: NoteSortOrder;
    referenceDate?: Date;
  } = {}
): Note[] {
  const query = (options.searchQuery || '').trim().toLowerCase();
  const typeFilter = options.noteTypeFilter || 'all';
  const categoryFilter = options.categoryFilter || 'all';
  const statusFilter = options.statusFilter || 'all';
  const sortOrder = options.sortOrder || 'updated_desc';

  const filtered = notes.filter(note => {
    if (typeFilter !== 'all' && note.noteType !== typeFilter) {
      return false;
    }
    if (categoryFilter !== 'all') {
      const cat = (note.category || '').trim().toLowerCase();
      if (cat !== categoryFilter.trim().toLowerCase()) {
        return false;
      }
    }
    if (statusFilter !== 'all' && note.status !== statusFilter) {
      return false;
    }
    if (
      !matchesNotePeriodScope(note, {
        periodScope: options.periodScope,
        selectedYear: options.selectedYear,
        selectedMonth: options.selectedMonth,
        customStartDate: options.customStartDate,
        customEndDate: options.customEndDate,
        referenceDate: options.referenceDate
      })
    ) {
      return false;
    }
    if (query) {
      const inTitle = note.title.toLowerCase().includes(query);
      const inContent = note.content.toLowerCase().includes(query);
      const inCategory = Boolean(note.category && note.category.toLowerCase().includes(query));
      const inDetails = Boolean(
        note.additionalDetails && note.additionalDetails.toLowerCase().includes(query)
      );
      if (!inTitle && !inContent && !inCategory && !inDetails) {
        return false;
      }
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (sortOrder === 'target_date_asc') {
      const aDate = a.targetDate || getNoteSortableDateString(a) || '9999-12-31';
      const bDate = b.targetDate || getNoteSortableDateString(b) || '9999-12-31';
      if (aDate !== bDate) return aDate.localeCompare(bDate);
    } else if (sortOrder === 'amount_desc') {
      const aAmt = a.estimatedAmount ?? -1;
      const bAmt = b.estimatedAmount ?? -1;
      if (aAmt !== bAmt) return bAmt - aAmt;
    }
    const aTime = new Date(a.updatedAt || a.createdAt).getTime() || 0;
    const bTime = new Date(b.updatedAt || b.createdAt).getTime() || 0;
    return sortOrder === 'updated_asc' ? aTime - bTime : bTime - aTime;
  });
}

export function calculateNotesPlannerSummary(notes: Note[]): NotesPlannerSummary {
  let pendingCount = 0;
  let completedCount = 0;
  let archivedCount = 0;
  let convertedCount = 0;
  let plannedTotal = 0;
  let pendingTotal = 0;
  let decidedAmountCount = 0;

  for (const note of notes) {
    if (note.status === 'pending') pendingCount += 1;
    else if (note.status === 'completed') completedCount += 1;
    else if (note.status === 'archived') archivedCount += 1;

    if (note.linkedExpenseId) {
      convertedCount += 1;
    }

    if (typeof note.estimatedAmount === 'number' && Number.isFinite(note.estimatedAmount)) {
      if (note.status !== 'archived') {
        plannedTotal += note.estimatedAmount;
        decidedAmountCount += 1;
      }
      if (note.status === 'pending') {
        pendingTotal += note.estimatedAmount;
      }
    }
  }

  return {
    totalCount: notes.length,
    pendingCount,
    completedCount,
    archivedCount,
    convertedCount,
    plannedTotal: Number(plannedTotal.toFixed(2)),
    pendingTotal: Number(pendingTotal.toFixed(2)),
    decidedAmountCount
  };
}

export function buildMemoCreatePayload(fields: {
  title: string;
  content: string;
  targetDate: string | null;
}): NoteFormInput {
  const trimmedTitle = fields.title.trim() || 'Untitled Memo';
  return {
    title: trimmedTitle.slice(0, MAX_NOTE_TITLE_LENGTH),
    content: fields.content,
    noteType: 'general',
    category: null,
    estimatedAmountInput: null,
    targetDateInput: fields.targetDate || '',
    plannedYearInput: null,
    plannedMonthInput: null,
    status: 'pending',
    additionalDetailsInput: null
  };
}

export function buildMemoUpdatePayload(
  fields: {
    title: string;
    content: string;
    targetDate: string | null;
  },
  existingNote: Note
): NoteFormInput {
  const trimmedTitle = fields.title.trim() || existingNote.title || 'Untitled Memo';
  return {
    title: trimmedTitle.slice(0, MAX_NOTE_TITLE_LENGTH),
    content: fields.content,
    noteType: existingNote.noteType,
    category: existingNote.category,
    estimatedAmountInput: existingNote.estimatedAmount,
    targetDateInput: fields.targetDate || '',
    plannedYearInput: existingNote.plannedYear,
    plannedMonthInput: existingNote.plannedMonth,
    status: existingNote.status,
    additionalDetailsInput: existingNote.additionalDetails
  };
}

export function buildMemoDuplicatePayload(sourceNote: Pick<Note, 'title' | 'content' | 'targetDate'>): NoteFormInput {
  const baseTitle = (sourceNote.title || 'Untitled Memo').trim() || 'Untitled Memo';
  const suffix = ' (Copy)';
  const truncatedBase = baseTitle.slice(0, MAX_NOTE_TITLE_LENGTH - suffix.length).trimEnd();
  return {
    title: `${truncatedBase}${suffix}`,
    content: sourceNote.content || '',
    noteType: 'general',
    category: null,
    estimatedAmountInput: null,
    targetDateInput: sourceNote.targetDate || '',
    plannedYearInput: null,
    plannedMonthInput: null,
    status: 'pending',
    additionalDetailsInput: null
  };
}

