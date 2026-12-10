import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

async function bootstrapDisposablePostgres(): Promise<PGlite> {
  const db = new PGlite();

  // Minimal Supabase runtime emulation: auth schema, roles, auth.uid(), migration ledger, base tables
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS supabase_migrations;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN;
      END IF;
    END $$;

    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

    CREATE TABLE IF NOT EXISTS auth.users (
      id UUID PRIMARY KEY,
      email TEXT,
      raw_user_meta_data JSONB DEFAULT '{}'::jsonb
    );

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS UUID
    LANGUAGE sql
    STABLE
    AS $$
      SELECT NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT
    );

    INSERT INTO auth.users (id, email) VALUES
      ('${USER_A}', 'usera@ovelis.test'),
      ('${USER_B}', 'userb@ovelis.test');

    CREATE TABLE public.profiles (
      id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      display_name TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE public.user_settings (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID UNIQUE NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      currency_code VARCHAR(10) NOT NULL DEFAULT 'INR',
      expense_categories TEXT[] NOT NULL DEFAULT ARRAY['Food & Dining','Shopping','Debt','Other'],
      income_sources TEXT[] NOT NULL DEFAULT ARRAY['Salary','Freelance','Debt Borrowed','Debt Collection','Other'],
      dashboard_widgets JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Live schema shape: expense_date / expense_time and income_date / income_time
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
      recurring_frequency VARCHAR(20) NOT NULL DEFAULT 'None',
      source_note_id UUID NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE public.incomes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
      source TEXT NOT NULL,
      income_date DATE NOT NULL,
      income_time TIME,
      notes TEXT,
      salary_payout_id UUID NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE public.notes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      linked_expense_id UUID NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      converted_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE public.goals (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'In Progress'
    );

    CREATE TABLE public.savings_goals (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      target_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
      current_balance NUMERIC(12, 2) NOT NULL DEFAULT 0
    );

    CREATE TABLE public.savings_transactions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      savings_goal_id UUID NOT NULL REFERENCES public.savings_goals(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
      transaction_type VARCHAR(20) NOT NULL CHECK (transaction_type IN ('deposit', 'withdrawal')),
      transaction_date DATE NOT NULL
    );

    CREATE TABLE public.attendance_records (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      attendance_date DATE NOT NULL,
      daily_earned_salary NUMERIC(12, 2) DEFAULT 0
    );

    CREATE TABLE public.salary_configs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      daily_base_salary NUMERIC(12, 2) NOT NULL DEFAULT 0
    );

    CREATE TABLE public.salary_payouts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      amount_paid NUMERIC(12, 2) NOT NULL DEFAULT 0
    );

    ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.incomes ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.goals ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.savings_goals ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.savings_transactions ENABLE ROW LEVEL SECURITY;

    CREATE POLICY expenses_all_own ON public.expenses FOR ALL TO authenticated
      USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));
    CREATE POLICY incomes_all_own ON public.incomes FOR ALL TO authenticated
      USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));
    CREATE POLICY notes_all_own ON public.notes FOR ALL TO authenticated
      USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));

    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;

    INSERT INTO public.profiles (id, display_name) VALUES
      ('${USER_A}', 'User A'),
      ('${USER_B}', 'User B');
    INSERT INTO public.user_settings (user_id) VALUES ('${USER_A}'), ('${USER_B}');

    INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES
      ('20261111', 'xos_initial_schema'),
      ('20261204', 'restore_debt_module'),
      ('20261205', 'production_backend_hardening');
  `);

  const m20261204 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261204_restore_debt_module.sql'),
    'utf8'
  );
  const m20261205 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261205_production_backend_hardening.sql'),
    'utf8'
  );
  await db.exec(m20261204);
  await db.exec(m20261205);

  // Grant table privileges for newly created tables to authenticated
  await db.exec(`
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.debts TO authenticated;
    GRANT SELECT ON public.debt_repayments TO authenticated;
    REVOKE ALL ON public.debts, public.debt_repayments FROM anon;
  `);

  return db;
}

async function asUser<T>(db: PGlite, userId: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec('BEGIN');
  try {
    if (userId) {
      await db.exec(`
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claim.sub', '${userId}', true);
      `);
    } else {
      await db.exec(`
        SET LOCAL ROLE anon;
        SELECT set_config('request.jwt.claim.sub', '', true);
      `);
    }
    const result = await fn();
    await db.exec('COMMIT');
    return result;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

test('Disposable PostgreSQL verification: 20261208 migration, accounting invariants, triggers, delete safety, idempotency, concurrency & RLS', async () => {
  const db = await bootstrapDisposablePostgres();
  try {
    // 1. Seed exact live database counts for USER_A before 20261208 migration:
    //    debts: 2 rows, debt_repayments: 0 rows, expenses: 25 rows, incomes: 1 row
    const legacyUpdatedAt = '2026-12-04T10:00:00.000Z';
    const legacyPayId = '11111111-1111-4111-8111-111111111111';
    const legacyRecvId = '22222222-2222-4222-8222-222222222222';
    const userBIncomeId = '33333333-3333-4333-8333-333333333333';

    await db.exec(`
      INSERT INTO public.debts (id, user_id, person_name, direction, original_amount, debt_date, notes, status, created_at, updated_at)
      VALUES
        ('${legacyPayId}', '${USER_A}', 'Legacy Lender', 'pay', 1500.00, '2026-12-01', 'Pre-existing payable', 'Pending', '${legacyUpdatedAt}', '${legacyUpdatedAt}'),
        ('${legacyRecvId}', '${USER_A}', 'Legacy Friend', 'receive', 900.00, '2026-12-02', 'Pre-existing receivable', 'Pending', '${legacyUpdatedAt}', '${legacyUpdatedAt}');
    `);
    // Reset updated_at to historical value (since BEFORE INSERT sets updated_at := NOW()) to simulate pre-existing rows
    await db.exec(`
      ALTER TABLE public.debts DISABLE TRIGGER trg_xos_guard_debt_update;
      UPDATE public.debts SET updated_at = '${legacyUpdatedAt}'::timestamptz WHERE user_id = '${USER_A}';
      ALTER TABLE public.debts ENABLE TRIGGER trg_xos_guard_debt_update;
    `);

    for (let i = 1; i <= 25; i++) {
      await db.query(
        `INSERT INTO public.expenses (user_id, title, amount, category, expense_date, payment_method, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [USER_A, `Existing Expense #${i}`, 100 + i, i % 2 === 0 ? 'Shopping' : 'Food & Dining', '2026-12-03', 'Cash', `Historical note ${i}`]
      );
    }
    await db.query(
      `INSERT INTO public.incomes (user_id, title, amount, source, income_date, notes)
       VALUES ($1, 'Existing Salary', 10000.00, 'Salary', '2026-12-01', 'December salary')`,
      [USER_A]
    );
    await db.query(
      `INSERT INTO public.incomes (id, user_id, title, amount, source, income_date, notes)
       VALUES ($1, $2, 'User B Income', 5000.00, 'Salary', '2026-12-01', 'Private')`,
      [userBIncomeId, USER_B]
    );

    // Confirm pre-migration columns match user's live DB report (no debt_type / origin_* / idempotency_key)
    const preCols = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'debts'
         AND column_name IN ('debt_type', 'origin_income_id', 'origin_expense_id', 'idempotency_key')`
    );
    assert.equal(preCols.rows.length, 0);

    // 2. Execute preflight_inspection_script.sql cleanly (no parse errors on 20261204 schema)
    const preflightSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/preflight/preflight_inspection_script.sql'),
      'utf8'
    );
    await db.exec(preflightSql);

    // 3. Apply 20261208_debt_types_accounting.sql inside real PostgreSQL + run twice for idempotency!
    const m20261208 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261208_debt_types_accounting.sql'),
      'utf8'
    );
    await db.exec(m20261208);
    await db.exec(m20261208);

    // Execute post_migration_verification_script.sql cleanly
    const postVerifySql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/preflight/post_migration_verification_script.sql'),
      'utf8'
    );
    await db.exec(postVerifySql);

    // 4. Verify existing financial records & updated_at timestamps are 100% preserved
    const preRowsAfter = await db.query<{
      id: string;
      debt_type: string;
      updated_at: Date;
    }>(`SELECT id, debt_type, updated_at FROM public.debts WHERE user_id = $1 ORDER BY id`, [USER_A]);
    assert.equal(preRowsAfter.rows.length, 2);
    assert.equal(preRowsAfter.rows[0].debt_type, 'legacy');
    assert.equal(preRowsAfter.rows[1].debt_type, 'receivable');
    assert.equal(new Date(preRowsAfter.rows[0].updated_at).toISOString(), legacyUpdatedAt);
    assert.equal(new Date(preRowsAfter.rows[1].updated_at).toISOString(), legacyUpdatedAt);

    const baseCounts = await db.query<{ exp_cnt: string; inc_cnt: string }>(
      `SELECT
         (SELECT COUNT(*) FROM public.expenses WHERE user_id = $1) AS exp_cnt,
         (SELECT COUNT(*) FROM public.incomes WHERE user_id = $1) AS inc_cnt`,
      [USER_A]
    );
    assert.equal(Number(baseCounts.rows[0].exp_cnt), 25);
    assert.equal(Number(baseCounts.rows[0].inc_cnt), 1);

    // 5. Cash Borrowed creation (₹300 from Father) + Idempotency duplicate retry
    const cashCreate1 = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_create_debt_with_accounting(
          'Father', 'pay', 'cash_borrowed', 300, '2026-12-08', NULL, 'Train fare', NULL, NULL, 'Cash', '14:15:00', 'idem-cash-1'
        ) AS res`
      );
      return r.rows[0].res;
    });
    assert.equal(cashCreate1.idempotent_replay, false);
    assert.equal(cashCreate1.debt.debt_type, 'cash_borrowed');
    assert.ok(cashCreate1.income);
    assert.equal(cashCreate1.income.source, 'Debt Borrowed');
    assert.equal(cashCreate1.expense, null);

    // Duplicate submission / retry with same idempotency_key
    const cashReplay = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_create_debt_with_accounting(
          'Father', 'pay', 'cash_borrowed', 300, '2026-12-08', NULL, 'Train fare', NULL, NULL, 'Cash', '14:15:00', 'idem-cash-1'
        ) AS res`
      );
      return r.rows[0].res;
    });
    assert.equal(cashReplay.idempotent_replay, true);
    assert.equal(cashReplay.debt.id, cashCreate1.debt.id);

    // 6. Credit Purchase creation (₹200 T-shirt in Shopping) + reject 'Debt' category
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `SELECT public.xos_create_debt_with_accounting(
              'Store', 'pay', 'credit_purchase', 200, '2026-12-08', NULL, '', 'T-shirt', 'Debt', 'Credit Card', '15:00:00', 'idem-bad-cat'
            )`
          )
        ),
      /cannot be Debt/i
    );

    const creditCreate = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_create_debt_with_accounting(
          'Apparel Shop', 'pay', 'credit_purchase', 200, '2026-12-08', NULL, 'Winter sale', 'T-shirt', 'Shopping', 'Credit Card', '15:00:00', 'idem-credit-1'
        ) AS res`
      );
      return r.rows[0].res;
    });
    assert.equal(creditCreate.debt.debt_type, 'credit_purchase');
    assert.ok(creditCreate.expense);
    assert.equal(creditCreate.expense.category, 'Shopping');
    assert.equal(creditCreate.income, null);

    // Confirm DB totals for USER_A: 25 existing + 1 credit purchase = 26 expenses; 1 existing + 1 cash borrowed = 2 incomes
    const afterCreateCounts = await db.query<{ exp_cnt: string; inc_cnt: string; debt_cnt: string }>(
      `SELECT
         (SELECT COUNT(*) FROM public.expenses WHERE user_id = $1) AS exp_cnt,
         (SELECT COUNT(*) FROM public.incomes WHERE user_id = $1) AS inc_cnt,
         (SELECT COUNT(*) FROM public.debts WHERE user_id = $1) AS debt_cnt`,
      [USER_A]
    );
    assert.equal(Number(afterCreateCounts.rows[0].exp_cnt), 26);
    assert.equal(Number(afterCreateCounts.rows[0].inc_cnt), 2);
    assert.equal(Number(afterCreateCounts.rows[0].debt_cnt), 4);

    // 7. Partial repayment + idempotent replay + overpayment denial + full repayment
    // Cash Borrowed creates 1 linked 'Debt' Expense per repayment without creating Income.
    const repay1 = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_record_debt_transaction($1, 120, '2026-12-09', 'Cash', 'First part', '10:00:00', 'rep-cash-1') AS res`,
        [cashCreate1.debt.id]
      );
      return r.rows[0].res;
    });
    assert.equal(repay1.debt.status, 'Partially Paid');
    assert.ok(repay1.expense);
    assert.equal(repay1.expense.category, 'Debt');
    assert.equal(Number(repay1.expense.amount), 120);
    assert.equal(repay1.expense.debt_repayment_id, repay1.repayment.id);
    assert.equal(repay1.income, null);

    // Replay same repayment key
    const repay1Replay = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_record_debt_transaction($1, 120, '2026-12-09', 'Cash', 'First part', '10:00:00', 'rep-cash-1') AS res`,
        [cashCreate1.debt.id]
      );
      return r.rows[0].res;
    });
    assert.equal(repay1Replay.idempotent_replay, true);
    assert.equal(repay1Replay.repayment.id, repay1.repayment.id);
    assert.equal(repay1Replay.expense.id, repay1.expense.id);

    // Concurrent/overpayment check: trying to pay 200 when remaining is 180 fails cleanly
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `SELECT public.xos_record_debt_transaction($1, 200, '2026-12-09', 'Cash', 'Too much', '10:05:00', 'rep-over')`,
            [cashCreate1.debt.id]
          )
        ),
      /exceeds remaining debt balance/i
    );

    // Complete Cash Borrowed repayment (180 -> Paid) + Credit Purchase partial & full repayment
    const repay2 = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_record_debt_transaction($1, 180, '2026-12-09', 'Bank Transfer', 'Final part', '11:00:00', 'rep-cash-2') AS res`,
        [cashCreate1.debt.id]
      );
      return r.rows[0].res;
    });
    assert.equal(repay2.debt.status, 'Paid');

    const creditRepay = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_record_debt_transaction($1, 200, '2026-12-09', 'UPI', 'Settled card', '12:00:00', 'rep-credit-1') AS res`,
        [creditCreate.debt.id]
      );
      return r.rows[0].res;
    });
    assert.equal(creditRepay.debt.status, 'Paid');
    assert.equal(creditRepay.expense, null); // No duplicate Expense for Credit Purchase!

    // Legacy payable creates linked 'Debt' expense; Receivable creates linked 'Debt Collection' income
    const legacyRepay = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_record_debt_transaction($1, 500, '2026-12-09', 'Cash', 'Legacy part', '12:15:00', 'rep-legacy-1') AS res`,
        [legacyPayId]
      );
      return r.rows[0].res;
    });
    assert.equal(legacyRepay.debt.status, 'Partially Paid');
    assert.equal(legacyRepay.expense.category, 'Debt');

    const recvCollect = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_record_debt_transaction($1, 400, '2026-12-09', 'Bank Transfer', 'Recv part', '12:30:00', 'rep-recv-1') AS res`,
        [legacyRecvId]
      );
      return r.rows[0].res;
    });
    assert.equal(recvCollect.debt.status, 'Partially Paid');
    assert.equal(recvCollect.income.source, 'Debt Collection');

    // 8. Non-clobbering custom notes & trigger bidirectional sync
    await asUser(db, USER_A, async () => {
      await db.query(
        `UPDATE public.debts SET is_archived = true WHERE id = $1 AND user_id = $2`,
        [cashCreate1.debt.id, USER_A]
      );
      await db.query(
        `UPDATE public.debts SET is_archived = false WHERE id = $1 AND user_id = $2`,
        [cashCreate1.debt.id, USER_A]
      );
    });
    const incomeNoteAfterArchive = await db.query<{ notes: string }>(
      `SELECT notes FROM public.incomes WHERE id = $1`,
      [cashCreate1.income.id]
    );
    assert.equal(incomeNoteAfterArchive.rows[0].notes, 'Train fare');

    // Delete single repayment via RPC (xos_delete_debt_transaction) -> reverts status & deletes linked 'Debt' expense
    const delRepay = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_delete_debt_transaction($1) AS res`,
        [repay2.repayment.id]
      );
      return r.rows[0].res;
    });
    assert.equal(delRepay.debt.status, 'Partially Paid');
    assert.equal(delRepay.deleted_expense_id, repay2.expense.id);
    const delRepayExpLeft = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM public.expenses WHERE id = $1`,
      [repay2.expense.id]
    );
    assert.equal(Number(delRepayExpLeft.rows[0].cnt), 0);

    // 7b. Case B (Money Lent / receive) and Case C (Item Debt / pay & receive) in PostgreSQL
    const lentCreate = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_create_debt_with_accounting(
          'Rohan', 'receive', 'money_lent', 2000, '2026-12-09', NULL, 'Short-term cash', NULL, NULL, 'Bank Transfer', '13:00:00', 'idem-lent-pg-1'
        ) AS res`
      );
      return r.rows[0].res;
    });
    assert.equal(lentCreate.debt.debt_type, 'money_lent');
    assert.ok(lentCreate.expense);
    assert.equal(lentCreate.expense.category, 'Debt');
    assert.equal(Number(lentCreate.expense.amount), 2000);
    assert.equal(lentCreate.income, null);

    const lentCollect = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_record_debt_transaction($1, 500, '2026-12-10', 'UPI', 'Part returned', '13:15:00', 'rep-lent-pg-1') AS res`,
        [lentCreate.debt.id]
      );
      return r.rows[0].res;
    });
    assert.equal(lentCollect.debt.status, 'Partially Paid');
    assert.ok(lentCollect.income);
    assert.equal(lentCollect.income.source, 'Debt Collection');
    assert.equal(lentCollect.expense, null);

    // Reject changing category of Money Lent origin expense away from Debt
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(`UPDATE public.expenses SET category = 'Shopping' WHERE id = $1`, [lentCreate.expense.id])
        ),
      /Money Lent expense category must remain Debt/i
    );

    // Clean up Money Lent debt via RPC -> deletes repayments, Debt Collection income, and Debt origin expense
    await asUser(db, USER_A, async () => {
      await db.query(`SELECT public.xos_delete_debt($1)`, [lentCreate.debt.id]);
    });
    const lentCleanupLeft = await db.query<{ e_cnt: string; i_cnt: string; d_cnt: string }>(
      `SELECT
         (SELECT COUNT(*) FROM public.expenses WHERE id = $1) AS e_cnt,
         (SELECT COUNT(*) FROM public.incomes WHERE id = $2) AS i_cnt,
         (SELECT COUNT(*) FROM public.debts WHERE id = $3) AS d_cnt`,
      [lentCreate.expense.id, lentCollect.income.id, lentCreate.debt.id]
    );
    assert.equal(Number(lentCleanupLeft.rows[0].e_cnt), 0);
    assert.equal(Number(lentCleanupLeft.rows[0].i_cnt), 0);
    assert.equal(Number(lentCleanupLeft.rows[0].d_cnt), 0);

    // Case C: Item / Purchase Debt rejects missing item title and Money/Debt categories
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `SELECT public.xos_create_debt_with_accounting(
              'Tailor', 'pay', 'item_debt', 1500, '2026-12-09', NULL, '', '', 'Clothing', 'Cash', '14:00:00', 'idem-item-bad-1'
            )`
          )
        ),
      /Item name is required/i
    );
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `SELECT public.xos_create_debt_with_accounting(
              'Tailor', 'pay', 'item_debt', 1500, '2026-12-09', NULL, '', 'T-shirt', 'Money', 'Cash', '14:00:00', 'idem-item-bad-2'
            )`
          )
        ),
      /valid item category/i
    );

    const expBeforeItem = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM public.expenses WHERE user_id = $1`,
      [USER_A]
    );
    const incBeforeItem = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM public.incomes WHERE user_id = $1`,
      [USER_A]
    );

    const itemPay = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_create_debt_with_accounting(
          'Tailor', 'pay', 'item_debt', 1500, '2026-12-09', NULL, 'Unpaid shirt', 'T-shirt', 'Clothing', 'Cash', '14:05:00', 'idem-item-pg-1'
        ) AS res`
      );
      return r.rows[0].res;
    });
    assert.equal(itemPay.debt.debt_type, 'item_debt');
    assert.equal(itemPay.expense, null);
    assert.equal(itemPay.income, null);

    // Unpaid item_debt can flip direction cleanly
    await asUser(db, USER_A, async () => {
      await db.query(`UPDATE public.debts SET direction = 'receive' WHERE id = $1 AND user_id = $2`, [itemPay.debt.id, USER_A]);
      await db.query(`UPDATE public.debts SET direction = 'pay' WHERE id = $1 AND user_id = $2`, [itemPay.debt.id, USER_A]);
    });

    const itemRep1 = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_record_debt_transaction($1, 500, '2026-12-10', 'Cash', 'First 500', '14:15:00', 'rep-item-pg-1') AS res`,
        [itemPay.debt.id]
      );
      return r.rows[0].res;
    });
    assert.equal(itemRep1.debt.status, 'Partially Paid');
    assert.equal(itemRep1.expense, null);
    assert.equal(itemRep1.income, null);

    const itemRep2 = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_record_debt_transaction($1, 1000, '2026-12-11', 'UPI', 'Final 1000', '14:30:00', 'rep-item-pg-2') AS res`,
        [itemPay.debt.id]
      );
      return r.rows[0].res;
    });
    assert.equal(itemRep2.debt.status, 'Paid');
    assert.equal(itemRep2.expense, null);
    assert.equal(itemRep2.income, null);

    const expAfterItem = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM public.expenses WHERE user_id = $1`,
      [USER_A]
    );
    const incAfterItem = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM public.incomes WHERE user_id = $1`,
      [USER_A]
    );
    assert.equal(Number(expAfterItem.rows[0].cnt), Number(expBeforeItem.rows[0].cnt));
    assert.equal(Number(incAfterItem.rows[0].cnt), Number(incBeforeItem.rows[0].cnt));

    // Delete item debt via RPC
    await asUser(db, USER_A, async () => {
      await db.query(`SELECT public.xos_delete_debt($1)`, [itemPay.debt.id]);
    });

    // Delete direct legacy repayment expense directly from public.expenses (must NOT fail on RI_ConstraintTrigger!)
    await asUser(db, USER_A, async () => {
      await db.query(`DELETE FROM public.expenses WHERE id = $1 AND user_id = $2`, [
        legacyRepay.expense.id,
        USER_A
      ]);
    });
    const legacyAfterExpDel = await db.query<{ status: string }>(
      `SELECT status FROM public.debts WHERE id = $1`,
      [legacyPayId]
    );
    assert.equal(legacyAfterExpDel.rows[0].status, 'Pending');

    // 9. Debt delete safety: direct DELETE FROM public.debts on Credit Purchase must cleanly delete debt, repayments & origin expense (no TM_SelfModified / no RI crash!)
    await asUser(db, USER_A, async () => {
      await db.query(`DELETE FROM public.debts WHERE id = $1 AND user_id = $2`, [
        creditCreate.debt.id,
        USER_A
      ]);
    });
    const creditAfterDirectDel = await db.query<{ d_cnt: string; r_cnt: string; e_cnt: string }>(
      `SELECT
         (SELECT COUNT(*) FROM public.debts WHERE id = $1) AS d_cnt,
         (SELECT COUNT(*) FROM public.debt_repayments WHERE debt_id = $1) AS r_cnt,
         (SELECT COUNT(*) FROM public.expenses WHERE id = $2) AS e_cnt`,
      [creditCreate.debt.id, creditCreate.expense.id]
    );
    assert.equal(Number(creditAfterDirectDel.rows[0].d_cnt), 0);
    assert.equal(Number(creditAfterDirectDel.rows[0].r_cnt), 0);
    assert.equal(Number(creditAfterDirectDel.rows[0].e_cnt), 0);

    // Direct DELETE of origin income on Cash Borrowed must cleanly delete debt & remaining repayments!
    await asUser(db, USER_A, async () => {
      await db.query(`DELETE FROM public.incomes WHERE id = $1 AND user_id = $2`, [
        cashCreate1.income.id,
        USER_A
      ]);
    });
    const cashAfterOriginIncomeDel = await db.query<{ d_cnt: string; r_cnt: string }>(
      `SELECT
         (SELECT COUNT(*) FROM public.debts WHERE id = $1) AS d_cnt,
         (SELECT COUNT(*) FROM public.debt_repayments WHERE debt_id = $1) AS r_cnt`,
      [cashCreate1.debt.id]
    );
    assert.equal(Number(cashAfterOriginIncomeDel.rows[0].d_cnt), 0);
    assert.equal(Number(cashAfterOriginIncomeDel.rows[0].r_cnt), 0);

    // Test xos_delete_debt RPC on a fresh Credit Purchase
    const creditCreate2 = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_create_debt_with_accounting(
          'Bookstore', 'pay', 'credit_purchase', 350, '2026-12-09', NULL, '', 'Books', 'Education', 'Credit Card', '16:00:00', 'idem-credit-2'
        ) AS res`
      );
      return r.rows[0].res;
    });
    await asUser(db, USER_A, async () => {
      await db.query(`SELECT public.xos_delete_debt($1)`, [creditCreate2.debt.id]);
    });
    const credit2Left = await db.query<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt FROM public.expenses WHERE id = $1`,
      [creditCreate2.expense.id]
    );
    assert.equal(Number(credit2Left.rows[0].cnt), 0);

    // Verify all 25 original expenses and 1 original income for USER_A are still intact!
    const preservedCounts = await db.query<{ exp_cnt: string; inc_cnt: string }>(
      `SELECT
         (SELECT COUNT(*) FROM public.expenses WHERE user_id = $1) AS exp_cnt,
         (SELECT COUNT(*) FROM public.incomes WHERE user_id = $1 AND source <> 'Debt Collection') AS inc_cnt`,
      [USER_A]
    );
    assert.equal(Number(preservedCounts.rows[0].exp_cnt), 25);
    assert.equal(Number(preservedCounts.rows[0].inc_cnt), 1);

    // 10. RLS, Cross-user Denial & Anti-Tampering Security Matrix
    // a) USER_B sees 0 rows of USER_A's debts/expenses
    const userBSeen = await asUser(db, USER_B, async () => {
      const r = await db.query<{ d_cnt: string; e_cnt: string }>(
        `SELECT
           (SELECT COUNT(*) FROM public.debts) AS d_cnt,
           (SELECT COUNT(*) FROM public.expenses) AS e_cnt`
      );
      return r.rows[0];
    });
    assert.equal(Number(userBSeen.d_cnt), 0);
    assert.equal(Number(userBSeen.e_cnt), 0);

    // b) USER_B cannot call xos_record_debt_transaction / xos_delete_debt on USER_A's legacy debt
    await assert.rejects(
      () =>
        asUser(db, USER_B, () =>
          db.query(`SELECT public.xos_record_debt_transaction($1, 50, '2026-12-09')`, [legacyPayId])
        ),
      /Debt record not found/i
    );
    await assert.rejects(
      () =>
        asUser(db, USER_B, () => db.query(`SELECT public.xos_delete_debt($1)`, [legacyPayId])),
      /Debt record not found/i
    );

    // c) Direct REST tampering blocked: manual INSERT of cash_borrowed, manual INSERT to debt_repayments, attaching USER_B origin income
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `INSERT INTO public.debts (user_id, person_name, direction, debt_type, original_amount, debt_date)
             VALUES ($1, 'Hack', 'pay', 'cash_borrowed', 100, '2026-12-09')`,
            [USER_A]
          )
        ),
      /must be created through xos_create_debt_with_accounting/i
    );
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `INSERT INTO public.debts (user_id, person_name, direction, debt_type, origin_income_id, original_amount, debt_date)
             VALUES ($1, 'Hack', 'pay', 'legacy', $2, 100, '2026-12-09')`,
            [USER_A, userBIncomeId]
          )
        ),
      /Origin income links are restricted to Cash Borrowed/i
    );
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `INSERT INTO public.debt_repayments (debt_id, user_id, amount, transaction_date)
             VALUES ($1, $2, 100, '2026-12-09')`,
            [legacyPayId, USER_A]
          )
        ),
      /permission denied|row-level security|Debt repayments must be managed/i
    );
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(`UPDATE public.debts SET debt_type = 'cash_borrowed' WHERE id = $1`, [legacyPayId])
        ),
      /Cannot change debt accounting type/i
    );

    // d) Direct INSERT omitting debt_type resolves receive->receivable and pay->legacy cleanly (no DEFAULT 'legacy' conflict),
    //    while explicit direction='receive' + debt_type='legacy' is still rejected
    const directOmitted = await asUser(db, USER_A, async () => {
      const rRecv = await db.query<{ id: string; debt_type: string }>(
        `INSERT INTO public.debts (user_id, person_name, direction, original_amount, debt_date)
         VALUES ($1, 'Direct Recv', 'receive', 250, '2026-12-09')
         RETURNING id, debt_type`,
        [USER_A]
      );
      const rPay = await db.query<{ id: string; debt_type: string }>(
        `INSERT INTO public.debts (user_id, person_name, direction, original_amount, debt_date)
         VALUES ($1, 'Direct Pay', 'pay', 350, '2026-12-09')
         RETURNING id, debt_type`,
        [USER_A]
      );
      return { recv: rRecv.rows[0], pay: rPay.rows[0] };
    });
    assert.equal(directOmitted.recv.debt_type, 'receivable');
    assert.equal(directOmitted.pay.debt_type, 'legacy');
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(
            `INSERT INTO public.debts (user_id, person_name, direction, debt_type, original_amount, debt_date)
             VALUES ($1, 'Mismatch', 'receive', 'legacy', 100, '2026-12-09')`,
            [USER_A]
          )
        ),
      /Cash Borrowed and legacy payable types only apply to Money to Pay debts/i
    );
    await asUser(db, USER_A, async () => {
      await db.query(`SELECT public.xos_delete_debt($1)`, [directOmitted.recv.id]);
      await db.query(`SELECT public.xos_delete_debt($1)`, [directOmitted.pay.id]);
    });

    // 11. Origin Expense/Debt Bidirectional Edit Sync & Custom Note Preservation
    const creditSync = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_create_debt_with_accounting(
          'Electronics Hub', 'pay', 'credit_purchase', 1000, '2026-12-09', NULL, '', 'Keyboard', 'Shopping', 'Credit Card', '17:00:00', 'idem-credit-sync'
        ) AS res`
      );
      return r.rows[0].res;
    });

    // Customize the linked expense notes directly
    await asUser(db, USER_A, async () => {
      await db.query(
        `UPDATE public.expenses SET notes = 'Custom receipt #88' WHERE id = $1 AND user_id = $2`,
        [creditSync.expense.id, USER_A]
      );
    });

    // Updating debt original_amount WITHOUT changing debt notes preserves linked expense custom note!
    await asUser(db, USER_A, async () => {
      await db.query(
        `UPDATE public.debts SET original_amount = 1200 WHERE id = $1 AND user_id = $2`,
        [creditSync.debt.id, USER_A]
      );
    });
    const expAfterDebtAmountEdit = await db.query<{ amount: string; notes: string }>(
      `SELECT amount, notes FROM public.expenses WHERE id = $1`,
      [creditSync.expense.id]
    );
    assert.equal(Number(expAfterDebtAmountEdit.rows[0].amount), 1200);
    assert.equal(expAfterDebtAmountEdit.rows[0].notes, 'Custom receipt #88');

    // Repay 400 on creditSync -> status Partially Paid
    await asUser(db, USER_A, async () => {
      await db.query(
        `SELECT public.xos_record_debt_transaction($1, 400, '2026-12-09', 'UPI', 'Part 1', '17:15:00', 'rep-sync-1')`,
        [creditSync.debt.id]
      );
    });

    // Updating origin expense amount BELOW repaid (300 < 400), category to 'Debt', or detaching debt_origin_id must all fail
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(`UPDATE public.expenses SET amount = 300 WHERE id = $1`, [creditSync.expense.id])
        ),
      /cannot be lower than the amount already repaid/i
    );
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(`UPDATE public.expenses SET category = 'Debt' WHERE id = $1`, [creditSync.expense.id])
        ),
      /cannot be Debt/i
    );
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(`UPDATE public.expenses SET debt_origin_id = NULL WHERE id = $1`, [creditSync.expense.id])
        ),
      /Cannot manually attach or detach a debt origin link/i
    );

    // Valid edit on origin expense (amount = 1500, category = 'Other') syncs back to debts cleanly
    await asUser(db, USER_A, async () => {
      await db.query(
        `UPDATE public.expenses SET amount = 1500, category = 'Other', title = 'Mechanical Keyboard' WHERE id = $1 AND user_id = $2`,
        [creditSync.expense.id, USER_A]
      );
    });
    const debtAfterExpSync = await db.query<{
      original_amount: string;
      expense_category: string;
      item_title: string;
      status: string;
    }>(`SELECT original_amount, expense_category, item_title, status FROM public.debts WHERE id = $1`, [
      creditSync.debt.id
    ]);
    assert.equal(Number(debtAfterExpSync.rows[0].original_amount), 1500);
    assert.equal(debtAfterExpSync.rows[0].expense_category, 'Other');
    assert.equal(debtAfterExpSync.rows[0].item_title, 'Mechanical Keyboard');
    assert.equal(debtAfterExpSync.rows[0].status, 'Partially Paid');

    // 11b. Cash Borrowed origin income custom title preservation & bidirectional sync
    const cashSync = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_create_debt_with_accounting(
          'Uncle', 'pay', 'cash_borrowed', 600, '2026-12-09', NULL, 'Medical advance', NULL, NULL, 'Cash', '18:00:00', 'idem-cash-sync'
        ) AS res`
      );
      return r.rows[0].res;
    });

    await asUser(db, USER_A, async () => {
      await db.query(
        `UPDATE public.incomes SET title = 'Uncle Emergency Float' WHERE id = $1 AND user_id = $2`,
        [cashSync.income.id, USER_A]
      );
    });

    // Editing debt amount without changing person_name must preserve customized income title!
    await asUser(db, USER_A, async () => {
      await db.query(
        `UPDATE public.debts SET original_amount = 750 WHERE id = $1 AND user_id = $2`,
        [cashSync.debt.id, USER_A]
      );
    });
    const cashIncAfterAmountEdit = await db.query<{ title: string; amount: string }>(
      `SELECT title, amount FROM public.incomes WHERE id = $1`,
      [cashSync.income.id]
    );
    assert.equal(cashIncAfterAmountEdit.rows[0].title, 'Uncle Emergency Float');
    assert.equal(Number(cashIncAfterAmountEdit.rows[0].amount), 750);

    // Editing person_name updates the title to match the new person_name
    await asUser(db, USER_A, async () => {
      await db.query(
        `UPDATE public.debts SET person_name = 'Uncle Sam' WHERE id = $1 AND user_id = $2`,
        [cashSync.debt.id, USER_A]
      );
    });
    const cashIncAfterNameEdit = await db.query<{ title: string }>(
      `SELECT title FROM public.incomes WHERE id = $1`,
      [cashSync.income.id]
    );
    assert.equal(cashIncAfterNameEdit.rows[0].title, 'Debt Borrowed: Uncle Sam');

    // Repay 200 on cashSync -> test origin income sync & lower-than-repaid / source guards
    await asUser(db, USER_A, async () => {
      await db.query(
        `SELECT public.xos_record_debt_transaction($1, 200, '2026-12-09', 'Cash', 'Part A', '18:15:00', 'rep-cash-sync-1')`,
        [cashSync.debt.id]
      );
    });
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(`UPDATE public.incomes SET amount = 150 WHERE id = $1`, [cashSync.income.id])
        ),
      /cannot be lower than the amount already repaid/i
    );
    await assert.rejects(
      () =>
        asUser(db, USER_A, () =>
          db.query(`UPDATE public.incomes SET source = 'Salary' WHERE id = $1`, [cashSync.income.id])
        ),
      /Cash Borrowed income source must remain Debt Borrowed/i
    );
    await asUser(db, USER_A, async () => {
      await db.query(
        `UPDATE public.incomes SET amount = 900, income_date = '2026-12-10', notes = 'Updated cash advance' WHERE id = $1 AND user_id = $2`,
        [cashSync.income.id, USER_A]
      );
    });
    const cashDebtAfterIncSync = await db.query<{
      original_amount: string;
      debt_date: Date;
      notes: string;
      status: string;
    }>(`SELECT original_amount, debt_date, notes, status FROM public.debts WHERE id = $1`, [cashSync.debt.id]);
    assert.equal(Number(cashDebtAfterIncSync.rows[0].original_amount), 900);
    assert.equal(cashDebtAfterIncSync.rows[0].notes, 'Updated cash advance');
    assert.equal(cashDebtAfterIncSync.rows[0].status, 'Partially Paid');

    // Verify all debt RPCs have overload_count = 1 and triggers have authenticated_exec = false
    const rpcOverloadCheck = await db.query<{ proname: string; cnt: string }>(
      `SELECT p.proname, COUNT(*)::text AS cnt
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN (
           'xos_create_debt_with_accounting',
           'xos_record_debt_transaction',
           'xos_delete_debt_transaction',
           'xos_delete_debt'
         )
       GROUP BY p.proname`
    );
    assert.equal(rpcOverloadCheck.rows.length, 4);
    for (const row of rpcOverloadCheck.rows) {
      assert.equal(Number(row.cnt), 1, `Expected 1 overload for ${row.proname}`);
    }
    const triggerPrivCheck = await db.query<{ proname: string; auth_exec: boolean }>(
      `SELECT p.proname, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN ('xos_guard_debt_update', 'xos_guard_debt_repayment_before', 'xos_guard_linked_ledger_before')`
    );
    for (const row of triggerPrivCheck.rows) {
      assert.equal(row.auth_exec, false, `Trigger ${row.proname} must not be executable by authenticated`);
    }

    // 12. anon & authenticated permission boundaries + xos_reset_user_data isolation
    await assert.rejects(
      () =>
        asUser(db, null, () =>
          db.query(
            `SELECT public.xos_create_debt_with_accounting('Anon', 'pay', 'cash_borrowed', 100, '2026-12-09')`
          )
        ),
      /permission denied/i
    );
    await assert.rejects(
      () => asUser(db, USER_A, () => db.query(`SELECT public.xos_guard_debt_update()`)),
      /permission denied/i
    );
    await assert.rejects(
      () => asUser(db, USER_A, () => db.query(`SELECT public.xos_guard_debt_repayment_before()`)),
      /permission denied/i
    );

    await asUser(db, USER_A, async () => {
      await db.query(`SELECT public.xos_reset_user_data()`);
    });
    const postResetCounts = await db.query<{ a_debts: string; a_exp: string; b_inc: string }>(
      `SELECT
         (SELECT COUNT(*) FROM public.debts WHERE user_id = $1) AS a_debts,
         (SELECT COUNT(*) FROM public.expenses WHERE user_id = $1) AS a_exp,
         (SELECT COUNT(*) FROM public.incomes WHERE user_id = $2) AS b_inc`,
      [USER_A, USER_B]
    );
    assert.equal(Number(postResetCounts.rows[0].a_debts), 0);
    assert.equal(Number(postResetCounts.rows[0].a_exp), 0);
    assert.equal(Number(postResetCounts.rows[0].b_inc), 1);
  } finally {
    await db.close();
  }
});

test('Disposable PostgreSQL edge checks: prerequisite fail-closed guard, missing debt_repayments.updated_at upgrade, and BEGIN/ROLLBACK safety', async () => {
  const m20261208 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261208_debt_types_accounting.sql'),
    'utf8'
  );

  // A. Fail-closed Section 0 prerequisite check on incomplete legacy table
  const badDb = new PGlite();
  try {
    await badDb.exec(`
      CREATE TABLE public.debts (id UUID PRIMARY KEY, user_id UUID NOT NULL);
      CREATE TABLE public.debt_repayments (id UUID PRIMARY KEY, debt_id UUID NOT NULL);
      CREATE TABLE public.expenses (id UUID PRIMARY KEY, user_id UUID NOT NULL);
      CREATE TABLE public.incomes (id UUID PRIMARY KEY, user_id UUID NOT NULL);
    `);
    await assert.rejects(() => badDb.exec(m20261208), /prerequisite columns missing/i);
  } finally {
    await badDb.close();
  }

  // B. Upgrade succeeds cleanly when debt_repayments lacked updated_at, and ROLLBACK leaves zero new columns/records altered
  const db = await bootstrapDisposablePostgres();
  try {
    await db.exec(`
      ALTER TABLE public.debt_repayments DROP COLUMN IF EXISTS updated_at;
    `);

    await db.exec(`
      BEGIN;
      ${m20261208}
      ROLLBACK;
    `);

    const colsAfterRollback = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'debts'
         AND column_name IN ('debt_type', 'origin_income_id', 'origin_expense_id', 'idempotency_key')`
    );
    assert.equal(colsAfterRollback.rows.length, 0);

    // Apply for real now without debt_repayments.updated_at present beforehand
    await db.exec(m20261208);

    const repUpdatedAtExists = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'debt_repayments' AND column_name = 'updated_at'`
    );
    assert.equal(Number(repUpdatedAtExists.rows[0].cnt), 1);

    // Confirm creating and repaying a debt works after self-contained updated_at + xos_guard_debt_repayment_before installation
    const created = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_create_debt_with_accounting(
          'Cousin', 'pay', 'cash_borrowed', 250, '2026-12-09', NULL, 'Bus ticket', NULL, NULL, 'Cash', '19:00:00', 'idem-edge-1'
        ) AS res`
      );
      return r.rows[0].res;
    });
    const rep = await asUser(db, USER_A, async () => {
      const r = await db.query<{ res: any }>(
        `SELECT public.xos_record_debt_transaction($1, 100, '2026-12-09', 'Cash', 'Partial', '19:30:00', 'rep-edge-1') AS res`,
        [created.debt.id]
      );
      return r.rows[0].res;
    });
    assert.equal(rep.debt.status, 'Partially Paid');
    assert.ok(rep.repayment.updated_at);
  } finally {
    await db.close();
  }
});
