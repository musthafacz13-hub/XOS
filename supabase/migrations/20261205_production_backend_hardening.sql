-- ============================================================================
-- Migration: 20261205_production_backend_hardening.sql
-- Description:
--   Non-destructive, idempotent production hardening across OVELIS backend:
--   1. Fixes public.convert_note_to_expense() schema drift (expense_date vs date,
--      optional updated_at), pins SET search_path = '', adds FOR UPDATE row lock
--      on parent note, enforces finite rounded positive amount, and revokes
--      PUBLIC/anon execute grants.
--   2. Hardens public.xos_sync_savings_balance() with parent savings_goals
--      FOR UPDATE row locking to eliminate concurrent withdrawal overdraft races
--      and blocks non-finite numeric amounts while keeping reset bypass intact.
--   3. Installs public.xos_guard_finite_numeric_amounts() BEFORE INSERT OR UPDATE
--      across active financial/numeric tables so PostgreSQL 'NaN' / 'Infinity'
--      values cannot bypass >= 0 / > 0 constraints without breaking existing rows.
--   4. Pins SET search_path = '' on AI chat history trigger functions, optimizes
--      ai_conversations / ai_messages RLS auth.uid() initplan evaluation, and
--      revokes direct PUBLIC / anon / authenticated execute privileges on internal
--      trigger functions while keeping authenticated RPC grants intact.
--   5. Adds defensive indexes on user+date and foreign-key link columns where
--      schema columns exist.
-- ============================================================================

-- ============================================================================
-- 1. HARDEN public.convert_note_to_expense() RPC (DYNAMIC LIVE SCHEMA SAFE)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.convert_note_to_expense(
  p_note_id UUID,
  p_title TEXT,
  p_amount NUMERIC,
  p_category TEXT,
  p_date DATE,
  p_payment_method TEXT,
  p_notes TEXT DEFAULT NULL,
  p_final_status TEXT DEFAULT 'completed'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID;
  v_note RECORD;
  v_existing_expense_id UUID;
  v_expense_row JSONB;
  v_updated_note_row JSONB;
  v_clean_title TEXT;
  v_clean_category TEXT;
  v_clean_method TEXT;
  v_clean_notes TEXT;
  v_clean_status TEXT;
  v_rounded_amount NUMERIC(12, 2);
  v_date_col TEXT;
  v_has_updated_at BOOLEAN := false;
  v_has_source_note_id BOOLEAN := false;
  v_has_note_linked_expense BOOLEAN := false;
  v_has_note_converted_at BOOLEAN := false;
  v_sql TEXT;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF p_note_id IS NULL THEN
    RAISE EXCEPTION 'Note ID is required.';
  END IF;

  IF p_date IS NULL THEN
    RAISE EXCEPTION 'Expense date is required.';
  END IF;

  v_clean_title := btrim(COALESCE(p_title, ''));
  IF char_length(v_clean_title) = 0 OR char_length(v_clean_title) > 200 THEN
    RAISE EXCEPTION 'Expense title must be between 1 and 200 characters.';
  END IF;

  IF p_amount IS NULL
     OR p_amount = 'NaN'::numeric
     OR p_amount = 'Infinity'::numeric
     OR p_amount = '-Infinity'::numeric THEN
    RAISE EXCEPTION 'Expense amount must be a valid finite number.';
  END IF;

  IF p_amount <= 0 OR p_amount > 9999999999.99 THEN
    RAISE EXCEPTION 'Expense amount must be greater than zero.';
  END IF;

  v_rounded_amount := ROUND(p_amount, 2);
  IF v_rounded_amount <= 0 THEN
    RAISE EXCEPTION 'Expense amount must be at least 0.01.';
  END IF;

  v_clean_category := COALESCE(NULLIF(btrim(p_category), ''), 'Other');
  v_clean_method := COALESCE(NULLIF(btrim(p_payment_method), ''), 'Cash');
  v_clean_notes := NULLIF(btrim(COALESCE(p_notes, '')), '');
  v_clean_status := CASE WHEN lower(COALESCE(p_final_status, '')) = 'archived' THEN 'archived' ELSE 'completed' END;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notes' AND column_name = 'linked_expense_id'
  ) INTO v_has_note_linked_expense;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notes' AND column_name = 'converted_at'
  ) INTO v_has_note_converted_at;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'source_note_id'
  ) INTO v_has_source_note_id;

  IF NOT v_has_source_note_id THEN
    RAISE EXCEPTION 'public.expenses.source_note_id column is missing.';
  END IF;

  -- Lock the target note row to serialize concurrent conversions
  SELECT * INTO v_note
  FROM public.notes
  WHERE id = p_note_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Note not found or access denied.';
  END IF;

  IF v_has_note_linked_expense AND (to_jsonb(v_note)->>'linked_expense_id') IS NOT NULL THEN
    RAISE EXCEPTION 'This note has already been converted to an expense.';
  END IF;

  -- Idempotently detect existing expense referencing source_note_id
  SELECT id INTO v_existing_expense_id
  FROM public.expenses
  WHERE source_note_id = p_note_id AND user_id = v_user_id
  LIMIT 1;

  IF v_existing_expense_id IS NOT NULL THEN
    IF v_has_note_linked_expense AND v_has_note_converted_at THEN
      UPDATE public.notes
      SET linked_expense_id = v_existing_expense_id,
          status = v_clean_status,
          converted_at = COALESCE(converted_at, NOW()),
          updated_at = NOW()
      WHERE id = p_note_id AND user_id = v_user_id;
    ELSE
      UPDATE public.notes
      SET updated_at = NOW()
      WHERE id = p_note_id AND user_id = v_user_id;
    END IF;

    SELECT to_jsonb(e) INTO v_expense_row
    FROM public.expenses e
    WHERE e.id = v_existing_expense_id AND e.user_id = v_user_id;

    SELECT to_jsonb(n) INTO v_updated_note_row
    FROM public.notes n
    WHERE n.id = p_note_id AND n.user_id = v_user_id;

    RETURN jsonb_build_object(
      'expense', v_expense_row,
      'note', v_updated_note_row
    );
  END IF;

  -- Inspect live expense date column ('expense_date' vs legacy 'date') and updated_at
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'expense_date'
  ) THEN
    v_date_col := 'expense_date';
  ELSE
    v_date_col := 'date';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'updated_at'
  ) INTO v_has_updated_at;

  IF v_has_updated_at THEN
    v_sql := format(
      'INSERT INTO public.expenses (user_id, title, amount, category, %I, payment_method, notes, source_note_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
       RETURNING to_jsonb(expenses.*)',
      v_date_col
    );
  ELSE
    v_sql := format(
      'INSERT INTO public.expenses (user_id, title, amount, category, %I, payment_method, notes, source_note_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       RETURNING to_jsonb(expenses.*)',
      v_date_col
    );
  END IF;

  EXECUTE v_sql
    INTO v_expense_row
    USING v_user_id, v_clean_title, v_rounded_amount, v_clean_category, p_date, v_clean_method, v_clean_notes, p_note_id;

  IF v_has_note_linked_expense AND v_has_note_converted_at THEN
    UPDATE public.notes
    SET linked_expense_id = (v_expense_row->>'id')::uuid,
        status = v_clean_status,
        converted_at = NOW(),
        updated_at = NOW()
    WHERE id = p_note_id AND user_id = v_user_id;
  ELSE
    UPDATE public.notes
    SET updated_at = NOW()
    WHERE id = p_note_id AND user_id = v_user_id;
  END IF;

  SELECT to_jsonb(n) INTO v_updated_note_row
  FROM public.notes n
  WHERE n.id = p_note_id AND n.user_id = v_user_id;

  RETURN jsonb_build_object(
    'expense', v_expense_row,
    'note', v_updated_note_row
  );
END;
$$;

REVOKE ALL ON FUNCTION public.convert_note_to_expense(UUID, TEXT, NUMERIC, TEXT, DATE, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.convert_note_to_expense(UUID, TEXT, NUMERIC, TEXT, DATE, TEXT, TEXT, TEXT) TO authenticated;

-- ============================================================================
-- 2. HARDEN SAVINGS BALANCE TRIGGER WITH PARENT FOR UPDATE ROW LOCKING
-- ============================================================================

CREATE OR REPLACE FUNCTION public.xos_sync_savings_balance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_reset TEXT;
  v_has_current_balance BOOLEAN;
  v_has_current_amount BOOLEAN;
  v_has_transaction_type BOOLEAN;
  v_target_col TEXT;
  v_type_col TEXT;
  v_old_goal_id UUID;
  v_new_goal_id UUID;
  v_total NUMERIC(12, 2);
  v_old_total NUMERIC(12, 2);
  v_old_type TEXT;
  v_new_amount_text TEXT;
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_new_amount_text := COALESCE(to_jsonb(NEW)->>'amount', '');
    IF v_new_amount_text IN ('NaN', 'Infinity', '-Infinity') THEN
      RAISE EXCEPTION 'Savings transaction amount must be a finite number.';
    END IF;
  END IF;

  BEGIN
    v_is_reset := current_setting('app.ovelis_reset_user_data', true);
  EXCEPTION WHEN OTHERS THEN
    v_is_reset := NULL;
  END;

  IF v_is_reset = 'true' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'savings_goals' AND column_name = 'current_balance'
  ) INTO v_has_current_balance;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'savings_goals' AND column_name = 'current_amount'
  ) INTO v_has_current_amount;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'savings_transactions' AND column_name = 'transaction_type'
  ) INTO v_has_transaction_type;

  v_target_col := CASE WHEN v_has_current_balance THEN 'current_balance' ELSE 'current_amount' END;
  v_type_col := CASE WHEN v_has_transaction_type THEN 'transaction_type' ELSE 'type' END;

  IF TG_OP = 'DELETE' THEN
    v_old_goal_id := OLD.savings_goal_id;

    -- Lock parent savings_goal row before computing aggregate balance (prevents concurrent overdraft)
    PERFORM 1 FROM public.savings_goals WHERE id = v_old_goal_id FOR UPDATE;

    EXECUTE format(
      'SELECT COALESCE(SUM(CASE WHEN LOWER(%I::text) = ''deposit'' THEN amount ELSE -amount END), 0.00) FROM public.savings_transactions WHERE savings_goal_id = $1',
      v_type_col
    ) INTO v_total USING v_old_goal_id;

    v_old_type := LOWER(COALESCE(
      CASE WHEN v_has_transaction_type THEN (to_jsonb(OLD)->>'transaction_type') ELSE (to_jsonb(OLD)->>'type') END,
      ''
    ));

    IF v_old_type = 'deposit' AND v_total < 0 THEN
      RAISE EXCEPTION 'Cannot remove this deposit because funds have already been withdrawn.';
    END IF;

    IF v_total < 0 THEN
      RAISE EXCEPTION 'Withdrawal exceeds available savings balance.';
    END IF;

    IF v_has_current_balance OR v_has_current_amount THEN
      EXECUTE format(
        'UPDATE public.savings_goals SET %I = $1 WHERE id = $2',
        v_target_col
      ) USING v_total, v_old_goal_id;
    END IF;

    RETURN OLD;
  END IF;

  v_new_goal_id := NEW.savings_goal_id;
  v_old_goal_id := CASE WHEN TG_OP = 'UPDATE' THEN OLD.savings_goal_id ELSE NULL END;

  -- Deterministic lock order when savings_goal_id changes to avoid deadlocks
  IF TG_OP = 'UPDATE' AND v_old_goal_id IS DISTINCT FROM v_new_goal_id THEN
    IF v_old_goal_id < v_new_goal_id THEN
      PERFORM 1 FROM public.savings_goals WHERE id = v_old_goal_id FOR UPDATE;
      PERFORM 1 FROM public.savings_goals WHERE id = v_new_goal_id FOR UPDATE;
    ELSE
      PERFORM 1 FROM public.savings_goals WHERE id = v_new_goal_id FOR UPDATE;
      PERFORM 1 FROM public.savings_goals WHERE id = v_old_goal_id FOR UPDATE;
    END IF;

    EXECUTE format(
      'SELECT COALESCE(SUM(CASE WHEN LOWER(%I::text) = ''deposit'' THEN amount ELSE -amount END), 0.00) FROM public.savings_transactions WHERE savings_goal_id = $1',
      v_type_col
    ) INTO v_old_total USING v_old_goal_id;

    IF v_old_total < 0 THEN
      RAISE EXCEPTION 'Cannot remove this deposit because funds have already been withdrawn.';
    END IF;

    IF v_has_current_balance OR v_has_current_amount THEN
      EXECUTE format(
        'UPDATE public.savings_goals SET %I = $1 WHERE id = $2',
        v_target_col
      ) USING v_old_total, v_old_goal_id;
    END IF;
  ELSE
    PERFORM 1 FROM public.savings_goals WHERE id = v_new_goal_id FOR UPDATE;
  END IF;

  EXECUTE format(
    'SELECT COALESCE(SUM(CASE WHEN LOWER(%I::text) = ''deposit'' THEN amount ELSE -amount END), 0.00) FROM public.savings_transactions WHERE savings_goal_id = $1',
    v_type_col
  ) INTO v_total USING v_new_goal_id;

  IF v_total < 0 THEN
    RAISE EXCEPTION 'Withdrawal exceeds available savings balance.';
  END IF;

  IF v_has_current_balance OR v_has_current_amount THEN
    EXECUTE format(
      'UPDATE public.savings_goals SET %I = $1 WHERE id = $2',
      v_target_col
    ) USING v_total, v_new_goal_id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_sync_savings_balance() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_trg RECORD;
BEGIN
  IF pg_catalog.to_regclass('public.savings_transactions') IS NOT NULL THEN
    FOR v_trg IN
      SELECT t.tgname
      FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
      WHERE t.tgrelid = 'public.savings_transactions'::regclass
        AND NOT t.tgisinternal
        AND p.proname IN ('sync_savings_goal_balance', 'xos_sync_savings_balance')
    LOOP
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.savings_transactions', v_trg.tgname);
    END LOOP;

    CREATE TRIGGER trg_sync_savings_balance
      AFTER INSERT OR UPDATE OR DELETE ON public.savings_transactions
      FOR EACH ROW EXECUTE FUNCTION public.xos_sync_savings_balance();
  END IF;
END $$;

-- ============================================================================
-- 3. NON-FINITE (NaN / Infinity) NUMERIC GUARD ACROSS ALL FINANCIAL TABLES
-- ============================================================================

CREATE OR REPLACE FUNCTION public.xos_guard_finite_numeric_amounts()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_row JSONB;
  v_col TEXT;
  v_val TEXT;
  v_cols TEXT[] := ARRAY[
    'amount',
    'original_amount',
    'target_amount',
    'current_balance',
    'current_amount',
    'amount_paid',
    'daily_base_salary',
    'extra_hour_rate',
    'standard_hours',
    'standard_working_hours',
    'addon_salary',
    'calculated_salary',
    'estimated_amount'
  ];
BEGIN
  v_row := to_jsonb(NEW);
  FOREACH v_col IN ARRAY v_cols LOOP
    IF v_row ? v_col THEN
      v_val := v_row->>v_col;
      IF v_val IN ('NaN', 'Infinity', '-Infinity') THEN
        RAISE EXCEPTION 'Numeric field "%" on % must be finite (NaN/Infinity is not allowed).', v_col, TG_TABLE_NAME;
      END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_guard_finite_numeric_amounts() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_tbl TEXT;
  v_tables TEXT[] := ARRAY[
    'expenses',
    'incomes',
    'goals',
    'savings_goals',
    'savings_transactions',
    'attendance_records',
    'salary_configs',
    'salary_payouts',
    'notes',
    'debts',
    'debt_repayments'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_tables LOOP
    IF pg_catalog.to_regclass('public.' || v_tbl) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_xos_guard_finite_numeric ON public.%I', v_tbl);
      EXECUTE format(
        'CREATE TRIGGER trg_xos_guard_finite_numeric BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xos_guard_finite_numeric_amounts()',
        v_tbl
      );
    END IF;
  END LOOP;
END $$;

-- ============================================================================
-- 4. AI CHAT HISTORY & INTERNAL TRIGGER SEARCH_PATH / EXECUTE HARDENING
-- ============================================================================

DO $$
BEGIN
  IF pg_catalog.to_regprocedure('public.prevent_ai_conversation_user_change()') IS NOT NULL THEN
    ALTER FUNCTION public.prevent_ai_conversation_user_change() SET search_path = '';
    REVOKE ALL ON FUNCTION public.prevent_ai_conversation_user_change() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.validate_ai_message_ownership_and_immutability()') IS NOT NULL THEN
    ALTER FUNCTION public.validate_ai_message_ownership_and_immutability() SET search_path = '';
    REVOKE ALL ON FUNCTION public.validate_ai_message_ownership_and_immutability() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.sync_ai_conversation_on_message_insert()') IS NOT NULL THEN
    ALTER FUNCTION public.sync_ai_conversation_on_message_insert() SET search_path = '';
    REVOKE ALL ON FUNCTION public.sync_ai_conversation_on_message_insert() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.set_notes_updated_and_immutable_owner()') IS NOT NULL THEN
    ALTER FUNCTION public.set_notes_updated_and_immutable_owner() SET search_path = '';
    REVOKE ALL ON FUNCTION public.set_notes_updated_and_immutable_owner() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.sync_notes_planner_period()') IS NOT NULL THEN
    ALTER FUNCTION public.sync_notes_planner_period() SET search_path = '';
    REVOKE ALL ON FUNCTION public.sync_notes_planner_period() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.handle_new_user()') IS NOT NULL THEN
    ALTER FUNCTION public.handle_new_user() SET search_path = '';
    REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.sync_savings_goal_balance()') IS NOT NULL THEN
    ALTER FUNCTION public.sync_savings_goal_balance() SET search_path = '';
    REVOKE ALL ON FUNCTION public.sync_savings_goal_balance() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.sync_debt_status()') IS NOT NULL THEN
    ALTER FUNCTION public.sync_debt_status() SET search_path = '';
    REVOKE ALL ON FUNCTION public.sync_debt_status() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.xos_guard_debt_update()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.xos_guard_debt_update() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.xos_cleanup_debt_before_delete()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.xos_cleanup_debt_before_delete() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.xos_guard_debt_repayment_before()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.xos_guard_debt_repayment_before() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.xos_sync_debt_after_repayment()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.xos_sync_debt_after_repayment() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.xos_guard_linked_ledger_before()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.xos_guard_linked_ledger_before() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.xos_sync_debt_from_expense()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.xos_sync_debt_from_expense() FROM PUBLIC, anon, authenticated;
  END IF;

  IF pg_catalog.to_regprocedure('public.xos_sync_debt_from_income()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.xos_sync_debt_from_income() FROM PUBLIC, anon, authenticated;
  END IF;
END $$;

-- Optimize AI Chat History RLS initplan ((select auth.uid())) without relaxing ownership checks
DO $$
BEGIN
  IF pg_catalog.to_regclass('public.ai_conversations') IS NOT NULL THEN
    DROP POLICY IF EXISTS "ai_conversations_select_own" ON public.ai_conversations;
    CREATE POLICY "ai_conversations_select_own"
      ON public.ai_conversations FOR SELECT
      TO authenticated
      USING (user_id = (SELECT auth.uid()));

    DROP POLICY IF EXISTS "ai_conversations_insert_own" ON public.ai_conversations;
    CREATE POLICY "ai_conversations_insert_own"
      ON public.ai_conversations FOR INSERT
      TO authenticated
      WITH CHECK (user_id = (SELECT auth.uid()));

    DROP POLICY IF EXISTS "ai_conversations_update_own" ON public.ai_conversations;
    CREATE POLICY "ai_conversations_update_own"
      ON public.ai_conversations FOR UPDATE
      TO authenticated
      USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));

    DROP POLICY IF EXISTS "ai_conversations_delete_own" ON public.ai_conversations;
    CREATE POLICY "ai_conversations_delete_own"
      ON public.ai_conversations FOR DELETE
      TO authenticated
      USING (user_id = (SELECT auth.uid()));
  END IF;

  IF pg_catalog.to_regclass('public.ai_messages') IS NOT NULL THEN
    DROP POLICY IF EXISTS "ai_messages_select_own" ON public.ai_messages;
    CREATE POLICY "ai_messages_select_own"
      ON public.ai_messages FOR SELECT
      TO authenticated
      USING (
        user_id = (SELECT auth.uid())
        AND EXISTS (
          SELECT 1
          FROM public.ai_conversations c
          WHERE c.id = conversation_id
            AND c.user_id = (SELECT auth.uid())
        )
      );

    DROP POLICY IF EXISTS "ai_messages_insert_own" ON public.ai_messages;
    CREATE POLICY "ai_messages_insert_own"
      ON public.ai_messages FOR INSERT
      TO authenticated
      WITH CHECK (
        user_id = (SELECT auth.uid())
        AND EXISTS (
          SELECT 1
          FROM public.ai_conversations c
          WHERE c.id = conversation_id
            AND c.user_id = (SELECT auth.uid())
        )
      );

    DROP POLICY IF EXISTS "ai_messages_update_own" ON public.ai_messages;
    CREATE POLICY "ai_messages_update_own"
      ON public.ai_messages FOR UPDATE
      TO authenticated
      USING (
        user_id = (SELECT auth.uid())
        AND EXISTS (
          SELECT 1
          FROM public.ai_conversations c
          WHERE c.id = conversation_id
            AND c.user_id = (SELECT auth.uid())
        )
      )
      WITH CHECK (
        user_id = (SELECT auth.uid())
        AND EXISTS (
          SELECT 1
          FROM public.ai_conversations c
          WHERE c.id = conversation_id
            AND c.user_id = (SELECT auth.uid())
        )
      );

    DROP POLICY IF EXISTS "ai_messages_delete_own" ON public.ai_messages;
    CREATE POLICY "ai_messages_delete_own"
      ON public.ai_messages FOR DELETE
      TO authenticated
      USING (
        user_id = (SELECT auth.uid())
        AND EXISTS (
          SELECT 1
          FROM public.ai_conversations c
          WHERE c.id = conversation_id
            AND c.user_id = (SELECT auth.uid())
        )
      );
  END IF;
END $$;

-- ============================================================================
-- 5. DEFENSIVE COMPOSITE & FOREIGN-KEY INDEXES (LIVE COLUMN AWARE)
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'expense_date') THEN
    CREATE INDEX IF NOT EXISTS idx_expenses_user_expense_date ON public.expenses(user_id, expense_date DESC);
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'debt_repayment_id') THEN
    CREATE INDEX IF NOT EXISTS idx_expenses_debt_repayment_id ON public.expenses(debt_repayment_id) WHERE debt_repayment_id IS NOT NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'incomes' AND column_name = 'income_date') THEN
    CREATE INDEX IF NOT EXISTS idx_incomes_user_income_date ON public.incomes(user_id, income_date DESC);
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'incomes' AND column_name = 'salary_payout_id') THEN
    CREATE INDEX IF NOT EXISTS idx_incomes_salary_payout_id ON public.incomes(salary_payout_id) WHERE salary_payout_id IS NOT NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'incomes' AND column_name = 'debt_repayment_id') THEN
    CREATE INDEX IF NOT EXISTS idx_incomes_debt_repayment_id ON public.incomes(debt_repayment_id) WHERE debt_repayment_id IS NOT NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'attendance_records' AND column_name = 'attendance_date') THEN
    CREATE INDEX IF NOT EXISTS idx_attendance_user_attendance_date ON public.attendance_records(user_id, attendance_date DESC);
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'savings_transactions' AND column_name = 'transaction_date') THEN
    CREATE INDEX IF NOT EXISTS idx_savings_tx_user_goal_date ON public.savings_transactions(user_id, savings_goal_id, transaction_date DESC);
  END IF;
END $$;

-- ============================================================================
-- 6. REVOKE PUBLIC / ANON EXECUTE ON SENSITIVE RPC FUNCTIONS
-- ============================================================================

DO $$
DECLARE
  v_proc RECORD;
BEGIN
  FOR v_proc IN
    SELECT n.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'xos_reset_user_data',
        'xos_record_salary_payout',
        'xos_delete_salary_payout',
        'xos_create_goal_with_savings',
        'xos_archive_goal',
        'xos_record_debt_transaction',
        'xos_delete_debt_transaction',
        'xos_delete_debt',
        'convert_note_to_expense'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %I.%I(%s) FROM PUBLIC, anon', v_proc.nspname, v_proc.proname, v_proc.args);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%I(%s) TO authenticated', v_proc.nspname, v_proc.proname, v_proc.args);
  END LOOP;
END $$;
