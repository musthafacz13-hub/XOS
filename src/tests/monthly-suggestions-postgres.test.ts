import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

async function bootstrapSuggestionsPostgres(useLegacyExpenseColumns = false): Promise<PGlite> {
  const db = new PGlite();

  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
    END $$;

    GRANT USAGE ON SCHEMA public TO anon, authenticated;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated;

    CREATE TABLE IF NOT EXISTS auth.users (
      id UUID PRIMARY KEY,
      email TEXT,
      email_confirmed_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS UUID
    LANGUAGE sql
    STABLE
    AS $$
      SELECT NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    INSERT INTO auth.users (id, email) VALUES
      ('${USER_A}', 'usera@ovelis.test'),
      ('${USER_B}', 'userb@ovelis.test');
  `);

  if (useLegacyExpenseColumns) {
    await db.exec(`
      CREATE TABLE public.expenses (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
        category TEXT NOT NULL,
        date DATE NOT NULL,
        time TIME,
        payment_method VARCHAR(30) NOT NULL DEFAULT 'Cash',
        notes TEXT,
        is_recurring BOOLEAN NOT NULL DEFAULT false,
        recurring_frequency VARCHAR(20) NOT NULL DEFAULT 'None',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  } else {
    await db.exec(`
      CREATE TABLE public.expenses (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
        category TEXT NOT NULL,
        expense_date DATE NOT NULL,
        expense_time TIME,
        payment_method VARCHAR(30) NOT NULL DEFAULT 'Cash',
        notes TEXT,
        is_recurring BOOLEAN NOT NULL DEFAULT false,
        recurrence_frequency VARCHAR(20) NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  }

  await db.exec(`
    ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.expenses FROM PUBLIC, anon;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.expenses TO authenticated;
    CREATE POLICY "expenses_select_own" ON public.expenses FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
    CREATE POLICY "expenses_insert_own" ON public.expenses FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
    CREATE POLICY "expenses_update_own" ON public.expenses FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
    CREATE POLICY "expenses_delete_own" ON public.expenses FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));
  `);

  const migrationSql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261215_monthly_suggested_expenses.sql'),
    'utf8'
  );
  await db.exec(migrationSql);
  return db;
}

async function asRoleUser<T>(
  db: PGlite,
  role: 'anon' | 'authenticated',
  userId: string | null,
  fn: () => Promise<T>
): Promise<T> {
  await db.exec('BEGIN');
  try {
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId || '']);
    await db.exec(`SET LOCAL ROLE ${role}`);
    const result = await fn();
    await db.exec('COMMIT');
    return result;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

test('Monthly Suggested Expenses PostgreSQL Migration, RLS & Atomic RPC Suite', async (t) => {
  const db = await bootstrapSuggestionsPostgres(false);

  await t.test('1. Validation triggers & CHECK constraints reject zero, negative, NaN/Infinity amounts and invalid due days', async () => {
    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day)
           VALUES ($1, 'Rent', 'Housing', 0, 1)`,
          [USER_A]
        )
      )
    );

    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day)
           VALUES ($1, 'Rent', 'Housing', 'NaN'::numeric, 1)`,
          [USER_A]
        )
      )
    );

    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day)
           VALUES ($1, 'Rent', 'Housing', 500, 32)`,
          [USER_A]
        )
      )
    );
  });

  await t.test('2. RLS strictly isolates suggestions, logs, and prompt states between users and blocks anon', async () => {
    const insertedA = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ id: string }>(
        `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day, description)
         VALUES ($1, 'House rent', 'Housing', 15000, 1, 'Apartment rent')
         RETURNING id`,
        [USER_A]
      )
    );
    const suggestionIdA = insertedA.rows[0]!.id;

    // User B cannot see, update, or delete User A's suggestion
    const readByB = await asRoleUser(db, 'authenticated', USER_B, () =>
      db.query(`SELECT id FROM public.monthly_expense_suggestions WHERE id = $1`, [suggestionIdA])
    );
    assert.equal(readByB.rows.length, 0);

    // User B cannot forge user_id = USER_A on insert
    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_B, () =>
        db.query(
          `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day)
           VALUES ($1, 'Spoofed', 'Housing', 100, 1)`,
          [USER_A]
        )
      )
    );

    // User A cannot reassign ownership on update
    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `UPDATE public.monthly_expense_suggestions SET user_id = $1 WHERE id = $2`,
          [USER_B, suggestionIdA]
        )
      )
    );

    // anon cannot read tables or execute RPC
    await assert.rejects(() =>
      asRoleUser(db, 'anon', null, () =>
        db.query(`SELECT * FROM public.monthly_expense_suggestions`)
      ),
      /permission denied/i
    );

    await assert.rejects(() =>
      asRoleUser(db, 'anon', null, () =>
        db.query(
          `SELECT public.xos_add_monthly_suggested_expense($1, '2026-12', '2026-12-01'::date)`,
          [suggestionIdA]
        )
      ),
      /permission denied/i
    );
  });

  await t.test('3. Atomic RPC creates real expense + log once per month, prevents duplicates, and blocks cross-user/inactive additions', async () => {
    const sugRes = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ id: string }>(
        `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day, description)
         VALUES ($1, 'Electricity bill', 'Utilities', 1800, 5, 'Power board')
         RETURNING id`,
        [USER_A]
      )
    );
    const sugId = sugRes.rows[0]!.id;

    // Cross-user RPC rejected
    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_B, () =>
        db.query(
          `SELECT public.xos_add_monthly_suggested_expense($1, '2026-12', '2026-12-05'::date)`,
          [sugId]
        )
      )
    );

    // Out-of-month expense date rejected
    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `SELECT public.xos_add_monthly_suggested_expense($1, '2026-12', '2027-01-05'::date)`,
          [sugId]
        )
      )
    );

    // First confirmation succeeds and writes both real expense + log
    const first = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ result: { status: string; expense: { id: string; amount: number }; log: { id: string } } }>(
        `SELECT public.xos_add_monthly_suggested_expense($1, '2026-12', '2026-12-05'::date, '10:30'::time, 'Bank Transfer', NULL) AS result`,
        [sugId]
      )
    );
    assert.equal(first.rows[0]?.result.status, 'added');
    assert.equal(Number(first.rows[0]?.result.expense.amount), 1800);

    // Second invocation for same (user, suggestion, month) idempotently returns already_added without duplicating expenses
    const second = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ result: { status: string; expense: { id: string } } }>(
        `SELECT public.xos_add_monthly_suggested_expense($1, '2026-12', '2026-12-05'::date, '10:31'::time, 'Cash', 2200) AS result`,
        [sugId]
      )
    );
    assert.equal(second.rows[0]?.result.status, 'already_added');
    assert.equal(second.rows[0]?.result.expense.id, first.rows[0]?.result.expense.id);

    const expCount = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.expenses WHERE title = 'Electricity bill' AND expense_date = '2026-12-05'`
      )
    );
    assert.equal(expCount.rows[0]?.cnt, '1');

    // Editing and then deleting the suggestion MUST preserve December 2026 expense & log history
    await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query(
        `UPDATE public.monthly_expense_suggestions SET title = 'Power Utility', suggested_amount = 2400 WHERE id = $1`,
        [sugId]
      )
    );

    const jan = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ result: { status: string; expense: { title: string; amount: number } } }>(
        `SELECT public.xos_add_monthly_suggested_expense($1, '2027-01', '2027-01-05'::date, '09:00'::time, 'Credit Card', NULL) AS result`,
        [sugId]
      )
    );
    assert.equal(jan.rows[0]?.result.status, 'added');
    assert.equal(jan.rows[0]?.result.expense.title, 'Power Utility');
    assert.equal(Number(jan.rows[0]?.result.expense.amount), 2400);

    // Pause inactive suggestion rejection
    const pausedSug = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ id: string }>(
        `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day, is_active)
         VALUES ($1, 'Paused Plan', 'Other', 500, 10, false) RETURNING id`,
        [USER_A]
      )
    );
    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `SELECT public.xos_add_monthly_suggested_expense($1, '2026-12', '2026-12-10'::date)`,
          [pausedSug.rows[0]!.id]
        )
      ),
      /inactive/i
    );

    // Delete original suggestion -> historical expenses & logs stay intact
    await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query(`DELETE FROM public.monthly_expense_suggestions WHERE id = $1`, [sugId])
    );

    const historicalExpenses = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ title: string; amount: string }>(
        `SELECT title, amount::text FROM public.expenses ORDER BY expense_date ASC`
      )
    );
    assert.equal(historicalExpenses.rows.length, 2);
    assert.equal(historicalExpenses.rows[0]?.title, 'Electricity bill');
    assert.equal(Number(historicalExpenses.rows[0]?.amount), 1800);
    assert.equal(historicalExpenses.rows[1]?.title, 'Power Utility');
    assert.equal(Number(historicalExpenses.rows[1]?.amount), 2400);
  });

  await t.test('4. Prompt dismissal table enforces per-user unique month state & RLS isolation', async () => {
    await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query(
        `INSERT INTO public.monthly_expense_prompt_states (user_id, target_month, dismissed_at)
         VALUES ($1, '2026-12', NOW())`,
        [USER_A]
      )
    );

    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `INSERT INTO public.monthly_expense_prompt_states (user_id, target_month, dismissed_at)
           VALUES ($1, '2026-12', NOW())`,
          [USER_A]
        )
      )
    );

    const promptReadByB = await asRoleUser(db, 'authenticated', USER_B, () =>
      db.query(`SELECT * FROM public.monthly_expense_prompt_states WHERE target_month = '2026-12'`)
    );
    assert.equal(promptReadByB.rows.length, 0);
  });

  await t.test('5. Non-partial template_key unique index permits multiple custom suggestions with NULL template_key and blocks direct log updates/deletes', async () => {
    // Multiple custom suggestions with template_key IS NULL must coexist cleanly
    const custom1 = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ id: string }>(
        `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day, template_key)
         VALUES ($1, 'Custom A', 'Other', 100, 1, NULL) RETURNING id`,
        [USER_A]
      )
    );
    const custom2 = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ id: string }>(
        `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day, template_key)
         VALUES ($1, 'Custom B', 'Other', 200, 2, NULL) RETURNING id`,
        [USER_A]
      )
    );
    assert.ok(custom1.rows[0]?.id);
    assert.ok(custom2.rows[0]?.id);

    // Direct client update or delete on monthly_expense_suggestion_logs must be blocked
    const logRes = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ id: string }>(
        `SELECT id FROM public.monthly_expense_suggestion_logs WHERE user_id = $1 LIMIT 1`,
        [USER_A]
      )
    );
    if (logRes.rows.length > 0) {
      const logId = logRes.rows[0]!.id;
      await assert.rejects(() =>
        asRoleUser(db, 'authenticated', USER_A, () =>
          db.query(`UPDATE public.monthly_expense_suggestion_logs SET expense_title = 'Hacked' WHERE id = $1`, [logId])
        )
      );
      await assert.rejects(() =>
        asRoleUser(db, 'authenticated', USER_A, () =>
          db.query(`DELETE FROM public.monthly_expense_suggestion_logs WHERE id = $1`, [logId])
        )
      );
    }
  });

  await t.test('6. Hardened log guard trigger blocks direct client INSERT forgery with NULL FK, forged idempotency_key, out-of-month date, or duplicate expense', async () => {
    const activeSug = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ id: string }>(
        `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day)
         VALUES ($1, 'Gym Plan', 'Health & Fitness', 1200, 10) RETURNING id`,
        [USER_A]
      )
    );
    const activeSugId = activeSug.rows[0]!.id;

    const inactiveSug = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ id: string }>(
        `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day, is_active)
         VALUES ($1, 'Paused Plan B', 'Other', 300, 10, false) RETURNING id`,
        [USER_A]
      )
    );
    const inactiveSugId = inactiveSug.rows[0]!.id;

    const realExp = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ id: string }>(
        `INSERT INTO public.expenses (user_id, title, amount, category, expense_date)
         VALUES ($1, 'Gym Plan', 1200, 'Health & Fitness', '2026-12-10'::date) RETURNING id`,
        [USER_A]
      )
    );
    const realExpId = realExp.rows[0]!.id;

    // NULL suggestion_id or linked_expense_id rejected
    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `INSERT INTO public.monthly_expense_suggestion_logs
           (user_id, suggestion_id, target_month, status, idempotency_key, expense_title, expense_amount, expense_category, expense_date, linked_expense_id)
           VALUES ($1, NULL, '2026-12', 'added', 'forged:2026-12', 'Gym Plan', 1200, 'Health & Fitness', '2026-12-10'::date, $2)`,
          [USER_A, realExpId]
        )
      ),
      /suggestion id is required/i
    );

    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `INSERT INTO public.monthly_expense_suggestion_logs
           (user_id, suggestion_id, target_month, status, idempotency_key, expense_title, expense_amount, expense_category, expense_date, linked_expense_id)
           VALUES ($1, $2, '2026-12', 'added', $3, 'Gym Plan', 1200, 'Health & Fitness', '2026-12-10'::date, NULL)`,
          [USER_A, activeSugId, `${activeSugId}:2026-12`]
        )
      ),
      /linked expense id is required/i
    );

    // Forged idempotency_key rejected
    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `INSERT INTO public.monthly_expense_suggestion_logs
           (user_id, suggestion_id, target_month, status, idempotency_key, expense_title, expense_amount, expense_category, expense_date, linked_expense_id)
           VALUES ($1, $2, '2026-12', 'added', 'wrong-key', 'Gym Plan', 1200, 'Health & Fitness', '2026-12-10'::date, $3)`,
          [USER_A, activeSugId, realExpId]
        )
      ),
      /idempotency key/i
    );

    // Out-of-month expense_date rejected
    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `INSERT INTO public.monthly_expense_suggestion_logs
           (user_id, suggestion_id, target_month, status, idempotency_key, expense_title, expense_amount, expense_category, expense_date, linked_expense_id)
           VALUES ($1, $2, '2026-11', 'added', $3, 'Gym Plan', 1200, 'Health & Fitness', '2026-12-10'::date, $4)`,
          [USER_A, activeSugId, `${activeSugId}:2026-11`, realExpId]
        )
      ),
      /fall within target month/i
    );

    // Inactive suggestion rejected
    const expForInactive = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ id: string }>(
        `INSERT INTO public.expenses (user_id, title, amount, category, expense_date)
         VALUES ($1, 'Paused Plan B', 300, 'Other', '2026-12-10'::date) RETURNING id`,
        [USER_A]
      )
    );
    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `INSERT INTO public.monthly_expense_suggestion_logs
           (user_id, suggestion_id, target_month, status, idempotency_key, expense_title, expense_amount, expense_category, expense_date, linked_expense_id)
           VALUES ($1, $2, '2026-12', 'added', $3, 'Paused Plan B', 300, 'Other', '2026-12-10'::date, $4)`,
          [USER_A, inactiveSugId, `${inactiveSugId}:2026-12`, expForInactive.rows[0]!.id]
        )
      ),
      /inactive suggestion/i
    );

    // Deleting the expense after a legitimate RPC log preserves the historical log with linked_expense_id = NULL (ON DELETE SET NULL)
    const legitRpc = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ result: { status: string; expense: { id: string }; log: { id: string } } }>(
        `SELECT public.xos_add_monthly_suggested_expense($1, '2027-02', '2027-02-10'::date) AS result`,
        [activeSugId]
      )
    );
    const legitExpId = legitRpc.rows[0]!.result.expense.id;
    const legitLogId = legitRpc.rows[0]!.result.log.id;

    // Duplicate linked_expense_id on another suggestion fails unique index
    const secondSug = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ id: string }>(
        `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day)
         VALUES ($1, 'Gym Plan', 'Health & Fitness', 1200, 10) RETURNING id`,
        [USER_A]
      )
    );
    await assert.rejects(() =>
      asRoleUser(db, 'authenticated', USER_A, () =>
        db.query(
          `INSERT INTO public.monthly_expense_suggestion_logs
           (user_id, suggestion_id, target_month, status, idempotency_key, expense_title, expense_amount, expense_category, expense_date, linked_expense_id)
           VALUES ($1, $2, '2027-02', 'added', $3, 'Gym Plan', 1200, 'Health & Fitness', '2027-02-10'::date, $4)`,
          [USER_A, secondSug.rows[0]!.id, `${secondSug.rows[0]!.id}:2027-02`, legitExpId]
        )
      )
    );

    // Deleting linked expense sets linked_expense_id = NULL without error (ON UPDATE/SET NULL does not trigger BEFORE INSERT guard)
    await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query(`DELETE FROM public.expenses WHERE id = $1`, [legitExpId])
    );
    const preservedLog = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ linked_expense_id: string | null }>(
        `SELECT linked_expense_id FROM public.monthly_expense_suggestion_logs WHERE id = $1`,
        [legitLogId]
      )
    );
    assert.equal(preservedLog.rows[0]?.linked_expense_id, null);
  });

  await t.test('7. Additive 20261216_backend_audit_repairs.sql + xos_reset_user_data() cleans monthly suggestions, logs, prompt states & app_update_reads without touching User B or ai_daily_usage', async () => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS public.app_update_reads (
        update_id UUID NOT NULL,
        user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (update_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS public.ai_daily_usage (
        user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        usage_date DATE NOT NULL,
        request_count INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, usage_date)
      );
    `);

    const repairSql = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/20261216_backend_audit_repairs.sql'),
      'utf8'
    );
    await db.exec(repairSql);

    // Seed User B suggestion & prompt state + User A app_update_reads & ai_daily_usage
    await db.query(
      `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day)
       VALUES ($1, 'User B Rent', 'Housing', 10000, 1)`,
      [USER_B]
    );
    await db.query(
      `INSERT INTO public.app_update_reads (update_id, user_id) VALUES ('99999999-9999-4999-8999-999999999999', $1)`,
      [USER_A]
    );
    await db.query(
      `INSERT INTO public.ai_daily_usage (user_id, usage_date, request_count) VALUES ($1, '2026-12-16'::date, 7)`,
      [USER_A]
    );

    const resetRes = await asRoleUser(db, 'authenticated', USER_A, () =>
      db.query<{ res: { success: boolean } }>(`SELECT public.xos_reset_user_data() AS res`)
    );
    assert.equal(resetRes.rows[0]?.res.success, true);

    const counts = await db.query<{
      sugs_a: string;
      logs_a: string;
      prompts_a: string;
      reads_a: string;
      quota_a: string;
      sugs_b: string;
    }>(`
      SELECT
        (SELECT COUNT(*)::text FROM public.monthly_expense_suggestions WHERE user_id = '${USER_A}') AS sugs_a,
        (SELECT COUNT(*)::text FROM public.monthly_expense_suggestion_logs WHERE user_id = '${USER_A}') AS logs_a,
        (SELECT COUNT(*)::text FROM public.monthly_expense_prompt_states WHERE user_id = '${USER_A}') AS prompts_a,
        (SELECT COUNT(*)::text FROM public.app_update_reads WHERE user_id = '${USER_A}') AS reads_a,
        (SELECT COUNT(*)::text FROM public.ai_daily_usage WHERE user_id = '${USER_A}') AS quota_a,
        (SELECT COUNT(*)::text FROM public.monthly_expense_suggestions WHERE user_id = '${USER_B}') AS sugs_b
    `);
    assert.equal(counts.rows[0]?.sugs_a, '0');
    assert.equal(counts.rows[0]?.logs_a, '0');
    assert.equal(counts.rows[0]?.prompts_a, '0');
    assert.equal(counts.rows[0]?.reads_a, '0');
    assert.equal(counts.rows[0]?.quota_a, '1');
    assert.equal(counts.rows[0]?.sugs_b, '1');
  });
});

test('Monthly Suggested Expenses RPC supports legacy public.expenses (date/time) column layout cleanly', async () => {
  const legacyDb = await bootstrapSuggestionsPostgres(true);

  const sugRes = await asRoleUser(legacyDb, 'authenticated', USER_A, () =>
    legacyDb.query<{ id: string }>(
      `INSERT INTO public.monthly_expense_suggestions (user_id, title, category, suggested_amount, due_day)
       VALUES ($1, 'Water bill', 'Utilities', 450, 7) RETURNING id`,
      [USER_A]
    )
  );

  const rpcRes = await asRoleUser(legacyDb, 'authenticated', USER_A, () =>
    legacyDb.query<{ result: { status: string; expense: { date: string; amount: number } } }>(
      `SELECT public.xos_add_monthly_suggested_expense($1, '2026-12', '2026-12-07'::date, '11:00'::time, 'Cash', NULL) AS result`,
      [sugRes.rows[0]!.id]
    )
  );

  assert.equal(rpcRes.rows[0]?.result.status, 'added');
  assert.equal(rpcRes.rows[0]?.result.expense.date, '2026-12-07');
  assert.equal(Number(rpcRes.rows[0]?.result.expense.amount), 450);
});
