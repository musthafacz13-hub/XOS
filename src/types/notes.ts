/**
 * OVELIS Notes & Personal Financial Planner Type Definitions
 * Independent planning notes that stay separate from financial ledgers until explicitly converted.
 */

export type NoteType =
  | 'general'
  | 'purchase_plan'
  | 'personal_plan'
  | 'shopping_list'
  | 'reminder'
  | 'other';

export type NoteTypeFilter = 'all' | NoteType;

export type NoteStatus = 'pending' | 'completed' | 'archived';

export type NoteStatusFilter = 'all' | NoteStatus;

export type NotePeriodScope =
  | 'all'
  | 'this_month'
  | 'next_month'
  | 'this_year'
  | 'past_months'
  | 'future_months'
  | 'custom_dates'
  | 'specific_month';

export type NoteSortOrder =
  | 'updated_desc'
  | 'updated_asc'
  | 'target_date_asc'
  | 'amount_desc';

export interface NoteTypeOption {
  value: NoteType;
  label: string;
}

export const NOTE_TYPE_OPTIONS: readonly NoteTypeOption[] = [
  { value: 'general', label: 'General' },
  { value: 'purchase_plan', label: 'Purchase Plan' },
  { value: 'personal_plan', label: 'Personal Plan' },
  { value: 'shopping_list', label: 'Shopping List' },
  { value: 'reminder', label: 'Reminder' },
  { value: 'other', label: 'Other' }
] as const;

export const ALLOWED_NOTE_TYPES = new Set<NoteType>(NOTE_TYPE_OPTIONS.map(o => o.value));

export const NOTE_CATEGORY_OPTIONS = [
  'Upcoming Salary',
  'Electricity Bill',
  'Rent',
  'Internet Bill',
  'Shopping',
  'Personal Payment',
  'Owed / Receivable',
  'Savings Plan',
  'Future Purchase',
  'Monthly Budget',
  'Utilities',
  'Other'
] as const;

export type NoteCategory = (typeof NOTE_CATEGORY_OPTIONS)[number] | string;

export type NoteCategoryFilter = 'all' | string;

export const NOTE_STATUS_OPTIONS: ReadonlyArray<{ value: NoteStatus; label: string }> = [
  { value: 'pending', label: 'Pending' },
  { value: 'completed', label: 'Completed' },
  { value: 'archived', label: 'Archived' }
] as const;

export const ALLOWED_NOTE_STATUSES = new Set<NoteStatus>(['pending', 'completed', 'archived']);

export const NOTE_PERIOD_OPTIONS: ReadonlyArray<{ value: NotePeriodScope; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'this_month', label: 'This Month' },
  { value: 'next_month', label: 'Next Month' },
  { value: 'this_year', label: 'This Year' },
  { value: 'past_months', label: 'Past Months' },
  { value: 'future_months', label: 'Future Months' },
  { value: 'custom_dates', label: 'Custom Dates' }
] as const;

export function getNoteTypeLabel(noteType: NoteType): string {
  return NOTE_TYPE_OPTIONS.find(o => o.value === noteType)?.label || 'General';
}

export function getNoteStatusLabel(status: NoteStatus): string {
  switch (status) {
    case 'completed':
      return 'Completed';
    case 'archived':
      return 'Archived';
    case 'pending':
    default:
      return 'Pending';
  }
}

export function mapPlannerCategoryToExpenseCategory(
  noteCategory: string | null | undefined,
  userExpenseCategories: string[] = []
): string {
  const allowed =
    userExpenseCategories.length > 0
      ? userExpenseCategories
      : ['Food & Dining', 'Housing', 'Utilities', 'Transport', 'Entertainment', 'Shopping', 'Health & Fitness', 'Education', 'Subscriptions', 'Debt', 'Other'];

  const findAllowed = (candidates: string[]): string | null => {
    for (const candidate of candidates) {
      const match = allowed.find(c => c.trim().toLowerCase() === candidate.toLowerCase());
      if (match) return match;
    }
    return null;
  };

  const trimmed = (noteCategory || '').trim();
  if (trimmed) {
    const direct = findAllowed([trimmed]);
    if (direct) return direct;

    const lower = trimmed.toLowerCase();
    if (lower === 'electricity bill' || lower === 'internet bill' || lower === 'utilities') {
      return findAllowed(['Utilities', 'Subscriptions', 'Other']) || allowed[0] || 'Other';
    }
    if (lower === 'rent') {
      return findAllowed(['Housing', 'Rent', 'Other']) || allowed[0] || 'Other';
    }
    if (lower === 'shopping' || lower === 'future purchase') {
      return findAllowed(['Shopping', 'Other']) || allowed[0] || 'Other';
    }
    if (
      lower === 'personal payment' ||
      lower === 'owed / receivable' ||
      lower === 'monthly budget' ||
      lower === 'savings plan' ||
      lower === 'upcoming salary' ||
      lower === 'other'
    ) {
      return findAllowed(['Other']) || allowed[0] || 'Other';
    }
  }

  return findAllowed(['Other']) || allowed[0] || 'Other';
}

export interface NotesPlannerSummary {
  totalCount: number;
  pendingCount: number;
  completedCount: number;
  archivedCount: number;
  convertedCount: number;
  plannedTotal: number;
  pendingTotal: number;
  decidedAmountCount: number;
}

export interface Note {
  id: string;
  userId: string;
  title: string;
  content: string;
  noteType: NoteType;
  category: string | null;
  estimatedAmount: number | null;
  targetDate: string | null; // YYYY-MM-DD or null
  plannedYear: number | null;
  plannedMonth: number | null; // 1..12 or null
  status: NoteStatus;
  linkedExpenseId: string | null;
  convertedAt: string | null;
  migratedFromDebtId: string | null;
  additionalDetails: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NoteFormInput {
  title: string;
  content?: string;
  noteType?: NoteType;
  category?: string | null;
  estimatedAmountInput?: string | number | null;
  targetDateInput?: string | null;
  plannedYearInput?: string | number | null;
  plannedMonthInput?: string | number | null;
  status?: NoteStatus;
  additionalDetailsInput?: string | null;
}

export interface ValidatedNotePayload {
  title: string;
  content: string;
  noteType: NoteType;
  category: string | null;
  estimatedAmount: number | null;
  targetDate: string | null;
  plannedYear: number | null;
  plannedMonth: number | null;
  status: NoteStatus;
  additionalDetails: string | null;
}
