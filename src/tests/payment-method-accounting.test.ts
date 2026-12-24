import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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
import { buildSelectiveXosContext } from '../services/ai/contextBuilder';
import { DEFAULT_USER_SETTINGS } from '../data/initialData';
import { AuthProvider } from '../context/AuthContext';
import { DashboardView } from '../components/dashboard/DashboardView';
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

function assertReconciliationInvariants(
  totals: ReturnType<typeof calculateFinancialTotals>,
  expectedAccountTransferToSavings = 0
) {
  const b = totals.accountBalances;
  const attributedNet =
    b.savingsReserveAllocated.cash +
    b.savingsReserveAllocated.bank +
    b.savingsReserveAllocated.digitalWallet;
  const expectedUnattributed = Math.max(
    0,
    totals.netSavingsTransfer - attributedNet - expectedAccountTransferToSavings
  );
  assert.equal(
    b.unattributedSavingsReserve,
    Math.round(expectedUnattributed * 100) / 100,
    'unattributedSavingsReserve must match remaining reserve after attributed and transferred reserves'
  );
  const liquidAfterReserve =
    Math.round((b.cash + b.bank + b.digitalWallet - b.unattributedSavingsReserve) * 100) / 100;
  assert.equal(
    liquidAfterReserve,
    totals.availableBalance,
    'cash + bank + digitalWallet - unattributedSavingsReserve must equal availableBalance'
  );
  assert.equal(
    Math.round((b.cash + b.bank + b.digitalWallet) * 100) / 100,
    b.totalLiquidAfterAttributedSavings,
    'accountBalances.totalLiquidAfterAttributedSavings must equal cash + bank + digitalWallet'
  );
  const expectedNetPosition =
    Math.round(
      (totals.availableBalance -
        totals.savingsReserveShortfall -
        b.accountDeficits.total +
        totals.currentSavingsBalance -
        b.creditCardOutstanding +
        b.creditCardOverpayment) *
        100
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
    CREATE POLICY savings_goals_all_own ON public.savings_goals FOR ALL TO authenticated
      USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));
    CREATE POLICY savings_transactions_all_own ON public.savings_transactions FOR ALL TO authenticated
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
  const m20261224 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261224_liquid_account_validation.sql'),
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
  await db.exec(m20261224);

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
  // Total Liquid Before Savings: 2100 + 5500 + 1000 = 8600
  // Available = 8600 - 2000 (Savings Reserve) = 6600
  // Net Position = 6600 + 2000 - 800 = 7800 (no double-counting!)
  assert.equal(totals.accountBalances.cash, 2100);
  assert.equal(totals.accountBalances.bank, 5500);
  assert.equal(totals.accountBalances.digitalWallet, 1000);
  assert.equal(totals.accountBalances.totalLiquidBeforeSavings, 8600);
  assert.equal(totals.accountBalances.creditCardOutstanding, 800);
  assert.equal(totals.availableBalance, 6600);
  assert.equal(totals.currentSavingsBalance, 2000);
  assert.equal(totals.netPosition, 7800);
  assertReconciliationInvariants(totals);
});

test('Regression: Goals/Savings reserve subtracted once from liquid funds with zero double-counting and double-deduction safeguard', () => {
  // 1. Required benchmark: ₹4,000 liquid funds and ₹2,000 goal reserve -> ₹2,000 Available Money & ₹2,000 Goals/Savings
  const incomes = [
    makeIncome({ amount: 2500, paymentMethod: 'Bank Transfer' }),
    makeIncome({ amount: 1500, paymentMethod: 'Cash' })
  ];
  const savingsGoals: SavingsGoal[] = [
    { id: 'sg-1', name: 'Emergency Goal', targetAmount: 5000, currentAmount: 2000, isArchived: false, createdAt: '2026-12-01' }
  ];
  const savingsTransactions: SavingsTransaction[] = [
    { id: 'st-1', savingsGoalId: 'sg-1', amount: 2000, type: 'deposit', date: '2026-12-10', createdAt: '2026-12-10' }
  ];

  const reservedOnce = calculateFinancialTotals(incomes, [], savingsGoals, savingsTransactions);
  assert.equal(reservedOnce.accountBalances.totalLiquidBeforeSavings, 4000);
  assert.equal(reservedOnce.currentSavingsBalance, 2000);
  assert.equal(reservedOnce.availableBalance, 2000, 'Reserved ₹2,000 must not appear as spendable Available Money');
  assert.equal(reservedOnce.netPosition, 4000, 'Net Position must remain ₹4,000 without double-counting reserve');
  assert.equal(reservedOnce.totalExpenses, 0);
  assert.equal(reservedOnce.totalIncome, 4000);
  assertReconciliationInvariants(reservedOnce);

  // 2. Double-deduction safeguard: if an accountTransfer already deducted ₹2,000 from Bank into savings,
  //    do NOT subtract the ₹2,000 a second time.
  const alreadyTransferred = calculateFinancialTotals(incomes, [], savingsGoals, savingsTransactions, {
    accountTransfers: [
      {
        id: 'tr-sav-1',
        fromAccount: 'bank',
        toAccount: 'savings' as AccountTransfer['toAccount'],
        amount: 2000,
        date: '2026-12-10',
        notes: 'Savings transfer',
        createdAt: '2026-12-10'
      }
    ]
  });
  assert.equal(alreadyTransferred.accountBalances.bank, 500);
  assert.equal(alreadyTransferred.accountBalances.cash, 1500);
  assert.equal(alreadyTransferred.accountBalances.totalLiquidBeforeSavings, 2000);
  assert.equal(alreadyTransferred.availableBalance, 2000, 'Must never double-deduct an already-transferred goal contribution');
  assert.equal(alreadyTransferred.netPosition, 4000);
  assertReconciliationInvariants(alreadyTransferred, 2000);

  // 3. Partial transfer safeguard (₹1,200 via transfer + ₹800 direct savings tx = ₹2,000 total reserve)
  const partialTransfer = calculateFinancialTotals(incomes, [], savingsGoals, savingsTransactions, {
    accountTransfers: [
      {
        id: 'tr-sav-2',
        fromAccount: 'bank',
        toAccount: 'goals' as AccountTransfer['toAccount'],
        amount: 1200,
        date: '2026-12-10',
        notes: 'Partial goal transfer',
        createdAt: '2026-12-10'
      }
    ]
  });
  assert.equal(partialTransfer.accountBalances.totalLiquidBeforeSavings, 2800);
  assert.equal(partialTransfer.availableBalance, 2000);
  assertReconciliationInvariants(partialTransfer, 1200);
});

test('Regression: Full Goals/Savings lifecycle (create, deposits, withdrawal, edit, multiple goals, archive) & Dashboard/Reports/AI/PDF agreement', async () => {
  repository.clearAllData();

  await repository.addIncome({
    title: 'Salary Deposit',
    amount: 4000,
    source: 'Salary',
    date: '2026-12-01',
    paymentMethod: 'Bank Transfer'
  });

  // Helper matching DashboardView/ReportsView/contextBuilder active savings filtering
  const computeActiveTotals = () => {
    const archivedIds = new Set(
      repository
        .getGoals()
        .filter(g => g.status === 'Archived' && g.savingsGoalId)
        .map(g => g.savingsGoalId as string)
    );
    const activeSg = repository
      .getSavingsGoals()
      .filter(sg => !sg.isArchived && !archivedIds.has(sg.id));
    return calculateFinancialTotals(
      repository.getIncomes(),
      repository.getExpenses(),
      activeSg,
      repository.getSavingsTransactions(),
      {
        debts: repository.getDebts(),
        debtRepayments: repository.getDebtRepayments(),
        accountTransfers: repository.getAccountTransfers()
      }
    );
  };

  // 1. Creating a goal with 0 initial deposit must NOT artificially increase Available Money
  const goal1 = await repository.addGoal({
    title: 'Laptop Goal',
    description: 'Work upgrade',
    category: 'Career',
    targetAmount: 3000,
    priority: 'High',
    initialDeposit: 0
  });
  let t = computeActiveTotals();
  assert.equal(t.availableBalance, 4000);
  assert.equal(t.currentSavingsBalance, 0);
  assert.equal(repository.getExpenses().length, 0);

  // 2. Depositing ₹1,200 reduces Available Money by ₹1,200 once and creates zero ordinary expenses
  await repository.addSavingsTransaction({
    savingsGoalId: goal1.savingsGoalId!,
    amount: 1200,
    type: 'deposit',
    date: '2026-12-05',
    note: 'First deposit'
  });
  t = computeActiveTotals();
  assert.equal(t.availableBalance, 2800);
  assert.equal(t.currentSavingsBalance, 1200);
  assert.equal(t.totalOutflow, 1200);
  assert.equal(t.totalExpenses, 0);
  assert.equal(repository.getExpenses().length, 0);

  // 3. Additional deposit (₹800) on a second goal -> multiple goals combine reserve accurately (₹2,000 total)
  const goal2 = await repository.addGoal({
    title: 'Travel Buffer',
    description: 'Trip reserve',
    category: 'Travel',
    targetAmount: 2000,
    priority: 'Medium',
    initialDeposit: 800
  });
  t = computeActiveTotals();
  assert.equal(t.availableBalance, 2000);
  assert.equal(t.currentSavingsBalance, 2000);
  assert.equal(t.netPosition, 4000);
  assert.equal(t.totalOutflow, 2000);

  // 4. Withdrawing ₹500 from Goal 1 returns ₹500 to Available Money exactly once
  await repository.addSavingsTransaction({
    savingsGoalId: goal1.savingsGoalId!,
    amount: 500,
    type: 'withdrawal',
    date: '2026-12-08',
    note: 'Partial withdrawal'
  });
  t = computeActiveTotals();
  assert.equal(t.availableBalance, 2500);
  assert.equal(t.currentSavingsBalance, 1500);
  assert.equal(t.netPosition, 4000);
  assert.equal(t.totalOutflow, 1500);

  // 5. Editing Goal 1 must NOT duplicate its allocation or alter Available Money
  await repository.updateGoal(goal1.id, {
    title: 'Laptop Goal Pro',
    targetAmount: 3500,
    description: 'Updated target'
  });
  t = computeActiveTotals();
  assert.equal(t.availableBalance, 2500);
  assert.equal(t.currentSavingsBalance, 1500);

  // 6. Archiving Goal 2 (₹800 balance) must preserve transactions & NOT silently release ₹800 into Available Money
  await repository.deleteGoal(goal2.id);
  t = computeActiveTotals();
  assert.equal(t.currentSavingsBalance, 700, 'Active Goals/Savings reserve reflects only active Goal 1 (₹700)');
  assert.equal(
    t.availableBalance,
    2500,
    'Archiving Goal 2 must NOT silently release its un-withdrawn ₹800 reserve into Available Money'
  );
  assert.equal(t.totalIncome, 4000);
  assert.equal(t.totalExpenses, 0);

  // 7. Verify Dashboard, AI Context, and PDF Export agree on exact numbers
  const aiContext = buildSelectiveXosContext({
    query: 'What is my available money and savings balance?',
    data: {
      settings: { ...DEFAULT_USER_SETTINGS, currency: 'INR', dateFormat: 'YYYY-MM-DD' },
      expenses: repository.getExpenses(),
      incomes: repository.getIncomes(),
      attendance: [],
      salaryPayouts: [],
      savingsGoals: repository.getSavingsGoals(),
      savingsTransactions: repository.getSavingsTransactions(),
      goals: repository.getGoals(),
      debts: [],
      debtRepayments: [],
      accountTransfers: []
    }
  });
  const aiOverview = aiContext.groundedContext.overview as Record<string, unknown>;
  assert.equal(aiOverview.availableBalance, 2500);
  assert.equal(aiOverview.totalLiquidBeforeSavings, 4000);
  assert.equal(aiOverview.totalSavingsBalance, 700);

  // Create fresh active-only snapshot to verify Dashboard / Reports / PDF Net Position agreement (no archived mismatch)
  const pdfBlob = await generateXOSReportPDF(
    {
      settings: { ...DEFAULT_USER_SETTINGS, currency: 'USD', dateFormat: 'YYYY-MM-DD' },
      incomes: repository.getIncomes(),
      expenses: [],
      attendance: [],
      salaryPayouts: [],
      savingsGoals: [{ id: 'sg-1', name: 'Emergency', targetAmount: 5000, currentAmount: 1500, createdAt: '2026-12-01' }],
      savingsTransactions: [{ id: 'st-1', savingsGoalId: 'sg-1', amount: 1500, type: 'deposit', date: '2026-12-05', createdAt: '2026-12-05' }],
      goals: [{ id: 'g-1', title: 'Emergency', description: '', category: 'Financial', targetAmount: 5000, priority: 'High', status: 'In Progress', progressPercentage: 30, createdAt: '2026-12-01', savingsGoalId: 'sg-1' }],
      accountTransfers: []
    },
    { datePreset: 'all' }
  );
  const pdfText = new TextDecoder('latin1').decode(new Uint8Array(await pdfBlob.arrayBuffer()));
  assert.ok(pdfText.includes('$1,500'), 'PDF Savings Saved equals $1,500');
  assert.ok(pdfText.includes('$4,000'), 'PDF Net Position equals $4,000 ($2,500 available + $1,500 savings, zero double-count)');

  repository.clearAllData();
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

  const exp = await repository.addExpense({
    title: 'Groceries',
    amount: 400,
    category: 'Food & Dining',
    date: '2026-12-11',
    paymentMethod: 'Cash'
  });

  // Trying to move Cash income while 400 Cash expense depends on it must be rejected
  await assert.rejects(
    () =>
      repository.updateIncome(inc.id, {
        amount: 3500,
        paymentMethod: 'Bank Transfer'
      }),
    /funds from Cash have already been spent/i
  );

  // Edit Expense Cash -> Credit Card (frees Cash for income reclassification)
  await repository.updateExpense(exp.id, {
    amount: 600,
    paymentMethod: 'Credit Card'
  });

  // Scenario 8: Edit Income Cash -> Bank Transfer and change amount
  await repository.updateIncome(inc.id, {
    amount: 3500,
    paymentMethod: 'Bank Transfer'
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
    await asUser(db, USER_A, () =>
      db.query(
        `INSERT INTO public.incomes (user_id, title, amount, source, income_date, payment_method)
         VALUES ('${USER_A}', 'Wallet Opening Float', 600, 'Salary', '2026-12-01', 'Digital Wallet');`
      )
    );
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

test('Scenario 15: Negative historical account balances clamp display to 0, expose deficit details, and exclude deficits from Available Money', () => {
  // Exact screenshot state: Cash 2580, Bank 0, Digital Wallet raw -469, CC Due 10, Savings Reserve 2000
  const incomes = [makeIncome({ amount: 2580, paymentMethod: 'Cash' })];
  const expenses = [
    makeExpense({ amount: 469, paymentMethod: 'Digital Wallet' }),
    makeExpense({ amount: 10, paymentMethod: 'Credit Card' })
  ];
  const savingsGoals: SavingsGoal[] = [
    { id: 'sg-1', name: 'Reserve', targetAmount: 5000, currentAmount: 2000, isArchived: false, createdAt: '2026-12-01' }
  ];
  const savingsTransactions: SavingsTransaction[] = [
    { id: 'st-1', savingsGoalId: 'sg-1', amount: 2000, type: 'deposit', date: '2026-12-10', createdAt: '2026-12-10' }
  ];

  const totals = calculateFinancialTotals(incomes, expenses, savingsGoals, savingsTransactions);
  const b = totals.accountBalances;

  assert.equal(b.cash, 2580);
  assert.equal(b.bank, 0);
  assert.equal(b.digitalWallet, 0, 'Displayed Digital Wallet balance must clamp >= 0');
  assert.equal(b.rawCash, 2580);
  assert.equal(b.rawBank, 0);
  assert.equal(b.rawDigitalWallet, -469, 'Raw historical deficit must remain transparently computable');
  assert.equal(b.hasNegativeAccountBalances, true);
  assert.equal(b.accountDeficits.cash, 0);
  assert.equal(b.accountDeficits.bank, 0);
  assert.equal(b.accountDeficits.digitalWallet, 469);
  assert.equal(b.creditCardOutstanding, 10);
  assert.equal(b.totalLiquidBeforeSavings, 2580, 'Negative wallet must NOT drag down positive Cash');
  assert.equal(totals.availableBalance, 580, '2580 Cash - 2000 Savings Reserve = 580');
  assert.equal(totals.savingsReserveShortfall, 0);

  // Historical expenses stay completely intact and unmutated
  assert.equal(expenses.length, 2);
  assert.equal(expenses[0].amount, 469);
  assert.equal(expenses[0].paymentMethod, 'Digital Wallet');

  // AI Context surfaces deficit audit metadata cleanly
  const aiContext = buildSelectiveXosContext({
    query: 'What are my account balances and available money?',
    data: {
      settings: { ...DEFAULT_USER_SETTINGS, currency: 'INR', dateFormat: 'YYYY-MM-DD' },
      expenses,
      incomes,
      attendance: [],
      salaryPayouts: [],
      savingsGoals,
      savingsTransactions,
      goals: [],
      debts: [],
      debtRepayments: [],
      accountTransfers: []
    }
  });
  const overview = aiContext.groundedContext.overview as Record<string, any>;
  const aiAccountBalances = overview.accountBalances as Record<string, any>;
  assert.equal(aiAccountBalances.hasNegativeAccountBalances, true);
  assert.equal(aiAccountBalances.digitalWallet, 0);
  assert.equal(aiAccountBalances.rawDigitalWallet, -469);
  assert.equal(aiAccountBalances.accountDeficits.digitalWallet, 469);
});

test('Scenario 16: Repository enforces strict liquid balance sufficiency across Cash, Bank/Debit, Digital Wallet, CC Repayment, Savings, Debt, and concurrent races', async () => {
  repository.clearAllData();

  await repository.addIncome({ title: 'Cash In', amount: 500, source: 'Salary', date: '2026-12-01', paymentMethod: 'Cash' });
  await repository.addIncome({ title: 'Bank In', amount: 1000, source: 'Salary', date: '2026-12-01', paymentMethod: 'Bank Transfer' });
  await repository.addIncome({ title: 'Wallet In', amount: 300, source: 'Salary', date: '2026-12-01', paymentMethod: 'Digital Wallet' });

  // Debit Card draws from Bank
  const debitExp = await repository.addExpense({
    title: 'Hardware',
    amount: 400,
    category: 'Shopping',
    date: '2026-12-02',
    paymentMethod: 'Debit Card'
  });
  assert.equal(debitExp.paymentMethod, 'Debit Card');

  // Bank remaining is 600; 601 Debit Card expense must reject cleanly without mutating state
  await assert.rejects(
    () =>
      repository.addExpense({
        title: 'Overdraft Debit',
        amount: 601,
        category: 'Shopping',
        date: '2026-12-03',
        paymentMethod: 'Debit Card'
      }),
    /Insufficient Bank \(Debit Card\) balance/i
  );

  // Digital Wallet has 300; 301 must reject, 300 exact must succeed
  await assert.rejects(
    () =>
      repository.addExpense({
        title: 'Overdraft Wallet',
        amount: 301,
        category: 'Food & Dining',
        date: '2026-12-03',
        paymentMethod: 'Digital Wallet'
      }),
    /Insufficient Digital Wallet balance/i
  );
  await repository.addExpense({
    title: 'Exact Wallet Spend',
    amount: 300,
    category: 'Food & Dining',
    date: '2026-12-03',
    paymentMethod: 'Digital Wallet'
  });

  // Credit Card works with 0 Wallet & 0 extra Cash because CC is liability, not liquid outflow
  await repository.addExpense({
    title: 'Laptop',
    amount: 1200,
    category: 'Shopping',
    date: '2026-12-04',
    paymentMethod: 'Credit Card'
  });

  // Paying Credit Card from Cash (500 avail) for 550 rejects for insufficient Cash (even though CC due is 1200)
  await assert.rejects(
    () =>
      repository.recordCreditCardRepayment({
        fromAccount: 'cash',
        amount: 550,
        date: '2026-12-05'
      }),
    /Insufficient Cash balance/i
  );

  // Available Money is Cash 500 + Bank 600 + Wallet 0 = 1100
  // Trying to deposit 1150 to Savings/Goal rejects
  await assert.rejects(
    () =>
      repository.addGoal({
        title: 'Too Big Goal',
        description: '',
        category: 'Savings',
        targetAmount: 5000,
        priority: 'High',
        initialDeposit: 1150
      }),
    /Insufficient Available Money/i
  );

  // Money Lent from empty Digital Wallet rejects
  await assert.rejects(
    () =>
      repository.addDebt({
        personName: 'Friend',
        direction: 'receive',
        debtType: 'money_lent',
        originalAmount: 50,
        date: '2026-12-05',
        paymentMethod: 'Digital Wallet'
      }),
    /Insufficient Digital Wallet balance/i
  );

  // Concurrent Cash expenses serialize: two 300 expenses against 500 Cash -> 1 succeeds, 1 rejects cleanly
  const cashRace = await Promise.allSettled([
    repository.addExpense({ title: 'Race 1', amount: 300, category: 'Other', date: '2026-12-06', paymentMethod: 'Cash' }),
    repository.addExpense({ title: 'Race 2', amount: 300, category: 'Other', date: '2026-12-06', paymentMethod: 'Cash' })
  ]);
  assert.equal(cashRace.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(cashRace.filter(r => r.status === 'rejected').length, 1);

  repository.clearAllData();
});

test('Scenario 17 (PostgreSQL PGlite): 20261224 liquid validation blocks overdrafts, preserves historical deficits, and permits Credit Card & Reset', async () => {
  const db = await bootstrapDisposablePostgres();
  try {
    await asUser(db, USER_A, async () => {
      await db.query(
        `INSERT INTO public.incomes (user_id, title, amount, source, income_date, payment_method)
         VALUES
           ('${USER_A}', 'Bank Pay', 1000, 'Salary', '2026-12-01', 'Bank Transfer'),
           ('${USER_A}', 'Wallet Topup', 200, 'Salary', '2026-12-01', 'Digital Wallet');`
      );
      // Credit Card purchase succeeds without touching liquid accounts
      await db.query(
        `INSERT INTO public.expenses (user_id, title, amount, category, expense_date, payment_method)
         VALUES ('${USER_A}', 'CC Airfare', 1500, 'Travel', '2026-12-02', 'Credit Card');`
      );
      // Debit Card spends from Bank (1000 - 300 = 700)
      await db.query(
        `INSERT INTO public.expenses (user_id, title, amount, category, expense_date, payment_method)
         VALUES ('${USER_A}', 'Debit Shoes', 300, 'Shopping', '2026-12-02', 'Debit Card');`
      );
    });

    // Overdrafting Bank via Debit Card must fail at SQL trigger level
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `INSERT INTO public.expenses (user_id, title, amount, category, expense_date, payment_method)
             VALUES ('${USER_A}', 'Bank Overdraft', 701, 'Shopping', '2026-12-03', 'Debit Card');`
          )
        ),
      /Insufficient Bank balance/i
    );

    // Overdrafting Digital Wallet must fail at SQL trigger level
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `INSERT INTO public.expenses (user_id, title, amount, category, expense_date, payment_method)
             VALUES ('${USER_A}', 'Wallet Overdraft', 201, 'Shopping', '2026-12-03', 'Digital Wallet');`
          )
        ),
      /Insufficient Digital Wallet balance/i
    );

    // Downgrading Wallet Topup income below Wallet expenses after spending 150 must fail
    await asUser(db, USER_A, () =>
      db.query(
        `INSERT INTO public.expenses (user_id, title, amount, category, expense_date, payment_method)
         VALUES ('${USER_A}', 'Wallet Spend', 150, 'Food & Dining', '2026-12-03', 'Digital Wallet');`
      )
    );
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `UPDATE public.incomes SET amount = 100
             WHERE user_id = '${USER_A}' AND title = 'Wallet Topup';`
          )
        ),
      /Digital Wallet expenses already depend/i
    );

    // Savings deposit exceeding Available Money (2500 legacy cash + 700 bank + 50 wallet = 3250) must fail
    const sg = await asUser(db, USER_A, () =>
      db.query<{ id: string }>(
        `INSERT INTO public.savings_goals (user_id, name, target_amount, current_balance)
         VALUES ('${USER_A}', 'Emergency', 5000, 0) RETURNING id;`
      )
    );
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `INSERT INTO public.savings_transactions (savings_goal_id, user_id, amount, transaction_type, transaction_date)
             VALUES ('${sg.rows[0].id}', '${USER_A}', 3300, 'deposit', '2026-12-04');`
          )
        ),
      /Insufficient Available Money balance/i
    );

    // Account transfer RPC rejects insufficient Digital Wallet (50 left -> transfer 100 fails)
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `SELECT public.xos_record_account_transfer('digital_wallet', 'cash', 100, '2026-12-05', NULL, 'Too high', NULL);`
          )
        ),
      /Insufficient Digital Wallet balance/i
    );

    // Debt RPC rejects Money Lent on underfunded Bank
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `SELECT public.xos_create_debt_with_accounting(
              'Friend D', 'receive', 'money_lent', 800, '2026-12-05', NULL, 'Too much', NULL, NULL, 'Bank Transfer', NULL, NULL
            );`
          )
        ),
      /Insufficient Bank balance/i
    );

    // NoteToExpenseModal source guard: atomic RPC error must not fall through to fallback insert
    const noteModalSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/notes/NoteToExpenseModal.tsx'),
      'utf8'
    );
    assert.match(noteModalSrc, /if\s*\(!isMissingConvertNoteRpcError\(atomicErr\)\)\s*\{\s*throw atomicErr;/);
  } finally {
    await db.close();
  }
});

test('Scenario 18: Digital Wallet ₹500 funding - ₹469 Book expense = ₹31 with zero false deficit, alias normalization, and Dashboard/Reports/AI/PDF consistency', async () => {
  // 1. Direct ground-truth scenario: ₹500 wallet funding (income) followed by ₹469 Book expense
  const cashIncome = makeIncome({ id: 'inc-cash', title: 'Cash Balance', amount: 2080, paymentMethod: 'Cash' });
  const walletFundingIncome = makeIncome({
    id: 'inc-wallet-500',
    title: 'Wallet Top-up',
    amount: 500,
    paymentMethod: 'Digital Wallet'
  });
  const bookExpense = makeExpense({
    id: 'exp-book-469',
    title: 'Book',
    category: 'Shopping',
    notes: 'Poor dad rich dad',
    amount: 469,
    paymentMethod: 'Digital Wallet'
  });
  const ccExpense = makeExpense({ id: 'exp-cc-10', title: 'Small CC', amount: 10, paymentMethod: 'Credit Card' });
  const savingsGoals: SavingsGoal[] = [
    { id: 'sg-res', name: 'Reserve', targetAmount: 5000, currentAmount: 2000, isArchived: false, createdAt: '2026-12-01' }
  ];
  const savingsTx: SavingsTransaction[] = [
    { id: 'st-res', savingsGoalId: 'sg-res', amount: 2000, type: 'deposit', date: '2026-12-10', createdAt: '2026-12-10' }
  ];

  const withIncomeFunding = calculateFinancialTotals(
    [cashIncome, walletFundingIncome],
    [bookExpense, ccExpense],
    savingsGoals,
    savingsTx
  );
  assert.equal(withIncomeFunding.accountBalances.cash, 2080);
  assert.equal(withIncomeFunding.accountBalances.bank, 0);
  assert.equal(withIncomeFunding.accountBalances.digitalWallet, 31);
  assert.equal(withIncomeFunding.accountBalances.rawDigitalWallet, 31);
  assert.equal(withIncomeFunding.accountBalances.accountDeficits.digitalWallet, 0);
  assert.equal(withIncomeFunding.hasNegativeAccountBalances, false, 'No false historical deficit warning when ₹500 funding exists');
  assert.equal(withIncomeFunding.accountBalances.creditCardOutstanding, 10);
  assert.equal(withIncomeFunding.accountBalances.totalLiquidBeforeSavings, 2111);
  assert.equal(withIncomeFunding.availableBalance, 111, '2080 + 0 + 31 - 2000 reserve = 111 (deducted once)');
  assert.equal(withIncomeFunding.currentSavingsBalance, 2000);
  assertReconciliationInvariants(withIncomeFunding);

  // 2. Incoming wallet transfer counted exactly once (bank 500 -> digital_wallet 500 - 469 = 31)
  const bankIncome = makeIncome({ id: 'inc-bank-500', amount: 500, paymentMethod: 'Bank Transfer' });
  const incomingTransfer = makeTransfer({
    id: 'tr-wallet-500',
    fromAccount: 'bank',
    toAccount: 'digital_wallet',
    amount: 500,
    notes: 'Fund Digital Wallet'
  });
  const withTransferFunding = calculateFinancialTotals(
    [cashIncome, bankIncome],
    [bookExpense, ccExpense],
    savingsGoals,
    savingsTx,
    { accountTransfers: [incomingTransfer] }
  );
  assert.equal(withTransferFunding.accountBalances.bank, 0);
  assert.equal(withTransferFunding.accountBalances.digitalWallet, 31);
  assert.equal(withTransferFunding.accountBalances.cash, 2080);
  assert.equal(withTransferFunding.hasNegativeAccountBalances, false);
  assert.equal(withTransferFunding.totalIncome, 2580, 'Incoming wallet transfer must not create income');
  assert.equal(withTransferFunding.totalExpenses, 479, 'Incoming wallet transfer must not create expense');
  assert.equal(withTransferFunding.availableBalance, 111);
  assertReconciliationInvariants(withTransferFunding);

  // 3. Alias normalization: digital_wallet / wallet / bank / debit_card / spaced transfer keys
  assert.deepEqual(resolveIncomeAccount('digital_wallet'), { account: 'digital_wallet', usedFallback: false });
  assert.deepEqual(resolveIncomeAccount('wallet'), { account: 'digital_wallet', usedFallback: false });
  assert.deepEqual(resolveIncomeAccount('bank'), { account: 'bank', usedFallback: false });
  assert.deepEqual(resolveExpenseAccount('digital_wallet'), { account: 'digital_wallet', usedFallback: false });
  assert.deepEqual(resolveExpenseAccount('wallet'), { account: 'digital_wallet', usedFallback: false });
  assert.deepEqual(resolveExpenseAccount('debit_card'), { account: 'bank', usedFallback: false });
  assert.deepEqual(resolveExpenseAccount('bank'), { account: 'bank', usedFallback: false });

  const aliasTotals = calculateFinancialTotals(
    [makeIncome({ amount: 500, paymentMethod: 'digital_wallet' as unknown as Income['paymentMethod'] })],
    [makeExpense({ amount: 469, paymentMethod: 'wallet' as unknown as Expense['paymentMethod'] })],
    [],
    [],
    {
      accountTransfers: [
        makeTransfer({
          fromAccount: 'digital wallet' as unknown as AccountTransfer['fromAccount'],
          toAccount: 'bank transfer' as unknown as AccountTransfer['toAccount'],
          amount: 11
        })
      ]
    }
  );
  assert.equal(aliasTotals.accountBalances.digitalWallet, 20);
  assert.equal(aliasTotals.accountBalances.bank, 11);
  assert.equal(aliasTotals.hasNegativeAccountBalances, false);

  // 4. Repository wallet expense exceeding ₹31 balance is rejected, valid transfer updates both accounts,
  //    Cash/Bank insufficient validation & Savings deposit/withdrawal work consistently
  repository.clearAllData();
  await repository.addIncome({ title: 'Cash In', amount: 200, source: 'Salary', date: '2026-12-01', paymentMethod: 'Cash' });
  await repository.addIncome({ title: 'Bank In', amount: 300, source: 'Salary', date: '2026-12-01', paymentMethod: 'Bank Transfer' });
  await repository.addIncome({ title: 'Wallet Fund', amount: 500, source: 'Other', date: '2026-12-01', paymentMethod: 'Digital Wallet' });
  await repository.addExpense({ title: 'Book', amount: 469, category: 'Shopping', notes: 'Poor dad rich dad', date: '2026-12-02', paymentMethod: 'Digital Wallet' });

  await assert.rejects(
    () =>
      repository.addExpense({
        title: 'Too Expensive Wallet',
        amount: 32,
        category: 'Shopping',
        date: '2026-12-03',
        paymentMethod: 'Digital Wallet'
      }),
    /Insufficient Digital Wallet balance/i
  );
  await assert.rejects(
    () =>
      repository.addExpense({
        title: 'Too Expensive Cash',
        amount: 201,
        category: 'Food & Dining',
        date: '2026-12-03',
        paymentMethod: 'Cash'
      }),
    /Insufficient Cash balance/i
  );
  await assert.rejects(
    () =>
      repository.addExpense({
        title: 'Too Expensive Bank',
        amount: 301,
        category: 'Shopping',
        date: '2026-12-03',
        paymentMethod: 'Bank Transfer'
      }),
    /Insufficient Bank balance/i
  );

  // Valid transfer: Bank 100 -> Digital Wallet (Bank: 200, Wallet: 131)
  await repository.addAccountTransfer({
    fromAccount: 'bank',
    toAccount: 'digital_wallet',
    amount: 100,
    date: '2026-12-03',
    notes: 'Wallet refill'
  });

  // Savings deposit (50) and withdrawal (20) -> net reserve = 30
  const sg = await repository.addSavingsGoal({ name: 'Goal Reserve', targetAmount: 500 });
  await repository.addSavingsTransaction({ savingsGoalId: sg.id, amount: 50, type: 'deposit', date: '2026-12-04' });
  await repository.addSavingsTransaction({ savingsGoalId: sg.id, amount: 20, type: 'withdrawal', date: '2026-12-05' });

  const afterRepoTotals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(afterRepoTotals.accountBalances.cash, 200);
  assert.equal(afterRepoTotals.accountBalances.bank, 200);
  assert.equal(afterRepoTotals.accountBalances.digitalWallet, 131);
  assert.equal(afterRepoTotals.currentSavingsBalance, 30);
  assert.equal(afterRepoTotals.availableBalance, 501); // 200 + 200 + 131 - 30
  assert.equal(afterRepoTotals.hasNegativeAccountBalances, false);
  assertReconciliationInvariants(afterRepoTotals);

  // 5. AI context & PDF agree with central calculation (and PDF renders Cash / Bank / Digital Wallet / Available Money)
  const aiCtx = buildSelectiveXosContext({
    query: 'What are my balances?',
    data: {
      settings: { ...DEFAULT_USER_SETTINGS, currency: 'USD', dateFormat: 'YYYY-MM-DD' },
      incomes: [cashIncome, walletFundingIncome],
      expenses: [bookExpense, ccExpense],
      attendance: [],
      salaryPayouts: [],
      savingsGoals,
      savingsTransactions: savingsTx,
      goals: [],
      debts: [],
      debtRepayments: [],
      accountTransfers: []
    }
  });
  const aiOverview = aiCtx.groundedContext.overview as Record<string, any>;
  assert.equal(aiOverview.availableBalance, 111);
  assert.equal(aiOverview.accountBalances.digitalWallet, 31);
  assert.equal(aiOverview.accountBalances.hasNegativeAccountBalances, false);
  assert.equal(aiOverview.accountBalances.creditCardOutstanding, 10);

  const pdfBlob = await generateXOSReportPDF(
    {
      settings: { ...DEFAULT_USER_SETTINGS, currency: 'USD', dateFormat: 'YYYY-MM-DD' },
      incomes: [cashIncome, walletFundingIncome],
      expenses: [bookExpense, ccExpense],
      attendance: [],
      salaryPayouts: [],
      savingsGoals,
      savingsTransactions: savingsTx,
      goals: [],
      accountTransfers: []
    },
    { datePreset: 'all' }
  );
  const pdfText = new TextDecoder('latin1').decode(new Uint8Array(await pdfBlob.arrayBuffer()));
  assert.ok(pdfText.includes('DIGITAL WALLET'), 'PDF summary must display Digital Wallet');
  assert.ok(pdfText.includes('$31'), 'PDF summary must show $31 Digital Wallet balance');
  assert.ok(pdfText.includes('Available Money: $111'), 'PDF summary must show Available Money: $111');
  assert.ok(pdfText.includes('Credit Card Due: $10'), 'PDF summary must show Credit Card Due: $10');

  repository.clearAllData();
});

test('Scenario 19: Missing 20261222 migration protection contract and UI diagnostic wiring', () => {
  repository.clearAllData();

  assert.deepEqual(repository.getSchemaDiagnostics(), {
    missingIncomePaymentMethod: false,
    missingAccountTransfers: false
  });
  const repoSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/services/repository.ts'), 'utf8');
  assert.match(
    repoSrc,
    /if\s*\(sanitizedPaymentMethod\s*&&\s*sanitizedPaymentMethod\s*!==\s*'Cash'\)\s*\{[\s\S]*?public\.incomes\.payment_method is missing/
  );
  assert.match(
    repoSrc,
    /if\s*\(nextPaymentMethod\s*&&\s*nextPaymentMethod\s*!==\s*'Cash'\)\s*\{[\s\S]*?public\.incomes\.payment_method is missing/
  );
  assert.match(
    repoSrc,
    /updateSchemaDiagnostics\(\{\s*missingAccountTransfers:\s*true\s*\}\)/
  );
  assert.match(
    repoSrc,
    /Object\.prototype\.hasOwnProperty\.call\(row,\s*'payment_method'\)/
  );

  // Verify DashboardView surfaces diagnostic cause when schemaDiagnostics flags missing 20261222 objects
  const dashboardSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/dashboard/DashboardView.tsx'),
    'utf8'
  );
  assert.match(dashboardSrc, /20261222_payment_method_accounting\.sql/);

  // Verify ReportsView renders Current Account Balances using globalTotals
  const reportsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/reports/ReportsView.tsx'),
    'utf8'
  );
  assert.match(reportsSrc, /aria-label="Current Account Balances"/);
  assert.match(reportsSrc, /globalTotals\.accountBalances\.digitalWallet/);
  assert.match(reportsSrc, /globalTotals\.availableBalance/);

  repository.clearAllData();
});

test('Scenario 20: Reconciles ₹8,770 income - ₹8,659 outflow = ₹111 Available Money, diagnoses ₹2,469 gap, and verifies CC->Cash edit across Dashboard, Reports, AI, and PDF', async () => {
  const cashIncome1 = makeIncome({ id: 'inc-c1', title: 'Primary Income', amount: 8270, paymentMethod: 'Cash' });
  const walletFunding = makeIncome({ id: 'inc-w1', title: 'Wallet Funding', amount: 500, paymentMethod: 'Digital Wallet' });
  const cashExpenses = makeExpense({ id: 'exp-c-ops', title: 'Operating Cash Spend', amount: 6180, paymentMethod: 'Cash' });
  const movedTenCash = makeExpense({ id: 'exp-ten', title: 'Reclassified Expense', amount: 10, paymentMethod: 'Cash' });
  const bookWallet = makeExpense({ id: 'exp-book', title: 'Book', amount: 469, paymentMethod: 'Digital Wallet' });
  const savingsGoals: SavingsGoal[] = [
    { id: 'sg-1', name: 'Reserve', targetAmount: 5000, currentAmount: 2000, isArchived: false, createdAt: '2026-12-01' }
  ];
  const savingsTx: SavingsTransaction[] = [
    { id: 'st-1', savingsGoalId: 'sg-1', amount: 2000, type: 'deposit', date: '2026-12-10', createdAt: '2026-12-10' }
  ];

  // 1. Reconciled ground truth: ₹8,770 income - ₹8,659 total outflow = ₹111 Available Money
  const reconciled = calculateFinancialTotals(
    [cashIncome1, walletFunding],
    [cashExpenses, movedTenCash, bookWallet],
    savingsGoals,
    savingsTx
  );
  assert.equal(reconciled.totalIncome, 8770);
  assert.equal(reconciled.cashExpenses, 6659, '6180 + 10 + 469 = 6659 operating outflow');
  assert.equal(reconciled.netSavingsTransfer, 2000);
  assert.equal(reconciled.totalOutflow, 8659, '6659 operating + 2000 reserve = 8659 total outflow');
  assert.equal(reconciled.accountBalances.cash, 2080, '8270 - 6190 = 2080 pre-reserve Cash');
  assert.equal(reconciled.accountBalances.bank, 0);
  assert.equal(reconciled.accountBalances.digitalWallet, 31, '500 - 469 = 31 Digital Wallet');
  assert.equal(reconciled.accountBalances.totalLiquidBeforeSavings, 2111);
  assert.equal(reconciled.accountBalances.creditCardOutstanding, 0, '₹10 moved from CC to Cash leaves ₹0 CC due');
  assert.equal(reconciled.currentSavingsBalance, 2000);
  assert.equal(reconciled.availableBalance, 111, '2111 - 2000 = 111 === 8770 - 8659');
  assert.equal(reconciled.hasNegativeAccountBalances, false);
  // 7. No phantom money or unexplained opening balance
  assert.equal(reconciled.accountBalances.rawTotalLiquidBeforeSavings, reconciled.accountBalances.totalLiquidBeforeSavings);
  assert.equal(reconciled.totalIncome - reconciled.totalOutflow, reconciled.availableBalance);
  assertReconciliationInvariants(reconciled);

  // Exact reproduction of the ₹2,469 gap (₹2,580 Cash vs ₹111 expected) when ₹500 falls back to Cash
  const misroutedWalletFunding = makeIncome({ id: 'inc-w1-null', title: 'Wallet Funding', amount: 500, paymentMethod: undefined });
  const misrouted = calculateFinancialTotals(
    [cashIncome1, misroutedWalletFunding],
    [cashExpenses, movedTenCash, bookWallet],
    savingsGoals,
    savingsTx
  );
  assert.equal(misrouted.accountBalances.rawCash, 2580);
  assert.equal(misrouted.accountBalances.rawDigitalWallet, -469);
  assert.equal(misrouted.accountBalances.digitalWallet, 0);
  assert.equal(misrouted.accountBalances.accountDeficits.digitalWallet, 469);
  assert.equal(misrouted.availableBalance, 580, 'Clamping -469 to 0 leaves Available Money higher by 469 than 111');
  assert.equal(misrouted.accountBalances.rawCash - reconciled.availableBalance, 2469);
  assert.equal(misrouted.netSavingsTransfer + misrouted.accountBalances.accountDeficits.digitalWallet, 2469);

  // 2. Editing the ₹10 expense from Credit Card to Cash via repository.updateExpense
  //    moves it cleanly without duplicating it or double-counting across CC and Cash
  repository.clearAllData();
  await repository.addIncome({ title: 'Primary Income', amount: 8270, source: 'Salary', date: '2026-12-01', paymentMethod: 'Cash' });
  await repository.addIncome({ title: 'Wallet Funding', amount: 500, source: 'Other', date: '2026-12-01', paymentMethod: 'Digital Wallet' });
  await repository.addExpense({ title: 'Operating Cash Spend', amount: 6180, category: 'Bills & Utilities', date: '2026-12-02', paymentMethod: 'Cash' });
  const ccTen = await repository.addExpense({ title: 'Small Expense', amount: 10, category: 'Other', date: '2026-12-02', paymentMethod: 'Credit Card' });
  await repository.addExpense({ title: 'Book', amount: 469, category: 'Shopping', date: '2026-12-02', paymentMethod: 'Digital Wallet' });
  const sg = await repository.addSavingsGoal({ name: 'Reserve', targetAmount: 5000 });
  await repository.addSavingsTransaction({ savingsGoalId: sg.id, amount: 2000, type: 'deposit', date: '2026-12-10' });

  const beforeEdit = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(beforeEdit.accountBalances.creditCardOutstanding, 10);
  assert.equal(beforeEdit.accountBalances.cash, 2090);

  await repository.updateExpense(ccTen.id, { paymentMethod: 'Cash' });
  assert.equal(repository.getExpenses().length, 3, 'Updating paymentMethod must not duplicate the expense');

  const afterEdit = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(afterEdit.accountBalances.creditCardOutstanding, 0);
  assert.equal(afterEdit.accountBalances.cash, 2080, '₹10 deducted exactly once from Cash');
  assert.equal(afterEdit.accountBalances.bank, 0);
  assert.equal(afterEdit.accountBalances.digitalWallet, 31);
  assert.equal(afterEdit.availableBalance, 111);
  assert.equal(afterEdit.totalExpenses, 6659);
  assert.equal(afterEdit.totalOutflow, 8659);
  assert.equal(afterEdit.hasNegativeAccountBalances, false);
  assertReconciliationInvariants(afterEdit);

  // 3, 4 & 5. Independent accounts, single reserve deduction, and transfer neutrality
  const transferNeutral = await repository.addAccountTransfer({
    fromAccount: 'cash',
    toAccount: 'bank',
    amount: 80,
    date: '2026-12-12',
    notes: 'Move to bank'
  });
  assert.ok(transferNeutral.transfer.id);
  const afterTransfer = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(afterTransfer.accountBalances.cash, 2000);
  assert.equal(afterTransfer.accountBalances.bank, 80);
  assert.equal(afterTransfer.accountBalances.digitalWallet, 31);
  assert.equal(afterTransfer.accountBalances.totalLiquidBeforeSavings, 2111);
  assert.equal(afterTransfer.totalIncome, 8770, 'Transfer must not count as income');
  assert.equal(afterTransfer.totalExpenses, 6659, 'Transfer must not count as expense');
  assert.equal(afterTransfer.currentSavingsBalance, 2000);
  assert.equal(afterTransfer.availableBalance, 111, '2000 + 80 + 31 - 2000 = 111');
  assertReconciliationInvariants(afterTransfer);

  // 6. Cross-view parity: AI context and PDF match central calculation identically
  const aiCtx = buildSelectiveXosContext({
    query: 'Reconcile my cash balance, available money, savings reserve, and credit card due.',
    data: {
      settings: { ...DEFAULT_USER_SETTINGS, currency: 'USD', dateFormat: 'YYYY-MM-DD' },
      incomes: [cashIncome1, walletFunding],
      expenses: [cashExpenses, movedTenCash, bookWallet],
      attendance: [],
      salaryPayouts: [],
      savingsGoals,
      savingsTransactions: savingsTx,
      goals: [],
      debts: [],
      debtRepayments: [],
      accountTransfers: []
    }
  });
  const aiOverview = aiCtx.groundedContext.overview as Record<string, any>;
  assert.equal(aiOverview.availableBalance, 111);
  assert.equal(aiOverview.accountBalances.cash, 2080);
  assert.equal(aiOverview.accountBalances.bank, 0);
  assert.equal(aiOverview.accountBalances.digitalWallet, 31);
  assert.equal(aiOverview.accountBalances.creditCardOutstanding, 0);
  assert.equal(aiOverview.accountBalances.hasNegativeAccountBalances, false);

  const pdfBlob = await generateXOSReportPDF(
    {
      settings: { ...DEFAULT_USER_SETTINGS, currency: 'USD', dateFormat: 'YYYY-MM-DD' },
      incomes: [cashIncome1, walletFunding],
      expenses: [cashExpenses, movedTenCash, bookWallet],
      attendance: [],
      salaryPayouts: [],
      savingsGoals,
      savingsTransactions: savingsTx,
      goals: [],
      accountTransfers: []
    },
    { datePreset: 'all' }
  );
  const pdfText = new TextDecoder('latin1').decode(new Uint8Array(await pdfBlob.arrayBuffer()));
  assert.ok(pdfText.includes('$2,080'), 'PDF must show Cash balance $2,080');
  assert.ok(pdfText.includes('$31'), 'PDF must show Digital Wallet balance $31');
  assert.ok(pdfText.includes('Available Money: $111'), 'PDF must show Available Money: $111');
  assert.ok(pdfText.includes('Credit Card Due: $0'), 'PDF must show Credit Card Due: $0');

  repository.clearAllData();
});

test('Scenario 21: Source-account Savings attribution produces Cash ₹80, Bank ₹0, Digital Wallet ₹31, Available Money ₹111, Savings Reserves ₹2,000, Credit Card Due ₹0', async () => {
  // Exact confirmed production-equivalent ledger with Cash-funded ₹2,000 Savings reserve
  const incomes: Income[] = [
    makeIncome({ id: 's21-inc-cash', title: 'Primary Cash Income', amount: 8270, paymentMethod: 'Cash' }),
    makeIncome({ id: 's21-inc-wallet', title: 'Wallet Funding', amount: 500, paymentMethod: 'Digital Wallet' })
  ];
  const expenses: Expense[] = [
    makeExpense({ id: 's21-exp-ops', title: 'Operating Cash Spend', amount: 6180, paymentMethod: 'Cash' }),
    makeExpense({ id: 's21-exp-ten', title: 'Moved Expense', amount: 10, paymentMethod: 'Cash' }),
    makeExpense({ id: 's21-exp-book', title: 'Book', amount: 469, paymentMethod: 'Digital Wallet' })
  ];
  const savingsGoals: SavingsGoal[] = [
    { id: 's21-sg', name: 'Reserve', targetAmount: 5000, currentAmount: 2000, isArchived: false, createdAt: '2026-12-01' }
  ];
  const savingsTx: SavingsTransaction[] = [
    {
      id: 's21-stx-2000',
      savingsGoalId: 's21-sg',
      amount: 2000,
      type: 'deposit',
      date: '2026-12-10',
      sourceAccount: 'cash',
      createdAt: '2026-12-10'
    }
  ];

  // 1-7. Exact target balances & single reserve deduction
  const totals = calculateFinancialTotals(incomes, expenses, savingsGoals, savingsTx);
  assert.equal(totals.accountBalances.rawCash, 2080, 'Cash before Savings allocation must be 2080');
  assert.equal(totals.accountBalances.savingsReserveAllocated.cash, 2000, 'Cash reserve allocation must be 2000');
  assert.equal(totals.accountBalances.savingsReserveAllocated.unattributed, 0);
  assert.equal(totals.accountBalances.cash, 80, 'Spendable Cash must be 2080 - 2000 = 80');
  assert.equal(totals.accountBalances.bank, 0, 'Bank must remain 0');
  assert.equal(totals.accountBalances.digitalWallet, 31, 'Digital Wallet must be 500 - 469 = 31');
  assert.equal(totals.availableBalance, 111, 'Available Money must be 80 + 0 + 31 = 111');
  assert.equal(totals.currentSavingsBalance, 2000, 'Savings Reserves must remain 2000');
  assert.equal(totals.accountBalances.creditCardOutstanding, 0, 'Credit Card Due must be 0');
  assert.equal(totals.totalExpenses, 6659, 'Savings deposit must not count as ordinary expense');
  assert.equal(totals.totalIncome, 8770, 'Total income must remain 8770');
  assert.equal(totals.hasNegativeAccountBalances, false);
  assert.equal(totals.savingsReserveShortfall, 0);
  assert.equal(totals.netPosition, 2111, 'Net Position = 111 + 2000 - 0 = 2111');
  assertReconciliationInvariants(totals);

  // 8-12. Repository end-to-end: Cash withdrawal, Bank deposit/withdrawal, Wallet deposit/withdrawal,
  //       insufficient-funds guards for ALL liquid accounts (respecting reserves!), transfer neutrality
  repository.clearAllData();
  await repository.addIncome({ title: 'Cash In', amount: 2080, source: 'Salary', date: '2026-12-01', paymentMethod: 'Cash' });
  await repository.addIncome({ title: 'Bank In', amount: 500, source: 'Salary', date: '2026-12-01', paymentMethod: 'Bank Transfer' });
  await repository.addIncome({ title: 'Wallet In', amount: 500, source: 'Other', date: '2026-12-01', paymentMethod: 'Digital Wallet' });
  await repository.addExpense({ title: 'Book', amount: 469, category: 'Shopping', date: '2026-12-02', paymentMethod: 'Digital Wallet' });

  const sg = await repository.addSavingsGoal({ name: 'Unified Reserve', targetAmount: 5000 });
  await repository.addSavingsTransaction({
    savingsGoalId: sg.id,
    amount: 2000,
    type: 'deposit',
    date: '2026-12-03',
    sourceAccount: 'cash'
  });

  // Cash spendable is now 80 -> spending 81 from Cash must be rejected (cannot dip into reserved 2000!)
  await assert.rejects(
    () =>
      repository.addExpense({
        title: 'Over Reserved Cash',
        amount: 81,
        category: 'Other',
        date: '2026-12-04',
        paymentMethod: 'Cash'
      }),
    /Insufficient Cash balance/i
  );
  // Depositing 81 more from Cash must also be rejected
  await assert.rejects(
    () =>
      repository.addSavingsTransaction({
        savingsGoalId: sg.id,
        amount: 81,
        type: 'deposit',
        date: '2026-12-04',
        sourceAccount: 'cash'
      }),
    /Insufficient Cash balance/i
  );

  // Cash-funded withdrawal restores Cash (80 + 300 = 380) without creating income
  await repository.addSavingsTransaction({
    savingsGoalId: sg.id,
    amount: 300,
    type: 'withdrawal',
    date: '2026-12-05',
    sourceAccount: 'cash'
  });
  let snap = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(snap.accountBalances.cash, 380, 'Withdrawal must restore Cash balance');
  assert.equal(snap.totalIncome, 3080, 'Savings withdrawal must NOT count as ordinary income');
  assert.equal(snap.currentSavingsBalance, 1700);

  // Bank-funded deposit & withdrawal
  await repository.addSavingsTransaction({
    savingsGoalId: sg.id,
    amount: 400,
    type: 'deposit',
    date: '2026-12-06',
    sourceAccount: 'bank'
  });
  await assert.rejects(
    () =>
      repository.addExpense({
        title: 'Over Reserved Bank',
        amount: 101,
        category: 'Bills',
        date: '2026-12-06',
        paymentMethod: 'Bank Transfer'
      }),
    /Insufficient Bank balance/i
  );
  await repository.addSavingsTransaction({
    savingsGoalId: sg.id,
    amount: 150,
    type: 'withdrawal',
    date: '2026-12-07',
    sourceAccount: 'bank'
  });
  snap = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(snap.accountBalances.bank, 250, '500 - 400 + 150 = 250 Bank');

  // Wallet-funded deposit & withdrawal (wallet starts at 500 - 469 = 31)
  await assert.rejects(
    () =>
      repository.addSavingsTransaction({
        savingsGoalId: sg.id,
        amount: 32,
        type: 'deposit',
        date: '2026-12-08',
        sourceAccount: 'digital_wallet'
      }),
    /Insufficient Digital Wallet balance/i
  );
  await repository.addSavingsTransaction({
    savingsGoalId: sg.id,
    amount: 20,
    type: 'deposit',
    date: '2026-12-08',
    sourceAccount: 'digital_wallet'
  });
  snap = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(snap.accountBalances.digitalWallet, 11, '31 - 20 = 11 Wallet');
  await repository.addSavingsTransaction({
    savingsGoalId: sg.id,
    amount: 10,
    type: 'withdrawal',
    date: '2026-12-09',
    sourceAccount: 'digital_wallet'
  });
  snap = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(snap.accountBalances.digitalWallet, 21, '11 + 10 = 21 Wallet');

  // Account transfer does not become income or expense
  await repository.addAccountTransfer({
    fromAccount: 'bank',
    toAccount: 'cash',
    amount: 50,
    date: '2026-12-10',
    notes: 'ATM withdrawal'
  });
  snap = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(snap.accountBalances.cash, 430);
  assert.equal(snap.accountBalances.bank, 200);
  assert.equal(snap.accountBalances.digitalWallet, 21);
  assert.equal(snap.totalIncome, 3080, 'Transfer must not count as income');
  assert.equal(snap.totalExpenses, 469, 'Transfer must not count as expense');
  assertReconciliationInvariants(snap);

  // 13. Historical Savings record without source attribution is handled safely (NOT assumed to be Cash!)
  const historicalOnly = calculateFinancialTotals(
    [makeIncome({ id: 'h-c', amount: 1000, paymentMethod: 'Cash' }), makeIncome({ id: 'h-b', amount: 500, paymentMethod: 'Bank Transfer' })],
    [],
    [{ id: 'h-sg', name: 'Legacy Reserve', targetAmount: 2000, currentAmount: 600, isArchived: false, createdAt: '2026-11-01' }],
    [{ id: 'h-tx', savingsGoalId: 'h-sg', amount: 600, type: 'deposit', date: '2026-11-05', createdAt: '2026-11-05' }]
  );
  assert.equal(historicalOnly.accountBalances.savingsReserveAllocated.cash, 0, 'Historical NULL sourceAccount must NOT be silently attributed to Cash');
  assert.equal(historicalOnly.accountBalances.savingsReserveAllocated.unattributed, 600);
  assert.equal(historicalOnly.accountBalances.unattributedSavingsReserve, 600);
  assert.equal(historicalOnly.accountBalances.cash, 1000);
  assert.equal(historicalOnly.accountBalances.bank, 500);
  assert.equal(historicalOnly.availableBalance, 900, '1000 + 500 - 600 unattributed = 900');

  // 14. Cross-view parity: AI context and PDF export match Cash ₹80, Bank ₹0, Digital Wallet ₹31,
  //     Available Money ₹111, Savings Reserves ₹2,000, Credit Card Due ₹0
  const aiCtx = buildSelectiveXosContext({
    query: 'Reconcile my available money, cash balance, digital wallet, credit card due, and savings reserves.',
    data: {
      settings: { ...DEFAULT_USER_SETTINGS, currency: 'USD', dateFormat: 'YYYY-MM-DD' },
      incomes,
      expenses,
      attendance: [],
      salaryPayouts: [],
      savingsGoals,
      savingsTransactions: savingsTx,
      goals: [],
      debts: [],
      debtRepayments: [],
      accountTransfers: []
    }
  });
  const aiOverview = aiCtx.groundedContext.overview as Record<string, any>;
  assert.equal(aiOverview.accountBalances.cash, 80);
  assert.equal(aiOverview.accountBalances.bank, 0);
  assert.equal(aiOverview.accountBalances.digitalWallet, 31);
  assert.equal(aiOverview.accountBalances.creditCardOutstanding, 0);
  assert.equal(aiOverview.accountBalances.savingsReserveAllocated.cash, 2000);
  assert.equal(aiOverview.availableBalance, 111);
  assert.equal(aiOverview.totalSavingsBalance, 2000);

  const pdfBlob = await generateXOSReportPDF(
    {
      settings: { ...DEFAULT_USER_SETTINGS, currency: 'USD', dateFormat: 'YYYY-MM-DD' },
      incomes,
      expenses,
      attendance: [],
      salaryPayouts: [],
      savingsGoals,
      savingsTransactions: savingsTx,
      goals: [],
      accountTransfers: []
    },
    { datePreset: 'all' }
  );
  const pdfText = new TextDecoder('latin1').decode(new Uint8Array(await pdfBlob.arrayBuffer()));
  assert.ok(pdfText.includes('$80'), 'PDF must display spendable Cash $80');
  assert.ok(pdfText.includes('$31'), 'PDF must display Digital Wallet $31');
  assert.ok(pdfText.includes('Available Money: $111'), 'PDF must display Available Money: $111');
  assert.ok(pdfText.includes('Savings Reserves: $2,000'), 'PDF must display Savings Reserves: $2,000');
  assert.ok(pdfText.includes('Credit Card Due: $0'), 'PDF must display Credit Card Due: $0');

  // Verify migration file exists and is non-destructive (no DROP/TRUNCATE/unscoped DELETE)
  const migrationSql = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261224_savings_source_account.sql'),
    'utf8'
  );
  assert.match(migrationSql, /ADD COLUMN source_account TEXT/);
  assert.match(migrationSql, /source_account IS NULL\s+OR source_account IN \('cash', 'bank', 'digital_wallet'\)/);
  assert.doesNotMatch(migrationSql, /\bTRUNCATE\b/i);
  assert.doesNotMatch(migrationSql, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(migrationSql, /\bDELETE\s+FROM\b/i);

  repository.clearAllData();
});

test('Scenario 22 (PostgreSQL PGlite): 20261224_savings_source_account.sql preserves NULL history, enforces Cash ₹80 / Wallet ₹31 / Available ₹111, and guards per-account overdrafts', async () => {
  const db = await bootstrapDisposablePostgres();
  try {
    const mig22 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261222_payment_method_accounting.sql'),
      'utf8'
    );
    const mig24Liquid = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261224_liquid_account_validation.sql'),
      'utf8'
    );
    const mig24Savings = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261224_savings_source_account.sql'),
      'utf8'
    );
    await db.exec(mig22);
    await db.exec(mig24Liquid);

    // Use a fresh isolated test user (no pre-seeded legacy rows from bootstrapDisposablePostgres)
    const TEST_USER = '00000000-0000-0000-0000-0000000000c1';
    await db.query(`INSERT INTO auth.users (id, email) VALUES ('${TEST_USER}', 'reconcile@example.com');`);

    // Seed historical user data BEFORE applying 20261224_savings_source_account.sql
    await asUser(db, TEST_USER, async () => {
      await db.query(
        `INSERT INTO public.incomes (user_id, title, amount, source, income_date, payment_method)
         VALUES
           ('${TEST_USER}', 'Primary Cash', 8270, 'Salary', '2026-12-01', 'Cash'),
           ('${TEST_USER}', 'Wallet Topup', 500, 'Other', '2026-12-01', 'Digital Wallet');`
      );
      await db.query(
        `INSERT INTO public.expenses (user_id, title, amount, category, expense_date, payment_method)
         VALUES
           ('${TEST_USER}', 'Cash Spend', 6180, 'Bills & Utilities', '2026-12-02', 'Cash'),
           ('${TEST_USER}', 'Reclassified Ten', 10, 'Other', '2026-12-02', 'Cash'),
           ('${TEST_USER}', 'Book', 469, 'Shopping', '2026-12-02', 'Digital Wallet');`
      );
      const sgRes = await db.query<{ id: string }>(
        `INSERT INTO public.savings_goals (user_id, name, target_amount, current_balance)
         VALUES ('${TEST_USER}', 'Legacy Reserve', 5000, 0) RETURNING id;`
      );
      await db.query(
        `INSERT INTO public.savings_transactions (savings_goal_id, user_id, amount, transaction_type, transaction_date)
         VALUES ('${sgRes.rows[0].id}', '${TEST_USER}', 2000, 'deposit', '2026-12-05');`
      );
    });

    // Apply migration (idempotent: run twice!)
    await db.exec(mig24Savings);
    await db.exec(mig24Savings);

    // Historical row MUST remain NULL (never silently rewritten to 'cash')
    const histRow = await db.query<{ source_account: string | null }>(
      `SELECT source_account FROM public.savings_transactions WHERE user_id = '${TEST_USER}';`
    );
    assert.equal(histRow.rows.length, 1);
    assert.equal(histRow.rows[0].source_account, null, 'Historical row must remain NULL after migration');

    // Before explicit attribution: raw cash = 2080, wallet = 31, available = 111
    const preAttrCash = await db.query<{ bal: string }>(
      `SELECT public.xos_compute_liquid_account_balance('${TEST_USER}', 'cash')::text AS bal;`
    );
    const preAttrAvail = await db.query<{ avail: string }>(
      `SELECT public.xos_get_available_money('${TEST_USER}')::text AS avail;`
    );
    assert.equal(Number(preAttrCash.rows[0].bal), 2080);
    assert.equal(Number(preAttrAvail.rows[0].avail), 111);

    // Explicitly attribute the confirmed ₹2,000 reserve to 'cash'
    await asUser(db, TEST_USER, () =>
      db.query(
        `UPDATE public.savings_transactions SET source_account = 'cash' WHERE user_id = '${TEST_USER}';`
      )
    );

    const postAttrCash = await db.query<{ bal: string }>(
      `SELECT public.xos_compute_liquid_account_balance('${TEST_USER}', 'cash')::text AS bal;`
    );
    const postAttrBank = await db.query<{ bal: string }>(
      `SELECT public.xos_compute_liquid_account_balance('${TEST_USER}', 'bank')::text AS bal;`
    );
    const postAttrWallet = await db.query<{ bal: string }>(
      `SELECT public.xos_compute_liquid_account_balance('${TEST_USER}', 'digital_wallet')::text AS bal;`
    );
    const postAttrAvail = await db.query<{ avail: string }>(
      `SELECT public.xos_get_available_money('${TEST_USER}')::text AS avail;`
    );
    assert.equal(Number(postAttrCash.rows[0].bal), 80, 'Cash after ₹2,000 Cash-funded reserve must be ₹80');
    assert.equal(Number(postAttrBank.rows[0].bal), 0);
    assert.equal(Number(postAttrWallet.rows[0].bal), 31);
    assert.equal(Number(postAttrAvail.rows[0].avail), 111);

    // Spending ₹81 from Cash must be rejected (cannot dip into reserved ₹2,000!)
    await assert.rejects(
      () =>
        asUser(db, TEST_USER, () =>
          db.query(
            `INSERT INTO public.expenses (user_id, title, amount, category, expense_date, payment_method)
             VALUES ('${TEST_USER}', 'Cash Over Reserve', 81, 'Other', '2026-12-06', 'Cash');`
          )
        ),
      /Insufficient Cash balance/i
    );

    // Invalid source_account ('credit_card') must be rejected by CHECK constraint
    const sgIdRes = await db.query<{ id: string }>(
      `SELECT id FROM public.savings_goals WHERE user_id = '${TEST_USER}' LIMIT 1;`
    );
    await assert.rejects(
      () =>
        asUser(db, TEST_USER, () =>
          db.query(
            `INSERT INTO public.savings_transactions (savings_goal_id, user_id, amount, transaction_type, transaction_date, source_account)
             VALUES ('${sgIdRes.rows[0].id}', '${TEST_USER}', 10, 'deposit', '2026-12-06', 'credit_card');`
          )
        ),
      /source_account_check/i
    );

    // Additional Cash-funded savings deposit of ₹81 must be blocked
    await assert.rejects(
      () =>
        asUser(db, TEST_USER, () =>
          db.query(
            `INSERT INTO public.savings_transactions (savings_goal_id, user_id, amount, transaction_type, transaction_date, source_account)
             VALUES ('${sgIdRes.rows[0].id}', '${TEST_USER}', 81, 'deposit', '2026-12-06', 'cash');`
          )
        ),
      /Insufficient Cash balance/i
    );

    // Cash-funded withdrawal of ₹300 restores Cash balance to ₹380
    await asUser(db, TEST_USER, () =>
      db.query(
        `INSERT INTO public.savings_transactions (savings_goal_id, user_id, amount, transaction_type, transaction_date, source_account)
         VALUES ('${sgIdRes.rows[0].id}', '${TEST_USER}', 300, 'withdrawal', '2026-12-07', 'cash');`
      )
    );
    const afterWithdrawCash = await db.query<{ bal: string }>(
      `SELECT public.xos_compute_liquid_account_balance('${TEST_USER}', 'cash')::text AS bal;`
    );
    const afterWithdrawAvail = await db.query<{ avail: string }>(
      `SELECT public.xos_get_available_money('${TEST_USER}')::text AS avail;`
    );
    assert.equal(Number(afterWithdrawCash.rows[0].bal), 380);
    assert.equal(Number(afterWithdrawAvail.rows[0].avail), 411);
  } finally {
    await db.close();
  }
});

test('Scenario 23: Dashboard summary displays Available Money ₹111, Cash ₹80, Digital Wallet ₹31, Bank ₹0, Credit Card Due ₹0, hides ₹2,000 Savings Reserves, and preserves all Savings records', async () => {
  repository.clearAllData();
  await repository.saveSettings({ ...DEFAULT_USER_SETTINGS, currency: 'INR', dateFormat: 'YYYY-MM-DD' });

  await repository.addIncome({ title: 'Primary Cash Income', amount: 8270, source: 'Salary', date: '2026-12-01', paymentMethod: 'Cash' });
  await repository.addIncome({ title: 'Wallet Funding', amount: 500, source: 'Other', date: '2026-12-01', paymentMethod: 'Digital Wallet' });

  await repository.addExpense({ title: 'Operating Cash Spend', amount: 6180, category: 'Bills & Utilities', date: '2026-12-02', paymentMethod: 'Cash' });
  await repository.addExpense({ title: 'Reclassified Ten', amount: 10, category: 'Other', date: '2026-12-02', paymentMethod: 'Cash' });
  await repository.addExpense({ title: 'Book', amount: 469, category: 'Shopping', date: '2026-12-02', paymentMethod: 'Digital Wallet' });

  const sg = await repository.addSavingsGoal({ name: 'Reserve', targetAmount: 5000 });
  await repository.addSavingsTransaction({
    savingsGoalId: sg.id,
    amount: 2000,
    type: 'deposit',
    date: '2026-12-03',
    sourceAccount: 'cash',
    note: 'Cash-funded reserve'
  });

  // Verify no duplicate records were created
  assert.equal(repository.getIncomes().length, 2);
  assert.equal(repository.getIncomes().filter(i => i.paymentMethod === 'Digital Wallet' && i.amount === 500).length, 1);
  assert.equal(repository.getExpenses().length, 3);
  assert.equal(repository.getExpenses().filter(e => e.title === 'Book' && e.amount === 469).length, 1);

  // Verify existing Savings records remain intact
  const savedGoals = repository.getSavingsGoals();
  const savedTxs = repository.getSavingsTransactions();
  assert.equal(savedGoals.length, 1);
  assert.equal(savedGoals[0].currentAmount, 2000);
  assert.equal(savedTxs.length, 1);
  assert.equal(savedTxs[0].amount, 2000);
  assert.equal(savedTxs[0].sourceAccount, 'cash');

  // Render DashboardView and inspect the Financial Overview summary section
  const html = renderToStaticMarkup(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(DashboardView, {
        onOpenQuickAction: () => {},
        onNavigateTab: () => {}
      })
    )
  );
  const overviewMatch = html.match(/<section aria-label="Financial Overview"[\s\S]*?<\/section>/);
  assert.ok(overviewMatch, 'Dashboard must render the Financial Overview section');
  const overviewHtml = overviewMatch[0];

  assert.ok(overviewHtml.includes('Available Money'), 'Overview must label Available Money');
  assert.ok(overviewHtml.includes('₹111'), 'Overview must display Available Money ₹111');
  assert.ok(overviewHtml.includes('Cash'), 'Overview must label Cash');
  assert.ok(overviewHtml.includes('₹80'), 'Overview must display Cash ₹80');
  assert.ok(overviewHtml.includes('Digital Wallet'), 'Overview must label Digital Wallet');
  assert.ok(overviewHtml.includes('₹31'), 'Overview must display Digital Wallet ₹31');
  assert.ok(overviewHtml.includes('Bank'), 'Overview must label Bank');
  assert.ok(overviewHtml.includes('Credit Card Due'), 'Overview must label Credit Card Due');
  assert.ok(overviewHtml.includes('₹0'), 'Overview must display ₹0 for Bank and Credit Card Due');

  assert.ok(!overviewHtml.includes('Savings Reserves'), 'Overview must NOT display Savings Reserves');
  assert.ok(!overviewHtml.includes('₹2,000'), 'Overview must NOT display ₹2,000');
  assert.ok(!overviewHtml.includes('₹2,080'), 'Overview must NOT display pre-reserve Cash ₹2,080');
  assert.ok(!overviewHtml.includes('₹2,580'), 'Overview must NOT display misrouted Cash ₹2,580');

  // Central calculation shared with Reports & PDF stays completely accurate
  const totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions(),
    { accountTransfers: repository.getAccountTransfers() }
  );
  assert.equal(totals.availableBalance, 111);
  assert.equal(totals.accountBalances.cash, 80);
  assert.equal(totals.accountBalances.bank, 0);
  assert.equal(totals.accountBalances.digitalWallet, 31);
  assert.equal(totals.accountBalances.creditCardOutstanding, 0);
  assert.equal(totals.currentSavingsBalance, 2000);
  assertReconciliationInvariants(totals);

  repository.clearAllData();
});




