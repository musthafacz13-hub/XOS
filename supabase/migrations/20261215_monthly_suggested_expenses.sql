-- ============================================================================
-- Migration: 20261215_monthly_suggested_expenses.sql
-- Description:
--   Customizable Monthly Suggested Expenses module for OVELIS:
--   1. public.monthly_expense_suggestions — user-owned customizable recurring
--      monthly expense templates (never counted as actual expenses until added).
--   2. public.monthly_expense_suggestion_logs — per-user, per-suggestion,
--      per-calendar-month processing log with atomic duplicate prevention and
--      linked expense reference. Client updates/deletes strictly blocked;
--      SELECT and INSERT (via RPC/trigger validation) allowed.
--   3. public.monthly_expense_prompt_states — per-user, per-calendar-month
--      Home popup dismissal state for cross-device consistency.
--   4. public.xos_add_monthly_suggested_expense() — SECURITY INVOKER atomic
--      SQL function enforcing ownership, active state, finite amount/category
--      validation, idempotency, and real public.expenses creation under RLS.
--
-- SAFETY GUARANTEES:
--   - Additive, idempotent migration only: never drops, truncates, or alters
--     any existing expenses or historical financial records.
--   - Strict Row Level Security (RLS) with auth.uid() ownership on every table.
--   - No unnecessary SECURITY DEFINER functions; internal triggers pin
--     SET search_path = '' and revoke direct client execution.
-- ============================================================================


-- ============================================================================
-- 1. MONTHLY EXPENSE SUGGESTIONS TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.monthly_expense_suggestions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL
    CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  category TEXT NOT NULL
    CHECK (char_length(btrim(category)) BETWEEN 1 AND 80),
  suggested_amount NUMERIC(12, 2) NOT NULL
    CHECK (suggested_amount > 0 AND suggested_amount <= 9999999999.99),
  due_day INTEGER NOT NULL
    CHECK (due_day BETWEEN 1 AND 31),
  description TEXT NULL
    CHECK (description IS NULL OR char_length(description) <= 500),
  is_active BOOLEAN NOT NULL DEFAULT true,
  template_key TEXT NULL
    CHECK (template_key IS NULL OR char_length(btrim(template_key)) BETWEEN 1 AND 64),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_monthly_suggestions_user_order
  ON public.monthly_expense_suggestions (user_id, is_active DESC, sort_order ASC, due_day ASC, created_at ASC);

-- Non-partial unique index matching frontend upsert onConflict: 'user_id,template_key'
-- PostgreSQL NULLS DISTINCT allows multiple custom suggestions where template_key IS NULL.
CREATE UNIQUE INDEX IF NOT EXISTS uq_monthly_suggestions_user_template_key
  ON public.monthly_expense_suggestions (user_id, template_key);

CREATE OR REPLACE FUNCTION public.xos_guard_monthly_suggestion_row()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_amount_text TEXT;
  v_uid UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NOT NULL AND NEW.user_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'User ID must match authenticated user.';
  END IF;

  v_amount_text := COALESCE(NEW.suggested_amount::text, '');
  IF NEW.suggested_amount IS NULL OR v_amount_text IN ('NaN', 'Infinity', '-Infinity') THEN
    RAISE EXCEPTION 'Suggested amount must be a valid finite number.';
  END IF;

  NEW.suggested_amount := ROUND(NEW.suggested_amount, 2);
  IF NEW.suggested_amount <= 0 OR NEW.suggested_amount > 9999999999.99 THEN
    RAISE EXCEPTION 'Suggested amount must be greater than zero.';
  END IF;

  NEW.title := btrim(COALESCE(NEW.title, ''));
  IF char_length(NEW.title) < 1 OR char_length(NEW.title) > 120 THEN
    RAISE EXCEPTION 'Suggestion title must be between 1 and 120 characters.';
  END IF;

  NEW.category := btrim(COALESCE(NEW.category, ''));
  IF char_length(NEW.category) < 1 OR char_length(NEW.category) > 80 THEN
    RAISE EXCEPTION 'Suggestion category is required.';
  END IF;

  IF NEW.due_day IS NULL OR NEW.due_day < 1 OR NEW.due_day > 31 THEN
    RAISE EXCEPTION 'Due day must be between 1 and 31.';
  END IF;

  NEW.description := NULLIF(btrim(COALESCE(NEW.description, '')), '');
  IF NEW.description IS NOT NULL AND char_length(NEW.description) > 500 THEN
    RAISE EXCEPTION 'Description cannot exceed 500 characters.';
  END IF;

  NEW.template_key := NULLIF(btrim(COALESCE(NEW.template_key, '')), '');

  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'Suggestion ownership (user_id) cannot be reassigned.';
    END IF;
    NEW.created_at := OLD.created_at;
    NEW.updated_at := NOW();
  ELSE
    NEW.created_at := COALESCE(NEW.created_at, NOW());
    NEW.updated_at := NOW();
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_guard_monthly_suggestion_row() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_monthly_suggestion_row ON public.monthly_expense_suggestions;
CREATE TRIGGER trg_guard_monthly_suggestion_row
  BEFORE INSERT OR UPDATE ON public.monthly_expense_suggestions
  FOR EACH ROW
  EXECUTE FUNCTION public.xos_guard_monthly_suggestion_row();

ALTER TABLE public.monthly_expense_suggestions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.monthly_expense_suggestions FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.monthly_expense_suggestions TO authenticated;

DROP POLICY IF EXISTS "monthly_suggestions_select_own" ON public.monthly_expense_suggestions;
CREATE POLICY "monthly_suggestions_select_own"
  ON public.monthly_expense_suggestions
  FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "monthly_suggestions_insert_own" ON public.monthly_expense_suggestions;
CREATE POLICY "monthly_suggestions_insert_own"
  ON public.monthly_expense_suggestions
  FOR INSERT
  TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "monthly_suggestions_update_own" ON public.monthly_expense_suggestions;
CREATE POLICY "monthly_suggestions_update_own"
  ON public.monthly_expense_suggestions
  FOR UPDATE
  TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "monthly_suggestions_delete_own" ON public.monthly_expense_suggestions;
CREATE POLICY "monthly_suggestions_delete_own"
  ON public.monthly_expense_suggestions
  FOR DELETE
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- ============================================================================
-- 2. MONTHLY SUGGESTION PROCESSING LOGS (IDEMPOTENCY & HISTORY)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.monthly_expense_suggestion_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  suggestion_id UUID NULL REFERENCES public.monthly_expense_suggestions(id) ON DELETE SET NULL,
  target_month TEXT NOT NULL
    CHECK (target_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  status TEXT NOT NULL DEFAULT 'added'
    CHECK (status IN ('added')),
  idempotency_key TEXT NOT NULL
    CHECK (char_length(btrim(idempotency_key)) BETWEEN 1 AND 180),
  expense_title TEXT NOT NULL
    CHECK (char_length(btrim(expense_title)) BETWEEN 1 AND 120),
  expense_amount NUMERIC(12, 2) NOT NULL
    CHECK (expense_amount > 0 AND expense_amount <= 9999999999.99),
  expense_category TEXT NOT NULL
    CHECK (char_length(btrim(expense_category)) BETWEEN 1 AND 80),
  expense_date DATE NOT NULL,
  linked_expense_id UUID NULL REFERENCES public.expenses(id) ON DELETE SET NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_monthly_suggestion_log_user_item_month UNIQUE (user_id, suggestion_id, target_month),
  CONSTRAINT uq_monthly_suggestion_log_user_idempotency UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_monthly_suggestion_logs_user_month
  ON public.monthly_expense_suggestion_logs (user_id, target_month DESC, processed_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_monthly_suggestion_logs_linked_expense
  ON public.monthly_expense_suggestion_logs (linked_expense_id)
  WHERE linked_expense_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.xos_guard_monthly_suggestion_log_row()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
  v_sug RECORD;
  v_exp_json JSONB;
  v_exp_user_id UUID;
  v_exp_title TEXT;
  v_exp_amount NUMERIC;
  v_exp_category TEXT;
  v_exp_date DATE;
  v_amount_text TEXT;
  v_expected_key TEXT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Direct client modification or deletion of monthly suggestion logs is prohibited.';
  END IF;

  IF NEW.user_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'User ID must match authenticated user.';
  END IF;

  IF NEW.suggestion_id IS NULL THEN
    RAISE EXCEPTION 'Suggestion ID is required when recording a monthly suggestion log.';
  END IF;

  IF NEW.linked_expense_id IS NULL THEN
    RAISE EXCEPTION 'Linked expense ID is required when recording a monthly suggestion log.';
  END IF;

  IF COALESCE(btrim(NEW.status), 'added') <> 'added' THEN
    RAISE EXCEPTION 'Invalid monthly suggestion log status.';
  END IF;
  NEW.status := 'added';

  v_amount_text := COALESCE(NEW.expense_amount::text, '');
  IF NEW.expense_amount IS NULL OR v_amount_text IN ('NaN', 'Infinity', '-Infinity') THEN
    RAISE EXCEPTION 'Expense amount must be a valid finite number.';
  END IF;

  NEW.expense_amount := ROUND(NEW.expense_amount, 2);
  IF NEW.expense_amount <= 0 OR NEW.expense_amount > 9999999999.99 THEN
    RAISE EXCEPTION 'Expense amount must be greater than zero.';
  END IF;

  NEW.expense_title := btrim(COALESCE(NEW.expense_title, ''));
  IF char_length(NEW.expense_title) < 1 OR char_length(NEW.expense_title) > 120 THEN
    RAISE EXCEPTION 'Expense title must be between 1 and 120 characters.';
  END IF;

  NEW.expense_category := btrim(COALESCE(NEW.expense_category, ''));
  IF char_length(NEW.expense_category) < 1 OR char_length(NEW.expense_category) > 80 THEN
    RAISE EXCEPTION 'Expense category is required.';
  END IF;

  NEW.target_month := btrim(COALESCE(NEW.target_month, ''));
  IF NEW.target_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'Target month must be formatted as YYYY-MM.';
  END IF;

  IF NEW.expense_date IS NULL OR to_char(NEW.expense_date, 'YYYY-MM') <> NEW.target_month THEN
    RAISE EXCEPTION 'Expense date (%) must fall within target month %.', NEW.expense_date, NEW.target_month;
  END IF;

  v_expected_key := NEW.suggestion_id::text || ':' || NEW.target_month;
  IF btrim(COALESCE(NEW.idempotency_key, '')) <> v_expected_key THEN
    RAISE EXCEPTION 'Idempotency key must match suggestion and target month.';
  END IF;
  NEW.idempotency_key := v_expected_key;

  SELECT id, user_id, title, category, suggested_amount, is_active
  INTO v_sug
  FROM public.monthly_expense_suggestions
  WHERE id = NEW.suggestion_id;

  IF NOT FOUND OR v_sug.user_id <> v_uid THEN
    RAISE EXCEPTION 'Referenced monthly suggestion not found or access denied.';
  END IF;

  IF NOT v_sug.is_active THEN
    RAISE EXCEPTION 'Cannot record a monthly suggestion log for an inactive suggestion.';
  END IF;

  SELECT to_jsonb(e)
  INTO v_exp_json
  FROM public.expenses e
  WHERE e.id = NEW.linked_expense_id;

  IF v_exp_json IS NULL THEN
    RAISE EXCEPTION 'Referenced linked expense not found or access denied.';
  END IF;

  v_exp_user_id := NULLIF(v_exp_json->>'user_id', '')::uuid;
  IF v_exp_user_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Referenced linked expense not found or access denied.';
  END IF;

  v_exp_title := btrim(COALESCE(v_exp_json->>'title', ''));
  v_exp_amount := NULLIF(v_exp_json->>'amount', '')::numeric;
  v_exp_category := btrim(COALESCE(v_exp_json->>'category', ''));
  v_exp_date := NULLIF(COALESCE(v_exp_json->>'expense_date', v_exp_json->>'date', ''), '')::date;

  IF v_exp_title IS DISTINCT FROM NEW.expense_title
     OR v_exp_amount IS NULL
     OR abs(v_exp_amount - NEW.expense_amount) > 0.005
     OR v_exp_category IS DISTINCT FROM NEW.expense_category
     OR v_exp_date IS DISTINCT FROM NEW.expense_date THEN
    RAISE EXCEPTION 'Log details must match the linked expense title, amount, category, and date.';
  END IF;

  NEW.created_at := COALESCE(NEW.created_at, NOW());
  NEW.processed_at := COALESCE(NEW.processed_at, NOW());

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_guard_monthly_suggestion_log_row() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_monthly_suggestion_log_row ON public.monthly_expense_suggestion_logs;
CREATE TRIGGER trg_guard_monthly_suggestion_log_row
  BEFORE INSERT ON public.monthly_expense_suggestion_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.xos_guard_monthly_suggestion_log_row();

ALTER TABLE public.monthly_expense_suggestion_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.monthly_expense_suggestion_logs FROM PUBLIC, anon;
REVOKE UPDATE, DELETE ON TABLE public.monthly_expense_suggestion_logs FROM authenticated;
GRANT SELECT, INSERT ON TABLE public.monthly_expense_suggestion_logs TO authenticated;

DROP POLICY IF EXISTS "monthly_suggestion_logs_select_own" ON public.monthly_expense_suggestion_logs;
CREATE POLICY "monthly_suggestion_logs_select_own"
  ON public.monthly_expense_suggestion_logs
  FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "monthly_suggestion_logs_insert_own" ON public.monthly_expense_suggestion_logs;
CREATE POLICY "monthly_suggestion_logs_insert_own"
  ON public.monthly_expense_suggestion_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

-- Drop unnecessary update and delete policies
DROP POLICY IF EXISTS "monthly_suggestion_logs_update_own" ON public.monthly_expense_suggestion_logs;
DROP POLICY IF EXISTS "monthly_suggestion_logs_delete_own" ON public.monthly_expense_suggestion_logs;

-- ============================================================================
-- 3. MONTHLY POPUP PROMPT STATE TABLE (DISMISSAL PERSISTENCE PER MONTH)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.monthly_expense_prompt_states (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target_month TEXT NOT NULL
    CHECK (target_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  dismissed_at TIMESTAMPTZ NULL,
  last_shown_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_monthly_prompt_state_user_month UNIQUE (user_id, target_month)
);

CREATE INDEX IF NOT EXISTS idx_monthly_prompt_states_user_month
  ON public.monthly_expense_prompt_states (user_id, target_month DESC);

CREATE OR REPLACE FUNCTION public.xos_guard_monthly_prompt_state_row()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NOT NULL AND NEW.user_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'User ID must match authenticated user.';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'Prompt state ownership (user_id) cannot be reassigned.';
    END IF;
    NEW.created_at := OLD.created_at;
    NEW.updated_at := NOW();
  ELSE
    NEW.created_at := COALESCE(NEW.created_at, NOW());
    NEW.updated_at := NOW();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_guard_monthly_prompt_state_row() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_monthly_prompt_state_row ON public.monthly_expense_prompt_states;
CREATE TRIGGER trg_guard_monthly_prompt_state_row
  BEFORE INSERT OR UPDATE ON public.monthly_expense_prompt_states
  FOR EACH ROW
  EXECUTE FUNCTION public.xos_guard_monthly_prompt_state_row();

ALTER TABLE public.monthly_expense_prompt_states ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.monthly_expense_prompt_states FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.monthly_expense_prompt_states TO authenticated;

DROP POLICY IF EXISTS "monthly_prompt_states_select_own" ON public.monthly_expense_prompt_states;
CREATE POLICY "monthly_prompt_states_select_own"
  ON public.monthly_expense_prompt_states
  FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "monthly_prompt_states_insert_own" ON public.monthly_expense_prompt_states;
CREATE POLICY "monthly_prompt_states_insert_own"
  ON public.monthly_expense_prompt_states
  FOR INSERT
  TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "monthly_prompt_states_update_own" ON public.monthly_expense_prompt_states;
CREATE POLICY "monthly_prompt_states_update_own"
  ON public.monthly_expense_prompt_states
  FOR UPDATE
  TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "monthly_prompt_states_delete_own" ON public.monthly_expense_prompt_states;
CREATE POLICY "monthly_prompt_states_delete_own"
  ON public.monthly_expense_prompt_states
  FOR DELETE
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- ============================================================================
-- 4. ATOMIC IDEMPOTENT MONTHLY SUGGESTION -> EXPENSE RPC (SECURITY INVOKER)
-- ============================================================================
-- Runs strictly as SECURITY INVOKER so PostgreSQL RLS policies enforce
-- user_id = auth.uid() natively on monthly_expense_suggestions, expenses, and
-- monthly_expense_suggestion_logs. Wraps suggestion verification, idempotency
-- lock, real expense creation, and monthly log recording in one transaction.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.xos_add_monthly_suggested_expense(
  p_suggestion_id UUID,
  p_target_month TEXT,
  p_expense_date DATE,
  p_expense_time TIME DEFAULT NULL,
  p_payment_method TEXT DEFAULT 'Cash',
  p_amount_override NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
  v_suggestion public.monthly_expense_suggestions%ROWTYPE;
  v_existing_log public.monthly_expense_suggestion_logs%ROWTYPE;
  v_existing_expense JSONB := NULL;
  v_expense_row JSONB;
  v_log_row JSONB;
  v_clean_month TEXT;
  v_clean_method TEXT;
  v_clean_notes TEXT;
  v_final_amount NUMERIC(12, 2);
  v_amount_raw NUMERIC;
  v_amount_text TEXT;
  v_idempotency_key TEXT;
  v_date_col TEXT;
  v_time_col TEXT;
  v_has_updated_at BOOLEAN := false;
  v_sql TEXT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_suggestion_id IS NULL THEN
    RAISE EXCEPTION 'Suggestion ID is required.';
  END IF;

  v_clean_month := btrim(COALESCE(p_target_month, ''));
  IF v_clean_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'Target month must be formatted as YYYY-MM.';
  END IF;

  IF p_expense_date IS NULL THEN
    RAISE EXCEPTION 'Expense date is required.';
  END IF;

  IF to_char(p_expense_date, 'YYYY-MM') <> v_clean_month THEN
    RAISE EXCEPTION 'Expense date (%) must fall within target month %.', p_expense_date, v_clean_month;
  END IF;

  -- Lock the user-owned suggestion row to serialize concurrent submissions
  SELECT *
  INTO v_suggestion
  FROM public.monthly_expense_suggestions
  WHERE id = p_suggestion_id
    AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Monthly suggestion not found or access denied.';
  END IF;

  v_idempotency_key := v_suggestion.id::text || ':' || v_clean_month;

  -- Idempotently return if this suggestion was already added for target_month
  SELECT *
  INTO v_existing_log
  FROM public.monthly_expense_suggestion_logs
  WHERE user_id = v_uid
    AND (suggestion_id = p_suggestion_id OR idempotency_key = v_idempotency_key)
    AND target_month = v_clean_month
  LIMIT 1;

  IF FOUND THEN
    IF v_existing_log.linked_expense_id IS NOT NULL THEN
      SELECT to_jsonb(e)
      INTO v_existing_expense
      FROM public.expenses e
      WHERE e.id = v_existing_log.linked_expense_id
        AND e.user_id = v_uid;
    END IF;

    RETURN jsonb_build_object(
      'status', 'already_added',
      'expense', v_existing_expense,
      'log', to_jsonb(v_existing_log)
    );
  END IF;

  IF NOT v_suggestion.is_active THEN
    RAISE EXCEPTION 'Cannot add an inactive monthly suggestion.';
  END IF;

  v_amount_raw := COALESCE(p_amount_override, v_suggestion.suggested_amount);
  v_amount_text := COALESCE(v_amount_raw::text, '');
  IF v_amount_raw IS NULL OR v_amount_text IN ('NaN', 'Infinity', '-Infinity') THEN
    RAISE EXCEPTION 'Expense amount must be a valid finite number.';
  END IF;

  v_final_amount := ROUND(v_amount_raw, 2);
  IF v_final_amount <= 0 OR v_final_amount > 9999999999.99 THEN
    RAISE EXCEPTION 'Expense amount must be greater than zero.';
  END IF;

  v_clean_method := btrim(COALESCE(p_payment_method, 'Cash'));
  IF v_clean_method NOT IN ('Cash', 'Credit Card', 'Debit Card', 'Bank Transfer', 'Digital Wallet') THEN
    v_clean_method := 'Cash';
  END IF;

  v_clean_notes := COALESCE(
    NULLIF(btrim(COALESCE(v_suggestion.description, '')), ''),
    'Monthly planned expense · Due day ' || v_suggestion.due_day::text
  );

  -- Inspect live public.expenses column names (expense_date/expense_time vs legacy date/time)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'expense_date'
  ) THEN
    v_date_col := 'expense_date';
  ELSE
    v_date_col := 'date';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'expense_time'
  ) THEN
    v_time_col := 'expense_time';
  ELSE
    v_time_col := 'time';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'updated_at'
  ) INTO v_has_updated_at;

  IF v_has_updated_at THEN
    v_sql := format(
      'INSERT INTO public.expenses (user_id, title, amount, category, %I, %I, payment_method, notes, is_recurring, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, NOW(), NOW())
       RETURNING to_jsonb(expenses.*)',
      v_date_col,
      v_time_col
    );
  ELSE
    v_sql := format(
      'INSERT INTO public.expenses (user_id, title, amount, category, %I, %I, payment_method, notes, is_recurring, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, NOW())
       RETURNING to_jsonb(expenses.*)',
      v_date_col,
      v_time_col
    );
  END IF;

  EXECUTE v_sql
    INTO v_expense_row
    USING
      v_uid,
      v_suggestion.title,
      v_final_amount,
      v_suggestion.category,
      p_expense_date,
      p_expense_time,
      v_clean_method,
      v_clean_notes;

  INSERT INTO public.monthly_expense_suggestion_logs (
    user_id,
    suggestion_id,
    target_month,
    status,
    idempotency_key,
    expense_title,
    expense_amount,
    expense_category,
    expense_date,
    linked_expense_id,
    processed_at
  )
  VALUES (
    v_uid,
    v_suggestion.id,
    v_clean_month,
    'added',
    v_idempotency_key,
    v_suggestion.title,
    v_final_amount,
    v_suggestion.category,
    p_expense_date,
    (v_expense_row->>'id')::uuid,
    NOW()
  )
  RETURNING to_jsonb(monthly_expense_suggestion_logs.*) INTO v_log_row;

  RETURN jsonb_build_object(
    'status', 'added',
    'expense', v_expense_row,
    'log', v_log_row
  );
END;
$$;

REVOKE ALL ON FUNCTION public.xos_add_monthly_suggested_expense(UUID, TEXT, DATE, TIME, TEXT, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_add_monthly_suggested_expense(UUID, TEXT, DATE, TIME, TEXT, NUMERIC) TO authenticated;
