import type { PaymentMethod } from './index';

export type DebtDirection = 'receive' | 'pay';

export type DebtStatus = 'Pending' | 'Partially Paid' | 'Paid';

export interface DebtRecord {
  id: string;
  personName: string;
  direction: DebtDirection;
  originalAmount: number;
  date: string; // YYYY-MM-DD -> DB debt_date
  dueDate?: string; // YYYY-MM-DD -> DB due_date
  notes?: string;
  status: DebtStatus;
  isArchived: boolean;
  archivedAt?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface DebtRepayment {
  id: string;
  debtId: string;
  amount: number;
  date: string; // YYYY-MM-DD -> DB transaction_date
  paymentMethod: PaymentMethod;
  notes?: string;
  linkedExpenseId?: string;
  linkedIncomeId?: string;
  idempotencyKey?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface ResolvedDebtItem {
  debt: DebtRecord;
  repayments: DebtRepayment[];
  originalAmount: number;
  totalPaid: number;
  remainingBalance: number;
  progressPercentage: number;
  status: DebtStatus;
  isOverdue: boolean;
}

export interface DebtSummary {
  totalToReceive: number;
  totalCollected: number;
  outstandingReceivables: number;
  totalToPay: number;
  totalPaidOut: number;
  outstandingPayables: number;
  netDebtPosition: number;
  activeReceivableCount: number;
  activePayableCount: number;
  archivedCount: number;
}

export interface CreateDebtInput {
  personName: string;
  direction: DebtDirection;
  originalAmount: number;
  date: string;
  dueDate?: string;
  notes?: string;
}

export type UpdateDebtInput = Partial<
  Pick<DebtRecord, 'personName' | 'direction' | 'originalAmount' | 'date' | 'dueDate' | 'notes'>
>;

export interface RecordDebtTransactionInput {
  debtId: string;
  amount: number;
  date: string;
  time?: string;
  paymentMethod?: PaymentMethod;
  notes?: string;
  idempotencyKey?: string;
}
