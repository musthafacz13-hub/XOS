import {
  AccountTransfer,
  AttendanceRecord,
  AppUpdate,
  DebtRecord,
  DebtRepayment,
  Expense,
  Goal,
  Income,
  SalaryPayout,
  SavingsGoal,
  SavingsTransaction,
  UserSettings
} from '../types';
import { DashboardDateFilterPreset } from '../utils/dateRangeFilter';
import { Note } from '../types/notes';
import {
  MonthlyExpensePromptState,
  MonthlyExpenseSuggestion,
  MonthlyExpenseSuggestionLog
} from '../types/monthlySuggestions';
import { AiChatMessage, AiConversation } from './ai/chatHistoryTypes';

export const OFFLINE_CACHE_DB_NAME = 'ovelis_offline_cache_v1';
export const OFFLINE_CACHE_STORE_NAME = 'user_snapshots';
export const OFFLINE_CACHE_VERSION = 1;
const MAX_CACHED_DASHBOARD_PERIODS = 12;

export interface OfflineCoreSnapshot {
  settings: UserSettings;
  goals: Goal[];
  expenses: Expense[];
  incomes: Income[];
  attendance: AttendanceRecord[];
  savingsGoals: SavingsGoal[];
  savingsTransactions: SavingsTransaction[];
  salaryPayouts: SalaryPayout[];
  debts: DebtRecord[];
  debtRepayments: DebtRepayment[];
  accountTransfers?: AccountTransfer[];
}

export interface OfflineDashboardPeriodEntry {
  preset: DashboardDateFilterPreset;
  startDate: string;
  endDate: string;
  expenses: Expense[];
  incomes: Income[];
  fetchedAt: number;
}

export interface OfflineUserCacheRecord {
  userId: string;
  cacheVersion: number;
  lastSyncedAt: string | null;
  core: {
    syncedAt: string;
    data: OfflineCoreSnapshot;
  } | null;
  dashboardPeriods: Record<string, OfflineDashboardPeriodEntry>;
  notes: {
    syncedAt: string;
    items: Note[];
  } | null;
  appUpdates: {
    syncedAt: string;
    items: AppUpdate[];
  } | null;
  aiChat: {
    syncedAt: string;
    conversations: AiConversation[];
    messagesByConversation: Record<string, AiChatMessage[]>;
  } | null;
  monthlySuggestions?: {
    syncedAt: string;
    suggestions: MonthlyExpenseSuggestion[];
    logs: MonthlyExpenseSuggestionLog[];
    promptStates: MonthlyExpensePromptState[];
  } | null;
}

export interface OfflineMonthlySuggestionsSnapshot {
  suggestions: MonthlyExpenseSuggestion[];
  logs: MonthlyExpenseSuggestionLog[];
  promptStates: MonthlyExpensePromptState[];
}

export interface OfflineModuleAvailability {
  lastSyncedAt: string | null;
  hasCore: boolean;
  coreSyncedAt: string | null;
  hasNotes: boolean;
  notesSyncedAt: string | null;
  hasAppUpdates: boolean;
  appUpdatesSyncedAt: string | null;
  hasAiChat: boolean;
  aiChatSyncedAt: string | null;
  hasMonthlySuggestions: boolean;
  monthlySuggestionsSyncedAt: string | null;
  dashboardPeriodKeys: string[];
}

export interface OfflineCacheAdapter {
  get(userId: string): Promise<unknown>;
  put(userId: string, record: OfflineUserCacheRecord): Promise<void>;
  delete(userId: string): Promise<void>;
  clearAll(): Promise<void>;
}

const FORBIDDEN_CREDENTIAL_KEYS = new Set([
  'password',
  'access_token',
  'refresh_token',
  'accesstoken',
  'refreshtoken',
  'provider_token',
  'provider_refresh_token',
  'session',
  'apikey',
  'api_key',
  'authorization',
  'captchatoken',
  'captcha_token',
  'turnstilesecret',
  '__proto__',
  'constructor',
  'prototype'
]);

function isForbiddenCredentialKey(key: string): boolean {
  const lower = key.toLowerCase();
  return FORBIDDEN_CREDENTIAL_KEYS.has(lower) || /^service[_-]role$/.test(lower);
}

function stripForbiddenKeys<T>(input: T, depth = 0): T {
  if (depth > 12 || input === null || input === undefined || typeof input !== 'object') {
    return input;
  }
  if (Array.isArray(input)) {
    return input.map(item => stripForbiddenKeys(item, depth + 1)) as unknown as T;
  }
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (isForbiddenCredentialKey(key)) {
      continue;
    }
    clean[key] = stripForbiddenKeys(value, depth + 1);
  }
  return clean as T;
}

function sanitizeUserSettings(settings: UserSettings): UserSettings {
  return {
    profile: {
      name: String(settings.profile?.name || ''),
      email: String(settings.profile?.email || ''),
      ...(settings.profile?.avatarUrl ? { avatarUrl: settings.profile.avatarUrl } : {})
    },
    currency: settings.currency,
    dateFormat: settings.dateFormat,
    weekStartDay: settings.weekStartDay,
    widgets: Array.isArray(settings.widgets)
      ? settings.widgets.map(w => stripForbiddenKeys({ ...w }))
      : [],
    customExpenseCategories: Array.isArray(settings.customExpenseCategories)
      ? [...settings.customExpenseCategories]
      : [],
    customIncomeSources: Array.isArray(settings.customIncomeSources)
      ? [...settings.customIncomeSources]
      : [],
    salaryConfig: stripForbiddenKeys({ ...settings.salaryConfig })
  };
}

function createEmptyRecord(userId: string): OfflineUserCacheRecord {
  return {
    userId,
    cacheVersion: OFFLINE_CACHE_VERSION,
    lastSyncedAt: null,
    core: null,
    dashboardPeriods: {},
    notes: null,
    appUpdates: null,
    aiChat: null,
    monthlySuggestions: null
  };
}

function validateCacheRecord(raw: unknown, expectedUserId: string): OfflineUserCacheRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Partial<OfflineUserCacheRecord>;
  if (rec.cacheVersion !== OFFLINE_CACHE_VERSION) {
    return null;
  }
  if (typeof rec.userId !== 'string' || rec.userId !== expectedUserId) {
    return null;
  }

  let validatedCore: OfflineUserCacheRecord['core'] = null;
  if (rec.core && typeof rec.core === 'object' && rec.core.data && typeof rec.core.syncedAt === 'string') {
    const d = rec.core.data as Partial<OfflineCoreSnapshot>;
    if (
      d.settings &&
      typeof d.settings === 'object' &&
      Array.isArray(d.expenses) &&
      Array.isArray(d.incomes) &&
      Array.isArray(d.attendance) &&
      Array.isArray(d.goals) &&
      Array.isArray(d.savingsGoals) &&
      Array.isArray(d.savingsTransactions) &&
      Array.isArray(d.salaryPayouts) &&
      Array.isArray(d.debts) &&
      Array.isArray(d.debtRepayments)
    ) {
      validatedCore = {
        syncedAt: rec.core.syncedAt,
        data: {
          settings: sanitizeUserSettings(d.settings),
          goals: d.goals,
          expenses: d.expenses,
          incomes: d.incomes,
          attendance: d.attendance,
          savingsGoals: d.savingsGoals,
          savingsTransactions: d.savingsTransactions,
          salaryPayouts: d.salaryPayouts,
          debts: d.debts,
          debtRepayments: d.debtRepayments,
          accountTransfers: Array.isArray(d.accountTransfers) ? d.accountTransfers : []
        }
      };
    }
  }

  const validatedDashboardPeriods: Record<string, OfflineDashboardPeriodEntry> = {};
  if (rec.dashboardPeriods && typeof rec.dashboardPeriods === 'object' && !Array.isArray(rec.dashboardPeriods)) {
    for (const [k, entry] of Object.entries(rec.dashboardPeriods)) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof entry.startDate === 'string' &&
        typeof entry.endDate === 'string' &&
        Array.isArray(entry.expenses) &&
        Array.isArray(entry.incomes) &&
        typeof entry.fetchedAt === 'number'
      ) {
        validatedDashboardPeriods[k] = entry;
      }
    }
  }

  const validatedNotes =
    rec.notes && typeof rec.notes === 'object' && typeof rec.notes.syncedAt === 'string' && Array.isArray(rec.notes.items)
      ? { syncedAt: rec.notes.syncedAt, items: rec.notes.items }
      : null;

  const validatedUpdates =
    rec.appUpdates &&
    typeof rec.appUpdates === 'object' &&
    typeof rec.appUpdates.syncedAt === 'string' &&
    Array.isArray(rec.appUpdates.items)
      ? { syncedAt: rec.appUpdates.syncedAt, items: rec.appUpdates.items }
      : null;

  let validatedAiChat: OfflineUserCacheRecord['aiChat'] = null;
  if (
    rec.aiChat &&
    typeof rec.aiChat === 'object' &&
    typeof rec.aiChat.syncedAt === 'string' &&
    Array.isArray(rec.aiChat.conversations)
  ) {
    const rawMap =
      rec.aiChat.messagesByConversation && typeof rec.aiChat.messagesByConversation === 'object'
        ? rec.aiChat.messagesByConversation
        : {};
    const cleanMap: Record<string, AiChatMessage[]> = {};
    for (const [convId, msgs] of Object.entries(rawMap)) {
      if (Array.isArray(msgs)) {
        cleanMap[convId] = msgs;
      }
    }
    validatedAiChat = {
      syncedAt: rec.aiChat.syncedAt,
      conversations: rec.aiChat.conversations,
      messagesByConversation: cleanMap
    };
  }

  let validatedMonthlySuggestions: OfflineUserCacheRecord['monthlySuggestions'] = null;
  if (
    rec.monthlySuggestions &&
    typeof rec.monthlySuggestions === 'object' &&
    typeof rec.monthlySuggestions.syncedAt === 'string' &&
    Array.isArray(rec.monthlySuggestions.suggestions) &&
    Array.isArray(rec.monthlySuggestions.logs) &&
    Array.isArray(rec.monthlySuggestions.promptStates)
  ) {
    validatedMonthlySuggestions = {
      syncedAt: rec.monthlySuggestions.syncedAt,
      suggestions: rec.monthlySuggestions.suggestions,
      logs: rec.monthlySuggestions.logs,
      promptStates: rec.monthlySuggestions.promptStates
    };
  }

  return {
    userId: expectedUserId,
    cacheVersion: OFFLINE_CACHE_VERSION,
    lastSyncedAt: typeof rec.lastSyncedAt === 'string' ? rec.lastSyncedAt : validatedCore?.syncedAt ?? null,
    core: validatedCore,
    dashboardPeriods: validatedDashboardPeriods,
    notes: validatedNotes,
    appUpdates: validatedUpdates,
    aiChat: validatedAiChat,
    monthlySuggestions: validatedMonthlySuggestions
  };
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openOfflineDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) {
    return dbPromise;
  }
  dbPromise = new Promise(resolve => {
    try {
      const request = indexedDB.open(OFFLINE_CACHE_DB_NAME, OFFLINE_CACHE_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(OFFLINE_CACHE_STORE_NAME)) {
          db.createObjectStore(OFFLINE_CACHE_STORE_NAME, { keyPath: 'userId' });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      request.onblocked = () => {
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

const nativeIndexedDbAdapter: OfflineCacheAdapter = {
  async get(userId: string): Promise<unknown> {
    const db = await openOfflineDatabase();
    if (!db) return null;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(OFFLINE_CACHE_STORE_NAME, 'readonly');
        const store = tx.objectStore(OFFLINE_CACHE_STORE_NAME);
        const req = store.get(userId);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  },

  async put(_userId: string, record: OfflineUserCacheRecord): Promise<void> {
    const db = await openOfflineDatabase();
    if (!db) return;
    await new Promise<void>(resolve => {
      try {
        const tx = db.transaction(OFFLINE_CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(OFFLINE_CACHE_STORE_NAME);
        store.put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  },

  async delete(userId: string): Promise<void> {
    const db = await openOfflineDatabase();
    if (!db) return;
    await new Promise<void>(resolve => {
      try {
        const tx = db.transaction(OFFLINE_CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(OFFLINE_CACHE_STORE_NAME);
        store.delete(userId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  },

  async clearAll(): Promise<void> {
    const db = await openOfflineDatabase();
    if (!db) return;
    await new Promise<void>(resolve => {
      try {
        const tx = db.transaction(OFFLINE_CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(OFFLINE_CACHE_STORE_NAME);
        store.clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
};

export function createInMemoryCacheAdapter(): OfflineCacheAdapter {
  const store = new Map<string, string>();
  return {
    async get(userId: string) {
      const raw = store.get(userId);
      if (!raw) return null;
      return JSON.parse(raw);
    },
    async put(userId: string, record: OfflineUserCacheRecord) {
      store.set(userId, JSON.stringify(record));
    },
    async delete(userId: string) {
      store.delete(userId);
    },
    async clearAll() {
      store.clear();
    }
  };
}

let activeAdapter: OfflineCacheAdapter = nativeIndexedDbAdapter;
const userWriteQueues = new Map<string, Promise<void>>();

export function configureOfflineCacheStorageForTests(adapter: OfflineCacheAdapter | null): void {
  activeAdapter = adapter || nativeIndexedDbAdapter;
  userWriteQueues.clear();
}

function enqueueUserMutation(userId: string, fn: () => Promise<void>): Promise<void> {
  const prev = userWriteQueues.get(userId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const tracked = next.finally(() => {
    if (userWriteQueues.get(userId) === tracked) {
      userWriteQueues.delete(userId);
    }
  });
  userWriteQueues.set(userId, tracked);
  return tracked;
}

async function readSafeRecord(userId: string): Promise<OfflineUserCacheRecord | null> {
  if (!userId) return null;
  try {
    const raw = await activeAdapter.get(userId);
    if (!raw) return null;
    const validated = validateCacheRecord(raw, userId);
    if (!validated) {
      await activeAdapter.delete(userId);
      return null;
    }
    return validated;
  } catch {
    return null;
  }
}

function pickLatestIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b) >= Date.parse(a) ? b : a;
}

export function buildPeriodKey(preset: DashboardDateFilterPreset, startDate: string, endDate: string): string {
  return `${preset}:${startDate}:${endDate}`;
}

export function getModuleAvailability(record: OfflineUserCacheRecord | null): OfflineModuleAvailability {
  if (!record) {
    return {
      lastSyncedAt: null,
      hasCore: false,
      coreSyncedAt: null,
      hasNotes: false,
      notesSyncedAt: null,
      hasAppUpdates: false,
      appUpdatesSyncedAt: null,
      hasAiChat: false,
      aiChatSyncedAt: null,
      hasMonthlySuggestions: false,
      monthlySuggestionsSyncedAt: null,
      dashboardPeriodKeys: []
    };
  }
  return {
    lastSyncedAt: record.lastSyncedAt,
    hasCore: Boolean(record.core),
    coreSyncedAt: record.core?.syncedAt ?? null,
    hasNotes: Boolean(record.notes),
    notesSyncedAt: record.notes?.syncedAt ?? null,
    hasAppUpdates: Boolean(record.appUpdates),
    appUpdatesSyncedAt: record.appUpdates?.syncedAt ?? null,
    hasAiChat: Boolean(record.aiChat),
    aiChatSyncedAt: record.aiChat?.syncedAt ?? null,
    hasMonthlySuggestions: Boolean(record.monthlySuggestions),
    monthlySuggestionsSyncedAt: record.monthlySuggestions?.syncedAt ?? null,
    dashboardPeriodKeys: Object.keys(record.dashboardPeriods || {})
  };
}

export const offlineCache = {
  async loadUserRecord(userId: string): Promise<OfflineUserCacheRecord | null> {
    return readSafeRecord(userId);
  },

  async saveCoreData(userId: string, snapshot: OfflineCoreSnapshot): Promise<string | null> {
    if (!userId) return null;
    const syncedAt = new Date().toISOString();
    await enqueueUserMutation(userId, async () => {
      const existing = (await readSafeRecord(userId)) || createEmptyRecord(userId);
      const next: OfflineUserCacheRecord = {
        ...existing,
        userId,
        cacheVersion: OFFLINE_CACHE_VERSION,
        lastSyncedAt: pickLatestIso(existing.lastSyncedAt, syncedAt),
        core: {
          syncedAt,
          data: stripForbiddenKeys({
            settings: sanitizeUserSettings(snapshot.settings),
            goals: [...snapshot.goals],
            expenses: [...snapshot.expenses],
            incomes: [...snapshot.incomes],
            attendance: [...snapshot.attendance],
            savingsGoals: [...snapshot.savingsGoals],
            savingsTransactions: [...snapshot.savingsTransactions],
            salaryPayouts: [...snapshot.salaryPayouts],
            debts: [...snapshot.debts],
            debtRepayments: [...snapshot.debtRepayments],
            accountTransfers: Array.isArray(snapshot.accountTransfers) ? [...snapshot.accountTransfers] : []
          })
        }
      };
      await activeAdapter.put(userId, next);
    });
    return syncedAt;
  },

  async loadCoreData(userId: string): Promise<{ data: OfflineCoreSnapshot; syncedAt: string } | null> {
    const rec = await readSafeRecord(userId);
    if (!rec?.core) return null;
    return rec.core;
  },

  async saveDashboardPeriod(
    userId: string,
    entry: OfflineDashboardPeriodEntry
  ): Promise<void> {
    if (!userId) return;
    const key = buildPeriodKey(entry.preset, entry.startDate, entry.endDate);
    const syncedAt = new Date().toISOString();
    await enqueueUserMutation(userId, async () => {
      const existing = (await readSafeRecord(userId)) || createEmptyRecord(userId);
      const periods = { ...(existing.dashboardPeriods || {}) };
      periods[key] = stripForbiddenKeys({ ...entry });

      const sortedEntries = Object.entries(periods)
        .sort(([, a], [, b]) => (b.fetchedAt || 0) - (a.fetchedAt || 0))
        .slice(0, MAX_CACHED_DASHBOARD_PERIODS);

      const nextPeriods: Record<string, OfflineDashboardPeriodEntry> = {};
      for (const [k, v] of sortedEntries) {
        nextPeriods[k] = v;
      }

      const next: OfflineUserCacheRecord = {
        ...existing,
        userId,
        cacheVersion: OFFLINE_CACHE_VERSION,
        lastSyncedAt: pickLatestIso(existing.lastSyncedAt, syncedAt),
        dashboardPeriods: nextPeriods
      };
      await activeAdapter.put(userId, next);
    });
  },

  async invalidateDashboardPeriods(userId: string): Promise<void> {
    if (!userId) return;
    await enqueueUserMutation(userId, async () => {
      const existing = await readSafeRecord(userId);
      if (!existing) return;
      await activeAdapter.put(userId, {
        ...existing,
        dashboardPeriods: {}
      });
    });
  },

  async loadDashboardPeriod(
    userId: string,
    preset: DashboardDateFilterPreset,
    startDate: string,
    endDate: string
  ): Promise<OfflineDashboardPeriodEntry | null> {
    const rec = await readSafeRecord(userId);
    if (!rec) return null;
    const exact = rec.dashboardPeriods?.[buildPeriodKey(preset, startDate, endDate)];
    if (exact) return exact;

    if (rec.core?.data) {
      const expenses = rec.core.data.expenses.filter(
        e => Boolean(e.date) && e.date >= startDate && e.date <= endDate
      );
      const incomes = rec.core.data.incomes.filter(
        i => Boolean(i.date) && i.date >= startDate && i.date <= endDate
      );
      return {
        preset,
        startDate,
        endDate,
        expenses,
        incomes,
        fetchedAt: Date.parse(rec.core.syncedAt) || Date.now()
      };
    }

    return null;
  },

  async saveUserNotes(userId: string, notes: Note[]): Promise<string | null> {
    if (!userId) return null;
    const syncedAt = new Date().toISOString();
    await enqueueUserMutation(userId, async () => {
      const existing = (await readSafeRecord(userId)) || createEmptyRecord(userId);
      const userNotes = notes.filter(n => !n.userId || n.userId === userId);
      const next: OfflineUserCacheRecord = {
        ...existing,
        userId,
        cacheVersion: OFFLINE_CACHE_VERSION,
        lastSyncedAt: pickLatestIso(existing.lastSyncedAt, syncedAt),
        notes: {
          syncedAt,
          items: stripForbiddenKeys(userNotes)
        }
      };
      await activeAdapter.put(userId, next);
    });
    return syncedAt;
  },

  async loadUserNotes(userId: string): Promise<{ items: Note[]; syncedAt: string } | null> {
    const rec = await readSafeRecord(userId);
    if (!rec?.notes) return null;
    return {
      syncedAt: rec.notes.syncedAt,
      items: rec.notes.items.filter(n => !n.userId || n.userId === userId)
    };
  },

  async saveAppUpdates(userId: string, updates: AppUpdate[]): Promise<string | null> {
    if (!userId) return null;
    const syncedAt = new Date().toISOString();
    await enqueueUserMutation(userId, async () => {
      const existing = (await readSafeRecord(userId)) || createEmptyRecord(userId);
      const next: OfflineUserCacheRecord = {
        ...existing,
        userId,
        cacheVersion: OFFLINE_CACHE_VERSION,
        lastSyncedAt: pickLatestIso(existing.lastSyncedAt, syncedAt),
        appUpdates: {
          syncedAt,
          items: stripForbiddenKeys([...updates])
        }
      };
      await activeAdapter.put(userId, next);
    });
    return syncedAt;
  },

  async loadAppUpdates(userId: string): Promise<{ items: AppUpdate[]; syncedAt: string } | null> {
    const rec = await readSafeRecord(userId);
    if (!rec?.appUpdates) return null;
    return rec.appUpdates;
  },

  async saveAiConversations(userId: string, conversations: AiConversation[]): Promise<void> {
    if (!userId) return;
    const syncedAt = new Date().toISOString();
    await enqueueUserMutation(userId, async () => {
      const existing = (await readSafeRecord(userId)) || createEmptyRecord(userId);
      const prevMessages = existing.aiChat?.messagesByConversation || {};
      const validIds = new Set(conversations.map(c => c.id));
      const trimmedMessages: Record<string, AiChatMessage[]> = {};
      for (const [cid, msgs] of Object.entries(prevMessages)) {
        if (validIds.has(cid)) {
          trimmedMessages[cid] = msgs;
        }
      }
      await activeAdapter.put(userId, {
        ...existing,
        userId,
        cacheVersion: OFFLINE_CACHE_VERSION,
        lastSyncedAt: pickLatestIso(existing.lastSyncedAt, syncedAt),
        aiChat: {
          syncedAt,
          conversations: stripForbiddenKeys(
            conversations.filter(c => !c.userId || c.userId === userId)
          ),
          messagesByConversation: trimmedMessages
        }
      });
    });
  },

  async saveAiMessages(
    userId: string,
    conversationId: string,
    messages: AiChatMessage[]
  ): Promise<void> {
    if (!userId || !conversationId) return;
    const syncedAt = new Date().toISOString();
    await enqueueUserMutation(userId, async () => {
      const existing = (await readSafeRecord(userId)) || createEmptyRecord(userId);
      const prevAi = existing.aiChat || {
        syncedAt,
        conversations: [],
        messagesByConversation: {}
      };
      await activeAdapter.put(userId, {
        ...existing,
        userId,
        cacheVersion: OFFLINE_CACHE_VERSION,
        lastSyncedAt: pickLatestIso(existing.lastSyncedAt, syncedAt),
        aiChat: {
          syncedAt,
          conversations: prevAi.conversations,
          messagesByConversation: {
            ...prevAi.messagesByConversation,
            [conversationId]: stripForbiddenKeys(
              messages.filter(m => !m.userId || m.userId === userId)
            )
          }
        }
      });
    });
  },

  async loadAiConversations(userId: string): Promise<{ items: AiConversation[]; syncedAt: string } | null> {
    const rec = await readSafeRecord(userId);
    if (!rec?.aiChat) return null;
    return {
      syncedAt: rec.aiChat.syncedAt,
      items: rec.aiChat.conversations.filter(c => !c.userId || c.userId === userId)
    };
  },

  async loadAiMessages(
    userId: string,
    conversationId: string
  ): Promise<{ items: AiChatMessage[]; syncedAt: string } | null> {
    const rec = await readSafeRecord(userId);
    const msgs = rec?.aiChat?.messagesByConversation?.[conversationId];
    if (!rec?.aiChat || !Array.isArray(msgs)) return null;
    return {
      syncedAt: rec.aiChat.syncedAt,
      items: msgs.filter(m => !m.userId || m.userId === userId)
    };
  },

  async saveMonthlySuggestions(
    userId: string,
    payload: OfflineMonthlySuggestionsSnapshot
  ): Promise<string | null> {
    if (!userId) return null;
    const syncedAt = new Date().toISOString();
    await enqueueUserMutation(userId, async () => {
      const existing = (await readSafeRecord(userId)) || createEmptyRecord(userId);
      const userSuggestions = payload.suggestions.filter(s => !s.userId || s.userId === userId);
      const userLogs = payload.logs.filter(l => !l.userId || l.userId === userId);
      const userPromptStates = payload.promptStates.filter(p => !p.userId || p.userId === userId);
      const next: OfflineUserCacheRecord = {
        ...existing,
        userId,
        cacheVersion: OFFLINE_CACHE_VERSION,
        lastSyncedAt: pickLatestIso(existing.lastSyncedAt, syncedAt),
        monthlySuggestions: {
          syncedAt,
          suggestions: stripForbiddenKeys(userSuggestions),
          logs: stripForbiddenKeys(userLogs),
          promptStates: stripForbiddenKeys(userPromptStates)
        }
      };
      await activeAdapter.put(userId, next);
    });
    return syncedAt;
  },

  async loadMonthlySuggestions(
    userId: string
  ): Promise<(OfflineMonthlySuggestionsSnapshot & { syncedAt: string }) | null> {
    const rec = await readSafeRecord(userId);
    if (!rec?.monthlySuggestions) return null;
    return {
      syncedAt: rec.monthlySuggestions.syncedAt,
      suggestions: rec.monthlySuggestions.suggestions.filter(s => !s.userId || s.userId === userId),
      logs: rec.monthlySuggestions.logs.filter(l => !l.userId || l.userId === userId),
      promptStates: rec.monthlySuggestions.promptStates.filter(p => !p.userId || p.userId === userId)
    };
  },

  async getAvailability(userId: string): Promise<OfflineModuleAvailability> {
    const rec = await readSafeRecord(userId);
    return getModuleAvailability(rec);
  },

  async clearUserCache(userId: string): Promise<void> {
    if (!userId) return;
    await enqueueUserMutation(userId, async () => {
      await activeAdapter.delete(userId);
    });
  },

  async clearAllCaches(): Promise<void> {
    userWriteQueues.clear();
    await activeAdapter.clearAll();
  }
};
