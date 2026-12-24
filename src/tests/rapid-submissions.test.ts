import test from 'node:test';
import assert from 'node:assert/strict';
import {
  configureRepositoryBackendForTests,
  repository
} from '../services/repository';

test('Rapid 10 sequential Expense and Income submissions succeed without hanging or duplicating', async () => {
  configureRepositoryBackendForTests(null, false);
  repository.saveExpenses([]);
  repository.saveIncomes([]);

  repository.saveIncomes([
    {
      id: 'inc-opening-rapid',
      title: 'Opening Cash',
      amount: 5000,
      source: 'Salary',
      paymentMethod: 'Cash',
      date: '2026-12-01',
      createdAt: '2026-12-01T09:00:00Z'
    }
  ]);

  // 10 sequential expense submissions
  for (let i = 1; i <= 10; i++) {
    const exp = await repository.addExpense({
      title: `Rapid Expense ${i}`,
      amount: i * 15.5,
      category: 'Food & Dining',
      date: '2026-12-05',
      paymentMethod: 'Cash',
      notes: `Test expense item #${i}`
    });
    assert.equal(exp.title, `Rapid Expense ${i}`);
    assert.equal(exp.amount, i * 15.5);
  }

  // 10 sequential income submissions
  for (let i = 1; i <= 10; i++) {
    const inc = await repository.addIncome({
      title: `Rapid Income ${i}`,
      amount: i * 250,
      source: 'Salary',
      date: '2026-12-05',
      notes: `Test income item #${i}`
    });
    assert.equal(inc.title, `Rapid Income ${i}`);
    assert.equal(inc.amount, i * 250);
  }

  assert.equal(repository.getExpenses().length, 10);
  assert.equal(repository.getIncomes().length, 11);

  // Verify unique IDs and no duplicates
  const expenseIds = new Set(repository.getExpenses().map(e => e.id));
  const incomeIds = new Set(repository.getIncomes().map(i => i.id));
  assert.equal(expenseIds.size, 10);
  assert.equal(incomeIds.size, 11);
});

test('Concurrent rapid parallel Expense submissions succeed without race condition locks', async () => {
  configureRepositoryBackendForTests(null, false);
  repository.saveExpenses([]);
  repository.saveIncomes([
    {
      id: 'inc-opening-parallel',
      title: 'Opening Wallet',
      amount: 5000,
      source: 'Salary',
      paymentMethod: 'Digital Wallet',
      date: '2026-12-01',
      createdAt: '2026-12-01T09:00:00Z'
    }
  ]);

  const promises = Array.from({ length: 5 }, (_, i) =>
    repository.addExpense({
      title: `Parallel Expense ${i + 1}`,
      amount: 100 + i,
      category: 'Shopping',
      date: '2026-12-05',
      paymentMethod: 'Digital Wallet'
    })
  );

  const results = await Promise.all(promises);
  assert.equal(results.length, 5);
  assert.equal(repository.getExpenses().length, 5);
});

test('Scalability: 120 sequential Expense and 120 Income submissions succeed in one session without hangs or duplicates', async () => {
  configureRepositoryBackendForTests(null, false);
  repository.saveExpenses([]);
  repository.saveIncomes([
    {
      id: 'inc-opening-120',
      title: 'Opening Wallet Reserve',
      amount: 50000,
      source: 'Salary',
      paymentMethod: 'Digital Wallet',
      date: '2026-12-01',
      createdAt: '2026-12-01T09:00:00Z'
    }
  ]);

  let expectedExpenseTotal = 0;
  let expectedIncomeTotal = 50000;

  for (let i = 1; i <= 120; i++) {
    const expAmt = Number((10 + (i % 17) * 1.25).toFixed(2));
    expectedExpenseTotal += expAmt;
    const exp = await repository.addExpense({
      title: `Session Expense #${i}`,
      amount: expAmt,
      category: i % 2 === 0 ? 'Food & Dining' : 'Utilities',
      date: '2026-12-07',
      paymentMethod: 'Digital Wallet'
    });
    assert.equal(exp.title, `Session Expense #${i}`);

    const incAmt = Number((100 + i * 5).toFixed(2));
    expectedIncomeTotal += incAmt;
    const inc = await repository.addIncome({
      title: `Session Income #${i}`,
      amount: incAmt,
      source: i % 2 === 0 ? 'Salary' : 'Freelance',
      date: '2026-12-07'
    });
    assert.equal(inc.title, `Session Income #${i}`);
  }

  const expenses = repository.getExpenses();
  const incomes = repository.getIncomes();
  assert.equal(expenses.length, 120);
  assert.equal(incomes.length, 121);
  assert.equal(new Set(expenses.map(e => e.id)).size, 120);
  assert.equal(new Set(incomes.map(i => i.id)).size, 121);

  const actualExpTotal = expenses.reduce((sum, e) => sum + e.amount, 0);
  const actualIncTotal = incomes.reduce((sum, i) => sum + i.amount, 0);
  assert.ok(Math.abs(actualExpTotal - expectedExpenseTotal) < 0.05);
  assert.ok(Math.abs(actualIncTotal - expectedIncomeTotal) < 0.05);
});

test('Supabase transient failure recovery reconciles committed inserts without duplicate rows and retries real drops', async (t) => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const dbRows: Record<string, any[]> = { expenses: [], incomes: [] };
  const insertAttempts = { expenses: 0, incomes: 0 };

  const createMockSupabase = (mode: 'commit_then_drop' | 'drop_then_succeed') =>
    ({
      auth: {
        async getSession() {
          return { data: { session: { user: { id: userId } } }, error: null };
        }
      },
      from(table: 'expenses' | 'incomes') {
        const filters: Record<string, unknown> = {};
        let insertPayload: any = null;
        return {
          insert(payload: any) {
            insertPayload = payload;
            return this;
          },
          select() {
            if (insertPayload) {
              return {
                async single() {
                  insertAttempts[table] += 1;
                  const attempt = insertAttempts[table];
                  if (mode === 'commit_then_drop' && attempt === 1) {
                    const committedRow = {
                      id: `${table}_committed_${attempt}`,
                      ...insertPayload,
                      created_at: new Date().toISOString()
                    };
                    dbRows[table].push(committedRow);
                    throw new TypeError('Load failed');
                  }
                  if (mode === 'drop_then_succeed' && attempt === 1) {
                    throw new TypeError('Load failed');
                  }
                  const newRow = {
                    id: `${table}_row_${attempt}`,
                    ...insertPayload,
                    created_at: new Date().toISOString()
                  };
                  dbRows[table].push(newRow);
                  return { data: newRow, error: null };
                }
              };
            }
            return this;
          },
          eq(col: string, val: unknown) {
            filters[col] = val;
            return this;
          },
          order() {
            return this;
          },
          async limit() {
            const rows = dbRows[table].filter(r =>
              Object.entries(filters).every(([k, v]) => r[k] === v)
            );
            return { data: rows.slice().reverse(), error: null };
          }
        };
      }
    }) as any;

  t.after(() => {
    configureRepositoryBackendForTests(null, false);
    repository.clearUserData();
  });

  await t.test('Reconciles already-committed Expense and Income on Load failed without firing duplicate second insert', async () => {
    dbRows.expenses = [];
    dbRows.incomes = [];
    insertAttempts.expenses = 0;
    insertAttempts.incomes = 0;

    configureRepositoryBackendForTests(createMockSupabase('commit_then_drop'), true);
    repository.saveExpenses([]);
    repository.saveIncomes([
      {
        id: 'inc-opening-reconcile',
        title: 'Opening Cash',
        amount: 5000,
        source: 'Salary',
        paymentMethod: 'Cash',
        date: '2026-12-01',
        createdAt: '2026-12-01T09:00:00Z'
      }
    ]);

    const savedExpense = await repository.addExpense({
      title: 'Airport Taxi',
      amount: 450,
      category: 'Travel',
      date: '2026-12-07',
      paymentMethod: 'Cash'
    });
    const savedIncome = await repository.addIncome({
      title: 'Design Retainer',
      amount: 12000,
      source: 'Freelance',
      date: '2026-12-07'
    });

    assert.equal(savedExpense.id, 'expenses_committed_1');
    assert.equal(savedIncome.id, 'incomes_committed_1');
    assert.equal(insertAttempts.expenses, 1);
    assert.equal(insertAttempts.incomes, 1);
    assert.equal(dbRows.expenses.length, 1);
    assert.equal(dbRows.incomes.length, 1);
  });

  await t.test('Retries and succeeds cleanly when first network attempt fails before commit', async () => {
    dbRows.expenses = [];
    dbRows.incomes = [];
    insertAttempts.expenses = 0;
    insertAttempts.incomes = 0;

    configureRepositoryBackendForTests(createMockSupabase('drop_then_succeed'), true);
    repository.saveExpenses([]);
    repository.saveIncomes([
      {
        id: 'inc-opening-retry',
        title: 'Opening Cash',
        amount: 5000,
        source: 'Salary',
        paymentMethod: 'Cash',
        date: '2026-12-01',
        createdAt: '2026-12-01T09:00:00Z'
      }
    ]);

    const savedExpense = await repository.addExpense({
      title: 'Coffee',
      amount: 120,
      category: 'Food & Dining',
      date: '2026-12-07',
      paymentMethod: 'Cash'
    });

    assert.equal(savedExpense.id, 'expenses_row_2');
    assert.equal(insertAttempts.expenses, 2);
    assert.equal(dbRows.expenses.length, 1);
  });
});

