/**
 * XOS Notes Module — CRUD, Validation, INR/Optional Budget, RLS Isolation & Responsive Audit Suite
 *
 * Covers:
 * 1. Creating notes (required Title/Content + optional Purchase Plan fields, zero financial side-effects)
 * 2. Editing notes (updatedAt advances, createdAt preserved, optimistic concurrency conflict check)
 * 3. Deleting notes (permanent delete + honest error when missing)
 * 4. Saving without estimated budget (persists NULL, displays "Not decided", never ₹0)
 * 5. Saving without target date (persists NULL)
 * 6. Clearing an existing estimated budget / target date / additional details during edit (explicit NULL)
 * 7. Searching by title/content/details, filtering by note_type, and sorting (updated_desc / updated_asc)
 * 8. Reload persistence simulation + zero localStorage/sessionStorage/indexedDB/service_role checks
 * 9. Two-user cross-tenant RLS isolation & immutable user_id enforcement
 * 10. Unauthenticated & unconfigured backend access denial
 * 11. Validation rejecting invalid/negative monetary values + INR (₹) formatting
 * 12. SQL migration, Sidebar, MobileBottomNav, App routing & mobile responsiveness checks
 */

import fs from 'node:fs';
import path from 'node:path';
import { configureNotesClientForTests, notesService } from '../services/notesService';
import {
  buildMemoCreatePayload,
  buildMemoDuplicatePayload,
  buildMemoUpdatePayload,
  calculateNotesPlannerSummary,
  filterAndSortNotes,
  formatNoteBudget,
  formatNotePlannedPeriod,
  parseOptionalEstimatedAmount,
  parseOptionalTargetDate,
  validateNoteInput
} from '../utils/noteValidation';
import {
  countMemoWords,
  extractPlainTextFromMarkdown,
  parseInlineMarkdown,
  parseMemoMarkdown
} from '../utils/memoMarkdown';
import { buildMemoPdfDocument, buildMemoPdfFilename } from '../services/memoPdfExport';
import {
  mapPlannerCategoryToExpenseCategory,
  NOTE_CATEGORY_OPTIONS,
  NOTE_TYPE_OPTIONS,
  Note
} from '../types/notes';
import { configureRepositoryBackendForTests, repository } from '../services/repository';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Notes test assertion failed: ${message}`);
  }
}

async function assertRejects(fn: () => Promise<unknown>, expectedPattern: RegExp, label: string) {
  let rejected = false;
  try {
    await fn();
  } catch (err) {
    rejected = true;
    const msg = err instanceof Error ? err.message : String(err);
    assert(expectedPattern.test(msg), `${label} — unexpected error: ${msg}`);
  }
  assert(rejected, `${label} — expected promise rejection`);
}

interface SimNoteRow {
  id: string;
  user_id: string;
  title: string;
  content: string;
  note_type: string;
  category: string | null;
  estimated_amount: number | null;
  target_date: string | null;
  planned_year: number | null;
  planned_month: number | null;
  status: string;
  linked_expense_id: string | null;
  converted_at: string | null;
  migrated_from_debt_id: string | null;
  additional_details: string | null;
  created_at: string;
  updated_at: string;
}

const VALID_TYPES = new Set(['general', 'purchase_plan', 'personal_plan', 'shopping_list', 'reminder', 'other']);
const VALID_STATUSES = new Set(['pending', 'completed', 'archived']);

/**
 * Stateful PostgreSQL + RLS simulator matching supabase/migrations/20261125_notes_module.sql
 */
function createNotesRlsSupabaseSimulator() {
  let activeUserId: string | null = null;
  let idCounter = 0;
  let tickMs = Date.parse('2026-11-25T09:00:00.000Z');
  const rows: SimNoteRow[] = [];
  const updatePayloads: Array<Record<string, unknown>> = [];

  const nextId = () => {
    idCounter += 1;
    return `note-0000-0000-0000-${String(idCounter).padStart(12, '0')}`;
  };

  const nextIso = () => {
    tickMs += 1000;
    return new Date(tickMs).toISOString();
  };

  const makeBuilder = (table: string) => {
    const filters: Array<{ col: string; val: unknown }> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: Record<string, unknown> | null = null;
    let wantsSelectAfterWrite = false;
    let expectsSingle = false;
    let expectsMaybeSingle = false;

    const matchFilters = (row: Record<string, unknown>) =>
      filters.every(f => row[f.col] === f.val);

    const canAccess = (row: SimNoteRow) => Boolean(activeUserId) && row.user_id === activeUserId;

    const execute = async (): Promise<{ data: unknown; error: { code?: string; message: string } | null }> => {
      if (table !== 'notes') {
        return { data: null, error: { message: `Unexpected table access from Notes service: ${table}` } };
      }

      if (op === 'select') {
        let matched = rows.filter(r => canAccess(r) && matchFilters(r as unknown as Record<string, unknown>));
        if (orderCol) {
          matched = [...matched].sort((a, b) => {
            const av = String((a as unknown as Record<string, unknown>)[orderCol!] || '');
            const bv = String((b as unknown as Record<string, unknown>)[orderCol!] || '');
            return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }
        if (expectsSingle) {
          if (matched.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'Row not found' } };
          return { data: { ...matched[0] }, error: null };
        }
        if (expectsMaybeSingle) {
          return { data: matched[0] ? { ...matched[0] } : null, error: null };
        }
        return { data: matched.map(r => ({ ...r })), error: null };
      }

      if (op === 'insert') {
        const p = payload || {};
        if (!activeUserId || p.user_id !== activeUserId) {
          return { data: null, error: { message: 'new row violates row-level security policy for table "notes"' } };
        }
        const title = String(p.title ?? '').trim();
        const content = typeof p.content === 'string' ? p.content : '';
        const noteType = String(p.note_type ?? 'general');
        const status = String(p.status ?? 'pending');
        if (!title || title.length > 200) {
          return { data: null, error: { message: 'check constraint violation on title' } };
        }
        if (content.length > 20000) {
          return { data: null, error: { message: 'check constraint violation on content' } };
        }
        if (!VALID_TYPES.has(noteType)) {
          return { data: null, error: { message: 'check constraint violation on note_type' } };
        }
        if (!VALID_STATUSES.has(status)) {
          return { data: null, error: { message: 'check constraint violation on status' } };
        }
        const est = p.estimated_amount === undefined ? null : (p.estimated_amount as number | null);
        if (est !== null && (typeof est !== 'number' || !Number.isFinite(est) || est < 0)) {
          return { data: null, error: { message: 'check constraint violation on estimated_amount' } };
        }
        const now = nextIso();
        const targetDate = p.target_date ? String(p.target_date) : null;
        const refDate = targetDate || now.slice(0, 10);
        const plannedYear =
          p.planned_year !== undefined && p.planned_year !== null
            ? Number(p.planned_year)
            : Number(refDate.slice(0, 4));
        const plannedMonth =
          p.planned_month !== undefined && p.planned_month !== null
            ? Number(p.planned_month)
            : Number(refDate.slice(5, 7));

        const row: SimNoteRow = {
          id: nextId(),
          user_id: activeUserId,
          title,
          content,
          note_type: noteType,
          category: p.category ? String(p.category) : null,
          estimated_amount: est,
          target_date: targetDate,
          planned_year: plannedYear,
          planned_month: plannedMonth,
          status,
          linked_expense_id: p.linked_expense_id ? String(p.linked_expense_id) : null,
          converted_at: p.converted_at ? String(p.converted_at) : null,
          migrated_from_debt_id: p.migrated_from_debt_id ? String(p.migrated_from_debt_id) : null,
          additional_details: p.additional_details ? String(p.additional_details) : null,
          created_at: now,
          updated_at: now
        };
        rows.push(row);
        return { data: wantsSelectAfterWrite ? (expectsSingle ? { ...row } : [{ ...row }]) : null, error: null };
      }

      if (op === 'update') {
        const p = payload || {};
        updatePayloads.push({ ...p });

        const matched = rows.filter(r => canAccess(r) && matchFilters(r as unknown as Record<string, unknown>));
        for (const row of matched) {
          if ('user_id' in p && p.user_id !== row.user_id) {
            return { data: null, error: { message: 'Note ownership (user_id) cannot be reassigned.' } };
          }
          if ('title' in p) {
            const t = String(p.title ?? '').trim();
            if (!t || t.length > 200) return { data: null, error: { message: 'check constraint violation on title' } };
            row.title = t;
          }
          if ('content' in p) {
            const c = typeof p.content === 'string' ? p.content : '';
            if (c.length > 20000) return { data: null, error: { message: 'check constraint violation on content' } };
            row.content = c;
          }
          if ('note_type' in p) {
            const nt = String(p.note_type ?? '');
            if (!VALID_TYPES.has(nt)) return { data: null, error: { message: 'check constraint violation on note_type' } };
            row.note_type = nt;
          }
          if ('status' in p) {
            const st = String(p.status ?? '');
            if (!VALID_STATUSES.has(st)) return { data: null, error: { message: 'check constraint violation on status' } };
            row.status = st;
          }
          if ('category' in p) {
            row.category = p.category ? String(p.category) : null;
          }
          if ('estimated_amount' in p) {
            const est = p.estimated_amount as number | null;
            if (est !== null && (typeof est !== 'number' || !Number.isFinite(est) || est < 0)) {
              return { data: null, error: { message: 'check constraint violation on estimated_amount' } };
            }
            row.estimated_amount = est;
          }
          if ('target_date' in p) {
            row.target_date = p.target_date ? String(p.target_date) : null;
          }
          if ('planned_year' in p) {
            row.planned_year = p.planned_year === null || p.planned_year === undefined ? null : Number(p.planned_year);
          }
          if ('planned_month' in p) {
            row.planned_month = p.planned_month === null || p.planned_month === undefined ? null : Number(p.planned_month);
          }
          if ('linked_expense_id' in p) {
            row.linked_expense_id = p.linked_expense_id ? String(p.linked_expense_id) : null;
          }
          if ('converted_at' in p) {
            row.converted_at = p.converted_at ? String(p.converted_at) : null;
          }
          if ('additional_details' in p) {
            row.additional_details = p.additional_details ? String(p.additional_details) : null;
          }
          row.updated_at = nextIso();
        }
        if (expectsSingle) {
          if (matched.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'Row not found' } };
          return { data: { ...matched[0] }, error: null };
        }
        if (expectsMaybeSingle) {
          return { data: matched[0] ? { ...matched[0] } : null, error: null };
        }
        return { data: wantsSelectAfterWrite ? matched.map(r => ({ ...r })) : null, error: null };
      }

      // delete
      const removed: SimNoteRow[] = [];
      for (let i = rows.length - 1; i >= 0; i--) {
        if (canAccess(rows[i]) && matchFilters(rows[i] as unknown as Record<string, unknown>)) {
          removed.push({ ...rows[i] });
          rows.splice(i, 1);
        }
      }
      return { data: wantsSelectAfterWrite ? removed.map(r => ({ id: r.id })) : null, error: null };
    };

    interface SimResult {
      data: unknown;
      error: { code?: string; message: string } | null;
    }

    interface SimQueryBuilder {
      select: (cols?: string) => SimQueryBuilder;
      insert: (row: Record<string, unknown>) => SimQueryBuilder;
      update: (row: Record<string, unknown>) => SimQueryBuilder;
      delete: () => SimQueryBuilder;
      eq: (col: string, val: unknown) => SimQueryBuilder;
      order: (col: string, opts?: { ascending?: boolean }) => SimQueryBuilder;
      single: () => Promise<SimResult>;
      maybeSingle: () => Promise<SimResult>;
      then: <TResult1 = SimResult, TResult2 = never>(
        onfulfilled?: ((value: SimResult) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
      ) => Promise<TResult1 | TResult2>;
    }

    const builder: SimQueryBuilder = {
      select: () => {
        if (op !== 'select') wantsSelectAfterWrite = true;
        return builder;
      },
      insert: (row) => {
        op = 'insert';
        payload = row;
        return builder;
      },
      update: (row) => {
        op = 'update';
        payload = row;
        return builder;
      },
      delete: () => {
        op = 'delete';
        return builder;
      },
      eq: (col, val) => {
        filters.push({ col, val });
        return builder;
      },
      order: (col, opts) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      single: () => {
        expectsSingle = true;
        return execute();
      },
      maybeSingle: () => {
        expectsMaybeSingle = true;
        return execute();
      },
      then: (onfulfilled, onrejected) => execute().then(onfulfilled, onrejected)
    };

    return builder;
  };

  return {
    client: {
      auth: {
        getSession: async () => ({
          data: {
            session: activeUserId ? { user: { id: activeUserId } } : null
          },
          error: null
        })
      },
      from: (table: string) => makeBuilder(table)
    },
    setActiveUser: (uid: string | null) => {
      activeUserId = uid;
    },
    getRawRows: () => rows.map(r => ({ ...r })),
    getLastUpdatePayload: () => updatePayloads[updatePayloads.length - 1] || null
  };
}

async function runNotesTests() {
  console.log('--- Running XOS Notes Module Test Suite ---');
  const rootDir = path.resolve(import.meta.dirname, '..', '..');

  // =========================================================================
  // TEST 1 & 11: Validation, Negative Monetary Rejection & INR Formatting
  // =========================================================================
  console.log('Test 1 & 11: Input validation, negative budget rejection & INR formatting...');

  assert(formatNoteBudget(null) === 'Not decided', 'NULL budget must display "Not decided", never ₹0');
  assert(formatNoteBudget(undefined) === 'Not decided', 'Undefined budget must display "Not decided"');
  assert(formatNoteBudget(45000) === '₹45,000', 'Entered INR amount formats with ₹ symbol');
  assert(formatNoteBudget(1250.5) === '₹1,250.50', 'Decimal INR amount preserves 2 decimal places');
  assert(formatNoteBudget(0) === '₹0', 'Explicit numeric 0 formats as ₹0 while NULL stays Not decided');

  for (const invalidBudget of ['-100', '-0.01', 'abc', '12.345', '₹-50', Number.NaN, Number.POSITIVE_INFINITY, -500]) {
    const parsed = parseOptionalEstimatedAmount(invalidBudget);
    assert(!parsed.ok, `Rejects invalid/negative estimated budget: ${String(invalidBudget)}`);
  }

  const validEmptyBudget = parseOptionalEstimatedAmount('   ');
  assert(validEmptyBudget.ok && validEmptyBudget.value === null, 'Blank budget string parses to NULL');

  const validWithSymbol = parseOptionalEstimatedAmount('₹ 75,500.50');
  assert(validWithSymbol.ok && validWithSymbol.value === 75500.5, 'Parses INR-formatted numeric input cleanly');

  const invalidDate = parseOptionalTargetDate('2026-02-30');
  assert(!invalidDate.ok, 'Rejects impossible calendar date 2026-02-30');

  const blankDate = parseOptionalTargetDate('');
  assert(blankDate.ok && blankDate.value === null, 'Blank target date parses to NULL');

  assert(!validateNoteInput({ title: '   ', content: 'Hello' }).ok, 'Rejects blank title');
  const titleOnlyValidation = validateNoteInput({
    title: 'Quick Electricity Plan',
    content: '   ',
    category: 'Electricity Bill',
    targetDateInput: '2026-12-18'
  });
  assert(
    titleOnlyValidation.ok &&
      titleOnlyValidation.payload.content === '' &&
      titleOnlyValidation.payload.category === 'Electricity Bill' &&
      titleOnlyValidation.payload.plannedYear === 2026 &&
      titleOnlyValidation.payload.plannedMonth === 12,
    'Allows optional blank content and auto-populates plannedYear/plannedMonth from targetDate'
  );
  const manualPeriodValidation = validateNoteInput({
    title: 'Manual Override Period',
    targetDateInput: '2026-12-18',
    plannedYearInput: 2027,
    plannedMonthInput: 2
  });
  assert(
    manualPeriodValidation.ok &&
      manualPeriodValidation.payload.plannedYear === 2027 &&
      manualPeriodValidation.payload.plannedMonth === 2,
    'Preserves explicit manual plannedYear/plannedMonth override over targetDate'
  );
  assert(
    !validateNoteInput({ title: 'Test', content: 'Body', estimatedAmountInput: '-250' }).ok,
    'Rejects negative estimated budget in full note validation'
  );

  // =========================================================================
  // TEST 2–10: Full Supabase RLS Simulator CRUD, Clearing Fields, Isolation
  // =========================================================================
  console.log('Test 2–10: CRUD, optional fields, clearing NULLs, reload & multi-user RLS isolation...');

  const sim = createNotesRlsSupabaseSimulator();

  // Unconfigured backend denial
  configureNotesClientForTests(sim.client as never, false);
  await assertRejects(() => notesService.listNotes(), /Supabase connection/i, 'Denies access when Supabase unconfigured');

  configureNotesClientForTests(sim.client as never, true);

  try {
    // 10. Unauthenticated access denied
    sim.setActiveUser(null);
    await assertRejects(() => notesService.listNotes(), /sign in/i, 'Denies unauthenticated listNotes');
    await assertRejects(
      () => notesService.createNote({ title: 'Test', content: 'Body' }),
      /sign in/i,
      'Denies unauthenticated createNote'
    );
    await assertRejects(
      () => notesService.updateNote('note-1', { title: 'Test', content: 'Body' }),
      /sign in/i,
      'Denies unauthenticated updateNote'
    );
    await assertRejects(() => notesService.deleteNote('note-1'), /sign in/i, 'Denies unauthenticated deleteNote');

    // 1 & 4 & 5. Create notes with and without optional budget / target date
    sim.setActiveUser('user-A');

    // 4 & 5: Required-only note (no estimated budget, no target date, no additional details)
    const minimalNote = await notesService.createNote({
      title: 'Weekend Checklist',
      content: 'Review utility bills and renew passport appointment.'
    });
    assert(minimalNote.noteType === 'general', 'Defaults noteType to general');
    assert(minimalNote.estimatedAmount === null, 'Saving without estimated budget persists NULL');
    assert(minimalNote.targetDate === null, 'Saving without target date persists NULL');
    assert(minimalNote.additionalDetails === null, 'Saving without additional details persists NULL');
    assert(formatNoteBudget(minimalNote.estimatedAmount) === 'Not decided', 'UI formats missing budget as Not decided');

    // 1: Purchase Plan note (strictly independent — only touches `notes` table in simulator)
    const purchaseNote = await notesService.createNote({
      title: 'Things to Buy Next Month',
      content: '• Laptop\n• Clothes\n• Personal accessories',
      noteType: 'purchase_plan',
      estimatedAmountInput: '85000',
      targetDateInput: '2026-12-15',
      additionalDetailsInput: 'Wait for December sale.'
    });
    assert(purchaseNote.noteType === 'purchase_plan', 'Stores purchase_plan note_type');
    assert(purchaseNote.estimatedAmount === 85000, 'Stores optional numeric estimated_amount');
    assert(formatNoteBudget(purchaseNote.estimatedAmount) === '₹85,000', 'Formats budget in INR');
    assert(purchaseNote.targetDate === '2026-12-15', 'Stores optional target_date');

    // 3rd note for search/filter/sort verification
    const reminderNote = await notesService.createNote({
      title: 'Doctor Follow-up',
      content: 'Bring blood test report.',
      noteType: 'reminder',
      estimatedAmountInput: '',
      targetDateInput: '2026-12-01'
    });
    assert(reminderNote.estimatedAmount === null, 'Empty string estimatedAmountInput persists NULL');

    // 6. Edit note & clear existing estimated budget, target date, and additional details back to NULL
    const updatedMinimal = await notesService.updateNote(
      minimalNote.id,
      {
        title: 'Weekend Checklist (Updated)',
        content: 'Review utility bills, renew passport, and call electrician.',
        noteType: 'personal_plan',
        estimatedAmountInput: '1500',
        targetDateInput: '2026-12-05',
        additionalDetailsInput: 'Morning slot preferred.'
      },
      minimalNote.updatedAt
    );
    assert(updatedMinimal.title === 'Weekend Checklist (Updated)', 'Updates note title');
    assert(updatedMinimal.createdAt === minimalNote.createdAt, 'Preserves created_at on update');
    assert(updatedMinimal.updatedAt !== minimalNote.updatedAt, 'Advances updated_at on update');
    assert(updatedMinimal.estimatedAmount === 1500, 'Adds estimated amount during edit');

    // Stale expectedUpdatedAt concurrency check
    await assertRejects(
      () =>
        notesService.updateNote(
          minimalNote.id,
          { title: 'Stale Write', content: 'Should fail' },
          minimalNote.updatedAt
        ),
      /updated or removed/i,
      'Rejects stale optimistic concurrency update'
    );

    // Clear existing estimated budget + target date + additional details on purchaseNote
    const clearedPurchaseNote = await notesService.updateNote(
      purchaseNote.id,
      {
        title: purchaseNote.title,
        content: purchaseNote.content,
        noteType: 'purchase_plan',
        estimatedAmountInput: '',
        targetDateInput: '',
        additionalDetailsInput: ''
      },
      purchaseNote.updatedAt
    );
    const rawUpdate = sim.getLastUpdatePayload();
    assert(
      rawUpdate !== null &&
        rawUpdate.estimated_amount === null &&
        rawUpdate.target_date === null &&
        rawUpdate.additional_details === null,
      'Clearing optional fields sends explicit NULL values in UPDATE payload'
    );
    assert(clearedPurchaseNote.estimatedAmount === null, 'Cleared estimated budget becomes NULL in DB');
    assert(clearedPurchaseNote.targetDate === null, 'Cleared target date becomes NULL in DB');
    assert(clearedPurchaseNote.additionalDetails === null, 'Cleared additional details becomes NULL in DB');
    assert(formatNoteBudget(clearedPurchaseNote.estimatedAmount) === 'Not decided', 'Cleared budget renders as "Not decided"');

    // 8. Reload simulation: re-fetch from Supabase backend
    const reloadedList: Note[] = await notesService.listNotes();
    assert(reloadedList.length === 3, 'Reload fetches all 3 persisted notes from Supabase');
    assert(
      reloadedList[0].id === clearedPurchaseNote.id,
      'Default listNotes order returns most recently updated note first'
    );

    // 7. Search, filter by note_type & sort
    const searchLaptop = filterAndSortNotes(reloadedList, { searchQuery: 'laptop' });
    assert(searchLaptop.length === 1 && searchLaptop[0].id === purchaseNote.id, 'Searches inside note content');

    const searchDetails = filterAndSortNotes(reloadedList, { searchQuery: 'morning slot' });
    assert(searchDetails.length === 1 && searchDetails[0].id === minimalNote.id, 'Searches inside additional details');

    const filterReminder = filterAndSortNotes(reloadedList, { noteTypeFilter: 'reminder' });
    assert(filterReminder.length === 1 && filterReminder[0].id === reminderNote.id, 'Filters by note_type');

    const oldestFirst = filterAndSortNotes(reloadedList, { sortOrder: 'updated_asc' });
    assert(
      new Date(oldestFirst[0].updatedAt).getTime() <= new Date(oldestFirst[1].updatedAt).getTime() &&
        new Date(oldestFirst[1].updatedAt).getTime() <= new Date(oldestFirst[2].updatedAt).getTime(),
      'Sorts oldest first accurately'
    );

    // 9. Multi-user RLS isolation
    sim.setActiveUser('user-B');
    const userBNotes = await notesService.listNotes();
    assert(userBNotes.length === 0, 'User B cannot view User A notes');

    await assertRejects(
      () => notesService.updateNote(minimalNote.id, { title: 'Tampered', content: 'Hacked' }),
      /updated or removed/i,
      'User B cannot update User A note'
    );
    await assertRejects(
      () => notesService.deleteNote(minimalNote.id),
      /not found|deleted/i,
      'User B cannot delete User A note'
    );

    // Raw direct Supabase client RLS check without user_id filter
    const rawDirectRead = await sim.client.from('notes').select().eq('id', minimalNote.id).maybeSingle();
    assert(rawDirectRead.data === null, 'Raw RLS SELECT returns null for cross-user note');

    const rawDirectInsert = await sim.client.from('notes').insert({
      user_id: 'user-A',
      title: 'Cross-tenant spoof',
      content: 'Should fail RLS WITH CHECK',
      note_type: 'general'
    });
    assert(Boolean(rawDirectInsert.error), 'Raw RLS INSERT blocks spoofing another user_id');

    const noteB = await notesService.createNote({
      title: 'User B Private Note',
      content: 'Isolated user B content'
    });
    assert((await notesService.listNotes()).length === 1 && noteB.userId === 'user-B', 'User B owns only own note');

    // 3. Delete note & verify error on double-delete
    sim.setActiveUser('user-A');
    await notesService.deleteNote(reminderNote.id);
    const afterDeleteA = await notesService.listNotes();
    assert(afterDeleteA.length === 2 && !afterDeleteA.some(n => n.id === reminderNote.id), 'User A deleted own note');

    await assertRejects(
      () => notesService.deleteNote(reminderNote.id),
      /not found|deleted/i,
      'Deleting non-existent/already-deleted note fails honestly'
    );

    // User B note stays untouched
    sim.setActiveUser('user-B');
    assert((await notesService.listNotes()).length === 1, 'User A delete does not impact User B notes');
  } finally {
    configureNotesClientForTests(null, null);
  }

  // =========================================================================
  // TEST 12: Planner Periods, Status Updates, Explicit Conversion & Summary
  // =========================================================================
  console.log('Test 12: Planner categories, period filters, status transitions & explicit conversion...');

  assert(NOTE_CATEGORY_OPTIONS.length === 12, 'Provides 12 personal financial planner categories');
  assert(
    mapPlannerCategoryToExpenseCategory('Electricity Bill', ['Utilities', 'Shopping', 'Other']) === 'Utilities' &&
      mapPlannerCategoryToExpenseCategory('Rent', ['Housing', 'Other']) === 'Housing',
    'Maps planner note categories cleanly to Expense categories'
  );

  const sim2 = createNotesRlsSupabaseSimulator();
  configureNotesClientForTests(sim2.client as never, true);
  sim2.setActiveUser('user-planner');

  try {
    const noteThisMonth = await notesService.createNote({
      title: 'Electricity Bill',
      category: 'Electricity Bill',
      estimatedAmountInput: '1850',
      targetDateInput: '2026-12-10',
      plannedYearInput: 2026,
      plannedMonthInput: 12,
      status: 'pending'
    });
    assert(noteThisMonth.content === '', 'Creates title-only planner note without requiring content');
    assert(formatNotePlannedPeriod(noteThisMonth) === 'Dec 2026', 'Formats planned period string cleanly');

    const noteNextMonth = await notesService.createNote({
      title: 'Upcoming Rent',
      category: 'Rent',
      estimatedAmountInput: '15000',
      plannedYearInput: 2027,
      plannedMonthInput: 1,
      status: 'pending'
    });
    const notePastMonth = await notesService.createNote({
      title: 'Past Internet Bill',
      category: 'Internet Bill',
      estimatedAmountInput: '999',
      plannedYearInput: 2026,
      plannedMonthInput: 10,
      status: 'completed'
    });
    const noteArchived = await notesService.createNote({
      title: 'Archived Idea',
      category: 'Shopping',
      estimatedAmountInput: '5000',
      plannedYearInput: 2027,
      plannedMonthInput: 3,
      status: 'archived'
    });

    const allPlannerNotes = await notesService.listNotes();
    const refDec2026 = new Date('2026-12-02T06:00:00Z');
    assert(
      filterAndSortNotes(allPlannerNotes, { periodScope: 'this_month', referenceDate: refDec2026 }).length === 1 &&
        filterAndSortNotes(allPlannerNotes, { periodScope: 'next_month', referenceDate: refDec2026 }).length === 1 &&
        filterAndSortNotes(allPlannerNotes, { periodScope: 'this_year', referenceDate: refDec2026 }).length === 2 &&
        filterAndSortNotes(allPlannerNotes, { periodScope: 'past_months', referenceDate: refDec2026 }).length === 1 &&
        filterAndSortNotes(allPlannerNotes, { periodScope: 'future_months', referenceDate: refDec2026 }).length === 2 &&
        filterAndSortNotes(allPlannerNotes, { selectedYear: 2027, selectedMonth: 1, referenceDate: refDec2026 })[0].id === noteNextMonth.id &&
        filterAndSortNotes(allPlannerNotes, {
          periodScope: 'custom_dates',
          customStartDate: '2026-12-01',
          customEndDate: '2026-12-31',
          referenceDate: refDec2026
        }).length === 1,
      'Supports All, This Month, Next Month, This Year, Past Months, Future Months, Month/Year & Custom Date filters'
    );

    const summary = calculateNotesPlannerSummary(allPlannerNotes);
    assert(
      summary.totalCount === 4 &&
        summary.pendingCount === 2 &&
        summary.completedCount === 1 &&
        summary.archivedCount === 1 &&
        summary.plannedTotal === 17849 &&
        summary.pendingTotal === 16850,
      'calculateNotesPlannerSummary excludes archived from plannedTotal and sums pending items accurately'
    );

    const statusUpdated = await notesService.updateNoteStatus(noteThisMonth.id, 'completed', noteThisMonth.updatedAt);
    assert(statusUpdated.status === 'completed', 'updateNoteStatus persists status transition');

    // Explicit Note -> Expense conversion via repository.addExpense({ ..., sourceNoteId }) + markNoteConvertedToExpense
    const expenseRows: Array<Record<string, unknown>> = [];
    const expMockClient = {
      auth: {
        async getSession() {
          return { data: { session: { user: { id: 'user-planner', email: 'planner@test.local' } } }, error: null };
        }
      },
      from(table: string) {
        let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: Record<string, unknown> = {};
        const filters: Array<{ col: string; val: unknown }> = [];
        const b: Record<string, unknown> = {
          select: () => b,
          insert: (p: Record<string, unknown>) => { op = 'insert'; payload = p; return b; },
          update: (p: Record<string, unknown>) => { op = 'update'; payload = p; return b; },
          delete: () => { op = 'delete'; return b; },
          eq: (c: string, v: unknown) => { filters.push({ col: c, val: v }); return b; },
          order: () => b,
          single: async () => {
            if (table === 'expenses' && op === 'insert') {
              if (expenseRows.some(r => r.source_note_id === payload.source_note_id)) {
                return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "idx_expenses_source_note_unique"' } };
              }
              const row = { id: 'exp-converted-1', ...payload, created_at: '2026-12-10T10:00:00Z' };
              expenseRows.push(row);
              return { data: row, error: null };
            }
            if (table === 'expenses' && op === 'update') {
              const id = filters.find(f => f.col === 'id')?.val;
              const idx = expenseRows.findIndex(r => r.id === id);
              if (idx === -1) return { data: null, error: { message: 'Not found' } };
              expenseRows[idx] = { ...expenseRows[idx], ...payload };
              return { data: expenseRows[idx], error: null };
            }
            return { data: null, error: null };
          },
          then: (res: (v: { data: unknown; error: unknown }) => unknown) => {
            if (table === 'expenses' && op === 'delete') {
              const id = filters.find(f => f.col === 'id')?.val;
              const idx = expenseRows.findIndex(r => r.id === id);
              if (idx !== -1) {
                const [removed] = expenseRows.splice(idx, 1);
                return Promise.resolve({ data: [{ id: removed.id }], error: null }).then(res);
              }
            }
            return Promise.resolve({ data: [], error: null }).then(res);
          }
        };
        return b;
      }
    };

    repository.clearUserData();
    repository.setActiveUserId('user-planner');
    configureRepositoryBackendForTests(expMockClient as never, true);

    const savedExpense = await repository.addExpense({
      title: noteThisMonth.title,
      amount: 1890,
      category: 'Utilities',
      date: '2026-12-10',
      paymentMethod: 'Bank Transfer',
      sourceNoteId: noteThisMonth.id
    });
    assert(savedExpense.sourceNoteId === noteThisMonth.id, 'Converted expense carries sourceNoteId');

    const linkedNote = await notesService.markNoteConvertedToExpense(
      noteThisMonth.id,
      savedExpense.id,
      'completed',
      statusUpdated.updatedAt
    );
    assert(
      linkedNote.linkedExpenseId === savedExpense.id &&
        Boolean(linkedNote.convertedAt) &&
        linkedNote.status === 'completed',
      'markNoteConvertedToExpense links saved expense ID and marks note completed'
    );

    // Duplicate conversion attempt rejected by partial unique constraint
    let duplicateBlocked = false;
    try {
      await repository.addExpense({
        title: noteThisMonth.title,
        amount: 1890,
        category: 'Utilities',
        date: '2026-12-10',
        paymentMethod: 'Bank Transfer',
        sourceNoteId: noteThisMonth.id
      });
    } catch {
      duplicateBlocked = true;
    }
    assert(duplicateBlocked && expenseRows.length === 1, 'Duplicate Note -> Expense conversion blocked cleanly');

    // Converted expense remains editable & deletable
    await repository.updateExpense(savedExpense.id, { amount: 1925 });
    assert(
      repository.getExpenses().find(e => e.id === savedExpense.id)?.amount === 1925,
      'Converted expense remains freely editable'
    );
    await repository.deleteExpense(savedExpense.id);
    assert(expenseRows.length === 0, 'Converted expense remains freely deletable');

    // Keep test variables explicitly validated
    assert(Boolean(notePastMonth.id) && Boolean(noteArchived.id), 'Planner test fixtures valid');
  } finally {
    configureNotesClientForTests(null, null);
    configureRepositoryBackendForTests(null, null);
    repository.clearUserData();
  }

  // =========================================================================
  // TEST 13: SQL Migrations, Navigation Wiring & Mobile Responsiveness Checks
  // =========================================================================
  console.log('Test 13: SQL migrations, explicit conversion modal, zero storage & mobile checks...');

  const migrationSql = fs.readFileSync(path.join(rootDir, 'supabase/migrations/20261125_notes_module.sql'), 'utf8');
  for (const requiredSql of [
    'CREATE TABLE IF NOT EXISTS public.notes',
    'user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE',
    'estimated_amount NUMERIC(12, 2) NULL',
    'estimated_amount IS NULL OR estimated_amount >= 0',
    'target_date DATE NULL',
    'additional_details TEXT NULL',
    'ENABLE ROW LEVEL SECURITY',
    'CREATE POLICY "notes_select_own"',
    'CREATE POLICY "notes_insert_own"',
    'CREATE POLICY "notes_update_own"',
    'CREATE POLICY "notes_delete_own"',
    'auth.uid() = user_id',
    "SET search_path = ''"
  ]) {
    assert(migrationSql.includes(requiredSql), `Migration SQL includes ${requiredSql}`);
  }
  assert(!/SECURITY DEFINER/i.test(migrationSql), 'Notes trigger avoids unnecessary SECURITY DEFINER');

  const upgradeSql = fs.readFileSync(
    path.join(rootDir, 'supabase/migrations/20261202_remove_debt_upgrade_notes_planner.sql'),
    'utf8'
  );
  for (const requiredUpgradeSql of [
    'ADD COLUMN IF NOT EXISTS category TEXT NULL',
    'ADD COLUMN IF NOT EXISTS planned_year INTEGER NULL',
    'ADD COLUMN IF NOT EXISTS planned_month INTEGER NULL',
    "ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending'",
    'ADD COLUMN IF NOT EXISTS linked_expense_id UUID NULL',
    'ADD COLUMN IF NOT EXISTS converted_at TIMESTAMPTZ NULL',
    'ADD COLUMN IF NOT EXISTS migrated_from_debt_id UUID NULL',
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_source_note_unique',
    'INSERT INTO public.notes',
    'ALTER TABLE public.expenses DROP COLUMN IF EXISTS debt_repayment_id;',
    'DROP TABLE IF EXISTS public.debt_repayments;',
    'DROP TABLE IF EXISTS public.debts;'
  ]) {
    assert(upgradeSql.includes(requiredUpgradeSql), `Upgrade migration SQL includes ${requiredUpgradeSql}`);
  }
  const detachPos = upgradeSql.indexOf('ALTER TABLE public.expenses DROP COLUMN IF EXISTS debt_repayment_id;');
  const dropRepayPos = upgradeSql.indexOf('DROP TABLE IF EXISTS public.debt_repayments;');
  const dropDebtsPos = upgradeSql.indexOf('DROP TABLE IF EXISTS public.debts;');
  assert(
    detachPos > 0 && dropRepayPos > detachPos && dropDebtsPos > dropRepayPos,
    'Upgrade migration safely detaches expenses.debt_repayment_id BEFORE dropping debt_repayments and debts'
  );
  assert(
    !/INSERT\s+INTO\s+public\.(expenses|incomes)/i.test(upgradeSql),
    'Upgrade migration never auto-creates expenses or incomes from migrated debts'
  );

  const nonLedgerNotesFiles = [
    'src/types/notes.ts',
    'src/utils/noteValidation.ts',
    'src/utils/memoMarkdown.ts',
    'src/services/notesService.ts',
    'src/services/memoPdfExport.ts',
    'src/components/notes/NotesEmptyState.tsx',
    'src/components/notes/DeleteNoteDialog.tsx',
    'src/components/notes/NoteCard.tsx',
    'src/components/notes/NotesList.tsx',
    'src/components/notes/NoteEditor.tsx',
    'src/components/notes/NotesView.tsx'
  ];

  for (const rel of nonLedgerNotesFiles) {
    const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    assert(!/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/.test(src), `Zero browser storage in ${rel}`);
    assert(!/service_role|SUPABASE_SERVICE_ROLE/i.test(src), `Zero service_role in ${rel}`);
    assert(!src.includes('dangerouslySetInnerHTML'), `Zero dangerouslySetInnerHTML in ${rel}`);
    assert(!/\binnerHTML\s*=/.test(src), `Zero innerHTML assignment in ${rel}`);
    assert(
      !/\b(addExpense|addIncome|addSavingsTransaction|createGoal|from\(['"](expenses|income|savings|goals|debts)['"]\))\b/.test(src),
      `Notes file ${rel} never creates automatic financial transactions`
    );
  }

  const convertModalSrc = fs.readFileSync(path.join(rootDir, 'src/components/notes/NoteToExpenseModal.tsx'), 'utf8');
  assert(
    !/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/.test(convertModalSrc) &&
      !/service_role|SUPABASE_SERVICE_ROLE/i.test(convertModalSrc) &&
      !convertModalSrc.includes('dangerouslySetInnerHTML'),
    'Legacy NoteToExpenseModal remains free of storage leaks, service_role, or raw HTML injection'
  );

  // Verify navigation wiring, responsive layout, clean Memo & A4 UI (zero financial clutter)
  const sidebarSrc = fs.readFileSync(path.join(rootDir, 'src/components/layout/Sidebar.tsx'), 'utf8');
  assert(
    sidebarSrc.includes("| 'notes'") && sidebarSrc.includes("id: 'notes', label: 'Notes'") && sidebarSrc.includes('print:hidden'),
    'Sidebar includes Notes tab and excludes navigation from A4 print output'
  );

  const mobileNavSrc = fs.readFileSync(path.join(rootDir, 'src/components/layout/MobileBottomNav.tsx'), 'utf8');
  assert(
    mobileNavSrc.includes("'notes'") &&
      mobileNavSrc.includes('print:hidden') &&
      (mobileNavSrc.includes("handleSelectTab('notes')") ||
        (mobileNavSrc.includes("tab: 'notes'") && mobileNavSrc.includes('handleSelectTab(tab)'))),
    'MobileBottomNav includes Notes navigation and print:hidden'
  );

  const headerSrc = fs.readFileSync(path.join(rootDir, 'src/components/layout/Header.tsx'), 'utf8');
  assert(headerSrc.includes('print:hidden'), 'Header hides cleanly when printing A4 memos');

  const appSrc = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
  assert(
    appSrc.includes("activeTab === 'notes'") && appSrc.includes('<NotesView') && appSrc.includes('print:overflow-visible'),
    'App.tsx routes to NotesView and supports multi-page print overflow'
  );

  const notesViewSrc = fs.readFileSync(path.join(rootDir, 'src/components/notes/NotesView.tsx'), 'utf8');
  assert(
    notesViewSrc.includes('New Memo') &&
      notesViewSrc.includes('AUTO_SAVE_DELAY_MS') &&
      notesViewSrc.includes('flushSaveNow') &&
      notesViewSrc.includes('exportMemoToPDF') &&
      notesViewSrc.includes('window.print()') &&
      notesViewSrc.includes('Search memos by title or content') &&
      notesViewSrc.includes('DeleteNoteDialog') &&
      notesViewSrc.includes('mobileReaderOpen') &&
      notesViewSrc.includes('text-base md:text-sm') &&
      !notesViewSrc.includes('NoteToExpenseModal') &&
      !notesViewSrc.includes('Estimated budget') &&
      !notesViewSrc.includes('Planned Total'),
    'NotesView provides Apple Notes + A4 Memo workflow with auto-save, PDF/Print export, mobile drill-down, and zero financial UI'
  );

  const noteEditorSrc = fs.readFileSync(path.join(rootDir, 'src/components/notes/NoteEditor.tsx'), 'utf8');
  assert(
    noteEditorSrc.includes('max-w-[210mm]') &&
      noteEditorSrc.includes('min-h-[297mm]') &&
      noteEditorSrc.includes('Heading1') &&
      noteEditorSrc.includes('Heading2') &&
      noteEditorSrc.includes('Bold') &&
      noteEditorSrc.includes('Italic') &&
      noteEditorSrc.includes('ListOrdered') &&
      noteEditorSrc.includes('Undo2') &&
      noteEditorSrc.includes('Redo2') &&
      noteEditorSrc.includes('xos-memo-print-sheet') &&
      noteEditorSrc.includes('text-base md:text-sm') &&
      !noteEditorSrc.includes('Estimated budget') &&
      !noteEditorSrc.includes('Add to Expenses'),
    'NoteEditor provides centered 210mm x 297mm A4 paper surface, practical formatting toolbar, print layout, and zero financial UI'
  );

  const noteCardSrc = fs.readFileSync(path.join(rootDir, 'src/components/notes/NoteCard.tsx'), 'utf8');
  assert(
    noteCardSrc.includes('extractPlainTextFromMarkdown') &&
      !noteCardSrc.includes('Estimated budget') &&
      !noteCardSrc.includes('currency'),
    'NoteCard renders clean Apple Notes-style preview without financial badges or currency clutter'
  );

  const indexCssSrc = fs.readFileSync(path.join(rootDir, 'src/index.css'), 'utf8');
  assert(
    indexCssSrc.includes('@media print') &&
      indexCssSrc.includes('size: A4 portrait') &&
      indexCssSrc.includes('.xos-memo-editor') &&
      indexCssSrc.includes('.xos-memo-print-body'),
    'Global CSS defines clean A4 @media print rules and memo typography classes'
  );

  assert(NOTE_TYPE_OPTIONS.length === 6, 'Supports all 6 legacy NoteType options invisibly');

  // =========================================================================
  // TEST 14: Memo Markdown Parser, Payload Preservation & Multi-Page A4 PDF
  // =========================================================================
  console.log('Test 14: Memo Markdown parsing, legacy-field preservation & multi-page A4 PDF export...');

  const sampleMarkdown = [
    '# Quarterly Architecture Review',
    '',
    '## Executive Summary',
    '',
    'This memo outlines **key engineering milestones** and *critical deliverables* for Q4.',
    '',
    '- Audit RLS policies across tables',
    '- Verify ***zero-regression*** migrations',
    '',
    '1. Review backup snapshots',
    '2. Export executive sign-off PDF',
    '',
    '<script>alert("xss")</script> stays literal text.'
  ].join('\n');

  const parsedBlocks = parseMemoMarkdown(sampleMarkdown);
  assert(parsedBlocks.length === 6, `Parsed 6 Markdown blocks cleanly (got ${parsedBlocks.length})`);
  assert(parsedBlocks[0].type === 'h1' && parsedBlocks[1].type === 'h2', 'Parsed H1 and H2 blocks');
  assert(parsedBlocks[2].type === 'p', 'Parsed paragraph block');
  assert(parsedBlocks[3].type === 'ul' && parsedBlocks[3].items.length === 2, 'Parsed bullet list with 2 items');
  assert(parsedBlocks[4].type === 'ol' && parsedBlocks[4].items.length === 2, 'Parsed numbered list with 2 items');

  const inlineRuns = parseInlineMarkdown('Normal **bold** and *italic* and ***both*** text');
  assert(
    inlineRuns.some(r => r.text === 'bold' && r.bold && !r.italic) &&
      inlineRuns.some(r => r.text === 'italic' && !r.bold && r.italic) &&
      inlineRuns.some(r => r.text === 'both' && r.bold && r.italic),
    'Inline Markdown parser preserves bold, italic, and bold+italic runs'
  );

  const plainExcerpt = extractPlainTextFromMarkdown(sampleMarkdown);
  assert(
    plainExcerpt.includes('Quarterly Architecture Review') &&
      plainExcerpt.includes('key engineering milestones') &&
      !plainExcerpt.includes('**') &&
      !plainExcerpt.includes('## '),
    'Plain text excerpt strips Markdown syntax cleanly'
  );
  assert(countMemoWords('# Title\n\nOne two **three** four') === 5, 'Memo word count counts readable words');

  // Verify buildMemoCreatePayload / buildMemoUpdatePayload / buildMemoDuplicatePayload
  const newMemoPayload = buildMemoCreatePayload({
    title: '  Weekly Operations Memo  ',
    content: '# Agenda\n\n- Sync deliverables',
    targetDate: '2026-12-15'
  });
  assert(
    newMemoPayload.title === 'Weekly Operations Memo' &&
      newMemoPayload.noteType === 'general' &&
      newMemoPayload.targetDateInput === '2026-12-15' &&
      newMemoPayload.estimatedAmountInput === null &&
      newMemoPayload.status === 'pending',
    'buildMemoCreatePayload produces clean non-financial memo defaults'
  );

  const legacyFinancialNote: Note = {
    id: 'legacy-note-1',
    userId: 'user-1',
    title: 'Old Planner Note',
    content: 'Initial body',
    noteType: 'purchase_plan',
    category: 'Bills',
    estimatedAmount: 4500,
    targetDate: '2026-12-20',
    plannedYear: 2026,
    plannedMonth: 12,
    status: 'pending',
    linkedExpenseId: null,
    convertedAt: null,
    migratedFromDebtId: null,
    additionalDetails: 'Preserve invisible details',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z'
  };

  const preservedUpdatePayload = buildMemoUpdatePayload(
    {
      title: 'Edited Memo Title',
      content: 'Updated memo paragraph',
      targetDate: null
    },
    legacyFinancialNote
  );
  assert(
    preservedUpdatePayload.title === 'Edited Memo Title' &&
      preservedUpdatePayload.content === 'Updated memo paragraph' &&
      preservedUpdatePayload.targetDateInput === '' &&
      preservedUpdatePayload.noteType === 'purchase_plan' &&
      preservedUpdatePayload.category === 'Bills' &&
      preservedUpdatePayload.estimatedAmountInput === 4500 &&
      preservedUpdatePayload.plannedYearInput === 2026 &&
      preservedUpdatePayload.plannedMonthInput === 12 &&
      preservedUpdatePayload.additionalDetailsInput === 'Preserve invisible details' &&
      preservedUpdatePayload.status === 'pending',
    'buildMemoUpdatePayload updates memo text/date while preserving all existing DB columns invisibly'
  );

  const duplicatePayload = buildMemoDuplicatePayload({
    title: 'Edited Memo Title',
    content: 'Updated memo paragraph',
    targetDate: '2026-12-22'
  });
  assert(
    duplicatePayload.title === 'Edited Memo Title (Copy)' &&
      duplicatePayload.noteType === 'general' &&
      duplicatePayload.estimatedAmountInput === null &&
      duplicatePayload.targetDateInput === '2026-12-22' &&
      duplicatePayload.status === 'pending',
    'buildMemoDuplicatePayload duplicates clean memo copy without cloning legacy financial amounts'
  );

  // Multi-page A4 PDF generation check (real jsPDF output)
  const pdfFilename = buildMemoPdfFilename('Q4 Executive Memo: Engineering & Ops!');
  assert(pdfFilename.endsWith('.pdf') && !/[:!]/.test(pdfFilename), `Sanitized PDF filename: ${pdfFilename}`);

  const longParagraphs = Array.from({ length: 42 }, (_, idx) =>
    `Paragraph ${idx + 1}: **OVELIS A4 Document Export** validates natural vertical flow across multiple A4 sheets without fixed-height truncation or overlapping lines in the *production PDF renderer*.`
  ).join('\n\n');

  const multiPagePdf = buildMemoPdfDocument({
    title: 'Multi-Page Executive Memo Verification',
    content: `# Executive Overview\n\n${longParagraphs}`,
    targetDate: '2026-12-05'
  });
  const pageCount = multiPagePdf.getNumberOfPages();
  const pageWidth = Math.round(multiPagePdf.internal.pageSize.getWidth());
  const pageHeight = Math.round(multiPagePdf.internal.pageSize.getHeight());
  const pdfBytes = multiPagePdf.output('arraybuffer');
  assert(
    pageWidth === 210 && pageHeight === 297 && pageCount >= 2 && pdfBytes.byteLength > 2000,
    `Multi-page A4 PDF generated (${pageWidth}mm x ${pageHeight}mm, ${pageCount} pages, ${pdfBytes.byteLength} bytes)`
  );

  console.log('ALL OVELIS MEMO, A4 DOCUMENT EDITOR & NOTES TESTS PASSED SUCCESSFULLY!');
}

runNotesTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
