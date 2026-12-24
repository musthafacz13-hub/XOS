import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  calculateFinancialTotals,
  filterTransactionsByDateBounds
} from '../utils/calculations';
import { repository } from '../services/repository';
import { getTodayString } from '../utils/formatters';
import type { Expense, Income, SavingsGoal, SavingsTransaction } from '../types';

test('Dashboard Outflow: Income 7,800, Expenses 5,727, Goal allocation 2,000 yields Available 73, Expense Summary 5,727, Total Outflow 7,727', () => {
  const incomes: Income[] = [
    {
      id: 'inc-1',
      title: 'Monthly Income',
      amount: 7800,
      source: 'Salary',
      paymentMethod: 'Bank Transfer',
      date: '2026-12-05',
      createdAt: '2026-12-05T10:00:00Z'
    }
  ];
  const expenses: Expense[] = [
    {
      id: 'exp-1',
      title: 'Living Expenses',
      amount: 5727,
      category: 'Housing',
      date: '2026-12-06',
      paymentMethod: 'Bank Transfer',
      createdAt: '2026-12-06T12:00:00Z'
    }
  ];
  const savingsGoals: SavingsGoal[] = [
    {
      id: 'sg-1',
      name: 'Goal Reserve',
      targetAmount: 10000,
      currentAmount: 2000,
      createdAt: '2026-12-05'
    }
  ];
  const savingsTransactions: SavingsTransaction[] = [
    {
      id: 'stx-1',
      savingsGoalId: 'sg-1',
      amount: 2000,
      type: 'deposit',
      date: '2026-12-05',
      note: 'Direct Goal Allocation',
      createdAt: '2026-12-05T10:05:00Z'
    }
  ];

  const totals = calculateFinancialTotals(incomes, expenses, savingsGoals, savingsTransactions);

  assert.equal(totals.totalIncome, 7800);
  // Actual Expense Summary remains completely separate
  assert.equal(totals.totalExpenses, 5727);
  // Savings Reserves stays accurate
  assert.equal(totals.currentSavingsBalance, 2000);
  // Goal/Savings Allocation tracked explicitly
  assert.equal(totals.totalSavingsDeposits, 2000);
  assert.equal(totals.totalSavingsWithdrawals, 0);
  assert.equal(totals.netSavingsTransfer, 2000);
  assert.equal(totals.goalAllocations, 2000);
  // Available Money = (Cash + Bank + Digital Wallet = 2,073) - Reserved Goals/Savings (2,000) = 73
  assert.equal(totals.availableBalance, 73);
  // Total Outflow = Expenses (5,727) + Goal Allocations (2,000) = 7,727
  assert.equal(totals.totalOutflow, 7727);
  // Cash reconciliation: Income - Total Outflow = Available Money
  assert.equal(totals.totalIncome - totals.totalOutflow, totals.availableBalance);
  assert.equal(
    totals.accountBalances.cash +
      totals.accountBalances.bank +
      totals.accountBalances.digitalWallet -
      totals.netSavingsTransfer,
    totals.availableBalance
  );
});

test('Dashboard Outflow: Pure Income -> Goal allocation (10,000 Income, 2,000 Goal allocation, 0 Expenses)', () => {
  const incomes: Income[] = [
    { id: 'i1', title: 'Client Payment', amount: 10000, source: 'Freelance', date: '2026-12-07', createdAt: '' }
  ];
  const expenses: Expense[] = [];
  const savingsGoals: SavingsGoal[] = [
    { id: 'sg1', name: 'Emergency Buffer', targetAmount: 20000, currentAmount: 2000, createdAt: '' }
  ];
  const savingsTransactions: SavingsTransaction[] = [
    { id: 'stx1', savingsGoalId: 'sg1', amount: 2000, type: 'deposit', date: '2026-12-07', createdAt: '' }
  ];

  const totals = calculateFinancialTotals(incomes, expenses, savingsGoals, savingsTransactions);

  assert.equal(totals.totalIncome, 10000);
  assert.equal(totals.totalExpenses, 0);
  assert.equal(totals.goalAllocations, 2000);
  assert.equal(totals.totalOutflow, 2000);
  assert.equal(totals.currentSavingsBalance, 2000);
  assert.equal(totals.availableBalance, 8000);
});

test('Dashboard Outflow: Repository goal creation & savings deposit create zero duplicate expenses while updating Total Outflow', async () => {
  repository.clearUserData();
  const today = getTodayString();

  await repository.addIncome({
    title: 'Salary Credit',
    amount: 7800,
    source: 'Salary',
    paymentMethod: 'Bank Transfer',
    date: today,
    time: '09:00',
    notes: ''
  });

  await repository.addExpense({
    title: 'Monthly Bills',
    amount: 5727,
    category: 'Bills & Utilities',
    date: today,
    time: '11:00',
    paymentMethod: 'Bank Transfer',
    notes: ''
  });

  const goal = await repository.addGoal({
    title: 'Laptop Upgrade',
    description: 'Goal allocation from income',
    category: 'Financial',
    targetAmount: 10000,
    priority: 'High',
    initialDeposit: 0
  });

  await repository.addSavingsTransaction({
    savingsGoalId: goal.savingsGoalId!,
    amount: 2000,
    type: 'deposit',
    date: today,
    note: 'Allocated from income'
  });

  // Ensure NO duplicate expense transactions were created
  const allExpenses = repository.getExpenses();
  assert.equal(allExpenses.length, 1);
  assert.equal(allExpenses[0].amount, 5727);

  const periodRes = await repository.fetchDashboardPeriodData({ preset: 'this_month' }, { forceRefresh: true });
  assert.ok(periodRes.data, 'Dashboard period data must load');

  const periodSavingsTx = filterTransactionsByDateBounds(
    repository.getSavingsTransactions(),
    periodRes.data.startDate,
    periodRes.data.endDate
  );

  const periodTotals = calculateFinancialTotals(
    periodRes.data.incomes,
    periodRes.data.expenses,
    repository.getSavingsGoals(),
    periodSavingsTx
  );

  const globalTotals = calculateFinancialTotals(
    repository.getIncomes(),
    repository.getExpenses(),
    repository.getSavingsGoals(),
    repository.getSavingsTransactions()
  );

  assert.equal(periodTotals.totalIncome, 7800);
  assert.equal(periodTotals.totalExpenses, 5727);
  assert.equal(periodTotals.goalAllocations, 2000);
  assert.equal(periodTotals.totalOutflow, 7727);

  assert.equal(globalTotals.currentSavingsBalance, 2000);
  assert.equal(globalTotals.availableBalance, 73);
  assert.equal(globalTotals.totalOutflow, 7727);

  repository.clearUserData();
});

test('Dashboard Outflow: Period filtering & withdrawal reversal edge cases', () => {
  const incomes: Income[] = [
    { id: 'i-nov', title: 'Nov Salary', amount: 5000, source: 'Salary', paymentMethod: 'Bank Transfer', date: '2026-11-15', createdAt: '' },
    { id: 'i-dec', title: 'Dec Freelance', amount: 7800, source: 'Freelance', paymentMethod: 'Bank Transfer', date: '2026-12-07', createdAt: '' }
  ];
  const expenses: Expense[] = [
    { id: 'e-nov', title: 'Nov Rent', amount: 2000, category: 'Housing', date: '2026-11-15', paymentMethod: 'Bank Transfer', createdAt: '' },
    { id: 'e-dec', title: 'Dec Bills', amount: 5727, category: 'Housing', date: '2026-12-07', paymentMethod: 'Bank Transfer', createdAt: '' }
  ];
  const savingsGoals: SavingsGoal[] = [
    { id: 'sg-1', name: 'Reserve', targetAmount: 10000, currentAmount: 3500, createdAt: '' }
  ];
  const savingsTransactions: SavingsTransaction[] = [
    { id: 'stx-nov', savingsGoalId: 'sg-1', amount: 2000, type: 'deposit', date: '2026-11-15', createdAt: '' },
    // Including ISO timestamp date format normalization
    { id: 'stx-dec-dep', savingsGoalId: 'sg-1', amount: 2000, type: 'deposit', date: '2026-12-07T08:00:00Z', createdAt: '' },
    { id: 'stx-dec-wd', savingsGoalId: 'sg-1', amount: 500, type: 'withdrawal', date: '2026-12-07', createdAt: '' }
  ];

  // Today / Dec 7 period bounds
  const dec7Incomes = filterTransactionsByDateBounds(incomes, '2026-12-07', '2026-12-07');
  const dec7Expenses = filterTransactionsByDateBounds(expenses, '2026-12-07', '2026-12-07');
  const dec7Savings = filterTransactionsByDateBounds(savingsTransactions, '2026-12-07', '2026-12-07');
  const dec7Totals = calculateFinancialTotals(dec7Incomes, dec7Expenses, savingsGoals, dec7Savings);

  assert.equal(dec7Totals.totalIncome, 7800);
  assert.equal(dec7Totals.totalExpenses, 5727);
  // Net Dec 7 goal allocation = 2000 - 500 = 1500
  assert.equal(dec7Totals.goalAllocations, 1500);
  assert.equal(dec7Totals.totalOutflow, 7227);

  // Period where only withdrawal occurred (must not reduce Expenses in Total Outflow)
  const withdrawalOnlyTotals = calculateFinancialTotals(
    [],
    [{ id: 'e-wd', title: 'Food', amount: 400, category: 'Food & Dining', date: '2026-12-08', paymentMethod: 'Cash', createdAt: '' }],
    savingsGoals,
    [{ id: 'stx-wd', savingsGoalId: 'sg-1', amount: 1000, type: 'withdrawal', date: '2026-12-08', createdAt: '' }]
  );
  assert.equal(withdrawalOnlyTotals.goalAllocations, 0);
  assert.equal(withdrawalOnlyTotals.totalExpenses, 400);
  assert.equal(withdrawalOnlyTotals.totalOutflow, 400);

  // Global Available Money remains exact across all time:
  // Incomes (12,800) - Expenses (7,727) - Net Savings (2,000 + 2,000 - 500 = 3,500) = 1,573
  const globalTotals = calculateFinancialTotals(incomes, expenses, savingsGoals, savingsTransactions);
  assert.equal(globalTotals.availableBalance, 1573);
  assert.equal(globalTotals.totalOutflow, 7727 + 3500);
  assert.equal(globalTotals.totalIncome - globalTotals.totalOutflow, globalTotals.availableBalance);
});

test('DashboardView wires period-filtered savings transactions and separates Total Outflow from Expense Summary', () => {
  const dashboardPath = path.resolve(process.cwd(), 'src/components/dashboard/DashboardView.tsx');
  const source = fs.readFileSync(dashboardPath, 'utf8');

  assert.ok(source.includes('filterTransactionsByDateBounds'), 'DashboardView must filter savingsTransactions by active period bounds');
  assert.ok(source.includes('filteredSavingsTransactions'), 'DashboardView must compute filteredSavingsTransactions');
  assert.ok(source.includes('Total Outflow'), 'DashboardView must render Total Outflow');
  assert.ok(source.includes('financialTotals.totalOutflow'), 'DashboardView must bind financialTotals.totalOutflow');
  assert.ok(source.includes('Expense Summary'), 'DashboardView must preserve separate Expense Summary');
  assert.ok(source.includes('financialTotals.totalExpenses'), 'Expense Summary must continue reading totalExpenses');
  assert.ok(!source.includes('>Savings Reserves<'), 'DashboardView must hide the Savings Reserves balance from the summary');
  assert.ok(source.includes('activeSavingsGoals'), 'DashboardView must preserve activeSavingsGoals for accurate accounting');
  assert.ok(source.includes('Available Money'), 'DashboardView must preserve Available Money');
});
