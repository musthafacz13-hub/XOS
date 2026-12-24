import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  OfflineReadOnlyError,
  configureRepositoryBackendForTests,
  repository
} from '../services/repository';
import { configureConnectivityForTests } from '../services/connectivityManager';
import { apiOptimization } from '../services/apiClient';
import {
  buildDashboardRecentActivity,
  calculateDebtSummary,
  calculateFinancialTotals,
  deriveDebtStatus,
  resolveDebtsWithRepayments
} from '../utils/calculations';
import { DEFAULT_USER_SETTINGS } from '../data/initialData';
import { generateXOSReportPDF } from '../services/pdfExport';
import { buildSelectiveXosContext } from '../services/ai/contextBuilder';
import { OVELIS_AI_SYSTEM_SPECIFICATION } from '../services/ai/xosKnowledge';

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function resetLocalWorkspace() {
  configureRepositoryBackendForTests(null, false);
  repository.saveDebts([]);
  repository.saveDebtRepayments([]);
  repository.saveExpenses([]);
  repository.saveIncomes([]);
  repository.saveGoals([]);
  repository.saveSavingsGoals([]);
  repository.saveSavingsTransactions([]);
  repository.saveAttendance([]);
  repository.saveSalaryPayouts([]);
  repository.saveSettings(JSON.parse(JSON.stringify(DEFAULT_USER_SETTINGS)));
}

test('Debt Migration SQL defines tables, constraints, RLS, row locks, bidirectional triggers, atomic RPCs, and reset cleanup', () => {
  const migrationPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261204_restore_debt_module.sql'
  );
  const sql = fs.readFileSync(migrationPath, 'utf8');

  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.debts/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.debt_repayments/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS debt_repayment_id UUID/);
  assert.match(sql, /idx_expenses_debt_repayment_unique/);
  assert.match(sql, /idx_incomes_debt_repayment_unique/);
  assert.match(sql, /idx_debt_repayments_idempotency/);
  assert.match(sql, /ALTER TABLE public\.debts ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE public\.debt_repayments ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /user_id\s*=\s*\(select auth\.uid\(\)\)/);
  assert.match(sql, /DROP POLICY IF EXISTS debt_repayments_insert_own ON public\.debt_repayments/);
  assert.match(sql, /DROP POLICY IF EXISTS debt_repayments_update_own ON public\.debt_repayments/);
  assert.match(sql, /DROP POLICY IF EXISTS debt_repayments_delete_own ON public\.debt_repayments/);
  assert.match(sql, /<> 'NaN'::numeric/);
  assert.match(sql, /<> 'Infinity'::numeric/);
  assert.match(sql, /FOR UPDATE/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.xos_guard_debt_update\(\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.xos_cleanup_debt_before_delete\(\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.xos_guard_debt_repayment_before\(\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.xos_guard_linked_ledger_before\(\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.xos_sync_debt_from_expense\(\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.xos_sync_debt_from_income\(\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.xos_record_debt_transaction\(/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.xos_delete_debt_transaction\(/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.xos_delete_debt\(/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.xos_reset_user_data\(\)/);
  assert.match(sql, /v_prev_sync :=/);
  assert.match(sql, /'Debt'/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.xos_record_debt_transaction[\s\S]*FROM PUBLIC, anon/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.xos_record_debt_transaction[\s\S]*TO authenticated/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.xos_guard_linked_ledger_before\(\) FROM PUBLIC, anon, authenticated/);

  const v2MigrationPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261208_debt_types_accounting.sql'
  );
  const v2Sql = fs.readFileSync(v2MigrationPath, 'utf8');
  assert.match(v2Sql, /ADD COLUMN IF NOT EXISTS debt_type TEXT/);
  assert.match(v2Sql, /ADD COLUMN IF NOT EXISTS origin_income_id UUID/);
  assert.match(v2Sql, /ADD COLUMN IF NOT EXISTS origin_expense_id UUID/);
  assert.match(v2Sql, /ADD COLUMN IF NOT EXISTS debt_origin_id UUID/);
  assert.match(v2Sql, /CREATE OR REPLACE FUNCTION public\.xos_create_debt_with_accounting\(/);
  assert.match(v2Sql, /'Debt Borrowed'/);
  assert.match(v2Sql, /'money_lent'/);
  assert.match(v2Sql, /'item_debt'/);
  assert.match(v2Sql, /'credit_purchase'/);
  assert.match(v2Sql, /COALESCE\(v_debt\.debt_type, 'legacy'\)\s*IN\s*\('cash_borrowed',\s*'legacy'\)/);
  assert.match(v2Sql, /REVOKE ALL ON FUNCTION public\.xos_create_debt_with_accounting[\s\S]*FROM PUBLIC, anon/);
  assert.match(v2Sql, /GRANT EXECUTE ON FUNCTION public\.xos_create_debt_with_accounting[\s\S]*TO authenticated/);
});

test('Pay Debt lifecycle: 0 expenses on creation, partial repayments create linked Debt expenses, full repayment marks Paid', async () => {
  resetLocalWorkspace();

  const debt = await repository.addDebt({
    personName: 'Arjun',
    direction: 'pay',
    originalAmount: 10000,
    date: '2026-12-01',
    dueDate: '2026-12-31',
    notes: 'Laptop loan'
  });

  assert.equal(debt.status, 'Pending');
  assert.equal(repository.getExpenses().length, 0);
  assert.equal(repository.getIncomes().length, 0);

  await repository.addIncome({
    title: 'Wallet Float',
    amount: 3000,
    source: 'Salary',
    date: '2026-12-01',
    paymentMethod: 'Digital Wallet'
  });
  await repository.addIncome({
    title: 'Bank Float',
    amount: 7000,
    source: 'Salary',
    date: '2026-12-01',
    paymentMethod: 'Bank Transfer'
  });

  const tx1 = await repository.recordDebtTransaction({
    debtId: debt.id,
    amount: 3000,
    date: '2026-12-02',
    paymentMethod: 'Digital Wallet',
    notes: 'First installment',
    idempotencyKey: 'pay-tx-1'
  });

  assert.equal(tx1.debt.status, 'Partially Paid');
  assert.ok(tx1.expense);
  assert.equal(tx1.expense.amount, 3000);
  assert.equal(tx1.expense.category, 'Debt');
  assert.equal(tx1.expense.debtRepaymentId, tx1.repayment.id);
  assert.equal(repository.getExpenses().length, 1);

  let resolved = resolveDebtsWithRepayments(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(resolved[0].totalPaid, 3000);
  assert.equal(resolved[0].remainingBalance, 7000);
  assert.equal(resolved[0].status, 'Partially Paid');

  const tx2 = await repository.recordDebtTransaction({
    debtId: debt.id,
    amount: 7000,
    date: '2026-12-05',
    paymentMethod: 'Bank Transfer',
    idempotencyKey: 'pay-tx-2'
  });

  assert.equal(tx2.debt.status, 'Paid');
  assert.equal(repository.getExpenses().length, 2);

  resolved = resolveDebtsWithRepayments(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(resolved[0].totalPaid, 10000);
  assert.equal(resolved[0].remainingBalance, 0);
  assert.equal(resolved[0].status, 'Paid');
});

test('Receive Debt lifecycle: 0 incomes on creation, partial collection creates linked Debt Collection income', async () => {
  resetLocalWorkspace();

  const debt = await repository.addDebt({
    personName: 'Meera',
    direction: 'receive',
    originalAmount: 5000,
    date: '2026-12-01'
  });

  assert.equal(repository.getIncomes().length, 0);
  assert.equal(repository.getExpenses().length, 0);

  const tx1 = await repository.recordDebtTransaction({
    debtId: debt.id,
    amount: 2000,
    date: '2026-12-03',
    paymentMethod: 'Bank Transfer'
  });

  assert.equal(tx1.debt.status, 'Partially Paid');
  assert.ok(tx1.income);
  assert.equal(tx1.income.amount, 2000);
  assert.equal(tx1.income.source, 'Debt Collection');
  assert.equal(tx1.income.debtRepaymentId, tx1.repayment.id);
  assert.equal(repository.getIncomes().length, 1);

  const resolved = resolveDebtsWithRepayments(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(resolved[0].totalPaid, 2000);
  assert.equal(resolved[0].remainingBalance, 3000);
});

test('Overpayment, over-collection, and idempotency key replay safeguards prevent duplicate or excess records', async () => {
  resetLocalWorkspace();

  await repository.addIncome({
    title: 'Cash Opening Balance',
    amount: 1500,
    source: 'Salary',
    date: '2026-12-01',
    paymentMethod: 'Cash'
  });

  const payDebt = await repository.addDebt({
    personName: 'Rohan',
    direction: 'pay',
    originalAmount: 1000,
    date: '2026-12-01'
  });

  await assert.rejects(
    () =>
      repository.recordDebtTransaction({
        debtId: payDebt.id,
        amount: 1200,
        date: '2026-12-02'
      }),
    /cannot exceed the remaining debt balance/i
  );
  assert.equal(repository.getExpenses().length, 0);

  const first = await repository.recordDebtTransaction({
    debtId: payDebt.id,
    amount: 600,
    date: '2026-12-02',
    idempotencyKey: 'same-key-1'
  });
  const replay = await repository.recordDebtTransaction({
    debtId: payDebt.id,
    amount: 600,
    date: '2026-12-02',
    idempotencyKey: 'same-key-1'
  });

  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.repayment.id, first.repayment.id);
  assert.equal(repository.getExpenses().length, 1);
  assert.equal(repository.getDebtRepayments().length, 1);

  const receiveDebt = await repository.addDebt({
    personName: 'Kiran',
    direction: 'receive',
    originalAmount: 1000,
    date: '2026-12-01'
  });

  await assert.rejects(
    () =>
      repository.recordDebtTransaction({
        debtId: receiveDebt.id,
        amount: 1500,
        date: '2026-12-02'
      }),
    /cannot exceed the remaining receivable balance/i
  );
  assert.equal(repository.getIncomes().filter(i => i.source === 'Debt Collection').length, 0);
});

test('Concurrent repayment attempts against same debt serialize via mutex and prevent over-repayment', async () => {
  resetLocalWorkspace();

  await repository.addIncome({
    title: 'Cash Opening Balance',
    amount: 10000,
    source: 'Salary',
    date: '2026-12-01',
    paymentMethod: 'Cash'
  });

  const debt = await repository.addDebt({
    personName: 'Concurrent Lender',
    direction: 'pay',
    originalAmount: 10000,
    date: '2026-12-01'
  });

  const results = await Promise.allSettled([
    repository.recordDebtTransaction({ debtId: debt.id, amount: 6000, date: '2026-12-02' }),
    repository.recordDebtTransaction({ debtId: debt.id, amount: 6000, date: '2026-12-02' })
  ]);

  const fulfilled = results.filter(r => r.status === 'fulfilled');
  const rejected = results.filter(r => r.status === 'rejected');

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(repository.getExpenses().length, 1);
  assert.equal(repository.getDebtRepayments().length, 1);

  const resolved = resolveDebtsWithRepayments(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(resolved[0].totalPaid, 6000);
  assert.equal(resolved[0].remainingBalance, 4000);
});

test('Editing and deleting linked Expense or Income keeps Debt repayments and balances consistent', async () => {
  resetLocalWorkspace();

  await repository.addIncome({
    title: 'Cash Opening Balance',
    amount: 12000,
    source: 'Salary',
    date: '2026-12-01',
    paymentMethod: 'Cash'
  });

  const payDebt = await repository.addDebt({
    personName: 'Vikram',
    direction: 'pay',
    originalAmount: 10000,
    date: '2026-12-01'
  });
  const payTx = await repository.recordDebtTransaction({
    debtId: payDebt.id,
    amount: 3000,
    date: '2026-12-02'
  });

  // Update linked expense within limit
  await repository.updateExpense(payTx.expense!.id, { amount: 4000 });
  let resolvedPay = resolveDebtsWithRepayments(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(resolvedPay[0].totalPaid, 4000);
  assert.equal(resolvedPay[0].remainingBalance, 6000);

  // Reject editing linked expense above debt original amount
  await assert.rejects(
    () => repository.updateExpense(payTx.expense!.id, { amount: 11000 }),
    /exceed/i
  );
  // Reject changing category away from Debt or detaching debtRepaymentId
  await assert.rejects(
    () => repository.updateExpense(payTx.expense!.id, { category: 'Food & Dining' }),
    /must remain Debt/i
  );
  await assert.rejects(
    () => repository.updateExpense(payTx.expense!.id, { debtRepaymentId: undefined }),
    /attach or detach/i
  );
  assert.equal(repository.getExpenses()[0].amount, 4000);

  // Delete linked expense -> repayment removed & balance restored
  await repository.deleteExpense(payTx.expense!.id);
  resolvedPay = resolveDebtsWithRepayments(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(resolvedPay[0].totalPaid, 0);
  assert.equal(resolvedPay[0].remainingBalance, 10000);
  assert.equal(resolvedPay[0].status, 'Pending');

  // Same check for Receive -> Income link
  const recvDebt = await repository.addDebt({
    personName: 'Neha',
    direction: 'receive',
    originalAmount: 5000,
    date: '2026-12-01'
  });
  const recvTx = await repository.recordDebtTransaction({
    debtId: recvDebt.id,
    amount: 5000,
    date: '2026-12-02'
  });
  assert.equal(recvTx.debt.status, 'Paid');

  await repository.updateIncome(recvTx.income!.id, { amount: 2500 });
  await assert.rejects(
    () => repository.updateIncome(recvTx.income!.id, { source: 'Salary' }),
    /must remain Debt Collection/i
  );
  await assert.rejects(
    () => repository.updateIncome(recvTx.income!.id, { debtRepaymentId: undefined }),
    /attach or detach/i
  );
  let resolvedRecv = resolveDebtsWithRepayments(
    repository.getDebts().filter(d => d.id === recvDebt.id),
    repository.getDebtRepayments()
  );
  assert.equal(resolvedRecv[0].totalPaid, 2500);
  assert.equal(resolvedRecv[0].status, 'Partially Paid');

  await repository.deleteIncome(recvTx.income!.id);
  resolvedRecv = resolveDebtsWithRepayments(
    repository.getDebts().filter(d => d.id === recvDebt.id),
    repository.getDebtRepayments()
  );
  assert.equal(resolvedRecv[0].totalPaid, 0);
  assert.equal(resolvedRecv[0].status, 'Pending');
});

test('Edit guards, archive/unarchive rules, and cascade deleteDebt behave properly', async () => {
  resetLocalWorkspace();

  await repository.addIncome({
    title: 'Cash Opening Balance',
    amount: 5000,
    source: 'Salary',
    date: '2026-12-01',
    paymentMethod: 'Cash'
  });

  const debt = await repository.addDebt({
    personName: 'Suresh',
    direction: 'pay',
    originalAmount: 5000,
    date: '2026-12-01'
  });
  await repository.recordDebtTransaction({ debtId: debt.id, amount: 2000, date: '2026-12-02' });

  await assert.rejects(
    () => repository.updateDebt(debt.id, { originalAmount: 1500 }),
    /cannot be reduced below/i
  );
  await assert.rejects(
    () => repository.updateDebt(debt.id, { direction: 'receive' }),
    /cannot change direction/i
  );

  await repository.archiveDebt(debt.id);
  await assert.rejects(
    () => repository.recordDebtTransaction({ debtId: debt.id, amount: 1000, date: '2026-12-03' }),
    /archived debt/i
  );

  await repository.unarchiveDebt(debt.id);
  await repository.recordDebtTransaction({ debtId: debt.id, amount: 1000, date: '2026-12-03' });
  assert.equal(repository.getExpenses().length, 2);

  await repository.deleteDebt(debt.id);
  assert.equal(repository.getDebts().length, 0);
  assert.equal(repository.getDebtRepayments().length, 0);
  assert.equal(repository.getExpenses().length, 0);
});

test('Dashboard and Reports do not double-count debt principal into cash/income/expenses and preserve Debt category', async () => {
  resetLocalWorkspace();

  assert.ok(DEFAULT_USER_SETTINGS.customExpenseCategories.includes('Debt'));

  const payDebt = await repository.addDebt({
    personName: 'Vendor',
    direction: 'pay',
    originalAmount: 10000,
    date: '2026-12-01'
  });
  const recvDebt = await repository.addDebt({
    personName: 'Client',
    direction: 'receive',
    originalAmount: 8000,
    date: '2026-12-01'
  });

  // Before repayments/collections, financial cash totals remain 0
  let financial = calculateFinancialTotals(repository.getIncomes(), repository.getExpenses(), [], []);
  assert.equal(financial.totalIncome, 0);
  assert.equal(financial.totalExpenses, 0);
  assert.equal(financial.availableBalance, 0);

  // Collect 3000 and Repay 2000 -> cash totals reflect ONLY 3000 income & 2000 expense
  await repository.recordDebtTransaction({ debtId: recvDebt.id, amount: 3000, date: '2026-12-02' });
  await repository.recordDebtTransaction({ debtId: payDebt.id, amount: 2000, date: '2026-12-03' });

  financial = calculateFinancialTotals(repository.getIncomes(), repository.getExpenses(), [], []);
  assert.equal(financial.totalIncome, 3000);
  assert.equal(financial.totalExpenses, 2000);
  assert.equal(financial.availableBalance, 1000);

  const summary = calculateDebtSummary(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(summary.totalToReceive, 8000);
  assert.equal(summary.totalCollected, 3000);
  assert.equal(summary.outstandingReceivables, 5000);
  assert.equal(summary.totalToPay, 10000);
  assert.equal(summary.totalPaidOut, 2000);
  assert.equal(summary.outstandingPayables, 8000);

  const activity = buildDashboardRecentActivity({
    expenses: repository.getExpenses(),
    incomes: repository.getIncomes(),
    savingsTransactions: [],
    savingsGoals: [],
    goals: [],
    debts: repository.getDebts()
  }, 10);
  assert.ok(activity.some(a => a.type === 'debt_pay'));
  assert.ok(activity.some(a => a.type === 'debt_receive'));

  const pdfBlob = await generateXOSReportPDF({
    settings: DEFAULT_USER_SETTINGS,
    incomes: repository.getIncomes(),
    expenses: repository.getExpenses(),
    attendance: [],
    salaryPayouts: [],
    savingsGoals: [],
    savingsTransactions: [],
    goals: [],
    debts: repository.getDebts(),
    debtRepayments: repository.getDebtRepayments()
  });
  const pdfText = new TextDecoder('latin1').decode(new Uint8Array(await pdfBlob.arrayBuffer()));
  assert.match(pdfText, /Debt & Obligations/);
  assert.match(pdfText, /Client/);
  assert.match(pdfText, /Vendor/);
});

test('Mocked Supabase RLS isolation, atomic RPC concurrency, refresh re-hydration, and reset preservation', async () => {
  apiOptimization.invalidateCache();

  const db = {
    profiles: [
      { id: USER_A, display_name: 'User A', avatar_url: null },
      { id: USER_B, display_name: 'User B', avatar_url: null }
    ],
    user_settings: [
      {
        user_id: USER_A,
        currency_code: 'INR',
        date_format: 'YYYY-MM-DD',
        week_starts_on: 'monday',
        expense_categories: ['Food & Dining', 'Debt', 'CustomCat'],
        income_sources: ['Salary', 'Debt Collection'],
        dashboard_widgets: []
      },
      {
        user_id: USER_B,
        currency_code: 'USD',
        date_format: 'YYYY-MM-DD',
        week_starts_on: 'monday',
        expense_categories: ['Food & Dining', 'Debt'],
        income_sources: ['Salary'],
        dashboard_widgets: []
      }
    ],
    salary_configs: [],
    expenses: [] as Array<Record<string, any>>,
    incomes: [] as Array<Record<string, any>>,
    attendance_records: [],
    salary_payouts: [],
    goals: [],
    savings_goals: [],
    savings_transactions: [],
    notes: [],
    debts: [] as Array<Record<string, any>>,
    debt_repayments: [] as Array<Record<string, any>>
  };

  let currentAuthUser = USER_A;
  let seq = 1;
  const nextUuid = () => `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;
  let debtLockChain = Promise.resolve();

  const withMockPgLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = debtLockChain.then(fn, fn);
    debtLockChain = next.then(() => undefined, () => undefined);
    return next;
  };

  const buildQuery = (table: keyof typeof db) => {
    const filters: Array<{ col: string; val: any }> = [];
    let operation: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: any = null;

    const execute = async (expectSingle = false) => {
      const rows = db[table] as Array<Record<string, any>>;
      const matches = (row: Record<string, any>) => {
        if ('user_id' in row && row.user_id !== currentAuthUser) return false;
        return filters.every(f => row[f.col] === f.val);
      };

      if (operation === 'insert') {
        const items = Array.isArray(payload) ? payload : [payload];
        const inserted: any[] = [];
        for (const item of items) {
          if (item.user_id !== currentAuthUser) {
            return { data: null, error: { message: 'new row violates row-level security policy' } };
          }
          const created = { id: item.id || nextUuid(), created_at: new Date().toISOString(), ...item };
          rows.push(created);
          inserted.push(created);
        }
        return { data: expectSingle ? inserted[0] : inserted, error: null };
      }

      if (operation === 'update') {
        const updated: any[] = [];
        for (let i = 0; i < rows.length; i += 1) {
          if (!matches(rows[i])) continue;
          const nextRow = { ...rows[i], ...payload };

          // Trigger enforcement for linked expense/income amount updates
          if (table === 'expenses' && nextRow.debt_repayment_id && payload.amount !== undefined) {
            const rep = db.debt_repayments.find(r => r.id === nextRow.debt_repayment_id);
            const debt = rep ? db.debts.find(d => d.id === rep.debt_id) : null;
            if (rep && debt) {
              const otherPaid = db.debt_repayments
                .filter(r => r.debt_id === debt.id && r.id !== rep.id)
                .reduce((s, r) => s + Number(r.amount), 0);
              if (otherPaid + Number(payload.amount) > Number(debt.original_amount)) {
                return { data: null, error: { message: 'Repayment amount cannot exceed the remaining debt balance.' } };
              }
              rep.amount = Number(payload.amount);
              debt.status = deriveDebtStatus(debt.original_amount, otherPaid + rep.amount);
            }
          }

          if (table === 'expenses' && nextRow.debt_origin_id) {
            const debt = db.debts.find(d => d.id === nextRow.debt_origin_id);
            if (debt) {
              const paid = db.debt_repayments
                .filter(r => r.debt_id === debt.id)
                .reduce((s, r) => s + Number(r.amount), 0);
              if (payload.amount !== undefined && Number(payload.amount) < paid) {
                return { data: null, error: { message: 'Credit purchase amount cannot be reduced below the amount already repaid.' } };
              }
              if (payload.amount !== undefined) debt.original_amount = Number(payload.amount);
              if (payload.title !== undefined) debt.item_title = payload.title;
              if (payload.category !== undefined) debt.expense_category = payload.category;
              if (payload.expense_date !== undefined) debt.debt_date = payload.expense_date;
              debt.status = deriveDebtStatus(debt.original_amount, paid);
            }
          }

          if (table === 'incomes' && nextRow.debt_origin_id) {
            const debt = db.debts.find(d => d.id === nextRow.debt_origin_id);
            if (debt) {
              const paid = db.debt_repayments
                .filter(r => r.debt_id === debt.id)
                .reduce((s, r) => s + Number(r.amount), 0);
              if (payload.amount !== undefined && Number(payload.amount) < paid) {
                return { data: null, error: { message: 'Borrowed cash amount cannot be reduced below the amount already repaid.' } };
              }
              if (payload.amount !== undefined) debt.original_amount = Number(payload.amount);
              if (payload.income_date !== undefined) debt.debt_date = payload.income_date;
              debt.status = deriveDebtStatus(debt.original_amount, paid);
            }
          }

          if (table === 'debts' && nextRow.debt_type === 'cash_borrowed' && nextRow.origin_income_id) {
            const inc = db.incomes.find(incRow => incRow.id === nextRow.origin_income_id);
            if (inc) {
              if (payload.original_amount !== undefined) inc.amount = Number(payload.original_amount);
              if (payload.person_name !== undefined) inc.title = `Debt Borrowed: ${payload.person_name}`;
              if (payload.debt_date !== undefined) inc.income_date = payload.debt_date;
              if (payload.notes !== undefined) inc.notes = payload.notes;
            }
          }

          if (table === 'debts' && nextRow.debt_type === 'credit_purchase' && nextRow.origin_expense_id) {
            const exp = db.expenses.find(expRow => expRow.id === nextRow.origin_expense_id);
            if (exp) {
              if (payload.original_amount !== undefined) exp.amount = Number(payload.original_amount);
              if (payload.item_title !== undefined) exp.title = payload.item_title;
              if (payload.expense_category !== undefined) exp.category = payload.expense_category;
              if (payload.debt_date !== undefined) exp.expense_date = payload.debt_date;
              if (payload.notes !== undefined) exp.notes = payload.notes;
            }
          }

          rows[i] = nextRow;
          updated.push(nextRow);
        }
        if (expectSingle && updated.length === 0) {
          return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned' } };
        }
        return { data: expectSingle ? updated[0] : updated, error: null };
      }

      if (operation === 'delete') {
        const victims = rows.filter(matches);
        for (const v of victims) {
          if (table === 'expenses' && v.debt_repayment_id) {
            const rep = db.debt_repayments.find(r => r.id === v.debt_repayment_id);
            db.debt_repayments = db.debt_repayments.filter(r => r.id !== v.debt_repayment_id);
            if (rep) {
              const debt = db.debts.find(d => d.id === rep.debt_id);
              if (debt) {
                const paid = db.debt_repayments
                  .filter(r => r.debt_id === debt.id)
                  .reduce((s, r) => s + Number(r.amount), 0);
                debt.status = deriveDebtStatus(debt.original_amount, paid);
              }
            }
          }
          if (table === 'expenses' && v.debt_origin_id) {
            db.debt_repayments = db.debt_repayments.filter(r => r.debt_id !== v.debt_origin_id);
            db.debts = db.debts.filter(d => d.id !== v.debt_origin_id);
          }
          if (table === 'incomes' && v.debt_origin_id) {
            db.debt_repayments = db.debt_repayments.filter(r => r.debt_id !== v.debt_origin_id);
            db.debts = db.debts.filter(d => d.id !== v.debt_origin_id);
          }
        }
        (db[table] as Array<Record<string, any>>) = rows.filter(r => !matches(r));
        return { data: victims, error: null };
      }

      const selected = rows.filter(matches);
      if (expectSingle) {
        if (selected.length === 0) {
          return { data: null, error: { message: 'No rows found' } };
        }
        return { data: selected[0], error: null };
      }
      return { data: selected, error: null };
    };

    const builder: any = {
      select() { return builder; },
      insert(data: any) { operation = 'insert'; payload = data; return builder; },
      update(data: any) { operation = 'update'; payload = data; return builder; },
      delete() { operation = 'delete'; return builder; },
      eq(col: string, val: any) { filters.push({ col, val }); return builder; },
      gte() { return builder; },
      lte() { return builder; },
      order() { return builder; },
      limit() { return builder; },
      single() { return execute(true); },
      maybeSingle() { return execute(true); },
      then(resolve: any, reject: any) {
        return execute(false).then(resolve, reject);
      }
    };
    return builder;
  };

  const mockSupabase = {
    auth: {
      getSession: async () => ({
        data: {
          session: {
            user: { id: currentAuthUser, email: `${currentAuthUser}@test.local` }
          }
        },
        error: null
      })
    },
    from: (table: keyof typeof db) => buildQuery(table),
    rpc: async (fn: string, args: Record<string, any> = {}) => {
      if (fn === 'xos_create_debt_with_accounting') {
        const debtId = nextUuid();
        const dType = args.p_debt_type || 'legacy';
        let incRow: any = null;
        let expRow: any = null;

        if (args.p_direction === 'pay' && dType === 'cash_borrowed') {
          incRow = {
            id: nextUuid(),
            user_id: currentAuthUser,
            title: `Debt Borrowed: ${args.p_person_name}`,
            amount: args.p_original_amount,
            source: 'Debt Borrowed',
            income_date: args.p_debt_date,
            income_time: '12:00:00',
            notes: args.p_notes || `Cash borrowed from ${args.p_person_name}`,
            debt_origin_id: debtId,
            created_at: new Date().toISOString()
          };
          db.incomes.push(incRow);
        } else if (args.p_direction === 'receive' && dType === 'money_lent') {
          expRow = {
            id: nextUuid(),
            user_id: currentAuthUser,
            title: `Money Lent: ${args.p_person_name}`,
            amount: args.p_original_amount,
            category: 'Debt',
            expense_date: args.p_debt_date,
            expense_time: '12:00:00',
            payment_method: args.p_payment_method || 'Cash',
            notes: args.p_notes || `Money lent to ${args.p_person_name}`,
            debt_origin_id: debtId,
            created_at: new Date().toISOString()
          };
          db.expenses.push(expRow);
        } else if (args.p_direction === 'pay' && dType === 'credit_purchase') {
          expRow = {
            id: nextUuid(),
            user_id: currentAuthUser,
            title: args.p_item_title || `Credit Purchase: ${args.p_person_name}`,
            amount: args.p_original_amount,
            category: args.p_expense_category || 'Other',
            expense_date: args.p_debt_date,
            expense_time: '12:00:00',
            payment_method: args.p_payment_method || 'Credit Card',
            notes: args.p_notes || `Credit purchase from ${args.p_person_name}`,
            debt_origin_id: debtId,
            created_at: new Date().toISOString()
          };
          db.expenses.push(expRow);
        }

        const debtRow = {
          id: debtId,
          user_id: currentAuthUser,
          person_name: args.p_person_name,
          direction: args.p_direction,
          debt_type: dType,
          item_title:
            dType === 'item_debt'
              ? args.p_item_title
              : dType === 'credit_purchase'
                ? (args.p_item_title || `Credit Purchase: ${args.p_person_name}`)
                : null,
          expense_category:
            dType === 'item_debt' || dType === 'credit_purchase'
              ? (args.p_expense_category || 'Other')
              : null,
          origin_income_id: incRow?.id || null,
          origin_expense_id: expRow?.id || null,
          original_amount: args.p_original_amount,
          debt_date: args.p_debt_date,
          due_date: args.p_due_date || null,
          notes: args.p_notes || '',
          status: 'Pending',
          is_archived: false,
          created_at: new Date().toISOString()
        };
        db.debts.push(debtRow);

        return {
          data: { debt: debtRow, income: incRow, expense: expRow },
          error: null
        };
      }

      if (fn === 'xos_record_debt_transaction') {
        return withMockPgLock(async () => {
          await new Promise(r => setTimeout(r, 15));
          const debt = db.debts.find(d => d.id === args.p_debt_id && d.user_id === currentAuthUser);
          if (!debt) {
            return { data: null, error: { message: 'Debt record not found.' } };
          }
          if (debt.is_archived) {
            return { data: null, error: { message: 'Cannot record a transaction on an archived debt.' } };
          }
          const existingReplay = db.debt_repayments.find(
            r => r.user_id === currentAuthUser && r.debt_id === debt.id && r.idempotency_key === args.p_idempotency_key
          );
          if (existingReplay) {
            return {
              data: {
                debt,
                repayment: existingReplay,
                expense: db.expenses.find(e => e.id === existingReplay.linked_expense_id) || null,
                income: db.incomes.find(i => i.id === existingReplay.linked_income_id) || null,
                idempotent_replay: true
              },
              error: null
            };
          }
          const alreadyPaid = db.debt_repayments
            .filter(r => r.debt_id === debt.id)
            .reduce((s, r) => s + Number(r.amount), 0);
          if (alreadyPaid + Number(args.p_amount) > Number(debt.original_amount)) {
            return {
              data: null,
              error: { message: 'Repayment amount cannot exceed the remaining debt balance.' }
            };
          }
          const repId = nextUuid();
          let expRow: any = null;
          let incRow: any = null;
          const debtType = debt.debt_type || 'legacy';
          if (debtType === 'item_debt') {
            // Item debts stay strictly in the Debt module
          } else if (debt.direction === 'pay') {
            if (debtType === 'legacy' || debtType === 'cash_borrowed') {
              expRow = {
                id: nextUuid(),
                user_id: currentAuthUser,
                title: `Debt Repayment: ${debt.person_name}`,
                amount: args.p_amount,
                category: 'Debt',
                expense_date: args.p_transaction_date,
                expense_time: args.p_transaction_time || '12:00:00',
                payment_method: args.p_payment_method || 'Cash',
                notes: args.p_notes || '',
                debt_repayment_id: repId,
                created_at: new Date().toISOString()
              };
              db.expenses.push(expRow);
            }
          } else {
            incRow = {
              id: nextUuid(),
              user_id: currentAuthUser,
              title: `Debt Collection: ${debt.person_name}`,
              amount: args.p_amount,
              source: 'Debt Collection',
              income_date: args.p_transaction_date,
              income_time: args.p_transaction_time || '12:00:00',
              notes: args.p_notes || '',
              debt_repayment_id: repId,
              created_at: new Date().toISOString()
            };
            db.incomes.push(incRow);
          }
          const repRow = {
            id: repId,
            debt_id: debt.id,
            user_id: currentAuthUser,
            amount: args.p_amount,
            repayment_date: args.p_transaction_date,
            payment_method: args.p_payment_method || 'Cash',
            notes: args.p_notes || '',
            linked_expense_id: expRow?.id || null,
            linked_income_id: incRow?.id || null,
            idempotency_key: args.p_idempotency_key,
            created_at: new Date().toISOString()
          };
          db.debt_repayments.push(repRow);
          debt.status = deriveDebtStatus(debt.original_amount, alreadyPaid + Number(args.p_amount));
          return {
            data: { debt, repayment: repRow, expense: expRow, income: incRow, idempotent_replay: false },
            error: null
          };
        });
      }

      if (fn === 'xos_delete_debt_transaction') {
        const rep = db.debt_repayments.find(r => r.id === args.p_repayment_id && r.user_id === currentAuthUser);
        if (!rep) return { data: null, error: { message: 'Debt transaction not found.' } };
        db.debt_repayments = db.debt_repayments.filter(r => r.id !== rep.id);
        if (rep.linked_expense_id) {
          db.expenses = db.expenses.filter(e => e.id !== rep.linked_expense_id);
        }
        if (rep.linked_income_id) {
          db.incomes = db.incomes.filter(i => i.id !== rep.linked_income_id);
        }
        const debt = db.debts.find(d => d.id === rep.debt_id)!;
        const paid = db.debt_repayments.filter(r => r.debt_id === debt.id).reduce((s, r) => s + Number(r.amount), 0);
        debt.status = deriveDebtStatus(debt.original_amount, paid);
        return {
          data: {
            deleted_repayment_id: rep.id,
            deleted_expense_id: rep.linked_expense_id,
            deleted_income_id: rep.linked_income_id,
            debt
          },
          error: null
        };
      }

      if (fn === 'xos_delete_debt') {
        const debt = db.debts.find(d => d.id === args.p_debt_id && d.user_id === currentAuthUser);
        if (!debt) return { data: null, error: { message: 'Debt record not found.' } };
        const reps = db.debt_repayments.filter(r => r.debt_id === debt.id);
        const expIds = new Set(reps.map(r => r.linked_expense_id).filter(Boolean));
        if (debt.origin_expense_id) expIds.add(debt.origin_expense_id);
        const incIds = new Set(reps.map(r => r.linked_income_id).filter(Boolean));
        if (debt.origin_income_id) incIds.add(debt.origin_income_id);
        db.debt_repayments = db.debt_repayments.filter(r => r.debt_id !== debt.id);
        db.expenses = db.expenses.filter(e => !expIds.has(e.id));
        db.incomes = db.incomes.filter(i => !incIds.has(i.id));
        db.debts = db.debts.filter(d => d.id !== debt.id);
        return { data: { success: true }, error: null };
      }

      if (fn === 'xos_reset_user_data') {
        db.debt_repayments = db.debt_repayments.filter(r => r.user_id !== currentAuthUser);
        db.debts = db.debts.filter(d => d.user_id !== currentAuthUser);
        db.expenses = db.expenses.filter(e => e.user_id !== currentAuthUser);
        db.incomes = db.incomes.filter(i => i.user_id !== currentAuthUser);
        return { data: { success: true }, error: null };
      }

      return { data: null, error: { message: `Unknown RPC ${fn}` } };
    }
  };

  configureRepositoryBackendForTests(mockSupabase as unknown as SupabaseClient, true);

  repository.setActiveUserId(USER_A);
  db.incomes.push({
    id: nextUuid(),
    user_id: USER_A,
    title: 'Opening Cash Balance',
    amount: 10000,
    source: 'Salary',
    income_date: '2026-12-01',
    income_time: '09:00:00',
    payment_method: 'Cash',
    notes: '',
    created_at: new Date().toISOString()
  });
  await repository.fetchAllUserData(USER_A);
  const debtA = await repository.addDebt({
    personName: 'Supabase Lender',
    direction: 'pay',
    originalAmount: 10000,
    date: '2026-12-01'
  });

  // Concurrent Supabase RPC test
  const rpcRace = await Promise.allSettled([
    repository.recordDebtTransaction({ debtId: debtA.id, amount: 6000, date: '2026-12-02', idempotencyKey: 'race-1' }),
    repository.recordDebtTransaction({ debtId: debtA.id, amount: 6000, date: '2026-12-02', idempotencyKey: 'race-2' })
  ]);
  assert.equal(rpcRace.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(rpcRace.filter(r => r.status === 'rejected').length, 1);

  // Simulate browser refresh: clear in-memory cache and re-fetch from Supabase
  repository.saveDebts([]);
  repository.saveDebtRepayments([]);
  repository.saveExpenses([]);
  await repository.fetchAllUserData(USER_A);
  assert.equal(repository.getDebts().length, 1);
  assert.equal(repository.getDebtRepayments().length, 1);
  assert.equal(repository.getExpenses().length, 1);
  assert.equal(repository.getExpenses()[0].category, 'Debt');

  // Switch to User B -> User B cannot see or mutate User A's debt
  currentAuthUser = USER_B;
  repository.setActiveUserId(USER_B);
  await repository.fetchAllUserData(USER_B);
  assert.equal(repository.getDebts().length, 0);
  const userBDebt = await repository.addDebt({
    personName: 'User B Borrow',
    direction: 'receive',
    originalAmount: 2000,
    date: '2026-12-01'
  });
  await assert.rejects(
    () =>
      mockSupabase.rpc('xos_record_debt_transaction', {
        p_debt_id: debtA.id,
        p_amount: 500,
        p_transaction_date: '2026-12-02',
        p_idempotency_key: 'cross-user'
      }).then((res) => {
        if (res.error) throw new Error(res.error.message);
      }),
    /not found/i
  );

  // Switch back to User A and reset User A data -> User B's debt stays intact
  currentAuthUser = USER_A;
  repository.setActiveUserId(USER_A);
  await repository.fetchAllUserData(USER_A);
  await repository.resetUserData();
  assert.equal(repository.getDebts().length, 0);
  assert.equal(repository.getDebtRepayments().length, 0);
  assert.equal(db.debts.length, 1);
  assert.equal(db.debts[0].id, userBDebt.id);
});

test('Rejects NaN, Infinity, and sub-cent (<0.01) amounts on debts, transactions, and linked entries', async () => {
  resetLocalWorkspace();

  for (const badAmount of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -5, 0.001]) {
    await assert.rejects(
      () =>
        repository.addDebt({
          personName: 'Bad Amount',
          direction: 'pay',
          originalAmount: badAmount,
          date: '2026-12-01'
        }),
      /greater than zero/i
    );
  }

  const debt = await repository.addDebt({
    personName: 'Valid Lender',
    direction: 'pay',
    originalAmount: 500,
    date: '2026-12-01'
  });

  for (const badAmount of [Number.NaN, Number.POSITIVE_INFINITY, 0, 0.001]) {
    await assert.rejects(
      () =>
        repository.recordDebtTransaction({
          debtId: debt.id,
          amount: badAmount,
          date: '2026-12-02'
        }),
      /greater than zero/i
    );
  }
});

test('Cash Borrowed example: Borrow Rs.300 from Father -> +300 Income & Available Money, repayments create Debt Expenses without double-counting', async () => {
  resetLocalWorkspace();

  const borrowed = await repository.addDebt({
    personName: 'Father',
    direction: 'pay',
    debtType: 'cash_borrowed',
    originalAmount: 300,
    date: '2026-12-08',
    notes: 'Emergency cash'
  });

  assert.equal(borrowed.debtType, 'cash_borrowed');
  assert.ok(borrowed.originIncomeId);
  assert.equal(repository.getIncomes().length, 1);
  assert.equal(repository.getExpenses().length, 0);
  assert.equal(repository.getIncomes()[0].source, 'Debt Borrowed');
  assert.equal(repository.getIncomes()[0].amount, 300);
  assert.equal(repository.getIncomes()[0].debtOriginId, borrowed.id);

  let totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  assert.equal(totals.totalIncome, 300);
  assert.equal(totals.totalExpenses, 0);
  assert.equal(totals.availableBalance, 300);
  assert.equal(totals.totalOutflow, 0);

  let debtSummary = calculateDebtSummary(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(debtSummary.outstandingPayables, 300);

  // Partial repayment ₹100 -> reduces debt to 200 and available money to 200, creates 1 linked 'Debt' expense (no double-count in debtRepaymentOutflow)
  const rep1 = await repository.recordDebtTransaction({
    debtId: borrowed.id,
    amount: 100,
    date: '2026-12-09',
    paymentMethod: 'Cash',
    idempotencyKey: 'cash-borrow-rep-1'
  });
  assert.ok(rep1.expense);
  assert.equal(rep1.expense.category, 'Debt');
  assert.equal(rep1.expense.amount, 100);
  assert.equal(rep1.expense.debtRepaymentId, rep1.repayment.id);
  assert.equal(rep1.income, undefined);
  assert.equal(rep1.debt.status, 'Partially Paid');
  assert.equal(repository.getExpenses().length, 1);
  assert.equal(repository.getIncomes().length, 1);

  totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  assert.equal(totals.totalIncome, 300);
  assert.equal(totals.totalExpenses, 100);
  assert.equal(totals.cashExpenses, 100);
  assert.equal(totals.debtRepaymentOutflow, 0);
  assert.equal(totals.totalOutflow, 100);
  assert.equal(totals.availableBalance, 200);

  // Full remaining repayment ₹200 -> Debt Paid, Available Balance = 0
  const rep2 = await repository.recordDebtTransaction({
    debtId: borrowed.id,
    amount: 200,
    date: '2026-12-10',
    paymentMethod: 'Cash',
    idempotencyKey: 'cash-borrow-rep-2'
  });
  assert.equal(rep2.debt.status, 'Paid');
  assert.ok(rep2.expense);
  assert.equal(repository.getExpenses().length, 2);
  assert.equal(repository.getIncomes().length, 1);

  totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  assert.equal(totals.totalIncome, 300);
  assert.equal(totals.totalExpenses, 300);
  assert.equal(totals.cashExpenses, 300);
  assert.equal(totals.debtRepaymentOutflow, 0);
  assert.equal(totals.totalOutflow, 300);
  assert.equal(totals.availableBalance, 0);

  debtSummary = calculateDebtSummary(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(debtSummary.outstandingPayables, 0);

  // Guard: cannot detach or change source on Cash Borrowed origin income, updating amount syncs Debt
  await assert.rejects(
    () => repository.updateIncome(borrowed.originIncomeId!, { source: 'Salary' }),
    /must remain Debt Borrowed/i
  );
  await repository.updateIncome(borrowed.originIncomeId!, { amount: 350 });
  const resolvedAfterEdit = resolveDebtsWithRepayments(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(resolvedAfterEdit[0].originalAmount, 350);
  assert.equal(resolvedAfterEdit[0].remainingBalance, 50);

  // Deleting Cash Borrowed debt removes origin Income & repayments
  await repository.deleteDebt(borrowed.id);
  assert.equal(repository.getDebts().length, 0);
  assert.equal(repository.getIncomes().length, 0);
  assert.equal(repository.getDebtRepayments().length, 0);
});

test('Credit Purchase example: Buy T-shirt ₹200 on credit -> Expense Summary Shopping +200, Available Money unchanged until repaid', async () => {
  resetLocalWorkspace();

  await repository.addIncome({
    title: 'Salary',
    amount: 1000,
    source: 'Salary',
    date: '2026-12-01',
    paymentMethod: 'Bank Transfer'
  });

  const creditDebt = await repository.addDebt({
    personName: 'Campus Store',
    direction: 'pay',
    debtType: 'credit_purchase',
    itemTitle: 'T-shirt',
    expenseCategory: 'Shopping',
    paymentMethod: 'Credit Card',
    originalAmount: 200,
    date: '2026-12-08',
    notes: 'Bought on credit'
  });

  assert.equal(creditDebt.debtType, 'credit_purchase');
  assert.equal(creditDebt.itemTitle, 'T-shirt');
  assert.equal(creditDebt.expenseCategory, 'Shopping');
  assert.ok(creditDebt.originExpenseId);
  assert.equal(repository.getExpenses().length, 1);
  assert.equal(repository.getExpenses()[0].title, 'T-shirt');
  assert.equal(repository.getExpenses()[0].category, 'Shopping');
  assert.equal(repository.getExpenses()[0].amount, 200);
  assert.equal(repository.getExpenses()[0].debtOriginId, creditDebt.id);
  assert.equal(repository.getIncomes().length, 1); // Only Salary, no debt income

  // Immediately after credit purchase: Income = 1000, Expenses = 200 (Shopping), Available Money = 1000
  let totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  assert.equal(totals.totalIncome, 1000);
  assert.equal(totals.totalExpenses, 200);
  assert.equal(totals.creditPurchaseExpenses, 200);
  assert.equal(totals.cashExpenses, 0);
  assert.equal(totals.debtRepaymentOutflow, 0);
  assert.equal(totals.availableBalance, 1000);

  let debtSummary = calculateDebtSummary(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(debtSummary.outstandingPayables, 200);

  // Partial repayment ₹50 -> Debt = 150, Expenses stay 200 (no duplicate), Available Money = 950
  const rep1 = await repository.recordDebtTransaction({
    debtId: creditDebt.id,
    amount: 50,
    date: '2026-12-09',
    paymentMethod: 'Debit Card',
    idempotencyKey: 'credit-rep-1'
  });
  assert.equal(rep1.expense, undefined);
  assert.equal(rep1.debt.status, 'Partially Paid');
  assert.equal(repository.getExpenses().length, 1);

  totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  assert.equal(totals.totalIncome, 1000);
  assert.equal(totals.totalExpenses, 200);
  assert.equal(totals.debtRepaymentOutflow, 50);
  assert.equal(totals.totalOutflow, 50);
  assert.equal(totals.availableBalance, 950);

  // Full remaining repayment ₹150 -> Debt Paid, Expenses still 200, Available Money = 800
  const rep2 = await repository.recordDebtTransaction({
    debtId: creditDebt.id,
    amount: 150,
    date: '2026-12-10',
    paymentMethod: 'Bank Transfer',
    idempotencyKey: 'credit-rep-2'
  });
  assert.equal(rep2.debt.status, 'Paid');
  assert.equal(repository.getExpenses().length, 1);

  totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  assert.equal(totals.totalIncome, 1000);
  assert.equal(totals.totalExpenses, 200);
  assert.equal(totals.debtRepaymentOutflow, 200);
  assert.equal(totals.totalOutflow, 200);
  assert.equal(totals.availableBalance, 800);

  debtSummary = calculateDebtSummary(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(debtSummary.outstandingPayables, 0);

  // Updating origin Expense syncs back to Debt; category change away from Debt stays valid
  await repository.updateExpense(creditDebt.originExpenseId!, {
    title: 'Graphic T-shirt',
    category: 'Lifestyle',
    amount: 250
  });
  const updatedResolved = resolveDebtsWithRepayments(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(updatedResolved[0].debt.itemTitle, 'Graphic T-shirt');
  assert.equal(updatedResolved[0].debt.expenseCategory, 'Lifestyle');
  assert.equal(updatedResolved[0].originalAmount, 250);
  assert.equal(updatedResolved[0].remainingBalance, 50);

  // Deleting origin Expense removes Credit Purchase Debt & repayments cleanly
  await repository.deleteExpense(creditDebt.originExpenseId!);
  assert.equal(repository.getDebts().length, 0);
  assert.equal(repository.getExpenses().length, 0);
  assert.equal(repository.getDebtRepayments().length, 0);
});

test('Mocked Supabase RPCs persist Cash Borrowed and Credit Purchase across refresh without duplicate repayment rows', async () => {
  apiOptimization.invalidateCache();

  const db = {
    profiles: [{ id: USER_A, display_name: 'Tester', avatar_url: null }],
    user_settings: [
      {
        user_id: USER_A,
        currency_code: 'INR',
        date_format: 'YYYY-MM-DD',
        week_starts_on: 'monday',
        expense_categories: ['Shopping', 'Debt', 'Other'],
        income_sources: ['Salary', 'Debt Collection'],
        dashboard_widgets: []
      }
    ],
    salary_configs: [],
    expenses: [] as Array<Record<string, any>>,
    incomes: [] as Array<Record<string, any>>,
    attendance_records: [],
    salary_payouts: [],
    goals: [],
    savings_goals: [],
    savings_transactions: [],
    notes: [],
    debts: [] as Array<Record<string, any>>,
    debt_repayments: [] as Array<Record<string, any>>
  };

  let seq = 1;
  const nextUuid = () => `10000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;

  const mockSupabase = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: USER_A, email: `${USER_A}@test.local` } } },
        error: null
      })
    },
    from: (table: keyof typeof db) => {
      const filters: Array<{ col: string; val: any }> = [];
      let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
      let payload: any = null;
      const run = async (single = false) => {
        const rows = db[table] as Array<Record<string, any>>;
        const match = (r: Record<string, any>) =>
          (!('user_id' in r) || r.user_id === USER_A) && filters.every(f => r[f.col] === f.val);
        if (op === 'update') {
          const out: any[] = [];
          for (let i = 0; i < rows.length; i++) {
            if (!match(rows[i])) continue;
            rows[i] = { ...rows[i], ...payload };
            out.push(rows[i]);
          }
          return { data: single ? out[0] : out, error: null };
        }
        const selected = rows.filter(match);
        return { data: single ? selected[0] : selected, error: null };
      };
      const b: any = {
        select: () => b,
        insert: (d: any) => { op = 'insert'; payload = d; return b; },
        update: (d: any) => { op = 'update'; payload = d; return b; },
        delete: () => { op = 'delete'; return b; },
        eq: (col: string, val: any) => { filters.push({ col, val }); return b; },
        gte: () => b,
        lte: () => b,
        order: () => b,
        limit: () => b,
        single: () => run(true),
        maybeSingle: () => run(true),
        then: (res: any, rej: any) => run(false).then(res, rej)
      };
      return b;
    },
    rpc: async (fn: string, args: Record<string, any> = {}) => {
      if (fn === 'xos_create_debt_with_accounting') {
        const debtId = nextUuid();
        let inc: any = null;
        let exp: any = null;
        if (args.p_debt_type === 'cash_borrowed') {
          inc = {
            id: nextUuid(),
            user_id: USER_A,
            title: `Debt Borrowed: ${args.p_person_name}`,
            amount: args.p_original_amount,
            source: 'Debt Borrowed',
            income_date: args.p_debt_date,
            income_time: '12:00:00',
            notes: args.p_notes || '',
            debt_origin_id: debtId,
            created_at: new Date().toISOString()
          };
          db.incomes.push(inc);
        } else if (args.p_debt_type === 'credit_purchase') {
          exp = {
            id: nextUuid(),
            user_id: USER_A,
            title: args.p_item_title,
            amount: args.p_original_amount,
            category: args.p_expense_category,
            expense_date: args.p_debt_date,
            expense_time: '12:00:00',
            payment_method: args.p_payment_method || 'Credit Card',
            notes: args.p_notes || '',
            debt_origin_id: debtId,
            created_at: new Date().toISOString()
          };
          db.expenses.push(exp);
        }
        const debt = {
          id: debtId,
          user_id: USER_A,
          person_name: args.p_person_name,
          direction: args.p_direction,
          debt_type: args.p_debt_type,
          item_title: args.p_item_title || null,
          expense_category: args.p_expense_category || null,
          origin_income_id: inc?.id || null,
          origin_expense_id: exp?.id || null,
          original_amount: args.p_original_amount,
          debt_date: args.p_debt_date,
          due_date: args.p_due_date || null,
          notes: args.p_notes || '',
          status: 'Pending',
          is_archived: false,
          created_at: new Date().toISOString()
        };
        db.debts.push(debt);
        return { data: { debt, income: inc, expense: exp }, error: null };
      }
      if (fn === 'xos_record_debt_transaction') {
        const debt = db.debts.find(d => d.id === args.p_debt_id)!;
        const paid = db.debt_repayments.filter(r => r.debt_id === debt.id).reduce((s, r) => s + Number(r.amount), 0);
        const repId = nextUuid();
        let exp: any = null;
        let inc: any = null;
        if (debt.debt_type === 'item_debt') {
          // Strict Debt-only module
        } else if (debt.direction === 'pay') {
          if (debt.debt_type === 'cash_borrowed' || debt.debt_type === 'legacy') {
            exp = {
              id: nextUuid(),
              user_id: USER_A,
              title: `Debt Repayment: ${debt.person_name}`,
              amount: args.p_amount,
              category: 'Debt',
              expense_date: args.p_transaction_date,
              expense_time: args.p_transaction_time || '12:00:00',
              payment_method: args.p_payment_method || 'Cash',
              notes: args.p_notes || '',
              debt_repayment_id: repId,
              created_at: new Date().toISOString()
            };
            db.expenses.push(exp);
          }
        } else {
          inc = {
            id: nextUuid(),
            user_id: USER_A,
            title: `Debt Collection: ${debt.person_name}`,
            amount: args.p_amount,
            source: 'Debt Collection',
            income_date: args.p_transaction_date,
            income_time: args.p_transaction_time || '12:00:00',
            notes: args.p_notes || '',
            debt_repayment_id: repId,
            created_at: new Date().toISOString()
          };
          db.incomes.push(inc);
        }
        const rep = {
          id: repId,
          debt_id: debt.id,
          user_id: USER_A,
          amount: args.p_amount,
          transaction_date: args.p_transaction_date,
          payment_method: args.p_payment_method || 'Cash',
          notes: args.p_notes || '',
          linked_expense_id: exp?.id || null,
          linked_income_id: inc?.id || null,
          idempotency_key: args.p_idempotency_key,
          created_at: new Date().toISOString()
        };
        db.debt_repayments.push(rep);
        debt.status = deriveDebtStatus(debt.original_amount, paid + Number(args.p_amount));
        return { data: { debt, repayment: rep, expense: exp, income: inc, idempotent_replay: false }, error: null };
      }
      return { data: null, error: { message: `Unknown RPC ${fn}` } };
    }
  };

  configureRepositoryBackendForTests(mockSupabase as unknown as SupabaseClient, true);
  repository.setActiveUserId(USER_A);
  db.incomes.push({
    id: nextUuid(),
    user_id: USER_A,
    title: 'Opening Bank Balance',
    amount: 200,
    source: 'Salary',
    income_date: '2026-12-01',
    income_time: '09:00:00',
    payment_method: 'Bank Transfer',
    notes: '',
    created_at: new Date().toISOString()
  });
  await repository.fetchAllUserData(USER_A);

  const cashDebt = await repository.addDebt({
    personName: 'Father',
    direction: 'pay',
    debtType: 'cash_borrowed',
    originalAmount: 300,
    date: '2026-12-08'
  });
  const creditDebt = await repository.addDebt({
    personName: 'Apparel Shop',
    direction: 'pay',
    debtType: 'credit_purchase',
    itemTitle: 'T-shirt',
    expenseCategory: 'Shopping',
    originalAmount: 200,
    date: '2026-12-08'
  });

  await repository.recordDebtTransaction({
    debtId: cashDebt.id,
    amount: 300,
    date: '2026-12-09',
    paymentMethod: 'Cash',
    idempotencyKey: 'rpc-cash-1'
  });
  await repository.recordDebtTransaction({
    debtId: creditDebt.id,
    amount: 200,
    date: '2026-12-09',
    paymentMethod: 'Bank Transfer',
    idempotencyKey: 'rpc-credit-1'
  });

  // Re-hydrate from Supabase
  repository.saveDebts([]);
  repository.saveDebtRepayments([]);
  repository.saveIncomes([]);
  repository.saveExpenses([]);
  await repository.fetchAllUserData(USER_A);

  assert.equal(repository.getDebts().length, 2);
  assert.equal(repository.getIncomes().length, 2);
  assert.equal(repository.getExpenses().length, 2); // Shopping origin (200) + Debt repayment (300)
  assert.equal(repository.getIncomes().find(i => i.source === 'Debt Borrowed')?.source, 'Debt Borrowed');

  const totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  assert.equal(totals.totalIncome, 500);
  assert.equal(totals.totalExpenses, 500);
  assert.equal(totals.cashExpenses, 300);
  assert.equal(totals.creditPurchaseExpenses, 200);
  assert.equal(totals.debtRepaymentOutflow, 200);
  assert.equal(totals.availableBalance, 0); // 200 bank + 300 borrowed - 300 cash repaid - 200 bank repaid
});

test('SQL hardening: 20261208 migration & verification script enforce idempotency, lock ordering, non-clobbering backfill, and safe delete ordering', () => {
  const migrationPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261208_debt_types_accounting.sql'
  );
  const v2Sql = fs.readFileSync(migrationPath, 'utf8');

  assert.match(v2Sql, /ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL/);
  assert.match(v2Sql, /idx_debts_idempotency/);
  assert.match(v2Sql, /idx_debts_origin_income_unique/);
  assert.match(v2Sql, /idx_debts_origin_expense_unique/);
  assert.match(v2Sql, /chk_debts_origin_links_exclusive/);
  assert.match(v2Sql, /app\.ovelis_debt_migration/);
  assert.match(v2Sql, /DROP FUNCTION IF EXISTS public\.xos_create_debt_with_accounting\(\s*TEXT,\s*TEXT,\s*TEXT,\s*NUMERIC,\s*DATE,\s*DATE,\s*TEXT,\s*TEXT,\s*TEXT,\s*TEXT\s*\)/);
  assert.match(v2Sql, /p_idempotency_key TEXT DEFAULT NULL/);
  assert.match(v2Sql, /pg_advisory_xact_lock/);
  assert.match(v2Sql, /'idempotent_replay'/);
  assert.match(v2Sql, /CREATE OR REPLACE FUNCTION public\.xos_cleanup_debt_after_delete\(\)/);
  assert.match(v2Sql, /trg_xos_cleanup_debt_after_delete/);
  assert.match(v2Sql, /app\.ovelis_deleting_debt_id/);
  assert.match(
    v2Sql,
    /SELECT \* INTO v_debt\s+FROM public\.debts\s+WHERE id = v_debt_id AND user_id = v_uid\s+FOR UPDATE;[\s\S]*SELECT \* INTO v_rep\s+FROM public\.debt_repayments\s+WHERE id = p_repayment_id AND user_id = v_uid\s+FOR UPDATE;/
  );
  assert.match(v2Sql, /REVOKE ALL ON FUNCTION public\.xos_cleanup_debt_after_delete\(\) FROM PUBLIC, anon, authenticated/);
  assert.match(v2Sql, /REVOKE ALL ON FUNCTION public\.xos_sync_debt_to_origin_ledger\(\) FROM PUBLIC, anon, authenticated/);

  const verifyPath = path.resolve(
    process.cwd(),
    'supabase/preflight/post_migration_verification_script.sql'
  );
  const verifySql = fs.readFileSync(verifyPath, 'utf8');
  assert.ok(!/indexname\s*=\s*'idx_incomes_debt_repayment_unique'\s+EXISTS/i.test(verifySql), 'Missing AND syntax bug must stay fixed');
  assert.match(verifySql, /chk_debts_origin_links_exclusive/);
  assert.match(verifySql, /idx_debts_idempotency/);
  assert.match(verifySql, /xos_create_debt_with_accounting/);
});

test('Debt invariants: netCashFlow, totalOutflow, availableBalance across Cash Borrowed, Credit Purchase, partial/full repayments, and legacy/receivable flows', async () => {
  resetLocalWorkspace();

  // Base salary + wallet expense to ensure real netCashFlow & outflow interactions
  await repository.addIncome({
    title: 'Monthly Salary',
    amount: 1000,
    source: 'Salary',
    date: '2026-12-01',
    paymentMethod: 'Digital Wallet'
  });
  await repository.addExpense({
    title: 'Groceries',
    amount: 150,
    category: 'Food & Groceries',
    date: '2026-12-02',
    paymentMethod: 'Digital Wallet'
  });

  // 1) Cash Borrowed ₹300 from Father -> +300 Income, +300 Available, 0 Expense, +300 Debt
  const cashDebt = await repository.addDebt({
    personName: 'Father',
    direction: 'pay',
    debtType: 'cash_borrowed',
    originalAmount: 300,
    date: '2026-12-03'
  });

  // 2) Item Purchased on Credit ₹200 T-shirt -> +200 Expense (Shopping), 0 Income, 0 immediate cash outflow, +200 Debt
  const creditDebt = await repository.addDebt({
    personName: 'Apparel Shop',
    direction: 'pay',
    debtType: 'credit_purchase',
    itemTitle: 'T-shirt',
    expenseCategory: 'Shopping',
    originalAmount: 200,
    date: '2026-12-04'
  });

  let totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  assert.equal(totals.totalIncome, 1300); // 1000 salary + 300 cash_borrowed
  assert.equal(totals.totalExpenses, 350); // 150 cash + 200 credit_purchase
  assert.equal(totals.cashExpenses, 150);
  assert.equal(totals.creditPurchaseExpenses, 200);
  assert.equal(totals.debtRepaymentOutflow, 0);
  assert.equal(totals.totalOutflow, 150); // Only cash outflow so far
  assert.equal(totals.netCashFlow, 1150); // 1300 - (150 + 0)
  assert.equal(totals.availableBalance, 1150); // 1300 - 150

  // 3) Partial repayments: ₹120 on Cash Borrowed (creates 'Debt' expense), ₹80 on Credit Purchase -> reduce Available & Net Cash Flow without double-counting
  await repository.recordDebtTransaction({
    debtId: cashDebt.id,
    amount: 120,
    date: '2026-12-05',
    idempotencyKey: 'inv-cash-1'
  });
  await repository.recordDebtTransaction({
    debtId: creditDebt.id,
    amount: 80,
    date: '2026-12-05',
    idempotencyKey: 'inv-credit-1'
  });

  totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  assert.equal(totals.totalIncome, 1300);
  assert.equal(totals.totalExpenses, 470); // 150 groceries + 200 credit purchase + 120 cash borrowed repayment
  assert.equal(totals.cashExpenses, 270);
  assert.equal(totals.debtRepaymentOutflow, 80); // Only unlinked creditDebt repayment
  assert.equal(totals.totalOutflow, 350); // 270 cash + 80 credit repayment
  assert.equal(totals.netCashFlow, 950); // 1300 - (270 + 80)
  assert.equal(totals.availableBalance, 950);

  // 4) Legacy payable + Receivable + Money Lent + Item Debt regression
  const legacyDebt = await repository.addDebt({
    personName: 'Legacy Friend',
    direction: 'pay',
    debtType: 'legacy',
    originalAmount: 100,
    date: '2026-12-06'
  });
  const recvDebt = await repository.addDebt({
    personName: 'Client',
    direction: 'receive',
    originalAmount: 400,
    date: '2026-12-06'
  });
  const itemDebt = await repository.addDebt({
    personName: 'Tailor',
    direction: 'pay',
    debtType: 'item_debt',
    itemTitle: 'Jacket',
    expenseCategory: 'Clothing',
    originalAmount: 600,
    date: '2026-12-06'
  });

  await repository.recordDebtTransaction({
    debtId: legacyDebt.id,
    amount: 100,
    date: '2026-12-07',
    idempotencyKey: 'inv-legacy-1'
  });
  await repository.recordDebtTransaction({
    debtId: recvDebt.id,
    amount: 250,
    date: '2026-12-07',
    idempotencyKey: 'inv-recv-1'
  });
  await repository.recordDebtTransaction({
    debtId: itemDebt.id,
    amount: 300,
    date: '2026-12-07',
    idempotencyKey: 'inv-item-1'
  });

  totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  // Income adds 250 Debt Collection; Expenses adds 100 Legacy Debt repayment; Item Debt adds 0 Income/Expense/Cash
  assert.equal(totals.totalIncome, 1550);
  assert.equal(totals.totalExpenses, 570);
  assert.equal(totals.cashExpenses, 370);
  assert.equal(totals.debtRepaymentOutflow, 80); // Item debt excluded
  assert.equal(totals.totalOutflow, 450); // 370 cash + 80 credit repayment
  assert.equal(totals.netCashFlow, 1100);
  assert.equal(totals.availableBalance, 1100);
});

test('Credit Purchase rejects Debt category across addDebt, updateDebt, and linked origin updateExpense', async () => {
  resetLocalWorkspace();

  await assert.rejects(
    () =>
      repository.addDebt({
        personName: 'Store',
        direction: 'pay',
        debtType: 'credit_purchase',
        itemTitle: 'Shoes',
        expenseCategory: 'Debt',
        originalAmount: 500,
        date: '2026-12-08'
      }),
    /expense category cannot be Debt/i
  );

  const created = await repository.addDebt({
    personName: 'Store',
    direction: 'pay',
    debtType: 'credit_purchase',
    itemTitle: 'Shoes',
    expenseCategory: 'Shopping',
    originalAmount: 500,
    date: '2026-12-08'
  });

  await assert.rejects(
    () =>
      repository.updateDebt(created.id, {
        expenseCategory: 'Debt'
      }),
    /expense category cannot be Debt/i
  );

  await assert.rejects(
    () =>
      repository.updateExpense(created.originExpenseId!, {
        category: 'Debt'
      }),
    /expense category cannot be Debt/i
  );
});

test('addDebt idempotencyKey deduplicates retries in local mode and mocked Supabase transient failures', async () => {
  resetLocalWorkspace();

  const first = await repository.addDebt({
    personName: 'Father',
    direction: 'pay',
    debtType: 'cash_borrowed',
    originalAmount: 300,
    date: '2026-12-08',
    idempotencyKey: 'local-idem-debt-1'
  });
  const second = await repository.addDebt({
    personName: 'Father',
    direction: 'pay',
    debtType: 'cash_borrowed',
    originalAmount: 300,
    date: '2026-12-08',
    idempotencyKey: 'local-idem-debt-1'
  });

  assert.equal(first.id, second.id);
  assert.equal(repository.getDebts().length, 1);
  assert.equal(repository.getIncomes().length, 1);

  // Mocked Supabase RPC transient failure + idempotent retry
  apiOptimization.invalidateCache();
  let rpcAttempts = 0;
  const serverDebts: Array<Record<string, any>> = [];
  const serverIncomes: Array<Record<string, any>> = [];
  const nextUuid = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  const mockSupabase = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: USER_A, email: `${USER_A}@test.local` } } },
        error: null
      })
    },
    from: (table: string) => {
      const b: any = {
        select: () => b,
        eq: () => b,
        order: () => b,
        limit: () => b,
        maybeSingle: async () => ({ data: table === 'profiles' ? { id: USER_A, display_name: 'Tester' } : null, error: null }),
        then: (res: any, rej: any) =>
          Promise.resolve({
            data: table === 'debts' ? serverDebts : table === 'incomes' ? serverIncomes : [],
            error: null
          }).then(res, rej)
      };
      return b;
    },
    rpc: async (fn: string, args: Record<string, any> = {}) => {
      assert.equal(fn, 'xos_create_debt_with_accounting');
      rpcAttempts += 1;
      const existing = serverDebts.find(d => d.idempotency_key === args.p_idempotency_key);
      if (existing) {
        const inc = serverIncomes.find(i => i.id === existing.origin_income_id) || null;
        return { data: { debt: existing, income: inc, expense: null, idempotent_replay: true }, error: null };
      }
      if (rpcAttempts === 1) {
        return { data: null, error: { message: 'network timeout' } };
      }
      const debtId = nextUuid(10);
      const incId = nextUuid(11);
      const inc = {
        id: incId,
        user_id: USER_A,
        title: `Debt Borrowed: ${args.p_person_name}`,
        amount: args.p_original_amount,
        source: 'Debt Borrowed',
        income_date: args.p_debt_date,
        income_time: args.p_debt_time || '12:00:00',
        notes: args.p_notes || '',
        debt_origin_id: debtId,
        created_at: new Date().toISOString()
      };
      const debt = {
        id: debtId,
        user_id: USER_A,
        person_name: args.p_person_name,
        direction: args.p_direction,
        debt_type: args.p_debt_type,
        origin_income_id: incId,
        origin_expense_id: null,
        original_amount: args.p_original_amount,
        debt_date: args.p_debt_date,
        notes: args.p_notes || '',
        status: 'Pending',
        is_archived: false,
        idempotency_key: args.p_idempotency_key,
        created_at: new Date().toISOString()
      };
      serverIncomes.push(inc);
      serverDebts.push(debt);
      return { data: { debt, income: inc, expense: null, idempotent_replay: false }, error: null };
    }
  };

  configureRepositoryBackendForTests(mockSupabase as unknown as SupabaseClient, true);
  repository.setActiveUserId(USER_A);

  const created = await repository.addDebt({
    personName: 'Father',
    direction: 'pay',
    debtType: 'cash_borrowed',
    originalAmount: 300,
    date: '2026-12-08',
    idempotencyKey: 'rpc-idem-debt-1'
  });
  const cachedReplay = await repository.addDebt({
    personName: 'Father',
    direction: 'pay',
    debtType: 'cash_borrowed',
    originalAmount: 300,
    date: '2026-12-08',
    idempotencyKey: 'rpc-idem-debt-1'
  });

  assert.equal(rpcAttempts, 2); // 1 transient failure + 1 retry insert; cachedReplay resolved from memory cache
  assert.equal(created.id, cachedReplay.id);

  // Clear local memory to simulate fresh tab / reload replay reaching Supabase RPC
  repository.saveDebts([]);
  repository.saveIncomes([]);
  const serverReplayed = await repository.addDebt({
    personName: 'Father',
    direction: 'pay',
    debtType: 'cash_borrowed',
    originalAmount: 300,
    date: '2026-12-08',
    idempotencyKey: 'rpc-idem-debt-1'
  });

  assert.equal(rpcAttempts, 3);
  assert.equal(created.id, serverReplayed.id);
  assert.equal(repository.getDebts().length, 1);
  assert.equal(repository.getIncomes().length, 1);
});

test('Recent Activity deduplicates Cash Borrowed, Money Lent, Credit Purchase and excludes Item Debt', async () => {
  resetLocalWorkspace();

  const cashDebt = await repository.addDebt({
    personName: 'Father',
    direction: 'pay',
    debtType: 'cash_borrowed',
    originalAmount: 2300,
    date: '2026-12-08'
  });
  await repository.addDebt({
    personName: 'Rohan',
    direction: 'receive',
    debtType: 'money_lent',
    originalAmount: 2000,
    date: '2026-12-08'
  });
  await repository.addDebt({
    personName: 'Boutique',
    direction: 'pay',
    debtType: 'item_debt',
    itemTitle: 'T-shirt',
    expenseCategory: 'Clothing',
    originalAmount: 200,
    date: '2026-12-08'
  });
  await repository.addDebt({
    personName: 'Old Friend',
    direction: 'pay',
    debtType: 'legacy',
    originalAmount: 500,
    date: '2026-12-08'
  });
  await repository.addDebt({
    personName: 'Client',
    direction: 'receive',
    originalAmount: 400,
    date: '2026-12-08'
  });
  await repository.recordDebtTransaction({
    debtId: cashDebt.id,
    amount: 100,
    date: '2026-12-09',
    idempotencyKey: 'recent-repay-1'
  });

  const activity = buildDashboardRecentActivity({
    incomes: repository.getIncomes(),
    expenses: repository.getExpenses(),
    goals: [],
    savingsTransactions: [],
    savingsGoals: [],
    debts: repository.getDebts(),
    debtRepayments: repository.getDebtRepayments()
  });

  // Expected items:
  // 1. Income from Cash Borrowed (income:...) - NO duplicate debt:... card
  // 2. Expense from Money Lent (expense:...) - NO duplicate debt:... card
  // 3. Linked 'Debt' Expense from Cash Borrowed repayment (expense:...)
  // 4. Debt creation card for Legacy payable (debt:...)
  // 5. Debt creation card for Receivable (debt:...)
  // Item Debt is strictly inside Debt module (0 activity cards).
  assert.equal(activity.length, 5);
  assert.equal(activity.filter(item => item.id.startsWith('debt:')).length, 2);
  assert.equal(activity.filter(item => item.id.startsWith('debt_rep:')).length, 0);
  assert.equal(activity.filter(item => item.type === 'debt_pay').length, 1);
  assert.equal(activity.filter(item => item.type === 'debt_receive').length, 1);
  assert.equal(activity.filter(item => item.type === 'income').length, 1);
  assert.equal(activity.filter(item => item.type === 'expense').length, 2);
  assert.ok(activity.some(item => item.category.includes('Money Lent')));
});

test('PDF export, AI context builder, ReportsView, and DashboardView stay aligned on Debt accounting', async () => {
  resetLocalWorkspace();

  await repository.addIncome({
    title: 'Salary',
    amount: 1000,
    source: 'Salary',
    date: '2026-12-01'
  });
  const cashDebt = await repository.addDebt({
    personName: 'Father',
    direction: 'pay',
    debtType: 'cash_borrowed',
    originalAmount: 300,
    date: '2026-12-08'
  });
  const creditDebt = await repository.addDebt({
    personName: 'Shop',
    direction: 'pay',
    debtType: 'credit_purchase',
    itemTitle: 'T-shirt',
    expenseCategory: 'Shopping',
    originalAmount: 200,
    date: '2026-12-08'
  });
  const itemDebt = await repository.addDebt({
    personName: 'Tailor',
    direction: 'pay',
    debtType: 'item_debt',
    itemTitle: 'Shirt',
    expenseCategory: 'Clothing',
    originalAmount: 400,
    date: '2026-12-08'
  });
  await repository.recordDebtTransaction({
    debtId: cashDebt.id,
    amount: 100,
    date: '2026-12-09',
    idempotencyKey: 'pdf-ai-cash-1'
  });
  await repository.recordDebtTransaction({
    debtId: creditDebt.id,
    amount: 50,
    date: '2026-12-09',
    idempotencyKey: 'pdf-ai-credit-1'
  });
  await repository.recordDebtTransaction({
    debtId: itemDebt.id,
    amount: 150,
    date: '2026-12-09',
    idempotencyKey: 'pdf-ai-item-1'
  });

  // 1. PDF Export generates valid blob with Debt & Obligations summary & no crash
  const pdfBlob = await generateXOSReportPDF(
    {
      settings: repository.getSettings(),
      incomes: repository.getIncomes(),
      expenses: repository.getExpenses(),
      attendance: [],
      salaryPayouts: [],
      savingsGoals: [],
      savingsTransactions: [],
      goals: [],
      debts: repository.getDebts(),
      debtRepayments: repository.getDebtRepayments()
    },
    { datePreset: 'all', includeFinancial: true, includeDebt: true }
  );
  assert.ok(pdfBlob.size > 2000);
  const pdfText = new TextDecoder('latin1').decode(new Uint8Array(await pdfBlob.arrayBuffer()));
  assert.ok(pdfText.startsWith('%PDF'));
  assert.match(pdfText, /Item Pay/);

  // 2. AI Context Builder exposes aligned totals & doubleCountGuard
  const aiContext = buildSelectiveXosContext({
    query: 'Give me an overview of my income, expenses, balance, and debts this month',
    now: new Date('2026-12-10T10:00:00Z'),
    data: {
      settings: repository.getSettings(),
      goals: [],
      expenses: repository.getExpenses(),
      incomes: repository.getIncomes(),
      attendance: [],
      savingsGoals: [],
      savingsTransactions: [],
      salaryPayouts: [],
      debts: repository.getDebts(),
      debtRepayments: repository.getDebtRepayments()
    }
  });
  const overview = aiContext.groundedContext.overview as Record<string, any>;
  assert.equal(overview.allTimeTotalIncome, 1300);
  assert.equal(overview.allTimeTotalExpenses, 300); // 200 Shopping + 100 Cash Borrowed repayment Debt expense
  assert.equal(overview.allTimeCashExpenses, 100);
  assert.equal(overview.allTimeCreditPurchaseExpenses, 200);
  assert.equal(overview.allTimeDebtRepaymentOutflow, 50); // creditDebt only; itemDebt excluded
  assert.equal(overview.allTimeTotalOutflow, 150);
  assert.equal(overview.allTimeNetCashFlow, 1150);
  assert.equal(overview.targetMonthNetCashFlow, 1150);
  assert.equal(overview.availableBalance, 1150);

  const aiExpenses = aiContext.groundedContext.expenses as Record<string, any>;
  assert.equal(aiExpenses.creditPurchaseOriginCount, 1);
  assert.match(aiExpenses.creditPurchaseOriginTotalFormatted, /200/);

  const aiIncome = aiContext.groundedContext.income as Record<string, any>;
  assert.equal(aiIncome.debtBorrowedOriginCount, 1);
  assert.match(aiIncome.debtBorrowedOriginTotalFormatted, /300/);

  const aiDebt = aiContext.groundedContext.debt as Record<string, any>;
  assert.match(aiDebt.doubleCountGuard, /item_debt rows stay exclusively inside Debt/i);
  assert.match(OVELIS_AI_SYSTEM_SPECIFICATION, /Cash Borrowed/i);
  assert.match(OVELIS_AI_SYSTEM_SPECIFICATION, /Money Lent/i);
  assert.match(OVELIS_AI_SYSTEM_SPECIFICATION, /Item Debt/i);

  // 3. ReportsView & DashboardView structural invariants
  const reportsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/reports/ReportsView.tsx'),
    'utf8'
  );
  assert.match(reportsSrc, /filteredSavingsTransactions/);
  assert.match(reportsSrc, /creditOriginExpenseIds/);

  const dashboardSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/dashboard/DashboardView.tsx'),
    'utf8'
  );
  assert.match(dashboardSrc, /creditPurchaseExpenses/);
});

test('Local repository updateDebt preserves customized Cash Borrowed income title unless personName changes', async () => {
  resetLocalWorkspace();

  const cashDebt = await repository.addDebt({
    personName: 'Uncle',
    direction: 'pay',
    debtType: 'cash_borrowed',
    originalAmount: 500,
    date: '2026-12-08'
  });

  await repository.updateIncome(cashDebt.originIncomeId!, {
    title: 'Uncle Travel Float'
  });

  await repository.updateDebt(cashDebt.id, {
    originalAmount: 650
  });
  let linkedInc = repository.getIncomes().find(i => i.id === cashDebt.originIncomeId);
  assert.equal(linkedInc?.title, 'Uncle Travel Float');
  assert.equal(linkedInc?.amount, 650);

  await repository.updateDebt(cashDebt.id, {
    personName: 'Uncle Raj'
  });
  linkedInc = repository.getIncomes().find(i => i.id === cashDebt.originIncomeId);
  assert.equal(linkedInc?.title, 'Debt Borrowed: Uncle Raj');
});

test('Case B (Money Lent / receive): creates Debt Expense on lend, Debt Collection Income on collect, and never double-counts', async () => {
  resetLocalWorkspace();

  await repository.addIncome({
    title: 'Salary',
    amount: 5000,
    source: 'Salary',
    date: '2026-12-01',
    paymentMethod: 'Bank Transfer'
  });

  const lentDebt = await repository.addDebt({
    personName: 'Rohan',
    direction: 'receive',
    debtType: 'money_lent',
    originalAmount: 2000,
    date: '2026-12-08',
    paymentMethod: 'Bank Transfer',
    notes: 'Short loan'
  });

  assert.equal(lentDebt.debtType, 'money_lent');
  assert.ok(lentDebt.originExpenseId);
  assert.equal(repository.getExpenses().length, 1);
  assert.equal(repository.getExpenses()[0].category, 'Debt');
  assert.equal(repository.getExpenses()[0].amount, 2000);
  assert.equal(repository.getExpenses()[0].debtOriginId, lentDebt.id);
  assert.equal(repository.getIncomes().length, 1); // Only initial Salary

  let totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  assert.equal(totals.totalIncome, 5000);
  assert.equal(totals.totalExpenses, 2000);
  assert.equal(totals.cashExpenses, 2000);
  assert.equal(totals.creditPurchaseExpenses, 0);
  assert.equal(totals.availableBalance, 3000);

  // Guard: cannot change category away from Debt on Money Lent origin expense
  await assert.rejects(
    () => repository.updateExpense(lentDebt.originExpenseId!, { category: 'Shopping' }),
    /must remain Debt/i
  );

  // Collect ₹500 partial -> Debt remaining ₹1,500, Income +₹500 (Debt Collection), Available Balance ₹3,500
  const col1 = await repository.recordDebtTransaction({
    debtId: lentDebt.id,
    amount: 500,
    date: '2026-12-09',
    paymentMethod: 'Digital Wallet',
    idempotencyKey: 'lent-col-1'
  });
  assert.equal(col1.debt.status, 'Partially Paid');
  assert.ok(col1.income);
  assert.equal(col1.income.source, 'Debt Collection');
  assert.equal(col1.income.amount, 500);
  assert.equal(col1.expense, undefined);

  totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  assert.equal(totals.totalIncome, 5500);
  assert.equal(totals.totalExpenses, 2000);
  assert.equal(totals.availableBalance, 3500);

  const summary = calculateDebtSummary(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(summary.totalToReceive, 2000);
  assert.equal(summary.totalCollected, 500);
  assert.equal(summary.outstandingReceivables, 1500);

  // Delete collection income -> restores receivable to 2000 Pending
  await repository.deleteIncome(col1.income.id);
  const afterDelCol = calculateDebtSummary(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(afterDelCol.outstandingReceivables, 2000);

  // Delete Money Lent debt -> deletes origin Expense too
  await repository.deleteDebt(lentDebt.id);
  assert.equal(repository.getDebts().length, 0);
  assert.equal(repository.getExpenses().length, 0);
});

test('Case C (Item Debt / pay & receive): validates required title/category and stays strictly in Debt module with 0 Income/Expense', async () => {
  resetLocalWorkspace();

  await repository.addIncome({
    title: 'Salary',
    amount: 3000,
    source: 'Salary',
    date: '2026-12-01'
  });

  // Scenario 5: missing item title & invalid category ('Money' / 'Debt') fail cleanly
  await assert.rejects(
    () =>
      repository.addDebt({
        personName: 'Tailor',
        direction: 'pay',
        debtType: 'item_debt',
        itemTitle: '   ',
        expenseCategory: 'Clothing',
        originalAmount: 1500,
        date: '2026-12-08'
      }),
    /Item name is required/i
  );

  for (const invalidCat of ['Money', 'Debt', '']) {
    await assert.rejects(
      () =>
        repository.addDebt({
          personName: 'Tailor',
          direction: 'pay',
          debtType: 'item_debt',
          itemTitle: 'T-shirt',
          expenseCategory: invalidCat,
          originalAmount: 1500,
          date: '2026-12-08'
        }),
      /valid item category/i
    );
  }

  // Scenario 6: valid Item Debt creation (Clothing / T-shirt, ₹1,500) -> 1 Debt ONLY, 0 Expense, 0 Income, Available Money unchanged (3000)
  const itemDebt = await repository.addDebt({
    personName: 'Tailor',
    direction: 'pay',
    debtType: 'item_debt',
    itemTitle: 'T-shirt',
    expenseCategory: 'Clothing',
    originalAmount: 1500,
    date: '2026-12-08'
  });
  assert.equal(itemDebt.debtType, 'item_debt');
  assert.equal(itemDebt.itemTitle, 'T-shirt');
  assert.equal(itemDebt.expenseCategory, 'Clothing');
  assert.equal(itemDebt.originExpenseId, undefined);
  assert.equal(itemDebt.originIncomeId, undefined);
  assert.equal(repository.getExpenses().length, 0);
  assert.equal(repository.getIncomes().length, 1); // Initial Salary only

  // Unpaid Item Debt allows direction toggle before any repayment
  const flipped = await repository.updateDebt(itemDebt.id, { direction: 'receive' });
  assert.equal(flipped.direction, 'receive');
  await repository.updateDebt(itemDebt.id, { direction: 'pay' });

  // Scenario 7: partial ₹500 -> Partially Paid, then ₹1,000 -> Paid; 0 Expense, 0 Income, Available Money unchanged
  const rep1 = await repository.recordDebtTransaction({
    debtId: itemDebt.id,
    amount: 500,
    date: '2026-12-09',
    idempotencyKey: 'item-rep-1'
  });
  assert.equal(rep1.debt.status, 'Partially Paid');
  assert.equal(rep1.expense, undefined);
  assert.equal(rep1.income, undefined);
  assert.equal(repository.getExpenses().length, 0);
  assert.equal(repository.getIncomes().length, 1);

  // Direction lock once repayments exist
  await assert.rejects(
    () => repository.updateDebt(itemDebt.id, { direction: 'receive' }),
    /cannot change direction/i
  );

  const rep2 = await repository.recordDebtTransaction({
    debtId: itemDebt.id,
    amount: 1000,
    date: '2026-12-10',
    idempotencyKey: 'item-rep-2'
  });
  assert.equal(rep2.debt.status, 'Paid');
  assert.equal(repository.getExpenses().length, 0);
  assert.equal(repository.getIncomes().length, 1);

  const totals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    [],
    [],
    { debts: repository.getDebts(), debtRepayments: repository.getDebtRepayments() }
  );
  assert.equal(totals.totalIncome, 3000);
  assert.equal(totals.totalExpenses, 0);
  assert.equal(totals.debtRepaymentOutflow, 0);
  assert.equal(totals.availableBalance, 3000);

  // Delete repayment reverts to Partially Paid without touching Expense/Income
  await repository.deleteDebtRepayment(rep2.repayment.id);
  const resolved = resolveDebtsWithRepayments(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(resolved[0].status, 'Partially Paid');
  assert.equal(resolved[0].remainingBalance, 1000);
});

test('Scenario 15 regression: dashboard and delete fallback gracefully when backend DB lacks debt_origin_id (42703)', async () => {
  apiOptimization.invalidateCache();
  let expSelectWithOriginAttempts = 0;
  let incSelectWithOriginAttempts = 0;
  const legacyExpenseRows = [
    {
      id: 'e-legacy-1',
      user_id: USER_A,
      title: 'Groceries',
      amount: 180,
      category: 'Food & Dining',
      expense_date: '2026-12-08',
      expense_time: '10:00:00',
      payment_method: 'Cash',
      notes: 'Legacy schema row',
      is_recurring: false,
      recurrence_frequency: 'None',
      recurrence_end_date: null,
      source_note_id: null,
      debt_repayment_id: null,
      created_at: '2026-12-08T10:00:00.000Z'
    }
  ];
  const legacyIncomeRows = [
    {
      id: 'i-legacy-1',
      user_id: USER_A,
      title: 'Salary',
      amount: 5000,
      source: 'Salary',
      income_date: '2026-12-01',
      income_time: '09:00:00',
      notes: '',
      salary_payout_id: null,
      debt_repayment_id: null,
      created_at: '2026-12-01T09:00:00.000Z'
    }
  ];

  const mockSupabase = {
    auth: {
      getSession: async () => ({
        data: {
          session: {
            user: {
              id: USER_A,
              email: `${USER_A}@test.local`,
              created_at: '2026-01-01T00:00:00.000Z'
            }
          }
        },
        error: null
      })
    },
    from: (table: string) => {
      let selectedCols = '*';
      let isDelete = false;
      let eqId: string | null = null;
      const run = async () => {
        if (table === 'expenses') {
          if (selectedCols.includes('debt_origin_id')) {
            expSelectWithOriginAttempts += 1;
            return {
              data: null,
              error: { code: '42703', message: 'column expenses.debt_origin_id does not exist' }
            };
          }
          const rows = eqId ? legacyExpenseRows.filter(r => r.id === eqId) : legacyExpenseRows;
          if (isDelete) {
            return { data: rows.map(r => ({ id: r.id, debt_repayment_id: r.debt_repayment_id })), error: null };
          }
          return { data: rows, error: null };
        }
        if (table === 'incomes') {
          if (selectedCols.includes('debt_origin_id')) {
            incSelectWithOriginAttempts += 1;
            return {
              data: null,
              error: { code: '42703', message: 'column incomes.debt_origin_id does not exist' }
            };
          }
          const rows = eqId ? legacyIncomeRows.filter(r => r.id === eqId) : legacyIncomeRows;
          if (isDelete) {
            return { data: rows.map(r => ({ id: r.id, debt_repayment_id: r.debt_repayment_id })), error: null };
          }
          return { data: rows, error: null };
        }
        return { data: [], error: null };
      };
      const q: any = {
        select(cols: string) {
          selectedCols = cols || '*';
          return q;
        },
        delete() {
          isDelete = true;
          return q;
        },
        eq(col: string, val: any) {
          if (col === 'id') eqId = val;
          return q;
        },
        gte: () => q,
        lte: () => q,
        order: () => q,
        limit: () => q,
        abortSignal: () => q,
        maybeSingle: async () => {
          const r = await run();
          return { data: Array.isArray(r.data) ? (r.data[0] || null) : r.data, error: r.error };
        },
        then: (res: any, rej: any) => run().then(res, rej)
      };
      return q;
    }
  };

  configureRepositoryBackendForTests(mockSupabase as unknown as SupabaseClient, true);
  repository.setActiveUserId(USER_A);

  const periodRes = await repository.fetchDashboardPeriodData(
    { preset: 'this_month' },
    { forceRefresh: true, now: new Date('2026-12-10T10:00:00Z'), utcOffsetMinutes: 330 }
  );
  assert.equal(periodRes.stale, false);
  assert.ok(periodRes.data);
  assert.equal(periodRes.data.expenses.length, 1);
  assert.equal(periodRes.data.expenses[0].id, 'e-legacy-1');
  assert.equal(periodRes.data.incomes.length, 1);
  assert.equal(periodRes.data.incomes[0].id, 'i-legacy-1');
  assert.equal(expSelectWithOriginAttempts, 1);
  assert.equal(incSelectWithOriginAttempts, 1);

  // Also ensure deleteExpense / deleteIncome succeed even when debt_origin_id is missing in DB
  repository.saveExpenses([
    {
      id: 'e-legacy-1',
      title: 'Groceries',
      amount: 180,
      category: 'Food & Dining',
      date: '2026-12-08',
      paymentMethod: 'Cash',
      notes: '',
      isRecurring: false,
      recurringFrequency: 'None',
      createdAt: '2026-12-08T10:00:00.000Z'
    }
  ]);
  await repository.deleteExpense('e-legacy-1');
  assert.equal(repository.getExpenses().length, 0);
  assert.equal(expSelectWithOriginAttempts, 2); // 1 from period fetch + 1 from delete().select() fallback

  repository.saveIncomes([
    {
      id: 'i-legacy-1',
      title: 'Salary',
      amount: 5000,
      source: 'Salary',
      date: '2026-12-01',
      notes: '',
      createdAt: '2026-12-01T09:00:00.000Z'
    }
  ]);
  await repository.deleteIncome('i-legacy-1');
  assert.equal(repository.getIncomes().length, 0);
  assert.equal(incSelectWithOriginAttempts, 2);

  resetLocalWorkspace();
});

test('Deleting Cash Borrowed origin income or Money Lent origin expense cascades cleanly across repayment ledgers and balances', async () => {
  resetLocalWorkspace();

  // 1. Cash Borrowed + partial repayment -> deleting origin income must also remove linked Debt Repayment expense
  const borrowed = await repository.addDebt({
    personName: 'Brother',
    direction: 'pay',
    debtType: 'cash_borrowed',
    originalAmount: 500,
    date: '2026-12-01'
  });
  await repository.recordDebtTransaction({
    debtId: borrowed.id,
    amount: 150,
    date: '2026-12-02',
    paymentMethod: 'Cash'
  });
  assert.equal(repository.getIncomes().length, 1);
  assert.equal(repository.getExpenses().length, 1);
  assert.equal(repository.getDebtRepayments().length, 1);

  await repository.deleteIncome(borrowed.originIncomeId!);
  assert.equal(repository.getIncomes().length, 0);
  assert.equal(repository.getExpenses().length, 0, 'Linked repayment expense must be purged when origin income is deleted');
  assert.equal(repository.getDebtRepayments().length, 0);
  assert.equal(repository.getDebts().length, 0);

  // 2. Money Lent + partial collection -> deleting origin expense must also remove linked Debt Collection income
  await repository.addIncome({
    title: 'Bank Reserve',
    amount: 1000,
    source: 'Salary',
    date: '2026-12-01',
    paymentMethod: 'Bank Transfer'
  });
  const lent = await repository.addDebt({
    personName: 'Friend',
    direction: 'receive',
    debtType: 'money_lent',
    originalAmount: 800,
    date: '2026-12-03',
    paymentMethod: 'Bank Transfer'
  });
  await repository.recordDebtTransaction({
    debtId: lent.id,
    amount: 250,
    date: '2026-12-04',
    paymentMethod: 'Bank Transfer'
  });
  assert.equal(repository.getExpenses().length, 1);
  assert.equal(repository.getIncomes().length, 2);
  assert.equal(repository.getDebtRepayments().length, 1);

  await repository.deleteExpense(lent.originExpenseId!);
  assert.equal(repository.getExpenses().length, 0);
  assert.equal(repository.getIncomes().filter(i => i.source === 'Debt Collection').length, 0, 'Linked collection income must be purged when origin expense is deleted');
  assert.equal(repository.getDebtRepayments().length, 0);
  assert.equal(repository.getDebts().length, 0);
});

test('Concurrent deleteDebtRepayment calls serialize under mutex and fractional cent installments settle with zero drift', async () => {
  resetLocalWorkspace();

  await repository.addIncome({
    title: 'Cash Opening Balance',
    amount: 100,
    source: 'Salary',
    date: '2026-12-01',
    paymentMethod: 'Cash'
  });

  const debt = await repository.addDebt({
    personName: 'Precision Lender',
    direction: 'pay',
    originalAmount: 100,
    date: '2026-12-01'
  });

  // Three fractional installments summing cleanly to 100.00 (no 0.01 float drift)
  const tx1 = await repository.recordDebtTransaction({ debtId: debt.id, amount: 33.33, date: '2026-12-02' });
  await repository.recordDebtTransaction({ debtId: debt.id, amount: 33.33, date: '2026-12-03' });
  const tx3 = await repository.recordDebtTransaction({ debtId: debt.id, amount: 33.34, date: '2026-12-04' });
  assert.equal(tx3.debt.status, 'Paid');

  // Even 0.01 more is blocked
  await assert.rejects(
    () => repository.recordDebtTransaction({ debtId: debt.id, amount: 0.01, date: '2026-12-05' }),
    /cannot exceed the remaining debt balance/i
  );

  // Concurrent double-delete of the same repayment -> 1 succeeds, 1 rejects cleanly, balance restores to 33.33 remaining
  const deleteRace = await Promise.allSettled([
    repository.deleteDebtRepayment(tx1.repayment.id),
    repository.deleteDebtRepayment(tx1.repayment.id)
  ]);
  assert.equal(deleteRace.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(deleteRace.filter(r => r.status === 'rejected').length, 1);

  const resolved = resolveDebtsWithRepayments(repository.getDebts(), repository.getDebtRepayments());
  assert.equal(resolved[0].totalPaid, 66.67);
  assert.equal(resolved[0].remainingBalance, 33.33);
  assert.equal(resolved[0].status, 'Partially Paid');
});

test('Debt repayments block offline mutations with OfflineReadOnlyError and DebtView rejects sub-cent inputs', async () => {
  const mockClient = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: USER_A, email: `${USER_A}@test.local` } } },
        error: null
      })
    },
    from: () => ({}),
    rpc: async () => ({ data: null, error: { message: 'Should not execute offline' } })
  } as unknown as SupabaseClient;

  configureRepositoryBackendForTests(mockClient, true);
  repository.setActiveUserId(USER_A);
  repository.saveDebts([
    {
      id: 'd-offline-1',
      personName: 'Offline Test',
      direction: 'pay',
      debtType: 'legacy',
      originalAmount: 500,
      date: '2026-12-01',
      notes: '',
      status: 'Pending',
      isArchived: false,
      createdAt: '2026-12-01'
    }
  ]);
  repository.saveDebtRepayments([
    {
      id: 'dr-offline-1',
      debtId: 'd-offline-1',
      amount: 100,
      date: '2026-12-02',
      paymentMethod: 'Cash',
      notes: '',
      createdAt: '2026-12-02'
    }
  ]);

  configureConnectivityForTests({
    status: 'offline',
    browserOnLine: false,
    probeFn: async () => false
  });

  try {
    await assert.rejects(
      () => repository.recordDebtTransaction({ debtId: 'd-offline-1', amount: 50, date: '2026-12-03' }),
      OfflineReadOnlyError
    );
    await assert.rejects(
      () => repository.deleteDebtRepayment('dr-offline-1'),
      OfflineReadOnlyError
    );
  } finally {
    configureConnectivityForTests({
      status: 'online',
      browserOnLine: null,
      probeFn: null
    });
    resetLocalWorkspace();
  }

  const debtViewSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/debt/DebtView.tsx'),
    'utf8'
  );
  assert.match(debtViewSource, /Number\.isFinite\(numAmount\)\s*\|\|\s*Math\.round\(numAmount\s*\*\s*100\)\s*<=\s*0/);
});


