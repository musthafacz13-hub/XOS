/**
 * OVELIS Customizable Monthly Suggested Expenses Verification Suite
 *
 * Covers:
 * - Starter defaults initialization & non-destructive missing-template restore
 * - Custom CRUD + enable/disable lifecycle
 * - New-month popup auto-open, dismissal persistence, manual reopen, month/year transitions
 * - Leap year / 31st due day clamping + active-month Dashboard "This Month" date compatibility
 * - Timezone boundary consistency (Asia/Kolkata vs America/Los_Angeles)
 * - Real expense totals integration & unconfirmed suggestions zero-impact guarantee
 * - Double-click/duplicate prevention & partial failure handling
 * - Offline Read-Only caching, secret scrubbing, and mutation blocking
 * - Account switching isolation
 * - SSR UI rendering of Popup, Manager, and Dashboard Card
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_MONTHLY_SUGGESTION_TEMPLATES,
  buildMonthlySuggestionCycleItems,
  clampDueDayToMonth,
  getUserLocalCalendarContext,
  resolveSuggestedExpenseDate,
  shouldAutoOpenMonthlySuggestionsPopup,
  validateMonthlySuggestionInput
} from '../utils/monthlySuggestions';
import { calculateFinancialTotals } from '../utils/calculations';
import {
  configureMonthlySuggestionsClientForTests,
  monthlySuggestionsService,
  resetMonthlySuggestionsStateForTests
} from '../services/monthlySuggestionsService';
import { configureRepositoryBackendForTests, repository } from '../services/repository';
import {
  configureConnectivityForTests,
  isOfflineReadOnlyError,
  isOfflineUncachedError
} from '../services/connectivityManager';
import {
  configureOfflineCacheStorageForTests,
  createInMemoryCacheAdapter,
  offlineCache
} from '../services/offlineCache';
import { MonthlySuggestionsDashboardCard } from '../components/monthly-suggestions/MonthlySuggestionsDashboardCard';
import { MonthlySuggestionsManagerModal } from '../components/monthly-suggestions/MonthlySuggestionsManagerModal';
import { MonthlySuggestionsPopupModal } from '../components/monthly-suggestions/MonthlySuggestionsPopupModal';
import type { MonthlyExpenseSuggestion } from '../types/monthlySuggestions';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

interface MockDbState {
  suggestions: Record<string, any>[];
  logs: Record<string, any>[];
  promptStates: Record<string, any>[];
  expenses: Record<string, any>[];
  writes: string[];
  failRpcSuggestionIds: Set<string>;
}

function createStatefulMockSupabase(
  getActiveUserId: () => string | null,
  db?: Partial<MockDbState>
): { client: SupabaseClient; state: MockDbState } {
  const state: MockDbState = {
    suggestions: db?.suggestions || [],
    logs: db?.logs || [],
    promptStates: db?.promptStates || [],
    expenses: db?.expenses || [],
    writes: db?.writes || [],
    failRpcSuggestionIds: db?.failRpcSuggestionIds || new Set<string>()
  };

  let idSeq = 1;
  const nextUuid = (prefix: string) =>
    `${prefix.padEnd(8, '0').slice(0, 8)}-0000-4000-8000-${String(idSeq++).padStart(12, '0')}`;

  const getTableArr = (table: string): Record<string, any>[] => {
    if (table === 'monthly_expense_suggestions') return state.suggestions;
    if (table === 'monthly_expense_suggestion_logs') return state.logs;
    if (table === 'monthly_expense_prompt_states') return state.promptStates;
    if (table === 'expenses') return state.expenses;
    return [];
  };

  const makeBuilder = (table: string) => {
    const eqFilters: Array<{ col: string; val: unknown }> = [];
    let pendingAction: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
    let payload: any = null;
    let conflictCols = '';
    let isSingle = false;

    const execute = async () => {
      const uid = getActiveUserId();
      const rows = getTableArr(table);
      const matches = (r: Record<string, any>) =>
        eqFilters.every(f => r[f.col] === f.val) && (!uid || r.user_id === uid);

      if (pendingAction === 'select') {
        const matched = rows.filter(matches).map(r => ({ ...r }));
        return { data: isSingle ? matched[0] ?? null : matched, error: null };
      }

      if (pendingAction === 'insert') {
        state.writes.push(`insert:${table}`);
        const list = Array.isArray(payload) ? payload : [payload];
        const nowIso = new Date().toISOString();
        const created = list.map(item => {
          const rec = {
            id: nextUuid(table.slice(0, 4)),
            created_at: nowIso,
            updated_at: nowIso,
            ...item
          };
          rows.push(rec);
          return { ...rec };
        });
        return { data: isSingle ? created[0] : created, error: null };
      }

      if (pendingAction === 'upsert') {
        state.writes.push(`upsert:${table}`);
        const list = Array.isArray(payload) ? payload : [payload];
        const nowIso = new Date().toISOString();
        const out: any[] = [];
        for (const item of list) {
          const cols = conflictCols.split(',').map(c => c.trim()).filter(Boolean);
          const existingIdx = rows.findIndex(r => cols.every(c => r[c] === item[c]));
          if (existingIdx >= 0) {
            rows[existingIdx] = { ...rows[existingIdx], ...item, updated_at: nowIso };
            out.push({ ...rows[existingIdx] });
          } else {
            const rec = {
              id: nextUuid(table.slice(0, 4)),
              created_at: nowIso,
              updated_at: nowIso,
              ...item
            };
            rows.push(rec);
            out.push({ ...rec });
          }
        }
        return { data: isSingle ? out[0] : out, error: null };
      }

      if (pendingAction === 'update') {
        state.writes.push(`update:${table}`);
        const nowIso = new Date().toISOString();
        const updated: any[] = [];
        for (let i = 0; i < rows.length; i++) {
          if (matches(rows[i]!)) {
            rows[i] = { ...rows[i], ...payload, updated_at: nowIso };
            updated.push({ ...rows[i] });
          }
        }
        return { data: isSingle ? updated[0] ?? null : updated, error: null };
      }

      if (pendingAction === 'delete') {
        state.writes.push(`delete:${table}`);
        for (let i = rows.length - 1; i >= 0; i--) {
          if (matches(rows[i]!)) {
            const removed = rows.splice(i, 1)[0];
            if (table === 'monthly_expense_suggestions' && removed) {
              for (const log of state.logs) {
                if (log.suggestion_id === removed.id) {
                  log.suggestion_id = null;
                }
              }
            }
          }
        }
        return { data: null, error: null };
      }

      return { data: null, error: null };
    };

    const builder: Record<string, any> = {
      select() {
        return builder;
      },
      eq(col: string, val: unknown) {
        eqFilters.push({ col, val });
        return builder;
      },
      order() {
        return builder;
      },
      single() {
        isSingle = true;
        return builder;
      },
      maybeSingle() {
        isSingle = true;
        return builder;
      },
      insert(data: any) {
        pendingAction = 'insert';
        payload = data;
        return builder;
      },
      update(data: any) {
        pendingAction = 'update';
        payload = data;
        return builder;
      },
      upsert(data: any, opts?: { onConflict?: string }) {
        pendingAction = 'upsert';
        payload = data;
        conflictCols = opts?.onConflict || '';
        return builder;
      },
      delete() {
        pendingAction = 'delete';
        return builder;
      },
      then(onFulfilled: (val: any) => any, onRejected?: (err: any) => any) {
        return execute().then(onFulfilled, onRejected);
      }
    };
    return builder;
  };

  const client = {
    auth: {
      async getSession() {
        const uid = getActiveUserId();
        if (!uid) return { data: { session: null }, error: null };
        return {
          data: {
            session: {
              access_token: 'tok',
              refresh_token: 'ref',
              user: { id: uid, email: `${uid.slice(0, 4)}@ovelis.test` }
            }
          },
          error: null
        };
      }
    },
    from(table: string) {
      return makeBuilder(table);
    },
    async rpc(fnName: string, args: Record<string, any>) {
      const uid = getActiveUserId();
      if (!uid) return { data: null, error: { message: 'Authentication required' } };
      if (fnName !== 'xos_add_monthly_suggested_expense') {
        return { data: null, error: null };
      }
      state.writes.push(`rpc:${fnName}`);
      const sugId = String(args.p_suggestion_id);
      if (state.failRpcSuggestionIds.has(sugId)) {
        return { data: null, error: { message: 'Simulated bank gateway error' } };
      }

      const sug = state.suggestions.find(s => s.id === sugId && s.user_id === uid);
      if (!sug) return { data: null, error: { message: 'Monthly suggestion not found.' } };

      const existingLog = state.logs.find(
        l => l.user_id === uid && l.suggestion_id === sugId && l.target_month === args.p_target_month
      );
      if (existingLog) {
        const existingExp = state.expenses.find(e => e.id === existingLog.linked_expense_id) || null;
        return {
          data: { status: 'already_added', expense: existingExp, log: existingLog },
          error: null
        };
      }

      if (!sug.is_active) {
        return { data: null, error: { message: 'Cannot add an inactive monthly suggestion.' } };
      }

      const nowIso = new Date().toISOString();
      const amount =
        args.p_amount_override !== null && args.p_amount_override !== undefined
          ? Number(args.p_amount_override)
          : Number(sug.suggested_amount);
      const expenseRow = {
        id: nextUuid('exp'),
        user_id: uid,
        title: sug.title,
        amount,
        category: sug.category,
        expense_date: args.p_expense_date,
        expense_time: args.p_expense_time || '10:00',
        payment_method: args.p_payment_method || 'Cash',
        notes: sug.description || `Monthly planned expense · Due day ${sug.due_day}`,
        is_recurring: false,
        recurrence_frequency: 'None',
        created_at: nowIso
      };
      state.expenses.push(expenseRow);

      const logRow = {
        id: nextUuid('mlog'),
        user_id: uid,
        suggestion_id: sug.id,
        target_month: args.p_target_month,
        status: 'added',
        idempotency_key: `${sug.id}:${args.p_target_month}`,
        expense_title: sug.title,
        expense_amount: amount,
        expense_category: sug.category,
        expense_date: args.p_expense_date,
        linked_expense_id: expenseRow.id,
        processed_at: nowIso,
        created_at: nowIso
      };
      state.logs.push(logRow);

      return {
        data: { status: 'added', expense: expenseRow, log: logRow },
        error: null
      };
    }
  } as unknown as SupabaseClient;

  return { client, state };
}

function cleanupTestEnv() {
  configureMonthlySuggestionsClientForTests(null, null);
  configureRepositoryBackendForTests(null, null);
  configureConnectivityForTests(null);
  configureOfflineCacheStorageForTests(null);
  resetMonthlySuggestionsStateForTests();
  repository.setActiveUserId(null);
  repository.clearUserData();
}

test('1. Calendar, leap-year clamping, Dashboard "This Month" bounds, and timezone boundary behavior', () => {
  // Leap year vs non-leap year 31st day clamping
  assert.equal(clampDueDayToMonth('2025-02', 31), '2025-02-28');
  assert.equal(clampDueDayToMonth('2024-02', 31), '2024-02-29');
  assert.equal(clampDueDayToMonth('2026-04', 31), '2026-04-30');
  assert.equal(clampDueDayToMonth('2027-01', 31), '2027-01-31');

  // Active month future due day clamps to todayDate so expense appears inside Dashboard "This Month"
  assert.equal(resolveSuggestedExpenseDate('2026-12', 25, '2026-12-15'), '2026-12-15');
  assert.equal(resolveSuggestedExpenseDate('2026-12', 5, '2026-12-15'), '2026-12-05');

  // Timezone boundary: 2026-12-31T20:00:00Z -> Jan 1, 2027 in Asia/Kolkata (+05:30), Dec 31, 2026 in America/Los_Angeles (-08:00)
  const utcBoundary = new Date('2026-12-31T20:00:00.000Z');
  const istCal = getUserLocalCalendarContext(utcBoundary, { timeZone: 'Asia/Kolkata' });
  const pstCal = getUserLocalCalendarContext(utcBoundary, { timeZone: 'America/Los_Angeles' });

  assert.equal(istCal.targetMonth, '2027-01');
  assert.equal(istCal.todayDate, '2027-01-01');
  assert.equal(istCal.monthLabel, 'January 2027');

  assert.equal(pstCal.targetMonth, '2026-12');
  assert.equal(pstCal.todayDate, '2026-12-31');
  assert.equal(pstCal.monthLabel, 'December 2026');
});

test('2. Input validation enforces finite positive amounts and valid due days', () => {
  assert.equal(validateMonthlySuggestionInput({
    title: '',
    category: 'Housing',
    suggestedAmount: 100,
    dueDay: 1
  }).ok, false);

  assert.equal(validateMonthlySuggestionInput({
    title: 'Rent',
    category: 'Housing',
    suggestedAmount: Number.NaN,
    dueDay: 1
  }).ok, false);

  assert.equal(validateMonthlySuggestionInput({
    title: 'Rent',
    category: 'Housing',
    suggestedAmount: 0,
    dueDay: 1
  }).ok, false);

  assert.equal(validateMonthlySuggestionInput({
    title: 'Rent',
    category: 'Housing',
    suggestedAmount: 1000,
    dueDay: 32
  }).ok, false);

  const valid = validateMonthlySuggestionInput({
    title: '  House rent ',
    category: 'Housing',
    suggestedAmount: 15000.456,
    dueDay: 1,
    description: ' Apartment '
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.payload.title, 'House rent');
    assert.equal(valid.payload.suggestedAmount, 15000.46);
    assert.equal(valid.payload.description, 'Apartment');
  }
});

test('3. Default suggestions initialization, customization CRUD, partial selection, real expense totals, and duplicate prevention', async () => {
  try {
    let activeUser = USER_A;
    const { client, state } = createStatefulMockSupabase(() => activeUser);
    configureMonthlySuggestionsClientForTests(client, true);
    configureRepositoryBackendForTests(client, true);
    configureConnectivityForTests({ status: 'online', browserOnLine: true });
    configureOfflineCacheStorageForTests(createInMemoryCacheAdapter());
    repository.setActiveUserId(USER_A);

    await monthlySuggestionsService.loadUserData(true);

    // Initialize 10 starter suggestions
    const createdDefaults = await monthlySuggestionsService.initializeDefaultSuggestions();
    assert.equal(createdDefaults.length, DEFAULT_MONTHLY_SUGGESTION_TEMPLATES.length);

    // Unconfirmed suggestions NEVER count toward real expense totals or Dashboard balance
    const initialTotals = calculateFinancialTotals([], repository.getExpenses(), [], []);
    assert.equal(initialTotals.totalExpenses, 0);

    // Customize an existing default, delete one default, add a custom one, and pause one
    const rent = monthlySuggestionsService.getSnapshot().suggestions.find(s => s.templateKey === 'house_rent')!;
    const water = monthlySuggestionsService.getSnapshot().suggestions.find(s => s.templateKey === 'water_bill')!;
    const mobile = monthlySuggestionsService.getSnapshot().suggestions.find(s => s.templateKey === 'mobile_recharge')!;

    await monthlySuggestionsService.updateSuggestion(rent.id, {
      title: 'My Custom Rent',
      category: 'Housing',
      suggestedAmount: 16500,
      dueDay: 2,
      isActive: true
    });
    await monthlySuggestionsService.deleteSuggestion(water.id);
    await monthlySuggestionsService.toggleSuggestionActive(mobile.id, false);
    const gym = await monthlySuggestionsService.createSuggestion({
      title: 'Gym Membership',
      category: 'Health & Fitness',
      suggestedAmount: 1200,
      dueDay: 14,
      isActive: true
    });

    // Restoring missing defaults restores only Water bill without overwriting 'My Custom Rent'
    const restored = await monthlySuggestionsService.initializeDefaultSuggestions();
    assert.equal(restored.length, 1);
    assert.equal(restored[0]?.templateKey, 'water_bill');
    const rentAfterRestore = monthlySuggestionsService.getSnapshot().suggestions.find(s => s.id === rent.id)!;
    assert.equal(rentAfterRestore.title, 'My Custom Rent');
    assert.equal(rentAfterRestore.suggestedAmount, 16500);

    // Confirm partial selection (Rent + Gym) in December 2026
    const result = await monthlySuggestionsService.confirmSelectedSuggestions({
      suggestionIds: [rent.id, gym.id],
      targetMonth: '2026-12',
      todayDate: '2026-12-15',
      paymentMethod: 'Bank Transfer'
    });

    assert.equal(result.added.length, 2);
    assert.equal(result.failed.length, 0);
    assert.equal(state.expenses.length, 2);

    // Repository expenses updated immediately so Expenses page + Dashboard + Reports reflect real totals
    assert.equal(repository.getExpenses().length, 2);
    const totalsAfterAdd = calculateFinancialTotals([], repository.getExpenses(), [], []);
    assert.equal(totalsAfterAdd.totalExpenses, 16500 + 1200);

    // Concurrent / double-click submission of same suggestion must NOT duplicate expenses
    const [resA, resB] = await Promise.all([
      monthlySuggestionsService.confirmSelectedSuggestions({
        suggestionIds: [rent.id],
        targetMonth: '2026-12',
        todayDate: '2026-12-15',
        paymentMethod: 'Cash'
      }),
      monthlySuggestionsService.confirmSelectedSuggestions({
        suggestionIds: [rent.id],
        targetMonth: '2026-12',
        todayDate: '2026-12-15',
        paymentMethod: 'Cash'
      })
    ]);
    assert.equal(resA.added.length, 0);
    assert.equal(resB.added.length, 0);
    assert.equal(resA.alreadyAdded.length, 1);
    assert.equal(resB.alreadyAdded.length, 1);
    assert.equal(state.expenses.length, 2);

    // Partial failure reporting when one item fails mid-batch
    const gas = monthlySuggestionsService.getSnapshot().suggestions.find(s => s.templateKey === 'gas_cylinder')!;
    const internet = monthlySuggestionsService.getSnapshot().suggestions.find(s => s.templateKey === 'internet_wifi')!;
    state.failRpcSuggestionIds.add(gas.id);

    const partialRes = await monthlySuggestionsService.confirmSelectedSuggestions({
      suggestionIds: [gas.id, internet.id],
      targetMonth: '2026-12',
      todayDate: '2026-12-15',
      paymentMethod: 'Debit Card'
    });
    assert.equal(partialRes.added.length, 1);
    assert.equal(partialRes.added[0]?.suggestionId, internet.id);
    assert.equal(partialRes.failed.length, 1);
    assert.equal(partialRes.failed[0]?.suggestionId, gas.id);

    // Popup auto-open, dismissal persistence, and year rollover (2026-12 -> 2027-01)
    assert.equal(
      shouldAutoOpenMonthlySuggestionsPopup({
        isAuthenticated: true,
        isOffline: false,
        isReady: true,
        isDashboardTab: true,
        targetMonth: '2026-12',
        suggestions: monthlySuggestionsService.getSnapshot().suggestions,
        logs: monthlySuggestionsService.getSnapshot().logs,
        promptState: null
      }),
      true
    );

    const dismissed = await monthlySuggestionsService.dismissMonthlyPrompt('2026-12');
    assert.equal(
      shouldAutoOpenMonthlySuggestionsPopup({
        isAuthenticated: true,
        isOffline: false,
        isReady: true,
        isDashboardTab: true,
        targetMonth: '2026-12',
        suggestions: monthlySuggestionsService.getSnapshot().suggestions,
        logs: monthlySuggestionsService.getSnapshot().logs,
        promptState: dismissed
      }),
      false
    );

    // New calendar month & year (January 2027) re-prompts cleanly with all active items pending again!
    assert.equal(
      shouldAutoOpenMonthlySuggestionsPopup({
        isAuthenticated: true,
        isOffline: false,
        isReady: true,
        isDashboardTab: true,
        targetMonth: '2027-01',
        suggestions: monthlySuggestionsService.getSnapshot().suggestions,
        logs: monthlySuggestionsService.getSnapshot().logs,
        promptState: dismissed
      }),
      true
    );

    // Account switching clears User A state and prevents cross-user data leakage
    activeUser = USER_B;
    monthlySuggestionsService.clearState();
    assert.equal(monthlySuggestionsService.getSnapshot().suggestions.length, 0);
    await monthlySuggestionsService.loadUserData(true);
    assert.equal(monthlySuggestionsService.getSnapshot().suggestions.length, 0);
  } finally {
    cleanupTestEnv();
  }
});

test('4. Offline Read-Only Mode caches synced suggestions/logs/promptStates safely and blocks every mutation', async () => {
  const previousWindow = (globalThis as any).window;
  try {
    const existingWin = previousWindow && typeof previousWindow === 'object' ? previousWindow : {};
    (globalThis as any).window = {
      ...existingWin,
      addEventListener: typeof existingWin.addEventListener === 'function' ? existingWin.addEventListener : () => {},
      removeEventListener: typeof existingWin.removeEventListener === 'function' ? existingWin.removeEventListener : () => {},
      dispatchEvent: typeof existingWin.dispatchEvent === 'function' ? existingWin.dispatchEvent : () => true,
      localStorage: {
        getItem(key: string) {
          if (key === 'xos_auth_session') {
            return JSON.stringify({
              user: { id: USER_A },
              access_token: 'offline-tok',
              refresh_token: 'offline-ref',
              expires_at: Math.floor(Date.now() / 1000) + 3600
            });
          }
          return null;
        },
        setItem() {},
        removeItem() {}
      }
    };

    const adapter = createInMemoryCacheAdapter();
    configureOfflineCacheStorageForTests(adapter);
    const { client, state } = createStatefulMockSupabase(() => USER_A);
    configureMonthlySuggestionsClientForTests(client, true);
    configureRepositoryBackendForTests(client, true);
    configureConnectivityForTests({ status: 'online', browserOnLine: true });

    await monthlySuggestionsService.loadUserData(true);
    const created = await monthlySuggestionsService.createSuggestion({
      title: 'Offline Cached Rent',
      category: 'Housing',
      suggestedAmount: 14000,
      dueDay: 1,
      isActive: true
    });
    await monthlySuggestionsService.dismissMonthlyPrompt('2026-12');

    // Verify OfflineCache saved record properly & strips forbidden credential keys
    await offlineCache.saveMonthlySuggestions(USER_A, {
      suggestions: [
        {
          ...created,
          access_token: 'strip-secret'
        } as unknown as MonthlyExpenseSuggestion
      ],
      logs: [],
      promptStates: monthlySuggestionsService.getSnapshot().promptStates
    });
    const rawCached = await offlineCache.loadMonthlySuggestions(USER_A);
    assert.ok(rawCached);
    assert.equal('access_token' in (rawCached.suggestions[0] as any), false);
    assert.equal(await offlineCache.loadMonthlySuggestions(USER_B), null);

    // Go OFFLINE & clear in-memory service state to simulate reload offline
    configureConnectivityForTests({ status: 'offline', browserOnLine: false });
    resetMonthlySuggestionsStateForTests();
    const writesBeforeOffline = state.writes.length;

    await monthlySuggestionsService.loadUserData(true);
    const offlineSnap = monthlySuggestionsService.getSnapshot();
    assert.equal(offlineSnap.servedFromCache, true);
    assert.equal(offlineSnap.suggestions.length, 1);
    assert.equal(offlineSnap.suggestions[0]?.title, 'Offline Cached Rent');

    // Popup must NEVER auto-open when offline
    assert.equal(
      shouldAutoOpenMonthlySuggestionsPopup({
        isAuthenticated: true,
        isOffline: true,
        isReady: true,
        isDashboardTab: true,
        targetMonth: '2027-01',
        suggestions: offlineSnap.suggestions,
        logs: offlineSnap.logs,
        promptState: null
      }),
      false
    );

    // Every write/mutation throws OfflineReadOnlyError and produces ZERO DB writes
    await assert.rejects(
      () => monthlySuggestionsService.initializeDefaultSuggestions(),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () =>
        monthlySuggestionsService.createSuggestion({
          title: 'Blocked',
          category: 'Other',
          suggestedAmount: 100,
          dueDay: 1
        }),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () =>
        monthlySuggestionsService.updateSuggestion(created.id, {
          title: 'Blocked Edit',
          category: 'Other',
          suggestedAmount: 100,
          dueDay: 1
        }),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () => monthlySuggestionsService.toggleSuggestionActive(created.id, false),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () => monthlySuggestionsService.deleteSuggestion(created.id),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () => monthlySuggestionsService.dismissMonthlyPrompt('2027-01'),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () =>
        monthlySuggestionsService.confirmSelectedSuggestions({
          suggestionIds: [created.id],
          targetMonth: '2026-12'
        }),
      err => isOfflineReadOnlyError(err)
    );
    assert.equal(state.writes.length, writesBeforeOffline);

    // Uncached user offline fails honestly with OfflineUncachedError
    await offlineCache.clearAllCaches();
    resetMonthlySuggestionsStateForTests();
    await assert.rejects(
      () => monthlySuggestionsService.loadUserData(true),
      err => isOfflineUncachedError(err)
    );
  } finally {
    (globalThis as any).window = previousWindow;
    cleanupTestEnv();
  }
});

test('5. Monthly Suggestions UI components render accurately across popup, manager, and dashboard card', () => {
  const sampleSuggestion: MonthlyExpenseSuggestion = {
    id: 'sug-1',
    userId: USER_A,
    title: 'House rent',
    category: 'Housing',
    suggestedAmount: 15000,
    dueDay: 1,
    description: 'Monthly apartment rent',
    isActive: true,
    templateKey: 'house_rent',
    sortOrder: 1,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z'
  };

  const cycleItems = buildMonthlySuggestionCycleItems([sampleSuggestion], [], '2026-12');

  const cardHtml = renderToStaticMarkup(
    React.createElement(MonthlySuggestionsDashboardCard, {
      monthLabel: 'December 2026',
      currency: 'INR',
      cycleItems,
      totalSavedCount: 1,
      loading: false,
      onOpenPopup: () => {},
      onOpenManager: () => {}
    })
  );
  assert.ok(cardHtml.includes('Monthly Expense Plan · December 2026'));
  assert.ok(cardHtml.includes('Review (1)'));
  assert.ok(cardHtml.includes('Manage'));

  const popupHtml = renderToStaticMarkup(
    React.createElement(MonthlySuggestionsPopupModal, {
      isOpen: true,
      onClose: () => {},
      onMaybeLater: () => {},
      onOpenManager: () => {},
      monthLabel: 'December 2026',
      targetMonth: '2026-12',
      currency: 'INR',
      cycleItems,
      loading: false,
      error: null,
      isOffline: false,
      hasAnySuggestions: true,
      onInitializeDefaults: async () => [],
      onConfirmSelected: async () => ({
        targetMonth: '2026-12',
        added: [],
        alreadyAdded: [],
        failed: []
      })
    })
  );
  assert.ok(popupHtml.includes('Your monthly expenses'));
  assert.ok(popupHtml.includes('Review your regular expenses and add them to this month’s plan.'));
  assert.ok(popupHtml.includes('December 2026'));
  assert.ok(popupHtml.includes('House rent'));
  assert.ok(popupHtml.includes('Add selected expenses'));
  assert.ok(popupHtml.includes('Manage suggestions'));
  assert.ok(popupHtml.includes('Maybe later'));

  const managerHtml = renderToStaticMarkup(
    React.createElement(MonthlySuggestionsManagerModal, {
      isOpen: true,
      onClose: () => {},
      currency: 'INR',
      monthLabel: 'December 2026',
      expenseCategories: ['Housing', 'Utilities', 'Other'],
      suggestions: [sampleSuggestion],
      addedSuggestionIdsForMonth: new Set<string>(),
      isOffline: true,
      onInitializeDefaults: async () => [],
      onCreateSuggestion: async () => sampleSuggestion,
      onUpdateSuggestion: async () => sampleSuggestion,
      onToggleSuggestionActive: async () => sampleSuggestion,
      onDeleteSuggestion: async () => {}
    })
  );
  assert.ok(managerHtml.includes('Monthly Expense Suggestions'));
  assert.ok(managerHtml.includes('House rent'));
  assert.ok(managerHtml.includes('You are currently offline. You can view saved suggestions only.'));
});
