import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  configureRepositoryBackendForTests,
  repository
} from '../services/repository';
import { apiOptimization } from '../services/apiClient';
import { createThrottledRefreshTrigger } from '../utils/refreshScheduler';
import {
  buildWorkspaceTabUrl,
  isValidWorkspaceTab,
  resolveWorkspaceTabFromSearch,
  VALID_WORKSPACE_TABS
} from '../utils/workspaceNavigation';
import { clearAuthUrlParams } from '../utils/authValidation';
import {
  getSectionFetchError,
  SectionErrorState
} from '../components/common/SectionErrorState';
import { getIstTodayString } from '../utils/formatters';
import { AuthProvider } from '../context/AuthContext';
import { LoginView } from '../components/auth/LoginView';
import { WelcomeView } from '../components/welcome/WelcomeView';
import { DashboardView } from '../components/dashboard/DashboardView';
import { ExpensesView } from '../components/expenses/ExpensesView';

const TEST_USER_ID = '11111111-1111-4111-8111-111111111111';

interface QueryLog {
  table: string;
  orders: Array<{ column: string; ascending: boolean }>;
  rangeCalls: Array<{ from: number; to: number }>;
  columns: string;
}

function createPaginatedMockSupabase(
  tableData: Record<string, Array<Record<string, any>>>,
  failingTables: Set<string> = new Set()
): { client: SupabaseClient; queryLogs: QueryLog[] } {
  const queryLogs: QueryLog[] = [];

  const client: any = {
    auth: {
      async getSession() {
        return {
          data: {
            session: {
              user: {
                id: TEST_USER_ID,
                email: 'phase2@ovelis.test',
                created_at: '2026-01-01T00:00:00.000Z'
              }
            }
          },
          error: null
        };
      }
    },
    from(table: string) {
      const log: QueryLog = {
        table,
        orders: [],
        rangeCalls: [],
        columns: '*'
      };
      queryLogs.push(log);

      const filters: Array<{ op: 'eq' | 'gte' | 'lte'; col: string; val: any }> = [];
      let singleMode: 'none' | 'single' | 'maybeSingle' = 'none';
      let rangeBounds: { from: number; to: number } | null = null;

      const execute = async () => {
        if (failingTables.has(table)) {
          return {
            data: null,
            error: { message: `Simulated network failure on ${table}`, code: 'PGRST000' }
          };
        }

        let rows = [...(tableData[table] || [])];
        for (const filter of filters) {
          rows = rows.filter(row => {
            const val = row[filter.col];
            if (filter.op === 'eq') return val === filter.val;
            if (filter.op === 'gte') return String(val) >= String(filter.val);
            if (filter.op === 'lte') return String(val) <= String(filter.val);
            return true;
          });
        }

        if (log.orders.length > 0) {
          rows.sort((a, b) => {
            for (const ord of log.orders) {
              const av = String(a[ord.column] ?? '');
              const bv = String(b[ord.column] ?? '');
              if (av !== bv) {
                const cmp = av < bv ? -1 : 1;
                return ord.ascending ? cmp : -cmp;
              }
            }
            return 0;
          });
        }

        if (singleMode === 'maybeSingle') {
          return { data: rows[0] ?? null, error: null };
        }
        if (singleMode === 'single') {
          if (!rows[0]) {
            return { data: null, error: { message: 'Row not found', code: 'PGRST116' } };
          }
          return { data: rows[0], error: null };
        }

        if (rangeBounds) {
          rows = rows.slice(rangeBounds.from, rangeBounds.to + 1);
        }

        return { data: rows, error: null };
      };

      const builder: any = {
        select(cols: string = '*') {
          log.columns = cols;
          return builder;
        },
        eq(col: string, val: any) {
          filters.push({ op: 'eq', col, val });
          return builder;
        },
        gte(col: string, val: any) {
          filters.push({ op: 'gte', col, val });
          return builder;
        },
        lte(col: string, val: any) {
          filters.push({ op: 'lte', col, val });
          return builder;
        },
        order(column: string, opts?: { ascending?: boolean }) {
          log.orders.push({ column, ascending: opts?.ascending !== false });
          return builder;
        },
        range(from: number, to: number) {
          rangeBounds = { from, to };
          log.rangeCalls.push({ from, to });
          return builder;
        },
        abortSignal() {
          return builder;
        },
        maybeSingle() {
          singleMode = 'maybeSingle';
          return execute();
        },
        single() {
          singleMode = 'single';
          return execute();
        },
        then(onFulfilled: any, onRejected: any) {
          return execute().then(onFulfilled, onRejected);
        }
      };

      return builder;
    }
  };

  return { client: client as SupabaseClient, queryLogs };
}

function makeExpenses(count: number, date: string = '2026-12-05'): Array<Record<string, any>> {
  return Array.from({ length: count }, (_, idx) => ({
    id: `exp-${String(idx).padStart(4, '0')}`,
    user_id: TEST_USER_ID,
    title: `Expense ${idx}`,
    amount: 10 + (idx % 5),
    category: 'Food & Dining',
    expense_date: date,
    expense_time: '12:00:00',
    payment_method: 'Cash',
    notes: '',
    is_recurring: false,
    recurrence_frequency: null,
    created_at: '2026-12-05T12:00:00.000Z'
  }));
}

function makeIncomes(count: number, date: string = '2026-12-05'): Array<Record<string, any>> {
  return Array.from({ length: count }, (_, idx) => ({
    id: `inc-${String(idx).padStart(4, '0')}`,
    user_id: TEST_USER_ID,
    title: `Income ${idx}`,
    amount: 50 + (idx % 7),
    source: 'Freelance',
    income_date: date,
    income_time: '09:00:00',
    notes: '',
    created_at: '2026-12-05T09:00:00.000Z'
  }));
}

function makeDebts(count: number): Array<Record<string, any>> {
  return Array.from({ length: count }, (_, idx) => ({
    id: `debt-${String(idx).padStart(4, '0')}`,
    user_id: TEST_USER_ID,
    person_name: `Person ${idx}`,
    direction: 'pay',
    debt_type: 'cash_borrowed',
    original_amount: 100,
    debt_date: '2026-12-05',
    status: 'Pending',
    is_archived: false,
    created_at: '2026-12-05T08:00:00.000Z'
  }));
}

test('Phase 2.1: Repository paginates all multi-row queries beyond PostgREST 1000-row cap with stable id tie-breaking', async () => {
  apiOptimization.invalidateCache();
  repository.clearUserData();

  const todayStr = getIstTodayString();
  const monthStartStr = `${todayStr.slice(0, 7)}-01`;
  const expensesRows = makeExpenses(2350, todayStr);
  const incomesRows = makeIncomes(1250, todayStr);
  const debtRows = makeDebts(1100);

  const { client, queryLogs } = createPaginatedMockSupabase({
    expenses: expensesRows,
    incomes: incomesRows,
    debts: debtRows,
    attendance_records: [],
    savings_goals: [],
    savings_transactions: [],
    salary_payouts: [],
    goals: [],
    debt_repayments: [],
    user_settings: [{ user_id: TEST_USER_ID, currency_code: 'INR', date_format: 'YYYY-MM-DD', week_starts_on: 'monday' }],
    profiles: [{ id: TEST_USER_ID, display_name: 'Ovelis Tester', avatar_url: null }],
    salary_configs: [{ id: 'sc-1', user_id: TEST_USER_ID, daily_base_salary: 1000, currency_code: 'INR' }]
  });

  configureRepositoryBackendForTests(client, true);
  try {
    repository.setActiveUserId(TEST_USER_ID);
    const result = await repository.fetchAllUserData(TEST_USER_ID);
    assert.equal(result.stale, false);
    assert.deepEqual(result.partialErrors, []);

    assert.equal(repository.getExpenses().length, 2350, 'All 2,350 expenses loaded across 3 pages');
    assert.equal(repository.getIncomes().length, 1250, 'All 1,250 incomes loaded across 2 pages');
    assert.equal(repository.getDebts().length, 1100, 'All 1,100 debts loaded across 2 pages');

    const expenseLogs = queryLogs.filter(q => q.table === 'expenses');
    assert.deepEqual(
      expenseLogs.flatMap(q => q.rangeCalls),
      [
        { from: 0, to: 999 },
        { from: 1000, to: 1999 },
        { from: 2000, to: 2999 }
      ],
      'Expenses paginated in 1000-row windows until final partial page'
    );
    assert.ok(
      expenseLogs[0].orders.some(ord => ord.column === 'id'),
      'Expenses query includes secondary id tie-breaker ordering'
    );

    const dashboardPeriod = await repository.fetchDashboardPeriodData({
      preset: 'custom',
      startDate: monthStartStr,
      endDate: todayStr
    });
    assert.equal(dashboardPeriod.stale, false);
    assert.equal(dashboardPeriod.data?.expenses.length, 2350, 'Dashboard period query loads all 2,350 expenses');
    assert.equal(dashboardPeriod.data?.incomes.length, 1250, 'Dashboard period query loads all 1,250 incomes');
  } finally {
    repository.clearUserData();
    configureRepositoryBackendForTests(null, false);
  }
});

test('Phase 2.2 & 2.3: Error UI preserves cached data, shows Retry instead of empty state/₹0.00, and throttles background refreshes', async () => {
  apiOptimization.invalidateCache();
  repository.clearUserData();

  // 1. Partial failure preserves previously loaded rows & clears error on retry
  const initialExpenses = makeExpenses(3, '2026-12-05');
  const okMock = createPaginatedMockSupabase({
    expenses: initialExpenses,
    incomes: makeIncomes(2, '2026-12-05')
  });

  configureRepositoryBackendForTests(okMock.client, true);
  try {
    repository.setActiveUserId(TEST_USER_ID);
    await repository.fetchAllUserData(TEST_USER_ID);
    assert.equal(repository.getExpenses().length, 3);
    assert.equal(repository.getFetchErrors().length, 0);

    // Next background refresh fails on expenses -> existing 3 expenses MUST NOT be cleared!
    const failingMock = createPaginatedMockSupabase(
      { incomes: makeIncomes(2, '2026-12-05') },
      new Set(['expenses'])
    );
    configureRepositoryBackendForTests(failingMock.client, true);

    const failedResult = await repository.fetchAllUserData(TEST_USER_ID);
    assert.equal(failedResult.partialErrors.length, 1);
    assert.equal(failedResult.partialErrors[0].table, 'expenses');
    assert.equal(repository.getExpenses().length, 3, 'Background refetch failure keeps already-loaded expenses in UI');
    assert.equal(getSectionFetchError(repository.getFetchErrors(), ['expenses']), failedResult.partialErrors[0].message);

    // Retry via repository.refreshUserData() succeeds and clears fetchErrors
    configureRepositoryBackendForTests(okMock.client, true);
    const recovered = await repository.refreshUserData();
    assert.deepEqual(recovered.partialErrors, []);
    assert.equal(repository.getFetchErrors().length, 0);
  } finally {
    repository.clearUserData();
    configureRepositoryBackendForTests(null, false);
  }

  // 2. SectionErrorState renders accessible alert + Retry button
  const cardHtml = renderToStaticMarkup(
    React.createElement(SectionErrorState, {
      title: 'Unable to load expenses',
      message: 'Network timeout while loading records.',
      onRetry: () => {}
    })
  );
  assert.ok(cardHtml.includes('role="alert"'));
  assert.ok(cardHtml.includes('Unable to load expenses'));
  assert.ok(cardHtml.includes('Network timeout while loading records.'));
  assert.ok(cardHtml.includes('Retry'));

  // 3. Throttled refresh trigger cooldown, visibility/online gating, and in-flight coalescing
  let nowMs = 1_000_000;
  let online = true;
  let visible = true;
  let refreshCount = 0;
  const pendingHolder: { resolve: (() => void) | null } = { resolve: null };

  const trigger = createThrottledRefreshTrigger({
    cooldownMs: 15_000,
    now: () => nowMs,
    isOnline: () => online,
    isVisible: () => visible,
    onRefresh: () => {
      refreshCount += 1;
      return new Promise<void>(resolve => {
        pendingHolder.resolve = resolve;
      });
    }
  });

  visible = false;
  assert.equal(await trigger.trigger('visibility'), false, 'Hidden visibility event is ignored');
  visible = true;

  online = false;
  assert.equal(await trigger.trigger('online'), false, 'Offline state suppresses background refresh');
  online = true;

  const firstRun = trigger.trigger('visibility');
  const overlappingRun = trigger.trigger('online');
  await Promise.resolve();
  assert.equal(refreshCount, 1, 'In-flight refresh coalesces overlapping online/visibility triggers');
  pendingHolder.resolve?.();
  assert.equal(await firstRun, true);
  assert.equal(await overlappingRun, true);

  nowMs += 5_000;
  assert.equal(await trigger.trigger('visibility'), false, 'Cooldown suppresses trigger inside 15s window');

  nowMs += 15_000;
  const thirdRun = trigger.trigger('online');
  await Promise.resolve();
  assert.equal(refreshCount, 2, 'Refresh fires again after cooldown expires');
  pendingHolder.resolve?.();
  assert.equal(await thirdRun, true);

  // 4. Render ExpensesView & DashboardView directly under fetch failure to verify Retry UI & no ₹0.00 / empty state fallback
  const emptyFailMock = createPaginatedMockSupabase(
    {},
    new Set(['expenses', 'incomes', 'attendance_records', 'debts', 'debt_repayments', 'goals', 'savings_goals'])
  );
  configureRepositoryBackendForTests(emptyFailMock.client, true);
  try {
    repository.setActiveUserId(TEST_USER_ID);
    await repository.fetchAllUserData(TEST_USER_ID);

    const expensesErrorHtml = renderToStaticMarkup(React.createElement(ExpensesView));
    assert.ok(
      expensesErrorHtml.includes('Could not load expenses') &&
        expensesErrorHtml.includes('Retry') &&
        !expensesErrorHtml.includes('Total Expenses') &&
        !expensesErrorHtml.includes('No expenses recorded'),
      'ExpensesView renders error stage with Retry button instead of empty state on fetch error'
    );

    const dashboardErrorHtml = renderToStaticMarkup(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(DashboardView, {
          onOpenQuickAction: () => {},
          onNavigateTab: () => {}
        })
      )
    );
    assert.ok(dashboardErrorHtml.includes('Retry'), 'DashboardView renders Retry controls when section queries fail');
    assert.ok(dashboardErrorHtml.includes('—'), 'DashboardView renders em-dash placeholder instead of misleading ₹0.00 when totals fail with no cache');
  } finally {
    repository.clearUserData();
    configureRepositoryBackendForTests(null, false);
  }

  // Verify remaining sections also integrate SectionErrorState + getSectionFetchError + retryFetchData
  const rootDir = process.cwd();
  const sectionFiles = [
    'src/components/expenses/ExpensesView.tsx',
    'src/components/income/IncomeView.tsx',
    'src/components/debt/DebtView.tsx',
    'src/components/work/WorkView.tsx',
    'src/components/salary/SalaryView.tsx',
    'src/components/goals/GoalsAndSavingsView.tsx',
    'src/components/reports/ReportsView.tsx',
    'src/components/dashboard/DashboardView.tsx'
  ];
  for (const relPath of sectionFiles) {
    const src = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
    assert.ok(src.includes('SectionErrorState'), `${relPath} uses SectionErrorState`);
    assert.ok(src.includes('getSectionFetchError'), `${relPath} checks getSectionFetchError`);
    assert.ok(src.includes('retryFetchData'), `${relPath} wires Retry button to retryFetchData`);
  }

  const authContextSrc = fs.readFileSync(path.join(rootDir, 'src/context/AuthContext.tsx'), 'utf8');
  assert.ok(
    authContextSrc.includes("window.addEventListener('online', handleOnline)") &&
      authContextSrc.includes("document.addEventListener('visibilitychange', handleVisibilityChange)"),
    'AuthContext wires throttled online + visibilitychange background sync'
  );
});

test('Phase 3.1: Workspace active tab persists in ?tab= query param across refreshes, auth cleanup, and browser history', () => {
  assert.equal(resolveWorkspaceTabFromSearch(''), 'dashboard');
  assert.equal(resolveWorkspaceTabFromSearch('?tab=expenses'), 'expenses');
  assert.equal(resolveWorkspaceTabFromSearch('?foo=bar&tab=SALARY'), 'salary');
  assert.equal(resolveWorkspaceTabFromSearch('?tab=not-a-real-tab'), 'dashboard');
  assert.ok(isValidWorkspaceTab('ai-agent'));
  assert.ok(!isValidWorkspaceTab('unknown'));
  assert.ok(VALID_WORKSPACE_TABS.includes('expenses'));

  assert.equal(buildWorkspaceTabUrl('', 'expenses'), '/?tab=expenses');
  assert.equal(buildWorkspaceTabUrl('?foo=1&tab=expenses', 'dashboard'), '/?foo=1');
  assert.equal(buildWorkspaceTabUrl('?tab=expenses', 'dashboard'), '/');
  assert.equal(buildWorkspaceTabUrl('?foo=1', 'debt'), '/?foo=1&tab=debt');

  const originalWindow = (globalThis as { window?: unknown }).window;
  let replacedUrl = '';
  (globalThis as { window: unknown }).window = {
    location: { href: 'https://ovelis.app/auth/callback?code=pkce_xyz&tab=reports#access_token=tok' },
    history: {
      replaceState: (_state: unknown, _title: string, url: string) => {
        replacedUrl = url;
      }
    }
  };
  try {
    clearAuthUrlParams();
    assert.equal(replacedUrl, '/?tab=reports', 'clearAuthUrlParams preserves ?tab= across auth callback cleanup');
  } finally {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window: unknown }).window = originalWindow;
    }
  }

  const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.ok(appSrc.includes('resolveWorkspaceTabFromSearch(window.location.search)'), 'App initializes and pops activeTab from URL');
  assert.ok(appSrc.includes('buildWorkspaceTabUrl(window.location.search, nextTab'), 'App pushes ?tab= into browser history on navigation');
  assert.ok(appSrc.includes('wasAuthenticatedRef'), 'App strips ?tab= on explicit sign-out');
});

test('Phase 3.2 & 3.3: WelcomeView dark mobile menu contrast & LoginView removes Free Plan Notice + duplicate divider', () => {
  const rootDir = process.cwd();
  const welcomeSrc = fs.readFileSync(path.join(rootDir, 'src/components/welcome/WelcomeView.tsx'), 'utf8');
  assert.ok(welcomeSrc.includes('id="welcome-mobile-menu"'));
  assert.ok(
    welcomeSrc.includes('dark:bg-[#121318]/95') &&
      welcomeSrc.includes('dark:border-white/10') &&
      welcomeSrc.includes('dark:text-[#f5f5f7]') &&
      welcomeSrc.includes('dark:hover:bg-[#23262f]') &&
      welcomeSrc.includes('dark:bg-[#1e2028]') &&
      welcomeSrc.includes('dark:hover:bg-[#2c303b]'),
    'WelcomeView mobile menu defines explicit dark surfaces and hover states for .dark mode'
  );

  // Render WelcomeView + LoginView to verify rendered output directly
  const welcomeHtml = renderToStaticMarkup(
    React.createElement(WelcomeView, { onNavigate: () => {} })
  );
  assert.ok(welcomeHtml.includes('Sign in') && welcomeHtml.includes('Create account'));

  const loginHtml = renderToStaticMarkup(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(LoginView, {
        onNavigate: () => {},
        onSuccess: () => {}
      })
    )
  );
  assert.ok(!loginHtml.includes('Free Plan Notice'), 'LoginView does not render Free Plan Notice box');
  assert.ok(!loginHtml.includes('Or continue with'), 'LoginView does not render duplicate Or continue with divider');
  assert.ok(loginHtml.includes('or continue with email'), 'LoginView preserves email divider');
  assert.ok(loginHtml.includes('Passwordless Magic Link'), 'LoginView preserves Passwordless Magic Link button');
});
