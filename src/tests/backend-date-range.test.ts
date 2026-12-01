/**
 * XOS Backend Date-Range Filtering & Data Integrity Test Suite (Mocked Supabase)
 *
 * Covers all 13 backend query, validation, race-guard, cache-invalidation,
 * global-hydration isolation, and RLS/security assumptions.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  repository,
  configureRepositoryBackendForTests
} from '../services/repository';
import { calculateFinancialTotals } from '../utils/calculations';
import { resolveDashboardQueryBounds } from '../utils/dateRangeFilter';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Backend Date-Range assertion failed: ${message}`);
  }
}

interface FilterOp {
  op: 'eq' | 'gte' | 'lte';
  col: string;
  val: any;
}

interface QueryLog {
  table: string;
  action: 'select' | 'insert' | 'update' | 'delete';
  selectColumns?: string;
  filters: FilterOp[];
  orderBy?: { col: string; ascending: boolean };
  aborted: boolean;
}

interface MockDbState {
  expenses: any[];
  incomes: any[];
}

function applyRowFilters(rows: any[], filters: FilterOp[]): any[] {
  return rows.filter(row =>
    filters.every(f => {
      const value = row?.[f.col];
      if (f.op === 'eq') return value === f.val;
      if (f.op === 'gte') return typeof value === 'string' && value >= f.val;
      if (f.op === 'lte') return typeof value === 'string' && value <= f.val;
      return true;
    })
  );
}

function createPeriodMockSupabase(options: {
  sessionUser: { id: string; email?: string; created_at?: string | null } | null;
  sessionError?: { message: string } | null;
  db: MockDbState;
  queryLogs: QueryLog[];
  beforeSelect?: (ctx: {
    table: string;
    filters: FilterOp[];
    signal?: AbortSignal;
  }) => Promise<{ data?: any; error?: any } | void> | { data?: any; error?: any } | void;
}): {
  client: SupabaseClient;
  setSessionUser: (user: { id: string; email?: string; created_at?: string | null } | null) => void;
  setSessionError: (err: { message: string } | null) => void;
} {
  let currentUser = options.sessionUser;
  let currentSessionError = options.sessionError ?? null;

  const client: any = {
    auth: {
      async getSession() {
        if (currentSessionError) {
          return { data: { session: null }, error: currentSessionError };
        }
        return {
          data: {
            session: currentUser ? { user: currentUser } : null
          },
          error: null
        };
      }
    },
    from(table: string) {
      const log: QueryLog = {
        table,
        action: 'select',
        filters: [],
        aborted: false
      };
      let payload: any = null;
      let singleMode: 'none' | 'single' | 'maybeSingle' = 'none';
      let signal: AbortSignal | undefined;

      const execute = async () => {
        if (signal?.aborted) {
          log.aborted = true;
          const err = new Error('Fetch is aborted');
          err.name = 'AbortError';
          throw err;
        }

        if (log.action === 'select' && options.beforeSelect) {
          const override = await options.beforeSelect({
            table,
            filters: [...log.filters],
            signal
          });
          if (signal?.aborted) {
            log.aborted = true;
            const err = new Error('Fetch is aborted');
            err.name = 'AbortError';
            throw err;
          }
          if (override) {
            options.queryLogs.push(log);
            return override;
          }
        }

        options.queryLogs.push(log);

        if (table !== 'expenses' && table !== 'incomes') {
          return { data: singleMode === 'none' ? [] : null, error: null };
        }

        const rows = options.db[table];

        if (log.action === 'select') {
          let filtered = applyRowFilters(rows, log.filters);
          if (log.orderBy) {
            const { col, ascending } = log.orderBy;
            filtered = [...filtered].sort((a, b) => {
              const av = String(a?.[col] || '');
              const bv = String(b?.[col] || '');
              return ascending ? av.localeCompare(bv) : bv.localeCompare(av);
            });
          }
          return {
            data: singleMode === 'none' ? filtered : filtered[0] ?? null,
            error: null
          };
        }

        if (log.action === 'insert') {
          const id =
            payload.id ||
            `${table === 'expenses' ? 'exp' : 'inc'}_${rows.length + 1}_${Date.now()}`;
          const created = {
            ...payload,
            id,
            created_at: payload.created_at || new Date().toISOString()
          };
          rows.unshift(created);
          return {
            data: singleMode === 'none' ? [created] : created,
            error: null
          };
        }

        if (log.action === 'delete') {
          const matches = applyRowFilters(rows, log.filters);
          const matchIds = new Set(matches.map(m => m.id));
          options.db[table] = rows.filter(r => !matchIds.has(r.id));
          return {
            data: matches.map(m => ({ id: m.id })),
            error: null
          };
        }

        return { data: null, error: null };
      };

      const builder: any = {
        select(cols?: string) {
          if (cols !== undefined) log.selectColumns = cols;
          return builder;
        },
        insert(p: any) {
          log.action = 'insert';
          payload = p;
          return builder;
        },
        update(p: any) {
          log.action = 'update';
          payload = p;
          return builder;
        },
        delete() {
          log.action = 'delete';
          return builder;
        },
        eq(col: string, val: any) {
          log.filters.push({ op: 'eq', col, val });
          return builder;
        },
        gte(col: string, val: any) {
          log.filters.push({ op: 'gte', col, val });
          return builder;
        },
        lte(col: string, val: any) {
          log.filters.push({ op: 'lte', col, val });
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          log.orderBy = { col, ascending: opts?.ascending !== false };
          return builder;
        },
        abortSignal(sig: AbortSignal) {
          signal = sig;
          return builder;
        },
        limit() {
          return builder;
        },
        single() {
          singleMode = 'single';
          return execute();
        },
        maybeSingle() {
          singleMode = 'maybeSingle';
          return execute();
        },
        then(onFulfilled: any, onRejected: any) {
          return execute().then(onFulfilled, onRejected);
        }
      };

      return builder;
    }
  };

  return {
    client: client as SupabaseClient,
    setSessionUser(user) {
      currentUser = user;
    },
    setSessionError(err) {
      currentSessionError = err;
    }
  };
}

async function runBackendDateRangeTests() {
  console.log('--- Running XOS Backend Date-Range & Data Integrity Test Suite ---');

  const USER_A = '11111111-1111-4111-8111-111111111111';
  const USER_B = '22222222-2222-4222-8222-222222222222';
  // Fixed UTC "now" = 2026-11-15T12:00:00Z -> local calendar in UTC (+0): 2026-11-15
  const FIXED_NOW = new Date('2026-11-15T12:00:00.000Z');
  const UTC_OFFSET_ZERO = 0;

  try {
    // ==========================================
    // 1. Today range query
    // ==========================================
    console.log('1. Testing Today database-level query bounds & column filters...');
    const db1: MockDbState = {
      expenses: [
        {
          id: 'e_today',
          user_id: USER_A,
          title: 'Today Lunch',
          amount: 250,
          category: 'Food',
          expense_date: '2026-11-15',
          expense_time: '12:30:00',
          payment_method: 'UPI',
          is_recurring: false,
          created_at: '2026-11-15T12:30:00Z'
        },
        {
          id: 'e_yesterday',
          user_id: USER_A,
          title: 'Yesterday Taxi',
          amount: 400,
          category: 'Transport',
          expense_date: '2026-11-14',
          payment_method: 'Cash',
          is_recurring: false,
          created_at: '2026-11-14T10:00:00Z'
        }
      ],
      incomes: [
        {
          id: 'i_today',
          user_id: USER_A,
          title: 'Today Consulting',
          amount: 1500,
          source: 'Freelance',
          income_date: '2026-11-15',
          income_time: '14:00:00',
          created_at: '2026-11-15T14:00:00Z'
        },
        {
          id: 'i_yesterday',
          user_id: USER_A,
          title: 'Yesterday Bonus',
          amount: 3000,
          source: 'Bonus',
          income_date: '2026-11-14',
          created_at: '2026-11-14T09:00:00Z'
        }
      ]
    };

    const logs1: QueryLog[] = [];
    const mock1 = createPeriodMockSupabase({
      sessionUser: { id: USER_A, created_at: '2026-01-01T00:00:00.000Z' },
      db: db1,
      queryLogs: logs1
    });
    configureRepositoryBackendForTests(mock1.client, true);
    repository.clearUserData();
    repository.setActiveUserId(USER_A);

    const todayResult = await repository.fetchDashboardPeriodData(
      { preset: 'today' },
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO, forceRefresh: true }
    );

    assert(!todayResult.stale && todayResult.data !== null, 'Today query succeeded');
    assert(todayResult.data!.startDate === '2026-11-15' && todayResult.data!.endDate === '2026-11-15', 'Today bounds resolve to 2026-11-15..2026-11-15');
    assert(todayResult.data!.expenses.length === 1 && todayResult.data!.expenses[0].id === 'e_today', 'Only Today expense returned');
    assert(todayResult.data!.incomes.length === 1 && todayResult.data!.incomes[0].id === 'i_today', 'Only Today income returned');

    const expLog1 = logs1.find(l => l.table === 'expenses');
    const incLog1 = logs1.find(l => l.table === 'incomes');
    assert(
      Boolean(expLog1 && expLog1.selectColumns !== '*' &&
        expLog1.filters.some(f => f.op === 'gte' && f.col === 'expense_date' && f.val === '2026-11-15') &&
        expLog1.filters.some(f => f.op === 'lte' && f.col === 'expense_date' && f.val === '2026-11-15')),
      'expenses query filters by expense_date >= today and <= today without wildcard select(*)'
    );
    assert(
      Boolean(incLog1 && incLog1.selectColumns !== '*' &&
        incLog1.filters.some(f => f.op === 'gte' && f.col === 'income_date' && f.val === '2026-11-15') &&
        incLog1.filters.some(f => f.op === 'lte' && f.col === 'income_date' && f.val === '2026-11-15')),
      'incomes query filters by income_date >= today and <= today without wildcard select(*)'
    );

    // ==========================================
    // 2. This Month range query (clamped to today to exclude future dates)
    // ==========================================
    console.log('2. Testing This Month query bounds (1st to today, excluding unintended future dates)...');
    db1.expenses.push(
      { id: 'e_nov01', user_id: USER_A, title: 'Nov Start', amount: 100, category: 'Food', expense_date: '2026-11-01', payment_method: 'Cash', is_recurring: false },
      { id: 'e_oct31', user_id: USER_A, title: 'Oct End', amount: 900, category: 'Food', expense_date: '2026-10-31', payment_method: 'Cash', is_recurring: false },
      { id: 'e_nov25_future', user_id: USER_A, title: 'Future Nov Entry', amount: 750, category: 'Food', expense_date: '2026-11-25', payment_method: 'Cash', is_recurring: false },
      { id: 'e_dec01', user_id: USER_A, title: 'Dec Start', amount: 800, category: 'Food', expense_date: '2026-12-01', payment_method: 'Cash', is_recurring: false }
    );
    logs1.length = 0;

    const monthResult = await repository.fetchDashboardPeriodData(
      { preset: 'this_month' },
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO, forceRefresh: true }
    );
    assert(
      monthResult.data!.startDate === '2026-11-01' && monthResult.data!.endDate === '2026-11-15',
      'This Month bounds clamp to 2026-11-01..2026-11-15 (excluding future dates after today)'
    );
    const monthExpIds = monthResult.data!.expenses.map(e => e.id);
    assert(
      monthExpIds.includes('e_nov01') &&
        monthExpIds.includes('e_yesterday') &&
        monthExpIds.includes('e_today') &&
        !monthExpIds.includes('e_oct31') &&
        !monthExpIds.includes('e_nov25_future') &&
        !monthExpIds.includes('e_dec01'),
      'This Month includes Nov 1..Nov 15 and excludes Oct 31, future Nov 25, and Dec 1'
    );

    // ==========================================
    // 3 & 4. Custom range query & Inclusive start/end dates
    // ==========================================
    console.log('3 & 4. Testing Custom range & inclusive start/end date boundaries...');
    db1.expenses.push(
      { id: 'e_start', user_id: USER_A, title: 'Start Boundary', amount: 50, category: 'Bills', expense_date: '2026-11-05', payment_method: 'Cash', is_recurring: false },
      { id: 'e_before', user_id: USER_A, title: 'Day Before', amount: 60, category: 'Bills', expense_date: '2026-11-04', payment_method: 'Cash', is_recurring: false },
      { id: 'e_end', user_id: USER_A, title: 'End Boundary', amount: 70, category: 'Bills', expense_date: '2026-11-10', payment_method: 'Cash', is_recurring: false },
      { id: 'e_after', user_id: USER_A, title: 'Day After', amount: 80, category: 'Bills', expense_date: '2026-11-11', payment_method: 'Cash', is_recurring: false }
    );
    db1.incomes.push(
      { id: 'i_start', user_id: USER_A, title: 'Inc Start', amount: 1000, source: 'Salary', income_date: '2026-11-05' },
      { id: 'i_before', user_id: USER_A, title: 'Inc Before', amount: 2000, source: 'Salary', income_date: '2026-11-04' },
      { id: 'i_end', user_id: USER_A, title: 'Inc End', amount: 1200, source: 'Salary', income_date: '2026-11-10' },
      { id: 'i_after', user_id: USER_A, title: 'Inc After', amount: 2200, source: 'Salary', income_date: '2026-11-11' }
    );

    const customResult = await repository.fetchDashboardPeriodData(
      { preset: 'custom', startDate: '2026-11-05', endDate: '2026-11-10' },
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO, forceRefresh: true }
    );
    const customExpIds = customResult.data!.expenses.map(e => e.id);
    const customIncIds = customResult.data!.incomes.map(i => i.id);
    assert(
      customExpIds.includes('e_start') &&
        customExpIds.includes('e_end') &&
        !customExpIds.includes('e_before') &&
        !customExpIds.includes('e_after'),
      'Custom query includes expenses on exact startDate and endDate, excluding outer adjacent days'
    );
    assert(
      customIncIds.includes('i_start') &&
        customIncIds.includes('i_end') &&
        !customIncIds.includes('i_before') &&
        !customIncIds.includes('i_after'),
      'Custom query includes incomes on exact startDate and endDate, excluding outer adjacent days'
    );

    // ==========================================
    // 5. Authenticated user scoping (never trusts caller-supplied user_id)
    // ==========================================
    console.log('5. Testing authenticated session user scoping & multi-user isolation...');
    db1.expenses.push({
      id: 'e_user_b_secret',
      user_id: USER_B,
      title: 'User B Private Expense',
      amount: 9999,
      category: 'Other',
      expense_date: '2026-11-15',
      payment_method: 'Card',
      is_recurring: false
    });
    db1.incomes.push({
      id: 'i_user_b_secret',
      user_id: USER_B,
      title: 'User B Private Income',
      amount: 8888,
      source: 'Salary',
      income_date: '2026-11-15'
    });
    logs1.length = 0;

    // Even if an external payload attempts to sneak extra properties, user_id comes strictly from getSession()
    const scopedRes = await repository.fetchDashboardPeriodData(
      { preset: 'today', user_id: USER_B } as any,
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO, forceRefresh: true }
    );
    assert(
      scopedRes.data!.userId === USER_A &&
        !scopedRes.data!.expenses.some(e => e.id === 'e_user_b_secret') &&
        !scopedRes.data!.incomes.some(i => i.id === 'i_user_b_secret'),
      'Dashboard query strictly scopes to authenticated session user USER_A and ignores spoofed user_id'
    );
    assert(
      logs1.every(l => l.filters.some(f => f.op === 'eq' && f.col === 'user_id' && f.val === USER_A)),
      'Every DB query includes .eq(user_id, sessionUser.id)'
    );

    // ==========================================
    // 6. Missing or expired session rejection
    // ==========================================
    console.log('6. Testing missing/expired session rejection...');
    mock1.setSessionUser(null);
    let sessionFailed = false;
    try {
      await repository.fetchDashboardPeriodData(
        { preset: 'today' },
        { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO, forceRefresh: true }
      );
    } catch (err: any) {
      sessionFailed = /session has expired/i.test(err?.message || '');
    }
    assert(sessionFailed, 'Missing session rejects cleanly');
    assert(repository.getDashboardPeriodState().data === null, 'Expired session clears dashboard period data');

    mock1.setSessionError({ message: 'JWT expired' });
    let sessionErrRejected = false;
    try {
      await repository.fetchDashboardPeriodData(
        { preset: 'today' },
        { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO, forceRefresh: true }
      );
    } catch {
      sessionErrRejected = true;
    }
    assert(sessionErrRejected, 'getSession() error rejects cleanly');
    mock1.setSessionError(null);
    mock1.setSessionUser({ id: USER_A, created_at: '2026-11-02T00:00:00.000Z' });

    // ==========================================
    // 7 & 8. Invalid date ranges & Trusted account creation lower bound
    // ==========================================
    console.log('7 & 8. Testing invalid date range rejection & trusted session created_at lower bound...');
    logs1.length = 0;

    // 8a. UTC late night -> local date in IST (UTC+05:30 = +330 mins):
    // 2026-11-01T20:30:00Z = 2026-11-02 02:00 IST -> accountCreationDate = 2026-11-02
    mock1.setSessionUser({ id: USER_A, created_at: '2026-11-01T20:30:00.000Z' });
    const istBoundsReject = resolveDashboardQueryBounds(
      { preset: 'custom', startDate: '2026-11-01', endDate: '2026-11-15' },
      '2026-11-01T20:30:00.000Z',
      FIXED_NOW,
      330
    );
    assert(!istBoundsReject.valid, 'Rejects 2026-11-01 when 2026-11-01T20:30:00Z resolves to 2026-11-02 in IST');

    // Spoofed earlier createdAt property on client object MUST NOT bypass session.user.created_at!
    const invalidInputs: Array<{ label: string; filter: any }> = [
      { label: 'malformed startDate', filter: { preset: 'custom', startDate: '2026-99-99', endDate: '2026-11-15' } },
      { label: 'inverted range', filter: { preset: 'custom', startDate: '2026-11-12', endDate: '2026-11-10' } },
      { label: 'future end date', filter: { preset: 'custom', startDate: '2026-11-10', endDate: '2026-11-20' } },
      { label: 'before account creation date', filter: { preset: 'custom', startDate: '2026-10-31', endDate: '2026-11-10', createdAt: '2020-01-01' } },
      { label: 'unsupported legacy preset last_month', filter: { preset: 'last_month' } },
      { label: 'unsupported legacy preset this_year', filter: { preset: 'this_year' } }
    ];

    for (const tc of invalidInputs) {
      let rejected = false;
      try {
        await repository.fetchDashboardPeriodData(tc.filter, {
          now: FIXED_NOW,
          utcOffsetMinutes: UTC_OFFSET_ZERO,
          forceRefresh: true
        });
      } catch {
        rejected = true;
      }
      assert(rejected, `Backend query rejects ${tc.label}`);
    }
    assert(logs1.length === 0, 'Invalid date filters execute ZERO database queries');

    // Missing created_at on custom range must also reject cleanly
    mock1.setSessionUser({ id: USER_A, created_at: null });
    let missingCreatedAtRejected = false;
    try {
      await repository.fetchDashboardPeriodData(
        { preset: 'custom', startDate: '2026-11-05', endDate: '2026-11-10' },
        { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO, forceRefresh: true }
      );
    } catch (err: any) {
      missingCreatedAtRejected = /creation date/i.test(err?.message || '');
    }
    assert(missingCreatedAtRejected, 'Custom query rejects when session user.created_at is missing');
    mock1.setSessionUser({ id: USER_A, created_at: '2026-01-01T00:00:00.000Z' });

    // ==========================================
    // 9. Query errors surface sanitized message without wiping global data
    // ==========================================
    console.log('9. Testing DB query failure handling & global state preservation...');
    // Populate global expenses/incomes first via full hydration
    await repository.fetchAllUserData(USER_A);
    assert(repository.getExpenses().length > 0 && repository.getIncomes().length > 0, 'Global state hydrated before DB error test');

    const errorMock = createPeriodMockSupabase({
      sessionUser: { id: USER_A, created_at: '2026-01-01T00:00:00.000Z' },
      db: db1,
      queryLogs: [],
      beforeSelect: ({ table }) => {
        if (table === 'expenses') {
          return { data: null, error: { code: '42P01', message: 'relation "expenses" failed at 10.0.0.1 postgres' } };
        }
      }
    });
    configureRepositoryBackendForTests(errorMock.client, true);

    let dbErrorMsg = '';
    try {
      await repository.fetchDashboardPeriodData(
        { preset: 'today' },
        { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO, forceRefresh: true }
      );
    } catch (err: any) {
      dbErrorMsg = err?.message || '';
    }
    assert(Boolean(dbErrorMsg), 'DB query error rejects cleanly');
    assert(!dbErrorMsg.includes('10.0.0.1'), 'Error message is sanitized');
    assert(
      repository.getDashboardPeriodState().error === dbErrorMsg && !repository.getDashboardPeriodState().loading,
      'Repository records error and clears loading flag'
    );
    assert(repository.getExpenses().length > 0 && repository.getIncomes().length > 0, 'Global data preserved on Dashboard query error');

    // ==========================================
    // 10. Stale user response protection & rapid preset switch cancellation
    // ==========================================
    console.log('10. Testing stale user response protection & superseded request cancellation...');
    let releaseSlowUserA!: () => void;
    const slowUserAPromise = new Promise<void>(resolve => {
      releaseSlowUserA = resolve;
    });

    const raceMock = createPeriodMockSupabase({
      sessionUser: { id: USER_A, created_at: '2026-01-01T00:00:00.000Z' },
      db: db1,
      queryLogs: [],
      beforeSelect: async ({ filters }) => {
        const uid = filters.find(f => f.col === 'user_id')?.val;
        if (uid === USER_A) {
          await slowUserAPromise;
        }
      }
    });
    configureRepositoryBackendForTests(raceMock.client, true);
    repository.setActiveUserId(USER_A);

    const userAFetch = repository.fetchDashboardPeriodData(
      { preset: 'today' },
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO, forceRefresh: true }
    );

    // Wait a microtask so User A's fetch enters beforeSelect
    await new Promise(r => setTimeout(r, 15));

    // User A signs out and User B logs in BEFORE User A's query finishes!
    repository.clearUserData();
    repository.setActiveUserId(USER_B);
    raceMock.setSessionUser({ id: USER_B, created_at: '2026-01-01T00:00:00.000Z' });

    const userBFetch = await repository.fetchDashboardPeriodData(
      { preset: 'today' },
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO, forceRefresh: true }
    );

    releaseSlowUserA();
    const settledUserA = await userAFetch;

    assert(settledUserA.stale === true && settledUserA.data === null, 'Slow User A fetch is discarded as stale');
    assert(!userBFetch.stale && userBFetch.data?.userId === USER_B, 'User B fetch succeeded');
    assert(
      repository.getDashboardPeriodState().data?.userId === USER_B &&
        Boolean(
          repository
            .getDashboardPeriodState()
            .data?.expenses.every(e => e.id === 'e_user_b_secret')
        ),
      'User B state was NEVER polluted by slow User A response'
    );

    // ==========================================
    // 11. New transaction refresh invalidates cache without duplicates
    // ==========================================
    console.log('11. Testing cache invalidation & immediate refresh after adding expense/income...');
    const db11: MockDbState = {
      expenses: [
        {
          id: 'e_init',
          user_id: USER_A,
          title: 'Morning Coffee',
          amount: 120,
          category: 'Food',
          expense_date: '2026-11-15',
          payment_method: 'UPI',
          is_recurring: false,
          created_at: '2026-11-15T08:00:00Z'
        }
      ],
      incomes: []
    };
    const logs11: QueryLog[] = [];
    const mock11 = createPeriodMockSupabase({
      sessionUser: { id: USER_A, created_at: '2026-01-01T00:00:00.000Z' },
      db: db11,
      queryLogs: logs11
    });
    configureRepositoryBackendForTests(mock11.client, true);
    repository.clearUserData();
    repository.setActiveUserId(USER_A);

    const firstPeriod = await repository.fetchDashboardPeriodData(
      { preset: 'today' },
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO }
    );
    const initialRev = repository.getDashboardPeriodState().revision;
    assert(firstPeriod.data!.expenses.length === 1, 'Initial period query returns 1 expense');
    assert(logs11.length === 2, 'Initial query executed 2 selects (expenses + incomes)');

    // Second call with same args should hit TTL cache cleanly (no extra DB selects)
    await repository.fetchDashboardPeriodData(
      { preset: 'today' },
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO }
    );
    assert(logs11.length === 2, 'Cached Dashboard period query avoids redundant DB roundtrip');

    // Add a new Today expense -> must bump revision & invalidate period cache
    await repository.addExpense({
      title: 'Afternoon Book',
      amount: 450,
      category: 'Education',
      date: '2026-11-15',
      paymentMethod: 'Credit Card',
      isRecurring: false,
      recurringFrequency: 'None'
    });
    assert(
      repository.getDashboardPeriodState().revision > initialRev,
      'addExpense increments dashboardPeriod.revision to trigger Dashboard refresh'
    );

    const refreshedPeriod = await repository.fetchDashboardPeriodData(
      { preset: 'today' },
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO }
    );
    assert(logs11.length > 2, 'After mutation cache invalidation, next Dashboard query hits Supabase');
    assert(
      refreshedPeriod.data!.expenses.length === 2 &&
        new Set(refreshedPeriod.data!.expenses.map(e => e.id)).size === 2,
      'Refreshed period includes both Today expenses with zero duplicates'
    );

    // ==========================================
    // 12. No regression to global module hydration & Available Money
    // ==========================================
    console.log('12. Testing zero regression to global module hydration & Available Money...');
    const db12: MockDbState = {
      expenses: [
        {
          id: 'e_old_2025',
          user_id: USER_A,
          title: 'Last Year Laptop',
          amount: 50000,
          category: 'Shopping',
          expense_date: '2025-11-01',
          payment_method: 'Card',
          is_recurring: false
        },
        {
          id: 'e_today_snack',
          user_id: USER_A,
          title: 'Today Snack',
          amount: 100,
          category: 'Food',
          expense_date: '2026-11-15',
          payment_method: 'Cash',
          is_recurring: false
        }
      ],
      incomes: [
        {
          id: 'i_old_2025',
          user_id: USER_A,
          title: '2025 Salary',
          amount: 100000,
          source: 'Salary',
          income_date: '2025-11-01'
        },
        {
          id: 'i_today_gig',
          user_id: USER_A,
          title: 'Today Bonus',
          amount: 2000,
          source: 'Bonus',
          income_date: '2026-11-15'
        }
      ]
    };
    const mock12 = createPeriodMockSupabase({
      sessionUser: { id: USER_A, created_at: '2025-01-01T00:00:00.000Z' },
      db: db12,
      queryLogs: []
    });
    configureRepositoryBackendForTests(mock12.client, true);
    repository.clearUserData();
    repository.setActiveUserId(USER_A);

    await repository.fetchAllUserData(USER_A);
    const todayScoped = await repository.fetchDashboardPeriodData(
      { preset: 'today' },
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO, forceRefresh: true }
    );

    assert(todayScoped.data!.expenses.length === 1 && todayScoped.data!.incomes.length === 1, 'Dashboard Today period holds only Today rows');
    assert(
      repository.getExpenses().length === 2 &&
        repository.getExpenses().some(e => e.id === 'e_old_2025') &&
        repository.getIncomes().length === 2 &&
        repository.getIncomes().some(i => i.id === 'i_old_2025'),
      'Global Expenses/Income hydration retains full multi-year history even after Today query'
    );

    const globalTotals = calculateFinancialTotals(repository.getIncomes(), repository.getExpenses(), [], []);
    assert(
      globalTotals.availableBalance === 100000 + 2000 - (50000 + 100),
      'Global Available Money uses full history (51900) rather than period-only slice'
    );

    // ==========================================
    // 13. RLS & Zero service_role Verification
    // ==========================================
    console.log('13. Verifying RLS policies in migrations and zero service_role usage in client src/...');
    const rootDir = path.resolve(import.meta.dirname, '..', '..');
    const initSql = fs.readFileSync(
      path.join(rootDir, 'supabase/migrations/20261111_xos_initial_schema.sql'),
      'utf8'
    );
    assert(
      initSql.includes('ALTER TABLE public.incomes ENABLE ROW LEVEL SECURITY;') &&
        initSql.includes('CREATE POLICY "incomes_all_own" ON public.incomes FOR ALL USING (user_id = auth.uid())'),
      'public.incomes enforces auth.uid() RLS ownership policy'
    );
    assert(
      initSql.includes('ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;') &&
        initSql.includes('CREATE POLICY "expenses_all_own" ON public.expenses FOR ALL USING (user_id = auth.uid())'),
      'public.expenses enforces auth.uid() RLS ownership policy'
    );

    const repoSrc = fs.readFileSync(path.join(rootDir, 'src/services/repository.ts'), 'utf8');
    const supabaseSrc = fs.readFileSync(path.join(rootDir, 'src/services/supabase.ts'), 'utf8');
    assert(
      !repoSrc.includes('service_role') && !supabaseSrc.includes('service_role'),
      'Client services never contain or reference service_role credentials'
    );

    // ==========================================
    // 14. IST Timezone Boundary Precision (+330 mins across month rollover)
    // ==========================================
    console.log('14. Testing IST (+05:30) calendar boundaries for Today, This Month & Customize...');
    // 2026-11-30T20:30:00Z = 2026-12-01 02:00:00 IST
    const istMonthRollover = new Date('2026-11-30T20:30:00.000Z');
    const istTodayBounds = resolveDashboardQueryBounds(
      { preset: 'today' },
      '2026-11-01T00:00:00.000Z',
      istMonthRollover,
      330
    );
    assert(
      istTodayBounds.valid &&
        istTodayBounds.startDate === '2026-12-01' &&
        istTodayBounds.endDate === '2026-12-01',
      'IST rollover resolves Today to 2026-12-01 even when UTC date is still 2026-11-30'
    );

    const istMonthBounds = resolveDashboardQueryBounds(
      { preset: 'this_month' },
      '2026-11-01T00:00:00.000Z',
      istMonthRollover,
      330
    );
    assert(
      istMonthBounds.valid &&
        istMonthBounds.startDate === '2026-12-01' &&
        istMonthBounds.endDate === '2026-12-01',
      'IST rollover resolves This Month to 2026-12-01..2026-12-01 cleanly'
    );

    // ==========================================
    // 15. Pre-Mutation In-Flight Query Race Protection
    // ==========================================
    console.log('15. Testing pre-mutation in-flight query race cancellation & cache protection...');
    const db15: MockDbState = {
      expenses: [
        {
          id: 'e_race_1',
          user_id: USER_A,
          title: 'Pre-Mutation Item',
          amount: 100,
          category: 'Food',
          expense_date: '2026-11-15',
          payment_method: 'UPI',
          is_recurring: false,
          created_at: '2026-11-15T09:00:00Z'
        }
      ],
      incomes: []
    };
    let releaseSlowPreMutationSelect!: () => void;
    let blockNextPeriodSelect = true;
    const slowPreMutationPromise = new Promise<void>(resolve => {
      releaseSlowPreMutationSelect = resolve;
    });
    const logs15: QueryLog[] = [];
    const raceMutationMock = createPeriodMockSupabase({
      sessionUser: { id: USER_A, created_at: '2026-01-01T00:00:00.000Z' },
      db: db15,
      queryLogs: logs15,
      beforeSelect: async ({ table }) => {
        if (blockNextPeriodSelect && table === 'expenses') {
          await slowPreMutationSelectGate();
        }
      }
    });
    async function slowPreMutationSelectGate() {
      await slowPreMutationPromise;
    }

    configureRepositoryBackendForTests(raceMutationMock.client, true);
    repository.clearUserData();
    repository.setActiveUserId(USER_A);

    const inFlightPreMutation = repository.fetchDashboardPeriodData(
      { preset: 'today' },
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO }
    );
    await new Promise(r => setTimeout(r, 15));

    // Mutation commits BEFORE the slow pre-mutation SELECT settles
    blockNextPeriodSelect = false;
    await repository.addExpense({
      title: 'Race-Safe Added Item',
      amount: 350,
      category: 'Shopping',
      date: '2026-11-15',
      paymentMethod: 'Credit Card',
      isRecurring: false,
      recurringFrequency: 'None'
    });
    const revAfterAdd = repository.getDashboardPeriodState().revision;

    // Now allow the stale pre-mutation query to finish
    releaseSlowPreMutationSelect();
    const stalePreResult = await inFlightPreMutation;
    assert(
      stalePreResult.stale === true && stalePreResult.data === null,
      'Pre-mutation in-flight period fetch settles as stale after mutation invalidation'
    );
    assert(
      repository.getDashboardPeriodState().revision === revAfterAdd &&
        !repository.getDashboardPeriodState().loading,
      'Stale pre-mutation response did not overwrite revision or leave loading stuck true'
    );

    const freshAfterRace = await repository.fetchDashboardPeriodData(
      { preset: 'today' },
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO }
    );
    assert(
      !freshAfterRace.stale &&
        freshAfterRace.data!.expenses.length === 2 &&
        freshAfterRace.data!.expenses.some(e => e.title === 'Race-Safe Added Item'),
      'Subsequent Dashboard period fetch gets post-mutation rows rather than stale cache'
    );

    // ==========================================
    // 16. All Mutation Paths & Post-Hydration Cache Invalidation
    // ==========================================
    console.log('16. Testing revision invalidation across Income, Payout, Debt Repayment, Debt Delete & fetchAllUserData...');
    const addedIncome = await repository.addIncome({
      title: 'Freelance Design',
      amount: 4000,
      source: 'Freelance',
      date: '2026-11-15'
    });
    let prevRev = repository.getDashboardPeriodState().revision;

    await repository.deleteIncome(addedIncome.id);
    assert(repository.getDashboardPeriodState().revision > prevRev, 'deleteIncome invalidates dashboard period cache');
    prevRev = repository.getDashboardPeriodState().revision;

    const addedExp = await repository.addExpense({
      title: 'Temp Expense',
      amount: 99,
      category: 'Other',
      date: '2026-11-15',
      paymentMethod: 'Cash',
      isRecurring: false,
      recurringFrequency: 'None'
    });
    assert(repository.getDashboardPeriodState().revision > prevRev, 'addExpense invalidates dashboard period cache');
    prevRev = repository.getDashboardPeriodState().revision;

    await repository.deleteExpense(addedExp.id);
    assert(repository.getDashboardPeriodState().revision > prevRev, 'deleteExpense invalidates dashboard period cache');
    prevRev = repository.getDashboardPeriodState().revision;

    // Deleting a debt in Supabase mode even with empty in-memory repayments still invalidates FK-cascade cache
    const debtDeleteMock = createPeriodMockSupabase({
      sessionUser: { id: USER_A, created_at: '2026-01-01T00:00:00.000Z' },
      db: db15,
      queryLogs: []
    });
    const origFrom = debtDeleteMock.client.from.bind(debtDeleteMock.client);
    (debtDeleteMock.client as any).from = (table: string) => {
      if (table === 'debts') {
        const orig = origFrom(table);
        orig.delete = () => {
          const b: any = {
            eq: () => b,
            select: () => Promise.resolve({ data: [{ id: 'debt_cascade_1' }], error: null })
          };
          return b;
        };
        return orig;
      }
      return origFrom(table);
    };
    configureRepositoryBackendForTests(debtDeleteMock.client, true);
    await repository.deleteDebt('debt_cascade_1');
    assert(
      repository.getDashboardPeriodState().revision > prevRev,
      'deleteDebt in Supabase mode invalidates dashboard period cache even on DB cascade'
    );

    await repository.fetchDashboardPeriodData(
      { preset: 'today' },
      { now: FIXED_NOW, utcOffsetMinutes: UTC_OFFSET_ZERO }
    );
    prevRev = repository.getDashboardPeriodState().revision;

    await repository.fetchAllUserData(USER_A);
    assert(
      repository.getDashboardPeriodState().revision > prevRev,
      'fetchAllUserData invalidates cached Dashboard period snapshot after hydrating fresh expenses/incomes'
    );

    // ==========================================
    // 17. Migration SQL Hygiene & Safe Index Practices
    // ==========================================
    console.log('17. Checking migration files for safe SQL (no CONCURRENTLY inside DO/tx, RLS enabled)...');
    const migrationsDir = path.join(rootDir, 'supabase/migrations');
    const migrationFiles = fs.readdirSync(migrationsDir).filter(f => f.endsWith('.sql'));
    for (const file of migrationFiles) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      if (/CONCURRENTLY/i.test(sql)) {
        assert(
          !/BEGIN\s*;[\s\S]*CONCURRENTLY/i.test(sql) && !/DO\s+\$\$[\s\S]*CONCURRENTLY/i.test(sql),
          `${file} must not place CREATE INDEX CONCURRENTLY inside BEGIN/COMMIT or DO block`
        );
      }
    }

    console.log('ALL 17 BACKEND DATE-RANGE & DATA INTEGRITY TESTS PASSED!');
  } finally {
    repository.clearAllData();
    repository.clearUserData();
    configureRepositoryBackendForTests(null, null);
  }
}

runBackendDateRangeTests().catch(err => {
  console.error('Backend Date-Range test suite failed:', err);
  process.exit(1);
});
