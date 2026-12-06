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
  assert.equal(repository.getIncomes().length, 10);

  // Verify unique IDs and no duplicates
  const expenseIds = new Set(repository.getExpenses().map(e => e.id));
  const incomeIds = new Set(repository.getIncomes().map(i => i.id));
  assert.equal(expenseIds.size, 10);
  assert.equal(incomeIds.size, 10);
});

test('Concurrent rapid parallel Expense submissions succeed without race condition locks', async () => {
  configureRepositoryBackendForTests(null, false);
  repository.saveExpenses([]);
  repository.saveIncomes([]);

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
