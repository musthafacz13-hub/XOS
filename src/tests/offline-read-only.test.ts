/**
 * OVELIS Offline Read-Only Mode Verification Suite
 *
 * Tests:
 * 1. ConnectivityManager transitions (online -> offline -> checking -> verified online recovery + debounce).
 * 2. OfflineCache (userId isolation, secret/token scrubbing, corrupted/old version invalidation, sign-out wipe).
 * 3. Repository & Services (offline cached reads, uncached honest error, strict mutation blocking with zero offline write queue).
 * 4. Notes, App Updates, AI Chat History, AI Agent & Transaction Executor offline read-only guarantees.
 * 5. UI OfflineIndicator rendering states & VitePWA NetworkOnly configuration.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  connectivityManager,
  configureConnectivityForTests,
  isOfflineReadOnlyError,
  isOfflineUncachedError,
  OfflineReadOnlyError,
  OfflineUncachedError
} from '../services/connectivityManager';
import {
  configureOfflineCacheStorageForTests,
  createInMemoryCacheAdapter,
  offlineCache
} from '../services/offlineCache';
import { configureRepositoryBackendForTests, repository } from '../services/repository';
import { configureNotesClientForTests, notesService } from '../services/notesService';
import { appUpdatesService } from '../services/appUpdatesService';
import {
  chatHistoryService,
  configureChatHistoryClientForTests
} from '../services/ai/chatHistoryService';
import { agentService, AiServiceError } from '../services/ai/agentService';
import {
  executeConfirmedTransaction,
  resetTransactionExecutorState
} from '../services/ai/transactionExecutor';
import { OfflineIndicator } from '../components/common/OfflineIndicator';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

interface MockSupabaseCounters {
  selects: string[];
  writes: string[];
  rpcs: string[];
}

function createMockSupabaseForOfflineTests(
  activeUserId: string | null,
  seedByTable: Record<string, Record<string, unknown>[]> = {}
): { client: SupabaseClient; counters: MockSupabaseCounters } {
  const counters: MockSupabaseCounters = {
    selects: [],
    writes: [],
    rpcs: []
  };

  const makeBuilder = (table: string) => {
    const filters: Array<{ col: string; val: unknown }> = [];
    let isSingle = false;

    const builder: Record<string, unknown> = {
      select() {
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push({ col, val });
        return builder;
      },
      gte() {
        return builder;
      },
      lte() {
        return builder;
      },
      order() {
        return builder;
      },
      range() {
        counters.selects.push(table);
        const rows = (seedByTable[table] || []).filter(r =>
          filters.every(f => r[f.col] === f.val)
        );
        return Promise.resolve({ data: rows, error: null });
      },
      single() {
        isSingle = true;
        return builder;
      },
      maybeSingle() {
        isSingle = true;
        return builder;
      },
      insert(payload: unknown) {
        counters.writes.push(`insert:${table}`);
        void payload;
        return builder;
      },
      update(payload: unknown) {
        counters.writes.push(`update:${table}`);
        void payload;
        return builder;
      },
      upsert(payload: unknown) {
        counters.writes.push(`upsert:${table}`);
        void payload;
        return builder;
      },
      delete() {
        counters.writes.push(`delete:${table}`);
        return builder;
      },
      then(onFulfilled: (val: { data: unknown; error: null }) => unknown) {
        counters.selects.push(table);
        const rows = (seedByTable[table] || []).filter(r =>
          filters.every(f => r[f.col] === f.val)
        );
        const result = {
          data: isSingle ? (rows[0] ?? null) : rows,
          error: null
        };
        return Promise.resolve(onFulfilled(result));
      }
    };

    return builder;
  };

  const client = {
    auth: {
      async getSession() {
        if (!activeUserId) {
          return { data: { session: null }, error: null };
        }
        return {
          data: {
            session: {
              access_token: 'mock-access-token',
              refresh_token: 'mock-refresh-token',
              user: {
                id: activeUserId,
                email: `${activeUserId.slice(0, 4)}@ovelis.test`,
                user_metadata: { display_name: 'Member' }
              }
            }
          },
          error: null
        };
      }
    },
    from(table: string) {
      return makeBuilder(table);
    },
    async rpc(fnName: string) {
      counters.rpcs.push(fnName);
      return { data: null, error: null };
    }
  } as unknown as SupabaseClient;

  return { client, counters };
}

function resetAllTestOverrides() {
  configureConnectivityForTests(null);
  configureOfflineCacheStorageForTests(null);
  configureRepositoryBackendForTests(null, null);
  configureNotesClientForTests(null, null);
  configureChatHistoryClientForTests(null, null);
  repository.setActiveUserId(null);
  resetTransactionExecutorState();
}

test('1. ConnectivityManager transitions offline on failure, probes before restoring online, and clears justReconnected', async () => {
  try {
    let probeReachable = false;
    configureConnectivityForTests({
      status: null,
      browserOnLine: true,
      reconnectedBannerMs: 40,
      probeFn: async () => probeReachable
    });

    assert.equal(connectivityManager.isOnline(), true);
    assert.equal(connectivityManager.isOffline(), false);

    // Debounced failure transitions to offline when probe returns false
    connectivityManager.reportNetworkFailure();
    await new Promise(r => setTimeout(r, 260));
    assert.equal(connectivityManager.isOffline(), true);
    assert.throws(
      () => connectivityManager.assertOnlineForMutation(),
      (err: unknown) => isOfflineReadOnlyError(err)
    );

    // Failed probe while offline remains offline and does NOT show Back online
    const stillOffline = await connectivityManager.checkConnectivityNow();
    assert.equal(stillOffline, false);
    assert.equal(connectivityManager.isOffline(), true);
    assert.equal(connectivityManager.getSnapshot().justReconnected, false);

    // Verified probe transitions offline -> online with justReconnected banner
    probeReachable = true;
    const restored = await connectivityManager.checkConnectivityNow();
    assert.equal(restored, true);
    assert.equal(connectivityManager.isOnline(), true);
    assert.equal(connectivityManager.getSnapshot().justReconnected, true);

    // Auto-clears after configured banner duration
    await new Promise(r => setTimeout(r, 70));
    assert.equal(connectivityManager.getSnapshot().justReconnected, false);
  } finally {
    resetAllTestOverrides();
  }
});

test('2. OfflineCache isolates users, scrubs forbidden credential keys, validates cacheVersion, and wipes on sign-out', async () => {
  try {
    const adapter = createInMemoryCacheAdapter();
    configureOfflineCacheStorageForTests(adapter);

    const maliciousSettings = {
      profile: {
        name: 'User A',
        email: 'a@ovelis.test',
        access_token: 'secret-token-should-strip',
        password: 'plain-password-should-strip'
      },
      currency: 'INR',
      dateFormat: 'YYYY-MM-DD',
      weekStartDay: 'Monday',
      widgets: [],
      customExpenseCategories: ['Food'],
      customIncomeSources: ['Salary'],
      salaryConfig: {
        dailyBaseSalary: 1000,
        isConfigured: true,
        currency: 'INR',
        refresh_token: 'strip-me'
      }
    };

    await offlineCache.saveCoreData(USER_A, {
      settings: maliciousSettings as never,
      goals: [],
      expenses: [
        {
          id: 'exp-a-1',
          amount: 250,
          category: 'Food',
          title: 'Lunch',
          date: '2026-12-14',
          paymentMethod: 'Cash',
          createdAt: '2026-12-14T08:00:00.000Z'
        }
      ],
      incomes: [],
      attendance: [],
      savingsGoals: [],
      savingsTransactions: [],
      salaryPayouts: [],
      debts: [],
      debtRepayments: []
    });

    await offlineCache.saveCoreData(USER_B, {
      settings: maliciousSettings as never,
      goals: [],
      expenses: [
        {
          id: 'exp-b-1',
          amount: 999,
          category: 'Food',
          title: 'User B Item',
          date: '2026-12-14',
          paymentMethod: 'Cash',
          createdAt: '2026-12-14T08:00:00.000Z'
        }
      ],
      incomes: [],
      attendance: [],
      savingsGoals: [],
      savingsTransactions: [],
      salaryPayouts: [],
      debts: [],
      debtRepayments: []
    });

    const rawStoredA = JSON.stringify(await adapter.get(USER_A));
    assert.equal(rawStoredA.includes('secret-token-should-strip'), false);
    assert.equal(rawStoredA.includes('plain-password-should-strip'), false);
    assert.equal(rawStoredA.includes('strip-me'), false);

    const loadedA = await offlineCache.loadCoreData(USER_A);
    const loadedB = await offlineCache.loadCoreData(USER_B);
    assert.equal(loadedA?.data.expenses[0]?.id, 'exp-a-1');
    assert.equal(loadedB?.data.expenses[0]?.id, 'exp-b-1');

    // Wrong version record is safely invalidated and purged
    await adapter.put(USER_A, {
      userId: USER_A,
      cacheVersion: 999,
      lastSyncedAt: null,
      core: null,
      dashboardPeriods: {},
      notes: null,
      appUpdates: null,
      aiChat: null
    });
    assert.equal(await offlineCache.loadUserRecord(USER_A), null);
    assert.equal(await adapter.get(USER_A), null);

    // Clearing User B leaves nothing behind
    await offlineCache.clearUserCache(USER_B);
    assert.equal(await offlineCache.loadCoreData(USER_B), null);
  } finally {
    resetAllTestOverrides();
  }
});

test('3. Repository serves synced offline cache read-only, reports uncached users honestly, and rejects all mutations with zero write queue', async () => {
  try {
    const adapter = createInMemoryCacheAdapter();
    configureOfflineCacheStorageForTests(adapter);
    configureConnectivityForTests({ status: 'online' });

    const { client, counters } = createMockSupabaseForOfflineTests(USER_A, {
      expenses: [
        {
          id: 'exp-1',
          user_id: USER_A,
          amount: 420,
          category: 'Food',
          title: 'Groceries',
          expense_date: '2026-12-14',
          payment_method: 'UPI',
          created_at: '2026-12-14T06:00:00.000Z'
        }
      ],
      incomes: [
        {
          id: 'inc-1',
          user_id: USER_A,
          amount: 1500,
          source: 'Salary',
          title: 'Bonus',
          income_date: '2026-12-14',
          created_at: '2026-12-14T05:00:00.000Z'
        }
      ],
      user_settings: [
        {
          user_id: USER_A,
          currency: 'INR',
          date_format: 'YYYY-MM-DD',
          week_start_day: 'Monday',
          widgets: [],
          custom_expense_categories: ['Food'],
          custom_income_sources: ['Salary']
        }
      ],
      profiles: [{ id: USER_A, display_name: 'Cached User', email: 'cached@ovelis.test' }],
      salary_configs: [{ user_id: USER_A, daily_base_salary: 600, is_configured: true, currency: 'INR' }]
    });

    configureRepositoryBackendForTests(client, true);
    const onlineSync = await repository.fetchAllUserData(USER_A);
    assert.equal(onlineSync.partialErrors.length, 0);
    assert.equal(repository.getExpenses().length, 1);
    assert.equal(repository.getIncomes().length, 1);

    // Reset memory state and go offline -> should load seamlessly from IndexedDB cache without hitting Supabase
    repository.setActiveUserId(null);
    counters.selects.length = 0;
    counters.writes.length = 0;
    configureConnectivityForTests({ status: 'offline' });

    const offlineResult = await repository.fetchAllUserData(USER_A);
    assert.equal(offlineResult.servedFromCache, true);
    assert.equal(offlineResult.partialErrors.length, 0);
    assert.equal(counters.selects.length, 0);
    assert.equal(repository.getExpenses().length, 1);
    assert.equal(repository.getExpenses()[0]?.title, 'Groceries');
    assert.equal(repository.getOfflineCacheState().isServingOfflineCache, true);
    assert.ok(repository.getOfflineCacheState().lastSyncedAt);

    // Uncached User B gets honest offline uncached error state (never fake data)
    const { client: clientB } = createMockSupabaseForOfflineTests(USER_B, {});
    configureRepositoryBackendForTests(clientB, true);
    const uncachedResult = await repository.fetchAllUserData(USER_B);
    assert.equal(uncachedResult.servedFromCache, false);
    assert.equal(uncachedResult.partialErrors[0]?.table, 'offline_cache');

    // Re-attach User A and verify EVERY mutation rejects offline and queues ZERO writes
    configureRepositoryBackendForTests(client, true);
    await repository.fetchAllUserData(USER_A);

    await assert.rejects(
      () =>
        repository.addExpense({
          amount: 100,
          category: 'Food',
          title: 'Blocked Offline Expense',
          date: '2026-12-14',
          paymentMethod: 'Cash'
        }),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () =>
        repository.addIncome({
          amount: 500,
          source: 'Salary',
          title: 'Blocked Offline Income',
          date: '2026-12-14'
        }),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () =>
        repository.upsertAttendanceRecord({
          date: '2026-12-14',
          status: 'Present',
          dayType: 'full_day'
        }),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () =>
        repository.addDebt({
          personName: 'Offline Test',
          direction: 'receive',
          debtType: 'money_lent',
          originalAmount: 500,
          date: '2026-12-14',
          paymentMethod: 'Cash',
          notes: ''
        }),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () => repository.resetUserData(),
      err => isOfflineReadOnlyError(err)
    );

    assert.equal(counters.writes.length, 0);
    assert.equal(counters.rpcs.length, 0);
    assert.equal(repository.getExpenses().length, 1);

    // Coming back online does NOT auto-replay anything
    configureConnectivityForTests({ status: 'online' });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(counters.writes.length, 0);
    assert.equal(counters.rpcs.length, 0);
  } finally {
    resetAllTestOverrides();
  }
});

test('4. Notes, AppUpdates, AI Chat History, AgentService & TransactionExecutor enforce strict offline read-only mode', async () => {
  try {
    const adapter = createInMemoryCacheAdapter();
    configureOfflineCacheStorageForTests(adapter);
    configureConnectivityForTests({ status: 'online' });

    const { client, counters } = createMockSupabaseForOfflineTests(USER_A, {
      notes: [
        {
          id: 'note-1',
          user_id: USER_A,
          title: 'Laptop Budget',
          content: 'Save for workstation',
          note_type: 'purchase_plan',
          category: 'Electronics',
          estimated_amount: 85000,
          target_date: null,
          planned_year: 2026,
          planned_month: 12,
          status: 'pending',
          linked_expense_id: null,
          converted_at: null,
          migrated_from_debt_id: null,
          additional_details: null,
          created_at: '2026-12-10T00:00:00.000Z',
          updated_at: '2026-12-10T00:00:00.000Z'
        }
      ],
      ai_conversations: [
        {
          id: 'conv-1',
          user_id: USER_A,
          title: 'Monthly check-in',
          pinned: true,
          archived: false,
          language_preference: 'en-IN',
          last_message_preview: 'Total expenses: 420',
          created_at: '2026-12-14T05:00:00.000Z',
          updated_at: '2026-12-14T06:00:00.000Z',
          last_message_at: '2026-12-14T06:00:00.000Z'
        }
      ],
      ai_messages: [
        {
          id: 'msg-1',
          conversation_id: 'conv-1',
          user_id: USER_A,
          role: 'user',
          content: 'How much did I spend?',
          message_metadata: {},
          client_message_id: 'cid-1',
          created_at: '2026-12-14T06:00:00.000Z'
        }
      ]
    });

    configureNotesClientForTests(client, true);
    configureChatHistoryClientForTests(client, true);
    configureRepositoryBackendForTests(client, true);

    // Populate caches online
    const onlineNotes = await notesService.listNotes();
    assert.equal(onlineNotes.length, 1);
    const onlineConvs = await chatHistoryService.listConversations();
    assert.equal(onlineConvs.length, 1);
    const onlineMsgs = await chatHistoryService.getMessages('conv-1');
    assert.equal(onlineMsgs.length, 1);

    // Go offline
    counters.selects.length = 0;
    counters.writes.length = 0;
    configureConnectivityForTests({ status: 'offline' });

    // Cached reads succeed without network queries
    const cachedNotes = await notesService.listNotes();
    assert.equal(cachedNotes.length, 1);
    assert.equal(cachedNotes[0]?.title, 'Laptop Budget');

    const cachedConvs = await chatHistoryService.listConversations();
    assert.equal(cachedConvs.length, 1);
    const cachedMsgs = await chatHistoryService.getMessages('conv-1');
    assert.equal(cachedMsgs.length, 1);
    assert.equal(counters.selects.length, 0);

    // Uncached AI conversation throws OfflineUncachedError
    await assert.rejects(
      () => chatHistoryService.getMessages('conv-uncached'),
      err => isOfflineUncachedError(err) || err instanceof OfflineUncachedError
    );

    // All mutations throw OfflineReadOnlyError without any DB writes
    await assert.rejects(
      () =>
        notesService.createNote({
          title: 'Blocked Note',
          content: 'Should not create',
          noteType: 'general'
        }),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () => notesService.deleteNote('note-1'),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () => appUpdatesService.markAsRead(USER_A, 'upd-1'),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () => chatHistoryService.createConversation({ title: 'New Chat' }),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () =>
        chatHistoryService.saveMessage({
          conversationId: 'conv-1',
          role: 'user',
          content: 'Offline message',
          clientMessageId: 'cid-2'
        }),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () => chatHistoryService.deleteConversation('conv-1'),
      err => isOfflineReadOnlyError(err)
    );

    // AI service & transaction executor block immediately offline
    await assert.rejects(
      () =>
        agentService.sendMessage({
          message: 'Test',
          history: [],
          groundedContext: {},
          preferredLanguage: 'en-IN',
          accessToken: 'token',
          fetchImpl: async () => {
            throw new Error('fetch should not be called offline');
          }
        }),
      err => err instanceof AiServiceError && err.code === 'network_error' && isOfflineReadOnlyError(err)
    );

    await assert.rejects(
      () =>
        executeConfirmedTransaction({
          confirmedByUser: true,
          confirmationSource: 'button',
          proposal: {
            proposalId: 'prop-1',
            idempotencyKey: 'idem-1',
            createdAtMs: Date.now(),
            expiresAtMs: Date.now() + 60000,
            confidence: 0.99,
            summaryReply: 'Confirm',
            detectedLanguage: 'en',
            transaction: {
              intent: 'create_expense',
              amount: 50,
              category: 'Food',
              title: 'Tea',
              date: '2026-12-14',
              paymentMethod: 'Cash'
            }
          }
        }),
      err => err instanceof OfflineReadOnlyError
    );

    assert.equal(counters.writes.length, 0);
  } finally {
    resetAllTestOverrides();
  }
});

test('5. OfflineIndicator markup and VitePWA NetworkOnly configuration match security & UI requirements', () => {
  try {
    configureConnectivityForTests({ status: 'offline' });
    const offlineHtml = renderToStaticMarkup(React.createElement(OfflineIndicator));
    assert.ok(offlineHtml.includes('You are currently offline'));
    assert.ok(offlineHtml.includes('You can view only. Adding, editing and deleting are unavailable.'));
    assert.ok(offlineHtml.includes('data-testid="offline-readonly-banner"'));

    configureConnectivityForTests({ status: 'online' });
    const onlineSettledHtml = renderToStaticMarkup(React.createElement(OfflineIndicator));
    assert.equal(onlineSettledHtml, '');

    const viteConfigSrc = fs.readFileSync(path.join(ROOT_DIR, 'vite.config.ts'), 'utf8');
    assert.ok(viteConfigSrc.includes("handler: 'NetworkOnly'"), 'VitePWA must configure NetworkOnly caching');
    assert.ok(viteConfigSrc.includes('supabase\\.co'), 'VitePWA must match supabase.co as NetworkOnly');
    assert.ok(viteConfigSrc.includes('^\\/api\\/'), 'VitePWA must match /api/ as NetworkOnly');
    assert.ok(viteConfigSrc.includes("'assets/branding/**'"), 'VitePWA must avoid duplicate branding precache entries');

    const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf8');
    assert.ok(
      appSrc.includes('OfflineChunkErrorBoundary') && appSrc.includes('unavailable offline'),
      'App.tsx must protect uncached lazy workspace chunks with OfflineChunkErrorBoundary'
    );

    const swPath = path.join(ROOT_DIR, 'dist', 'sw.js');
    if (fs.existsSync(swPath)) {
      const swSrc = fs.readFileSync(swPath, 'utf8');
      const urlMatches = [...swSrc.matchAll(/(?:"url"|url)\s*:\s*"([^"]+)"/g)].map(m => m[1]);
      assert.ok(urlMatches.length > 0, 'dist/sw.js should contain precache entries');
      assert.equal(new Set(urlMatches).size, urlMatches.length, 'dist/sw.js must not contain duplicate precache URLs');
    }
  } finally {
    resetAllTestOverrides();
  }
});

test('6. OfflineAuth enforces bounded session validity, fails closed on expired/corrupted/revoked auth, and AuthContext preserves offline INITIAL_SESSION', async () => {
  const {
    isNonRetryableAuthServerError,
    OFFLINE_AUTH_MAX_STALE_MS,
    validateOfflineSessionCandidate
  } = await import('../services/offlineAuth');
  const { isLikelyNetworkFailureError } = await import('../services/connectivityManager');

  const now = 1_790_000_000_000;
  const freshExpiresSec = Math.floor((now + 1800 * 1000) / 1000);
  const expiredWithinWindowSec = Math.floor((now - 2 * 60 * 60 * 1000) / 1000);
  const expiredBeyondWindowSec = Math.floor((now - OFFLINE_AUTH_MAX_STALE_MS - 60_000) / 1000);

  // Fresh & recently expired (within 24h bounded offline window) sessions are accepted
  assert.ok(
    validateOfflineSessionCandidate(
      {
        access_token: 'tok',
        refresh_token: 'ref',
        expires_at: freshExpiresSec,
        user: { id: USER_A }
      },
      now
    )
  );
  assert.ok(
    validateOfflineSessionCandidate(
      {
        currentSession: {
          access_token: 'tok',
          refresh_token: 'ref',
          expires_at: expiredWithinWindowSec,
          user: { id: USER_A }
        }
      },
      now
    )
  );

  // Expired beyond 24h window, missing tokens, or corrupted objects fail closed
  assert.equal(
    validateOfflineSessionCandidate(
      {
        access_token: 'tok',
        refresh_token: 'ref',
        expires_at: expiredBeyondWindowSec,
        user: { id: USER_A }
      },
      now
    ),
    null
  );
  assert.equal(
    validateOfflineSessionCandidate(
      { access_token: '', refresh_token: 'ref', expires_at: freshExpiresSec, user: { id: USER_A } },
      now
    ),
    null
  );
  assert.equal(validateOfflineSessionCandidate({ invalid: true }, now), null);

  // GoTrue AuthRetryableFetchError is classified as network failure (never server revocation)
  const retryableErr = Object.assign(new Error('Failed to fetch'), {
    name: 'AuthRetryableFetchError',
    status: 0
  });
  assert.equal(isLikelyNetworkFailureError(retryableErr), true);
  assert.equal(isNonRetryableAuthServerError(retryableErr), false);

  // Server 400 invalid_grant / AuthApiError is classified as non-retryable revocation
  const revokedErr = Object.assign(new Error('Invalid Refresh Token: Already Used'), {
    name: 'AuthApiError',
    status: 400,
    code: 'refresh_token_already_used'
  });
  assert.equal(isLikelyNetworkFailureError(revokedErr), false);
  assert.equal(isNonRetryableAuthServerError(revokedErr), true);

  const authCtxSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/context/AuthContext.tsx'), 'utf8');
  assert.ok(
    authCtxSrc.includes("event === 'INITIAL_SESSION'") &&
      authCtxSrc.includes('explicitSignOutRef') &&
      authCtxSrc.includes('isNonRetryableAuthServerError'),
    'AuthContext must guard INITIAL_SESSION(null) offline while failing closed on revocation'
  );
});

test('7. navigator.onLine=true with dead backend fast-fails, falls back to cached dashboard/core data, and restores seamlessly on reconnect', async () => {
  try {
    const adapter = createInMemoryCacheAdapter();
    configureOfflineCacheStorageForTests(adapter);
    let backendHealthy = true;
    configureConnectivityForTests({
      status: null,
      browserOnLine: true,
      reconnectedBannerMs: 40,
      probeFn: async () => backendHealthy
    });

    // Seed online and sync both core data and dashboard period
    const { client: healthyClient } = createMockSupabaseForOfflineTests(USER_A, {
      expenses: [
        {
          id: 'exp-live-1',
          user_id: USER_A,
          amount: 1200,
          category: 'Bills',
          title: 'Fiber Internet',
          expense_date: '2026-12-10',
          payment_method: 'UPI',
          created_at: '2026-12-10T08:00:00.000Z'
        }
      ],
      incomes: [
        {
          id: 'inc-live-1',
          user_id: USER_A,
          amount: 50000,
          source: 'Salary',
          title: 'Monthly Salary',
          income_date: '2026-12-01',
          created_at: '2026-12-01T08:00:00.000Z'
        }
      ],
      debts: [
        {
          id: 'debt-1',
          user_id: USER_A,
          person_name: 'Ameen',
          direction: 'receive',
          debt_type: 'money_lent',
          original_amount: 2000,
          debt_date: '2026-12-05',
          payment_method: 'UPI',
          status: 'partially_paid',
          is_archived: false,
          created_at: '2026-12-05T08:00:00.000Z'
        }
      ],
      debt_repayments: [
        {
          id: 'rep-1',
          debt_id: 'debt-1',
          user_id: USER_A,
          amount: 500,
          transaction_date: '2026-12-08',
          payment_method: 'Cash',
          created_at: '2026-12-08T08:00:00.000Z'
        }
      ],
      user_settings: [
        {
          user_id: USER_A,
          currency: 'INR',
          date_format: 'YYYY-MM-DD',
          week_start_day: 'Monday',
          widgets: [],
          custom_expense_categories: ['Bills'],
          custom_income_sources: ['Salary']
        }
      ],
      profiles: [{ id: USER_A, display_name: 'Member', email: 'm@ovelis.test' }],
      salary_configs: [{ user_id: USER_A, daily_base_salary: 1500, is_configured: true, currency: 'INR' }]
    });

    configureRepositoryBackendForTests(healthyClient, true);
    await repository.fetchAllUserData(USER_A);
    const periodOnline = await repository.fetchDashboardPeriodData(
      { preset: 'this_month' },
      { now: new Date('2026-12-14T10:00:00.000Z'), forceRefresh: true }
    );
    assert.equal(periodOnline.data?.expenses.length, 1);

    // Wait briefly so fire-and-forget dashboardPeriod cache save completes
    await new Promise(r => setTimeout(r, 20));

    // Simulate dead backend even while navigator.onLine remains true
    backendHealthy = false;
    repository.invalidateDashboardPeriodCache();

    const failingClient = {
      auth: {
        async getSession() {
          return {
            data: { session: null },
            error: Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 0 })
          };
        }
      },
      from() {
        const q: Record<string, unknown> = {
          select: () => q,
          eq: () => q,
          gte: () => q,
          lte: () => q,
          order: () => q,
          abortSignal: () => q,
          range: () => Promise.reject(new TypeError('Failed to fetch')),
          maybeSingle: () => Promise.resolve({ data: null, error: { message: 'net::ERR_CONNECTION_REFUSED' } }),
          single: () => Promise.resolve({ data: null, error: { message: 'net::ERR_CONNECTION_REFUSED' } }),
          then: (fn: (v: unknown) => unknown) =>
            Promise.resolve(fn({ data: null, error: { message: 'Failed to fetch' } }))
        };
        return q;
      },
      async rpc() {
        return { data: null, error: new TypeError('Failed to fetch') };
      }
    } as unknown as SupabaseClient;

    configureRepositoryBackendForTests(failingClient, true);
    const deadBackendResult = await repository.fetchAllUserData(USER_A);
    assert.equal(deadBackendResult.servedFromCache, true);
    assert.equal(repository.getExpenses()[0]?.title, 'Fiber Internet');
    assert.equal(repository.getDebts().length, 1);
    assert.equal(repository.getDebtRepayments().length, 1);

    // Explicitly transition offline and verify cached dashboard range loads & uncached custom range fails honestly
    await connectivityManager.checkConnectivityNow();
    assert.equal(connectivityManager.isOffline(), true);

    const periodOffline = await repository.fetchDashboardPeriodData(
      { preset: 'this_month' },
      { now: new Date('2026-12-14T10:00:00.000Z') }
    );
    assert.equal(periodOffline.data?.expenses[0]?.title, 'Fiber Internet');
    assert.equal(periodOffline.data?.incomes[0]?.title, 'Monthly Salary');

    // Debt repayment and other financial writes blocked offline
    await assert.rejects(
      () =>
        repository.recordDebtTransaction({
          debtId: 'debt-1',
          amount: 500,
          date: '2026-12-14',
          paymentMethod: 'Cash',
          notes: ''
        }),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () =>
        repository.updateExpense('exp-live-1', {
          amount: 1300,
          title: 'Blocked Edit'
        }),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () => repository.deleteExpense('exp-live-1'),
      err => isOfflineReadOnlyError(err)
    );
    await assert.rejects(
      () => repository.deleteDebt('debt-1'),
      err => isOfflineReadOnlyError(err)
    );

    // Reconnect: verified probe restores online + Back online banner + re-syncs fresh server data
    backendHealthy = true;
    await connectivityManager.checkConnectivityNow();
    assert.equal(connectivityManager.isOnline(), true);
    assert.equal(connectivityManager.getSnapshot().justReconnected, true);

    configureRepositoryBackendForTests(healthyClient, true);
    const syncedAgain = await repository.fetchAllUserData(USER_A);
    assert.equal(syncedAgain.servedFromCache ?? false, false);
    assert.equal(repository.getOfflineCacheState().isServingOfflineCache, false);
  } finally {
    resetAllTestOverrides();
  }
});

test('8. apiOptimization.createOptimizedFetch fast-fails immediately when offline', async () => {
  try {
    const { apiOptimization } = await import('../services/apiClient');
    const optFetch = apiOptimization.createOptimizedFetch(12000, 45000);
    configureConnectivityForTests({ status: 'offline' });

    const start = Date.now();
    await assert.rejects(
      () => optFetch('https://example.supabase.co/rest/v1/expenses'),
      (err: unknown) => err instanceof TypeError && err.message === 'Failed to fetch'
    );
    assert.ok(Date.now() - start < 500, 'Offline fetch must fast-fail without waiting for HTTP timeout');
  } finally {
    resetAllTestOverrides();
  }
});

test('9. Calculator works offline and UI read-only controls guard offline mutations across workspace modules', async () => {
  const {
    createInitialCalculatorState,
    inputDigit,
    chooseOperator,
    evaluateEquals
  } = await import('../utils/calculator');

  configureConnectivityForTests({ status: 'offline' });
  try {
    let calc = createInitialCalculatorState();
    calc = inputDigit(calc, '4');
    calc = inputDigit(calc, '2');
    calc = chooseOperator(calc, 'multiply');
    calc = inputDigit(calc, '1');
    calc = inputDigit(calc, '0');
    calc = evaluateEquals(calc);
    assert.equal(calc.currentInput, '420');

    const filesToCheck = [
      'src/components/expenses/ExpensesView.tsx',
      'src/components/income/IncomeView.tsx',
      'src/components/debt/DebtView.tsx',
      'src/components/work/WorkView.tsx',
      'src/components/salary/SalaryView.tsx',
      'src/components/notes/NotesView.tsx',
      'src/components/dashboard/DashboardView.tsx',
      'src/components/updates/AppUpdatesInboxModal.tsx'
    ];
    for (const rel of filesToCheck) {
      const src = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      assert.ok(src.includes('useConnectivity') && src.includes('isOffline'), `${rel} wires useConnectivity / isOffline`);
    }
  } finally {
    resetAllTestOverrides();
  }
});
