import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  configureRepositoryBackendForTests,
  repository
} from '../services/repository';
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
  assert.equal(repository.getIncomes().length, 0);
});

test('Concurrent repayment attempts against same debt serialize via mutex and prevent over-repayment', async () => {
  resetLocalWorkspace();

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
          if (debt.direction === 'pay') {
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
        const incIds = new Set(reps.map(r => r.linked_income_id).filter(Boolean));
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
