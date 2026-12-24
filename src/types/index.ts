export type CurrencyCode = 'USD' | 'EUR' | 'GBP' | 'INR' | 'JPY' | 'AUD' | 'CAD' | 'SGD' | 'AED' | 'BRL';

export interface CurrencyConfig {
  code: CurrencyCode;
  symbol: string;
  name: string;
}

export type DateFormat = 'YYYY-MM-DD' | 'MM/DD/YYYY' | 'DD/MM/YYYY';
export type WeekStartDay = 'Sunday' | 'Monday';

export type SalaryType = 
  | 'fixed_monthly' 
  | 'attendance_monthly' 
  | 'daily_wage' 
  | 'hourly_wage' 
  | 'custom';

export interface Allowance {
  id: string;
  name: string;
  amount: number;
}

export interface Deduction {
  id: string;
  name: string;
  amount: number;
}

export type FixedMonthlyAbsencePolicy = 'no_deduction' | 'deduct_unpaid_absent';

export interface SalaryConfig {
  dailyBaseSalary?: number; // User-defined Daily Salary -> DB daily_base_salary
  isConfigured?: boolean; // Explicit frontend flag indicating whether Daily Salary has been configured
  currency: CurrencyCode; // DB currency_code
  addonSalary?: number; // DB addon_salary
  addonEnabled?: boolean; // DB addon_enabled
  /** @deprecated Legacy optional field kept for backward compatibility */
  standardWorkingHours?: number;
  /** @deprecated Legacy optional field kept for backward compatibility */
  extraHourRate?: number;
  /** @deprecated Legacy optional field kept for backward compatibility */
  overtimeEnabled?: boolean;
}

export interface UserProfile {
  name: string;
  email: string;
  avatarUrl?: string;
}

export interface DashboardWidgetConfig {
  id: string;
  name: string;
  visible: boolean;
  order: number;
}

export interface UserSettings {
  profile: UserProfile;
  currency: CurrencyCode;
  dateFormat: DateFormat;
  weekStartDay: WeekStartDay;
  salaryConfig: SalaryConfig;
  widgets: DashboardWidgetConfig[];
  customExpenseCategories: string[];
  customIncomeSources: string[];
}

export type GoalCategory = 'Career' | 'Financial' | 'Health' | 'Travel' | 'Learning' | 'Life' | 'Personal' | string;
export type GoalPriority = 'Low' | 'Medium' | 'High';
export type GoalStatus = 'Not Started' | 'In Progress' | 'Completed' | 'Paused' | 'Archived';

export interface Goal {
  id: string;
  title: string;
  description: string;
  category: GoalCategory;
  targetAmount?: number;
  progressPercentage: number; // DB trigger-maintained 0-100 -> DB progress_percentage
  targetDate?: string; // YYYY-MM-DD
  priority: GoalPriority;
  status: GoalStatus;
  createdAt: string;
  completedAt?: string; // DB trigger-maintained completed_at
  savingsGoalId: string; // Required 1:1 DB savings_goal_id
}

export interface CreateGoalInput {
  title: string;
  description?: string;
  category: GoalCategory;
  targetAmount: number;
  targetDate?: string;
  priority?: GoalPriority;
  initialDeposit?: number;
  sourceAccount?: LiquidAccountKey;
}

export type UpdateGoalInput = Partial<
  Pick<Goal, 'title' | 'description' | 'category' | 'targetAmount' | 'targetDate' | 'priority' | 'status'>
>;

export type ExpenseCategory = 
  | 'Food & Dining' 
  | 'Housing' 
  | 'Utilities' 
  | 'Transport' 
  | 'Entertainment' 
  | 'Shopping' 
  | 'Health & Fitness' 
  | 'Education' 
  | 'Subscriptions'
  | 'Debt'
  | 'Other'
  | string;

export type PaymentMethod = 'Cash' | 'Credit Card' | 'Debit Card' | 'Bank Transfer' | 'Digital Wallet';

export const EXPENSE_PAYMENT_METHODS: readonly PaymentMethod[] = [
  'Cash',
  'Credit Card',
  'Debit Card',
  'Bank Transfer',
  'Digital Wallet'
] as const;

export const INCOME_PAYMENT_METHODS = [
  'Cash',
  'Bank Transfer',
  'Digital Wallet'
] as const;

export type IncomePaymentMethod = (typeof INCOME_PAYMENT_METHODS)[number];

export type LiquidAccountKey = 'cash' | 'bank' | 'digital_wallet';
export type FinancialAccountKey = LiquidAccountKey | 'credit_card';

export interface AccountTransfer {
  id: string;
  fromAccount: FinancialAccountKey;
  toAccount: FinancialAccountKey;
  amount: number;
  date: string; // YYYY-MM-DD -> DB transfer_date
  time?: string; // HH:mm -> DB transfer_time
  notes?: string;
  idempotencyKey?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface AccountDeficitSummary {
  cash: number;
  bank: number;
  digitalWallet: number;
  total: number;
}

export interface SavingsReserveAllocationSummary {
  cash: number;
  bank: number;
  digitalWallet: number;
  unattributed: number;
  total: number;
}

export interface AccountBalancesSummary {
  cash: number;
  bank: number;
  digitalWallet: number;
  rawCash: number;
  rawBank: number;
  rawDigitalWallet: number;
  savingsReserveAllocated: SavingsReserveAllocationSummary;
  unattributedSavingsReserve: number;
  accountDeficits: AccountDeficitSummary;
  hasNegativeAccountBalances: boolean;
  totalLiquidBeforeSavings: number;
  totalLiquidAfterAttributedSavings: number;
  rawTotalLiquidBeforeSavings: number;
  creditCardCharges: number;
  creditCardRepayments: number;
  creditCardOutstanding: number;
  creditCardOverpayment: number;
  netPosition: number;
}

export type RecurrenceFrequency = 'None' | 'Daily' | 'Weekly' | 'Monthly' | 'Yearly';

export interface Expense {
  id: string;
  title: string;
  amount: number;
  category: ExpenseCategory;
  date: string; // YYYY-MM-DD -> DB expense_date
  time?: string; // HH:mm -> DB expense_time
  paymentMethod: PaymentMethod;
  notes?: string;
  isRecurring?: boolean;
  recurringFrequency?: RecurrenceFrequency; // DB recurrence_frequency
  recurrenceEndDate?: string; // YYYY-MM-DD -> DB recurrence_end_date
  sourceNoteId?: string; // Linked public.notes.id when explicitly converted from Notes Planner
  debtRepaymentId?: string; // Linked public.debt_repayments.id when created from a Debt repayment
  debtOriginId?: string; // Linked public.debts.id when created from a Credit Purchase Debt
  createdAt: string;
}

export type IncomeSource = 'Salary' | 'Freelance' | 'Business' | 'Gifts' | 'Investments' | 'Other' | string;

export interface Income {
  id: string;
  title: string;
  amount: number;
  source: IncomeSource;
  date: string; // YYYY-MM-DD -> DB income_date
  time?: string; // HH:mm -> DB income_time
  paymentMethod?: IncomePaymentMethod | PaymentMethod; // DB payment_method (nullable for historical records; Credit Card rejected)
  notes?: string;
  salaryPayoutId?: string; // DB salary_payout_id
  debtRepaymentId?: string; // Linked public.debt_repayments.id when created from a Debt collection
  debtOriginId?: string; // Linked public.debts.id when created from a Cash Borrowed Debt
  createdAt: string;
}

/** User-selectable attendance status values */
export type SelectableAttendanceStatus = 'Present' | 'Absent' | 'Holiday';

/** Includes 'Leave' only for non-destructive historical record compatibility */
export type AttendanceStatus = SelectableAttendanceStatus | 'Leave';

export type AttendanceDayType = 'full_day' | 'half_day';

export interface AttendanceRecord {
  id: string;
  date: string; // YYYY-MM-DD -> DB attendance_date
  status: AttendanceStatus;
  dayType?: AttendanceDayType; // 'full_day' | 'half_day' when Present -> DB day_type
  dailyBaseSalary?: number; // Snapshot of Daily Salary at entry time -> DB daily_base_salary
  dailyEarnedSalary?: number; // Saved/snapshotted earned salary -> DB calculated_salary
  notes?: string;
  /** @deprecated Legacy optional field kept for backward compatibility */
  checkInTime?: string;
  /** @deprecated Legacy optional field kept for backward compatibility */
  checkOutTime?: string;
  /** @deprecated Legacy optional field kept for backward compatibility */
  breakDurationMinutes?: number;
  /** @deprecated Legacy optional field kept for backward compatibility */
  calculatedHours?: number;
  /** @deprecated Legacy optional field kept for backward compatibility */
  extraHours?: number;
  addonSalary?: number; // DB addon_salary
  addonEnabled?: boolean; // DB addon_enabled
  /** @deprecated Legacy optional field kept for backward compatibility */
  extraHourRate?: number;
  /** @deprecated Legacy optional field kept for backward compatibility */
  overtimeEnabled?: boolean;
  /** @deprecated Legacy optional field kept for backward compatibility */
  salaryOverrideEnabled?: boolean;
  /** @deprecated Legacy optional field kept for backward compatibility */
  salaryOverrideAmount?: number;
}

export interface SalaryPayout {
  id: string;
  periodStart: string; // YYYY-MM-DD -> DB period_start
  periodEnd: string; // YYYY-MM-DD -> DB period_end
  amountPaid: number; // DB amount_paid
  paidAt: string; // ISO/YYYY-MM-DD -> DB paid_at
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SavingsGoal {
  id: string;
  name: string;
  targetAmount: number;
  currentAmount: number; // Trigger-maintained DB current_balance
  targetDate?: string; // YYYY-MM-DD
  description?: string; // DB notes
  color?: string; // DB color
  isArchived?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export type SavingsTransactionType = 'deposit' | 'withdrawal';

export interface SavingsTransaction {
  id: string;
  savingsGoalId: string; // DB savings_goal_id
  amount: number;
  type: SavingsTransactionType; // DB transaction_type
  date: string; // YYYY-MM-DD -> DB transaction_date
  sourceAccount?: LiquidAccountKey | null; // DB source_account (nullable for historical unattributed records)
  note?: string; // DB notes
  createdAt: string;
}

export type DateFilterPreset = 'today' | 'this_month' | 'last_month' | 'this_year' | 'custom';

export interface DateRangeFilter {
  preset: DateFilterPreset;
  startDate?: string;
  endDate?: string;
}

export * from './notes';
export * from './debt';
export * from './updates';
export * from './monthlySuggestions';

