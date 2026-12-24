import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AccountTransfer,
  AttendanceDayType,
  AttendanceRecord,
  AttendanceStatus,
  CreateDebtInput,
  CreateGoalInput,
  CurrencyCode,
  DashboardWidgetConfig,
  DateFormat,
  DateRangeFilter,
  DebtDirection,
  DebtRecord,
  DebtRepayment,
  DebtStatus,
  DebtType,
  Expense,
  ExpenseCategory,
  FinancialAccountKey,
  Goal,
  GoalPriority,
  GoalStatus,
  Income,
  IncomeSource,
  LiquidAccountKey,
  PaymentMethod,
  RecordDebtTransactionInput,
  RecurrenceFrequency,
  SalaryConfig,
  SalaryPayout,
  SavingsGoal,
  SavingsTransaction,
  SavingsTransactionType,
  UpdateDebtInput,
  UpdateGoalInput,
  UserSettings,
  WeekStartDay
} from '../types';
import { DEFAULT_USER_SETTINGS } from '../data/initialData';
import {
  getIstTodayString,
  getTodayString,
  isFutureIstDate,
  isValidCalendarDateString,
  localDateInputToUtcIso,
  normalizeDbTime,
  utcTimestampToLocalDate
} from '../utils/formatters';
import {
  calculateDailyEarnedSalary,
  calculateFinancialTotals,
  deriveDebtStatus,
  isCreditCardPaymentMethod,
  normalizeSavingsSourceAccount,
  resolveAttendanceDayType,
  resolveDebtType,
  sanitizeIncomePaymentMethod,
  validateAccountTransferSufficiency,
  validateDebtLiquidSufficiency,
  validateExpenseLiquidSufficiency,
  validateIncomeUpdateLiquidSafety,
  validateSavingsDepositSufficiency
} from '../utils/calculations';
import { isSafeExternalUrl, sanitizeDatabaseErrorMessage } from '../utils/authValidation';
import { DashboardDateFilterPreset, resolveDashboardQueryBounds } from '../utils/dateRangeFilter';
import { supabase, isSupabaseConfigured } from './supabase';
import { apiOptimization } from './apiClient';
import {
  connectivityManager,
  isLikelyNetworkFailureError,
  OfflineReadOnlyError,
  OfflineUncachedError
} from './connectivityManager';
import { offlineCache, OfflineCoreSnapshot } from './offlineCache';
import { isNonRetryableAuthServerError, readValidatedOfflineAuthSession } from './offlineAuth';

export { OfflineReadOnlyError, OfflineUncachedError };

export interface FetchTableError {
  table: string;
  message: string;
}

export interface FetchAllResult {
  partialErrors: FetchTableError[];
  stale: boolean;
  servedFromCache?: boolean;
}

export interface DashboardPeriodData {
  preset: DashboardDateFilterPreset;
  startDate: string;
  endDate: string;
  expenses: Expense[];
  incomes: Income[];
  userId: string;
  fetchedAt: number;
}

export interface DashboardPeriodState {
  loading: boolean;
  error: string | null;
  data: DashboardPeriodData | null;
  revision: number;
  lastQueryKey: string | null;
}

export interface DashboardPeriodFetchOptions {
  forceRefresh?: boolean;
  now?: Date;
  utcOffsetMinutes?: number;
}

export interface DashboardPeriodFetchResult {
  data: DashboardPeriodData | null;
  stale: boolean;
}

export type SettingsBundleSection = 'user_settings' | 'salary_configs' | 'profiles';

export class SettingsBundleSaveError extends Error {
  succeededSections: SettingsBundleSection[];
  failedSections: Array<{ section: SettingsBundleSection; label: string; message: string }>;

  constructor(
    succeededSections: SettingsBundleSection[],
    failedSections: Array<{ section: SettingsBundleSection; label: string; message: string }>
  ) {
    const sectionLabels: Record<SettingsBundleSection, string> = {
      user_settings: 'Regional & Category Preferences',
      salary_configs: 'Salary Configuration',
      profiles: 'Profile Display Name'
    };
    const failedSummary = failedSections.map(f => `${f.label} (${f.message})`).join('; ');
    const succeededSummary = succeededSections.map(s => sectionLabels[s]).join(', ');
    const message =
      succeededSections.length > 0
        ? `Partial save: Saved ${succeededSummary}, but failed to save ${failedSummary}.`
        : `Failed to save settings: ${failedSummary}.`;
    super(message);
    this.name = 'SettingsBundleSaveError';
    this.succeededSections = succeededSections;
    this.failedSections = failedSections;
  }
}

export interface SettingsBundleInput {
  displayName?: string;
  currency: CurrencyCode;
  dateFormat: DateFormat;
  weekStartDay: WeekStartDay;
  customExpenseCategories: string[];
  customIncomeSources: string[];
  widgets: DashboardWidgetConfig[];
  salaryConfig: SalaryConfig;
}

interface InMemoryState {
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
  accountTransfers: AccountTransfer[];
  fetchErrors: FetchTableError[];
}

function createDefaultSettings(): UserSettings {
  return {
    ...DEFAULT_USER_SETTINGS,
    profile: { ...DEFAULT_USER_SETTINGS.profile },
    salaryConfig: { ...DEFAULT_USER_SETTINGS.salaryConfig },
    widgets: DEFAULT_USER_SETTINGS.widgets.map(w => ({ ...w })),
    customExpenseCategories: [...DEFAULT_USER_SETTINGS.customExpenseCategories],
    customIncomeSources: [...DEFAULT_USER_SETTINGS.customIncomeSources]
  };
}

const memoryState: InMemoryState = {
  settings: createDefaultSettings(),
  goals: [],
  expenses: [],
  incomes: [],
  attendance: [],
  savingsGoals: [],
  savingsTransactions: [],
  salaryPayouts: [],
  debts: [],
  debtRepayments: [],
  accountTransfers: [],
  fetchErrors: []
};

export interface SchemaDiagnostics {
  missingIncomePaymentMethod: boolean;
  missingAccountTransfers: boolean;
}

let schemaDiagnosticsState: SchemaDiagnostics = {
  missingIncomePaymentMethod: false,
  missingAccountTransfers: false
};

function updateSchemaDiagnostics(patch: Partial<SchemaDiagnostics>) {
  const nextMissingPm =
    patch.missingIncomePaymentMethod ?? schemaDiagnosticsState.missingIncomePaymentMethod;
  const nextMissingTransfers =
    patch.missingAccountTransfers ?? schemaDiagnosticsState.missingAccountTransfers;
  if (
    nextMissingPm !== schemaDiagnosticsState.missingIncomePaymentMethod ||
    nextMissingTransfers !== schemaDiagnosticsState.missingAccountTransfers
  ) {
    schemaDiagnosticsState = {
      missingIncomePaymentMethod: nextMissingPm,
      missingAccountTransfers: nextMissingTransfers
    };
  }
}

let missingSavingsSourceAccountFlag = false;

type Listener = () => void;
const listeners = new Set<Listener>();
const userDataResetListeners = new Set<Listener>();

function notifyUserDataResetListeners() {
  userDataResetListeners.forEach(cb => {
    try {
      cb();
    } catch {
      // Ignore cleanup listener errors during reset
    }
  });
}

function createCachedArrayGetter<T>(readSource: () => T[]): () => T[] {
  let cachedSource: T[] | null = null;
  let cachedSnapshot: T[] = [];
  return () => {
    const source = readSource();
    if (source !== cachedSource) {
      cachedSource = source;
      cachedSnapshot = [...source];
    }
    return cachedSnapshot;
  };
}

let cachedSettingsSource: UserSettings | null = null;
let cachedSettingsSnapshot: UserSettings | null = null;

const getCachedFetchErrors = createCachedArrayGetter(() => memoryState.fetchErrors);
const getCachedGoals = createCachedArrayGetter(() => memoryState.goals);
const getCachedExpenses = createCachedArrayGetter(() => memoryState.expenses);
const getCachedIncomes = createCachedArrayGetter(() => memoryState.incomes);
const getCachedAttendance = createCachedArrayGetter(() => memoryState.attendance);
const getCachedSavingsGoals = createCachedArrayGetter(() => memoryState.savingsGoals);
const getCachedSavingsTransactions = createCachedArrayGetter(() => memoryState.savingsTransactions);
const getCachedSalaryPayouts = createCachedArrayGetter(() => memoryState.salaryPayouts);
const getCachedDebts = createCachedArrayGetter(() => memoryState.debts);
const getCachedDebtRepayments = createCachedArrayGetter(() => memoryState.debtRepayments);
const getCachedAccountTransfers = createCachedArrayGetter(() => memoryState.accountTransfers);

const SUPABASE_BACKEND_STATUS = {
  isBackendConfigured: true,
  persistenceMode: 'supabase' as const,
  statusLabel: 'Supabase Connected',
  syncStatus: 'Connected',
  backendNotice: 'Connected to your private Supabase database with Row Level Security active.'
};

const LOCAL_BACKEND_STATUS = {
  isBackendConfigured: false,
  persistenceMode: 'in-memory' as const,
  statusLabel: 'Local Session Active',
  syncStatus: 'Local-First Mode',
  backendNotice: 'Operating in local workspace mode.'
};

let lastSyncedCoreRefs: Omit<InMemoryState, 'fetchErrors'> | null = null;

function markCoreRefsSynced() {
  lastSyncedCoreRefs = {
    settings: memoryState.settings,
    goals: memoryState.goals,
    expenses: memoryState.expenses,
    incomes: memoryState.incomes,
    attendance: memoryState.attendance,
    savingsGoals: memoryState.savingsGoals,
    savingsTransactions: memoryState.savingsTransactions,
    salaryPayouts: memoryState.salaryPayouts,
    debts: memoryState.debts,
    debtRepayments: memoryState.debtRepayments,
    accountTransfers: memoryState.accountTransfers
  };
}

function haveCoreRefsChanged(): boolean {
  if (!lastSyncedCoreRefs) return true;
  return (
    lastSyncedCoreRefs.settings !== memoryState.settings ||
    lastSyncedCoreRefs.goals !== memoryState.goals ||
    lastSyncedCoreRefs.expenses !== memoryState.expenses ||
    lastSyncedCoreRefs.incomes !== memoryState.incomes ||
    lastSyncedCoreRefs.attendance !== memoryState.attendance ||
    lastSyncedCoreRefs.savingsGoals !== memoryState.savingsGoals ||
    lastSyncedCoreRefs.savingsTransactions !== memoryState.savingsTransactions ||
    lastSyncedCoreRefs.salaryPayouts !== memoryState.salaryPayouts ||
    lastSyncedCoreRefs.debts !== memoryState.debts ||
    lastSyncedCoreRefs.debtRepayments !== memoryState.debtRepayments ||
    lastSyncedCoreRefs.accountTransfers !== memoryState.accountTransfers
  );
}

function notifyListeners() {
  if (
    !isHydrating &&
    !isServingOfflineCache &&
    activeUserId &&
    hydratedUserId === activeUserId &&
    haveCoreRefsChanged()
  ) {
    syncOnlineCoreCacheIfReady();
  }
  listeners.forEach(cb => cb());
}

let activeSupabaseClient: SupabaseClient = supabase;
let configuredOverride: boolean | null = null;
let activeUserId: string | null = null;
let hydratedUserId: string | null = null;
let isHydrating = false;
let lastSyncedAt: string | null = null;
let isServingOfflineCache = false;
let offlineCacheAvailable = false;
let inFlightFetchAll: { userId: string; seq: number; promise: Promise<FetchAllResult> } | null = null;
let fetchSequence = 0;
let resetInFlightPromise: Promise<void> | null = null;
const archiveGoalInFlightPromises = new Map<string, Promise<void>>();
const debtLockChains = new Map<string, Promise<unknown>>();

async function withDebtLock<T>(debtId: string, task: () => Promise<T>): Promise<T> {
  const previous = debtLockChains.get(debtId) || Promise.resolve();
  let releaseNext!: () => void;
  const gate = new Promise<void>(resolve => {
    releaseNext = resolve;
  });
  debtLockChains.set(debtId, gate);

  try {
    await previous.catch(() => undefined);
    return await task();
  } finally {
    releaseNext();
    if (debtLockChains.get(debtId) === gate) {
      debtLockChains.delete(debtId);
    }
  }
}

function resolveLinkedDebtId(record?: { debtOriginId?: string; debtRepaymentId?: string }): string | undefined {
  if (!record) return undefined;
  if (record.debtOriginId) return record.debtOriginId;
  if (record.debtRepaymentId) {
    return memoryState.debtRepayments.find(r => r.id === record.debtRepaymentId)?.debtId;
  }
  return undefined;
}

async function withOptionalDebtLock<T>(debtId: string | undefined, task: () => Promise<T>): Promise<T> {
  return debtId ? withDebtLock(debtId, task) : task();
}

let liquidLedgerLockChain: Promise<unknown> = Promise.resolve();

async function withLiquidLedgerLock<T>(task: () => Promise<T>): Promise<T> {
  const previous = liquidLedgerLockChain;
  let releaseNext!: () => void;
  const gate = new Promise<void>(resolve => {
    releaseNext = resolve;
  });
  liquidLedgerLockChain = gate;

  try {
    await previous.catch(() => undefined);
    return await task();
  } finally {
    releaseNext();
    if (liquidLedgerLockChain === gate) {
      liquidLedgerLockChain = Promise.resolve();
    }
  }
}

function getLiquidSnapshot() {
  return {
    incomes: memoryState.incomes,
    expenses: memoryState.expenses,
    savingsGoals: memoryState.savingsGoals,
    savingsTransactions: memoryState.savingsTransactions,
    goals: memoryState.goals,
    debts: memoryState.debts,
    debtRepayments: memoryState.debtRepayments,
    accountTransfers: memoryState.accountTransfers
  };
}

function sumDebtPaidCents(debtId: string, excludeRepaymentId?: string): number {
  return memoryState.debtRepayments
    .filter(r => r.debtId === debtId && r.id !== excludeRepaymentId)
    .reduce((sum, r) => sum + Math.round((Number(r.amount) || 0) * 100), 0);
}

function purgeDeletedDebtFromMemory(debtId: string, existingDebt?: DebtRecord): void {
  const debt = existingDebt || memoryState.debts.find(d => d.id === debtId);
  const removedReps = memoryState.debtRepayments.filter(r => r.debtId === debtId);
  const removedRepIds = new Set(removedReps.map(r => r.id));
  const removedExpenseIds = new Set(
    removedReps.map(r => r.linkedExpenseId).filter((v): v is string => Boolean(v))
  );
  if (debt?.originExpenseId) {
    removedExpenseIds.add(debt.originExpenseId);
  }
  const removedIncomeIds = new Set(
    removedReps.map(r => r.linkedIncomeId).filter((v): v is string => Boolean(v))
  );
  if (debt?.originIncomeId) {
    removedIncomeIds.add(debt.originIncomeId);
  }

  memoryState.debtRepayments = memoryState.debtRepayments.filter(r => r.debtId !== debtId);
  memoryState.expenses = memoryState.expenses.filter(
    e =>
      !removedExpenseIds.has(e.id) &&
      e.debtOriginId !== debtId &&
      (!e.debtRepaymentId || !removedRepIds.has(e.debtRepaymentId))
  );
  memoryState.incomes = memoryState.incomes.filter(
    i =>
      !removedIncomeIds.has(i.id) &&
      i.debtOriginId !== debtId &&
      (!i.debtRepaymentId || !removedRepIds.has(i.debtRepaymentId))
  );
  memoryState.debts = memoryState.debts.filter(d => d.id !== debtId);
}

const EXPENSE_DASHBOARD_COLUMNS =
  'id, user_id, title, amount, category, expense_date, expense_time, payment_method, notes, is_recurring, recurrence_frequency, recurrence_end_date, source_note_id, debt_repayment_id, debt_origin_id, created_at';
const EXPENSE_DASHBOARD_LEGACY_COLUMNS =
  'id, user_id, title, amount, category, expense_date, expense_time, payment_method, notes, is_recurring, recurrence_frequency, recurrence_end_date, source_note_id, debt_repayment_id, created_at';
const INCOME_DASHBOARD_COLUMNS =
  'id, user_id, title, amount, source, income_date, income_time, payment_method, notes, salary_payout_id, debt_repayment_id, debt_origin_id, created_at';
const INCOME_DASHBOARD_NO_PM_COLUMNS =
  'id, user_id, title, amount, source, income_date, income_time, notes, salary_payout_id, debt_repayment_id, debt_origin_id, created_at';
const INCOME_DASHBOARD_LEGACY_COLUMNS =
  'id, user_id, title, amount, source, income_date, income_time, notes, salary_payout_id, debt_repayment_id, created_at';

function isMissingRelationError(error: unknown, relationName?: string): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
  const code = String(errObj.code || '').trim();
  const text = `${String(errObj.message || '')} ${String(errObj.details || '')} ${String(errObj.hint || '')}`.toLowerCase();
  const isMissing =
    code === '42P01' ||
    code === 'PGRST205' ||
    (text.includes('relation') && text.includes('does not exist')) ||
    (text.includes('could not find the table') && text.includes('schema cache'));
  if (!isMissing) return false;
  if (!relationName) return true;
  return text.includes(relationName.toLowerCase());
}

function isMissingColumnError(error: unknown, columnName?: string): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
  const code = String(errObj.code || '').trim();
  const text = `${String(errObj.message || '')} ${String(errObj.details || '')} ${String(errObj.hint || '')}`.toLowerCase();
  const isUndefinedColumn =
    code === '42703' ||
    code === 'PGRST204' ||
    (text.includes('column') && text.includes('does not exist')) ||
    text.includes('could not find the');
  if (!isUndefinedColumn) return false;
  if (!columnName) return true;
  return text.includes(columnName.toLowerCase());
}
const DASHBOARD_PERIOD_CACHE_TTL_MS = 30000;

let dashboardFetchSeq = 0;
let dashboardAbortController: AbortController | null = null;
let inFlightDashboardFetch: {
  userId: string;
  queryKey: string;
  seq: number;
  promise: Promise<DashboardPeriodFetchResult>;
} | null = null;
const dashboardPeriodCache = new Map<string, { data: DashboardPeriodData; timestamp: number; ttl: number }>();

let dashboardPeriodState: DashboardPeriodState = {
  loading: false,
  error: null,
  data: null,
  revision: 0,
  lastQueryKey: null
};

function deduplicateById<T extends { id: string }>(records: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of records) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

const REPOSITORY_PAGE_SIZE = 1000;

async function fetchAllPaginatedRows<T = any>(
  buildPageQuery: () => any,
  pageSize: number = REPOSITORY_PAGE_SIZE
): Promise<{ data: T[] | null; error: any }> {
  const firstQuery = buildPageQuery();
  if (!firstQuery || typeof firstQuery.range !== 'function') {
    const res = await firstQuery;
    return {
      data: Array.isArray(res?.data) ? res.data : null,
      error: res?.error ?? null
    };
  }

  const rows: T[] = [];
  const seenIds = new Set<string>();
  let offset = 0;

  while (true) {
    const pageQuery =
      offset === 0
        ? firstQuery.range(0, pageSize - 1)
        : buildPageQuery().range(offset, offset + pageSize - 1);
    const res = await pageQuery;
    if (res?.error) {
      return { data: null, error: res.error };
    }

    const pageRows: T[] = Array.isArray(res?.data) ? res.data : [];
    let addedInPage = 0;
    for (const row of pageRows) {
      const id =
        row && typeof row === 'object' && typeof (row as Record<string, unknown>).id === 'string'
          ? String((row as Record<string, unknown>).id)
          : '';
      if (id) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);
      }
      rows.push(row);
      addedInPage += 1;
    }

    if (pageRows.length < pageSize) {
      break;
    }
    if (offset > 0 && addedInPage === 0) {
      break;
    }
    offset += pageSize;
  }

  return { data: rows, error: null };
}

function invalidateDashboardPeriodCache(bumpRevision: boolean = true): void {
  dashboardFetchSeq += 1;
  if (dashboardAbortController) {
    dashboardAbortController.abort();
    dashboardAbortController = null;
  }
  dashboardPeriodCache.clear();
  apiOptimization.invalidateCache('dashboard:period:');
  if (isBackendActive() && activeUserId && !connectivityManager.isOffline()) {
    void offlineCache.invalidateDashboardPeriods(activeUserId);
  }
  inFlightDashboardFetch = null;
  if (bumpRevision) {
    dashboardPeriodState = {
      ...dashboardPeriodState,
      loading: false,
      revision: dashboardPeriodState.revision + 1
    };
  }
}

function resetDashboardPeriodState(): void {
  dashboardFetchSeq += 1;
  if (dashboardAbortController) {
    dashboardAbortController.abort();
    dashboardAbortController = null;
  }
  inFlightDashboardFetch = null;
  dashboardPeriodCache.clear();
  apiOptimization.invalidateCache('dashboard:period:');
  dashboardPeriodState = {
    loading: false,
    error: null,
    data: null,
    revision: dashboardPeriodState.revision + 1,
    lastQueryKey: null
  };
}

function validateResetRpcResponse(rpcData: unknown): void {
  // Standard PostgreSQL RETURNS void functions return data: null (with error: null) via PostgREST.
  if (rpcData === null || rpcData === undefined) {
    return;
  }
  if (typeof rpcData === 'boolean') {
    if (rpcData !== true) {
      throw new Error('Account reset was rejected by the server.');
    }
    return;
  }
  if (typeof rpcData === 'string') {
    const normalized = rpcData.trim().toLowerCase();
    if (normalized === 'ok' || normalized === 'success' || normalized === 'true' || normalized === '') {
      return;
    }
    throw new Error(`Account reset failed: unexpected server response (${rpcData}).`);
  }

  const candidate = Array.isArray(rpcData) ? rpcData[0] : rpcData;
  if (candidate && typeof candidate === 'object') {
    const record = candidate as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 0) {
      throw new Error('Account reset failed: server returned an empty confirmation payload.');
    }
    if (typeof record.error === 'string' && record.error.trim().length > 0) {
      throw new Error(record.error.trim());
    }
    if ('success' in record) {
      if (record.success !== true) {
        const msg =
          (typeof record.message === 'string' && record.message) ||
          (typeof record.error === 'string' && record.error) ||
          'Account reset failed on the server.';
        throw new Error(msg);
      }
      return;
    }
    if ('ok' in record) {
      if (record.ok !== true) {
        const msg =
          (typeof record.message === 'string' && record.message) ||
          (typeof record.error === 'string' && record.error) ||
          'Account reset failed on the server.';
        throw new Error(msg);
      }
      return;
    }
    if ('reset' in record) {
      if (record.reset !== true) {
        const msg =
          (typeof record.message === 'string' && record.message) ||
          'Account reset failed on the server.';
        throw new Error(msg);
      }
      return;
    }
    if (typeof record.status === 'string') {
      const normalizedStatus = record.status.trim().toLowerCase();
      if (['error', 'failed', 'rejected', 'false'].includes(normalizedStatus)) {
        const msg =
          (typeof record.message === 'string' && record.message) ||
          'Account reset failed on the server.';
        throw new Error(msg);
      }
      if (['ok', 'success', 'completed', 'true'].includes(normalizedStatus)) {
        return;
      }
      throw new Error(`Account reset failed: unexpected status (${record.status}).`);
    }
    throw new Error('Account reset failed: unrecognized confirmation payload from server.');
  }

  throw new Error('Account reset failed: invalid confirmation response from server.');
}

function validateArchiveGoalRpcResponse(rpcData: unknown): void {
  // Standard PostgreSQL RETURNS void returns data: null (with error: null) via PostgREST.
  if (rpcData === null || rpcData === undefined) {
    return;
  }
  if (typeof rpcData === 'boolean') {
    if (rpcData !== true) {
      throw new Error('Goal archive was rejected by the server.');
    }
    return;
  }
  if (typeof rpcData === 'string') {
    const normalized = rpcData.trim().toLowerCase();
    if (normalized === 'ok' || normalized === 'success' || normalized === 'true' || normalized === 'archived' || normalized === '') {
      return;
    }
    if (normalized === 'false') {
      throw new Error('Goal archive was rejected by the server.');
    }
    throw new Error(`Goal archive failed: unexpected server response (${rpcData}).`);
  }

  const candidate = Array.isArray(rpcData) ? rpcData[0] : rpcData;
  if (typeof candidate === 'boolean') {
    if (candidate !== true) {
      throw new Error('Goal archive was rejected by the server.');
    }
    return;
  }
  if (candidate && typeof candidate === 'object') {
    const record = candidate as Record<string, unknown>;
    if ('xos_archive_goal' in record && typeof record.xos_archive_goal === 'boolean') {
      if (record.xos_archive_goal !== true) {
        throw new Error('Goal archive was rejected by the server.');
      }
      return;
    }
    if (typeof record.error === 'string' && record.error.trim().length > 0) {
      throw new Error(record.error.trim());
    }
    if ('success' in record && record.success !== true) {
      const msg =
        (typeof record.message === 'string' && record.message) ||
        'Database error: Could not archive goal.';
      throw new Error(msg);
    }
    if ('ok' in record && record.ok !== true) {
      const msg =
        (typeof record.message === 'string' && record.message) ||
        'Database error: Could not archive goal.';
      throw new Error(msg);
    }
    if ('archived' in record && record.archived !== true) {
      const msg =
        (typeof record.message === 'string' && record.message) ||
        'Database error: Could not archive goal.';
      throw new Error(msg);
    }
    if (typeof record.status === 'string') {
      const normalizedStatus = record.status.trim().toLowerCase();
      if (['error', 'failed', 'rejected', 'false'].includes(normalizedStatus)) {
        const msg =
          (typeof record.message === 'string' && record.message) ||
          'Database error: Could not archive goal.';
        throw new Error(msg);
      }
    }
    return;
  }

  throw new Error('Database error: Invalid goal archive confirmation from server.');
}

function classifyFetchError(err: unknown): 'abort' | 'timeout' | 'network' | 'other' {
  if (!err) return 'other';
  const anyErr = err as { name?: unknown; code?: unknown; message?: unknown };
  const name = typeof anyErr.name === 'string' ? anyErr.name : '';
  const code = typeof anyErr.code === 'string' ? anyErr.code : '';
  const msg = typeof anyErr.message === 'string' ? anyErr.message : String(err);

  if (
    name === 'TimeoutError' ||
    /Request timed out|TimeoutError/i.test(msg)
  ) {
    return 'timeout';
  }
  if (
    name === 'AbortError' ||
    code === 'ABORT_ERR' ||
    /AbortError|Fetch is aborted|signal is aborted/i.test(msg)
  ) {
    return 'abort';
  }
  if (
    /Load failed|Failed to fetch|NetworkError|Network request failed|network/i.test(msg)
  ) {
    return 'network';
  }
  return 'other';
}

/**
 * Test-only hook allowing unit suites to inject a mocked Supabase client
 * without modifying production configuration.
 */
export function configureRepositoryBackendForTests(
  client: SupabaseClient | null,
  isConfigured: boolean | null
) {
  activeSupabaseClient = client || supabase;
  configuredOverride = isConfigured;
}

function isBackendActive(): boolean {
  return configuredOverride !== null ? configuredOverride : isSupabaseConfigured;
}

function getClient(): SupabaseClient {
  return activeSupabaseClient;
}

async function getAuthUser() {
  if (!isBackendActive()) return null;
  const { data, error } = await getClient().auth.getSession();
  if (error) {
    throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not verify authentication session.'));
  }
  return data?.session?.user || null;
}

async function requirePersistenceContext() {
  if (connectivityManager.isOffline()) {
    throw new OfflineReadOnlyError();
  }
  if (!isBackendActive()) {
    return { mode: 'local' as const };
  }
  const user = await getAuthUser();
  if (!user) {
    throw new Error('Your session has expired. Please sign in again to save changes.');
  }
  if (activeUserId && user.id !== activeUserId) {
    throw new Error('Active user session changed. Please reload before saving.');
  }
  return { mode: 'supabase' as const, user, client: getClient() };
}

function applyOfflineCoreSnapshot(userId: string, snapshot: OfflineCoreSnapshot, syncedAt: string) {
  memoryState.settings = {
    ...createDefaultSettings(),
    ...snapshot.settings,
    profile: {
      ...DEFAULT_USER_SETTINGS.profile,
      ...(snapshot.settings.profile || {})
    },
    salaryConfig: {
      ...DEFAULT_USER_SETTINGS.salaryConfig,
      ...(snapshot.settings.salaryConfig || {})
    },
    widgets: Array.isArray(snapshot.settings.widgets)
      ? snapshot.settings.widgets.map(w => ({ ...w }))
      : createDefaultSettings().widgets,
    customExpenseCategories: Array.isArray(snapshot.settings.customExpenseCategories)
      ? [...snapshot.settings.customExpenseCategories]
      : createDefaultSettings().customExpenseCategories,
    customIncomeSources: Array.isArray(snapshot.settings.customIncomeSources)
      ? [...snapshot.settings.customIncomeSources]
      : createDefaultSettings().customIncomeSources
  };
  memoryState.goals = [...snapshot.goals];
  memoryState.expenses = [...snapshot.expenses];
  memoryState.incomes = [...snapshot.incomes];
  memoryState.attendance = [...snapshot.attendance];
  memoryState.savingsGoals = [...snapshot.savingsGoals];
  memoryState.savingsTransactions = [...snapshot.savingsTransactions];
  memoryState.salaryPayouts = [...snapshot.salaryPayouts];
  memoryState.debts = [...snapshot.debts];
  memoryState.debtRepayments = [...snapshot.debtRepayments];
  memoryState.accountTransfers = Array.isArray(snapshot.accountTransfers) ? [...snapshot.accountTransfers] : [];
  memoryState.fetchErrors = [];
  hydratedUserId = userId;
  lastSyncedAt = syncedAt;
  isServingOfflineCache = true;
  offlineCacheAvailable = true;
}

function buildCurrentCoreSnapshot(): OfflineCoreSnapshot {
  return {
    settings: memoryState.settings,
    goals: memoryState.goals,
    expenses: memoryState.expenses,
    incomes: memoryState.incomes,
    attendance: memoryState.attendance,
    savingsGoals: memoryState.savingsGoals,
    savingsTransactions: memoryState.savingsTransactions,
    salaryPayouts: memoryState.salaryPayouts,
    debts: memoryState.debts,
    debtRepayments: memoryState.debtRepayments,
    accountTransfers: memoryState.accountTransfers
  };
}

function syncOnlineCoreCacheIfReady() {
  if (
    !isBackendActive() ||
    !activeUserId ||
    hydratedUserId !== activeUserId ||
    isServingOfflineCache ||
    connectivityManager.isOffline()
  ) {
    return;
  }
  const targetUserId = activeUserId;
  markCoreRefsSynced();
  void offlineCache.saveCoreData(targetUserId, buildCurrentCoreSnapshot()).then(savedAt => {
    if (savedAt && activeUserId === targetUserId && hydratedUserId === targetUserId) {
      lastSyncedAt = savedAt;
      offlineCacheAvailable = true;
    }
  });
}

export function toDbWeekStartDay(day: WeekStartDay): 0 | 1 {
  if (day === 'Sunday') return 0;
  if (day === 'Monday') return 1;
  throw new Error(`Unsupported week start day: ${String(day)}`);
}

export function fromDbWeekStartDay(val: unknown, fallback: WeekStartDay = 'Monday'): WeekStartDay {
  if (val === 0 || val === '0' || val === 'Sunday' || val === 'sunday') return 'Sunday';
  if (val === 1 || val === '1' || val === 'Monday' || val === 'monday') return 'Monday';
  return fallback;
}

export function toDbAttendanceStatus(status: AttendanceStatus | string): 'present' | 'absent' | 'leave' | 'holiday' {
  const normalized = String(status || '').trim().toLowerCase();
  if (normalized === 'present' || normalized === 'absent' || normalized === 'leave' || normalized === 'holiday') {
    return normalized;
  }
  throw new Error(`Unsupported attendance status: ${String(status)}`);
}

export function fromDbAttendanceStatus(val: unknown): AttendanceStatus {
  const normalized = String(val || '').trim().toLowerCase();
  switch (normalized) {
    case 'present':
      return 'Present';
    case 'absent':
      return 'Absent';
    case 'leave':
      return 'Leave';
    case 'holiday':
      return 'Holiday';
    default:
      return 'Absent';
  }
}

const DAY_TYPE_TAG_REGEX = /\s*\[xos-day-type:(full_day|half_day)\]\s*/g;

export function deserializeAttendanceNotes(rawNotes?: string | null): {
  dayTypeTag?: AttendanceDayType;
  notes: string;
} {
  const raw = rawNotes ? String(rawNotes) : '';
  let extracted: AttendanceDayType | undefined;
  DAY_TYPE_TAG_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DAY_TYPE_TAG_REGEX.exec(raw)) !== null) {
    if (match[1] === 'half_day' || match[1] === 'full_day') {
      extracted = match[1];
    }
  }
  const cleanNotes = raw.replace(/\s*\[xos-day-type:(?:full_day|half_day)\]\s*/g, ' ').trim();
  return { dayTypeTag: extracted, notes: cleanNotes };
}

export function serializeAttendanceNotes(
  notes?: string | null,
  dayTypeTag?: AttendanceDayType
): string | null {
  const { notes: cleanNotes } = deserializeAttendanceNotes(notes);
  if (!dayTypeTag) {
    return cleanNotes || null;
  }
  const tag = `[xos-day-type:${dayTypeTag}]`;
  return cleanNotes ? `${cleanNotes} ${tag}` : tag;
}

export function toDbAttendanceDayType(
  status: AttendanceStatus,
  dayType?: AttendanceDayType
): AttendanceDayType | null {
  if (status !== 'Present') return null;
  return dayType === 'half_day' ? 'half_day' : 'full_day';
}

export function fromDbAttendanceDayType(
  status: AttendanceStatus,
  rawDayType: unknown,
  rawNotes?: string | null
): AttendanceDayType | undefined {
  if (status !== 'Present') return undefined;
  const normalized = String(rawDayType || '').trim().toLowerCase();
  if (normalized === 'half_day') return 'half_day';
  if (normalized === 'full_day') return 'full_day';
  const { dayTypeTag } = deserializeAttendanceNotes(rawNotes);
  if (dayTypeTag) return dayTypeTag;
  return 'full_day';
}

export function toDbGoalStatus(
  status: GoalStatus | string
): 'not_started' | 'in_progress' | 'completed' | 'paused' {
  const normalized = String(status || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  switch (normalized) {
    case 'not_started':
      return 'not_started';
    case 'in_progress':
      return 'in_progress';
    case 'completed':
      return 'completed';
    case 'paused':
      return 'paused';
    case 'archived':
    case 'cancelled':
      throw new Error('Use Archive Goal to cancel or archive a goal.');
    default:
      throw new Error(`Unsupported goal status: ${String(status)}`);
  }
}

export function fromDbGoalStatus(val: unknown): GoalStatus {
  const normalized = String(val || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  switch (normalized) {
    case 'not_started':
      return 'Not Started';
    case 'in_progress':
      return 'In Progress';
    case 'completed':
      return 'Completed';
    case 'paused':
      return 'Paused';
    case 'cancelled':
    case 'archived':
      return 'Archived';
    default:
      return 'In Progress';
  }
}

function isDbRowArchived(row: any): boolean {
  if (!row || typeof row !== 'object') return false;
  if (row.archived_at !== null && row.archived_at !== undefined && row.archived_at !== '') {
    return true;
  }
  if (row.is_archived === true) {
    return true;
  }
  const normalizedStatus = String(row.status || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return normalizedStatus === 'archived' || normalizedStatus === 'cancelled';
}

export function toDbGoalPriority(priority: GoalPriority | string): 'low' | 'medium' | 'high' {
  const normalized = String(priority || '').trim().toLowerCase();
  if (normalized === 'low' || normalized === 'medium' || normalized === 'high') {
    return normalized;
  }
  throw new Error(`Unsupported goal priority: ${String(priority)}`);
}

export function fromDbGoalPriority(val: unknown): GoalPriority {
  const normalized = String(val || '').trim().toLowerCase();
  switch (normalized) {
    case 'low':
      return 'Low';
    case 'high':
      return 'High';
    case 'medium':
    default:
      return 'Medium';
  }
}

export function toDbRecurrenceFrequency(
  isRecurring: boolean,
  frequency?: RecurrenceFrequency | string | null
): 'daily' | 'weekly' | 'monthly' | 'yearly' | null {
  if (!isRecurring) {
    return null;
  }
  const normalized = String(frequency || '').trim().toLowerCase();
  if (
    normalized === 'daily' ||
    normalized === 'weekly' ||
    normalized === 'monthly' ||
    normalized === 'yearly'
  ) {
    return normalized;
  }
  throw new Error('Recurring expenses require a frequency of Daily, Weekly, Monthly, or Yearly.');
}

export function fromDbRecurrenceFrequency(isRecurring: unknown, val: unknown): RecurrenceFrequency {
  if (!isRecurring || val === null || val === undefined || val === '') {
    return 'None';
  }
  const normalized = String(val).trim().toLowerCase();
  switch (normalized) {
    case 'daily':
      return 'Daily';
    case 'weekly':
      return 'Weekly';
    case 'monthly':
      return 'Monthly';
    case 'yearly':
      return 'Yearly';
    case 'none':
    default:
      return 'None';
  }
}

function mapExpenseRow(e: any): Expense {
  const cleanNotes = e.notes
    ? String(e.notes).replace(/\s*\[xos-repayment:[a-zA-Z0-9_-]+\]\s*/g, ' ').trim()
    : '';
  const sourceNoteId =
    typeof e.source_note_id === 'string' && e.source_note_id.trim()
      ? e.source_note_id.trim()
      : undefined;
  const debtRepaymentId =
    typeof e.debt_repayment_id === 'string' && e.debt_repayment_id.trim()
      ? e.debt_repayment_id.trim()
      : undefined;
  const debtOriginId =
    typeof e.debt_origin_id === 'string' && e.debt_origin_id.trim()
      ? e.debt_origin_id.trim()
      : undefined;
  return {
    id: e.id,
    title: e.title,
    amount: Number(e.amount),
    category: e.category as ExpenseCategory,
    date: e.expense_date ?? e.date,
    time: (e.expense_time ?? e.time) ? String(e.expense_time ?? e.time).slice(0, 5) : undefined,
    paymentMethod: (e.payment_method || 'Cash') as PaymentMethod,
    notes: cleanNotes,
    isRecurring: Boolean(e.is_recurring),
    recurringFrequency: fromDbRecurrenceFrequency(e.is_recurring, e.recurrence_frequency),
    recurrenceEndDate: e.recurrence_end_date || undefined,
    sourceNoteId,
    debtRepaymentId,
    debtOriginId,
    createdAt: e.created_at
  };
}

function mapIncomeRow(i: any): Income {
  const debtRepaymentId =
    typeof i.debt_repayment_id === 'string' && i.debt_repayment_id.trim()
      ? i.debt_repayment_id.trim()
      : undefined;
  const debtOriginId =
    typeof i.debt_origin_id === 'string' && i.debt_origin_id.trim()
      ? i.debt_origin_id.trim()
      : undefined;
  const rawPaymentMethod =
    typeof i.payment_method === 'string' && i.payment_method.trim()
      ? i.payment_method.trim()
      : undefined;
  return {
    id: i.id,
    title: i.title,
    amount: Number(i.amount),
    source: i.source as IncomeSource,
    date: i.income_date ?? i.date,
    time: (i.income_time ?? i.time) ? String(i.income_time ?? i.time).slice(0, 5) : undefined,
    // Keep undefined when NULL/missing in DB so historical records remain truthfully represented.
    paymentMethod: rawPaymentMethod ? (sanitizeIncomePaymentMethod(rawPaymentMethod) ?? (rawPaymentMethod as PaymentMethod)) : undefined,
    notes: i.notes || '',
    salaryPayoutId: i.salary_payout_id || undefined,
    debtRepaymentId,
    debtOriginId,
    createdAt: i.created_at
  };
}

function mapAccountTransferRow(t: any): AccountTransfer {
  const fromRaw = String(t.from_account || '').trim().toLowerCase();
  const toRaw = String(t.to_account || '').trim().toLowerCase();
  return {
    id: t.id,
    fromAccount: fromRaw as FinancialAccountKey,
    toAccount: toRaw as FinancialAccountKey,
    amount: Number(t.amount),
    date: t.transfer_date ?? t.date,
    time: (t.transfer_time ?? t.time) ? String(t.transfer_time ?? t.time).slice(0, 5) : undefined,
    notes: t.notes || '',
    idempotencyKey: t.idempotency_key || undefined,
    createdAt: t.created_at,
    updatedAt: t.updated_at || undefined
  };
}

const VALID_ACCOUNT_KEYS = new Set<FinancialAccountKey>(['cash', 'bank', 'digital_wallet', 'credit_card']);

function normalizeDebtDirection(val: unknown): DebtDirection {
  const raw = String(val || '').trim().toLowerCase();
  if (raw === 'receive' || raw === 'lent' || raw === 'receivable') {
    return 'receive';
  }
  return 'pay';
}

function normalizeDebtType(direction: DebtDirection, val: unknown): DebtType {
  const raw = String(val || '').trim().toLowerCase();
  if (raw === 'item_debt') return 'item_debt';
  if (direction === 'receive') {
    return raw === 'money_lent' ? 'money_lent' : 'receivable';
  }
  if (raw === 'cash_borrowed' || raw === 'credit_purchase' || raw === 'legacy') {
    return raw;
  }
  return 'legacy';
}

function normalizeDebtStatus(val: unknown): DebtStatus {
  const raw = String(val || '').trim().toLowerCase();
  if (raw === 'paid') return 'Paid';
  if (raw === 'partially paid' || raw === 'partial' || raw === 'partially_paid') {
    return 'Partially Paid';
  }
  return 'Pending';
}

function mapDebtRow(d: any): DebtRecord {
  const direction = normalizeDebtDirection(d.direction ?? d.type);
  const debtType = normalizeDebtType(direction, d.debt_type);
  const itemTitle =
    typeof d.item_title === 'string' && d.item_title.trim() ? d.item_title.trim() : undefined;
  const expenseCategory =
    typeof d.expense_category === 'string' && d.expense_category.trim()
      ? (d.expense_category.trim() as ExpenseCategory)
      : undefined;
  const originIncomeId =
    typeof d.origin_income_id === 'string' && d.origin_income_id.trim()
      ? d.origin_income_id.trim()
      : undefined;
  const originExpenseId =
    typeof d.origin_expense_id === 'string' && d.origin_expense_id.trim()
      ? d.origin_expense_id.trim()
      : undefined;
  return {
    id: String(d.id || '').trim(),
    personName: String(d.person_name || '').trim() || 'Unknown',
    direction,
    debtType,
    itemTitle,
    expenseCategory,
    originIncomeId,
    originExpenseId,
    originalAmount: Number(d.original_amount) || 0,
    date: d.debt_date ?? d.transaction_date ?? getTodayString(),
    dueDate: d.due_date || undefined,
    notes: d.notes || '',
    status: normalizeDebtStatus(d.status),
    isArchived: Boolean(d.is_archived || d.archived_at),
    archivedAt: d.archived_at || undefined,
    idempotencyKey:
      typeof d.idempotency_key === 'string' && d.idempotency_key.trim()
        ? d.idempotency_key.trim()
        : undefined,
    createdAt: d.created_at || getTodayString(),
    updatedAt: d.updated_at || undefined
  };
}

function mapDebtRepaymentRow(r: any): DebtRepayment {
  return {
    id: String(r.id || '').trim(),
    debtId: String(r.debt_id || '').trim(),
    amount: Number(r.amount) || 0,
    date: r.transaction_date ?? r.repayment_date ?? getTodayString(),
    paymentMethod: (r.payment_method || 'Cash') as PaymentMethod,
    notes: r.notes || '',
    linkedExpenseId:
      typeof r.linked_expense_id === 'string' && r.linked_expense_id.trim()
        ? r.linked_expense_id.trim()
        : undefined,
    linkedIncomeId:
      typeof r.linked_income_id === 'string' && r.linked_income_id.trim()
        ? r.linked_income_id.trim()
        : undefined,
    idempotencyKey:
      typeof r.idempotency_key === 'string' && r.idempotency_key.trim()
        ? r.idempotency_key.trim()
        : undefined,
    createdAt: r.created_at || getTodayString(),
    updatedAt: r.updated_at || undefined
  };
}

function mapAttendanceRow(a: any): AttendanceRecord {
  const status = fromDbAttendanceStatus(a.status);
  const addonSalaryParsed = Number(a.addon_salary);
  const overrideAmountParsed = Number(a.salary_override_amount);
  const { notes: cleanNotes } = deserializeAttendanceNotes(a.notes);
  const dayType = fromDbAttendanceDayType(status, a.day_type, a.notes);

  return {
    id: a.id,
    date: a.attendance_date,
    status,
    dayType,
    checkInTime: a.check_in ? String(a.check_in).slice(0, 5) : undefined,
    checkOutTime: a.check_out ? String(a.check_out).slice(0, 5) : undefined,
    breakDurationMinutes:
      a.break_minutes !== null && a.break_minutes !== undefined && a.break_minutes !== ''
        ? Number(a.break_minutes)
        : 0,
    calculatedHours:
      a.hours_worked !== null && a.hours_worked !== undefined && a.hours_worked !== ''
        ? Number(a.hours_worked)
        : 0,
    extraHours:
      a.extra_hours !== null && a.extra_hours !== undefined && a.extra_hours !== ''
        ? Number(a.extra_hours)
        : 0,
    dailyBaseSalary:
      a.daily_base_salary !== null && a.daily_base_salary !== undefined && a.daily_base_salary !== ''
        ? Number(a.daily_base_salary)
        : undefined,
    addonSalary:
      a.addon_salary !== null &&
      a.addon_salary !== undefined &&
      a.addon_salary !== '' &&
      Number.isFinite(addonSalaryParsed)
        ? addonSalaryParsed
        : 0,
    addonEnabled: typeof a.addon_enabled === 'boolean' ? a.addon_enabled : false,
    extraHourRate:
      a.extra_hour_rate !== null && a.extra_hour_rate !== undefined && a.extra_hour_rate !== ''
        ? Number(a.extra_hour_rate)
        : undefined,
    overtimeEnabled:
      typeof a.overtime_enabled === 'boolean'
        ? a.overtime_enabled
        : Number(a.extra_hour_rate) > 0,
    salaryOverrideEnabled:
      typeof a.salary_override_enabled === 'boolean' ? a.salary_override_enabled : false,
    salaryOverrideAmount:
      a.salary_override_amount !== null &&
      a.salary_override_amount !== undefined &&
      a.salary_override_amount !== '' &&
      Number.isFinite(overrideAmountParsed)
        ? overrideAmountParsed
        : undefined,
    dailyEarnedSalary:
      a.calculated_salary !== null && a.calculated_salary !== undefined && a.calculated_salary !== ''
        ? Number(a.calculated_salary)
        : undefined,
    notes: cleanNotes
  };
}

function mapSavingsGoalRow(g: any): SavingsGoal {
  return {
    id: g.id,
    name: g.name,
    targetAmount: Number(g.target_amount),
    currentAmount:
      g.current_balance !== null && g.current_balance !== undefined ? Number(g.current_balance) : 0,
    targetDate: g.target_date || undefined,
    description: g.notes || '',
    color: g.color || undefined,
    createdAt: g.created_at,
    updatedAt: g.updated_at || undefined
  };
}

function mapSavingsTxRow(tx: any): SavingsTransaction {
  const normalizedType = String(tx.transaction_type || 'deposit').trim().toLowerCase();
  return {
    id: tx.id,
    savingsGoalId: tx.savings_goal_id,
    amount: Number(tx.amount),
    type: (normalizedType === 'withdrawal' ? 'withdrawal' : 'deposit') as SavingsTransactionType,
    date: tx.transaction_date,
    sourceAccount: normalizeSavingsSourceAccount(tx.source_account),
    note: tx.notes || '',
    createdAt: tx.created_at
  };
}

function mapSalaryPayoutRow(p: any): SalaryPayout {
  return {
    id: p.id,
    periodStart: p.period_start,
    periodEnd: p.period_end,
    amountPaid:
      p.amount_paid !== null && p.amount_paid !== undefined ? Number(p.amount_paid) : 0,
    paidAt: p.paid_at ? utcTimestampToLocalDate(String(p.paid_at)) : getTodayString(),
    notes: p.notes || '',
    createdAt: p.created_at || undefined,
    updatedAt: p.updated_at || undefined
  };
}

export function extractCreatedGoalIds(rpcData: unknown): { goalId: string; savingsGoalId: string } {
  const raw = Array.isArray(rpcData) ? rpcData[0] : rpcData;
  if (!raw || typeof raw !== 'object') {
    throw new Error('Database RPC xos_create_goal_with_savings did not return created record IDs.');
  }

  const obj = raw as Record<string, any>;
  const rawGoalId =
    obj.goal_id ??
    obj.goalId ??
    obj.goal?.id ??
    (obj.savings_goal_id || obj.savingsGoalId || obj.savings_goal?.id || obj.savingsGoal?.id ? obj.id : undefined);
  const rawSavingsGoalId =
    obj.savings_goal_id ??
    obj.savingsGoalId ??
    obj.savings_goal?.id ??
    obj.savingsGoal?.id;

  const goalId = typeof rawGoalId === 'string' ? rawGoalId.trim() : '';
  const savingsGoalId = typeof rawSavingsGoalId === 'string' ? rawSavingsGoalId.trim() : '';

  if (!goalId || !savingsGoalId) {
    throw new Error('Database RPC xos_create_goal_with_savings must return both Goal ID and Savings Account ID.');
  }

  return { goalId, savingsGoalId };
}

function mapGoalRow(g: any): Goal {
  const status = fromDbGoalStatus(g.status);
  const priority = fromDbGoalPriority(g.priority);
  const parsedProgress = Number(g.progress_percentage);
  const progress =
    g.progress_percentage !== null &&
    g.progress_percentage !== undefined &&
    Number.isFinite(parsedProgress)
      ? Math.max(0, Math.min(100, parsedProgress))
      : status === 'Completed'
        ? 100
        : 0;
  const savingsGoalId = typeof g.savings_goal_id === 'string' ? g.savings_goal_id.trim() : '';
  const parsedTarget =
    g.target_amount !== null && g.target_amount !== undefined && Number.isFinite(Number(g.target_amount))
      ? Number(g.target_amount)
      : undefined;

  return {
    id: typeof g.id === 'string' ? g.id.trim() : g.id,
    title: g.title || 'Untitled Goal',
    description: g.description || '',
    category: g.category || 'Personal',
    targetAmount: parsedTarget,
    progressPercentage: progress,
    targetDate: g.target_date || undefined,
    priority,
    status,
    createdAt: g.created_at || getTodayString(),
    completedAt: g.completed_at || undefined,
    savingsGoalId
  };
}

function mapSalaryConfigRow(row: any, fallback: SalaryConfig): SalaryConfig {
  const dailyBase =
    row.daily_base_salary !== undefined &&
    row.daily_base_salary !== null &&
    row.daily_base_salary !== ''
      ? Number(row.daily_base_salary)
      : undefined;

  const resolvedDailyBase =
    dailyBase !== undefined && Number.isFinite(dailyBase) ? dailyBase : fallback.dailyBaseSalary;

  return {
    currency: (row.currency_code as CurrencyCode) || fallback.currency,
    dailyBaseSalary: resolvedDailyBase,
    isConfigured:
      typeof resolvedDailyBase === 'number' &&
      Number.isFinite(resolvedDailyBase) &&
      resolvedDailyBase >= 0
  };
}

function mergeWidgets(rawWidgets: unknown, fallback: DashboardWidgetConfig[]): DashboardWidgetConfig[] {
  if (!Array.isArray(rawWidgets) || rawWidgets.length === 0) {
    return fallback.map(w => ({ ...w }));
  }
  const byId = new Map<string, any>();
  rawWidgets.forEach(item => {
    if (item && typeof item === 'object' && typeof (item as any).id === 'string') {
      byId.set((item as any).id, item);
    }
  });
  return fallback.map(def => {
    const saved = byId.get(def.id);
    if (!saved) return { ...def };
    return {
      ...def,
      visible: typeof saved.visible === 'boolean' ? saved.visible : def.visible,
      order: typeof saved.order === 'number' ? saved.order : def.order
    };
  });
}

export const repository = {
  subscribe(callback: Listener): () => void {
    listeners.add(callback);
    return () => listeners.delete(callback);
  },

  onUserDataReset(callback: Listener): () => void {
    userDataResetListeners.add(callback);
    return () => userDataResetListeners.delete(callback);
  },

  setActiveUserId(userId: string | null) {
    if (activeUserId !== userId) {
      fetchSequence += 1;
      activeUserId = userId;
      hydratedUserId = null;
      isHydrating = false;
      lastSyncedAt = null;
      isServingOfflineCache = false;
      offlineCacheAvailable = false;
      inFlightFetchAll = null;
      resetDashboardPeriodState();
    }
  },

  getActiveUserId(): string | null {
    return activeUserId;
  },

  getHydrationState(): { isHydrating: boolean; hasHydrated: boolean; hydratedUserId: string | null } {
    const backendActive = isBackendActive();
    return {
      isHydrating,
      hasHydrated: !backendActive || (hydratedUserId !== null && hydratedUserId === activeUserId),
      hydratedUserId
    };
  },

  getOfflineCacheState(): {
    lastSyncedAt: string | null;
    isServingOfflineCache: boolean;
    hasCachedCore: boolean;
  } {
    return {
      lastSyncedAt,
      isServingOfflineCache,
      hasCachedCore: offlineCacheAvailable
    };
  },

  getFetchErrors(): FetchTableError[] {
    return getCachedFetchErrors();
  },

  getSchemaDiagnostics(): SchemaDiagnostics {
    return schemaDiagnosticsState;
  },

  isMissingSavingsSourceAccount(): boolean {
    return missingSavingsSourceAccountFlag;
  },

  getLiquidLedgerSnapshot() {
    return getLiquidSnapshot();
  },

  async refreshUserData(): Promise<FetchAllResult> {
    if (!isBackendActive() || !activeUserId) {
      return { partialErrors: [], stale: false };
    }
    return this.fetchAllUserData(activeUserId);
  },

  /**
   * Diagnostic backend integration status
   */
  getBackendStatus() {
    return isBackendActive() ? SUPABASE_BACKEND_STATUS : LOCAL_BACKEND_STATUS;
  },

  /**
   * Cross-browser data synchronization:
   * Restores all user records from Supabase tables for the authenticated user,
   * or serves user-scoped offline cache strictly read-only when offline.
   */
  async fetchAllUserData(userId: string): Promise<FetchAllResult> {
    if (!isBackendActive() || !userId) {
      return { partialErrors: [], stale: false };
    }

    if (
      inFlightFetchAll &&
      inFlightFetchAll.userId === userId &&
      inFlightFetchAll.seq === fetchSequence
    ) {
      return inFlightFetchAll.promise;
    }

    const client = getClient();
    activeUserId = userId;
    const mySeq = ++fetchSequence;
    isHydrating = true;

    if (connectivityManager.isOffline()) {
      const offlineFetch = (async (): Promise<FetchAllResult> => {
        try {
          const cached = await offlineCache.loadCoreData(userId);
          if (mySeq !== fetchSequence || activeUserId !== userId) {
            return { partialErrors: [], stale: true };
          }
          if (cached) {
            applyOfflineCoreSnapshot(userId, cached.data, cached.syncedAt);
            isHydrating = false;
            notifyListeners();
            return { partialErrors: [], stale: false, servedFromCache: true };
          }
          isServingOfflineCache = true;
          offlineCacheAvailable = hydratedUserId === userId;
          if (hydratedUserId !== userId) {
            memoryState.fetchErrors = [
              {
                table: 'offline_cache',
                message: 'You are currently offline and this workspace has not been synced yet.'
              }
            ];
          }
          isHydrating = false;
          notifyListeners();
          return {
            partialErrors: [...memoryState.fetchErrors],
            stale: false,
            servedFromCache: false
          };
        } finally {
          if (inFlightFetchAll?.seq === mySeq) {
            inFlightFetchAll = null;
          }
          if (mySeq === fetchSequence) {
            isHydrating = false;
          }
        }
      })();
      inFlightFetchAll = { userId, seq: mySeq, promise: offlineFetch };
      return offlineFetch;
    }

    const queryDefs = [
      {
        table: 'expenses',
        promise: fetchAllPaginatedRows(() =>
          client
            .from('expenses')
            .select('*')
            .eq('user_id', userId)
            .order('expense_date', { ascending: false })
            .order('id', { ascending: false })
        )
      },
      {
        table: 'incomes',
        promise: fetchAllPaginatedRows(() =>
          client
            .from('incomes')
            .select('*')
            .eq('user_id', userId)
            .order('income_date', { ascending: false })
            .order('id', { ascending: false })
        )
      },
      {
        table: 'attendance_records',
        promise: fetchAllPaginatedRows(() =>
          client
            .from('attendance_records')
            .select('*')
            .eq('user_id', userId)
            .order('attendance_date', { ascending: false })
            .order('id', { ascending: false })
        )
      },
      {
        table: 'savings_goals',
        promise: fetchAllPaginatedRows(() =>
          client
            .from('savings_goals')
            .select('*')
            .eq('user_id', userId)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
        )
      },
      {
        table: 'savings_transactions',
        promise: fetchAllPaginatedRows(() =>
          client
            .from('savings_transactions')
            .select('*')
            .eq('user_id', userId)
            .order('transaction_date', { ascending: false })
            .order('id', { ascending: false })
        )
      },
      {
        table: 'salary_payouts',
        promise: fetchAllPaginatedRows(() =>
          client
            .from('salary_payouts')
            .select('*')
            .eq('user_id', userId)
            .order('period_start', { ascending: false })
            .order('id', { ascending: false })
        )
      },
      {
        table: 'goals',
        promise: fetchAllPaginatedRows(() =>
          client
            .from('goals')
            .select('*')
            .eq('user_id', userId)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
        )
      },
      {
        table: 'user_settings',
        promise: client.from('user_settings').select('*').eq('user_id', userId).maybeSingle()
      },
      {
        table: 'profiles',
        promise: client.from('profiles').select('id, display_name, avatar_url, created_at, updated_at').eq('id', userId).maybeSingle()
      },
      {
        table: 'salary_configs',
        promise: client.from('salary_configs').select('id, user_id, daily_base_salary, addon_salary, addon_enabled, standard_hours, extra_hour_rate, overtime_enabled, currency_code, created_at, updated_at').eq('user_id', userId).maybeSingle()
      },
      {
        table: 'debts',
        promise: fetchAllPaginatedRows(() =>
          client
            .from('debts')
            .select('*')
            .eq('user_id', userId)
            .order('debt_date', { ascending: false })
            .order('id', { ascending: false })
        )
      },
      {
        table: 'debt_repayments',
        promise: fetchAllPaginatedRows(() =>
          client
            .from('debt_repayments')
            .select('*')
            .eq('user_id', userId)
            .order('transaction_date', { ascending: false })
            .order('id', { ascending: false })
        )
      },
      {
        table: 'account_transfers',
        promise: fetchAllPaginatedRows(() =>
          client
            .from('account_transfers')
            .select('*')
            .eq('user_id', userId)
            .order('transfer_date', { ascending: false })
            .order('id', { ascending: false })
        )
      }
    ] as const;

    const runFetch = (async (): Promise<FetchAllResult> => {
      try {
        const settled = await Promise.allSettled(queryDefs.map(q => q.promise));

    // Discard stale responses if another user switched in or user signed out while fetching
    if (mySeq !== fetchSequence || activeUserId !== userId) {
      return { partialErrors: [], stale: true };
    }

    const partialErrors: FetchTableError[] = [];
    let networkFailureCount = 0;
    let succeededCount = 0;

    const readResult = (index: number): { ok: boolean; data: any } => {
      const table = queryDefs[index].table;
      const res = settled[index];
      if (res.status === 'rejected') {
        if (isLikelyNetworkFailureError(res.reason)) {
          networkFailureCount += 1;
        }
        partialErrors.push({
          table,
          message: sanitizeDatabaseErrorMessage(res.reason, 'Request failed')
        });
        return { ok: false, data: null };
      }
      if (res.value.error) {
        if (isLikelyNetworkFailureError(res.value.error)) {
          networkFailureCount += 1;
        }
        partialErrors.push({
          table,
          message: sanitizeDatabaseErrorMessage(res.value.error, 'Database query error')
        });
        return { ok: false, data: null };
      }
      succeededCount += 1;
      return { ok: true, data: res.value.data };
    };

    const expensesRes = readResult(0);
    if (expensesRes.ok && Array.isArray(expensesRes.data)) {
      memoryState.expenses = expensesRes.data.map(mapExpenseRow);
    }

    const incomesRes = readResult(1);
    if (incomesRes.ok && Array.isArray(incomesRes.data)) {
      if (incomesRes.data.length > 0) {
        const hasPmKey = incomesRes.data.some(
          row => row && typeof row === 'object' && Object.prototype.hasOwnProperty.call(row, 'payment_method')
        );
        updateSchemaDiagnostics({ missingIncomePaymentMethod: !hasPmKey });
      }
      memoryState.incomes = incomesRes.data.map(mapIncomeRow);
    }

    const attendanceRes = readResult(2);
    if (attendanceRes.ok && Array.isArray(attendanceRes.data)) {
      memoryState.attendance = attendanceRes.data.map(mapAttendanceRow);
    }

    const savingsGoalsRes = readResult(3);
    const savingsTxRes = readResult(4);
    const salaryPayoutsRes = readResult(5);
    if (salaryPayoutsRes.ok && Array.isArray(salaryPayoutsRes.data)) {
      memoryState.salaryPayouts = salaryPayoutsRes.data.map(mapSalaryPayoutRow);
    }

    const goalsRes = readResult(6);

    const hardArchivedSavingsGoalIds = new Set<string>();
    const cancelledGoalSavingsIds = new Set<string>();
    if (goalsRes.ok && Array.isArray(goalsRes.data)) {
      for (const rawGoal of goalsRes.data) {
        const sgId =
          rawGoal && typeof rawGoal.savings_goal_id === 'string'
            ? rawGoal.savings_goal_id.trim()
            : '';
        if (!sgId) continue;
        const rawStatus = String(rawGoal.status || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
        if (
          (rawGoal.archived_at !== null && rawGoal.archived_at !== undefined && rawGoal.archived_at !== '') ||
          rawGoal.is_archived === true ||
          rawStatus === 'archived'
        ) {
          hardArchivedSavingsGoalIds.add(sgId);
        } else if (rawStatus === 'cancelled') {
          cancelledGoalSavingsIds.add(sgId);
        }
      }
    }
    if (savingsGoalsRes.ok && Array.isArray(savingsGoalsRes.data)) {
      for (const rawSg of savingsGoalsRes.data) {
        if (isDbRowArchived(rawSg) && typeof rawSg.id === 'string' && rawSg.id.trim()) {
          hardArchivedSavingsGoalIds.add(rawSg.id.trim());
        }
      }
    }

    if (savingsGoalsRes.ok && Array.isArray(savingsGoalsRes.data)) {
      const seenSgIds = new Set<string>();
      const mappedSavings: SavingsGoal[] = [];
      for (const rawSg of savingsGoalsRes.data) {
        if (!rawSg || isDbRowArchived(rawSg)) continue;
        const sgId = typeof rawSg.id === 'string' ? rawSg.id.trim() : '';
        if (!sgId || hardArchivedSavingsGoalIds.has(sgId) || seenSgIds.has(sgId)) continue;
        seenSgIds.add(sgId);
        const mappedSg = mapSavingsGoalRow(rawSg);
        if (cancelledGoalSavingsIds.has(sgId)) {
          mappedSg.isArchived = true;
        }
        mappedSavings.push(mappedSg);
      }
      memoryState.savingsGoals = mappedSavings;
    }

    if (savingsTxRes.ok && Array.isArray(savingsTxRes.data)) {
      if (savingsTxRes.data.length > 0) {
        const hasSourceCol = savingsTxRes.data.some(
          row => row && typeof row === 'object' && Object.prototype.hasOwnProperty.call(row, 'source_account')
        );
        missingSavingsSourceAccountFlag = !hasSourceCol;
      }
      const seenTxIds = new Set<string>();
      const mappedTxs: SavingsTransaction[] = [];
      for (const rawTx of savingsTxRes.data) {
        if (!rawTx || isDbRowArchived(rawTx)) continue;
        const txId = typeof rawTx.id === 'string' ? rawTx.id.trim() : '';
        if (!txId || seenTxIds.has(txId)) continue;
        seenTxIds.add(txId);
        mappedTxs.push(mapSavingsTxRow(rawTx));
      }
      memoryState.savingsTransactions = mappedTxs;
    }

    if (goalsRes.ok && Array.isArray(goalsRes.data)) {
      const seenGoalIds = new Set<string>();
      const mappedGoals: Goal[] = [];
      for (const rawGoal of goalsRes.data) {
        if (!rawGoal || isDbRowArchived(rawGoal)) continue;
        const gId = typeof rawGoal.id === 'string' ? rawGoal.id.trim() : '';
        if (!gId || seenGoalIds.has(gId)) continue;
        seenGoalIds.add(gId);
        try {
          mappedGoals.push(mapGoalRow(rawGoal));
        } catch (err) {
          partialErrors.push({
            table: 'goals',
            message: sanitizeDatabaseErrorMessage(err, 'Skipped invalid goal record')
          });
        }
      }
      memoryState.goals = mappedGoals;
    }

    const settingsRes = readResult(7);
    const profileRes = readResult(8);
    const salaryConfigRes = readResult(9);
    const debtsRes = readResult(10);
    const debtRepaymentsRes = readResult(11);

    if (debtsRes.ok && Array.isArray(debtsRes.data)) {
      memoryState.debts = debtsRes.data.map(mapDebtRow);
    }
    if (debtRepaymentsRes.ok && Array.isArray(debtRepaymentsRes.data)) {
      memoryState.debtRepayments = debtRepaymentsRes.data.map(mapDebtRepaymentRow);
    }

    const accountTransfersSettled = settled[12];
    if (accountTransfersSettled) {
      if (accountTransfersSettled.status === 'fulfilled' && !accountTransfersSettled.value.error) {
        succeededCount += 1;
        updateSchemaDiagnostics({ missingAccountTransfers: false });
        if (Array.isArray(accountTransfersSettled.value.data)) {
          memoryState.accountTransfers = accountTransfersSettled.value.data.map(mapAccountTransferRow);
        }
      } else {
        const err =
          accountTransfersSettled.status === 'rejected'
            ? accountTransfersSettled.reason
            : accountTransfersSettled.value.error;
        if (isMissingRelationError(err, 'account_transfers')) {
          // Graceful backward compatibility before 20261222 migration is applied on live DB.
          updateSchemaDiagnostics({ missingAccountTransfers: true });
          memoryState.accountTransfers = [];
        } else {
          if (isLikelyNetworkFailureError(err)) {
            networkFailureCount += 1;
          }
          partialErrors.push({
            table: 'account_transfers',
            message: sanitizeDatabaseErrorMessage(err, 'Database query error')
          });
        }
      }
    }

    const defaultSettings = createDefaultSettings();

    // Currency precedence: user_settings.currency_code -> salary_configs.currency_code -> 'INR'
    const savedSettingsCurrency = settingsRes.ok ? settingsRes.data?.currency_code : undefined;
    const savedSalaryCurrency = salaryConfigRes.ok ? salaryConfigRes.data?.currency_code : undefined;
    const resolvedCurrency = (savedSettingsCurrency || savedSalaryCurrency || 'INR') as CurrencyCode;

    let nextSettings: UserSettings = {
      ...defaultSettings,
      profile: {
        ...defaultSettings.profile,
        email: memoryState.settings.profile.email || ''
      },
      salaryConfig: {
        ...defaultSettings.salaryConfig,
        currency: resolvedCurrency
      },
      widgets: defaultSettings.widgets.map(w => ({ ...w })),
      customExpenseCategories: [...defaultSettings.customExpenseCategories],
      customIncomeSources: [...defaultSettings.customIncomeSources]
    };

    if (settingsRes.ok) {
      const sData = settingsRes.data;
      if (sData) {
        nextSettings = {
          ...nextSettings,
          currency: resolvedCurrency,
          dateFormat: (sData.date_format as DateFormat) || defaultSettings.dateFormat,
          weekStartDay: fromDbWeekStartDay(sData.week_starts_on, defaultSettings.weekStartDay),
          customExpenseCategories:
            Array.isArray(sData.expense_categories) && sData.expense_categories.length > 0
              ? sData.expense_categories
              : [...defaultSettings.customExpenseCategories],
          customIncomeSources:
            Array.isArray(sData.income_sources) && sData.income_sources.length > 0
              ? sData.income_sources
              : [...defaultSettings.customIncomeSources],
          widgets: mergeWidgets(sData.dashboard_widgets, defaultSettings.widgets)
        };
      } else {
        nextSettings = {
          ...nextSettings,
          currency: resolvedCurrency
        };
      }
    } else {
      // Query failed: preserve previously hydrated regional preferences
      nextSettings = {
        ...nextSettings,
        currency: memoryState.settings.currency,
        dateFormat: memoryState.settings.dateFormat,
        weekStartDay: memoryState.settings.weekStartDay,
        customExpenseCategories: [...memoryState.settings.customExpenseCategories],
        customIncomeSources: [...memoryState.settings.customIncomeSources],
        widgets: memoryState.settings.widgets.map(w => ({ ...w }))
      };
    }

    if (profileRes.ok) {
      if (profileRes.data) {
        nextSettings = {
          ...nextSettings,
          profile: {
            ...nextSettings.profile,
            name: profileRes.data.display_name ?? defaultSettings.profile.name,
            avatarUrl: isSafeExternalUrl(profileRes.data.avatar_url)
          }
        };
      }
    } else {
      nextSettings = {
        ...nextSettings,
        profile: { ...memoryState.settings.profile }
      };
    }

    if (salaryConfigRes.ok) {
      if (salaryConfigRes.data) {
        nextSettings = {
          ...nextSettings,
          salaryConfig: mapSalaryConfigRow(salaryConfigRes.data, {
            ...defaultSettings.salaryConfig,
            currency: resolvedCurrency
          })
        };
      } else {
        nextSettings = {
          ...nextSettings,
          salaryConfig: {
            ...defaultSettings.salaryConfig,
            currency: resolvedCurrency
          }
        };
      }
    } else {
      nextSettings = {
        ...nextSettings,
        salaryConfig: {
          ...memoryState.settings.salaryConfig,
          ...(settingsRes.ok ? { currency: resolvedCurrency } : {})
        }
      };
    }

    const allNetworkFailed =
      succeededCount === 0 && (connectivityManager.isOffline() || networkFailureCount > 0);

    if (allNetworkFailed) {
      connectivityManager.reportNetworkFailure();
      const cached = await offlineCache.loadCoreData(userId);
      if (mySeq !== fetchSequence || activeUserId !== userId) {
        return { partialErrors: [], stale: true };
      }
      if (cached) {
        applyOfflineCoreSnapshot(userId, cached.data, cached.syncedAt);
        isHydrating = false;
        notifyListeners();
        return { partialErrors: [], stale: false, servedFromCache: true };
      }
      memoryState.fetchErrors = partialErrors;
      isHydrating = false;
      notifyListeners();
      return { partialErrors, stale: false };
    }

    if (succeededCount > 0 && networkFailureCount === 0) {
      connectivityManager.reportNetworkSuccess();
    }

    memoryState.settings = nextSettings;
    memoryState.fetchErrors = partialErrors;
    hydratedUserId = userId;
    isHydrating = false;
    isServingOfflineCache = false;
    if (partialErrors.length > 0 && import.meta.env?.DEV) {
      console.warn('Partial errors during fetchAllUserData:', partialErrors.map(e => e.table));
    }

    if (succeededCount > 0) {
      markCoreRefsSynced();
      const savedAt = await offlineCache.saveCoreData(userId, buildCurrentCoreSnapshot());
      if (savedAt && mySeq === fetchSequence && activeUserId === userId) {
        lastSyncedAt = savedAt;
        offlineCacheAvailable = true;
      }
    }

    if (
      (expensesRes.ok || incomesRes.ok) &&
      (dashboardPeriodState.data !== null || dashboardPeriodCache.size > 0 || dashboardPeriodState.error !== null)
    ) {
      invalidateDashboardPeriodCache(true);
    }

    notifyListeners();
    return { partialErrors, stale: false };
      } finally {
        if (inFlightFetchAll?.seq === mySeq) {
          inFlightFetchAll = null;
        }
        if (mySeq === fetchSequence) {
          isHydrating = false;
        }
      }
    })();

    inFlightFetchAll = { userId, seq: mySeq, promise: runFetch };
    return runFetch;
  },

  getDashboardPeriodState(): DashboardPeriodState {
    return dashboardPeriodState;
  },

  invalidateDashboardPeriodCache(): void {
    invalidateDashboardPeriodCache(true);
    notifyListeners();
  },

  /**
   * Dedicated Dashboard period query path:
   * Fetches only expenses and incomes within the validated inclusive date range
   * for the authenticated Supabase session user without modifying global full-history state.
   */
  async fetchDashboardPeriodData(
    filter: DateRangeFilter,
    options?: DashboardPeriodFetchOptions
  ): Promise<DashboardPeriodFetchResult> {
    const forceRefresh = Boolean(options?.forceRefresh);
    const now = options?.now ?? new Date();
    const utcOffsetMinutes = options?.utcOffsetMinutes;

    if (!isBackendActive()) {
      const bounds = resolveDashboardQueryBounds(filter, undefined, now, utcOffsetMinutes, {
        requireAccountCreationDateForCustom: false
      });
      if (!bounds.valid) {
        dashboardPeriodState = {
          ...dashboardPeriodState,
          loading: false,
          error: bounds.error
        };
        notifyListeners();
        throw new Error(bounds.error);
      }

      const periodExpenses = deduplicateById(
        memoryState.expenses.filter(
          e => Boolean(e.date) && e.date >= bounds.startDate && e.date <= bounds.endDate
        )
      );
      const periodIncomes = deduplicateById(
        memoryState.incomes.filter(
          i => Boolean(i.date) && i.date >= bounds.startDate && i.date <= bounds.endDate
        )
      );

      const periodData: DashboardPeriodData = {
        preset: bounds.preset,
        startDate: bounds.startDate,
        endDate: bounds.endDate,
        expenses: periodExpenses,
        incomes: periodIncomes,
        userId: activeUserId || 'local',
        fetchedAt: Date.now()
      };

      const queryKey = `local:${bounds.preset}:${bounds.startDate}:${bounds.endDate}:r${dashboardPeriodState.revision}`;
      dashboardPeriodState = {
        ...dashboardPeriodState,
        loading: false,
        error: null,
        data: periodData,
        lastQueryKey: queryKey
      };
      notifyListeners();
      return { data: periodData, stale: false };
    }

    const client = getClient();
    const initialOffline = connectivityManager.isOffline();
    let offlineFallbackTriggered = initialOffline;
    let sessionUser: { id: string; created_at?: string | null } | null = null;

    if (initialOffline) {
      const cachedOfflineSession = readValidatedOfflineAuthSession();
      const offlineUserId = activeUserId || cachedOfflineSession?.user?.id || null;
      if (offlineUserId) {
        sessionUser = {
          id: offlineUserId,
          created_at: cachedOfflineSession?.user?.created_at ?? null
        };
      } else {
        try {
          const { data: sessionData } = await client.auth.getSession();
          sessionUser = sessionData?.session?.user || null;
        } catch {
          sessionUser = null;
        }
      }
    } else {
      try {
        const { data: sessionData, error: sessionError } = await client.auth.getSession();

        if (sessionError) {
          if (
            !isNonRetryableAuthServerError(sessionError) &&
            isLikelyNetworkFailureError(sessionError)
          ) {
            connectivityManager.reportNetworkFailure();
            offlineFallbackTriggered = true;
            const cachedOfflineSession = readValidatedOfflineAuthSession();
            const fallbackId = activeUserId || cachedOfflineSession?.user?.id || null;
            sessionUser = fallbackId
              ? { id: fallbackId, created_at: cachedOfflineSession?.user?.created_at ?? null }
              : null;
          } else {
            const msg = sanitizeDatabaseErrorMessage(sessionError, 'Could not verify authentication session.');
            dashboardPeriodState = {
              ...dashboardPeriodState,
              loading: false,
              error: msg,
              data: null
            };
            notifyListeners();
            throw new Error(msg);
          }
        } else {
          sessionUser = sessionData?.session?.user || null;
          if (!sessionUser && connectivityManager.isOffline()) {
            offlineFallbackTriggered = true;
            const cachedOfflineSession = readValidatedOfflineAuthSession();
            const fallbackId = activeUserId || cachedOfflineSession?.user?.id || null;
            sessionUser = fallbackId
              ? { id: fallbackId, created_at: cachedOfflineSession?.user?.created_at ?? null }
              : null;
          }
        }
      } catch (sessionErr) {
        if (!isNonRetryableAuthServerError(sessionErr) && isLikelyNetworkFailureError(sessionErr)) {
          connectivityManager.reportNetworkFailure();
          offlineFallbackTriggered = true;
          const cachedOfflineSession = readValidatedOfflineAuthSession();
          const fallbackId = activeUserId || cachedOfflineSession?.user?.id || null;
          sessionUser = fallbackId
            ? { id: fallbackId, created_at: cachedOfflineSession?.user?.created_at ?? null }
            : null;
        } else {
          throw sessionErr;
        }
      }
    }

    if (!sessionUser || !sessionUser.id) {
      const msg = 'Your session has expired. Please sign in again.';
      dashboardPeriodState = {
        ...dashboardPeriodState,
        loading: false,
        error: msg,
        data: null
      };
      notifyListeners();
      throw new Error(msg);
    }

    if (activeUserId !== null && sessionUser.id !== activeUserId) {
      const msg = 'Active user session changed. Please reload before querying dashboard data.';
      dashboardPeriodState = {
        ...dashboardPeriodState,
        loading: false,
        error: msg,
        data: null
      };
      notifyListeners();
      throw new Error(msg);
    }

    const offlineNow = initialOffline || offlineFallbackTriggered || connectivityManager.isOffline();
    const expectedUserId = sessionUser.id;
    const trustedCreatedAt = sessionUser.created_at ?? null;
    const bounds = resolveDashboardQueryBounds(filter, trustedCreatedAt, now, utcOffsetMinutes, {
      requireAccountCreationDateForCustom: !offlineNow
    });

    if (!bounds.valid) {
      dashboardPeriodState = {
        ...dashboardPeriodState,
        loading: false,
        error: bounds.error
      };
      notifyListeners();
      throw new Error(bounds.error);
    }

    const currentRevision = dashboardPeriodState.revision;
    const cacheKey = `dashboard:period:${expectedUserId}:${bounds.preset}:${bounds.startDate}:${bounds.endDate}:r${currentRevision}`;

    if (!forceRefresh || offlineNow) {
      const cached = dashboardPeriodCache.get(cacheKey);
      if (cached && (offlineNow || Date.now() - cached.timestamp < cached.ttl)) {
        dashboardPeriodState = {
          ...dashboardPeriodState,
          loading: false,
          error: null,
          data: cached.data,
          lastQueryKey: cacheKey
        };
        notifyListeners();
        return { data: cached.data, stale: false };
      }

      if (
        !offlineNow &&
        inFlightDashboardFetch &&
        inFlightDashboardFetch.userId === expectedUserId &&
        inFlightDashboardFetch.queryKey === cacheKey
      ) {
        return inFlightDashboardFetch.promise;
      }
    }

    if (offlineNow) {
      const cachedEntry = await offlineCache.loadDashboardPeriod(
        expectedUserId,
        bounds.preset,
        bounds.startDate,
        bounds.endDate
      );
      if (cachedEntry) {
        const periodData: DashboardPeriodData = {
          preset: cachedEntry.preset,
          startDate: cachedEntry.startDate,
          endDate: cachedEntry.endDate,
          expenses: cachedEntry.expenses,
          incomes: cachedEntry.incomes,
          userId: expectedUserId,
          fetchedAt: cachedEntry.fetchedAt
        };
        dashboardPeriodCache.set(cacheKey, {
          data: periodData,
          timestamp: cachedEntry.fetchedAt,
          ttl: DASHBOARD_PERIOD_CACHE_TTL_MS
        });
        dashboardPeriodState = {
          ...dashboardPeriodState,
          loading: false,
          error: null,
          data: periodData,
          lastQueryKey: cacheKey
        };
        notifyListeners();
        return { data: periodData, stale: false };
      }

      const offlineMsg = 'This date range is not available offline yet. Reconnect to load it.';
      dashboardPeriodState = {
        ...dashboardPeriodState,
        loading: false,
        error: offlineMsg,
        data: null
      };
      notifyListeners();
      throw new OfflineUncachedError(offlineMsg);
    }

    if (dashboardAbortController) {
      dashboardAbortController.abort();
      dashboardAbortController = null;
    }

    const controller = new AbortController();
    dashboardAbortController = controller;
    const mySeq = ++dashboardFetchSeq;

    dashboardPeriodState = {
      ...dashboardPeriodState,
      loading: true,
      error: null
    };
    notifyListeners();

    const isStale = () =>
      mySeq !== dashboardFetchSeq ||
      currentRevision !== dashboardPeriodState.revision ||
      controller.signal.aborted ||
      (activeUserId !== null && activeUserId !== expectedUserId);

    const runPeriodQuery = (async (): Promise<DashboardPeriodFetchResult> => {
      try {
        const buildExpensesQuery = (cols: string) => {
          let q: any = client
            .from('expenses')
            .select(cols)
            .eq('user_id', expectedUserId)
            .gte('expense_date', bounds.startDate)
            .lte('expense_date', bounds.endDate)
            .order('expense_date', { ascending: false })
            .order('id', { ascending: false });
          if (typeof q.abortSignal === 'function') {
            q = q.abortSignal(controller.signal);
          }
          return q;
        };

        const buildIncomesQuery = (cols: string) => {
          let q: any = client
            .from('incomes')
            .select(cols)
            .eq('user_id', expectedUserId)
            .gte('income_date', bounds.startDate)
            .lte('income_date', bounds.endDate)
            .order('income_date', { ascending: false })
            .order('id', { ascending: false });
          if (typeof q.abortSignal === 'function') {
            q = q.abortSignal(controller.signal);
          }
          return q;
        };

        let [expensesRes, incomesRes] = await Promise.all([
          fetchAllPaginatedRows(() => buildExpensesQuery(EXPENSE_DASHBOARD_COLUMNS)),
          fetchAllPaginatedRows(() => buildIncomesQuery(INCOME_DASHBOARD_COLUMNS))
        ]);

        if (isStale()) {
          return { data: null, stale: true };
        }

        // Graceful fallback if debt_origin_id or payment_method migrations are not yet applied on backend DB
        const expMissingOriginCol = isMissingColumnError(expensesRes?.error, 'debt_origin_id');
        const incMissingOriginCol = isMissingColumnError(incomesRes?.error, 'debt_origin_id');
        const incMissingPmCol = isMissingColumnError(incomesRes?.error, 'payment_method');
        if (incMissingPmCol) {
          updateSchemaDiagnostics({ missingIncomePaymentMethod: true });
        }
        if (expMissingOriginCol || incMissingOriginCol || incMissingPmCol) {
          const incFallbackCols = incMissingOriginCol
            ? INCOME_DASHBOARD_LEGACY_COLUMNS
            : INCOME_DASHBOARD_NO_PM_COLUMNS;
          const [expRetry, incRetry] = await Promise.all([
            expMissingOriginCol
              ? fetchAllPaginatedRows(() => buildExpensesQuery(EXPENSE_DASHBOARD_LEGACY_COLUMNS))
              : Promise.resolve(expensesRes),
            incMissingOriginCol || incMissingPmCol
              ? fetchAllPaginatedRows(() => buildIncomesQuery(incFallbackCols))
              : Promise.resolve(incomesRes)
          ]);
          expensesRes = expRetry;
          incomesRes = incRetry;

          if (isStale()) {
            return { data: null, stale: true };
          }
        }

        if (expensesRes?.error) {
          if (isLikelyNetworkFailureError(expensesRes.error)) {
            connectivityManager.reportNetworkFailure();
          }
          throw new Error(
            sanitizeDatabaseErrorMessage(expensesRes.error, 'Database error: Could not load dashboard expenses.')
          );
        }
        if (incomesRes?.error) {
          if (isLikelyNetworkFailureError(incomesRes.error)) {
            connectivityManager.reportNetworkFailure();
          }
          throw new Error(
            sanitizeDatabaseErrorMessage(incomesRes.error, 'Database error: Could not load dashboard income.')
          );
        }

        connectivityManager.reportNetworkSuccess();

        const rawExpenses: any[] = Array.isArray(expensesRes?.data) ? expensesRes.data : [];
        const rawIncomes: any[] = Array.isArray(incomesRes?.data) ? incomesRes.data : [];

        const mappedExpenses: Expense[] = deduplicateById<Expense>(
          rawExpenses.map(row => mapExpenseRow(row))
        );
        const mappedIncomes: Income[] = deduplicateById<Income>(
          rawIncomes.map(row => mapIncomeRow(row))
        );

        const periodData: DashboardPeriodData = {
          preset: bounds.preset,
          startDate: bounds.startDate,
          endDate: bounds.endDate,
          expenses: mappedExpenses,
          incomes: mappedIncomes,
          userId: expectedUserId,
          fetchedAt: Date.now()
        };

        dashboardPeriodCache.set(cacheKey, {
          data: periodData,
          timestamp: Date.now(),
          ttl: DASHBOARD_PERIOD_CACHE_TTL_MS
        });

        void offlineCache.saveDashboardPeriod(expectedUserId, {
          preset: bounds.preset,
          startDate: bounds.startDate,
          endDate: bounds.endDate,
          expenses: mappedExpenses,
          incomes: mappedIncomes,
          fetchedAt: periodData.fetchedAt
        });

        dashboardPeriodState = {
          ...dashboardPeriodState,
          loading: false,
          error: null,
          data: periodData,
          lastQueryKey: cacheKey
        };
        notifyListeners();
        return { data: periodData, stale: false };
      } catch (err) {
        const superseded =
          mySeq !== dashboardFetchSeq ||
          currentRevision !== dashboardPeriodState.revision ||
          (activeUserId !== null && activeUserId !== expectedUserId);
        if (superseded) {
          return { data: null, stale: true };
        }
        if (isLikelyNetworkFailureError(err)) {
          connectivityManager.reportNetworkFailure();
          const cachedEntry = await offlineCache.loadDashboardPeriod(
            expectedUserId,
            bounds.preset,
            bounds.startDate,
            bounds.endDate
          );
          if (cachedEntry && !isStale()) {
            const periodData: DashboardPeriodData = {
              preset: cachedEntry.preset,
              startDate: cachedEntry.startDate,
              endDate: cachedEntry.endDate,
              expenses: cachedEntry.expenses,
              incomes: cachedEntry.incomes,
              userId: expectedUserId,
              fetchedAt: cachedEntry.fetchedAt
            };
            dashboardPeriodState = {
              ...dashboardPeriodState,
              loading: false,
              error: null,
              data: periodData,
              lastQueryKey: cacheKey
            };
            notifyListeners();
            return { data: periodData, stale: false };
          }
        }
        if (controller.signal.aborted || classifyFetchError(err) === 'abort') {
          dashboardPeriodState = {
            ...dashboardPeriodState,
            loading: false
          };
          notifyListeners();
          return { data: null, stale: true };
        }
        const safeMessage = sanitizeDatabaseErrorMessage(err, 'Unable to load dashboard period data.');
        dashboardPeriodState = {
          ...dashboardPeriodState,
          loading: false,
          error: safeMessage
        };
        notifyListeners();
        throw new Error(safeMessage);
      } finally {
        if (inFlightDashboardFetch?.seq === mySeq) {
          inFlightDashboardFetch = null;
        }
        if (dashboardAbortController === controller) {
          dashboardAbortController = null;
        }
      }
    })();

    inFlightDashboardFetch = {
      userId: expectedUserId,
      queryKey: cacheKey,
      seq: mySeq,
      promise: runPeriodQuery
    };

    return runPeriodQuery;
  },

  /**
   * Reset local state on user sign out / user switch
   */
  clearUserData() {
    fetchSequence += 1;
    activeUserId = null;
    hydratedUserId = null;
    isHydrating = false;
    lastSyncedAt = null;
    isServingOfflineCache = false;
    offlineCacheAvailable = false;
    inFlightFetchAll = null;
    resetDashboardPeriodState();
    memoryState.expenses = [];
    memoryState.incomes = [];
    memoryState.attendance = [];
    memoryState.savingsGoals = [];
    memoryState.savingsTransactions = [];
    memoryState.salaryPayouts = [];
    memoryState.goals = [];
    memoryState.debts = [];
    memoryState.debtRepayments = [];
    memoryState.fetchErrors = [];
    debtLockChains.clear();
    memoryState.settings = createDefaultSettings();
    notifyUserDataResetListeners();
    notifyListeners();
  },

  // USER SETTINGS
  getSettings(): UserSettings {
    if (cachedSettingsSource !== memoryState.settings || !cachedSettingsSnapshot) {
      cachedSettingsSource = memoryState.settings;
      cachedSettingsSnapshot = {
        ...memoryState.settings,
        profile: {
          ...memoryState.settings.profile
        },
        salaryConfig: {
          ...memoryState.settings.salaryConfig
        },
        widgets: memoryState.settings.widgets.map(w => ({ ...w })),
        customExpenseCategories: [...memoryState.settings.customExpenseCategories],
        customIncomeSources: [...memoryState.settings.customIncomeSources]
      };
    }
    return cachedSettingsSnapshot;
  },

  saveSettings(settings: UserSettings) {
    memoryState.settings = {
      ...createDefaultSettings(),
      ...settings,
      profile: {
        ...DEFAULT_USER_SETTINGS.profile,
        ...(settings.profile || {})
      },
      salaryConfig: {
        ...DEFAULT_USER_SETTINGS.salaryConfig,
        ...(settings.salaryConfig || {})
      }
    };
    syncOnlineCoreCacheIfReady();
    notifyListeners();
  },

  async persistSettingsBundle(bundle: SettingsBundleInput): Promise<void> {
    const isUnconfiguredSalary =
      bundle.salaryConfig.isConfigured === false &&
      bundle.salaryConfig.dailyBaseSalary === undefined;

    if (!isUnconfiguredSalary) {
      if (
        typeof bundle.salaryConfig.dailyBaseSalary !== 'number' ||
        !Number.isFinite(bundle.salaryConfig.dailyBaseSalary) ||
        bundle.salaryConfig.dailyBaseSalary < 0
      ) {
        throw new Error('Daily salary is required and cannot be negative.');
      }
    }

    const ctx = await requirePersistenceContext();
    const resolvedCurrency = bundle.currency || memoryState.settings.currency || 'INR';
    const dbWeekStartsOn = toDbWeekStartDay(bundle.weekStartDay);
    const normalizedCategories = bundle.customExpenseCategories
      .map(c => c.trim())
      .filter(Boolean);
    const normalizedSources = bundle.customIncomeSources
      .map(s => s.trim())
      .filter(Boolean);

    const normalizedSalaryConfig: SalaryConfig = isUnconfiguredSalary
      ? {
          ...DEFAULT_USER_SETTINGS.salaryConfig,
          currency: resolvedCurrency,
          isConfigured: false
        }
      : {
          dailyBaseSalary: Number(bundle.salaryConfig.dailyBaseSalary!.toFixed(2)),
          isConfigured: true,
          currency: resolvedCurrency
        };

    if (ctx.mode === 'supabase') {
      const now = new Date().toISOString();
      const succeededSections: SettingsBundleSection[] = [];
      const failedSections: Array<{ section: SettingsBundleSection; label: string; message: string }> = [];

      let nextSettings = {
        ...memoryState.settings,
        profile: { ...memoryState.settings.profile },
        salaryConfig: { ...memoryState.settings.salaryConfig }
      };

      // 1. Update public.user_settings
      try {
        const { data: settingsData, error: settingsError } = await ctx.client
          .from('user_settings')
          .upsert(
            {
              user_id: ctx.user.id,
              currency_code: resolvedCurrency,
              date_format: bundle.dateFormat,
              week_starts_on: dbWeekStartsOn,
              expense_categories: normalizedCategories,
              income_sources: normalizedSources,
              dashboard_widgets: bundle.widgets,
              updated_at: now
            },
            { onConflict: 'user_id' }
          )
          .select()
          .single();

        if (settingsError || !settingsData) {
          failedSections.push({
            section: 'user_settings',
            label: 'Regional & Category Preferences',
            message: sanitizeDatabaseErrorMessage(settingsError, 'Could not save user settings')
          });
        } else {
          succeededSections.push('user_settings');
          nextSettings = {
            ...nextSettings,
            currency: (settingsData.currency_code as CurrencyCode) || resolvedCurrency,
            dateFormat: (settingsData.date_format as DateFormat) || bundle.dateFormat,
            weekStartDay: fromDbWeekStartDay(settingsData.week_starts_on, bundle.weekStartDay),
            customExpenseCategories: Array.isArray(settingsData.expense_categories)
              ? settingsData.expense_categories
              : normalizedCategories,
            customIncomeSources: Array.isArray(settingsData.income_sources)
              ? settingsData.income_sources
              : normalizedSources,
            widgets: mergeWidgets(settingsData.dashboard_widgets, bundle.widgets)
          };
        }
      } catch (err) {
        failedSections.push({
          section: 'user_settings',
          label: 'Regional & Category Preferences',
          message: sanitizeDatabaseErrorMessage(err, 'Unexpected error saving user settings')
        });
      }

      // 2. Update public.salary_configs only when salary values are explicitly configured
      if (!isUnconfiguredSalary) {
        try {
          const { data: salaryData, error: salaryError } = await ctx.client
            .from('salary_configs')
            .upsert(
              {
                user_id: ctx.user.id,
                daily_base_salary: normalizedSalaryConfig.dailyBaseSalary,
                addon_salary: 0,
                addon_enabled: false,
                standard_hours: 8,
                extra_hour_rate: 0,
                overtime_enabled: false,
                currency_code: resolvedCurrency,
                updated_at: now
              },
              { onConflict: 'user_id' }
            )
            .select('id, user_id, daily_base_salary, addon_salary, addon_enabled, standard_hours, extra_hour_rate, overtime_enabled, currency_code, created_at, updated_at')
            .single();

          if (salaryError || !salaryData) {
            failedSections.push({
              section: 'salary_configs',
              label: 'Daily Salary Configuration',
              message: sanitizeDatabaseErrorMessage(salaryError, 'Could not save daily salary configuration')
            });
          } else {
            succeededSections.push('salary_configs');
            nextSettings = {
              ...nextSettings,
              salaryConfig: mapSalaryConfigRow(salaryData, normalizedSalaryConfig)
            };
          }
        } catch (err) {
          failedSections.push({
            section: 'salary_configs',
            label: 'Daily Salary Configuration',
            message: sanitizeDatabaseErrorMessage(err, 'Unexpected error saving daily salary configuration')
          });
        }
      } else {
        nextSettings = {
          ...nextSettings,
          salaryConfig: normalizedSalaryConfig
        };
      }

      // 3. Update public.profiles if displayName provided (non-fatal when profile row does not yet exist)
      if (bundle.displayName !== undefined) {
        const trimmedName = bundle.displayName.trim();
        try {
          const { data: profData, error: profError } = await ctx.client
            .from('profiles')
            .update({
              display_name: trimmedName,
              updated_at: now
            })
            .eq('id', ctx.user.id)
            .select('id, display_name, avatar_url')
            .maybeSingle();

          if (profError) {
            failedSections.push({
              section: 'profiles',
              label: 'Profile Display Name',
              message: sanitizeDatabaseErrorMessage(profError, 'Could not update profile display name')
            });
          } else {
            succeededSections.push('profiles');
            nextSettings = {
              ...nextSettings,
              profile: {
                ...nextSettings.profile,
                name:
                  profData?.display_name !== undefined && profData?.display_name !== null
                    ? profData.display_name
                    : trimmedName
              }
            };
          }
        } catch (err) {
          failedSections.push({
            section: 'profiles',
            label: 'Profile Display Name',
            message: sanitizeDatabaseErrorMessage(err, 'Unexpected error updating profile display name')
          });
        }
      }

      // Reconcile ONLY the operations that actually succeeded in Supabase
      if (succeededSections.length > 0) {
        memoryState.settings = nextSettings;
        notifyListeners();
      }

      if (failedSections.length > 0) {
        throw new SettingsBundleSaveError(succeededSections, failedSections);
      }
      return;
    }

    memoryState.settings = {
      ...memoryState.settings,
      profile: {
        ...memoryState.settings.profile,
        name: bundle.displayName !== undefined ? bundle.displayName.trim() : memoryState.settings.profile.name
      },
      currency: resolvedCurrency,
      dateFormat: bundle.dateFormat,
      weekStartDay: bundle.weekStartDay,
      customExpenseCategories: normalizedCategories,
      customIncomeSources: normalizedSources,
      widgets: bundle.widgets.map(w => ({ ...w })),
      salaryConfig: normalizedSalaryConfig
    };
    notifyListeners();
  },

  async persistSalaryConfig(salaryConfig: SalaryConfig): Promise<void> {
    if (
      typeof salaryConfig.dailyBaseSalary !== 'number' ||
      !Number.isFinite(salaryConfig.dailyBaseSalary) ||
      salaryConfig.dailyBaseSalary < 0
    ) {
      throw new Error('Daily salary is required and cannot be negative.');
    }

    const resolvedCurrency = salaryConfig.currency || memoryState.settings.currency || 'INR';
    const normalizedSalaryConfig: SalaryConfig = {
      dailyBaseSalary: Number(salaryConfig.dailyBaseSalary.toFixed(2)),
      isConfigured: true,
      currency: resolvedCurrency
    };

    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const dedupKey = `salary_config:upsert:${ctx.user.id}:${JSON.stringify(normalizedSalaryConfig)}`;
      return apiOptimization.coalesce(dedupKey, async () => {
        const payload = {
          user_id: ctx.user.id,
          currency_code: resolvedCurrency,
          daily_base_salary: normalizedSalaryConfig.dailyBaseSalary,
          addon_salary: 0,
          addon_enabled: false,
          standard_hours: 8,
          extra_hour_rate: 0,
          overtime_enabled: false,
          updated_at: new Date().toISOString()
        };

        const { data, error } = await ctx.client
          .from('salary_configs')
          .upsert(payload, { onConflict: 'user_id' })
          .select('id, user_id, daily_base_salary, addon_salary, addon_enabled, standard_hours, extra_hour_rate, overtime_enabled, currency_code, created_at, updated_at')
          .single();

        if (error || !data) {
          throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not save daily salary configuration.'));
        }

        memoryState.settings = {
          ...memoryState.settings,
          salaryConfig: mapSalaryConfigRow(data, normalizedSalaryConfig)
        };
        notifyListeners();
      });
    }

    memoryState.settings = {
      ...memoryState.settings,
      salaryConfig: {
        ...memoryState.settings.salaryConfig,
        ...normalizedSalaryConfig
      }
    };

    notifyListeners();
  },

  // GOALS (Backed by public.goals)
  getGoals(): Goal[] {
    return getCachedGoals();
  },

  saveGoals(goals: Goal[]) {
    memoryState.goals = [...goals];
    notifyListeners();
  },

  async addGoal(goal: CreateGoalInput): Promise<Goal> {
    if (!goal.title || !goal.title.trim()) {
      throw new Error('Goal title is required.');
    }
    if (goal.targetAmount === undefined || goal.targetAmount === null) {
      throw new Error('Target amount is required and must be greater than zero.');
    }
    if (!Number.isFinite(goal.targetAmount) || Math.round(goal.targetAmount * 100) <= 0) {
      throw new Error('Target amount must be greater than zero.');
    }
    const initialDeposit = goal.initialDeposit === undefined ? 0 : goal.initialDeposit;
    if (!Number.isFinite(initialDeposit) || initialDeposit < 0) {
      throw new Error('Initial deposit cannot be negative.');
    }
    if (goal.targetDate && !isValidCalendarDateString(goal.targetDate)) {
      throw new Error('Please provide a valid target date.');
    }

    const roundedTargetAmount = Number(goal.targetAmount.toFixed(2));
    const roundedInitialDeposit = Number(initialDeposit.toFixed(2));
    const dbPriority = toDbGoalPriority(goal.priority === undefined ? 'Medium' : goal.priority);
    const uiPriority = fromDbGoalPriority(dbPriority);

    const normalizedInitialSource =
      roundedInitialDeposit > 0
        ? normalizeSavingsSourceAccount(goal.sourceAccount)
        : null;
    if (
      roundedInitialDeposit > 0 &&
      goal.sourceAccount !== undefined &&
      goal.sourceAccount !== null &&
      !normalizedInitialSource
    ) {
      throw new Error('Please choose a valid funding account (Cash, Bank, or Digital Wallet).');
    }

    return withLiquidLedgerLock(async () => {
      const ctx = await requirePersistenceContext();

      if (roundedInitialDeposit > 0) {
        const depositCheck = validateSavingsDepositSufficiency(
          getLiquidSnapshot(),
          roundedInitialDeposit,
          normalizedInitialSource
        );
        if (!depositCheck.ok) {
          throw new Error(depositCheck.error);
        }
      }

      if (ctx.mode === 'supabase') {
        const { data: rpcData, error: rpcError } = await ctx.client.rpc('xos_create_goal_with_savings', {
          p_user_id: ctx.user.id,
          p_title: goal.title.trim(),
          p_description: goal.description?.trim() || '',
          p_category: goal.category,
          p_target_amount: roundedTargetAmount,
          p_target_date: goal.targetDate || null,
          p_priority: dbPriority,
          p_initial_deposit: roundedInitialDeposit
        });

        if (rpcError) {
          throw new Error(sanitizeDatabaseErrorMessage(rpcError, 'Database error: Could not create goal with connected savings.'));
        }

        const { goalId, savingsGoalId } = extractCreatedGoalIds(rpcData);

        const [goalRes, sgRes, txRes] = await Promise.all([
          ctx.client
            .from('goals')
            .select('*')
            .eq('id', goalId)
            .eq('user_id', ctx.user.id)
            .single(),
          ctx.client
            .from('savings_goals')
            .select('*')
            .eq('id', savingsGoalId)
            .eq('user_id', ctx.user.id)
            .single(),
          initialDeposit > 0
            ? ctx.client
                .from('savings_transactions')
                .select('*')
                .eq('savings_goal_id', savingsGoalId)
                .eq('user_id', ctx.user.id)
                .order('transaction_date', { ascending: false })
            : Promise.resolve({ data: [], error: null })
        ]);

        if (goalRes.error || !goalRes.data) {
          throw new Error(sanitizeDatabaseErrorMessage(goalRes.error, 'Goal created, but the created goal record could not be retrieved.'));
        }
        if (sgRes.error || !sgRes.data) {
          throw new Error(sanitizeDatabaseErrorMessage(sgRes.error, 'Goal created, but the connected savings account could not be retrieved.'));
        }

        const confirmedGoal = mapGoalRow(goalRes.data);
        if (confirmedGoal.savingsGoalId !== savingsGoalId) {
          throw new Error('Created goal savings_goal_id does not match the returned savings account ID.');
        }
        const confirmedSavingsGoal = mapSavingsGoalRow(sgRes.data);

        memoryState.goals = [confirmedGoal, ...memoryState.goals.filter(g => g.id !== confirmedGoal.id)];
        memoryState.savingsGoals = [
          confirmedSavingsGoal,
          ...memoryState.savingsGoals.filter(sg => sg.id !== confirmedSavingsGoal.id)
        ];

        if (!txRes.error && Array.isArray(txRes.data) && txRes.data.length > 0) {
          let txRows = txRes.data;
          if (normalizedInitialSource) {
            const firstTx = txRows[0];
            if (firstTx && firstTx.id && !normalizeSavingsSourceAccount(firstTx.source_account)) {
              const { data: updatedTx, error: attrErr } = await ctx.client
                .from('savings_transactions')
                .update({ source_account: normalizedInitialSource })
                .eq('id', firstTx.id)
                .eq('user_id', ctx.user.id)
                .select()
                .single();
              if (attrErr) {
                if (isMissingColumnError(attrErr, 'source_account')) {
                  missingSavingsSourceAccountFlag = true;
                  throw new Error(
                    'Database migration 20261224_savings_source_account.sql is required before assigning a funding account to Goals & Savings deposits.'
                  );
                }
                throw new Error(sanitizeDatabaseErrorMessage(attrErr, 'Goal created, but funding account could not be saved.'));
              }
              if (updatedTx) {
                missingSavingsSourceAccountFlag = false;
                txRows = [updatedTx, ...txRows.slice(1)];
              }
            }
          }
          const mappedTxs = txRows.map(mapSavingsTxRow);
          const txIds = new Set(mappedTxs.map(t => t.id));
          memoryState.savingsTransactions = [
            ...mappedTxs,
            ...memoryState.savingsTransactions.filter(t => !txIds.has(t.id))
          ];
        }

        notifyListeners();
        return confirmedGoal;
      }

      const today = getTodayString();
      const suffix = Date.now() + '_' + Math.random().toString(36).substr(2, 4);
      const newSgId = 'sg_' + suffix;
      const initialPct = Math.min(100, Math.round((initialDeposit / goal.targetAmount) * 100));
      const isCompleted = initialDeposit >= goal.targetAmount;

      const newSavingsGoal: SavingsGoal = {
        id: newSgId,
        name: goal.title.trim(),
        targetAmount: goal.targetAmount,
        currentAmount: initialDeposit,
        targetDate: goal.targetDate || undefined,
        description: goal.description?.trim() || '',
        createdAt: today
      };

      const newGoal: Goal = {
        id: 'g_' + suffix,
        title: goal.title.trim(),
        description: goal.description?.trim() || '',
        category: goal.category,
        targetAmount: goal.targetAmount,
        targetDate: goal.targetDate || undefined,
        priority: uiPriority,
        status: isCompleted ? 'Completed' : initialDeposit > 0 ? 'In Progress' : 'Not Started',
        progressPercentage: initialPct,
        completedAt: isCompleted ? today : undefined,
        createdAt: today,
        savingsGoalId: newSgId
      };

      memoryState.savingsGoals = [newSavingsGoal, ...memoryState.savingsGoals];
      memoryState.goals = [newGoal, ...memoryState.goals];
      if (initialDeposit > 0) {
        memoryState.savingsTransactions = [
          {
            id: 'stx_' + suffix,
            savingsGoalId: newSgId,
            amount: initialDeposit,
            type: 'deposit',
            date: today,
            sourceAccount: normalizedInitialSource,
            note: 'Initial deposit',
            createdAt: today
          },
          ...memoryState.savingsTransactions
        ];
      }
      notifyListeners();
      return newGoal;
    });
  },

  async updateGoal(id: string, updates: UpdateGoalInput): Promise<void> {
    if (updates.title !== undefined && !updates.title.trim()) {
      throw new Error('Goal title is required.');
    }
    if ('targetAmount' in updates) {
      if (
        updates.targetAmount === undefined ||
        updates.targetAmount === null ||
        !Number.isFinite(updates.targetAmount) ||
        Math.round(updates.targetAmount * 100) <= 0
      ) {
        throw new Error('Target amount must be greater than zero.');
      }
    }
    if (updates.targetDate && !isValidCalendarDateString(updates.targetDate)) {
      throw new Error('Please provide a valid target date.');
    }

    const roundedTargetAmount =
      updates.targetAmount !== undefined ? Number(updates.targetAmount.toFixed(2)) : undefined;
    const dbStatus = updates.status !== undefined ? toDbGoalStatus(updates.status) : undefined;
    const dbPriority = updates.priority !== undefined ? toDbGoalPriority(updates.priority) : undefined;
    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const dbPayload: Record<string, any> = {};
      if (updates.title !== undefined) dbPayload.title = updates.title.trim();
      if (updates.description !== undefined) dbPayload.description = updates.description;
      if (updates.category !== undefined) dbPayload.category = updates.category;
      if (dbPriority !== undefined) dbPayload.priority = dbPriority;
      if (dbStatus !== undefined) dbPayload.status = dbStatus;
      if (roundedTargetAmount !== undefined) dbPayload.target_amount = roundedTargetAmount;
      if (updates.targetDate !== undefined) dbPayload.target_date = updates.targetDate || null;

      if (Object.keys(dbPayload).length === 0) {
        return;
      }

      const { data, error } = await ctx.client
        .from('goals')
        .update(dbPayload)
        .eq('id', id)
        .eq('user_id', ctx.user.id)
        .select()
        .single();

      if (error || !data) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not update goal.'));
      }

      const confirmed = mapGoalRow(data);
      memoryState.goals = memoryState.goals.map(g => (g.id === id ? confirmed : g));

      if (confirmed.savingsGoalId) {
        const sgPayload: Record<string, any> = {};
        if (updates.title !== undefined) sgPayload.name = updates.title.trim();
        if (updates.description !== undefined) sgPayload.notes = updates.description ? updates.description.trim() : null;
        if (updates.targetAmount !== undefined) sgPayload.target_amount = updates.targetAmount;
        if (updates.targetDate !== undefined) sgPayload.target_date = updates.targetDate || null;

        let mappedSg: SavingsGoal | null = null;
        if (Object.keys(sgPayload).length > 0) {
          sgPayload.updated_at = new Date().toISOString();
          const { data: updatedSg } = await ctx.client
            .from('savings_goals')
            .update(sgPayload)
            .eq('id', confirmed.savingsGoalId)
            .eq('user_id', ctx.user.id)
            .select()
            .maybeSingle();
          if (updatedSg) {
            mappedSg = mapSavingsGoalRow(updatedSg);
          }
        }

        if (!mappedSg) {
          const { data: refreshedSg, error: sgError } = await ctx.client
            .from('savings_goals')
            .select('*')
            .eq('id', confirmed.savingsGoalId)
            .eq('user_id', ctx.user.id)
            .maybeSingle();

          if (!sgError && refreshedSg) {
            mappedSg = mapSavingsGoalRow(refreshedSg);
          }
        }

        if (mappedSg) {
          const finalSg: SavingsGoal = {
            ...mappedSg,
            ...(updates.title !== undefined ? { name: updates.title.trim() } : {}),
            ...(updates.targetAmount !== undefined ? { targetAmount: updates.targetAmount } : {}),
            ...(updates.targetDate !== undefined ? { targetDate: updates.targetDate || undefined } : {}),
            ...(updates.description !== undefined ? { description: updates.description || '' } : {})
          };
          memoryState.savingsGoals = memoryState.savingsGoals.map(sg =>
            sg.id === finalSg.id ? finalSg : sg
          );
        }
      }

      notifyListeners();
      return;
    }

    const targetGoal = memoryState.goals.find(g => g.id === id);
    if (!targetGoal) {
      return;
    }

    if (targetGoal.savingsGoalId) {
      memoryState.savingsGoals = memoryState.savingsGoals.map(sg => {
        if (sg.id !== targetGoal.savingsGoalId) return sg;
        return {
          ...sg,
          name: updates.title !== undefined ? updates.title.trim() : sg.name,
          targetAmount: updates.targetAmount !== undefined ? updates.targetAmount : sg.targetAmount,
          targetDate: 'targetDate' in updates ? updates.targetDate : sg.targetDate,
          description: updates.description !== undefined ? updates.description : sg.description
        };
      });
    }

    const linkedSg = memoryState.savingsGoals.find(sg => sg.id === targetGoal.savingsGoalId);
    const nextTarget = updates.targetAmount ?? targetGoal.targetAmount ?? 0;
    const savedAmount = linkedSg?.currentAmount || 0;
    const recomputedProgress = nextTarget > 0 ? Math.min(100, Math.round((savedAmount / nextTarget) * 100)) : 0;

    memoryState.goals = memoryState.goals.map(g =>
      g.id === id
        ? {
            ...g,
            ...updates,
            title: updates.title !== undefined ? updates.title.trim() : g.title,
            progressPercentage: recomputedProgress
          }
        : g
    );
    notifyListeners();
  },

  async deleteGoal(id: string): Promise<void> {
    const goalId = String(id || '').trim();
    if (!goalId) {
      throw new Error('Goal ID is required to archive a goal.');
    }

    const matchingGoal = memoryState.goals.find(g => g.id === goalId);
    if (!matchingGoal && memoryState.savingsGoals.some(sg => sg.id === goalId)) {
      throw new Error('Invalid archive target: received a savings account ID instead of the goal ID.');
    }
    if (matchingGoal?.status === 'Archived') {
      throw new Error('Goal not found or already archived');
    }

    const existingPromise = archiveGoalInFlightPromises.get(goalId);
    if (existingPromise) {
      return existingPromise;
    }

    const archivePromise = (async () => {
      const ctx = await requirePersistenceContext();

      if (ctx.mode === 'supabase') {
        const { data: rpcData, error: rpcError } = await ctx.client.rpc('xos_archive_goal', {
          p_goal_id: goalId
        });

        if (rpcError) {
          throw new Error(sanitizeDatabaseErrorMessage(rpcError, 'Database error: Could not archive goal.'));
        }

        validateArchiveGoalRpcResponse(rpcData);

        apiOptimization.invalidateCache();

        // Mark Goal as archived/cancelled while preserving linked Savings account & transactions
        memoryState.goals = memoryState.goals.map(g =>
          g.id === goalId ? { ...g, status: 'Archived' } : g
        );
        notifyListeners();

        // Refetch and synchronize Goals, Savings, and Dashboard state from authoritative Supabase tables
        await this.fetchAllUserData(ctx.user.id);
        return;
      }

      // Local/Demo mode: mark Goal archived while preserving linked savings account & transaction history
      memoryState.goals = memoryState.goals.map(g =>
        g.id === goalId ? { ...g, status: 'Archived' } : g
      );
      notifyListeners();
    })().finally(() => {
      archiveGoalInFlightPromises.delete(goalId);
    });

    archiveGoalInFlightPromises.set(goalId, archivePromise);
    return archivePromise;
  },

  // EXPENSES (Backed by public.expenses)
  getExpenses(): Expense[] {
    return getCachedExpenses();
  },

  saveExpenses(expenses: Expense[]) {
    memoryState.expenses = [...expenses];
    invalidateDashboardPeriodCache(true);
    notifyListeners();
  },

  applyConfirmedExpenseRow(rawExpenseRow: Record<string, any>): Expense {
    const confirmedExpense = mapExpenseRow(rawExpenseRow);
    memoryState.expenses = deduplicateById([
      confirmedExpense,
      ...memoryState.expenses.filter(e => e.id !== confirmedExpense.id)
    ]);
    invalidateDashboardPeriodCache(true);
    notifyListeners();
    return confirmedExpense;
  },

  async addExpense(expense: Omit<Expense, 'id' | 'createdAt'>): Promise<Expense> {
    const trimmedTitle = String(expense.title || '').trim();
    if (!trimmedTitle) {
      throw new Error('Expense title is required.');
    }
    if (!Number.isFinite(expense.amount) || Math.round(expense.amount * 100) <= 0) {
      throw new Error('Expense amount must be greater than zero.');
    }
    if (!expense.date || !isValidCalendarDateString(expense.date)) {
      throw new Error('Please provide a valid expense date.');
    }
    const isRecurring = Boolean(expense.isRecurring);
    if (isRecurring && expense.recurrenceEndDate && !isValidCalendarDateString(expense.recurrenceEndDate)) {
      throw new Error('Please provide a valid recurrence end date.');
    }
    const roundedAmount = Number(expense.amount.toFixed(2));
    const dbRecurrenceFrequency = toDbRecurrenceFrequency(isRecurring, expense.recurringFrequency);
    const normalizedUiFrequency: RecurrenceFrequency = isRecurring
      ? fromDbRecurrenceFrequency(true, dbRecurrenceFrequency)
      : 'None';

    return withLiquidLedgerLock(async () => {
      const ctx = await requirePersistenceContext();
      const paymentMethod = expense.paymentMethod || 'Cash';
      const liquidCheck = validateExpenseLiquidSufficiency(getLiquidSnapshot(), {
        paymentMethod,
        amount: roundedAmount
      });
      if (!liquidCheck.ok) {
        throw new Error(liquidCheck.error);
      }

      const currentTime = new Date().toTimeString().slice(0, 5);

      if (ctx.mode === 'supabase') {
        const formattedTime = normalizeDbTime(expense.time || currentTime);
        const knownIds = new Set(memoryState.expenses.map(e => e.id));
        const trimmedNotes = expense.notes?.trim() ? expense.notes.trim() : null;
        const requestStartedMs = Date.now();

        const reconciledIds = new Set<string>();
        const tryFindExistingExpense = async (): Promise<any | null> => {
          try {
            let checkQuery: any = ctx.client
              .from('expenses')
              .select('*')
              .eq('user_id', ctx.user.id)
              .eq('expense_date', expense.date)
              .order('created_at', { ascending: false });
            if (typeof checkQuery.limit === 'function') {
              checkQuery = checkQuery.limit(10);
            }
            const { data: recentRows, error: checkErr } = await checkQuery;
            if (!checkErr && Array.isArray(recentRows)) {
              const matched = recentRows.find((row: any) => {
                if (!row || !row.id) return false;
                if (
                  knownIds.has(row.id) ||
                  reconciledIds.has(row.id) ||
                  memoryState.expenses.some(e => e.id === row.id)
                ) {
                  return false;
                }
                const titleMatch = String(row.title || '').trim() === trimmedTitle;
                const amtMatch = Math.abs(Number(row.amount) - roundedAmount) < 0.005;
                const catMatch = row.category === expense.category;
                const createdMs = row.created_at ? Date.parse(row.created_at) : NaN;
                const recentEnough = !Number.isFinite(createdMs) || createdMs >= requestStartedMs - 300000;
                return titleMatch && amtMatch && catMatch && recentEnough;
              });
              if (matched) {
                reconciledIds.add(matched.id);
                return matched;
              }
            }
          } catch {
            // Ignore reconciliation lookup failure and fall back to original error
          }
          return null;
        };

        const maxRetries = 2;
        let data: any = null;
        let error: any = null;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          data = null;
          error = null;
          try {
            const res = await ctx.client
              .from('expenses')
              .insert({
                user_id: ctx.user.id,
                title: trimmedTitle,
                amount: roundedAmount,
                category: expense.category,
                expense_date: expense.date,
                expense_time: formattedTime,
                payment_method: paymentMethod,
                notes: trimmedNotes,
                is_recurring: isRecurring,
                recurrence_frequency: dbRecurrenceFrequency,
                recurrence_end_date: isRecurring && expense.recurrenceEndDate ? expense.recurrenceEndDate : null,
                source_note_id: expense.sourceNoteId?.trim() || null
              })
              .select()
              .single();
            data = res.data;
            error = res.error;
          } catch (thrown) {
            error = thrown;
          }

          if (data && !error) {
            break;
          }

          const kind = classifyFetchError(error);
          const status = Number((error as any)?.status || (error as any)?.statusCode || 0);
          const isTransient =
            kind === 'abort' ||
            kind === 'timeout' ||
            kind === 'network' ||
            status === 429 ||
            status >= 500;

          if (kind === 'abort' || kind === 'timeout' || kind === 'network') {
            const matched = await tryFindExistingExpense();
            if (matched) {
              data = matched;
              error = null;
              break;
            }
          }

          if (!isTransient || attempt === maxRetries) {
            break;
          }

          const delayMs = 250 * Math.pow(2, attempt) + Math.random() * 100;
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }

        if (error || !data) {
          throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not save expense.'));
        }

        const confirmedExpense = mapExpenseRow(data);
        if (!confirmedExpense.time) {
          confirmedExpense.time = expense.time || currentTime;
        }

        memoryState.expenses = [
          confirmedExpense,
          ...memoryState.expenses.filter(e => e.id !== confirmedExpense.id)
        ];
        invalidateDashboardPeriodCache(true);
        notifyListeners();
        return confirmedExpense;
      }

      const newExpense: Expense = {
        ...expense,
        paymentMethod,
        isRecurring,
        recurringFrequency: normalizedUiFrequency,
        recurrenceEndDate: isRecurring ? expense.recurrenceEndDate : undefined,
        time: expense.time || currentTime,
        sourceNoteId: expense.sourceNoteId?.trim() || undefined,
        id: 'e_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
        createdAt: getTodayString()
      };
      memoryState.expenses = [newExpense, ...memoryState.expenses];
      invalidateDashboardPeriodCache(true);
      notifyListeners();
      return newExpense;
    });
  },

  async updateExpense(id: string, updates: Partial<Expense>): Promise<void> {
    if (updates.title !== undefined && !updates.title.trim()) {
      throw new Error('Expense title is required.');
    }
    if (updates.amount !== undefined && (!Number.isFinite(updates.amount) || Math.round(updates.amount * 100) <= 0)) {
      throw new Error('Expense amount must be greater than zero.');
    }
    if (updates.date !== undefined && (!updates.date || !isValidCalendarDateString(updates.date))) {
      throw new Error('Please provide a valid expense date.');
    }
    if (updates.recurrenceEndDate && !isValidCalendarDateString(updates.recurrenceEndDate)) {
      throw new Error('Please provide a valid recurrence end date.');
    }
    const roundedAmount =
      updates.amount !== undefined ? Number(updates.amount.toFixed(2)) : undefined;

    const initialExisting = memoryState.expenses.find(e => e.id === id);
    const linkedDebtId = resolveLinkedDebtId(initialExisting);

    return withOptionalDebtLock(linkedDebtId, async () => {
      const existing = memoryState.expenses.find(e => e.id === id);

      if ('debtRepaymentId' in updates && updates.debtRepaymentId !== existing?.debtRepaymentId) {
        throw new Error('Cannot manually attach or detach a debt repayment link.');
      }

      if ('debtOriginId' in updates && updates.debtOriginId !== existing?.debtOriginId) {
        throw new Error('Cannot manually attach or detach a debt origin link.');
      }

      if (
        existing?.debtRepaymentId &&
        updates.category !== undefined &&
        updates.category.trim() !== 'Debt'
      ) {
        throw new Error('Debt-linked expense category must remain Debt.');
      }

      if (existing?.debtOriginId && updates.category !== undefined) {
        const trimmedCategory = updates.category.trim();
        const originDebt = memoryState.debts.find(d => d.id === existing.debtOriginId);
        const originType = originDebt ? resolveDebtType(originDebt) : undefined;
        const isMoneyLentOrigin =
          originType === 'money_lent' || (!originType && existing.category === 'Debt');

        if (!trimmedCategory) {
          throw new Error('Expense category is required.');
        }
        if (isMoneyLentOrigin) {
          if (trimmedCategory !== 'Debt') {
            throw new Error('Money Lent expense category must remain Debt.');
          }
        } else if (trimmedCategory.toLowerCase() === 'debt') {
          throw new Error('Credit Purchase expense category cannot be Debt; choose the actual item expense category.');
        }
      }

      // Pre-validate Debt balance ceiling in both modes when editing a debt-linked expense
      if (existing?.debtRepaymentId && roundedAmount !== undefined) {
        const linkedRep = memoryState.debtRepayments.find(r => r.id === existing.debtRepaymentId);
        const parentDebt = linkedRep ? memoryState.debts.find(d => d.id === linkedRep.debtId) : undefined;
        if (linkedRep && parentDebt) {
          const otherPaidCents = sumDebtPaidCents(parentDebt.id, linkedRep.id);
          const nextTotalCents = otherPaidCents + Math.round(roundedAmount * 100);
          const origCents = Math.round((Number(parentDebt.originalAmount) || 0) * 100);
          if (nextTotalCents > origCents) {
            throw new Error('Updated expense amount exceeds the remaining balance of the linked debt.');
          }
        }
      }

      if (existing?.debtOriginId && roundedAmount !== undefined) {
        const alreadyPaidCents = sumDebtPaidCents(existing.debtOriginId);
        if (Math.round(roundedAmount * 100) < alreadyPaidCents) {
          throw new Error('Amount cannot be lower than the amount already repaid on the linked debt.');
        }
      }

    let resolvedRecurrencePayload: {
      is_recurring?: boolean;
      recurrence_frequency?: 'daily' | 'weekly' | 'monthly' | 'yearly' | null;
      recurrence_end_date?: string | null;
    } = {};

    if (updates.isRecurring === false) {
      resolvedRecurrencePayload = {
        is_recurring: false,
        recurrence_frequency: null,
        recurrence_end_date: null
      };
    } else if (updates.isRecurring === true) {
      const freq = toDbRecurrenceFrequency(
        true,
        updates.recurringFrequency ?? existing?.recurringFrequency
      );
      resolvedRecurrencePayload = {
        is_recurring: true,
        recurrence_frequency: freq
      };
    } else if (updates.recurringFrequency !== undefined) {
      if (updates.recurringFrequency === 'None') {
        resolvedRecurrencePayload = {
          is_recurring: false,
          recurrence_frequency: null,
          recurrence_end_date: null
        };
      } else if (existing ? existing.isRecurring : true) {
        resolvedRecurrencePayload = {
          recurrence_frequency: toDbRecurrenceFrequency(true, updates.recurringFrequency)
        };
      } else {
        resolvedRecurrencePayload = {
          recurrence_frequency: null
        };
      }
    }

    return withLiquidLedgerLock(async () => {
      const ctx = await requirePersistenceContext();

      if (existing) {
        const nextMethod = updates.paymentMethod ?? existing.paymentMethod ?? 'Cash';
        const nextAmount = roundedAmount ?? existing.amount;
        const liquidCheck = validateExpenseLiquidSufficiency(getLiquidSnapshot(), {
          paymentMethod: nextMethod,
          amount: nextAmount,
          existingExpense: existing
        });
        if (!liquidCheck.ok) {
          throw new Error(liquidCheck.error);
        }
      }

    if (ctx.mode === 'supabase') {
      const dbPayload: Record<string, any> = { ...resolvedRecurrencePayload };
      if (updates.title !== undefined) dbPayload.title = updates.title.trim();
      if (roundedAmount !== undefined) dbPayload.amount = roundedAmount;
      if (updates.category !== undefined) dbPayload.category = updates.category;
      if (updates.date !== undefined) dbPayload.expense_date = updates.date;
      if (updates.time !== undefined) {
        dbPayload.expense_time = normalizeDbTime(updates.time);
      }
      if (updates.paymentMethod !== undefined) dbPayload.payment_method = updates.paymentMethod;
      if (updates.notes !== undefined) dbPayload.notes = updates.notes?.trim() ? updates.notes.trim() : null;
      if (updates.recurrenceEndDate !== undefined && resolvedRecurrencePayload.is_recurring !== false) {
        dbPayload.recurrence_end_date = updates.recurrenceEndDate || null;
      }

      if (Object.keys(dbPayload).length === 0) {
        return;
      }

      const { data, error } = await ctx.client
        .from('expenses')
        .update(dbPayload)
        .eq('id', id)
        .eq('user_id', ctx.user.id)
        .select()
        .single();

      if (error || !data) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not update expense.'));
      }

      const confirmed = mapExpenseRow(data);
      memoryState.expenses = memoryState.expenses.map(e => (e.id === id ? confirmed : e));

      // Mirror trigger-synced debt_repayments & debts in memory when editing a linked expense
      if (confirmed.debtRepaymentId) {
        const { data: repRow } = await ctx.client
          .from('debt_repayments')
          .select('*')
          .eq('id', confirmed.debtRepaymentId)
          .eq('user_id', ctx.user.id)
          .maybeSingle();
        if (repRow) {
          const mappedRep = mapDebtRepaymentRow(repRow);
          memoryState.debtRepayments = memoryState.debtRepayments.map(r =>
            r.id === mappedRep.id ? mappedRep : r
          );
          const { data: debtRow } = await ctx.client
            .from('debts')
            .select('*')
            .eq('id', mappedRep.debtId)
            .eq('user_id', ctx.user.id)
            .maybeSingle();
          if (debtRow) {
            const mappedDebt = mapDebtRow(debtRow);
            memoryState.debts = memoryState.debts.map(d => (d.id === mappedDebt.id ? mappedDebt : d));
          }
        }
      }

      if (confirmed.debtOriginId) {
        const { data: debtRow } = await ctx.client
          .from('debts')
          .select('*')
          .eq('id', confirmed.debtOriginId)
          .eq('user_id', ctx.user.id)
          .maybeSingle();
        if (debtRow) {
          const mappedDebt = mapDebtRow(debtRow);
          memoryState.debts = memoryState.debts.map(d => (d.id === mappedDebt.id ? mappedDebt : d));
        }
      }

      invalidateDashboardPeriodCache(true);
      notifyListeners();
      return;
    }

    memoryState.expenses = memoryState.expenses.map(e => (e.id === id ? { ...e, ...updates } : e));
    if (existing?.debtRepaymentId) {
      const targetRep = memoryState.debtRepayments.find(r => r.id === existing.debtRepaymentId);
      if (targetRep) {
        const nextAmount = roundedAmount !== undefined ? roundedAmount : targetRep.amount;
        const nextDate = updates.date !== undefined ? updates.date : targetRep.date;
        const nextMethod = updates.paymentMethod !== undefined ? updates.paymentMethod : targetRep.paymentMethod;
        const nextNotes = updates.notes !== undefined ? updates.notes : targetRep.notes;
        memoryState.debtRepayments = memoryState.debtRepayments.map(r =>
          r.id === targetRep.id
            ? { ...r, amount: nextAmount, date: nextDate, paymentMethod: nextMethod, notes: nextNotes }
            : r
        );
        const totalPaid = Number((sumDebtPaidCents(targetRep.debtId) / 100).toFixed(2));
        memoryState.debts = memoryState.debts.map(d =>
          d.id === targetRep.debtId ? { ...d, status: deriveDebtStatus(d.originalAmount, totalPaid) } : d
        );
      }
    }
    if (existing?.debtOriginId) {
      const originDebtId = existing.debtOriginId;
      const totalPaid = Number((sumDebtPaidCents(originDebtId) / 100).toFixed(2));
      memoryState.debts = memoryState.debts.map(d => {
        if (d.id !== originDebtId) return d;
        const nextAmount = roundedAmount !== undefined ? roundedAmount : d.originalAmount;
        const dType = resolveDebtType(d);
        if (dType === 'money_lent') {
          return {
            ...d,
            originalAmount: nextAmount,
            date: updates.date !== undefined ? updates.date : d.date,
            notes: updates.notes !== undefined ? updates.notes.trim() : d.notes,
            status: deriveDebtStatus(nextAmount, totalPaid)
          };
        }
        return {
          ...d,
          originalAmount: nextAmount,
          itemTitle: updates.title !== undefined ? updates.title.trim() : d.itemTitle,
          expenseCategory: updates.category !== undefined ? updates.category : d.expenseCategory,
          date: updates.date !== undefined ? updates.date : d.date,
          notes: updates.notes !== undefined ? updates.notes.trim() : d.notes,
          status: deriveDebtStatus(nextAmount, totalPaid)
        };
      });
    }
    invalidateDashboardPeriodCache(true);
    notifyListeners();
    });
    });
  },

  async deleteExpense(id: string): Promise<void> {
    const initialExisting = memoryState.expenses.find(e => e.id === id);
    const linkedDebtId = resolveLinkedDebtId(initialExisting);

    return withOptionalDebtLock(linkedDebtId, async () => {
      const existing = memoryState.expenses.find(e => e.id === id);
      const ctx = await requirePersistenceContext();

      if (ctx.mode === 'supabase') {
        let { data, error } = await ctx.client
          .from('expenses')
          .delete()
          .eq('id', id)
          .eq('user_id', ctx.user.id)
          .select('id, debt_repayment_id, debt_origin_id');

        if (isMissingColumnError(error, 'debt_origin_id')) {
          const retry = await ctx.client
            .from('expenses')
            .delete()
            .eq('id', id)
            .eq('user_id', ctx.user.id)
            .select('id, debt_repayment_id');
          data = retry.data as any;
          error = retry.error;
        }

        if (error) {
          throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not delete expense.'));
        }
        if (!data || data.length === 0) {
          throw new Error('Expense record not found or could not be deleted.');
        }

        const deletedRepaymentId =
          typeof data[0]?.debt_repayment_id === 'string' && data[0].debt_repayment_id.trim()
            ? data[0].debt_repayment_id.trim()
            : existing?.debtRepaymentId;

        const deletedOriginDebtId =
          typeof data[0]?.debt_origin_id === 'string' && data[0].debt_origin_id.trim()
            ? data[0].debt_origin_id.trim()
            : existing?.debtOriginId;

        if (deletedRepaymentId) {
          const linkedRep = memoryState.debtRepayments.find(r => r.id === deletedRepaymentId);
          memoryState.debtRepayments = memoryState.debtRepayments.filter(r => r.id !== deletedRepaymentId);
          if (linkedRep) {
            const { data: debtRow } = await ctx.client
              .from('debts')
              .select('*')
              .eq('id', linkedRep.debtId)
              .eq('user_id', ctx.user.id)
              .maybeSingle();
            if (debtRow) {
              const mappedDebt = mapDebtRow(debtRow);
              memoryState.debts = memoryState.debts.map(d => (d.id === mappedDebt.id ? mappedDebt : d));
            }
          }
        }

        if (deletedOriginDebtId) {
          purgeDeletedDebtFromMemory(deletedOriginDebtId);
        }
      } else {
        if (existing?.debtRepaymentId) {
          const linkedRep = memoryState.debtRepayments.find(r => r.id === existing.debtRepaymentId);
          memoryState.debtRepayments = memoryState.debtRepayments.filter(
            r => r.id !== existing.debtRepaymentId
          );
          if (linkedRep) {
            const totalPaid = Number((sumDebtPaidCents(linkedRep.debtId) / 100).toFixed(2));
            memoryState.debts = memoryState.debts.map(d =>
              d.id === linkedRep.debtId ? { ...d, status: deriveDebtStatus(d.originalAmount, totalPaid) } : d
            );
          }
        }
        if (existing?.debtOriginId) {
          purgeDeletedDebtFromMemory(existing.debtOriginId);
        }
      }

      memoryState.expenses = memoryState.expenses.filter(e => e.id !== id);
      invalidateDashboardPeriodCache(true);
      notifyListeners();
    });
  },

  // INCOMES (Backed by public.incomes)
  getIncomes(): Income[] {
    return getCachedIncomes();
  },

  saveIncomes(incomes: Income[]) {
    memoryState.incomes = [...incomes];
    invalidateDashboardPeriodCache(true);
    notifyListeners();
  },

  async addIncome(income: Omit<Income, 'id' | 'createdAt'>): Promise<Income> {
    if (!income.title || !income.title.trim()) {
      throw new Error('Income title is required.');
    }
    if (!Number.isFinite(income.amount) || Math.round(income.amount * 100) <= 0) {
      throw new Error('Income amount must be greater than zero.');
    }
    if (!income.date || !isValidCalendarDateString(income.date)) {
      throw new Error('Please provide a valid income date.');
    }
    if (income.paymentMethod !== undefined && isCreditCardPaymentMethod(income.paymentMethod)) {
      throw new Error('Credit Card cannot be used as an income payment method. Choose Cash, Bank Transfer, or Digital Wallet.');
    }
    const sanitizedPaymentMethod =
      income.paymentMethod !== undefined
        ? sanitizeIncomePaymentMethod(income.paymentMethod)
        : undefined;
    if (income.paymentMethod !== undefined && !sanitizedPaymentMethod) {
      throw new Error('Please select a valid income payment method (Cash, Bank Transfer, or Digital Wallet).');
    }
    const roundedAmount = Number(income.amount.toFixed(2));
    const currentTime = new Date().toTimeString().slice(0, 5);
    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const formattedTime = normalizeDbTime(income.time || currentTime);
      const knownIds = new Set(memoryState.incomes.map(i => i.id));
      const trimmedTitle = income.title.trim();
      const requestStartedMs = Date.now();

      const reconciledIds = new Set<string>();
      const tryFindExistingIncome = async (): Promise<any | null> => {
        try {
          let checkQuery: any = ctx.client
            .from('incomes')
            .select('*')
            .eq('user_id', ctx.user.id)
            .eq('income_date', income.date)
            .order('created_at', { ascending: false });
          if (typeof checkQuery.limit === 'function') {
            checkQuery = checkQuery.limit(10);
          }
          const { data: recentRows, error: checkErr } = await checkQuery;
          if (!checkErr && Array.isArray(recentRows)) {
            const matched = recentRows.find((row: any) => {
              if (!row || !row.id) return false;
              if (
                knownIds.has(row.id) ||
                reconciledIds.has(row.id) ||
                memoryState.incomes.some(i => i.id === row.id)
              ) {
                return false;
              }
              const titleMatch = String(row.title || '').trim() === trimmedTitle;
              const amtMatch = Math.abs(Number(row.amount) - roundedAmount) < 0.005;
              const srcMatch = row.source === income.source;
              const createdMs = row.created_at ? Date.parse(row.created_at) : NaN;
              const recentEnough = !Number.isFinite(createdMs) || createdMs >= requestStartedMs - 300000;
              return titleMatch && amtMatch && srcMatch && recentEnough;
            });
            if (matched) {
              reconciledIds.add(matched.id);
              return matched;
            }
          }
        } catch {
          // Ignore reconciliation lookup failure and fall back to original error
        }
        return null;
      };

      const maxRetries = 2;
      let data: any = null;
      let error: any = null;

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        data = null;
        error = null;
        try {
          const insertPayload: Record<string, any> = {
            user_id: ctx.user.id,
            title: trimmedTitle,
            amount: roundedAmount,
            source: income.source,
            income_date: income.date,
            income_time: formattedTime,
            notes: income.notes?.trim() ? income.notes.trim() : null,
            salary_payout_id: income.salaryPayoutId || null
          };
          if (sanitizedPaymentMethod) {
            insertPayload.payment_method = sanitizedPaymentMethod;
          }
          let res = await ctx.client
            .from('incomes')
            .insert(insertPayload)
            .select()
            .single();
          if (res.error && insertPayload.payment_method && isMissingColumnError(res.error, 'payment_method')) {
            updateSchemaDiagnostics({ missingIncomePaymentMethod: true });
            if (sanitizedPaymentMethod && sanitizedPaymentMethod !== 'Cash') {
              notifyListeners();
              throw new Error(
                `Cannot save ${sanitizedPaymentMethod} income accurately because public.incomes.payment_method is missing from the database. Apply migration 20261222_payment_method_accounting.sql and try again.`
              );
            }
            const { payment_method: _omitted, ...legacyPayload } = insertPayload;
            res = await ctx.client
              .from('incomes')
              .insert(legacyPayload)
              .select()
              .single();
          } else if (!res.error && insertPayload.payment_method) {
            updateSchemaDiagnostics({ missingIncomePaymentMethod: false });
          }
          data = res.data;
          error = res.error;
        } catch (thrown) {
          error = thrown;
        }

        if (data && !error) {
          break;
        }

        const kind = classifyFetchError(error);
        const status = Number((error as any)?.status || (error as any)?.statusCode || 0);
        const isTransient =
          kind === 'abort' ||
          kind === 'timeout' ||
          kind === 'network' ||
          status === 429 ||
          status >= 500;

        if (kind === 'abort' || kind === 'timeout' || kind === 'network') {
          const matched = await tryFindExistingIncome();
          if (matched) {
            data = matched;
            error = null;
            break;
          }
        }

        if (!isTransient || attempt === maxRetries) {
          break;
        }

        const delayMs = 250 * Math.pow(2, attempt) + Math.random() * 100;
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }

      if (error || !data) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not save income.'));
      }

      const confirmedIncome = mapIncomeRow(data);
      if (!confirmedIncome.time) {
        confirmedIncome.time = income.time || currentTime;
      }

      memoryState.incomes = [
        confirmedIncome,
        ...memoryState.incomes.filter(i => i.id !== confirmedIncome.id)
      ];
      invalidateDashboardPeriodCache(true);
      notifyListeners();
      return confirmedIncome;
    }

    const newIncome: Income = {
      ...income,
      paymentMethod: sanitizedPaymentMethod,
      time: income.time || currentTime,
      id: 'i_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      createdAt: getTodayString()
    };
    memoryState.incomes = [newIncome, ...memoryState.incomes];
    invalidateDashboardPeriodCache(true);
    notifyListeners();
    return newIncome;
  },

  async updateIncome(id: string, updates: Partial<Income>): Promise<void> {
    if (updates.title !== undefined && !updates.title.trim()) {
      throw new Error('Income title is required.');
    }
    if (updates.amount !== undefined && (!Number.isFinite(updates.amount) || Math.round(updates.amount * 100) <= 0)) {
      throw new Error('Income amount must be greater than zero.');
    }
    if (updates.date !== undefined && (!updates.date || !isValidCalendarDateString(updates.date))) {
      throw new Error('Please provide a valid income date.');
    }
    let nextPaymentMethod: Income['paymentMethod'] | undefined = undefined;
    const hasPaymentMethodUpdate = 'paymentMethod' in updates && updates.paymentMethod !== undefined;
    if (hasPaymentMethodUpdate) {
      if (isCreditCardPaymentMethod(updates.paymentMethod)) {
        throw new Error('Credit Card cannot be used as an income payment method. Choose Cash, Bank Transfer, or Digital Wallet.');
      }
      const sanitized = sanitizeIncomePaymentMethod(updates.paymentMethod);
      if (!sanitized) {
        throw new Error('Please select a valid income payment method (Cash, Bank Transfer, or Digital Wallet).');
      }
      nextPaymentMethod = sanitized;
    }
    const roundedAmount =
      updates.amount !== undefined ? Number(updates.amount.toFixed(2)) : undefined;

    const initialExistingIncome = memoryState.incomes.find(i => i.id === id);
    const linkedDebtId = resolveLinkedDebtId(initialExistingIncome);

    return withOptionalDebtLock(linkedDebtId, async () => {
      const existingIncome = memoryState.incomes.find(i => i.id === id);

      if ('debtRepaymentId' in updates && updates.debtRepaymentId !== existingIncome?.debtRepaymentId) {
        throw new Error('Cannot manually attach or detach a debt repayment link.');
      }

      if ('debtOriginId' in updates && updates.debtOriginId !== existingIncome?.debtOriginId) {
        throw new Error('Cannot manually attach or detach a debt origin link.');
      }

      if (
        existingIncome?.debtRepaymentId &&
        updates.source !== undefined &&
        updates.source.trim() !== 'Debt Collection'
      ) {
        throw new Error('Debt-linked income source must remain Debt Collection.');
      }
      if (
        existingIncome?.debtOriginId &&
        updates.source !== undefined &&
        updates.source.trim() !== 'Debt Borrowed'
      ) {
        throw new Error('Cash Borrowed income source must remain Debt Borrowed.');
      }
      if (
        existingIncome?.salaryPayoutId &&
        memoryState.salaryPayouts.some(p => p.id === existingIncome.salaryPayoutId)
      ) {
        throw new Error('This income entry is synced with a Salary Payout. Update or replace the payout in the Salary module instead.');
      }

      if (existingIncome?.debtRepaymentId && roundedAmount !== undefined) {
        const linkedRep = memoryState.debtRepayments.find(r => r.id === existingIncome.debtRepaymentId);
        const parentDebt = linkedRep ? memoryState.debts.find(d => d.id === linkedRep.debtId) : undefined;
        if (linkedRep && parentDebt) {
          const otherPaidCents = sumDebtPaidCents(parentDebt.id, linkedRep.id);
          const nextTotalCents = otherPaidCents + Math.round(roundedAmount * 100);
          const origCents = Math.round((Number(parentDebt.originalAmount) || 0) * 100);
          if (nextTotalCents > origCents) {
            throw new Error('Updated income amount exceeds the remaining balance of the linked debt.');
          }
        }
      }

      if (existingIncome?.debtOriginId && roundedAmount !== undefined) {
        const alreadyPaidCents = sumDebtPaidCents(existingIncome.debtOriginId);
        if (Math.round(roundedAmount * 100) < alreadyPaidCents) {
          throw new Error('Amount cannot be lower than the amount already repaid on the linked debt.');
        }
      }

    return withLiquidLedgerLock(async () => {
      const ctx = await requirePersistenceContext();

      if (existingIncome) {
        const nextAmt = roundedAmount ?? existingIncome.amount;
        const nextPm = hasPaymentMethodUpdate ? nextPaymentMethod : existingIncome.paymentMethod;
        const incomeCheck = validateIncomeUpdateLiquidSafety(
          getLiquidSnapshot(),
          existingIncome,
          nextAmt,
          nextPm
        );
        if (!incomeCheck.ok) {
          throw new Error(incomeCheck.error);
        }
      }

    if (ctx.mode === 'supabase') {
      const dbPayload: Record<string, any> = {};
      if (updates.title !== undefined) dbPayload.title = updates.title.trim();
      if (roundedAmount !== undefined) dbPayload.amount = roundedAmount;
      if (updates.source !== undefined) dbPayload.source = updates.source;
      if (updates.date !== undefined) dbPayload.income_date = updates.date;
      if (updates.time !== undefined) {
        dbPayload.income_time = normalizeDbTime(updates.time);
      }
      if (hasPaymentMethodUpdate) dbPayload.payment_method = nextPaymentMethod;
      if (updates.notes !== undefined) dbPayload.notes = updates.notes?.trim() ? updates.notes.trim() : null;

      if (Object.keys(dbPayload).length === 0) {
        return;
      }

      let { data, error } = await ctx.client
        .from('incomes')
        .update(dbPayload)
        .eq('id', id)
        .eq('user_id', ctx.user.id)
        .select()
        .single();

      if (error && 'payment_method' in dbPayload && isMissingColumnError(error, 'payment_method')) {
        updateSchemaDiagnostics({ missingIncomePaymentMethod: true });
        if (nextPaymentMethod && nextPaymentMethod !== 'Cash') {
          notifyListeners();
          throw new Error(
            `Cannot update income payment method to ${nextPaymentMethod} because public.incomes.payment_method is missing from the database. Apply migration 20261222_payment_method_accounting.sql and try again.`
          );
        }
        const { payment_method: _omitted, ...legacyPayload } = dbPayload;
        if (Object.keys(legacyPayload).length === 0) {
          throw new Error('Income payment method update requires the latest database migration.');
        }
        const retry = await ctx.client
          .from('incomes')
          .update(legacyPayload)
          .eq('id', id)
          .eq('user_id', ctx.user.id)
          .select()
          .single();
        data = retry.data;
        error = retry.error;
      } else if (!error && 'payment_method' in dbPayload) {
        updateSchemaDiagnostics({ missingIncomePaymentMethod: false });
      }

      if (error || !data) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not update income.'));
      }

      const confirmed = mapIncomeRow(data);
      memoryState.incomes = memoryState.incomes.map(i => (i.id === id ? confirmed : i));

      if (confirmed.debtRepaymentId) {
        const { data: repRow } = await ctx.client
          .from('debt_repayments')
          .select('*')
          .eq('id', confirmed.debtRepaymentId)
          .eq('user_id', ctx.user.id)
          .maybeSingle();
        if (repRow) {
          const mappedRep = mapDebtRepaymentRow(repRow);
          memoryState.debtRepayments = memoryState.debtRepayments.map(r =>
            r.id === mappedRep.id ? mappedRep : r
          );
          const { data: debtRow } = await ctx.client
            .from('debts')
            .select('*')
            .eq('id', mappedRep.debtId)
            .eq('user_id', ctx.user.id)
            .maybeSingle();
          if (debtRow) {
            const mappedDebt = mapDebtRow(debtRow);
            memoryState.debts = memoryState.debts.map(d => (d.id === mappedDebt.id ? mappedDebt : d));
          }
        }
      }

      if (confirmed.debtOriginId) {
        const { data: debtRow } = await ctx.client
          .from('debts')
          .select('*')
          .eq('id', confirmed.debtOriginId)
          .eq('user_id', ctx.user.id)
          .maybeSingle();
        if (debtRow) {
          const mappedDebt = mapDebtRow(debtRow);
          memoryState.debts = memoryState.debts.map(d => (d.id === mappedDebt.id ? mappedDebt : d));
        }
      }

      invalidateDashboardPeriodCache(true);
      notifyListeners();
      return;
    }

    memoryState.incomes = memoryState.incomes.map(i =>
      i.id === id
        ? {
            ...i,
            ...updates,
            ...(hasPaymentMethodUpdate ? { paymentMethod: nextPaymentMethod } : {})
          }
        : i
    );
    if (existingIncome?.debtRepaymentId) {
      const targetRep = memoryState.debtRepayments.find(r => r.id === existingIncome.debtRepaymentId);
      if (targetRep) {
        const nextAmount = roundedAmount !== undefined ? roundedAmount : targetRep.amount;
        const nextDate = updates.date !== undefined ? updates.date : targetRep.date;
        const nextNotes = updates.notes !== undefined ? updates.notes : targetRep.notes;
        memoryState.debtRepayments = memoryState.debtRepayments.map(r =>
          r.id === targetRep.id ? { ...r, amount: nextAmount, date: nextDate, notes: nextNotes } : r
        );
        const totalPaid = Number((sumDebtPaidCents(targetRep.debtId) / 100).toFixed(2));
        memoryState.debts = memoryState.debts.map(d =>
          d.id === targetRep.debtId ? { ...d, status: deriveDebtStatus(d.originalAmount, totalPaid) } : d
        );
      }
    }
    if (existingIncome?.debtOriginId) {
      const originDebtId = existingIncome.debtOriginId;
      const totalPaid = Number((sumDebtPaidCents(originDebtId) / 100).toFixed(2));
      memoryState.debts = memoryState.debts.map(d => {
        if (d.id !== originDebtId) return d;
        const nextAmount = roundedAmount !== undefined ? roundedAmount : d.originalAmount;
        return {
          ...d,
          originalAmount: nextAmount,
          date: updates.date !== undefined ? updates.date : d.date,
          notes: updates.notes !== undefined ? updates.notes.trim() : d.notes,
          status: deriveDebtStatus(nextAmount, totalPaid)
        };
      });
    }
    invalidateDashboardPeriodCache(true);
    notifyListeners();
    });
    });
  },

  async deleteIncome(id: string): Promise<void> {
    const initialExistingIncome = memoryState.incomes.find(i => i.id === id);
    const linkedDebtId = resolveLinkedDebtId(initialExistingIncome);

    return withOptionalDebtLock(linkedDebtId, async () => {
      const existingIncome = memoryState.incomes.find(i => i.id === id);
      if (
        existingIncome?.salaryPayoutId &&
        memoryState.salaryPayouts.some(p => p.id === existingIncome.salaryPayoutId)
      ) {
        throw new Error('This income entry is synced with a Salary Payout. Delete the payout in the Salary module instead.');
      }

      const ctx = await requirePersistenceContext();

      if (ctx.mode === 'supabase') {
        let { data, error } = await ctx.client
          .from('incomes')
          .delete()
          .eq('id', id)
          .eq('user_id', ctx.user.id)
          .select('id, debt_repayment_id, debt_origin_id');

        if (isMissingColumnError(error, 'debt_origin_id')) {
          const retry = await ctx.client
            .from('incomes')
            .delete()
            .eq('id', id)
            .eq('user_id', ctx.user.id)
            .select('id, debt_repayment_id');
          data = retry.data as any;
          error = retry.error;
        }

        if (error) {
          throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not delete income.'));
        }
        if (!data || data.length === 0) {
          throw new Error('Income record not found or could not be deleted.');
        }

        const deletedRepaymentId =
          typeof data[0]?.debt_repayment_id === 'string' && data[0].debt_repayment_id.trim()
            ? data[0].debt_repayment_id.trim()
            : existingIncome?.debtRepaymentId;

        const deletedOriginDebtId =
          typeof data[0]?.debt_origin_id === 'string' && data[0].debt_origin_id.trim()
            ? data[0].debt_origin_id.trim()
            : existingIncome?.debtOriginId;

        if (deletedRepaymentId) {
          const linkedRep = memoryState.debtRepayments.find(r => r.id === deletedRepaymentId);
          memoryState.debtRepayments = memoryState.debtRepayments.filter(r => r.id !== deletedRepaymentId);
          if (linkedRep) {
            const { data: debtRow } = await ctx.client
              .from('debts')
              .select('*')
              .eq('id', linkedRep.debtId)
              .eq('user_id', ctx.user.id)
              .maybeSingle();
            if (debtRow) {
              const mappedDebt = mapDebtRow(debtRow);
              memoryState.debts = memoryState.debts.map(d => (d.id === mappedDebt.id ? mappedDebt : d));
            }
          }
        }

        if (deletedOriginDebtId) {
          purgeDeletedDebtFromMemory(deletedOriginDebtId);
        }
      } else {
        if (existingIncome?.debtRepaymentId) {
          const linkedRep = memoryState.debtRepayments.find(r => r.id === existingIncome.debtRepaymentId);
          memoryState.debtRepayments = memoryState.debtRepayments.filter(
            r => r.id !== existingIncome.debtRepaymentId
          );
          if (linkedRep) {
            const totalPaid = Number((sumDebtPaidCents(linkedRep.debtId) / 100).toFixed(2));
            memoryState.debts = memoryState.debts.map(d =>
              d.id === linkedRep.debtId ? { ...d, status: deriveDebtStatus(d.originalAmount, totalPaid) } : d
            );
          }
        }
        if (existingIncome?.debtOriginId) {
          purgeDeletedDebtFromMemory(existingIncome.debtOriginId);
        }
      }

      memoryState.incomes = memoryState.incomes.filter(i => i.id !== id);
      invalidateDashboardPeriodCache(true);
      notifyListeners();
    });
  },

  // ATTENDANCE (Backed by public.attendance_records)
  getAttendance(): AttendanceRecord[] {
    return getCachedAttendance();
  },

  saveAttendance(records: AttendanceRecord[]) {
    memoryState.attendance = [...records];
    notifyListeners();
  },

  async upsertAttendanceRecord(record: Omit<AttendanceRecord, 'id'> & { id?: string }): Promise<AttendanceRecord> {
    if (!isValidCalendarDateString(record.date)) {
      throw new Error('Please provide a valid attendance date in YYYY-MM-DD format.');
    }
    const istTodayStr = getIstTodayString();
    if (isFutureIstDate(record.date)) {
      throw new Error('Attendance cannot be logged for future dates.');
    }

    if (record.dailyBaseSalary !== undefined && (!Number.isFinite(record.dailyBaseSalary) || record.dailyBaseSalary < 0)) {
      throw new Error('Daily salary cannot be negative.');
    }
    if (record.salaryOverrideAmount !== undefined && (!Number.isFinite(record.salaryOverrideAmount) || record.salaryOverrideAmount < 0)) {
      throw new Error('Salary override amount cannot be negative.');
    }
    if (record.dailyEarnedSalary !== undefined && (!Number.isFinite(record.dailyEarnedSalary) || record.dailyEarnedSalary < 0)) {
      throw new Error('Daily earned salary cannot be negative.');
    }

    const normalizedStatus = fromDbAttendanceStatus(record.status);
    const dbStatus = toDbAttendanceStatus(record.status);
    const salaryConfig = memoryState.settings.salaryConfig;
    const existingRecord =
      memoryState.attendance.find(r => r.date === record.date) ||
      (record.id ? memoryState.attendance.find(r => r.id === record.id) : undefined);

    const effectiveDayType: AttendanceDayType | undefined =
      normalizedStatus === 'Present'
        ? resolveAttendanceDayType(record.dayType ?? existingRecord?.dayType)
        : undefined;

    const effectiveDailyBase =
      record.dailyBaseSalary !== undefined
        ? Number(record.dailyBaseSalary)
        : existingRecord?.dailyBaseSalary !== undefined
          ? existingRecord.dailyBaseSalary
          : (salaryConfig.dailyBaseSalary ?? 0);

    const requestedOverrideEnabled =
      record.salaryOverrideEnabled !== undefined
        ? Boolean(record.salaryOverrideEnabled)
        : Boolean(existingRecord?.salaryOverrideEnabled);
    const effectiveOverrideEnabled = normalizedStatus === 'Present' && requestedOverrideEnabled;

    let effectiveOverrideAmount: number | undefined;
    if (effectiveOverrideEnabled) {
      const candidateOverride =
        record.salaryOverrideAmount !== undefined
          ? Number(record.salaryOverrideAmount)
          : existingRecord?.salaryOverrideAmount;
      if (candidateOverride === undefined || !Number.isFinite(candidateOverride) || candidateOverride < 0) {
        throw new Error('Manual salary override amount is required and cannot be negative.');
      }
      effectiveOverrideAmount = Number(candidateOverride.toFixed(2));
    }

    const effectiveAddon =
      normalizedStatus === 'Present'
        ? record.addonSalary !== undefined
          ? Number(record.addonSalary)
          : existingRecord?.addonSalary !== undefined
            ? existingRecord.addonSalary
            : 0
        : 0;
    if (effectiveAddon < 0 || !Number.isFinite(effectiveAddon)) {
      throw new Error('Add-on salary cannot be negative.');
    }

    const dailyRes = calculateDailyEarnedSalary(normalizedStatus, effectiveDayType ?? 'full_day', {
      dailyBaseSalary: effectiveDailyBase,
      addonSalary: effectiveAddon,
      addonEnabled: effectiveAddon > 0,
      salaryOverrideEnabled: effectiveOverrideEnabled,
      salaryOverrideAmount: effectiveOverrideAmount
    });

    // When editing an existing Present record without changing its status, dayType, rate, add-on, or override,
    // preserve its historical calculated_salary snapshot safely.
    const canPreserveExistingSnapshot =
      normalizedStatus === 'Present' &&
      existingRecord?.status === 'Present' &&
      typeof existingRecord.dailyEarnedSalary === 'number' &&
      Number.isFinite(existingRecord.dailyEarnedSalary) &&
      resolveAttendanceDayType(existingRecord) === effectiveDayType &&
      record.dailyBaseSalary === undefined &&
      record.addonSalary === undefined &&
      record.salaryOverrideEnabled === undefined &&
      record.salaryOverrideAmount === undefined &&
      record.dailyEarnedSalary === undefined;

    const effectiveEarnedSalary =
      normalizedStatus === 'Present'
        ? record.dailyEarnedSalary !== undefined
          ? Number(Math.max(0, record.dailyEarnedSalary).toFixed(2))
          : canPreserveExistingSnapshot
            ? Number(existingRecord!.dailyEarnedSalary!.toFixed(2))
            : dailyRes.dailyEarnedSalary
        : 0;

    const cleanNotes = deserializeAttendanceNotes(record.notes).notes;

    const processedRecordPayload: Omit<AttendanceRecord, 'id'> = {
      date: record.date,
      status: normalizedStatus,
      dayType: effectiveDayType,
      dailyBaseSalary: effectiveDailyBase,
      addonSalary: effectiveAddon,
      addonEnabled: effectiveAddon > 0,
      dailyEarnedSalary: effectiveEarnedSalary,
      notes: cleanNotes,
      checkInTime: undefined,
      checkOutTime: undefined,
      breakDurationMinutes: 0,
      calculatedHours: 0,
      extraHours: 0,
      extraHourRate: 0,
      overtimeEnabled: false,
      salaryOverrideEnabled: effectiveOverrideEnabled,
      salaryOverrideAmount: effectiveOverrideAmount
    };

    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const dbUpsertPayload = {
        user_id: ctx.user.id,
        attendance_date: record.date,
        status: dbStatus,
        day_type: toDbAttendanceDayType(normalizedStatus, effectiveDayType),
        check_in: null,
        check_out: null,
        break_minutes: 0,
        hours_worked: 0,
        extra_hours: 0,
        daily_base_salary: effectiveDailyBase,
        addon_salary: effectiveAddon,
        addon_enabled: effectiveAddon > 0,
        extra_hour_rate: 0,
        overtime_enabled: false,
        salary_override_enabled: effectiveOverrideEnabled,
        salary_override_amount: effectiveOverrideEnabled ? effectiveOverrideAmount! : null,
        calculated_salary: processedRecordPayload.dailyEarnedSalary,
        notes: serializeAttendanceNotes(cleanNotes)
      };
      const dedupKey = `attendance:upsert:${ctx.user.id}:${record.date}:${JSON.stringify(dbUpsertPayload)}`;

      return apiOptimization.coalesce(dedupKey, async () => {
        let { data, error } = await ctx.client
          .from('attendance_records')
          .upsert(dbUpsertPayload, { onConflict: 'user_id,attendance_date' })
          .select()
          .single();

        // Zero-downtime schema fallback if attendance_records.day_type migration has not been applied yet
        if (error && /day_type/i.test(`${error.message || ''} ${error.details || ''}`) && (error.code === 'PGRST204' || error.code === '42703' || /column/i.test(error.message || ''))) {
          const { day_type: _omitted, ...legacyPayload } = dbUpsertPayload;
          const fallbackPayload = {
            ...legacyPayload,
            notes: serializeAttendanceNotes(
              cleanNotes,
              normalizedStatus === 'Present' ? effectiveDayType : undefined
            )
          };
          const retryRes = await ctx.client
            .from('attendance_records')
            .upsert(fallbackPayload, { onConflict: 'user_id,attendance_date' })
            .select()
            .single();
          data = retryRes.data;
          error = retryRes.error;
        }

        if (error || !data) {
          const msg = error?.message || '';
          if (/future|current_date/i.test(msg)) {
            throw new Error(
              `Database rejected attendance date ${record.date} because the Supabase trigger/constraint enforces UTC CURRENT_DATE while the app uses IST (${istTodayStr}).`
            );
          }
          throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not save attendance record.'));
        }

        const confirmed = mapAttendanceRow(data);
        const existingIndex = memoryState.attendance.findIndex(
          r => r.id === confirmed.id || r.date === confirmed.date
        );
        if (existingIndex >= 0) {
          memoryState.attendance = memoryState.attendance.map((r, idx) =>
            idx === existingIndex ? confirmed : r
          );
        } else {
          memoryState.attendance = [confirmed, ...memoryState.attendance];
        }
        notifyListeners();
        return confirmed;
      });
    }

    const existingIndex = memoryState.attendance.findIndex(r => r.date === record.date);
    if (existingIndex >= 0) {
      const updatedRecord: AttendanceRecord = {
        ...memoryState.attendance[existingIndex],
        ...processedRecordPayload,
        id: memoryState.attendance[existingIndex].id
      };
      memoryState.attendance = memoryState.attendance.map((r, idx) =>
        idx === existingIndex ? updatedRecord : r
      );
      notifyListeners();
      return updatedRecord;
    }

    const newRecord: AttendanceRecord = {
      ...processedRecordPayload,
      id: record.id || ('att_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4))
    };
    memoryState.attendance = [newRecord, ...memoryState.attendance];
    notifyListeners();
    return newRecord;
  },

  async deleteAttendanceRecord(id: string): Promise<void> {
    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const { data, error } = await ctx.client
        .from('attendance_records')
        .delete()
        .eq('id', id)
        .eq('user_id', ctx.user.id)
        .select('id');

      if (error) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not delete attendance record.'));
      }
      if (!data || data.length === 0) {
        throw new Error('Attendance record not found or could not be deleted.');
      }
    }

    memoryState.attendance = memoryState.attendance.filter(r => r.id !== id);
    notifyListeners();
  },

  // SAVINGS GOALS & TRANSACTIONS (Backed by public.savings_goals & public.savings_transactions)
  getSavingsGoals(): SavingsGoal[] {
    return getCachedSavingsGoals();
  },

  saveSavingsGoals(goals: SavingsGoal[]) {
    memoryState.savingsGoals = [...goals];
    notifyListeners();
  },

  async addSavingsGoal(
    goal: Omit<SavingsGoal, 'id' | 'createdAt' | 'currentAmount'> & {
      initialDeposit?: number;
      initialDepositDate?: string;
      sourceAccount?: LiquidAccountKey;
    }
  ): Promise<SavingsGoal> {
    if (!goal.name || !goal.name.trim()) {
      throw new Error('Savings fund name is required.');
    }
    if (!Number.isFinite(goal.targetAmount) || goal.targetAmount < 0) {
      throw new Error('Target amount must be a valid non-negative number.');
    }
    if (goal.initialDeposit !== undefined && (!Number.isFinite(goal.initialDeposit) || goal.initialDeposit < 0)) {
      throw new Error('Initial deposit must be a valid non-negative number.');
    }
    if (goal.targetDate && !isValidCalendarDateString(goal.targetDate)) {
      throw new Error('Please provide a valid target date.');
    }
    if (goal.initialDepositDate && !isValidCalendarDateString(goal.initialDepositDate)) {
      throw new Error('Please provide a valid initial deposit date.');
    }

    const roundedTargetAmount = Number(goal.targetAmount.toFixed(2));
    const roundedInitialDeposit =
      goal.initialDeposit !== undefined ? Number(goal.initialDeposit.toFixed(2)) : undefined;

    const ctx = await requirePersistenceContext();

    const normalizedInitialSource =
      roundedInitialDeposit && roundedInitialDeposit > 0
        ? normalizeSavingsSourceAccount(goal.sourceAccount)
        : null;
    if (
      roundedInitialDeposit &&
      roundedInitialDeposit > 0 &&
      goal.sourceAccount !== undefined &&
      goal.sourceAccount !== null &&
      !normalizedInitialSource
    ) {
      throw new Error('Please choose a valid funding account (Cash, Bank, or Digital Wallet).');
    }

    if (roundedInitialDeposit && roundedInitialDeposit > 0) {
      const depositCheck = validateSavingsDepositSufficiency(
        getLiquidSnapshot(),
        roundedInitialDeposit,
        normalizedInitialSource
      );
      if (!depositCheck.ok) {
        throw new Error(depositCheck.error);
      }
    }

    if (ctx.mode === 'supabase') {
      const insertPayload: Record<string, any> = {
        user_id: ctx.user.id,
        name: goal.name.trim(),
        target_amount: roundedTargetAmount,
        target_date: goal.targetDate || null,
        notes: goal.description ? goal.description.trim() : null
      };
      if (goal.color !== undefined) {
        insertPayload.color = goal.color || null;
      }

      const { data: dbGoal, error } = await ctx.client
        .from('savings_goals')
        .insert(insertPayload)
        .select()
        .single();

      if (error || !dbGoal) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not create savings fund.'));
      }

      const confirmedGoal = mapSavingsGoalRow(dbGoal);
      memoryState.savingsGoals = [confirmedGoal, ...memoryState.savingsGoals];

      if (goal.initialDeposit && goal.initialDeposit > 0) {
        try {
          await this.addSavingsTransaction({
            savingsGoalId: confirmedGoal.id,
            amount: goal.initialDeposit,
            type: 'deposit',
            date: goal.initialDepositDate || getTodayString(),
            sourceAccount: normalizedInitialSource,
            note: 'Initial deposit'
          });
        } catch (txErr) {
          // Roll back created savings goal so partial failure does not leave an empty fund silently
          await ctx.client.from('savings_goals').delete().eq('id', confirmedGoal.id).eq('user_id', ctx.user.id);
          memoryState.savingsGoals = memoryState.savingsGoals.filter(g => g.id !== confirmedGoal.id);
          notifyListeners();
          throw txErr;
        }
      } else {
        notifyListeners();
      }

      return memoryState.savingsGoals.find(g => g.id === confirmedGoal.id) || confirmedGoal;
    }

    const newGoal: SavingsGoal = {
      name: goal.name.trim(),
      targetAmount: goal.targetAmount,
      targetDate: goal.targetDate,
      description: goal.description,
      color: goal.color,
      id: 'sg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      currentAmount: 0,
      createdAt: getTodayString()
    };
    memoryState.savingsGoals = [newGoal, ...memoryState.savingsGoals];

    if (goal.initialDeposit && goal.initialDeposit > 0) {
      await this.addSavingsTransaction({
        savingsGoalId: newGoal.id,
        amount: goal.initialDeposit,
        type: 'deposit',
        date: goal.initialDepositDate || getTodayString(),
        sourceAccount: normalizedInitialSource,
        note: 'Initial deposit'
      });
    } else {
      notifyListeners();
    }

    return memoryState.savingsGoals.find(g => g.id === newGoal.id) || newGoal;
  },

  async updateSavingsGoal(id: string, updates: Partial<SavingsGoal>): Promise<void> {
    if (updates.name !== undefined && !updates.name.trim()) {
      throw new Error('Savings fund name is required.');
    }
    if (updates.targetAmount !== undefined && (!Number.isFinite(updates.targetAmount) || updates.targetAmount < 0)) {
      throw new Error('Target amount must be a valid non-negative number.');
    }
    if (updates.targetDate && !isValidCalendarDateString(updates.targetDate)) {
      throw new Error('Please provide a valid target date.');
    }
    const roundedTargetAmount =
      updates.targetAmount !== undefined ? Number(updates.targetAmount.toFixed(2)) : undefined;

    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const dbPayload: Record<string, any> = {};
      if (updates.name !== undefined) dbPayload.name = updates.name.trim();
      if (roundedTargetAmount !== undefined) dbPayload.target_amount = roundedTargetAmount;
      if (updates.targetDate !== undefined) dbPayload.target_date = updates.targetDate || null;
      if (updates.description !== undefined) dbPayload.notes = updates.description ? updates.description.trim() : null;
      if (updates.color !== undefined) dbPayload.color = updates.color || null;

      if (Object.keys(dbPayload).length === 0) {
        return;
      }
      dbPayload.updated_at = new Date().toISOString();

      const { data, error } = await ctx.client
        .from('savings_goals')
        .update(dbPayload)
        .eq('id', id)
        .eq('user_id', ctx.user.id)
        .select()
        .single();

      if (error || !data) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not update savings fund.'));
      }

      const confirmed = mapSavingsGoalRow(data);
      memoryState.savingsGoals = memoryState.savingsGoals.map(g => (g.id === id ? confirmed : g));
      notifyListeners();
      return;
    }

    memoryState.savingsGoals = memoryState.savingsGoals.map(g => (g.id === id ? { ...g, ...updates } : g));
    notifyListeners();
  },

  async deleteSavingsGoal(id: string): Promise<void> {
    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const { data, error } = await ctx.client
        .from('savings_goals')
        .delete()
        .eq('id', id)
        .eq('user_id', ctx.user.id)
        .select('id');

      if (error) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not delete savings fund.'));
      }
      if (!data || data.length === 0) {
        throw new Error('Savings fund not found or could not be deleted.');
      }
    }

    memoryState.savingsGoals = memoryState.savingsGoals.filter(g => g.id !== id);
    memoryState.savingsTransactions = memoryState.savingsTransactions.filter(t => t.savingsGoalId !== id);
    notifyListeners();
  },

  getSavingsTransactions(): SavingsTransaction[] {
    return getCachedSavingsTransactions();
  },

  saveSavingsTransactions(txs: SavingsTransaction[]) {
    memoryState.savingsTransactions = [...txs];
    notifyListeners();
  },

  async addSavingsTransaction(tx: Omit<SavingsTransaction, 'id' | 'createdAt'>): Promise<SavingsTransaction> {
    if (!Number.isFinite(tx.amount) || Math.round(tx.amount * 100) <= 0) {
      throw new Error('Transaction amount must be greater than zero.');
    }
    if (!tx.date || !isValidCalendarDateString(tx.date)) {
      throw new Error('Please provide a valid transaction date.');
    }
    const roundedAmount = Number(tx.amount.toFixed(2));
    const normalizedTxType = String(tx.type || '').trim().toLowerCase();
    if (normalizedTxType !== 'deposit' && normalizedTxType !== 'withdrawal') {
      throw new Error(`Unsupported savings transaction type: ${String(tx.type)}`);
    }

    const normalizedSource = normalizeSavingsSourceAccount(tx.sourceAccount);
    if (tx.sourceAccount !== undefined && tx.sourceAccount !== null && !normalizedSource) {
      throw new Error('Please choose a valid account (Cash, Bank, or Digital Wallet).');
    }

    const targetGoal = memoryState.savingsGoals.find(g => g.id === tx.savingsGoalId);
    if (!targetGoal) {
      throw new Error('Savings goal fund not found.');
    }

    return withLiquidLedgerLock(async () => {
      const ctx = await requirePersistenceContext();

      const latestGoal = memoryState.savingsGoals.find(g => g.id === tx.savingsGoalId);
      if (!latestGoal) {
        throw new Error('Savings goal fund not found.');
      }
      if (normalizedTxType === 'withdrawal' && roundedAmount > latestGoal.currentAmount + 0.001) {
        throw new Error('Withdrawal amount exceeds available balance.');
      }
      if (normalizedTxType === 'deposit') {
        const depositCheck = validateSavingsDepositSufficiency(
          getLiquidSnapshot(),
          roundedAmount,
          normalizedSource
        );
        if (!depositCheck.ok) {
          throw new Error(depositCheck.error);
        }
      }

    if (ctx.mode === 'supabase') {
      const knownTxIds = new Set(memoryState.savingsTransactions.map(t => t.id));
      const trimmedNote = tx.note?.trim() ? tx.note.trim() : null;
      const requestStartedMs = Date.now();
      const insertPayload: Record<string, any> = {
        savings_goal_id: tx.savingsGoalId,
        user_id: ctx.user.id,
        transaction_type: normalizedTxType,
        amount: roundedAmount,
        transaction_date: tx.date,
        notes: trimmedNote
      };
      if (normalizedSource) {
        insertPayload.source_account = normalizedSource;
      }

      let dbTx: any = null;
      let error: any = null;
      try {
        const res = await ctx.client
          .from('savings_transactions')
          .insert(insertPayload)
          .select()
          .single();
        dbTx = res.data;
        error = res.error;
      } catch (thrown) {
        error = thrown;
      }

      if (error && insertPayload.source_account && isMissingColumnError(error, 'source_account')) {
        missingSavingsSourceAccountFlag = true;
        throw new Error(
          'Database migration 20261224_savings_source_account.sql is required before assigning a funding or destination account to Goals & Savings transactions.'
        );
      }
      if (!error && dbTx && insertPayload.source_account) {
        missingSavingsSourceAccountFlag = false;
      }

      if ((error || !dbTx) && ['abort', 'timeout', 'network'].includes(classifyFetchError(error))) {
        try {
          let checkQuery: any = ctx.client
            .from('savings_transactions')
            .select('*')
            .eq('user_id', ctx.user.id)
            .eq('savings_goal_id', tx.savingsGoalId)
            .eq('transaction_date', tx.date)
            .order('created_at', { ascending: false });
          if (typeof checkQuery.limit === 'function') {
            checkQuery = checkQuery.limit(10);
          }
          const { data: recentRows, error: checkErr } = await checkQuery;
          if (!checkErr && Array.isArray(recentRows)) {
            const matched = recentRows.find((row: any) => {
              if (!row || !row.id || knownTxIds.has(row.id)) return false;
              const amtMatch = Math.abs(Number(row.amount) - tx.amount) < 0.005;
              const typeMatch = String(row.transaction_type || '').toLowerCase() === normalizedTxType;
              const createdMs = row.created_at ? Date.parse(row.created_at) : NaN;
              const recentEnough = !Number.isFinite(createdMs) || createdMs >= requestStartedMs - 300000;
              return amtMatch && typeMatch && recentEnough;
            });
            if (matched) {
              dbTx = matched;
              error = null;
            }
          }
        } catch {
          // Keep original abort/timeout error
        }
      }

      if (error || !dbTx) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not record savings transaction.'));
      }

      const confirmedTx = mapSavingsTxRow(dbTx);
      memoryState.savingsTransactions = [
        confirmedTx,
        ...memoryState.savingsTransactions.filter(t => t.id !== confirmedTx.id)
      ];

      // Reconcile balance and linked Goal trigger state (current_balance, progress_percentage, status, completed_at)
      const [sgRefresh, goalRefresh] = await Promise.all([
        ctx.client
          .from('savings_goals')
          .select('*')
          .eq('id', tx.savingsGoalId)
          .eq('user_id', ctx.user.id)
          .single(),
        ctx.client
          .from('goals')
          .select('*')
          .eq('savings_goal_id', tx.savingsGoalId)
          .eq('user_id', ctx.user.id)
      ]);

      if (sgRefresh.error || !sgRefresh.data) {
        throw new Error(sanitizeDatabaseErrorMessage(sgRefresh.error, 'Transaction saved, but failed to refresh database-maintained savings balance.'));
      }

      const mappedGoal = mapSavingsGoalRow(sgRefresh.data);
      memoryState.savingsGoals = memoryState.savingsGoals.map(g =>
        g.id === mappedGoal.id ? mappedGoal : g
      );

      if (!goalRefresh.error && goalRefresh.data) {
        const refreshedRows = Array.isArray(goalRefresh.data) ? goalRefresh.data : [goalRefresh.data];
        for (const row of refreshedRows) {
          if (!row || isDbRowArchived(row)) continue;
          const mappedLinkedGoal = mapGoalRow(row);
          memoryState.goals = memoryState.goals.map(g =>
            g.id === mappedLinkedGoal.id ? mappedLinkedGoal : g
          );
        }
      }

      notifyListeners();
      return confirmedTx;
    }

    const newTx: SavingsTransaction = {
      ...tx,
      sourceAccount: normalizedSource,
      id: 'stx_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      createdAt: getTodayString()
    };
    memoryState.savingsTransactions = [newTx, ...memoryState.savingsTransactions];

    const delta = tx.type === 'deposit' ? tx.amount : -tx.amount;
    const updatedAmount = Math.max(0, Number(((targetGoal.currentAmount || 0) + delta).toFixed(2)));
    memoryState.savingsGoals = memoryState.savingsGoals.map(g =>
      g.id === targetGoal.id ? { ...g, currentAmount: updatedAmount } : g
    );
    memoryState.goals = memoryState.goals.map(g => {
      if (g.savingsGoalId !== targetGoal.id) return g;
      const target = g.targetAmount || 0;
      const pct = target > 0 ? Math.min(100, Math.round((updatedAmount / target) * 100)) : 0;
      const isCompleted = target > 0 && updatedAmount >= target;
      return {
        ...g,
        progressPercentage: pct,
        status: isCompleted ? 'Completed' : updatedAmount > 0 ? 'In Progress' : 'Not Started',
        completedAt: isCompleted ? (g.completedAt || getTodayString()) : undefined
      };
    });

    notifyListeners();
    return newTx;
    });
  },

  async deleteSavingsTransaction(id: string): Promise<void> {
    const targetTx = memoryState.savingsTransactions.find(t => t.id === id);
    if (!targetTx) {
      throw new Error('Savings transaction not found.');
    }

    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const { data, error } = await ctx.client
        .from('savings_transactions')
        .delete()
        .eq('id', id)
        .eq('user_id', ctx.user.id)
        .select('id');

      if (error) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not delete savings transaction.'));
      }
      if (!data || data.length === 0) {
        throw new Error('Savings transaction not found or could not be deleted.');
      }

      memoryState.savingsTransactions = memoryState.savingsTransactions.filter(t => t.id !== id);

      const [sgRefresh, goalRefresh] = await Promise.all([
        ctx.client
          .from('savings_goals')
          .select('*')
          .eq('id', targetTx.savingsGoalId)
          .eq('user_id', ctx.user.id)
          .single(),
        ctx.client
          .from('goals')
          .select('*')
          .eq('savings_goal_id', targetTx.savingsGoalId)
          .eq('user_id', ctx.user.id)
      ]);

      if (sgRefresh.error || !sgRefresh.data) {
        throw new Error(sanitizeDatabaseErrorMessage(sgRefresh.error, 'Transaction deleted, but failed to refresh database-maintained savings balance.'));
      }

      const mappedGoal = mapSavingsGoalRow(sgRefresh.data);
      memoryState.savingsGoals = memoryState.savingsGoals.map(g =>
        g.id === mappedGoal.id ? mappedGoal : g
      );

      if (!goalRefresh.error && goalRefresh.data) {
        const refreshedRows = Array.isArray(goalRefresh.data) ? goalRefresh.data : [goalRefresh.data];
        for (const row of refreshedRows) {
          if (!row || isDbRowArchived(row)) continue;
          const mappedLinkedGoal = mapGoalRow(row);
          memoryState.goals = memoryState.goals.map(g =>
            g.id === mappedLinkedGoal.id ? mappedLinkedGoal : g
          );
        }
      }

      notifyListeners();
      return;
    }

    memoryState.savingsTransactions = memoryState.savingsTransactions.filter(t => t.id !== id);
    const goal = memoryState.savingsGoals.find(g => g.id === targetTx.savingsGoalId);
    if (goal) {
      const reverseDelta = targetTx.type === 'deposit' ? -targetTx.amount : targetTx.amount;
      const updatedAmount = Math.max(0, Number(((goal.currentAmount || 0) + reverseDelta).toFixed(2)));
      memoryState.savingsGoals = memoryState.savingsGoals.map(g =>
        g.id === goal.id ? { ...g, currentAmount: updatedAmount } : g
      );
      memoryState.goals = memoryState.goals.map(g => {
        if (g.savingsGoalId !== goal.id) return g;
        const target = g.targetAmount || 0;
        const pct = target > 0 ? Math.min(100, Math.round((updatedAmount / target) * 100)) : 0;
        const isCompleted = target > 0 && updatedAmount >= target;
        return {
          ...g,
          progressPercentage: pct,
          status: isCompleted ? 'Completed' : updatedAmount > 0 ? 'In Progress' : 'Not Started',
          completedAt: isCompleted ? (g.completedAt || getTodayString()) : undefined
        };
      });
    }
    notifyListeners();
  },

  // SALARY PAYOUTS (Backed by RPCs xos_record_salary_payout & xos_delete_salary_payout)
  getSalaryPayouts(): SalaryPayout[] {
    return getCachedSalaryPayouts();
  },

  saveSalaryPayouts(payouts: SalaryPayout[]) {
    memoryState.salaryPayouts = [...payouts];
    notifyListeners();
  },

  getPayoutByPeriod(periodMonthOrStart: string): SalaryPayout | undefined {
    return memoryState.salaryPayouts.find(
      p => p.periodStart === periodMonthOrStart || p.periodStart.startsWith(periodMonthOrStart)
    );
  },

  async recordSalaryPayout(
    payout: Omit<SalaryPayout, 'id' | 'createdAt' | 'updatedAt'>,
    syncToIncome: boolean = true,
    allowReplace: boolean = false
  ): Promise<SalaryPayout> {
    if (!Number.isFinite(payout.amountPaid) || Math.round(payout.amountPaid * 100) <= 0) {
      throw new Error('Payout amount must be greater than zero.');
    }
    if (!payout.periodStart || !isValidCalendarDateString(payout.periodStart)) {
      throw new Error('Please provide a valid payout period start date.');
    }
    if (!payout.periodEnd || !isValidCalendarDateString(payout.periodEnd)) {
      throw new Error('Please provide a valid payout period end date.');
    }
    if (payout.periodStart > payout.periodEnd) {
      throw new Error('Payout period start date cannot be after the end date.');
    }
    if (
      !payout.paidAt ||
      (/^\d{4}-\d{2}-\d{2}$/.test(payout.paidAt)
        ? !isValidCalendarDateString(payout.paidAt)
        : Number.isNaN(Date.parse(payout.paidAt)))
    ) {
      throw new Error('Please provide a valid payout date.');
    }

    const roundedAmountPaid = Number(payout.amountPaid.toFixed(2));
    const matchingPayouts = memoryState.salaryPayouts.filter(
      p => p.periodStart === payout.periodStart && p.periodEnd === payout.periodEnd
    );
    if (matchingPayouts.length > 0 && !allowReplace) {
      throw new Error(`A salary payout for period "${payout.periodStart.slice(0, 7)}" already exists. Cannot record duplicate payout.`);
    }

    const ctx = await requirePersistenceContext();
    const periodLabel = payout.periodStart.slice(0, 7);
    const { paidAtIso, localDate, localTime } = localDateInputToUtcIso(payout.paidAt);
    const incomeTitle = `Salary Payout (${periodLabel})`;
    const incomeNotes = payout.notes?.trim()
      ? payout.notes.trim()
      : `Recorded via Salary Module (${periodLabel})`;

    if (ctx.mode === 'supabase') {
      const { data: rpcResult, error: rpcError } = await ctx.client.rpc('xos_record_salary_payout', {
        p_period_start: payout.periodStart,
        p_period_end: payout.periodEnd,
        p_amount_paid: roundedAmountPaid,
        p_paid_at: paidAtIso,
        p_notes: payout.notes?.trim() ? payout.notes.trim() : null,
        p_sync_to_income: syncToIncome,
        p_income_date: localDate,
        p_income_time: localTime,
        p_income_title: incomeTitle,
        p_income_notes: incomeNotes,
        p_replace_existing: allowReplace
      });

      if (rpcError || !rpcResult || !rpcResult.payout) {
        const rawMsg = rpcError?.message || '';
        if (rpcError?.code === '23505' || rawMsg.toLowerCase().includes('already exists') || rawMsg.toLowerCase().includes('duplicate')) {
          throw new Error(`A salary payout for period "${periodLabel}" already exists. Enable replace existing or delete the previous payout first.`);
        }
        throw new Error(sanitizeDatabaseErrorMessage(rpcError, 'Database error: Could not record salary payout.'));
      }

      const confirmedPayout = mapSalaryPayoutRow(rpcResult.payout);
      const confirmedIncome = rpcResult.income ? mapIncomeRow(rpcResult.income) : null;

      const replacedIds = new Set(matchingPayouts.map(p => p.id));
      let nextIncomes = memoryState.incomes.filter(
        i => !i.salaryPayoutId || !replacedIds.has(i.salaryPayoutId)
      );
      if (confirmedIncome) {
        nextIncomes = [confirmedIncome, ...nextIncomes.filter(i => i.id !== confirmedIncome.id)];
      }
      memoryState.incomes = nextIncomes;

      const nextPayouts = memoryState.salaryPayouts.filter(
        p => p.id !== confirmedPayout.id && !replacedIds.has(p.id)
      );
      memoryState.salaryPayouts = [confirmedPayout, ...nextPayouts];

      if (confirmedIncome || replacedIds.size > 0) {
        invalidateDashboardPeriodCache(true);
      }
      notifyListeners();
      return confirmedPayout;
    }

    // Local / demo / test-runner mode
    let remainingPayouts = memoryState.salaryPayouts;
    if (matchingPayouts.length > 0 && allowReplace) {
      const replacedIds = new Set(matchingPayouts.map(p => p.id));
      memoryState.incomes = memoryState.incomes.filter(
        i => !i.salaryPayoutId || !replacedIds.has(i.salaryPayoutId)
      );
      remainingPayouts = memoryState.salaryPayouts.filter(p => !replacedIds.has(p.id));
    }

    const newPayout: SalaryPayout = {
      ...payout,
      paidAt: localDate,
      id: 'sp_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4)
    };

    if (syncToIncome) {
      const newIncome: Income = {
        title: incomeTitle,
        amount: payout.amountPaid,
        source: 'Salary' as IncomeSource,
        date: localDate,
        notes: incomeNotes,
        salaryPayoutId: newPayout.id,
        id: 'i_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
        createdAt: getTodayString()
      };
      memoryState.incomes = [newIncome, ...memoryState.incomes];
    }

    memoryState.salaryPayouts = [newPayout, ...remainingPayouts];
    if (syncToIncome || matchingPayouts.length > 0) {
      invalidateDashboardPeriodCache(true);
    }
    notifyListeners();
    return newPayout;
  },

  async deleteSalaryPayout(id: string): Promise<void> {
    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const { error: rpcError } = await ctx.client.rpc('xos_delete_salary_payout', {
        p_payout_id: id
      });

      if (rpcError) {
        throw new Error(sanitizeDatabaseErrorMessage(rpcError, 'Database error: Could not delete salary payout.'));
      }
    }

    memoryState.incomes = memoryState.incomes.filter(i => i.salaryPayoutId !== id);
    memoryState.salaryPayouts = memoryState.salaryPayouts.filter(p => p.id !== id);
    invalidateDashboardPeriodCache(true);
    notifyListeners();
  },

  // DEBTS & REPAYMENTS (Backed by public.debts, public.debt_repayments & RPCs)
  getDebts(): DebtRecord[] {
    return getCachedDebts();
  },

  getDebtRepayments(): DebtRepayment[] {
    return getCachedDebtRepayments();
  },

  saveDebts(debts: DebtRecord[]) {
    memoryState.debts = [...debts];
    notifyListeners();
  },

  saveDebtRepayments(repayments: DebtRepayment[]) {
    memoryState.debtRepayments = [...repayments];
    notifyListeners();
  },

  async addDebt(input: CreateDebtInput): Promise<DebtRecord> {
    const personName = String(input.personName || '').trim();
    if (!personName) {
      throw new Error('Person or lender/borrower name is required.');
    }
    if (!Number.isFinite(input.originalAmount) || Math.round(input.originalAmount * 100) <= 0) {
      throw new Error('Debt amount must be greater than zero.');
    }
    if (!input.date || !isValidCalendarDateString(input.date)) {
      throw new Error('Please provide a valid date.');
    }
    if (input.dueDate && !isValidCalendarDateString(input.dueDate)) {
      throw new Error('Please provide a valid due date.');
    }

    const direction: DebtDirection = input.direction === 'receive' ? 'receive' : 'pay';
    if (
      direction === 'receive' &&
      (input.debtType === 'cash_borrowed' || input.debtType === 'credit_purchase' || input.debtType === 'legacy')
    ) {
      throw new Error('Cash Borrowed and legacy payable types only apply to Money to Pay debts.');
    }
    if (
      direction === 'pay' &&
      (input.debtType === 'money_lent' || input.debtType === 'receivable')
    ) {
      throw new Error('Money Lent and Receivable types only apply to Money to Receive debts.');
    }
    const debtType: DebtType = normalizeDebtType(direction, input.debtType);
    const roundedAmount = Number(input.originalAmount.toFixed(2));
    const notes = input.notes?.trim() || '';
    const itemTitle =
      debtType === 'item_debt'
        ? input.itemTitle?.trim()
        : debtType === 'credit_purchase'
          ? (input.itemTitle?.trim() || `Credit Purchase: ${personName}`)
          : undefined;
    const expenseCategory: ExpenseCategory | undefined =
      debtType === 'item_debt' || debtType === 'credit_purchase'
        ? ((input.expenseCategory?.trim() || '') as ExpenseCategory)
        : undefined;

    if (debtType === 'item_debt') {
      if (!itemTitle) {
        throw new Error('Item name is required for item purchase debts.');
      }
      const lowerCat = (expenseCategory || '').trim().toLowerCase();
      if (!lowerCat || lowerCat === 'debt' || lowerCat === 'money') {
        throw new Error('Item debt category must be a valid item category instead of Money or Debt.');
      }
    }
    if (debtType === 'credit_purchase') {
      const resolvedCreditCategory = (expenseCategory || 'Other') as ExpenseCategory;
      if (resolvedCreditCategory.trim().toLowerCase() === 'debt') {
        throw new Error('Credit Purchase expense category cannot be Debt; choose the actual item expense category.');
      }
    }
    const finalExpenseCategory: ExpenseCategory | undefined =
      debtType === 'credit_purchase'
        ? ((expenseCategory || 'Other') as ExpenseCategory)
        : expenseCategory;

    const paymentMethod: PaymentMethod =
      input.paymentMethod || (debtType === 'credit_purchase' ? 'Credit Card' : 'Cash');
    const incomePaymentMethod = sanitizeIncomePaymentMethod(paymentMethod) || 'Cash';
    const currentTime = new Date().toTimeString().slice(0, 5);
    const idempotencyKey =
      input.idempotencyKey?.trim() ||
      `debt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    if (input.idempotencyKey?.trim()) {
      const existingReplay = memoryState.debts.find(d => d.idempotencyKey === idempotencyKey);
      if (existingReplay) {
        return existingReplay;
      }
    }

    return withLiquidLedgerLock(async () => {
      const ctx = await requirePersistenceContext();

      if (debtType === 'money_lent') {
        const debtCheck = validateDebtLiquidSufficiency(getLiquidSnapshot(), {
          kind: 'money_lent',
          amount: roundedAmount,
          paymentMethod
        });
        if (!debtCheck.ok) {
          throw new Error(debtCheck.error);
        }
      }

    if (ctx.mode === 'supabase') {
      if (
        debtType === 'cash_borrowed' ||
        debtType === 'money_lent' ||
        debtType === 'item_debt' ||
        debtType === 'credit_purchase'
      ) {
        const formattedTime = normalizeDbTime(currentTime);
        const maxRetries = 2;
        let rpcResult: any = null;
        let rpcError: any = null;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          rpcResult = null;
          rpcError = null;
          try {
            const res = await ctx.client.rpc('xos_create_debt_with_accounting', {
              p_person_name: personName,
              p_direction: direction,
              p_debt_type: debtType,
              p_original_amount: roundedAmount,
              p_debt_date: input.date,
              p_due_date: input.dueDate || null,
              p_notes: notes,
              p_item_title: itemTitle || null,
              p_expense_category: finalExpenseCategory || null,
              p_payment_method: paymentMethod,
              p_debt_time: formattedTime,
              p_idempotency_key: idempotencyKey
            });
            rpcResult = res.data;
            rpcError = res.error;
          } catch (thrown) {
            rpcError = thrown;
          }

          if (!rpcError && rpcResult && rpcResult.debt) {
            break;
          }

          const kind = classifyFetchError(rpcError);
          const status = Number((rpcError as any)?.status || (rpcError as any)?.statusCode || 0);
          const isTransient =
            kind === 'abort' ||
            kind === 'timeout' ||
            kind === 'network' ||
            status === 429 ||
            status >= 500;

          if (!isTransient || attempt === maxRetries) {
            break;
          }

          const delayMs = 250 * Math.pow(2, attempt) + Math.random() * 100;
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }

        if (rpcError || !rpcResult || !rpcResult.debt) {
          throw new Error(
            sanitizeDatabaseErrorMessage(rpcError, 'Database error: Could not save debt record.')
          );
        }

        const confirmedDebt = mapDebtRow(rpcResult.debt);
        if (!confirmedDebt.idempotencyKey && idempotencyKey) {
          confirmedDebt.idempotencyKey = idempotencyKey;
        }
        const confirmedIncome = rpcResult.income ? mapIncomeRow(rpcResult.income) : undefined;
        const confirmedExpense = rpcResult.expense ? mapExpenseRow(rpcResult.expense) : undefined;

        memoryState.debts = [
          confirmedDebt,
          ...memoryState.debts.filter(d => d.id !== confirmedDebt.id)
        ];
        if (confirmedIncome) {
          memoryState.incomes = [
            confirmedIncome,
            ...memoryState.incomes.filter(i => i.id !== confirmedIncome.id)
          ];
        }
        if (confirmedExpense) {
          memoryState.expenses = [
            confirmedExpense,
            ...memoryState.expenses.filter(e => e.id !== confirmedExpense.id)
          ];
        }

        invalidateDashboardPeriodCache(true);
        notifyListeners();
        return confirmedDebt;
      }

      const { data, error } = await ctx.client
        .from('debts')
        .insert({
          user_id: ctx.user.id,
          person_name: personName,
          direction,
          debt_type: debtType,
          original_amount: roundedAmount,
          debt_date: input.date,
          due_date: input.dueDate || null,
          notes,
          status: 'Pending',
          is_archived: false
        })
        .select()
        .single();

      if (error || !data) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not save debt record.'));
      }

      const confirmed = mapDebtRow(data);
      memoryState.debts = [confirmed, ...memoryState.debts.filter(d => d.id !== confirmed.id)];
      notifyListeners();
      return confirmed;
    }

    const suffix = Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const debtId = 'd_' + suffix;
    let originIncomeId: string | undefined;
    let originExpenseId: string | undefined;

    if (debtType === 'cash_borrowed') {
      originIncomeId = 'i_' + suffix;
      const newIncome: Income = {
        id: originIncomeId,
        title: `Debt Borrowed: ${personName}`,
        amount: roundedAmount,
        source: 'Debt Borrowed' as IncomeSource,
        date: input.date,
        time: currentTime,
        paymentMethod: incomePaymentMethod,
        notes: notes || `Cash borrowed from ${personName}`,
        debtOriginId: debtId,
        createdAt: getTodayString()
      };
      memoryState.incomes = [newIncome, ...memoryState.incomes];
    } else if (debtType === 'money_lent') {
      originExpenseId = 'e_' + suffix;
      const newExpense: Expense = {
        id: originExpenseId,
        title: `Money Lent: ${personName}`,
        amount: roundedAmount,
        category: 'Debt' as ExpenseCategory,
        date: input.date,
        time: currentTime,
        paymentMethod,
        notes: notes || `Money lent to ${personName}`,
        isRecurring: false,
        recurringFrequency: 'None',
        debtOriginId: debtId,
        createdAt: getTodayString()
      };
      memoryState.expenses = [newExpense, ...memoryState.expenses];
    } else if (debtType === 'credit_purchase') {
      originExpenseId = 'e_' + suffix;
      const newExpense: Expense = {
        id: originExpenseId,
        title: itemTitle!,
        amount: roundedAmount,
        category: finalExpenseCategory!,
        date: input.date,
        time: currentTime,
        paymentMethod,
        notes: notes || `Credit purchase from ${personName}`,
        isRecurring: false,
        recurringFrequency: 'None',
        debtOriginId: debtId,
        createdAt: getTodayString()
      };
      memoryState.expenses = [newExpense, ...memoryState.expenses];
    }

    const newDebt: DebtRecord = {
      id: debtId,
      personName,
      direction,
      debtType,
      itemTitle,
      expenseCategory: finalExpenseCategory,
      originIncomeId,
      originExpenseId,
      originalAmount: roundedAmount,
      date: input.date,
      dueDate: input.dueDate || undefined,
      notes,
      status: 'Pending',
      isArchived: false,
      idempotencyKey,
      createdAt: getTodayString()
    };

    memoryState.debts = [newDebt, ...memoryState.debts];
    if (originIncomeId || originExpenseId) {
      invalidateDashboardPeriodCache(true);
    }
    notifyListeners();
    return newDebt;
    });
  },

  async updateDebt(id: string, updates: UpdateDebtInput): Promise<DebtRecord> {
    if (updates.personName !== undefined && !updates.personName.trim()) {
      throw new Error('Person or lender/borrower name is required.');
    }
    if (updates.date !== undefined && (!updates.date || !isValidCalendarDateString(updates.date))) {
      throw new Error('Please provide a valid date.');
    }
    if (updates.dueDate && !isValidCalendarDateString(updates.dueDate)) {
      throw new Error('Please provide a valid due date.');
    }

    return withDebtLock(id, async () => {
      const existing = memoryState.debts.find(d => d.id === id);
      if (!existing) {
        throw new Error('Debt record not found.');
      }

      const linkedReps = memoryState.debtRepayments.filter(r => r.debtId === id);
      const totalPaidCents = sumDebtPaidCents(id);
      const totalPaid = Number((totalPaidCents / 100).toFixed(2));

      if (updates.originalAmount !== undefined) {
        if (!Number.isFinite(updates.originalAmount) || Math.round(updates.originalAmount * 100) <= 0) {
          throw new Error('Debt amount must be greater than zero.');
        }
        if (Math.round(updates.originalAmount * 100) < totalPaidCents) {
          throw new Error('Debt amount cannot be reduced below the amount already paid or received.');
        }
      }

      if (updates.direction !== undefined && updates.direction !== existing.direction && linkedReps.length > 0) {
        throw new Error('Cannot change direction after repayments or collections have already been recorded.');
      }

      const existingType = resolveDebtType(existing);
      if (
        updates.direction !== undefined &&
        updates.direction !== existing.direction &&
        (existingType === 'cash_borrowed' || existingType === 'money_lent' || existingType === 'credit_purchase')
      ) {
        throw new Error('Cannot change direction for linked Money or Credit Purchase records.');
      }

      const nextAmount =
        updates.originalAmount !== undefined
          ? Number(updates.originalAmount.toFixed(2))
          : existing.originalAmount;
      const nextStatus = deriveDebtStatus(nextAmount, totalPaid);
    const nextPersonName = updates.personName !== undefined ? updates.personName.trim() : existing.personName;
    const nextItemTitle =
      existingType === 'item_debt'
        ? (updates.itemTitle !== undefined ? updates.itemTitle.trim() : existing.itemTitle)
        : existingType === 'credit_purchase'
          ? (updates.itemTitle !== undefined
              ? updates.itemTitle.trim() || `Credit Purchase: ${nextPersonName}`
              : existing.itemTitle)
          : existing.itemTitle;
    const nextExpenseCategory =
      existingType === 'item_debt' || existingType === 'credit_purchase'
        ? (updates.expenseCategory !== undefined
            ? ((updates.expenseCategory.trim() || existing.expenseCategory || 'Other') as ExpenseCategory)
            : existing.expenseCategory)
        : existing.expenseCategory;

    if (existingType === 'item_debt') {
      if (!nextItemTitle) {
        throw new Error('Item name is required for item purchase debts.');
      }
      const lowerCat = (nextExpenseCategory || '').trim().toLowerCase();
      if (!lowerCat || lowerCat === 'debt' || lowerCat === 'money') {
        throw new Error('Item debt category must be a valid item category instead of Money or Debt.');
      }
    }
    if (
      existingType === 'credit_purchase' &&
      nextExpenseCategory &&
      nextExpenseCategory.trim().toLowerCase() === 'debt'
    ) {
      throw new Error('Credit Purchase expense category cannot be Debt; choose the actual item expense category.');
    }

    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const dbPayload: Record<string, any> = {};
      if (updates.personName !== undefined) dbPayload.person_name = nextPersonName;
      if (updates.direction !== undefined) dbPayload.direction = updates.direction;
      if (updates.originalAmount !== undefined) dbPayload.original_amount = nextAmount;
      if (updates.date !== undefined) dbPayload.debt_date = updates.date;
      if ('dueDate' in updates) dbPayload.due_date = updates.dueDate || null;
      if (updates.notes !== undefined) dbPayload.notes = updates.notes?.trim() || '';
      if (existingType === 'item_debt' || existingType === 'credit_purchase') {
        if (updates.itemTitle !== undefined) dbPayload.item_title = nextItemTitle;
        if (updates.expenseCategory !== undefined) dbPayload.expense_category = nextExpenseCategory;
      }

      if (Object.keys(dbPayload).length === 0) {
        return existing;
      }

      const { data, error } = await ctx.client
        .from('debts')
        .update(dbPayload)
        .eq('id', id)
        .eq('user_id', ctx.user.id)
        .select()
        .single();

      if (error || !data) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not update debt record.'));
      }

      const confirmed = mapDebtRow(data);
      memoryState.debts = memoryState.debts.map(d => (d.id === id ? confirmed : d));

      if (confirmed.originIncomeId) {
        const { data: incRow } = await ctx.client
          .from('incomes')
          .select('*')
          .eq('id', confirmed.originIncomeId)
          .eq('user_id', ctx.user.id)
          .maybeSingle();
        if (incRow) {
          const mappedInc = mapIncomeRow(incRow);
          memoryState.incomes = memoryState.incomes.map(i => (i.id === mappedInc.id ? mappedInc : i));
        }
        invalidateDashboardPeriodCache(true);
      }

      if (confirmed.originExpenseId) {
        const { data: expRow } = await ctx.client
          .from('expenses')
          .select('*')
          .eq('id', confirmed.originExpenseId)
          .eq('user_id', ctx.user.id)
          .maybeSingle();
        if (expRow) {
          const mappedExp = mapExpenseRow(expRow);
          memoryState.expenses = memoryState.expenses.map(e => (e.id === mappedExp.id ? mappedExp : e));
        }
        invalidateDashboardPeriodCache(true);
      }

      notifyListeners();
      return confirmed;
    }

    const updatedDebt: DebtRecord = {
      ...existing,
      ...updates,
      personName: nextPersonName,
      debtType: existingType,
      itemTitle: nextItemTitle,
      expenseCategory: nextExpenseCategory,
      originalAmount: nextAmount,
      dueDate: 'dueDate' in updates ? (updates.dueDate || undefined) : existing.dueDate,
      notes: updates.notes !== undefined ? updates.notes.trim() : existing.notes,
      status: nextStatus,
      updatedAt: getTodayString()
    };

    memoryState.debts = memoryState.debts.map(d => (d.id === id ? updatedDebt : d));
    if (existingType === 'cash_borrowed' && existing.originIncomeId) {
      const personChanged = updatedDebt.personName !== existing.personName;
      const prevDefaultTitle = `Debt Borrowed: ${existing.personName}`;
      const nextDefaultTitle = `Debt Borrowed: ${updatedDebt.personName}`;
      memoryState.incomes = memoryState.incomes.map(i =>
        i.id === existing.originIncomeId
          ? {
              ...i,
              title:
                personChanged || !i.title.trim() || i.title.trim() === prevDefaultTitle
                  ? nextDefaultTitle
                  : i.title,
              amount: updatedDebt.originalAmount,
              date: updatedDebt.date,
              notes: updatedDebt.notes || `Cash borrowed from ${updatedDebt.personName}`
            }
          : i
      );
      invalidateDashboardPeriodCache(true);
    } else if (existingType === 'money_lent' && existing.originExpenseId) {
      const personChanged = updatedDebt.personName !== existing.personName;
      const prevDefaultTitle = `Money Lent: ${existing.personName}`;
      const nextDefaultTitle = `Money Lent: ${updatedDebt.personName}`;
      memoryState.expenses = memoryState.expenses.map(e =>
        e.id === existing.originExpenseId
          ? {
              ...e,
              title:
                personChanged || !e.title.trim() || e.title.trim() === prevDefaultTitle
                  ? nextDefaultTitle
                  : e.title,
              amount: updatedDebt.originalAmount,
              category: 'Debt' as ExpenseCategory,
              date: updatedDebt.date,
              notes: updatedDebt.notes || `Money lent to ${updatedDebt.personName}`
            }
          : e
      );
      invalidateDashboardPeriodCache(true);
    } else if (existingType === 'credit_purchase' && existing.originExpenseId) {
      memoryState.expenses = memoryState.expenses.map(e =>
        e.id === existing.originExpenseId
          ? {
              ...e,
              title: updatedDebt.itemTitle || `Credit Purchase: ${updatedDebt.personName}`,
              amount: updatedDebt.originalAmount,
              category: updatedDebt.expenseCategory || e.category,
              date: updatedDebt.date,
              notes: updatedDebt.notes || `Credit purchase from ${updatedDebt.personName}`
            }
          : e
      );
      invalidateDashboardPeriodCache(true);
    }
      notifyListeners();
      return updatedDebt;
    });
  },

  async archiveDebt(id: string): Promise<void> {
    const existing = memoryState.debts.find(d => d.id === id);
    if (!existing) {
      throw new Error('Debt record not found.');
    }

    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const { data, error } = await ctx.client
        .from('debts')
        .update({
          is_archived: true,
          archived_at: new Date().toISOString()
        })
        .eq('id', id)
        .eq('user_id', ctx.user.id)
        .select()
        .single();

      if (error || !data) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not archive debt.'));
      }

      const confirmed = mapDebtRow(data);
      memoryState.debts = memoryState.debts.map(d => (d.id === id ? confirmed : d));
      notifyListeners();
      return;
    }

    memoryState.debts = memoryState.debts.map(d =>
      d.id === id ? { ...d, isArchived: true, archivedAt: new Date().toISOString() } : d
    );
    notifyListeners();
  },

  async unarchiveDebt(id: string): Promise<void> {
    const existing = memoryState.debts.find(d => d.id === id);
    if (!existing) {
      throw new Error('Debt record not found.');
    }

    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const { data, error } = await ctx.client
        .from('debts')
        .update({
          is_archived: false,
          archived_at: null
        })
        .eq('id', id)
        .eq('user_id', ctx.user.id)
        .select()
        .single();

      if (error || !data) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not restore debt.'));
      }

      const confirmed = mapDebtRow(data);
      memoryState.debts = memoryState.debts.map(d => (d.id === id ? confirmed : d));
      notifyListeners();
      return;
    }

    memoryState.debts = memoryState.debts.map(d =>
      d.id === id ? { ...d, isArchived: false, archivedAt: undefined } : d
    );
    notifyListeners();
  },

  async deleteDebt(id: string): Promise<void> {
    const existing = memoryState.debts.find(d => d.id === id);
    if (!existing) {
      throw new Error('Debt record not found.');
    }

    return withDebtLock(id, async () => {
      const ctx = await requirePersistenceContext();

      if (ctx.mode === 'supabase') {
        const { error } = await ctx.client.rpc('xos_delete_debt', {
          p_debt_id: id
        });
        if (error) {
          throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not delete debt.'));
        }
      }

      purgeDeletedDebtFromMemory(id, existing);
      invalidateDashboardPeriodCache(true);
      notifyListeners();
    });
  },

  async recordDebtTransaction(input: RecordDebtTransactionInput): Promise<{
    debt: DebtRecord;
    repayment: DebtRepayment;
    expense?: Expense;
    income?: Income;
    idempotentReplay?: boolean;
  }> {
    if (!input.debtId) {
      throw new Error('Debt ID is required.');
    }
    if (!Number.isFinite(input.amount) || Math.round(input.amount * 100) <= 0) {
      throw new Error('Transaction amount must be greater than zero.');
    }
    if (!input.date || !isValidCalendarDateString(input.date)) {
      throw new Error('Please provide a valid transaction date.');
    }

    const roundedAmount = Number(input.amount.toFixed(2));
    const paymentMethod: PaymentMethod = input.paymentMethod || 'Cash';
    const notes = input.notes?.trim() || '';
    const currentTime = input.time || new Date().toTimeString().slice(0, 5);
    const idempotencyKey =
      input.idempotencyKey?.trim() ||
      `debt_tx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    return withDebtLock(input.debtId, async () => {
      const targetDebt = memoryState.debts.find(d => d.id === input.debtId);
      if (!targetDebt) {
        throw new Error('Debt record not found.');
      }
      if (targetDebt.isArchived) {
        throw new Error('Cannot record a transaction on an archived debt.');
      }

      if (input.idempotencyKey?.trim()) {
        const existingReplay = memoryState.debtRepayments.find(
          r => r.debtId === input.debtId && r.idempotencyKey === idempotencyKey
        );
        if (existingReplay) {
          const linkedExpense = existingReplay.linkedExpenseId
            ? memoryState.expenses.find(e => e.id === existingReplay.linkedExpenseId)
            : undefined;
          const linkedIncome = existingReplay.linkedIncomeId
            ? memoryState.incomes.find(i => i.id === existingReplay.linkedIncomeId)
            : undefined;
          return {
            debt: targetDebt,
            repayment: existingReplay,
            expense: linkedExpense,
            income: linkedIncome,
            idempotentReplay: true
          };
        }
      }

      const existingPaidCents = sumDebtPaidCents(targetDebt.id);
      const originalCents = Math.round((Number(targetDebt.originalAmount) || 0) * 100);
      const remainingCents = originalCents - existingPaidCents;
      const txCents = Math.round(roundedAmount * 100);

      if (txCents > remainingCents) {
        throw new Error(
          targetDebt.direction === 'receive'
            ? 'Collection amount cannot exceed the remaining receivable balance.'
            : 'Repayment amount cannot exceed the remaining debt balance.'
        );
      }

      return withLiquidLedgerLock(async () => {
        const ctx = await requirePersistenceContext();
        const latestDebtType = resolveDebtType(targetDebt);
        const debtLiquidCheck = validateDebtLiquidSufficiency(getLiquidSnapshot(), {
          kind: 'repayment',
          amount: roundedAmount,
          paymentMethod,
          debtType: latestDebtType,
          direction: targetDebt.direction
        });
        if (!debtLiquidCheck.ok) {
          throw new Error(debtLiquidCheck.error);
        }

      if (ctx.mode === 'supabase') {
        const { data: rpcResult, error: rpcError } = await ctx.client.rpc(
          'xos_record_debt_transaction',
          {
            p_debt_id: input.debtId,
            p_amount: roundedAmount,
            p_transaction_date: input.date,
            p_payment_method: paymentMethod,
            p_notes: notes,
            p_transaction_time: normalizeDbTime(currentTime),
            p_idempotency_key: idempotencyKey
          }
        );

        if (rpcError || !rpcResult || !rpcResult.debt || !rpcResult.repayment) {
          throw new Error(
            sanitizeDatabaseErrorMessage(
              rpcError,
              'Database error: Could not record debt transaction.'
            )
          );
        }

        const confirmedDebt = mapDebtRow(rpcResult.debt);
        const confirmedRepayment = mapDebtRepaymentRow(rpcResult.repayment);
        const confirmedExpense = rpcResult.expense ? mapExpenseRow(rpcResult.expense) : undefined;
        const confirmedIncome = rpcResult.income ? mapIncomeRow(rpcResult.income) : undefined;

        memoryState.debts = [
          confirmedDebt,
          ...memoryState.debts.filter(d => d.id !== confirmedDebt.id)
        ];
        memoryState.debtRepayments = [
          confirmedRepayment,
          ...memoryState.debtRepayments.filter(r => r.id !== confirmedRepayment.id)
        ];

        if (confirmedExpense) {
          memoryState.expenses = [
            confirmedExpense,
            ...memoryState.expenses.filter(e => e.id !== confirmedExpense.id)
          ];
        }
        if (confirmedIncome) {
          memoryState.incomes = [
            confirmedIncome,
            ...memoryState.incomes.filter(i => i.id !== confirmedIncome.id)
          ];
        }

        invalidateDashboardPeriodCache(true);
        notifyListeners();
        return {
          debt: confirmedDebt,
          repayment: confirmedRepayment,
          expense: confirmedExpense,
          income: confirmedIncome,
          idempotentReplay: Boolean(rpcResult.idempotent_replay)
        };
      }

      const suffix = Date.now() + '_' + Math.random().toString(36).slice(2, 6);
      const repaymentId = 'dr_' + suffix;
      let createdExpense: Expense | undefined;
      let createdIncome: Income | undefined;

      const targetDebtType = resolveDebtType(targetDebt);
      if (targetDebtType === 'item_debt') {
        // Item / Purchase debts stay strictly inside the Debt module (no Expense or Income row).
      } else if (targetDebt.direction === 'pay') {
        if (targetDebtType === 'cash_borrowed' || targetDebtType === 'legacy') {
          createdExpense = {
            id: 'e_' + suffix,
            title: `Debt Repayment: ${targetDebt.personName}`,
            amount: roundedAmount,
            category: 'Debt' as ExpenseCategory,
            date: input.date,
            time: currentTime,
            paymentMethod,
            notes: notes || `Debt repayment to ${targetDebt.personName}`,
            isRecurring: false,
            recurringFrequency: 'None',
            debtRepaymentId: repaymentId,
            createdAt: getTodayString()
          };
          memoryState.expenses = [createdExpense, ...memoryState.expenses];
        }
      } else {
        createdIncome = {
          id: 'i_' + suffix,
          title: `Debt Collection: ${targetDebt.personName}`,
          amount: roundedAmount,
          source: 'Debt Collection' as IncomeSource,
          date: input.date,
          time: currentTime,
          paymentMethod: sanitizeIncomePaymentMethod(paymentMethod) || 'Cash',
          notes: notes || `Debt collection from ${targetDebt.personName}`,
          debtRepaymentId: repaymentId,
          createdAt: getTodayString()
        };
        memoryState.incomes = [createdIncome, ...memoryState.incomes];
      }

      const createdRepayment: DebtRepayment = {
        id: repaymentId,
        debtId: targetDebt.id,
        amount: roundedAmount,
        date: input.date,
        paymentMethod,
        notes,
        linkedExpenseId: createdExpense?.id,
        linkedIncomeId: createdIncome?.id,
        idempotencyKey,
        createdAt: getTodayString()
      };

      const nextPaid = Number(((existingPaidCents + txCents) / 100).toFixed(2));
      const updatedDebt: DebtRecord = {
        ...targetDebt,
        status: deriveDebtStatus(targetDebt.originalAmount, nextPaid),
        updatedAt: getTodayString()
      };

      memoryState.debtRepayments = [createdRepayment, ...memoryState.debtRepayments];
      memoryState.debts = memoryState.debts.map(d => (d.id === targetDebt.id ? updatedDebt : d));
      invalidateDashboardPeriodCache(true);
      notifyListeners();

      return {
        debt: updatedDebt,
        repayment: createdRepayment,
        expense: createdExpense,
        income: createdIncome,
        idempotentReplay: false
      };
      });
    });
  },

  async deleteDebtRepayment(repaymentId: string): Promise<void> {
    const initialTargetRep = memoryState.debtRepayments.find(r => r.id === repaymentId);
    if (!initialTargetRep) {
      throw new Error('Debt transaction not found.');
    }

    return withDebtLock(initialTargetRep.debtId, async () => {
      const targetRep = memoryState.debtRepayments.find(r => r.id === repaymentId);
      if (!targetRep) {
        throw new Error('Debt transaction not found.');
      }

      const ctx = await requirePersistenceContext();

      if (ctx.mode === 'supabase') {
        const { data: rpcResult, error: rpcError } = await ctx.client.rpc(
          'xos_delete_debt_transaction',
          {
            p_repayment_id: repaymentId
          }
        );

        if (rpcError) {
          throw new Error(
            sanitizeDatabaseErrorMessage(
              rpcError,
              'Database error: Could not delete debt transaction.'
            )
          );
        }

        const deletedExpId = rpcResult?.deleted_expense_id || targetRep.linkedExpenseId;
        const deletedIncId = rpcResult?.deleted_income_id || targetRep.linkedIncomeId;

        memoryState.debtRepayments = memoryState.debtRepayments.filter(r => r.id !== repaymentId);
        memoryState.expenses = memoryState.expenses.filter(
          e => e.id !== deletedExpId && e.debtRepaymentId !== repaymentId
        );
        memoryState.incomes = memoryState.incomes.filter(
          i => i.id !== deletedIncId && i.debtRepaymentId !== repaymentId
        );

        if (rpcResult?.debt) {
          const confirmedDebt = mapDebtRow(rpcResult.debt);
          memoryState.debts = memoryState.debts.map(d =>
            d.id === confirmedDebt.id ? confirmedDebt : d
          );
        }

        invalidateDashboardPeriodCache(true);
        notifyListeners();
        return;
      }

      memoryState.debtRepayments = memoryState.debtRepayments.filter(r => r.id !== repaymentId);
      memoryState.expenses = memoryState.expenses.filter(
        e => e.id !== targetRep.linkedExpenseId && e.debtRepaymentId !== repaymentId
      );
      memoryState.incomes = memoryState.incomes.filter(
        i => i.id !== targetRep.linkedIncomeId && i.debtRepaymentId !== repaymentId
      );

      const remainingPaid = Number((sumDebtPaidCents(targetRep.debtId) / 100).toFixed(2));
      memoryState.debts = memoryState.debts.map(d =>
        d.id === targetRep.debtId
          ? { ...d, status: deriveDebtStatus(d.originalAmount, remainingPaid) }
          : d
      );

      invalidateDashboardPeriodCache(true);
      notifyListeners();
    });
  },

  // ACCOUNT TRANSFERS & CREDIT CARD REPAYMENTS (Backed by public.account_transfers)
  getAccountTransfers(): AccountTransfer[] {
    return getCachedAccountTransfers();
  },

  async addAccountTransfer(input: {
    fromAccount: FinancialAccountKey;
    toAccount: FinancialAccountKey;
    amount: number;
    date: string;
    time?: string;
    notes?: string;
    idempotencyKey?: string;
  }): Promise<{ transfer: AccountTransfer; idempotentReplay: boolean }> {
    const fromAccount = input.fromAccount;
    const toAccount = input.toAccount;
    if (!VALID_ACCOUNT_KEYS.has(fromAccount) || !VALID_ACCOUNT_KEYS.has(toAccount)) {
      throw new Error('Please choose valid source and destination accounts.');
    }
    if (fromAccount === toAccount) {
      throw new Error('Source and destination accounts must be different.');
    }
    if (!Number.isFinite(input.amount) || Math.round(input.amount * 100) <= 0) {
      throw new Error('Transfer amount must be greater than zero.');
    }
    if (!input.date || !isValidCalendarDateString(input.date)) {
      throw new Error('Please provide a valid transfer date.');
    }

    const roundedAmount = Number(input.amount.toFixed(2));
    const notes = (input.notes || '').trim().slice(0, 500);
    const currentTime = input.time || new Date().toTimeString().slice(0, 5);
    const trimmedIdem = input.idempotencyKey?.trim() || undefined;
    const idempotencyKey =
      trimmedIdem || `xfer_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    return withLiquidLedgerLock(async () => {
      const ctx = await requirePersistenceContext();

      if (trimmedIdem) {
        const existingReplay = memoryState.accountTransfers.find(
          t => t.idempotencyKey === trimmedIdem
        );
        if (existingReplay) {
          return { transfer: existingReplay, idempotentReplay: true };
        }
      }

      const transferCheck = validateAccountTransferSufficiency(getLiquidSnapshot(), {
        fromAccount,
        toAccount,
        amount: roundedAmount
      });
      if (!transferCheck.ok) {
        throw new Error(transferCheck.error);
      }

    if (ctx.mode === 'supabase') {
      const { data: rpcResult, error: rpcError } = await ctx.client.rpc(
        'xos_record_account_transfer',
        {
          p_from_account: fromAccount,
          p_to_account: toAccount,
          p_amount: roundedAmount,
          p_transfer_date: input.date,
          p_transfer_time: normalizeDbTime(currentTime),
          p_notes: notes,
          p_idempotency_key: idempotencyKey
        }
      );

      if (rpcError || !rpcResult || !rpcResult.transfer) {
        throw new Error(
          sanitizeDatabaseErrorMessage(
            rpcError,
            'Database error: Could not record account transfer.'
          )
        );
      }

      const confirmed = mapAccountTransferRow(rpcResult.transfer);
      memoryState.accountTransfers = [
        confirmed,
        ...memoryState.accountTransfers.filter(t => t.id !== confirmed.id)
      ];
      invalidateDashboardPeriodCache(true);
      notifyListeners();
      return { transfer: confirmed, idempotentReplay: Boolean(rpcResult.idempotent_replay) };
    }

    const created: AccountTransfer = {
      id: 'xt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      fromAccount,
      toAccount,
      amount: roundedAmount,
      date: input.date,
      time: currentTime,
      notes,
      idempotencyKey,
      createdAt: getTodayString()
    };
    memoryState.accountTransfers = [created, ...memoryState.accountTransfers];
    invalidateDashboardPeriodCache(true);
    notifyListeners();
    return { transfer: created, idempotentReplay: false };
    });
  },

  async recordCreditCardRepayment(input: {
    fromAccount: LiquidAccountKey;
    amount: number;
    date: string;
    time?: string;
    notes?: string;
    idempotencyKey?: string;
  }): Promise<{ transfer: AccountTransfer; idempotentReplay: boolean }> {
    return this.addAccountTransfer({
      fromAccount: input.fromAccount,
      toAccount: 'credit_card',
      amount: input.amount,
      date: input.date,
      time: input.time,
      notes: input.notes?.trim() || 'Credit card repayment',
      idempotencyKey: input.idempotencyKey
    });
  },

  async deleteAccountTransfer(id: string): Promise<void> {
    if (!id) throw new Error('Transfer ID is required.');
    const ctx = await requirePersistenceContext();

    if (ctx.mode === 'supabase') {
      const { data, error } = await ctx.client
        .from('account_transfers')
        .delete()
        .eq('id', id)
        .eq('user_id', ctx.user.id)
        .select('id');

      if (error) {
        throw new Error(sanitizeDatabaseErrorMessage(error, 'Database error: Could not delete account transfer.'));
      }
      if (!data || data.length === 0) {
        throw new Error('Transfer record not found or could not be deleted.');
      }
    }

    memoryState.accountTransfers = memoryState.accountTransfers.filter(t => t.id !== id);
    invalidateDashboardPeriodCache(true);
    notifyListeners();
  },

  clearAllData() {
    fetchSequence += 1;
    hydratedUserId = null;
    isHydrating = false;
    inFlightFetchAll = null;
    resetDashboardPeriodState();
    memoryState.goals = [];
    memoryState.expenses = [];
    memoryState.incomes = [];
    memoryState.attendance = [];
    memoryState.savingsGoals = [];
    memoryState.savingsTransactions = [];
    memoryState.salaryPayouts = [];
    memoryState.debts = [];
    memoryState.debtRepayments = [];
    memoryState.accountTransfers = [];
    memoryState.fetchErrors = [];
    schemaDiagnosticsState = {
      missingIncomePaymentMethod: false,
      missingAccountTransfers: false
    };
    missingSavingsSourceAccountFlag = false;
    debtLockChains.clear();
    memoryState.settings = createDefaultSettings();
    notifyUserDataResetListeners();
    notifyListeners();
  },

  /**
   * Permanently reset the authenticated user's application data via the
   * xos_reset_user_data() Supabase RPC while preserving auth session & profile.
   */
  async resetUserData(): Promise<void> {
    if (resetInFlightPromise) {
      return resetInFlightPromise;
    }

    resetInFlightPromise = (async () => {
      const ctx = await requirePersistenceContext();

      if (ctx.mode === 'local') {
        apiOptimization.invalidateCache();
        this.clearAllData();
        return;
      }

      const { data: rpcData, error: rpcError } = await ctx.client.rpc('xos_reset_user_data');
      if (rpcError) {
        throw new Error(sanitizeDatabaseErrorMessage(rpcError, 'Database error: Could not reset account data.'));
      }

      validateResetRpcResponse(rpcData);

      const preservedEmail = memoryState.settings.profile.email || ctx.user.email || '';
      const preservedName = memoryState.settings.profile.name || '';
      const preservedAvatarUrl = memoryState.settings.profile.avatarUrl;
      const fallbackDisplayName =
        preservedName ||
        (typeof ctx.user.user_metadata?.display_name === 'string' && ctx.user.user_metadata.display_name) ||
        (typeof ctx.user.user_metadata?.full_name === 'string' && ctx.user.user_metadata.full_name) ||
        (ctx.user.email ? ctx.user.email.split('@')[0] : '') ||
        'XOS User';

      // Only after confirmed RPC success: clear caches and in-memory state
      apiOptimization.invalidateCache();
      await offlineCache.clearUserCache(ctx.user.id);
      offlineCacheAvailable = false;
      isServingOfflineCache = false;
      fetchSequence += 1;
      hydratedUserId = null;
      isHydrating = false;
      inFlightFetchAll = null;
      resetDashboardPeriodState();
      memoryState.goals = [];
      memoryState.expenses = [];
      memoryState.incomes = [];
      memoryState.attendance = [];
      memoryState.savingsGoals = [];
      memoryState.savingsTransactions = [];
      memoryState.salaryPayouts = [];
      memoryState.debts = [];
      memoryState.debtRepayments = [];
      memoryState.accountTransfers = [];
      memoryState.fetchErrors = [];
      debtLockChains.clear();
      const freshSettings = createDefaultSettings();
      if (preservedEmail) {
        freshSettings.profile.email = preservedEmail;
      }
      if (preservedName) {
        freshSettings.profile.name = preservedName;
      }
      if (preservedAvatarUrl) {
        freshSettings.profile.avatarUrl = preservedAvatarUrl;
      }
      memoryState.settings = freshSettings;
      notifyUserDataResetListeners();
      notifyListeners();

      // Re-fetch backend state so default settings and preserved profile hydrate cleanly
      const fetchResult = await this.fetchAllUserData(ctx.user.id);
      if (!fetchResult.stale) {
        const needsEmail = !memoryState.settings.profile.email && Boolean(preservedEmail);
        const needsName = !memoryState.settings.profile.name && Boolean(fallbackDisplayName);
        if (needsEmail || needsName) {
          memoryState.settings = {
            ...memoryState.settings,
            profile: {
              ...memoryState.settings.profile,
              ...(needsEmail ? { email: preservedEmail } : {}),
              ...(needsName ? { name: fallbackDisplayName } : {})
            }
          };
          notifyListeners();
        }
      }
    })().finally(() => {
      resetInFlightPromise = null;
    });

    return resetInFlightPromise;
  },

  exportJSON(): string {
    const payload = {
      settings: this.getSettings(),
      goals: this.getGoals(),
      expenses: this.getExpenses(),
      incomes: this.getIncomes(),
      attendance: this.getAttendance(),
      savingsGoals: this.getSavingsGoals(),
      savingsTransactions: this.getSavingsTransactions(),
      salaryPayouts: this.getSalaryPayouts(),
      debts: this.getDebts(),
      debtRepayments: this.getDebtRepayments(),
      accountTransfers: this.getAccountTransfers(),
      exportedAt: new Date().toISOString()
    };
    return JSON.stringify(payload, null, 2);
  },

  importJSON(jsonString: string): boolean {
    if (isBackendActive()) {
      if (import.meta.env?.DEV) {
        console.warn('JSON import into memory is disabled while connected to a live Supabase account.');
      }
      return false;
    }
    if (typeof jsonString !== 'string' || !jsonString.trim() || jsonString.length > 5 * 1024 * 1024) {
      return false;
    }
    try {
      const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
      const sanitizeValue = (val: unknown, depth = 0): unknown => {
        if (depth > 16 || val === null || typeof val !== 'object') return val;
        if (Array.isArray(val)) return val.map(item => sanitizeValue(item, depth + 1));
        const clean: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
          if (FORBIDDEN_KEYS.has(k)) continue;
          clean[k] = sanitizeValue(v, depth + 1);
        }
        return clean;
      };
      const filterObjectArray = <T>(raw: unknown, maxItems = 5000): T[] | null => {
        if (!Array.isArray(raw)) return null;
        return raw
          .slice(0, maxItems)
          .filter((item): item is T => Boolean(item) && typeof item === 'object' && !Array.isArray(item));
      };

      const parsed = sanitizeValue(JSON.parse(jsonString));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return false;
      }
      const data = parsed as Record<string, unknown>;

      if (data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) {
        const defaults = createDefaultSettings();
        const incoming = data.settings as Partial<typeof defaults>;
        memoryState.settings = {
          ...defaults,
          ...incoming,
          profile: { ...defaults.profile, ...(incoming.profile || {}) },
          salaryConfig: { ...defaults.salaryConfig, ...(incoming.salaryConfig || {}) }
        };
      }
      const goals = filterObjectArray<Goal>(data.goals);
      if (goals) memoryState.goals = goals;
      const expenses = filterObjectArray<Expense>(data.expenses, 10000);
      if (expenses) memoryState.expenses = expenses;
      const incomes = filterObjectArray<Income>(data.incomes, 10000);
      if (incomes) memoryState.incomes = incomes;
      const attendance = filterObjectArray<AttendanceRecord>(data.attendance, 5000);
      if (attendance) memoryState.attendance = attendance;
      const savingsGoals = filterObjectArray<SavingsGoal>(data.savingsGoals);
      if (savingsGoals) memoryState.savingsGoals = savingsGoals;
      const savingsTransactions = filterObjectArray<SavingsTransaction>(data.savingsTransactions, 10000);
      if (savingsTransactions) memoryState.savingsTransactions = savingsTransactions;
      const salaryPayouts = filterObjectArray<SalaryPayout>(data.salaryPayouts);
      if (salaryPayouts) memoryState.salaryPayouts = salaryPayouts;
      const debts = filterObjectArray<DebtRecord>(data.debts);
      if (debts) memoryState.debts = debts;
      const debtRepayments = filterObjectArray<DebtRepayment>(data.debtRepayments, 10000);
      if (debtRepayments) memoryState.debtRepayments = debtRepayments;
      const accountTransfers = filterObjectArray<AccountTransfer>(data.accountTransfers, 10000);
      if (accountTransfers) memoryState.accountTransfers = accountTransfers;

      invalidateDashboardPeriodCache(true);
      notifyListeners();
      return true;
    } catch (e) {
      if (import.meta.env?.DEV) {
        console.error('Failed to parse in-memory JSON payload:', e);
      }
      return false;
    }
  }
};
