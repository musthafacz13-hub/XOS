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
  calculateFinancialTotals
} from '../utils/calculations';
import { Expense, Goal, Income, SavingsGoal, SavingsTransaction } from '../types';

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

test('Bug 1 Migration SQL defines xos_sync_savings_balance, app.ovelis_reset_user_data, and transactional xos_reset_user_data', () => {
  const migrationPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261202164754_fix_reset_savings_transaction_trigger.sql'
  );
  const sql = fs.readFileSync(migrationPath, 'utf8');

  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.xos_sync_savings_balance\(\)/);
  assert.match(sql, /current_setting\('app\.ovelis_reset_user_data',\s*true\)/);
  assert.match(sql, /Cannot remove this deposit because funds have already been withdrawn\./);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.xos_reset_user_data\(\)/);
  assert.match(sql, /PERFORM set_config\('app\.ovelis_reset_user_data',\s*'true',\s*true\)/);
  assert.match(sql, /'Debt'/);
  assert.doesNotMatch(sql, /public\.debts/);
  assert.doesNotMatch(sql, /DELETE FROM public\.profiles/i);
  assert.doesNotMatch(sql, /DELETE FROM auth\.users/i);
});

test('Bug 1 Account Reset bypasses deposit-deletion block safely via app.ovelis_reset_user_data, preserves profile, and isolates users', async () => {
  apiOptimization.invalidateCache();

  interface DbState {
    profiles: Array<{ id: string; display_name: string; avatar_url: string | null }>;
    user_settings: Array<Record<string, any>>;
    salary_configs: Array<Record<string, any>>;
    expenses: Array<Record<string, any>>;
    incomes: Array<Record<string, any>>;
    attendance_records: Array<Record<string, any>>;
    salary_payouts: Array<Record<string, any>>;
    goals: Array<Record<string, any>>;
    savings_goals: Array<Record<string, any>>;
    savings_transactions: Array<Record<string, any>>;
    notes: Array<Record<string, any>>;
  }

  const db: DbState = {
    profiles: [
      { id: USER_A, display_name: 'Musthafa', avatar_url: null },
      { id: USER_B, display_name: 'Other User', avatar_url: null }
    ],
    user_settings: [
      {
        user_id: USER_A,
        currency_code: 'USD',
        date_format: 'MM/DD/YYYY',
        week_starts_on: 'sunday',
        expense_categories: ['Food & Dining', 'CustomCat', 'Debt'],
        income_sources: ['Salary', 'Bonus'],
        dashboard_widgets: []
      },
      {
        user_id: USER_B,
        currency_code: 'EUR',
        date_format: 'YYYY-MM-DD',
        week_starts_on: 'monday',
        expense_categories: ['Food & Dining', 'Debt'],
        income_sources: ['Salary'],
        dashboard_widgets: []
      }
    ],
    salary_configs: [
      { user_id: USER_A, currency_code: 'USD', daily_base_salary: 650 },
      { user_id: USER_B, currency_code: 'EUR', daily_base_salary: 800 }
    ],
    expenses: [
      {
        id: 'exp-a-1',
        user_id: USER_A,
        title: 'Loan installment',
        amount: 2500,
        category: 'Debt',
        expense_date: '2026-12-01',
        expense_time: '10:00:00',
        payment_method: 'Bank Transfer',
        notes: null,
        is_recurring: false,
        recurrence_frequency: null,
        created_at: '2026-12-01T10:00:00Z'
      },
      {
        id: 'exp-b-1',
        user_id: USER_B,
        title: 'Other expense',
        amount: 500,
        category: 'Other',
        expense_date: '2026-12-01',
        expense_time: '10:00:00',
        payment_method: 'Cash',
        notes: null,
        is_recurring: false,
        recurrence_frequency: null,
        created_at: '2026-12-01T10:00:00Z'
      }
    ],
    incomes: [
      {
        id: 'inc-a-1',
        user_id: USER_A,
        title: 'Salary',
        amount: 25000,
        source: 'Salary',
        income_date: '2026-12-01',
        income_time: '09:00:00',
        notes: null,
        created_at: '2026-12-01T09:00:00Z'
      }
    ],
    attendance_records: [
      {
        id: 'att-a-1',
        user_id: USER_A,
        attendance_date: '2026-12-01',
        status: 'present',
        day_type: 'full_day',
        daily_base_salary: 650,
        calculated_salary: 650,
        created_at: '2026-12-01T18:00:00Z'
      }
    ],
    salary_payouts: [],
    goals: [
      {
        id: 'goal-a-1',
        user_id: USER_A,
        title: 'MacBook Pro',
        description: '',
        category: 'Personal',
        target_amount: 10000,
        target_date: null,
        priority: 'medium',
        status: 'in_progress',
        progress_percentage: 35,
        savings_goal_id: 'sg-a-1',
        created_at: '2026-12-01T08:00:00Z'
      },
      {
        id: 'goal-b-1',
        user_id: USER_B,
        title: 'User B Goal',
        description: '',
        category: 'Personal',
        target_amount: 5000,
        target_date: null,
        priority: 'medium',
        status: 'in_progress',
        progress_percentage: 20,
        savings_goal_id: 'sg-b-1',
        created_at: '2026-12-01T08:00:00Z'
      }
    ],
    savings_goals: [
      {
        id: 'sg-a-1',
        user_id: USER_A,
        name: 'MacBook Pro',
        target_amount: 10000,
        current_balance: 3500,
        notes: '',
        created_at: '2026-12-01T08:00:00Z'
      },
      {
        id: 'sg-b-1',
        user_id: USER_B,
        name: 'User B Goal',
        target_amount: 5000,
        current_balance: 1000,
        notes: '',
        created_at: '2026-12-01T08:00:00Z'
      }
    ],
    savings_transactions: [
      {
        id: 'stx-a-dep',
        savings_goal_id: 'sg-a-1',
        user_id: USER_A,
        transaction_type: 'deposit',
        amount: 5000,
        transaction_date: '2026-12-01',
        notes: 'Initial deposit',
        created_at: '2026-12-01T08:05:00Z'
      },
      {
        id: 'stx-a-wdr',
        savings_goal_id: 'sg-a-1',
        user_id: USER_A,
        transaction_type: 'withdrawal',
        amount: 1500,
        transaction_date: '2026-12-02',
        notes: 'Partial use',
        created_at: '2026-12-02T08:05:00Z'
      },
      {
        id: 'stx-b-dep',
        savings_goal_id: 'sg-b-1',
        user_id: USER_B,
        transaction_type: 'deposit',
        amount: 1000,
        transaction_date: '2026-12-01',
        notes: 'Keep me',
        created_at: '2026-12-01T08:05:00Z'
      }
    ],
    notes: [{ id: 'note-a-1', user_id: USER_A, title: 'Plan A' }]
  };

  let resetFlagLocal = false;

  const deleteSavingsTxWithTriggerCheck = (filterFn: (row: Record<string, any>) => boolean) => {
    const victims = db.savings_transactions.filter(filterFn);
    const survivors = db.savings_transactions.filter((r) => !filterFn(r));

    if (!resetFlagLocal) {
      for (const victim of victims) {
        if (victim.transaction_type === 'deposit') {
          const remainingTotal = survivors
            .filter((r) => r.savings_goal_id === victim.savings_goal_id)
            .reduce((sum, r) => sum + (r.transaction_type === 'deposit' ? Number(r.amount) : -Number(r.amount)), 0);
          if (remainingTotal < 0) {
            return {
              data: null,
              error: { message: 'Cannot remove this deposit because funds have already been withdrawn.' }
            };
          }
        }
      }
    }

    db.savings_transactions = survivors;
    return { data: victims.map((v) => ({ id: v.id })), error: null };
  };

  const mockClient: any = {
    auth: {
      async getSession() {
        return {
          data: {
            session: {
              user: { id: USER_A, email: 'musthafa@ovelis.test', user_metadata: { display_name: 'Musthafa' } }
            }
          },
          error: null
        };
      }
    },
    async rpc(fn: string) {
      if (fn === 'xos_reset_user_data') {
        resetFlagLocal = true;
        try {
          db.notes = db.notes.filter((r) => r.user_id !== USER_A);
          db.expenses = db.expenses.filter((r) => r.user_id !== USER_A);
          db.incomes = db.incomes.filter((r) => r.user_id !== USER_A);
          db.attendance_records = db.attendance_records.filter((r) => r.user_id !== USER_A);
          db.salary_payouts = db.salary_payouts.filter((r) => r.user_id !== USER_A);
          const delRes = deleteSavingsTxWithTriggerCheck((r) => r.user_id === USER_A);
          if (delRes.error) return delRes;
          db.savings_goals = db.savings_goals.filter((r) => r.user_id !== USER_A);
          db.goals = db.goals.filter((r) => r.user_id !== USER_A);
          db.salary_configs = db.salary_configs.filter((r) => r.user_id !== USER_A);
          db.user_settings = db.user_settings.map((s) =>
            s.user_id === USER_A
              ? {
                  ...s,
                  currency_code: 'INR',
                  date_format: 'YYYY-MM-DD',
                  week_starts_on: 'monday',
                  expense_categories: [
                    'Food & Dining', 'Housing', 'Utilities', 'Transport',
                    'Entertainment', 'Shopping', 'Health & Fitness', 'Education',
                    'Subscriptions', 'Debt', 'Other'
                  ],
                  income_sources: ['Salary', 'Freelance', 'Business', 'Gifts', 'Investments', 'Other']
                }
              : s
          );
          return { data: { success: true }, error: null };
        } finally {
          resetFlagLocal = false;
        }
      }
      return { data: null, error: { message: `Unknown RPC ${fn}` } };
    },
    from(table: keyof DbState) {
      const filters: Array<{ col: string; val: any }> = [];
      let op: 'select' | 'delete' = 'select';
      let singleMode: 'none' | 'single' | 'maybeSingle' = 'none';
      const execute = async () => {
        const rows = db[table] || [];
        const matches = (r: Record<string, any>) => filters.every((f) => r[f.col] === f.val);
        if (op === 'delete') {
          if (table === 'savings_transactions') {
            return deleteSavingsTxWithTriggerCheck(matches);
          }
          const deleted = rows.filter(matches);
          (db[table] as any) = rows.filter((r) => !matches(r));
          return { data: deleted, error: null };
        }
        const filtered = rows.filter(matches);
        if (singleMode === 'maybeSingle') return { data: filtered[0] ?? null, error: null };
        if (singleMode === 'single') {
          return filtered[0] ? { data: filtered[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'Not found' } };
        }
        return { data: filtered, error: null };
      };
      const builder: any = {
        select() { return builder; },
        delete() { op = 'delete'; return builder; },
        eq(col: string, val: any) { filters.push({ col, val }); return builder; },
        gte() { return builder; },
        lte() { return builder; },
        is() { return builder; },
        order() { return builder; },
        limit() { return builder; },
        single() { singleMode = 'single'; return builder; },
        maybeSingle() { singleMode = 'maybeSingle'; return builder; },
        then(onFulfilled: any, onRejected: any) { return execute().then(onFulfilled, onRejected); }
      };
      return builder;
    }
  };

  configureRepositoryBackendForTests(mockClient as SupabaseClient, true);
  try {
    repository.setActiveUserId(USER_A);
    await repository.fetchAllUserData(USER_A);

    assert.equal(repository.getExpenses().length, 1);
    assert.equal(repository.getSavingsTransactions().length, 2);
    assert.equal(repository.getSettings().currency, 'USD');

    // Non-reset deletion of deposit while withdrawal depends on it MUST still fail
    await assert.rejects(
      () => repository.deleteSavingsTransaction('stx-a-dep'),
      /Cannot remove this deposit because funds have already been withdrawn/
    );
    assert.equal(repository.getSavingsTransactions().length, 2);

    // Account Reset uses app.ovelis_reset_user_data and succeeds cleanly
    await repository.resetUserData();

    assert.equal(repository.getExpenses().length, 0);
    assert.equal(repository.getIncomes().length, 0);
    assert.equal(repository.getGoals().length, 0);
    assert.equal(repository.getSavingsGoals().length, 0);
    assert.equal(repository.getSavingsTransactions().length, 0);
    assert.equal(repository.getAttendance().length, 0);
    assert.equal(repository.getSalaryPayouts().length, 0);

    // Profile, session, and default categories (including Debt) preserved/restored
    const postReset = repository.getSettings();
    assert.equal(postReset.profile.name, 'Musthafa');
    assert.equal(postReset.profile.email, 'musthafa@ovelis.test');
    assert.equal(postReset.currency, 'INR');
    assert.equal(postReset.salaryConfig.isConfigured, false);
    assert.equal(postReset.salaryConfig.dailyBaseSalary, undefined);
    assert.ok(postReset.customExpenseCategories.includes('Debt'));

    // User B data completely isolated & untouched
    assert.equal(db.expenses.filter((e) => e.user_id === USER_B).length, 1);
    assert.equal(db.savings_transactions.filter((t) => t.user_id === USER_B).length, 1);
    assert.equal(db.goals.filter((g) => g.user_id === USER_B).length, 1);
  } finally {
    repository.clearAllData();
    configureRepositoryBackendForTests(null, null);
  }
});

test('Bug 2 >= 5 consecutive Expense, Income, and SavingsTransaction adds succeed cleanly with zero duplicates and recover after error', async () => {
  apiOptimization.invalidateCache();
  let seq = 0;
  let shouldFailNextExpense = false;
  const dbExpenses: Array<Record<string, any>> = [];
  const dbIncomes: Array<Record<string, any>> = [
    {
      id: 'inc-opening',
      user_id: USER_A,
      title: 'Opening Cash Balance',
      amount: 1000,
      source: 'Salary',
      payment_method: 'Cash',
      income_date: '2026-12-01',
      income_time: '09:00:00',
      notes: '',
      created_at: '2026-12-01T09:00:00Z'
    }
  ];
  const dbSavingsGoals: Array<Record<string, any>> = [
    {
      id: 'sg-seq-1',
      user_id: USER_A,
      name: 'Travel Fund',
      target_amount: 10000,
      current_balance: 0,
      notes: '',
      created_at: '2026-12-01T00:00:00Z'
    }
  ];
  const dbSavingsTxs: Array<Record<string, any>> = [];

  const mockClient: any = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: USER_A, email: 'user@ovelis.test' } } }, error: null };
      }
    },
    from(table: string) {
      let op: 'select' | 'insert' = 'select';
      let payload: any = null;
      const filters: Array<{ col: string; val: any }> = [];
      let singleMode: 'none' | 'single' | 'maybeSingle' = 'none';

      const execute = async () => {
        if (op === 'insert') {
          seq += 1;
          if (table === 'expenses') {
            if (shouldFailNextExpense) {
              shouldFailNextExpense = false;
              return { data: null, error: { message: 'Simulated database error' } };
            }
            const row = {
              id: `exp-${seq}`,
              ...payload,
              created_at: new Date(Date.UTC(2026, 11, 3, 10, 0, seq)).toISOString()
            };
            dbExpenses.push(row);
            return { data: row, error: null };
          }
          if (table === 'incomes') {
            const row = {
              id: `inc-${seq}`,
              ...payload,
              created_at: new Date(Date.UTC(2026, 11, 3, 11, 0, seq)).toISOString()
            };
            dbIncomes.push(row);
            return { data: row, error: null };
          }
          if (table === 'savings_transactions') {
            const row = {
              id: `stx-${seq}`,
              ...payload,
              created_at: new Date(Date.UTC(2026, 11, 3, 12, 0, seq)).toISOString()
            };
            dbSavingsTxs.push(row);
            const sg = dbSavingsGoals.find((g) => g.id === payload.savings_goal_id);
            if (sg) {
              sg.current_balance += payload.transaction_type === 'deposit' ? Number(payload.amount) : -Number(payload.amount);
            }
            return { data: row, error: null };
          }
        }

        const source =
          table === 'expenses'
            ? dbExpenses
            : table === 'incomes'
              ? dbIncomes
              : table === 'savings_goals'
                ? dbSavingsGoals
                : table === 'savings_transactions'
                  ? dbSavingsTxs
                  : [];
        const matched = source.filter((r) => filters.every((f) => r[f.col] === f.val));
        if (singleMode === 'single') return { data: matched[0] || null, error: null };
        if (singleMode === 'maybeSingle') return { data: matched[0] || null, error: null };
        return { data: matched, error: null };
      };

      const builder: any = {
        select() { return builder; },
        insert(p: any) { op = 'insert'; payload = p; return builder; },
        eq(col: string, val: any) { filters.push({ col, val }); return builder; },
        order() { return builder; },
        limit() { return builder; },
        is() { return builder; },
        single() { singleMode = 'single'; return builder; },
        maybeSingle() { singleMode = 'maybeSingle'; return builder; },
        then(onFulfilled: any, onRejected: any) { return execute().then(onFulfilled, onRejected); }
      };
      return builder;
    }
  };

  configureRepositoryBackendForTests(mockClient as SupabaseClient, true);
  try {
    repository.setActiveUserId(USER_A);
    await repository.fetchAllUserData(USER_A);

    // 5 consecutive Expenses (including Debt & same-date entries)
    for (let i = 1; i <= 5; i++) {
      await repository.addExpense({
        title: `Consecutive Expense ${i}`,
        amount: 100 * i,
        category: i === 3 ? 'Debt' : 'Food & Dining',
        date: '2026-12-03',
        paymentMethod: 'Credit Card',
        notes: ''
      });
    }
    assert.equal(dbExpenses.length, 5);
    assert.equal(repository.getExpenses().length, 5);
    assert.equal(new Set(repository.getExpenses().map((e) => e.id)).size, 5);
    assert.equal(repository.getExpenses().filter((e) => e.category === 'Debt').length, 1);

    // Simulated failure on 6th add does not corrupt state, and immediate retry succeeds
    shouldFailNextExpense = true;
    await assert.rejects(
      () =>
        repository.addExpense({
          title: 'Fails Once',
          amount: 250,
          category: 'Other',
          date: '2026-12-03',
          paymentMethod: 'Cash',
          notes: ''
        }),
      /Simulated database error/
    );
    assert.equal(repository.getExpenses().length, 5);

    await repository.addExpense({
      title: 'Retry Succeeds 6',
      amount: 250,
      category: 'Other',
      date: '2026-12-03',
      paymentMethod: 'Cash',
      notes: ''
    });
    assert.equal(repository.getExpenses().length, 6);

    // 5 consecutive Income adds
    for (let i = 1; i <= 5; i++) {
      await repository.addIncome({
        title: `Consecutive Income ${i}`,
        amount: 1000 * i,
        source: 'Salary',
        date: '2026-12-03',
        notes: ''
      });
    }
    assert.equal(dbIncomes.length, 6);
    assert.equal(repository.getIncomes().length, 6);

    // 5 consecutive Goal deposits + 1 withdrawal
    for (let i = 1; i <= 5; i++) {
      await repository.addSavingsTransaction({
        savingsGoalId: 'sg-seq-1',
        amount: 500,
        type: 'deposit',
        date: '2026-12-03',
        note: `Step ${i}`
      });
    }
    await repository.addSavingsTransaction({
      savingsGoalId: 'sg-seq-1',
      amount: 400,
      type: 'withdrawal',
      date: '2026-12-03',
      note: 'Partial pull'
    });
    assert.equal(dbSavingsTxs.length, 6);
    assert.equal(repository.getSavingsGoals()[0].currentAmount, 2100);
  } finally {
    repository.clearAllData();
    configureRepositoryBackendForTests(null, null);
  }
});

test('Bug 2 apiOptimization.createOptimizedFetch never coalesces or caches POST mutations across consecutive calls', async () => {
  const originalFetch = globalThis.fetch;
  let networkPostCount = 0;
  globalThis.fetch = (async (_input: any, init?: RequestInit) => {
    if ((init?.method || 'GET').toUpperCase() === 'POST') {
      const requestSeq = ++networkPostCount;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(JSON.stringify({ id: `row-${requestSeq}` }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response('[]', { status: 200 });
  }) as typeof fetch;

  try {
    const optFetch = apiOptimization.createOptimizedFetch(5000, 10000);
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map(async (n) => {
        const res = await optFetch('https://example.supabase.co/rest/v1/expenses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-123' },
          body: JSON.stringify({ title: `Item ${n}` })
        });
        return res.json();
      })
    );
    assert.equal(networkPostCount, 5);
    assert.deepEqual(
      results.map((r) => r.id),
      ['row-1', 'row-2', 'row-3', 'row-4', 'row-5']
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Bug 3 buildDashboardRecentActivity includes Goal Deposits & Withdrawals, resolves names, sorts descending, and keeps financial totals invariant', () => {
  const goals: Goal[] = [
    {
      id: 'g-active',
      title: 'Emergency Reserve',
      description: '',
      category: 'Financial',
      targetAmount: 20000,
      priority: 'High',
      status: 'In Progress',
      progressPercentage: 25,
      createdAt: '2026-11-01T00:00:00Z',
      savingsGoalId: 'sg-active'
    },
    {
      id: 'g-archived',
      title: 'Archived Vacation',
      description: '',
      category: 'Travel',
      targetAmount: 10000,
      priority: 'Low',
      status: 'Archived',
      progressPercentage: 50,
      createdAt: '2026-10-01T00:00:00Z',
      savingsGoalId: 'sg-archived'
    }
  ];

  const savingsGoals: SavingsGoal[] = [
    {
      id: 'sg-active',
      name: 'Emergency Reserve',
      targetAmount: 20000,
      currentAmount: 3500,
      createdAt: '2026-11-01T00:00:00Z'
    }
  ];

  const savingsTransactions: SavingsTransaction[] = [
    {
      id: 'stx-1',
      savingsGoalId: 'sg-active',
      amount: 5000,
      type: 'deposit',
      date: '2026-12-03',
      note: 'Bonus savings',
      createdAt: '2026-12-03T10:00:00Z'
    },
    {
      id: 'stx-2',
      savingsGoalId: 'sg-active',
      amount: 1500,
      type: 'withdrawal',
      date: '2026-12-03',
      note: 'Medical co-pay',
      createdAt: '2026-12-03T12:00:00Z'
    },
    {
      id: 'stx-3',
      savingsGoalId: 'sg-archived',
      amount: 800,
      type: 'deposit',
      date: '2026-12-02',
      note: '',
      createdAt: '2026-12-02T09:00:00Z'
    },
    {
      id: 'stx-4',
      savingsGoalId: 'sg-missing-completely',
      amount: 300,
      type: 'deposit',
      date: '2026-12-01',
      note: '',
      createdAt: '2026-12-01T09:00:00Z'
    }
  ];

  const expenses: Expense[] = [
    {
      id: 'exp-1',
      title: 'Credit Card Bill',
      amount: 2200,
      category: 'Debt',
      date: '2026-12-03',
      paymentMethod: 'Bank Transfer',
      notes: '',
      createdAt: '2026-12-03T11:00:00Z'
    }
  ];

  const incomes: Income[] = [
    {
      id: 'inc-1',
      title: 'Freelance Retainer',
      amount: 15000,
      source: 'Freelance',
      date: '2026-12-03',
      paymentMethod: 'Bank Transfer',
      notes: '',
      createdAt: '2026-12-03T08:00:00Z'
    }
  ];

  const activity = buildDashboardRecentActivity({
    expenses,
    incomes,
    savingsTransactions,
    savingsGoals,
    goals
  });

  assert.equal(activity.length, 6);
  // Descending by date, then createdAt
  assert.equal(activity[0].id, 'savings:stx-2');
  assert.equal(activity[0].type, 'savings_withdrawal');
  assert.equal(activity[0].title, 'Withdrawn from Emergency Reserve');
  assert.equal(activity[0].amount, -1500);
  assert.equal(activity[0].category, 'Goal Withdrawal · Medical co-pay');

  assert.equal(activity[1].id, 'expense:exp-1');
  assert.equal(activity[1].type, 'expense');
  assert.equal(activity[1].amount, -2200);

  assert.equal(activity[2].id, 'savings:stx-1');
  assert.equal(activity[2].type, 'savings_deposit');
  assert.equal(activity[2].title, 'Added to Emergency Reserve');
  assert.equal(activity[2].amount, 5000);

  assert.equal(activity[3].id, 'income:inc-1');
  assert.equal(activity[3].type, 'income');
  assert.equal(activity[3].amount, 15000);

  // Resolves goal title fallback from goals when savingsGoals omitted archived entry
  assert.equal(activity[4].title, 'Added to Archived Vacation');
  assert.equal(activity[4].amount, 800);

  // Falls back cleanly to 'Saved Goal' when both goal & savingsGoal are missing
  assert.equal(activity[5].title, 'Added to Saved Goal');
  assert.equal(activity[5].category, 'Goal Contribution');

  // Verify calculateFinancialTotals keeps income/expense totals untouched by savings transfers
  const totals = calculateFinancialTotals(incomes, expenses, savingsGoals, savingsTransactions);
  assert.equal(totals.totalIncome, 15000);
  assert.equal(totals.totalExpenses, 2200);
  // currentSavingsBalance reflects active savingsGoals (3500), while netSavingsTransfer sums all savingsTransactions (5000 - 1500 + 800 + 300 = 4600)
  assert.equal(totals.currentSavingsBalance, 3500);
  assert.equal(totals.availableBalance, 15000 - 2200 - 4600);
});
