/**
 * OVELIS Customizable Monthly Suggested Expenses Service
 * Manages per-user monthly expense suggestions, processing logs, and popup dismissal states
 * in Supabase with strict RLS isolation, offline read-only cache support, and atomic
 * expense confirmation via public.xos_add_monthly_suggested_expense().
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from './supabase';
import { repository } from './repository';
import {
  connectivityManager,
  isLikelyNetworkFailureError,
  OfflineUncachedError
} from './connectivityManager';
import { offlineCache } from './offlineCache';
import { isNonRetryableAuthServerError, readValidatedOfflineUserId } from './offlineAuth';
import { sanitizeDatabaseErrorMessage } from '../utils/authValidation';
import { normalizeDbTime } from '../utils/formatters';
import {
  DEFAULT_MONTHLY_SUGGESTION_TEMPLATES,
  isValidTargetMonth,
  resolveSuggestedExpenseDate,
  validateMonthlySuggestionInput
} from '../utils/monthlySuggestions';
import type {
  ConfirmMonthlySuggestionItemResult,
  ConfirmMonthlySuggestionsInput,
  ConfirmMonthlySuggestionsResult,
  MonthlyExpensePromptState,
  MonthlyExpenseSuggestion,
  MonthlyExpenseSuggestionInput,
  MonthlyExpenseSuggestionLog
} from '../types/monthlySuggestions';
import type { Expense, ExpenseCategory, PaymentMethod } from '../types';

const SUGGESTION_COLUMNS =
  'id, user_id, title, category, suggested_amount, due_day, description, is_active, template_key, sort_order, created_at, updated_at';
const LOG_COLUMNS =
  'id, user_id, suggestion_id, target_month, status, idempotency_key, expense_title, expense_amount, expense_category, expense_date, linked_expense_id, processed_at, created_at';
const PROMPT_STATE_COLUMNS =
  'id, user_id, target_month, dismissed_at, last_shown_at, created_at, updated_at';

const VALID_PAYMENT_METHODS: ReadonlySet<PaymentMethod> = new Set([
  'Cash',
  'Credit Card',
  'Debit Card',
  'Bank Transfer',
  'Digital Wallet'
]);

interface DbSuggestionRow {
  id: string;
  user_id: string;
  title: string;
  category: string;
  suggested_amount: number | string;
  due_day: number | string;
  description: string | null;
  is_active: boolean;
  template_key: string | null;
  sort_order: number | string | null;
  created_at: string;
  updated_at: string;
}

interface DbLogRow {
  id: string;
  user_id: string;
  suggestion_id: string | null;
  target_month: string;
  status: string;
  idempotency_key: string;
  expense_title: string;
  expense_amount: number | string;
  expense_category: string;
  expense_date: string;
  linked_expense_id: string | null;
  processed_at: string;
  created_at: string;
}

interface DbPromptStateRow {
  id: string;
  user_id: string;
  target_month: string;
  dismissed_at: string | null;
  last_shown_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MonthlySuggestionsStoreSnapshot {
  userId: string | null;
  suggestions: MonthlyExpenseSuggestion[];
  logs: MonthlyExpenseSuggestionLog[];
  promptStates: MonthlyExpensePromptState[];
  loading: boolean;
  isReady: boolean;
  error: string | null;
  servedFromCache: boolean;
  lastSyncedAt: string | null;
}

type Listener = () => void;

const listeners = new Set<Listener>();
const LOCAL_USER_ID = 'local-user';

let activeSupabaseClient: SupabaseClient = supabase;
let configuredOverride: boolean | null = null;
let loadSeq = 0;
let inFlightLoad: { userId: string; promise: Promise<void> } | null = null;
const confirmLockChains = new Map<string, Promise<unknown>>();
const inFlightSuggestionOps = new Set<string>();

let state: MonthlySuggestionsStoreSnapshot = {
  userId: null,
  suggestions: [],
  logs: [],
  promptStates: [],
  loading: false,
  isReady: false,
  error: null,
  servedFromCache: false,
  lastSyncedAt: null
};

let cachedSnapshot: MonthlySuggestionsStoreSnapshot = state;

function updateState(patch: Partial<MonthlySuggestionsStoreSnapshot>): void {
  state = { ...state, ...patch };
  cachedSnapshot = state;
  listeners.forEach(cb => cb());
}

function isBackendActive(): boolean {
  return configuredOverride !== null ? configuredOverride : isSupabaseConfigured;
}

export function configureMonthlySuggestionsClientForTests(
  clientOverride: SupabaseClient | null,
  backendActiveOverride: boolean | null
): void {
  activeSupabaseClient = clientOverride || supabase;
  configuredOverride = backendActiveOverride;
}

export function resetMonthlySuggestionsStateForTests(): void {
  loadSeq += 1;
  inFlightLoad = null;
  confirmLockChains.clear();
  inFlightSuggestionOps.clear();
  updateState({
    userId: null,
    suggestions: [],
    logs: [],
    promptStates: [],
    loading: false,
    isReady: false,
    error: null,
    servedFromCache: false,
    lastSyncedAt: null
  });
}

async function withConfirmLock<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
  const previous = confirmLockChains.get(lockKey) || Promise.resolve();
  let releaseNext!: () => void;
  const gate = new Promise<void>(resolve => {
    releaseNext = resolve;
  });
  confirmLockChains.set(lockKey, gate);

  try {
    await previous.catch(() => undefined);
    return await task();
  } finally {
    releaseNext();
    if (confirmLockChains.get(lockKey) === gate) {
      confirmLockChains.delete(lockKey);
    }
  }
}

function mapSuggestionRow(row: DbSuggestionRow): MonthlyExpenseSuggestion {
  const amount = Number(row.suggested_amount);
  const dueDay = Number(row.due_day);
  const sortOrder = Number(row.sort_order ?? 0);
  return {
    id: String(row.id),
    userId: String(row.user_id),
    title: String(row.title || '').trim(),
    category: String(row.category || 'Other').trim() as ExpenseCategory,
    suggestedAmount: Number.isFinite(amount) ? Number(amount.toFixed(2)) : 0,
    dueDay: Number.isInteger(dueDay) ? Math.min(31, Math.max(1, dueDay)) : 1,
    description: row.description ? String(row.description).trim() : '',
    isActive: row.is_active !== false,
    templateKey: row.template_key ? String(row.template_key).trim() : null,
    sortOrder: Number.isInteger(sortOrder) ? sortOrder : 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at
  };
}

function mapLogRow(row: DbLogRow): MonthlyExpenseSuggestionLog {
  const amount = Number(row.expense_amount);
  return {
    id: String(row.id),
    userId: String(row.user_id),
    suggestionId: row.suggestion_id ? String(row.suggestion_id) : null,
    targetMonth: String(row.target_month),
    status: 'added',
    idempotencyKey: String(row.idempotency_key),
    expenseTitle: String(row.expense_title || ''),
    expenseAmount: Number.isFinite(amount) ? Number(amount.toFixed(2)) : 0,
    expenseCategory: String(row.expense_category || 'Other') as ExpenseCategory,
    expenseDate: String(row.expense_date).slice(0, 10),
    linkedExpenseId: row.linked_expense_id ? String(row.linked_expense_id) : null,
    processedAt: row.processed_at || row.created_at,
    createdAt: row.created_at
  };
}

function mapPromptStateRow(row: DbPromptStateRow): MonthlyExpensePromptState {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    targetMonth: String(row.target_month),
    dismissedAt: row.dismissed_at || null,
    lastShownAt: row.last_shown_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at
  };
}

function sortSuggestionsList(list: MonthlyExpenseSuggestion[]): MonthlyExpenseSuggestion[] {
  return [...list].sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    if (a.dueDay !== b.dueDay) return a.dueDay - b.dueDay;
    return a.title.localeCompare(b.title);
  });
}

function normalizePaymentMethod(method?: PaymentMethod): PaymentMethod {
  if (method && VALID_PAYMENT_METHODS.has(method)) {
    return method;
  }
  return 'Cash';
}

function createLocalId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function resolveAuthenticatedUserId(allowOfflineCached = false): Promise<string> {
  if (!isBackendActive()) {
    return repository.getActiveUserId() || LOCAL_USER_ID;
  }

  if (allowOfflineCached && connectivityManager.isOffline()) {
    const offlineUid = readValidatedOfflineUserId();
    if (offlineUid) return offlineUid;
  }

  try {
    const { data, error } = await activeSupabaseClient.auth.getSession();
    if (error) {
      if (
        allowOfflineCached &&
        !isNonRetryableAuthServerError(error) &&
        (connectivityManager.isOffline() || isLikelyNetworkFailureError(error))
      ) {
        connectivityManager.reportNetworkFailure();
        const offlineUid = readValidatedOfflineUserId();
        if (offlineUid) return offlineUid;
      }
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Your session has expired. Please sign in again.'));
    }

    const sessionUserId = data?.session?.user?.id;
    if (sessionUserId) {
      return sessionUserId;
    }

    if (allowOfflineCached && connectivityManager.isOffline()) {
      const offlineUid = readValidatedOfflineUserId();
      if (offlineUid) return offlineUid;
    }

    throw new Error('Please sign in to manage your monthly expense suggestions.');
  } catch (err) {
    if (
      allowOfflineCached &&
      !isNonRetryableAuthServerError(err) &&
      (connectivityManager.isOffline() || isLikelyNetworkFailureError(err))
    ) {
      connectivityManager.reportNetworkFailure();
      const offlineUid = readValidatedOfflineUserId();
      if (offlineUid) return offlineUid;
    }
    throw err;
  }
}

async function persistSnapshotToOfflineCache(
  userId: string,
  suggestions: MonthlyExpenseSuggestion[],
  logs: MonthlyExpenseSuggestionLog[],
  promptStates: MonthlyExpensePromptState[]
): Promise<string | null> {
  if (!isBackendActive() || !userId || connectivityManager.isOffline()) {
    return null;
  }
  return offlineCache.saveMonthlySuggestions(userId, {
    suggestions,
    logs,
    promptStates
  });
}

async function fetchRemoteSnapshot(userId: string): Promise<{
  suggestions: MonthlyExpenseSuggestion[];
  logs: MonthlyExpenseSuggestionLog[];
  promptStates: MonthlyExpensePromptState[];
}> {
  const [suggestionsRes, logsRes, promptStatesRes] = await Promise.all([
    activeSupabaseClient
      .from('monthly_expense_suggestions')
      .select(SUGGESTION_COLUMNS)
      .eq('user_id', userId)
      .order('is_active', { ascending: false })
      .order('sort_order', { ascending: true })
      .order('due_day', { ascending: true }),
    activeSupabaseClient
      .from('monthly_expense_suggestion_logs')
      .select(LOG_COLUMNS)
      .eq('user_id', userId)
      .order('processed_at', { ascending: false }),
    activeSupabaseClient
      .from('monthly_expense_prompt_states')
      .select(PROMPT_STATE_COLUMNS)
      .eq('user_id', userId)
      .order('target_month', { ascending: false })
  ]);

  if (suggestionsRes.error) throw suggestionsRes.error;
  if (logsRes.error) throw logsRes.error;
  if (promptStatesRes.error) throw promptStatesRes.error;

  return {
    suggestions: sortSuggestionsList(((suggestionsRes.data as DbSuggestionRow[]) || []).map(mapSuggestionRow)),
    logs: ((logsRes.data as DbLogRow[]) || []).map(mapLogRow),
    promptStates: ((promptStatesRes.data as DbPromptStateRow[]) || []).map(mapPromptStateRow)
  };
}

export const monthlySuggestionsService = {
  subscribe(callback: Listener): () => void {
    listeners.add(callback);
    return () => listeners.delete(callback);
  },

  getSnapshot(): MonthlySuggestionsStoreSnapshot {
    return cachedSnapshot;
  },

  clearState(): void {
    loadSeq += 1;
    inFlightLoad = null;
    updateState({
      userId: null,
      suggestions: [],
      logs: [],
      promptStates: [],
      loading: false,
      isReady: false,
      error: null,
      servedFromCache: false,
      lastSyncedAt: null
    });
  },

  async loadUserData(forceRefresh = false): Promise<void> {
    if (!isBackendActive()) {
      const uid = repository.getActiveUserId() || LOCAL_USER_ID;
      if (state.userId !== uid) {
        updateState({
          userId: uid,
          suggestions: [],
          logs: [],
          promptStates: [],
          loading: false,
          isReady: true,
          error: null,
          servedFromCache: false,
          lastSyncedAt: new Date().toISOString()
        });
      } else if (!state.isReady) {
        updateState({ isReady: true, loading: false, error: null });
      }
      return;
    }

    const userId = await resolveAuthenticatedUserId(true);

    if (state.userId && state.userId !== userId) {
      updateState({
        userId,
        suggestions: [],
        logs: [],
        promptStates: [],
        isReady: false,
        error: null,
        servedFromCache: false,
        lastSyncedAt: null
      });
    }

    if (!forceRefresh && state.userId === userId && state.isReady && !state.error && !connectivityManager.isOffline()) {
      return;
    }

    if (inFlightLoad && inFlightLoad.userId === userId && !forceRefresh) {
      return inFlightLoad.promise;
    }

    const mySeq = ++loadSeq;
    updateState({ userId, loading: true, error: null });

    let promise!: Promise<void>;
    promise = (async () => {
      try {
        if (connectivityManager.isOffline()) {
          const cached = await offlineCache.loadMonthlySuggestions(userId);
          if (mySeq !== loadSeq) return;
          if (cached) {
            updateState({
              userId,
              suggestions: sortSuggestionsList(cached.suggestions),
              logs: cached.logs,
              promptStates: cached.promptStates,
              loading: false,
              isReady: true,
              error: null,
              servedFromCache: true,
              lastSyncedAt: cached.syncedAt
            });
            return;
          }
          const offlineErr = new OfflineUncachedError(
            'Monthly expense suggestions have not been synced for offline viewing yet.'
          );
          updateState({
            userId,
            loading: false,
            isReady: false,
            servedFromCache: false,
            error: offlineErr.message
          });
          throw offlineErr;
        }

        const remote = await fetchRemoteSnapshot(userId);
        if (mySeq !== loadSeq) return;

        connectivityManager.reportNetworkSuccess();
        const savedAt = await persistSnapshotToOfflineCache(
          userId,
          remote.suggestions,
          remote.logs,
          remote.promptStates
        );

        updateState({
          userId,
          suggestions: remote.suggestions,
          logs: remote.logs,
          promptStates: remote.promptStates,
          loading: false,
          isReady: true,
          error: null,
          servedFromCache: false,
          lastSyncedAt: savedAt || new Date().toISOString()
        });
      } catch (err) {
        if (mySeq !== loadSeq) return;
        if (err instanceof OfflineUncachedError) {
          throw err;
        }
        if (isLikelyNetworkFailureError(err)) {
          connectivityManager.reportNetworkFailure();
          const cached = await offlineCache.loadMonthlySuggestions(userId);
          if (mySeq !== loadSeq) return;
          if (cached) {
            updateState({
              userId,
              suggestions: sortSuggestionsList(cached.suggestions),
              logs: cached.logs,
              promptStates: cached.promptStates,
              loading: false,
              isReady: true,
              error: null,
              servedFromCache: true,
              lastSyncedAt: cached.syncedAt
            });
            return;
          }
        }
        const safeMsg = sanitizeDatabaseErrorMessage(
          err,
          'Could not load monthly expense suggestions. Please try again.'
        );
        updateState({
          userId,
          loading: false,
          error: safeMsg
        });
        throw new Error(safeMsg);
      } finally {
        if (inFlightLoad?.promise === promise) {
          inFlightLoad = null;
        }
      }
    })();

    inFlightLoad = { userId, promise };
    return promise;
  },

  async initializeDefaultSuggestions(): Promise<MonthlyExpenseSuggestion[]> {
    connectivityManager.assertOnlineForMutation();
    const userId = await resolveAuthenticatedUserId();

    const existingKeys = new Set(
      state.userId === userId
        ? state.suggestions.map(s => s.templateKey).filter((k): k is string => Boolean(k))
        : []
    );

    if (!isBackendActive()) {
      const nowIso = new Date().toISOString();
      const missing = DEFAULT_MONTHLY_SUGGESTION_TEMPLATES.filter(t => !existingKeys.has(t.templateKey));
      if (missing.length === 0) return [];
      const created: MonthlyExpenseSuggestion[] = missing.map(tpl => ({
        id: createLocalId('msug'),
        userId,
        title: tpl.title,
        category: tpl.category,
        suggestedAmount: tpl.suggestedAmount,
        dueDay: tpl.dueDay,
        description: tpl.description,
        isActive: true,
        templateKey: tpl.templateKey,
        sortOrder: tpl.sortOrder,
        createdAt: nowIso,
        updatedAt: nowIso
      }));
      const nextSuggestions = sortSuggestionsList([...state.suggestions, ...created]);
      updateState({ userId, suggestions: nextSuggestions, isReady: true, error: null });
      return created;
    }

    // Fetch existing suggestions first so we never overwrite customized templates or duplicate starter rows
    const { data: existingRows, error: fetchErr } = await activeSupabaseClient
      .from('monthly_expense_suggestions')
      .select(SUGGESTION_COLUMNS)
      .eq('user_id', userId);

    if (fetchErr) {
      throw new Error(sanitizeDatabaseErrorMessage(fetchErr, 'Could not inspect existing suggestions.'));
    }

    const mappedExisting = ((existingRows as DbSuggestionRow[]) || []).map(mapSuggestionRow);
    const dbKeys = new Set(
      mappedExisting.map(s => s.templateKey).filter((k): k is string => Boolean(k))
    );

    const missingTemplates = DEFAULT_MONTHLY_SUGGESTION_TEMPLATES.filter(
      tpl => !dbKeys.has(tpl.templateKey)
    );

    if (missingTemplates.length === 0) {
      const nextSuggestions = sortSuggestionsList(mappedExisting);
      updateState({ userId, suggestions: nextSuggestions, isReady: true, error: null });
      return [];
    }

    const rowsToInsert = missingTemplates.map(tpl => ({
      user_id: userId,
      title: tpl.title,
      category: tpl.category,
      suggested_amount: tpl.suggestedAmount,
      due_day: tpl.dueDay,
      description: tpl.description,
      is_active: true,
      template_key: tpl.templateKey,
      sort_order: tpl.sortOrder
    }));

    const { data: insertedData, error: insertErr } = await activeSupabaseClient
      .from('monthly_expense_suggestions')
      .upsert(rowsToInsert, { onConflict: 'user_id,template_key', ignoreDuplicates: true })
      .select(SUGGESTION_COLUMNS);

    if (insertErr) {
      throw new Error(sanitizeDatabaseErrorMessage(insertErr, 'Could not add starter monthly suggestions.'));
    }

    const insertedMapped = ((insertedData as DbSuggestionRow[]) || []).map(mapSuggestionRow);
    const mergedById = new Map<string, MonthlyExpenseSuggestion>();
    for (const s of mappedExisting) mergedById.set(s.id, s);
    for (const s of insertedMapped) mergedById.set(s.id, s);

    const nextSuggestions = sortSuggestionsList(Array.from(mergedById.values()));
    const savedAt = await persistSnapshotToOfflineCache(userId, nextSuggestions, state.logs, state.promptStates);
    updateState({
      userId,
      suggestions: nextSuggestions,
      isReady: true,
      error: null,
      lastSyncedAt: savedAt || state.lastSyncedAt
    });
    return insertedMapped;
  },

  async createSuggestion(input: MonthlyExpenseSuggestionInput): Promise<MonthlyExpenseSuggestion> {
    connectivityManager.assertOnlineForMutation();

    const validation = validateMonthlySuggestionInput(input);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    const userId = await resolveAuthenticatedUserId();
    const { payload } = validation;

    if (!isBackendActive()) {
      const nowIso = new Date().toISOString();
      const created: MonthlyExpenseSuggestion = {
        id: createLocalId('msug'),
        userId,
        title: payload.title,
        category: payload.category,
        suggestedAmount: payload.suggestedAmount,
        dueDay: payload.dueDay,
        description: payload.description || '',
        isActive: payload.isActive,
        templateKey: payload.templateKey,
        sortOrder: payload.sortOrder || state.suggestions.length + 1,
        createdAt: nowIso,
        updatedAt: nowIso
      };
      const nextSuggestions = sortSuggestionsList([created, ...state.suggestions]);
      updateState({ userId, suggestions: nextSuggestions, isReady: true, error: null });
      return created;
    }

    const nextSortOrder =
      input.sortOrder !== undefined
        ? payload.sortOrder
        : state.suggestions.reduce((max, s) => Math.max(max, s.sortOrder), 0) + 1;

    const { data, error } = await activeSupabaseClient
      .from('monthly_expense_suggestions')
      .insert({
        user_id: userId,
        title: payload.title,
        category: payload.category,
        suggested_amount: payload.suggestedAmount,
        due_day: payload.dueDay,
        description: payload.description,
        is_active: payload.isActive,
        template_key: payload.templateKey,
        sort_order: nextSortOrder
      })
      .select(SUGGESTION_COLUMNS)
      .single();

    if (error || !data) {
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not create monthly suggestion.'));
    }

    const created = mapSuggestionRow(data as DbSuggestionRow);
    const nextSuggestions = sortSuggestionsList([
      created,
      ...state.suggestions.filter(s => s.id !== created.id)
    ]);
    const savedAt = await persistSnapshotToOfflineCache(userId, nextSuggestions, state.logs, state.promptStates);
    updateState({
      userId,
      suggestions: nextSuggestions,
      isReady: true,
      error: null,
      lastSyncedAt: savedAt || state.lastSyncedAt
    });
    return created;
  },

  async updateSuggestion(id: string, input: MonthlyExpenseSuggestionInput): Promise<MonthlyExpenseSuggestion> {
    connectivityManager.assertOnlineForMutation();

    if (!id || typeof id !== 'string') {
      throw new Error('Suggestion ID is required.');
    }

    const validation = validateMonthlySuggestionInput(input);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    const userId = await resolveAuthenticatedUserId();
    const { payload } = validation;

    if (!isBackendActive()) {
      const existing = state.suggestions.find(s => s.id === id && s.userId === userId);
      if (!existing) {
        throw new Error('Monthly suggestion not found.');
      }
      const updated: MonthlyExpenseSuggestion = {
        ...existing,
        title: payload.title,
        category: payload.category,
        suggestedAmount: payload.suggestedAmount,
        dueDay: payload.dueDay,
        description: payload.description || '',
        isActive: payload.isActive,
        updatedAt: new Date().toISOString()
      };
      const nextSuggestions = sortSuggestionsList(state.suggestions.map(s => (s.id === id ? updated : s)));
      updateState({ userId, suggestions: nextSuggestions, error: null });
      return updated;
    }

    const { data, error } = await activeSupabaseClient
      .from('monthly_expense_suggestions')
      .update({
        title: payload.title,
        category: payload.category,
        suggested_amount: payload.suggestedAmount,
        due_day: payload.dueDay,
        description: payload.description,
        is_active: payload.isActive,
        updated_at: new Date().toISOString()
      })
      .eq('id', id)
      .eq('user_id', userId)
      .select(SUGGESTION_COLUMNS)
      .single();

    if (error || !data) {
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not update monthly suggestion.'));
    }

    const updated = mapSuggestionRow(data as DbSuggestionRow);
    const nextSuggestions = sortSuggestionsList(state.suggestions.map(s => (s.id === id ? updated : s)));
    const savedAt = await persistSnapshotToOfflineCache(userId, nextSuggestions, state.logs, state.promptStates);
    updateState({
      userId,
      suggestions: nextSuggestions,
      error: null,
      lastSyncedAt: savedAt || state.lastSyncedAt
    });
    return updated;
  },

  async toggleSuggestionActive(id: string, isActive: boolean): Promise<MonthlyExpenseSuggestion> {
    connectivityManager.assertOnlineForMutation();

    if (!id || typeof id !== 'string') {
      throw new Error('Suggestion ID is required.');
    }

    const userId = await resolveAuthenticatedUserId();

    if (!isBackendActive()) {
      const existing = state.suggestions.find(s => s.id === id && s.userId === userId);
      if (!existing) {
        throw new Error('Monthly suggestion not found.');
      }
      const updated: MonthlyExpenseSuggestion = {
        ...existing,
        isActive,
        updatedAt: new Date().toISOString()
      };
      const nextSuggestions = sortSuggestionsList(state.suggestions.map(s => (s.id === id ? updated : s)));
      updateState({ userId, suggestions: nextSuggestions, error: null });
      return updated;
    }

    const { data, error } = await activeSupabaseClient
      .from('monthly_expense_suggestions')
      .update({
        is_active: isActive,
        updated_at: new Date().toISOString()
      })
      .eq('id', id)
      .eq('user_id', userId)
      .select(SUGGESTION_COLUMNS)
      .single();

    if (error || !data) {
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not update suggestion status.'));
    }

    const updated = mapSuggestionRow(data as DbSuggestionRow);
    const nextSuggestions = sortSuggestionsList(state.suggestions.map(s => (s.id === id ? updated : s)));
    const savedAt = await persistSnapshotToOfflineCache(userId, nextSuggestions, state.logs, state.promptStates);
    updateState({
      userId,
      suggestions: nextSuggestions,
      error: null,
      lastSyncedAt: savedAt || state.lastSyncedAt
    });
    return updated;
  },

  async deleteSuggestion(id: string): Promise<void> {
    connectivityManager.assertOnlineForMutation();

    if (!id || typeof id !== 'string') {
      throw new Error('Suggestion ID is required.');
    }

    const userId = await resolveAuthenticatedUserId();

    if (!isBackendActive()) {
      const nextSuggestions = state.suggestions.filter(s => s.id !== id);
      updateState({ userId, suggestions: nextSuggestions, error: null });
      return;
    }

    const { error } = await activeSupabaseClient
      .from('monthly_expense_suggestions')
      .delete()
      .eq('id', id)
      .eq('user_id', userId);

    if (error) {
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not delete monthly suggestion.'));
    }

    // Preserve historical logs & historical expenses; unlink only future references
    const nextSuggestions = state.suggestions.filter(s => s.id !== id);
    const nextLogs = state.logs.map(log =>
      log.suggestionId === id ? { ...log, suggestionId: null } : log
    );
    const savedAt = await persistSnapshotToOfflineCache(userId, nextSuggestions, nextLogs, state.promptStates);
    updateState({
      userId,
      suggestions: nextSuggestions,
      logs: nextLogs,
      error: null,
      lastSyncedAt: savedAt || state.lastSyncedAt
    });
  },

  async dismissMonthlyPrompt(targetMonth: string): Promise<MonthlyExpensePromptState> {
    connectivityManager.assertOnlineForMutation();

    if (!isValidTargetMonth(targetMonth)) {
      throw new Error('Target month must be formatted as YYYY-MM.');
    }

    const userId = await resolveAuthenticatedUserId();
    const nowIso = new Date().toISOString();
    const existing = state.promptStates.find(p => p.targetMonth === targetMonth && p.userId === userId);

    if (!isBackendActive()) {
      const saved: MonthlyExpensePromptState = {
        id: existing?.id || createLocalId('mprompt'),
        userId,
        targetMonth,
        dismissedAt: nowIso,
        lastShownAt: existing?.lastShownAt || nowIso,
        createdAt: existing?.createdAt || nowIso,
        updatedAt: nowIso
      };
      const nextPromptStates = [
        saved,
        ...state.promptStates.filter(p => p.targetMonth !== targetMonth)
      ];
      updateState({ userId, promptStates: nextPromptStates, error: null });
      return saved;
    }

    const { data, error } = await activeSupabaseClient
      .from('monthly_expense_prompt_states')
      .upsert(
        {
          user_id: userId,
          target_month: targetMonth,
          dismissed_at: nowIso,
          last_shown_at: existing?.lastShownAt || nowIso,
          updated_at: nowIso
        },
        { onConflict: 'user_id,target_month' }
      )
      .select(PROMPT_STATE_COLUMNS)
      .single();

    if (error || !data) {
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not save dismissal preference.'));
    }

    const saved = mapPromptStateRow(data as DbPromptStateRow);
    const nextPromptStates = [
      saved,
      ...state.promptStates.filter(p => p.targetMonth !== targetMonth)
    ];
    const savedAt = await persistSnapshotToOfflineCache(userId, state.suggestions, state.logs, nextPromptStates);
    updateState({
      userId,
      promptStates: nextPromptStates,
      error: null,
      lastSyncedAt: savedAt || state.lastSyncedAt
    });
    return saved;
  },

  async confirmSelectedSuggestions(
    input: ConfirmMonthlySuggestionsInput
  ): Promise<ConfirmMonthlySuggestionsResult> {
    connectivityManager.assertOnlineForMutation();

    if (!isValidTargetMonth(input?.targetMonth)) {
      throw new Error('Target month must be formatted as YYYY-MM.');
    }

    const uniqueIds = Array.from(
      new Set((input.suggestionIds || []).map(id => String(id || '').trim()).filter(Boolean))
    );
    if (uniqueIds.length === 0) {
      throw new Error('Please select at least one monthly expense to add.');
    }

    const userId = await resolveAuthenticatedUserId();
    const lockKey = `${userId}:${input.targetMonth}`;

    return withConfirmLock(lockKey, async () => {
      const paymentMethod = normalizePaymentMethod(input.paymentMethod);
      const added: ConfirmMonthlySuggestionItemResult[] = [];
      const alreadyAdded: ConfirmMonthlySuggestionItemResult[] = [];
      const failed: ConfirmMonthlySuggestionItemResult[] = [];

      let currentSuggestions = state.userId === userId ? [...state.suggestions] : [];
      let currentLogs = state.userId === userId ? [...state.logs] : [];

      if (isBackendActive()) {
        // Reload fresh DB state to prevent stale edits/toggles or duplicates across tabs/devices
        const [freshSugRes, freshLogsRes] = await Promise.all([
          activeSupabaseClient
            .from('monthly_expense_suggestions')
            .select(SUGGESTION_COLUMNS)
            .eq('user_id', userId),
          activeSupabaseClient
            .from('monthly_expense_suggestion_logs')
            .select(LOG_COLUMNS)
            .eq('user_id', userId)
            .eq('target_month', input.targetMonth)
        ]);

        if (freshSugRes.error) {
          throw new Error(sanitizeDatabaseErrorMessage(freshSugRes.error, 'Could not verify current monthly suggestions.'));
        }
        if (freshLogsRes.error) {
          throw new Error(sanitizeDatabaseErrorMessage(freshLogsRes.error, 'Could not verify monthly expense history.'));
        }

        currentSuggestions = sortSuggestionsList(
          ((freshSugRes.data as DbSuggestionRow[]) || []).map(mapSuggestionRow)
        );
        const freshMonthLogs = ((freshLogsRes.data as DbLogRow[]) || []).map(mapLogRow);
        const otherMonthLogs = currentLogs.filter(l => l.targetMonth !== input.targetMonth);
        currentLogs = [...freshMonthLogs, ...otherMonthLogs];
      }

      const suggestionById = new Map(currentSuggestions.map(s => [s.id, s]));
      const monthLogBySuggestionId = new Map(
        currentLogs
          .filter(l => l.targetMonth === input.targetMonth && l.status === 'added' && l.suggestionId)
          .map(l => [l.suggestionId as string, l])
      );

      for (const suggestionId of uniqueIds) {
        const opKey = `${userId}:${input.targetMonth}:${suggestionId}`;
        if (inFlightSuggestionOps.has(opKey)) {
          failed.push({
            suggestionId,
            title: suggestionById.get(suggestionId)?.title || 'Monthly expense',
            outcome: 'failed',
            error: 'Already processing this expense.'
          });
          continue;
        }

        const existingLog = monthLogBySuggestionId.get(suggestionId);
        if (existingLog) {
          alreadyAdded.push({
            suggestionId,
            title: existingLog.expenseTitle,
            outcome: 'already_added',
            log: existingLog
          });
          continue;
        }

        const suggestion = suggestionById.get(suggestionId);
        if (!suggestion) {
          failed.push({
            suggestionId,
            title: 'Monthly expense',
            outcome: 'failed',
            error: 'Suggestion was removed or is no longer available.'
          });
          continue;
        }

        if (!suggestion.isActive) {
          failed.push({
            suggestionId,
            title: suggestion.title,
            outcome: 'failed',
            error: 'This suggestion is currently disabled.'
          });
          continue;
        }

        const overrideRaw = input.amountOverrides?.[suggestionId];
        let finalAmount = suggestion.suggestedAmount;
        if (overrideRaw !== undefined) {
          const parsedOverride = Number(overrideRaw);
          if (!Number.isFinite(parsedOverride) || parsedOverride <= 0 || parsedOverride > 9999999999.99) {
            failed.push({
              suggestionId,
              title: suggestion.title,
              outcome: 'failed',
              error: 'Expense amount must be greater than zero.'
            });
            continue;
          }
          finalAmount = Number(parsedOverride.toFixed(2));
        }

        let expenseDate: string;
        try {
          expenseDate = resolveSuggestedExpenseDate(input.targetMonth, suggestion.dueDay, input.todayDate);
        } catch (dateErr) {
          failed.push({
            suggestionId,
            title: suggestion.title,
            outcome: 'failed',
            error: sanitizeDatabaseErrorMessage(dateErr, 'Invalid due date for target month.')
          });
          continue;
        }

        inFlightSuggestionOps.add(opKey);
        try {
          if (!isBackendActive()) {
            const notes = suggestion.description?.trim() || `Monthly planned expense · Due day ${suggestion.dueDay}`;
            const createdExpense = await repository.addExpense({
              title: suggestion.title,
              amount: finalAmount,
              category: suggestion.category,
              date: expenseDate,
              time: new Date().toTimeString().slice(0, 5),
              paymentMethod,
              notes,
              isRecurring: false
            });
            const nowIso = new Date().toISOString();
            const createdLog: MonthlyExpenseSuggestionLog = {
              id: createLocalId('mlog'),
              userId,
              suggestionId: suggestion.id,
              targetMonth: input.targetMonth,
              status: 'added',
              idempotencyKey: `${suggestion.id}:${input.targetMonth}`,
              expenseTitle: suggestion.title,
              expenseAmount: finalAmount,
              expenseCategory: suggestion.category,
              expenseDate,
              linkedExpenseId: createdExpense.id,
              processedAt: nowIso,
              createdAt: nowIso
            };
            currentLogs = [createdLog, ...currentLogs];
            monthLogBySuggestionId.set(suggestion.id, createdLog);
            added.push({
              suggestionId,
              title: suggestion.title,
              outcome: 'added',
              expense: createdExpense,
              log: createdLog
            });
            continue;
          }

          const currentTime = normalizeDbTime(new Date().toTimeString().slice(0, 5));
          const { data: rpcData, error: rpcError } = await activeSupabaseClient.rpc(
            'xos_add_monthly_suggested_expense',
            {
              p_suggestion_id: suggestion.id,
              p_target_month: input.targetMonth,
              p_expense_date: expenseDate,
              p_expense_time: currentTime,
              p_payment_method: paymentMethod,
              p_amount_override: overrideRaw !== undefined ? finalAmount : null
            }
          );

          if (rpcError || !rpcData || typeof rpcData !== 'object') {
            throw rpcError || new Error('Could not add suggested expense.');
          }

          const rpcResult = rpcData as {
            status?: string;
            expense?: Record<string, any> | null;
            log?: DbLogRow | null;
          };

          const mappedLog = rpcResult.log ? mapLogRow(rpcResult.log) : undefined;
          let mappedExpense: Expense | undefined;
          if (rpcResult.expense && typeof rpcResult.expense === 'object') {
            mappedExpense = repository.applyConfirmedExpenseRow(rpcResult.expense);
          }

          if (mappedLog) {
            currentLogs = [
              mappedLog,
              ...currentLogs.filter(
                l => !(l.suggestionId === mappedLog.suggestionId && l.targetMonth === mappedLog.targetMonth)
              )
            ];
            if (mappedLog.suggestionId) {
              monthLogBySuggestionId.set(mappedLog.suggestionId, mappedLog);
            }
          }

          if (rpcResult.status === 'already_added') {
            alreadyAdded.push({
              suggestionId,
              title: suggestion.title,
              outcome: 'already_added',
              expense: mappedExpense,
              log: mappedLog
            });
          } else {
            added.push({
              suggestionId,
              title: suggestion.title,
              outcome: 'added',
              expense: mappedExpense,
              log: mappedLog
            });
          }
        } catch (err) {
          failed.push({
            suggestionId,
            title: suggestion.title,
            outcome: 'failed',
            error: sanitizeDatabaseErrorMessage(err, `Failed to add ${suggestion.title}.`)
          });
        } finally {
          inFlightSuggestionOps.delete(opKey);
        }
      }

      const savedAt = await persistSnapshotToOfflineCache(
        userId,
        currentSuggestions,
        currentLogs,
        state.promptStates
      );
      updateState({
        userId,
        suggestions: currentSuggestions,
        logs: currentLogs,
        isReady: true,
        error: null,
        lastSyncedAt: savedAt || state.lastSyncedAt
      });

      return {
        targetMonth: input.targetMonth,
        added,
        alreadyAdded,
        failed
      };
    });
  }
};

repository.onUserDataReset(() => {
  monthlySuggestionsService.clearState();
});
