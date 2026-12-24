import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  calculateFinancialTotals,
  DOCUMENTED_LEGACY_FALLBACK_ACCOUNT,
  isSelectableIncomePaymentMethod,
  resolveExpenseAccount,
  resolveIncomeAccount
} from '../utils/calculations';
import { repository } from '../services/repository';
import { CreateIncomeProposalSchema } from '../services/ai/transactionSchemas';
import { generateXOSReportPDF } from '../services/pdfExport';
import { DEFAULT_USER_SETTINGS } from '../data/initialData';
import { AccountTransfer, DebtRecord, DebtRepayment, Expense, Income, SavingsGoal, SavingsTransaction } from '../types';

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeIncome(overrides: Partial<Income> = {}): Income {
  return {
    id: overrides.id || 'inc-' + Math.random().toString(36).slice(2, 8),
    title: overrides.title || 'Income Entry',
    amount: overrides.amount ?? 1000,
    source: overrides.source || 'Salary',
    date: overrides.date || '2026-12-10',
    paymentMethod: overrides.paymentMethod,
    notes: overrides.notes || '',
    debtOriginId: overrides.debtOriginId,
    debtRepaymentId: overrides.debtRepaymentId,
    createdAt: overrides.createdAt || '2026-12-10'
  };
}

function makeExpense(overrides: Partial<Expense> = {}): Expense {
  return {
    id: overrides.id || 'exp-' + Math.random().toString(36).slice(2, 8),
    title: overrides.title || 'Expense Entry',
    amount: overrides.amount ?? 100,
    category: overrides.category || 'Food & Dining',
    date: overrides.date || '2026-12-10',
    paymentMethod: overrides.paymentMethod ?? 'Cash',
    notes: overrides.notes || '',
    isRecurring: false,
    recurringFrequency: 'None',
    debtOriginId: overrides.debtOriginId,
    debtRepaymentId: overrides.debtRepaymentId,
    createdAt: overrides.createdAt || '2026-12-10'
  };
}

function makeTransfer(overrides: Partial<AccountTransfer> = {}): AccountTransfer {
  return {
    id: overrides.id || 'tr-' + Math.random().toString(36).slice(2, 8),
    fromAccount: overrides.fromAccount || 'bank',
    toAccount: overrides.toAccount || 'credit_card',
    amount: overrides.amount ?? 100,
    date: overrides.date || '2026-12-15',
    notes: overrides.notes || 'Credit card repayment',
    idempotencyKey: overrides.idempotencyKey,
    createdAt: overrides.createdAt || '2026-12-15'
  };
}

function assertReconciliationInvariants(totals: ReturnType<typeof calculateFinancialTotals>) {
  const b = totals.accountBalances;
  const liquidSum = Math.round((b.cash + b.bank + b.digitalWallet) * 100) / 100;
  assert.equal(liquidSum, totals.availableBalance, 'cash + bank + digitalWallet must equal availableBalance');
  assert.equal(
    b.totalLiquidBeforeSavings,
    totals.availableBalance,
    'accountBalances.totalLiquidBeforeSavings must equal availableBalance'
  );
  const expectedNetPosition =
    Math.round(
      (totals.availableBalance + totals.currentSavingsBalance - b.creditCardOutstanding + b.creditCardOverpayment) * 100
    ) / 100;
  assert.equal(totals.netPosition, expectedNetPosition, 'netPosition reconciliation invariant must hold');
}

async function bootstrapDisposablePostgres(): Promise<PGlite> {
  const db = new PGlite();

  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS supabase_migrations;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN;
      END IF;
    END $$;

    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

    CREATE TABLE IF NOT EXISTS auth.users (
      id UUID PRIMARY KEY,
      email TEXT,
      raw_user_meta_data JSONB DEFAULT '{}'::jsonb
    );

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS UUID
    LANGUAGE sql
    STABLE
    AS $$
      SELECT NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT
    );

    INSERT INTO auth.users (id, email) VALUES
      ('${USER_A}', 'usera@ovelis.test'),
      ('${USER_B}', 'userb@ovelis.test');

    CREATE TABLE public.profiles (
      id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      display_name TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE public.user_settings (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID UNIQUE NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      currency_code VARCHAR(10) NOT NULL DEFAULT 'INR',
      date_format VARCHAR(20) NOT NULL DEFAULT 'YYYY-MM-DD',
      week_starts_on VARCHAR(15) NOT NULL DEFAULT 'Monday',
      expense_categories TEXT[] NOT NULL DEFAULT ARRAY['Food & Dining','Shopping','Debt','Other'],
      income_sources TEXT[] NOT NULL DEFAULT ARRAY['Salary','Freelance','Debt Borrowed','Debt Collection','Other'],
      dashboard_widgets JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE public.expenses (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
      category TEXT NOT NULL,
      expense_date DATE NOT NULL,
      expense_time TIME,
      payment_method VARCHAR(30) NOT NULL DEFAULT 'Cash',
      notes TEXT,
      is_recurring BOOLEAN NOT NULL DEFAULT false,
      recurring_frequency VARCHAR(20) NOT NULL DEFAULT 'None',
      source_note_id UUID NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE public.incomes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
      source TEXT NOT NULL,
      income_date DATE NOT NULL,
      income_time TIME,
      notes TEXT,
      salary_payout_id UUID NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE public.notes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      linked_expense_id UUID NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      converted_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE public.goals (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'In Progress'
    );

    CREATE TABLE public.savings_goals (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      target_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
      current_balance NUMERIC(12, 2) NOT NULL DEFAULT 0
    );

    CREATE TABLE public.savings_transactions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      savings_goal_id UUID NOT NULL REFERENCES public.savings_goals(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
      transaction_type VARCHAR(20) NOT NULL CHECK (transaction_type IN ('deposit', 'withdrawal')),
      transaction_date DATE NOT NULL
    );

    CREATE TABLE public.attendance_records (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      attendance_date DATE NOT NULL,
      daily_earned_salary NUMERIC(12, 2) DEFAULT 0
    );

    CREATE TABLE public.salary_configs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      daily_base_salary NUMERIC(12, 2) NOT NULL DEFAULT 0
    );

    CREATE TABLE public.salary_payouts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      amount_paid NUMERIC(12, 2) NOT NULL DEFAULT 0
    );

    ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.incomes ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.goals ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.savings_goals ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.savings_transactions ENABLE ROW LEVEL SECURITY;

    CREATE POLICY expenses_all_own ON public.expenses FOR ALL TO authenticated
      USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));
    CREATE POLICY incomes_all_own ON public.incomes FOR ALL TO authenticated
      USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));
    CREATE POLICY notes_all_own ON public.notes FOR ALL TO authenticated
      USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));

    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;

    INSERT INTO public.profiles (id, display_name) VALUES
      ('${USER_A}', 'User A'),
      ('${USER_B}', 'User B');
    INSERT INTO public.user_settings (user_id) VALUES ('${USER_A}'), ('${USER_B}');
  `);

  const m20261204 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261204_restore_debt_module.sql'),
    'utf8'
  );
  const m20261205 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261205_production_backend_hardening.sql'),
    'utf8'
  );
  const m20261208 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261208_debt_types_accounting.sql'),
    'utf8'
  );
  const m20261222 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261222_payment_method_accounting.sql'),
    'utf8'
  );

  await db.exec(m20261204);
  await db.exec(m20261205);
  await db.exec(m20261208);

  // Seed legacy NULL payment_method row BEFORE applying 20261222 to prove no historical overwrite
  await db.exec(`
    INSERT INTO public.incomes (user_id, title, amount, source, income_date)
    VALUES ('${USER_A}', 'Legacy Pre-Migration Income', 2500.00, 'Salary', '2026-10-01');
  `);

  await db.exec(m20261222);

  await db.exec(`
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.debts TO authenticated;
    GRANT SELECT ON public.debt_repayments TO authenticated;
    REVOKE ALL ON public.debts, public.debt_repayments FROM anon;
  `);

  return db;
}

async function asUser<T>(db: PGlite, userId: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec('BEGIN');
  try {
    if (userId) {
      await db.exec(`
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${userId}', true);
      `);
    } else {
      await db.exec(`
        SET LOCAL ROLE anon;
        SELECT set_config('request.jwt.claim.sub', '', true);
      `);
    }
    const result = await fn();
    await db.exec('COMMIT');
    return result;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

test('Scenario 1 & 2: Cash Income and Cash Expense only affect Cash and Available Balance', () => {
  const incomes = [makeIncome({ amount: 5000, paymentMethod: 'Cash' })];
  const afterIncome = calculateFinancialTotals(incomes, [], [], []);
  assert.equal(afterIncome.accountBalances.cash, 5000);
  assert.equal(afterIncome.accountBalances.bank, 0);
  assert.equal(afterIncome.accountBalances.digitalWallet, 0);
  assert.equal(afterIncome.accountBalances.creditCardOutstanding, 0);
  assert.equal(afterIncome.availableBalance, 5000);
  assertReconciliationInvariants(afterIncome);

  const expenses = [makeExpense({ amount: 1200, paymentMethod: 'Cash' })];
  const afterExpense = calculateFinancialTotals(incomes, expenses, [], []);
  assert.equal(afterExpense.accountBalances.cash, 3800);
  assert.equal(afterExpense.accountBalances.bank, 0);
  assert.equal(afterExpense.accountBalances.digitalWallet, 0);
  assert.equal(afterExpense.accountBalances.creditCardOutstanding, 0);
  assert.equal(afterExpense.availableBalance, 3800);
  assert.equal(afterExpense.cashExpenses, 1200);
  assertReconciliationInvariants(afterExpense);
});

test('Scenario 3: Credit Card Expense increases liability and Total Expenses without reducing liquid accounts', () => {
  const incomes = [
    makeIncome({ amount: 4000, paymentMethod: 'Bank Transfer' }),
    makeIncome({ amount: 1000, paymentMethod: 'Cash' })
  ];
  const expenses = [makeExpense({ amount: 750, paymentMethod: 'Credit Card' })];
  const totals = calculateFinancialTotals(incomes, expenses, [], []);

  assert.equal(totals.totalExpenses, 750);
  assert.equal(totals.creditCardExpenses, 750);
  assert.equal(totals.cashExpenses, 0);
  assert.equal(totals.accountBalances.cash, 1000);
  assert.equal(totals.accountBalances.bank, 4000);
  assert.equal(totals.accountBalances.digitalWallet, 0);
  assert.equal(totals.accountBalances.creditCardOutstanding, 750);
  assert.equal(totals.availableBalance, 5000);
  assert.equal(totals.netPosition, 4250);
  assertReconciliationInvariants(totals);
});

test('Scenario 4: Credit Card repayment reduces liability and liquid account without double-counting expenses or creating income', () => {
  const incomes = [makeIncome({ amount: 5000, paymentMethod: 'Bank Transfer' })];
  const ccExp = makeExpense({ id: 'exp-cc-1', amount: 1500, paymentMethod: 'Credit Card' });
  const repaymentTransfer = makeTransfer({
    fromAccount: 'bank',
    toAccount: 'credit_card',
    amount: 600
  });

  const withTransfer = calculateFinancialTotals(incomes, [ccExp], [], [], {
    accountTransfers: [repaymentTransfer]
  });

  assert.equal(withTransfer.totalIncome, 5000);
  assert.equal(withTransfer.totalExpenses, 1500, 'Repayment must not double-count as an expense');
  assert.equal(withTransfer.creditCardExpenses, 1500);
  assert.equal(withTransfer.creditCardRepaymentOutflow, 600);
  assert.equal(withTransfer.totalOutflow, 600);
  assert.equal(withTransfer.accountBalances.bank, 4400);
  assert.equal(withTransfer.accountBalances.creditCardOutstanding, 900);
  assert.equal(withTransfer.availableBalance, 4400);
  assert.equal(withTransfer.netPosition, 3500);
  assertReconciliationInvariants(withTransfer);

  // Verify credit_purchase debt repayment also clears liability without double-counting
  const creditDebt: DebtRecord = {
    id: 'debt-cc-1',
    personName: 'Card Issuer',
    direction: 'pay',
    debtType: 'credit_purchase',
    originExpenseId: 'exp-cc-1',
    originalAmount: 1500,
    date: '2026-12-10',
    status: 'Partially Paid',
    isArchived: false,
    createdAt: '2026-12-10'
  };
  const creditDebtRepayment: DebtRepayment = {
    id: 'dr-cc-1',
    debtId: 'debt-cc-1',
    amount: 400,
    date: '2026-12-18',
    paymentMethod: 'Bank Transfer',
    createdAt: '2026-12-18'
  };

  const withBoth = calculateFinancialTotals(incomes, [ccExp], [], [], {
    debts: [creditDebt],
    debtRepayments: [creditDebtRepayment],
    accountTransfers: [repaymentTransfer]
  });

  assert.equal(withBoth.totalExpenses, 1500);
  assert.equal(withBoth.creditCardRepaymentOutflow, 600);
  assert.equal(withBoth.debtRepaymentOutflow, 400);
  assert.equal(withBoth.totalOutflow, 1000);
  assert.equal(withBoth.accountBalances.bank, 4000);
  assert.equal(withBoth.accountBalances.creditCardOutstanding, 500);
  assert.equal(withBoth.availableBalance, 4000);
  assert.equal(withBoth.netPosition, 3500);
  assertReconciliationInvariants(withBoth);
});

test('Scenario 5 & 6: Bank Income and Bank/Debit Card Expenses only affect Bank account', () => {
  const incomes = [
    makeIncome({ amount: 8000, paymentMethod: 'Bank Transfer' }),
    makeIncome({ amount: 500, paymentMethod: 'Cash' })
  ];
  const expenses = [
    makeExpense({ amount: 1200, paymentMethod: 'Bank Transfer' }),
    makeExpense({ amount: 300, paymentMethod: 'Debit Card' })
  ];
  const totals = calculateFinancialTotals(incomes, expenses, [], []);

  assert.equal(totals.accountBalances.bank, 6500);
  assert.equal(totals.accountBalances.cash, 500);
  assert.equal(totals.accountBalances.digitalWallet, 0);
  assert.equal(totals.accountBalances.creditCardOutstanding, 0);
  assert.equal(totals.availableBalance, 7000);
  assertReconciliationInvariants(totals);
});

test('Scenario 7: Multiple payment methods in the same month reconcile with Savings', () => {
  const incomes = [
    makeIncome({ amount: 2000, paymentMethod: 'Cash' }),
    makeIncome({ amount: 10000, paymentMethod: 'Bank Transfer' }),
    makeIncome({ amount: 1500, paymentMethod: 'Digital Wallet' })
  ];
  const expenses = [
    makeExpense({ amount: 400, paymentMethod: 'Cash' }),
    makeExpense({ amount: 2200, paymentMethod: 'Bank Transfer' }),
    makeExpense({ amount: 800, paymentMethod: 'Debit Card' }),
    makeExpense({ amount: 500, paymentMethod: 'Digital Wallet' }),
    makeExpense({ amount: 1800, paymentMethod: 'Credit Card' })
  ];
  const transfers = [
    makeTransfer({ fromAccount: 'bank', toAccount: 'credit_card', amount: 1000 }),
    makeTransfer({ fromAccount: 'bank', toAccount: 'cash', amount: 500 })
  ];
  const savingsGoals: SavingsGoal[] = [
    { id: 'sg-1', name: 'Emergency Fund', targetAmount: 5000, currentAmount: 2000, isArchived: false, createdAt: '2026-12-01' }
  ];
  const savingsTx: SavingsTransaction[] = [
    { id: 'st-1', savingsGoalId: 'sg-1', amount: 2000, type: 'deposit', date: '2026-12-12', createdAt: '2026-12-12' }
  ];

  const totals = calculateFinancialTotals(incomes, expenses, savingsGoals, savingsTx, {
    accountTransfers: transfers
  });

  // Cash: 2000 - 400 + 500 = 2100
  // Bank: 10000 - 2200 - 800 - 1000 - 500 = 5500
  // Digital Wallet: 1500 - 500 = 1000
  // CC Outstanding: 1800 - 1000 = 800
  // Available = 2100 + 5500 + 1000 = 8600 (Savings Reserves stay separate)
  // Net Position = 8600 + 2000 - 800 = 9800
  assert.equal(totals.accountBalances.cash, 2100);
  assert.equal(totals.accountBalances.bank, 5500);
  assert.equal(totals.accountBalances.digitalWallet, 1000);
  assert.equal(totals.accountBalances.creditCardOutstanding, 800);
  assert.equal(totals.availableBalance, 8600);
  assert.equal(totals.currentSavingsBalance, 2000);
  assert.equal(totals.netPosition, 9800);
  assertReconciliationInvariants(totals);
});

test('Regression: Available Money equals Cash + Bank + Digital Wallet regardless of Savings Reserves and unpaid Credit Card Due', () => {
  const incomes = [
    makeIncome({ amount: 2080, paymentMethod: 'Cash' }),
    makeIncome({ amount: 31, paymentMethod: 'Digital Wallet' })
  ];
  const expenses = [makeExpense({ amount: 10, paymentMethod: 'Credit Card' })];
  const savingsGoals: SavingsGoal[] = [
    { id: 'sg-1', name: 'Reserve Fund', targetAmount: 5000, currentAmount: 2000, isArchived: false, createdAt: '2026-12-01' }
  ];
  const savingsTransactions: SavingsTransaction[] = [
    { id: 'st-1', savingsGoalId: 'sg-1', amount: 2000, type: 'deposit', date: '2026-12-10', createdAt: '2026-12-10' }
  ];

  // Benchmark verification:
  // Cash: 2,080 | Bank: 0 | Digital Wallet: 31 -> Available Money: 2,111
  // Savings Reserves: 2,000 (separate) | Credit Card Due: 10 (separate)
  const baseline = calculateFinancialTotals(incomes, expenses, savingsGoals, savingsTransactions);
  assert.equal(baseline.accountBalances.cash, 2080);
  assert.equal(baseline.accountBalances.bank, 0);
  assert.equal(baseline.accountBalances.digitalWallet, 31);
  assert.equal(baseline.availableBalance, 2111);
  assert.equal(baseline.currentSavingsBalance, 2000);
  assert.equal(baseline.accountBalances.creditCardOutstanding, 10);
  assert.equal(baseline.netPosition, 4101);
  assertReconciliationInvariants(baseline);

  // Additional savings deposit & withdrawal must NOT alter Available Money or liquid accounts
  const withMoreSavings = calculateFinancialTotals(
    incomes,
    expenses,
    [{ ...savingsGoals[0], currentAmount: 2200 }],
    [
      ...savingsTransactions,
      { id: 'st-2', savingsGoalId: 'sg-1', amount: 500, type: 'deposit', date: '2026-12-12', createdAt: '2026-12-12' },
      { id: 'st-3', savingsGoalId: 'sg-1', amount: 300, type: 'withdrawal', date: '2026-12-14', createdAt: '2026-12-14' }
    ]
  );
  assert.equal(withMoreSavings.availableBalance, 2111);
  assert.equal(withMoreSavings.currentSavingsBalance, 2200);
  assert.equal(withMoreSavings.totalOutflow, 2200);
  assert.equal(withMoreSavings.accountBalances.creditCardOutstanding, 10);
  assertReconciliationInvariants(withMoreSavings);

  // Paying Credit Card Due reduces the paying liquid account and Available Money when repayment is made
  const afterCardPayment = calculateFinancialTotals(incomes, expenses, savingsGoals, savingsTransactions, {
    accountTransfers: [makeTransfer({ fromAccount: 'cash', toAccount: 'credit_card', amount: 10 })]
  });
  assert.equal(afterCardPayment.accountBalances.cash, 2070);
  assert.equal(afterCardPayment.accountBalances.digitalWallet, 31);
  assert.equal(afterCardPayment.availableBalance, 2101);
  assert.equal(afterCardPayment.accountBalances.creditCardOutstanding, 0);
  assertReconciliationInvariants(afterCardPayment);
});

test('Scenario 8, 9 & 11: Repository local edits, deletes, missing-PM preservation, Credit Card rejection & idempotency', async () => {
  repository.clearAllData();

  // Reject 'Credit Card' as Income in repository, UI helper, and AI Zod schema
  assert.equal(isSelectableIncomePaymentMethod('Credit Card'), false);
  assert.equal(isSelectableIncomePaymentMethod('Cash'), true);
  assert.equal(isSelectableIncomePaymentMethod('Bank Transfer'), true);
  assert.equal(isSelectableIncomePaymentMethod('Digital Wallet'), true);

  const invalidAiIncome = CreateIncomeProposalSchema.safeParse({
    intent: 'create_income',
    amount: 500,
    source: 'Salary',
    title: 'Bad Income',
    date: '2026-12-20',
    paymentMethod: 'Credit Card'
  });
  assert.equal(invalidAiIncome.success, false, 'AI schema must reject Credit Card income');

  await assert.rejects(
    () =>
      repository.addIncome({
        title: 'Invalid CC Income',
        amount: 500,
        source: 'Salary',
        date: '2026-12-20',
        paymentMethod: 'Credit Card'
      }),
    /Credit Card/i
  );

  const inc = await repository.addIncome({
    title: 'Freelance Payout',
    amount: 3000,
    source: 'Freelance',
    date: '2026-12-10',
    paymentMethod: 'Cash'
  });

  // Scenario 8: Edit Income Cash -> Bank Transfer and change amount
  await repository.updateIncome(inc.id, {
    amount: 3500,
    paymentMethod: 'Bank Transfer'
  });

  const exp = await repository.addExpense({
    title: 'Groceries',
    amount: 400,
    category: 'Food & Dining',
    date: '2026-12-11',
    paymentMethod: 'Cash'
  });

  // Edit Expense Cash -> Credit Card
  await repository.updateExpense(exp.id, {
    amount: 600,
    paymentMethod: 'Credit Card'
  });

  let totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(totals.accountBalances.cash, 0);
  assert.equal(totals.accountBalances.bank, 3500);
  assert.equal(totals.accountBalances.creditCardOutstanding, 600);
  assertReconciliationInvariants(totals);

  // Scenario 11: Duplicate submission protection via idempotency key
  const rep1 = await repository.recordCreditCardRepayment({
    fromAccount: 'bank',
    amount: 250,
    date: '2026-12-15',
    idempotencyKey: 'cc-pay-key-1'
  });
  const rep2 = await repository.recordCreditCardRepayment({
    fromAccount: 'bank',
    amount: 250,
    date: '2026-12-15',
    idempotencyKey: 'cc-pay-key-1'
  });
  assert.equal(rep1.idempotentReplay, false);
  assert.equal(rep2.idempotentReplay, true);
  assert.equal(rep1.transfer.id, rep2.transfer.id);
  assert.equal(repository.getAccountTransfers().length, 1);

  // Overpayment prevention
  await assert.rejects(
    () =>
      repository.recordCreditCardRepayment({
        fromAccount: 'bank',
        amount: 500,
        date: '2026-12-16'
      }),
    /exceed/i
  );

  // Scenario 9: Delete transfer and expense restore exact affected balances only
  await repository.deleteAccountTransfer(rep1.transfer.id);
  totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(totals.accountBalances.bank, 3500);
  assert.equal(totals.accountBalances.creditCardOutstanding, 600);
  assertReconciliationInvariants(totals);

  await repository.deleteExpense(exp.id);
  totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(totals.accountBalances.bank, 3500);
  assert.equal(totals.accountBalances.creditCardOutstanding, 0);
  assertReconciliationInvariants(totals);

  repository.clearAllData();
});

test('Scenario 10: Historical NULL/missing payment methods use documented cash fallback without rewriting data', () => {
  assert.equal(DOCUMENTED_LEGACY_FALLBACK_ACCOUNT, 'cash');
  assert.deepEqual(resolveIncomeAccount(undefined), { account: 'cash', usedFallback: true });
  assert.deepEqual(resolveIncomeAccount(null), { account: 'cash', usedFallback: true });
  assert.deepEqual(resolveExpenseAccount(undefined), { account: 'cash', usedFallback: true });
  assert.deepEqual(resolveExpenseAccount('Card'), { account: 'bank', usedFallback: true });

  const legacyIncome = makeIncome({ amount: 1500, paymentMethod: undefined });
  const legacyExpense = makeExpense({ amount: 250, paymentMethod: '' as unknown as Expense['paymentMethod'] });
  const totals = calculateFinancialTotals([legacyIncome], [legacyExpense], [], []);

  assert.equal(totals.accountBalances.cash, 1250);
  assert.equal(totals.legacyFallbackIncomeCount, 1);
  assert.equal(totals.legacyFallbackIncomeTotal, 1500);
  assert.equal(totals.legacyFallbackExpenseCount, 1);
  assert.equal(totals.legacyFallbackExpenseTotal, 250);
  // Original objects remain unmutated
  assert.equal(legacyIncome.paymentMethod, undefined);
  assert.equal(legacyExpense.paymentMethod, '');
  assertReconciliationInvariants(totals);
});

test('Scenario 12 & 13 (PostgreSQL PGlite): migration preserves legacy NULLs, blocks Credit Card income, enforces RLS/RPC/idempotency/overpayment/debt PM/reset', async () => {
  const db = await bootstrapDisposablePostgres();
  try {
    // 1. Pre-migration NULL payment_method row stays NULL (no silent historical rewrite)
    const legacyRow = await db.query<{ title: string; payment_method: string | null }>(
      `SELECT title, payment_method FROM public.incomes WHERE title = 'Legacy Pre-Migration Income';`
    );
    assert.equal(legacyRow.rows.length, 1);
    assert.equal(legacyRow.rows[0].payment_method, null);

    // 2. DB constraint blocks 'Credit Card' income while allowing Cash/Bank Transfer/Digital Wallet/Debit Card/NULL
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `INSERT INTO public.incomes (user_id, title, amount, source, income_date, payment_method)
             VALUES ('${USER_A}', 'Bad', 100, 'Salary', '2026-12-22', 'Credit Card');`
          )
        ),
      /chk_incomes_payment_method_valid|check constraint/i
    );

    await asUser(db, USER_A, async () => {
      await db.query(
        `INSERT INTO public.incomes (user_id, title, amount, source, income_date, payment_method)
         VALUES ('${USER_A}', 'Bank Salary', 5000, 'Salary', '2026-12-01', 'Bank Transfer');`
      );
      await db.query(
        `INSERT INTO public.expenses (user_id, title, amount, category, expense_date, payment_method)
         VALUES ('${USER_A}', 'Flight Ticket', 1200, 'Shopping', '2026-12-05', 'Credit Card');`
      );
    });

    // 3. Debt RPC persists sanitized payment_method on newly created Income
    const debtRes = await asUser(db, USER_A, () =>
      db.query<{ res: { income: { payment_method: string } } }>(
        `SELECT public.xos_create_debt_with_accounting(
          'Friend A', 'pay', 'cash_borrowed', 800, '2026-12-06', NULL, 'Loan', NULL, NULL, 'Bank Transfer', NULL, 'debt-pm-1'
        ) AS res;`
      )
    );
    assert.equal(debtRes.rows[0].res.income.payment_method, 'Bank Transfer');

    // Debt RPC sanitizes 'Credit Card' to 'Cash' if ever passed on cash_borrowed
    const debtSanitized = await asUser(db, USER_A, () =>
      db.query<{ res: { income: { payment_method: string } } }>(
        `SELECT public.xos_create_debt_with_accounting(
          'Friend B', 'pay', 'cash_borrowed', 200, '2026-12-07', NULL, 'Loan', NULL, NULL, 'Credit Card', NULL, 'debt-pm-2'
        ) AS res;`
      )
    );
    assert.equal(debtSanitized.rows[0].res.income.payment_method, 'Cash');

    // 4. Debt collection RPC persists payment_method on Debt Collection income
    const recvDebt = await asUser(db, USER_A, () =>
      db.query<{ res: { debt: { id: string } } }>(
        `SELECT public.xos_create_debt_with_accounting(
          'Borrower C', 'receive', 'money_lent', 500, '2026-12-08', NULL, 'Lent', NULL, NULL, 'Digital Wallet', NULL, 'debt-recv-1'
        ) AS res;`
      )
    );
    const collectRes = await asUser(db, USER_A, () =>
      db.query<{ res: { income: { payment_method: string } } }>(
        `SELECT public.xos_record_debt_transaction(
          '${recvDebt.rows[0].res.debt.id}'::uuid, 300, '2026-12-09', 'Digital Wallet', 'Partial collect', NULL, 'collect-pm-1'
        ) AS res;`
      )
    );
    assert.equal(collectRes.rows[0].res.income.payment_method, 'Digital Wallet');

    // 5. Account transfer RPC: Credit Card repayment + idempotent replay + overpayment guard
    const transfer1 = await asUser(db, USER_A, () =>
      db.query<{ res: { transfer: { id: string; amount: number }; idempotent_replay: boolean } }>(
        `SELECT public.xos_record_account_transfer(
          'bank', 'credit_card', 700, '2026-12-10', '12:00:00', 'Statement pay', 'tr-idem-1'
        ) AS res;`
      )
    );
    assert.equal(transfer1.rows[0].res.idempotent_replay, false);

    const transferReplay = await asUser(db, USER_A, () =>
      db.query<{ res: { transfer: { id: string }; idempotent_replay: boolean } }>(
        `SELECT public.xos_record_account_transfer(
          'bank', 'credit_card', 700, '2026-12-10', '12:00:00', 'Statement pay', 'tr-idem-1'
        ) AS res;`
      )
    );
    assert.equal(transferReplay.rows[0].res.idempotent_replay, true);
    assert.equal(transferReplay.rows[0].res.transfer.id, transfer1.rows[0].res.transfer.id);

    // Overpayment blocked (1200 - 700 = 500 remaining)
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `SELECT public.xos_record_account_transfer(
              'bank', 'credit_card', 501, '2026-12-11', NULL, 'Too much', 'tr-over-1'
            );`
          )
        ),
      /exceeds outstanding Credit Card balance/i
    );

    // 6. Anon access denied on account_transfers & RPC
    await assert.rejects(() =>
      asUser(db, null, () => db.query(`SELECT * FROM public.account_transfers;`))
    );
    await assert.rejects(() =>
      asUser(db, null, () =>
        db.query(
          `SELECT public.xos_record_account_transfer('bank', 'cash', 10, '2026-12-12', NULL, '', NULL);`
        )
      )
    );

    // 7. Cross-user isolation: USER_B cannot see or delete USER_A's account_transfers
    const userBTransfers = await asUser(db, USER_B, () =>
      db.query(`SELECT * FROM public.account_transfers;`)
    );
    assert.equal(userBTransfers.rows.length, 0);

    await asUser(db, USER_B, async () => {
      await db.query(
        `INSERT INTO public.account_transfers (user_id, from_account, to_account, amount, transfer_date, notes)
         VALUES ('${USER_B}', 'cash', 'bank', 50, '2026-12-12', 'User B deposit');`
      );
      const del = await db.query(
        `DELETE FROM public.account_transfers WHERE id = '${transfer1.rows[0].res.transfer.id}' RETURNING id;`
      );
      assert.equal(del.rows.length, 0);
    });

    // 8. xos_reset_user_data clears USER_A account_transfers while preserving USER_B
    await asUser(db, USER_A, () => db.query(`SELECT public.xos_reset_user_data();`));

    const userAAfterReset = await asUser(db, USER_A, () =>
      db.query(`SELECT * FROM public.account_transfers;`)
    );
    const userBAfterReset = await asUser(db, USER_B, () =>
      db.query(`SELECT * FROM public.account_transfers;`)
    );
    assert.equal(userAAfterReset.rows.length, 0);
    assert.equal(userBAfterReset.rows.length, 1);
  } finally {
    await db.close();
  }
});

test('Scenario 14: Digital Wallet Income & Expense isolate strictly to digitalWallet and PDF Export reconciles accountTransfers', async () => {
  const incomes = [
    makeIncome({ amount: 2400, paymentMethod: 'Digital Wallet' }),
    makeIncome({ amount: 1000, paymentMethod: 'Cash' })
  ];
  const expenses = [
    makeExpense({ amount: 650, paymentMethod: 'Digital Wallet' }),
    makeExpense({ amount: 900, paymentMethod: 'Credit Card' })
  ];
  const transfers = [
    makeTransfer({ fromAccount: 'digital_wallet', toAccount: 'credit_card', amount: 400 })
  ];

  const totals = calculateFinancialTotals(incomes, expenses, [], [], {
    accountTransfers: transfers
  });

  // Cash: 1000; Bank: 0; Digital Wallet: 2400 - 650 - 400 = 1350; CC Outstanding: 900 - 400 = 500
  assert.equal(totals.accountBalances.cash, 1000);
  assert.equal(totals.accountBalances.bank, 0);
  assert.equal(totals.accountBalances.digitalWallet, 1350);
  assert.equal(totals.accountBalances.creditCardOutstanding, 500);
  assert.equal(totals.availableBalance, 2350);
  assert.equal(totals.creditCardRepaymentOutflow, 400);
  assert.equal(totals.totalExpenses, 1550);
  assert.equal(totals.netPosition, 1850); // 2350 available - 500 unpaid CC
  assertReconciliationInvariants(totals);

  // Editing an existing unassigned income's title must preserve undefined paymentMethod
  repository.clearAllData();
  const legacyInc = await repository.addIncome({
    title: 'Legacy Bonus',
    amount: 500,
    source: 'Salary',
    date: '2026-12-01'
  });
  assert.equal(legacyInc.paymentMethod, undefined);
  await repository.updateIncome(legacyInc.id, { title: 'Legacy Bonus (Updated)' });
  assert.equal(repository.getIncomes()[0].paymentMethod, undefined);

  // PDF Export renders Net Position 1,850 (2,350 liquid - 500 unpaid Credit Card after 400 transfer)
  const pdfBlob = await generateXOSReportPDF(
    {
      settings: { ...DEFAULT_USER_SETTINGS, currency: 'USD', dateFormat: 'YYYY-MM-DD' },
      incomes,
      expenses,
      attendance: [],
      salaryPayouts: [],
      savingsGoals: [],
      savingsTransactions: [],
      goals: [],
      accountTransfers: transfers
    },
    { datePreset: 'all' }
  );
  const pdfText = new TextDecoder('latin1').decode(new Uint8Array(await pdfBlob.arrayBuffer()));
  assert.ok(pdfText.includes('$1,850'), 'PDF Net Position must equal $1,850 after CC outstanding and transfer');

  repository.clearAllData();
});
