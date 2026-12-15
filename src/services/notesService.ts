/**
 * OVELIS Notes & Personal Financial Planner Supabase CRUD Service
 * Persists planning notes strictly in public.notes under authenticated RLS isolation.
 * Never uses browser-local storage, mock records, or automatic financial ledger mutations.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from './supabase';
import { Note, NoteFormInput, NoteStatus } from '../types/notes';
import { sanitizeDatabaseErrorMessage } from '../utils/authValidation';
import { isValidCalendarDateString } from '../utils/formatters';
import {
  normalizeNoteCategory,
  normalizeNoteStatus,
  normalizeNoteType,
  validateNoteInput
} from '../utils/noteValidation';
import {
  connectivityManager,
  isLikelyNetworkFailureError,
  OfflineUncachedError
} from './connectivityManager';
import { offlineCache } from './offlineCache';
import { isNonRetryableAuthServerError, readValidatedOfflineUserId } from './offlineAuth';

interface DbNoteRow {
  id: string;
  user_id: string;
  title: string;
  content: string | null;
  note_type: string;
  category?: string | null;
  estimated_amount: number | string | null;
  target_date: string | null;
  planned_year?: number | string | null;
  planned_month?: number | string | null;
  status?: string | null;
  linked_expense_id?: string | null;
  converted_at?: string | null;
  migrated_from_debt_id?: string | null;
  additional_details: string | null;
  created_at: string;
  updated_at: string;
}

const NOTE_SELECT_COLUMNS =
  'id, user_id, title, content, note_type, category, estimated_amount, target_date, planned_year, planned_month, status, linked_expense_id, converted_at, migrated_from_debt_id, additional_details, created_at, updated_at';

let activeSupabaseClient: SupabaseClient = supabase;
let configuredOverride: boolean | null = null;

export function configureNotesClientForTests(
  clientOverride: SupabaseClient | null,
  backendActiveOverride: boolean | null
): void {
  activeSupabaseClient = clientOverride || supabase;
  configuredOverride = backendActiveOverride;
}

function isBackendActive(): boolean {
  return configuredOverride !== null ? configuredOverride : isSupabaseConfigured;
}

function parseOptionalInt(raw: number | string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(num) ? num : null;
}

function mapDbRowToNote(row: DbNoteRow): Note {
  let estimatedAmount: number | null = null;
  if (row.estimated_amount !== null && row.estimated_amount !== undefined && row.estimated_amount !== '') {
    const num = typeof row.estimated_amount === 'number' ? row.estimated_amount : Number(row.estimated_amount);
    if (Number.isFinite(num) && num >= 0) {
      estimatedAmount = Number(num.toFixed(2));
    }
  }

  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    content: row.content ?? '',
    noteType: normalizeNoteType(row.note_type),
    category: normalizeNoteCategory(row.category),
    estimatedAmount,
    targetDate: row.target_date || null,
    plannedYear: parseOptionalInt(row.planned_year),
    plannedMonth: parseOptionalInt(row.planned_month),
    status: normalizeNoteStatus(row.status),
    linkedExpenseId: row.linked_expense_id || null,
    convertedAt: row.converted_at || null,
    migratedFromDebtId: row.migrated_from_debt_id || null,
    additionalDetails: row.additional_details ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at
  };
}

async function requireAuthenticatedUserId(allowOfflineCached = false): Promise<string> {
  if (!isBackendActive()) {
    throw new Error('Supabase connection is required to store and manage notes.');
  }
  if (allowOfflineCached && connectivityManager.isOffline()) {
    const offlineUserId = readValidatedOfflineUserId();
    if (offlineUserId) {
      return offlineUserId;
    }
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
        const offlineUserId = readValidatedOfflineUserId();
        if (offlineUserId) {
          return offlineUserId;
        }
      }
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Your session has expired. Please sign in again.'));
    }
    const userId = data?.session?.user?.id;
    if (userId) {
      return userId;
    }
    if (allowOfflineCached && connectivityManager.isOffline()) {
      const offlineUserId = readValidatedOfflineUserId();
      if (offlineUserId) {
        return offlineUserId;
      }
    }
    throw new Error('Please sign in to access your personal notes.');
  } catch (err) {
    if (
      allowOfflineCached &&
      !isNonRetryableAuthServerError(err) &&
      (connectivityManager.isOffline() || isLikelyNetworkFailureError(err))
    ) {
      connectivityManager.reportNetworkFailure();
      const offlineUserId = readValidatedOfflineUserId();
      if (offlineUserId) {
        return offlineUserId;
      }
    }
    throw err;
  }
}

export const notesService = {
  async listNotes(signal?: AbortSignal): Promise<Note[]> {
    const userId = await requireAuthenticatedUserId(true);

    if (connectivityManager.isOffline()) {
      const cached = await offlineCache.loadUserNotes(userId);
      if (cached) {
        return cached.items;
      }
      throw new OfflineUncachedError('Notes have not been synced for offline viewing yet.');
    }

    let query = activeSupabaseClient
      .from('notes')
      .select(NOTE_SELECT_COLUMNS)
      .eq('user_id', userId)
      .order('updated_at', { ascending: false });

    if (
      signal &&
      typeof (query as unknown as { abortSignal?: (s: AbortSignal) => typeof query }).abortSignal === 'function'
    ) {
      query = (query as unknown as { abortSignal: (s: AbortSignal) => typeof query }).abortSignal(signal);
    }

    const { data, error } = await query;
    if (error) {
      if (isLikelyNetworkFailureError(error)) {
        connectivityManager.reportNetworkFailure();
        const cached = await offlineCache.loadUserNotes(userId);
        if (cached) {
          return cached.items;
        }
      }
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not load notes. Please try again.'));
    }

    connectivityManager.reportNetworkSuccess();
    const mapped = ((data as DbNoteRow[] | null) || []).map(mapDbRowToNote);
    void offlineCache.saveUserNotes(userId, mapped);
    return mapped;
  },

  async createNote(input: NoteFormInput): Promise<Note> {
    connectivityManager.assertOnlineForMutation();

    const validation = validateNoteInput(input);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    const userId = await requireAuthenticatedUserId();
    const { payload } = validation;

    const { data, error } = await activeSupabaseClient
      .from('notes')
      .insert({
        user_id: userId,
        title: payload.title,
        content: payload.content,
        note_type: payload.noteType,
        category: payload.category,
        estimated_amount: payload.estimatedAmount,
        target_date: payload.targetDate,
        planned_year: payload.plannedYear,
        planned_month: payload.plannedMonth,
        status: payload.status,
        additional_details: payload.additionalDetails
      })
      .select(NOTE_SELECT_COLUMNS)
      .single();

    if (error || !data) {
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not save note. Please try again.'));
    }

    const created = mapDbRowToNote(data as DbNoteRow);
    void offlineCache.loadUserNotes(userId).then(cached => {
      const existing = cached?.items || [];
      return offlineCache.saveUserNotes(userId, [created, ...existing.filter(n => n.id !== created.id)]);
    });
    return created;
  },

  async updateNote(noteId: string, input: NoteFormInput, expectedUpdatedAt?: string): Promise<Note> {
    connectivityManager.assertOnlineForMutation();

    if (!noteId || typeof noteId !== 'string') {
      throw new Error('Note ID is required.');
    }

    const validation = validateNoteInput(input);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    const userId = await requireAuthenticatedUserId();
    const { payload } = validation;

    let query = activeSupabaseClient
      .from('notes')
      .update({
        title: payload.title,
        content: payload.content,
        note_type: payload.noteType,
        category: payload.category,
        estimated_amount: payload.estimatedAmount,
        target_date: payload.targetDate,
        planned_year: payload.plannedYear,
        planned_month: payload.plannedMonth,
        status: payload.status,
        additional_details: payload.additionalDetails
      })
      .eq('id', noteId)
      .eq('user_id', userId);

    if (expectedUpdatedAt) {
      query = query.eq('updated_at', expectedUpdatedAt);
    }

    const { data, error } = await query.select(NOTE_SELECT_COLUMNS).maybeSingle();

    if (error) {
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not update note. Please try again.'));
    }
    if (!data) {
      throw new Error('This note was updated or removed elsewhere. Please refresh and try again.');
    }

    const updated = mapDbRowToNote(data as DbNoteRow);
    void offlineCache.loadUserNotes(userId).then(cached => {
      if (!cached) return;
      return offlineCache.saveUserNotes(
        userId,
        cached.items.map(n => (n.id === updated.id ? updated : n))
      );
    });
    return updated;
  },

  async updateNoteStatus(
    noteId: string,
    status: NoteStatus,
    expectedUpdatedAt?: string
  ): Promise<Note> {
    connectivityManager.assertOnlineForMutation();

    if (!noteId || typeof noteId !== 'string') {
      throw new Error('Note ID is required.');
    }

    const normalizedStatus = normalizeNoteStatus(status);
    const userId = await requireAuthenticatedUserId();

    let query = activeSupabaseClient
      .from('notes')
      .update({ status: normalizedStatus })
      .eq('id', noteId)
      .eq('user_id', userId);

    if (expectedUpdatedAt) {
      query = query.eq('updated_at', expectedUpdatedAt);
    }

    const { data, error } = await query.select(NOTE_SELECT_COLUMNS).maybeSingle();

    if (error) {
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not update note status. Please try again.'));
    }
    if (!data) {
      throw new Error('This note was updated or removed elsewhere. Please refresh and try again.');
    }

    const updated = mapDbRowToNote(data as DbNoteRow);
    void offlineCache.loadUserNotes(userId).then(cached => {
      if (!cached) return;
      return offlineCache.saveUserNotes(
        userId,
        cached.items.map(n => (n.id === updated.id ? updated : n))
      );
    });
    return updated;
  },

  async convertNoteToExpenseAtomic(
    noteId: string,
    expenseInput: {
      title: string;
      amount: number;
      category: string;
      date: string;
      payment_method: string;
      notes?: string;
    },
    finalStatus: 'completed' | 'archived' = 'completed'
  ): Promise<{ expense: Record<string, any>; note: Note }> {
    connectivityManager.assertOnlineForMutation();

    if (!noteId || typeof noteId !== 'string' || !noteId.trim()) {
      throw new Error('Note ID is required.');
    }
    const cleanTitle = String(expenseInput?.title || '').trim();
    if (!cleanTitle) {
      throw new Error('Expense title is required.');
    }
    if (
      !Number.isFinite(expenseInput?.amount) ||
      Math.round(expenseInput.amount * 100) <= 0
    ) {
      throw new Error('Expense amount must be greater than zero.');
    }
    if (!expenseInput?.date || !isValidCalendarDateString(expenseInput.date)) {
      throw new Error('Please provide a valid expense date.');
    }
    await requireAuthenticatedUserId();

    const safeStatus: 'completed' | 'archived' =
      finalStatus === 'archived' ? 'archived' : 'completed';

    const { data, error } = await activeSupabaseClient.rpc('convert_note_to_expense', {
      p_note_id: noteId.trim(),
      p_title: cleanTitle,
      p_amount: Number(expenseInput.amount.toFixed(2)),
      p_category: String(expenseInput.category || '').trim() || 'Other',
      p_date: expenseInput.date,
      p_payment_method: String(expenseInput.payment_method || '').trim() || 'Cash',
      p_notes: expenseInput.notes?.trim() ? expenseInput.notes.trim() : null,
      p_final_status: safeStatus
    });

    if (error) {
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not atomically convert note to expense.'));
    }

    if (!data || !data.note || !data.expense) {
      throw new Error('Invalid atomic conversion response from database.');
    }

    const convertedNote = mapDbRowToNote(data.note as DbNoteRow);
    const ownerId = convertedNote.userId;
    if (ownerId) {
      void offlineCache.loadUserNotes(ownerId).then(cached => {
        if (!cached) return;
        return offlineCache.saveUserNotes(
          ownerId,
          cached.items.map(n => (n.id === convertedNote.id ? convertedNote : n))
        );
      });
    }
    return {
      expense: data.expense,
      note: convertedNote
    };
  },

  async markNoteConvertedToExpense(
    noteId: string,
    expenseId: string,
    finalStatus: 'completed' | 'archived' = 'completed',
    expectedUpdatedAt?: string
  ): Promise<Note> {
    connectivityManager.assertOnlineForMutation();

    if (!noteId || typeof noteId !== 'string') {
      throw new Error('Note ID is required.');
    }
    if (!expenseId || typeof expenseId !== 'string') {
      throw new Error('Linked expense ID is required.');
    }

    const userId = await requireAuthenticatedUserId();
    const safeStatus: 'completed' | 'archived' =
      finalStatus === 'archived' ? 'archived' : 'completed';

    let query = activeSupabaseClient
      .from('notes')
      .update({
        linked_expense_id: expenseId,
        converted_at: new Date().toISOString(),
        status: safeStatus
      })
      .eq('id', noteId)
      .eq('user_id', userId);

    if (expectedUpdatedAt) {
      query = query.eq('updated_at', expectedUpdatedAt);
    }

    const { data, error } = await query.select(NOTE_SELECT_COLUMNS).maybeSingle();

    if (error) {
      throw new Error(
        sanitizeDatabaseErrorMessage(error, 'Expense was saved, but the note link could not be updated.')
      );
    }
    if (!data) {
      throw new Error('This note was updated or removed elsewhere. Please refresh and try again.');
    }

    const updated = mapDbRowToNote(data as DbNoteRow);
    void offlineCache.loadUserNotes(userId).then(cached => {
      if (!cached) return;
      return offlineCache.saveUserNotes(
        userId,
        cached.items.map(n => (n.id === updated.id ? updated : n))
      );
    });
    return updated;
  },

  async deleteNote(noteId: string): Promise<void> {
    connectivityManager.assertOnlineForMutation();

    if (!noteId || typeof noteId !== 'string') {
      throw new Error('Note ID is required.');
    }

    const userId = await requireAuthenticatedUserId();

    const { data, error } = await activeSupabaseClient
      .from('notes')
      .delete()
      .eq('id', noteId)
      .eq('user_id', userId)
      .select('id');

    if (error) {
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not delete note. Please try again.'));
    }
    if (!data || data.length === 0) {
      throw new Error('Note could not be deleted or was not found.');
    }

    void offlineCache.loadUserNotes(userId).then(cached => {
      if (!cached) return;
      return offlineCache.saveUserNotes(
        userId,
        cached.items.filter(n => n.id !== noteId)
      );
    });
  }
};
