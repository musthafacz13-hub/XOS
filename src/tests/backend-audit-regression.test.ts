import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { repository, configureRepositoryBackendForTests } from '../services/repository.js';
import { monthlySuggestionsService, resetMonthlySuggestionsStateForTests } from '../services/monthlySuggestionsService.js';
import { notesService, configureNotesClientForTests } from '../services/notesService.js';
import {
  handleAssistantRequest,
  handleSpeakRequest,
  handleTranscribeRequest
} from '../../api/_lib/aiHandler.js';
import {
  enforceAiRateLimit,
  parseAndValidateJsonRequest,
  resetAiRateLimitBucketsForTests
} from '../../api/_lib/httpSecurity.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const NOTE_ID = '22222222-2222-4222-8222-222222222222';
const EXP_ID = '33333333-3333-4333-8333-333333333333';

test('OVELIS Backend Audit — Repository Numeric & Date Validation Regressions', async (t) => {
  t.beforeEach(() => {
    configureRepositoryBackendForTests(null, false);
    repository.clearUserData();
    repository.setActiveUserId(USER_ID);
  });

  await t.test('expenses reject blank titles, NaN/Infinity/sub-cent, and invalid calendar dates', async () => {
    await assert.rejects(
      () => repository.addExpense({ title: '   ', amount: 100, category: 'Food', date: '2026-05-01', paymentMethod: 'Cash' }),
      /title/i
    );
    await assert.rejects(
      () => repository.addExpense({ title: 'Coffee', amount: Number.NaN, category: 'Food', date: '2026-05-01', paymentMethod: 'Cash' }),
      /greater than zero/i
    );
    await assert.rejects(
      () => repository.addExpense({ title: 'Coffee', amount: Number.POSITIVE_INFINITY, category: 'Food', date: '2026-05-01', paymentMethod: 'Cash' }),
      /greater than zero/i
    );
    await assert.rejects(
      () => repository.addExpense({ title: 'Coffee', amount: 0.004, category: 'Food', date: '2026-05-01', paymentMethod: 'Cash' }),
      /greater than zero/i
    );
    await assert.rejects(
      () => repository.addExpense({ title: 'Coffee', amount: 150, category: 'Food', date: '2026-02-30', paymentMethod: 'Cash' }),
      /valid expense date/i
    );
    await assert.rejects(
      () =>
        repository.addExpense({
          title: 'Rent',
          amount: 1000,
          category: 'Housing',
          date: '2026-05-01',
          paymentMethod: 'Cash',
          isRecurring: true,
          recurringFrequency: 'Monthly',
          recurrenceEndDate: '2026-04-31'
        }),
      /recurrence end date/i
    );

    await repository.addIncome({
      title: 'Cash Float',
      amount: 500,
      source: 'Salary',
      paymentMethod: 'Cash',
      date: '2026-05-01'
    });

    const saved = await repository.addExpense({
      title: '  Lunch  ',
      amount: 120.456,
      category: 'Food',
      date: '2026-05-01',
      paymentMethod: 'Cash'
    });
    assert.equal(saved.id.startsWith('e_'), true);

    await assert.rejects(() => repository.updateExpense(saved.id, { title: '   ' }), /title/i);
    await assert.rejects(() => repository.updateExpense(saved.id, { date: '2026-02-30' }), /valid expense date/i);
  });

  await t.test('incomes reject blank titles on update, NaN/sub-cent, and invalid calendar dates', async () => {
    await assert.rejects(
      () => repository.addIncome({ title: 'Salary', amount: Number.NaN, source: 'Salary', date: '2026-05-01' }),
      /greater than zero/i
    );
    await assert.rejects(
      () => repository.addIncome({ title: 'Salary', amount: 500, source: 'Salary', date: '2026-02-30' }),
      /valid income date/i
    );

    const inc = await repository.addIncome({ title: 'Consulting', amount: 2500, source: 'Freelance', date: '2026-05-01' });
    await assert.rejects(() => repository.updateIncome(inc.id, { title: '' }), /title/i);
    await assert.rejects(() => repository.updateIncome(inc.id, { date: '2026-04-31' }), /valid income date/i);
  });

  await t.test('savings goals & transactions reject NaN/Infinity, sub-cent, and invalid dates', async () => {
    await assert.rejects(
      () => repository.addSavingsGoal({ name: 'Emergency', targetAmount: Number.NaN }),
      /valid non-negative/i
    );
    await assert.rejects(
      () => repository.addSavingsGoal({ name: 'Emergency', targetAmount: Number.POSITIVE_INFINITY }),
      /valid non-negative/i
    );
    await assert.rejects(
      () => repository.addSavingsGoal({ name: 'Emergency', targetAmount: 1000, initialDeposit: Number.NaN }),
      /valid non-negative/i
    );
    await assert.rejects(
      () => repository.addSavingsGoal({ name: 'Emergency', targetAmount: 1000, targetDate: '2026-02-30' }),
      /valid target date/i
    );

    await repository.addIncome({
      title: 'Reserve Funding',
      amount: 1000,
      source: 'Salary',
      paymentMethod: 'Cash',
      date: '2026-05-01'
    });

    const sg = await repository.addSavingsGoal({ name: 'Reserve', targetAmount: 10000, initialDeposit: 500, initialDepositDate: '2026-05-01' });
    await assert.rejects(() => repository.updateSavingsGoal(sg.id, { name: '  ' }), /name is required/i);
    await assert.rejects(() => repository.updateSavingsGoal(sg.id, { targetAmount: Number.NaN }), /valid non-negative/i);

    await assert.rejects(
      () => repository.addSavingsTransaction({ savingsGoalId: sg.id, amount: 0.001, type: 'deposit', date: '2026-05-02' }),
      /greater than zero/i
    );
    await assert.rejects(
      () => repository.addSavingsTransaction({ savingsGoalId: sg.id, amount: 100, type: 'deposit', date: '2026-02-30' }),
      /valid transaction date/i
    );
  });

  await t.test('goals, salary payouts, and debt updates reject NaN/sub-cent and invalid/inverted dates', async () => {
    await assert.rejects(
      () => repository.addGoal({ title: 'Laptop', category: 'Personal', targetAmount: 0.001, priority: 'High' }),
      /greater than zero/i
    );
    await assert.rejects(
      () => repository.addGoal({ title: 'Laptop', category: 'Personal', targetAmount: 5000, priority: 'High', targetDate: '2026-02-30' }),
      /valid target date/i
    );
    const goal = await repository.addGoal({ title: 'Book', category: 'Learning', targetAmount: 1500, priority: 'Medium' });
    await assert.rejects(() => repository.updateGoal(goal.id, { title: ' ' }), /title is required/i);

    await assert.rejects(
      () => repository.recordSalaryPayout({ periodStart: '2026-05-01', periodEnd: '2026-05-31', amountPaid: 0.001, paidAt: '2026-05-31' }),
      /greater than zero/i
    );
    await assert.rejects(
      () => repository.recordSalaryPayout({ periodStart: '2026-05-31', periodEnd: '2026-05-01', amountPaid: 5000, paidAt: '2026-05-31' }),
      /after the end date/i
    );
    await assert.rejects(
      () => repository.recordSalaryPayout({ periodStart: '2026-02-30', periodEnd: '2026-03-01', amountPaid: 5000, paidAt: '2026-03-01' }),
      /period start date/i
    );

    const debt = await repository.addDebt({
      personName: 'Arjun',
      direction: 'pay',
      originalAmount: 1000,
      date: '2026-05-01'
    });
    await assert.rejects(() => repository.updateDebt(debt.id, { date: '2026-02-30' }), /valid date/i);
    await assert.rejects(() => repository.updateDebt(debt.id, { dueDate: '2026-04-31' }), /valid due date/i);
  });
});

test('OVELIS Backend Audit — Notes Atomic Conversion & AI Payload Guards', async () => {
  const capturedArgsRef: { current: Record<string, unknown> | null } = { current: null };
  const mockClient = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: USER_ID } } }, error: null };
      }
    },
    async rpc(_fn: string, args: Record<string, unknown>) {
      capturedArgsRef.current = args;
      return {
        data: {
          expense: { id: EXP_ID, title: args.p_title, amount: args.p_amount },
          note: {
            id: NOTE_ID,
            user_id: USER_ID,
            title: 'Plan',
            content: '',
            note_type: 'purchase_plan',
            estimated_amount: args.p_amount,
            target_date: args.p_date,
            status: 'completed',
            linked_expense_id: EXP_ID,
            created_at: '2026-05-01T00:00:00Z',
            updated_at: '2026-05-01T00:00:00Z'
          }
        },
        error: null
      };
    }
  } as unknown as SupabaseClient;

  configureNotesClientForTests(mockClient, true);

  await assert.rejects(
    () =>
      notesService.convertNoteToExpenseAtomic(NOTE_ID, {
        title: '   ',
        amount: 200,
        category: 'Shopping',
        date: '2026-05-01',
        payment_method: 'Cash'
      }),
    /title is required/i
  );

  await assert.rejects(
    () =>
      notesService.convertNoteToExpenseAtomic(NOTE_ID, {
        title: 'Keyboard',
        amount: Number.NaN,
        category: 'Shopping',
        date: '2026-05-01',
        payment_method: 'Cash'
      }),
    /greater than zero/i
  );

  await assert.rejects(
    () =>
      notesService.convertNoteToExpenseAtomic(NOTE_ID, {
        title: 'Keyboard',
        amount: 2500,
        category: 'Shopping',
        date: '2026-02-30',
        payment_method: 'Cash'
      }),
    /valid expense date/i
  );

  const okRes = await notesService.convertNoteToExpenseAtomic(NOTE_ID, {
    title: '  Keyboard  ',
    amount: 2499.999,
    category: 'Shopping',
    date: '2026-05-01',
    payment_method: 'UPI'
  });
  assert.equal(okRes.expense.amount, 2500);
  assert.equal(capturedArgsRef.current?.p_title, 'Keyboard');
  configureNotesClientForTests(null, null);

  // Reject array payloads on AI endpoints when env config is active
  const origEnv = { ...process.env };
  try {
    process.env.NODE_ENV = 'development';
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.GROQ_API_KEY;
    process.env.GEMINI_API_KEY = 'test-key';
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.VITE_SUPABASE_ANON_KEY;
    // With AI key and no supabase cfg -> 503 fail closed
    const cfgCheck = await handleAssistantRequest([], undefined);
    assert.equal(cfgCheck.status, 503);

    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    const validAuthFetch: typeof fetch = async () => new Response(JSON.stringify({ id: USER_ID }), { status: 200 });

    const arrAssistant = await handleAssistantRequest([], 'Bearer tok', { fetchImpl: validAuthFetch });
    assert.equal(arrAssistant.status, 400);

    const arrTranscribe = await handleTranscribeRequest([], 'Bearer tok', { fetchImpl: validAuthFetch });
    assert.equal(arrTranscribe.status, 400);

    const arrSpeak = await handleSpeakRequest([], 'Bearer tok', { fetchImpl: validAuthFetch });
    assert.equal(arrSpeak.status, 400);
  } finally {
    process.env = origEnv;
  }
});

test('OVELIS Backend Audit — 20261205 Hardening Migration & Preflight SQL Verification', () => {
  const rootDir = path.resolve(import.meta.dirname, '..', '..');
  const hardeningSql = fs.readFileSync(
    path.join(rootDir, 'supabase/migrations/20261205_production_backend_hardening.sql'),
    'utf8'
  );
  const preflightSql = fs.readFileSync(
    path.join(rootDir, 'supabase/preflight/production_preflight_and_debt_reconciliation.sql'),
    'utf8'
  );

  assert(hardeningSql.includes('CREATE OR REPLACE FUNCTION public.convert_note_to_expense'), 'Hardens convert_note_to_expense');
  assert(hardeningSql.includes("SET search_path = ''"), 'Pins empty search_path');
  assert(hardeningSql.includes('FOR UPDATE'), 'Adds FOR UPDATE row locking');
  assert(hardeningSql.includes("'NaN'::numeric") || hardeningSql.includes("'NaN'"), 'Guards against NaN numeric values');
  assert(hardeningSql.includes('xos_sync_savings_balance'), 'Hardens savings withdrawal concurrency trigger');
  assert(hardeningSql.includes('xos_guard_finite_numeric_amounts'), 'Installs finite numeric trigger across tables');
  assert(hardeningSql.includes('REVOKE ALL ON FUNCTION public.xos_sync_savings_balance() FROM PUBLIC, anon, authenticated'), 'Revokes internal trigger execute grants');

  assert(preflightSql.includes('supabase_migrations.schema_migrations'), 'Preflight inspects schema_migrations');
  assert(preflightSql.includes('pg_stat_user_tables'), 'Preflight inspects all public tables');
  assert(!/\bDROP\s+TABLE\b/i.test(preflightSql), 'Preflight never contains destructive DROP TABLE');
  assert(!/\bDROP\s+FUNCTION\b/i.test(preflightSql), 'Preflight never contains destructive DROP FUNCTION');

  const repairSql = fs.readFileSync(
    path.join(rootDir, 'supabase/migrations/20261216_backend_audit_repairs.sql'),
    'utf8'
  );
  const fullPreflightSql = fs.readFileSync(
    path.join(rootDir, 'supabase/preflight/preflight_inspection_script.sql'),
    'utf8'
  );
  const postVerifySql = fs.readFileSync(
    path.join(rootDir, 'supabase/preflight/post_migration_verification_script.sql'),
    'utf8'
  );

  assert(repairSql.includes('xos_reset_user_data'), '20261216 repair migration updates xos_reset_user_data');
  assert(repairSql.includes('monthly_expense_suggestion_logs'), '20261216 repair migration cleans monthly_expense_suggestion_logs on reset');
  assert(repairSql.includes('app_update_reads'), '20261216 repair migration cleans app_update_reads on reset');
  assert(fullPreflightSql.includes('needs_initplan_optimization'), 'Preflight script audits RLS initplan expressions');
  assert(fullPreflightSql.includes('monthly_expense_suggestions'), 'Preflight script covers monthly suggested expenses');
  assert(postVerifySql.includes('uq_monthly_suggestion_logs_linked_expense'), 'Post-verification checks unique linked expense index');
  assert(!/\bDROP\s+TABLE\b/i.test(fullPreflightSql), 'Preflight inspection script never drops tables');
});

test('OVELIS Backend Audit — Serverless HTTP Security & importJSON Prototype Guards', async () => {
  resetAiRateLimitBucketsForTests();

  const nonJsonRes = parseAndValidateJsonRequest({
    headers: { 'content-type': 'text/plain' },
    body: '{}'
  });
  assert.equal(nonJsonRes.ok, false);
  if (!nonJsonRes.ok) assert.equal(nonJsonRes.status, 415);

  const malformedRes = parseAndValidateJsonRequest({
    headers: { 'content-type': 'application/json' },
    body: '{bad json'
  });
  assert.equal(malformedRes.ok, false);
  if (!malformedRes.ok) assert.equal(malformedRes.status, 400);

  const hugeRes = parseAndValidateJsonRequest({
    headers: { 'content-type': 'application/json', 'content-length': String(5 * 1024 * 1024) },
    body: '{}'
  });
  assert.equal(hugeRes.ok, false);
  if (!hugeRes.ok) assert.equal(hugeRes.status, 413);

  const pollutedRes = parseAndValidateJsonRequest({
    headers: { 'content-type': 'application/json' },
    body: '{"message":"hi","__proto__":{"polluted":"yes"},"nested":{"constructor":{"x":1}}}'
  });
  assert.equal(pollutedRes.ok, true);
  if (pollutedRes.ok) {
    const clean = pollutedRes.body as Record<string, any>;
    assert.equal(Object.prototype.hasOwnProperty.call(clean, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(clean.nested, 'constructor'), false);
    assert.equal(({} as any).polluted, undefined);
  }

  const capturedHeaders: Record<string, string> = {};
  const writer = { setHeader: (k: string, v: string) => { capturedHeaders[k] = v; } };
  const baseTime = 1_700_000_000_000;
  for (let i = 0; i < 60; i++) {
    const gate = enforceAiRateLimit(
      { headers: { 'x-forwarded-for': '203.0.113.5', authorization: 'Bearer user-token-1' } },
      writer,
      baseTime
    );
    assert.equal(gate.allowed, true);
  }
  const blocked = enforceAiRateLimit(
    { headers: { 'x-forwarded-for': '203.0.113.5', authorization: 'Bearer user-token-1' } },
    writer,
    baseTime + 500
  );
  assert.equal(blocked.allowed, false);
  if (!blocked.allowed) {
    assert.equal(blocked.status, 429);
    assert.ok(Number(capturedHeaders['Retry-After']) >= 1);
  }
  resetAiRateLimitBucketsForTests();

  configureRepositoryBackendForTests(null, false);
  repository.clearUserData();
  assert.equal(repository.importJSON('[]'), false);
  assert.equal(
    repository.importJSON('{"__proto__":{"pwned":true},"expenses":[{"id":"e1","title":"Lunch","amount":200}]}'),
    true
  );
  assert.equal(({} as any).pwned, undefined);
  assert.equal(repository.getExpenses().length, 1);

  // Verify repository reset hooks automatically clear monthlySuggestionsService in-memory state
  configureRepositoryBackendForTests(null, false);
  repository.setActiveUserId(USER_ID);
  await monthlySuggestionsService.loadUserData(true);
  await monthlySuggestionsService.createSuggestion({
    title: 'Temp Water Plan',
    category: 'Utilities',
    suggestedAmount: 400,
    dueDay: 5,
    isActive: true
  });
  assert.equal(monthlySuggestionsService.getSnapshot().suggestions.length, 1);
  await repository.resetUserData();
  assert.equal(monthlySuggestionsService.getSnapshot().suggestions.length, 0);
  assert.equal(monthlySuggestionsService.getSnapshot().isReady, false);
  resetMonthlySuggestionsStateForTests();
  repository.clearUserData();
});

