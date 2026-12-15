import type { Expense, ExpenseCategory, PaymentMethod } from './index';

export interface DefaultMonthlySuggestionTemplate {
  templateKey: string;
  title: string;
  category: ExpenseCategory;
  suggestedAmount: number;
  dueDay: number;
  description: string;
  sortOrder: number;
}

export interface MonthlyExpenseSuggestion {
  id: string;
  userId: string;
  title: string;
  category: ExpenseCategory;
  suggestedAmount: number;
  dueDay: number;
  description?: string;
  isActive: boolean;
  templateKey?: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface MonthlyExpenseSuggestionInput {
  title: string;
  category: ExpenseCategory;
  suggestedAmount: number;
  dueDay: number;
  description?: string;
  isActive?: boolean;
  templateKey?: string | null;
  sortOrder?: number;
}

export type MonthlySuggestionLogStatus = 'added';

export interface MonthlyExpenseSuggestionLog {
  id: string;
  userId: string;
  suggestionId: string | null;
  targetMonth: string; // YYYY-MM
  status: MonthlySuggestionLogStatus;
  idempotencyKey: string;
  expenseTitle: string;
  expenseAmount: number;
  expenseCategory: ExpenseCategory;
  expenseDate: string; // YYYY-MM-DD
  linkedExpenseId?: string | null;
  processedAt: string;
  createdAt: string;
}

export interface MonthlyExpensePromptState {
  id: string;
  userId: string;
  targetMonth: string; // YYYY-MM
  dismissedAt: string | null;
  lastShownAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MonthlySuggestionCycleItem {
  suggestion: MonthlyExpenseSuggestion;
  targetMonth: string;
  scheduledDueDate: string; // YYYY-MM-DD clamped to targetMonth days
  isAddedForMonth: boolean;
  log?: MonthlyExpenseSuggestionLog;
}

export interface ConfirmMonthlySuggestionsInput {
  suggestionIds: string[];
  targetMonth: string;
  paymentMethod?: PaymentMethod;
  todayDate?: string;
  amountOverrides?: Record<string, number>;
}

export interface ConfirmMonthlySuggestionItemResult {
  suggestionId: string;
  title: string;
  outcome: 'added' | 'already_added' | 'failed';
  expense?: Expense;
  log?: MonthlyExpenseSuggestionLog;
  error?: string;
}

export interface ConfirmMonthlySuggestionsResult {
  targetMonth: string;
  added: ConfirmMonthlySuggestionItemResult[];
  alreadyAdded: ConfirmMonthlySuggestionItemResult[];
  failed: ConfirmMonthlySuggestionItemResult[];
}
