-- ============================================================================
-- Migration: 20261216_backend_audit_repairs.sql
-- Description:
--   Safe, strictly additive and idempotent backend audit repairs across OVELIS:
--   1. Ensures public.xos_guard_monthly_suggestion_log_row() and partial unique
--      index uq_monthly_suggestion_logs_linked_expense reject forged client
--      INSERTs (NULL suggestion_id / linked_expense_id, mismatched dates or
--      idempotency keys, inactive suggestions, or duplicate linked expenses).
--   2. Updates public.xos_reset_user_data() to cleanly delete user-owned rows
--      from monthly_expense_suggestion_logs, monthly_expense_prompt_states,
--      monthly_expense_suggestions, and app_update_reads in addition to all
--      existing core/debt/notes/ai tables, while preserving auth.users,
--      public.profiles, and daily AI quota enforcement telemetry.
--   3. Preserves all user financial data, RLS ownership boundaries, and
--      restricted function privileges (no destructive table drops).
-- ============================================================================

-- 1. Harden monthly suggestion log guard function & unique linked-expense index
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

DO $$
BEGIN
  IF pg_catalog.to_regclass('public.monthly_expense_suggestion_logs') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM (
        SELECT linked_expense_id
        FROM public.monthly_expense_suggestion_logs
        WHERE linked_expense_id IS NOT NULL
        GROUP BY linked_expense_id
        HAVING COUNT(*) > 1
      ) dup
    ) THEN
      CREATE UNIQUE INDEX IF NOT EXISTS uq_monthly_suggestion_logs_linked_expense
        ON public.monthly_expense_suggestion_logs (linked_expense_id)
        WHERE linked_expense_id IS NOT NULL;
    END IF;
  END IF;
END $$;

-- 2. Complete user data reset coverage across all user-owned modules
--    Preserves auth.users, public.profiles, and public.ai_daily_usage (rate-limit audit).
CREATE OR REPLACE FUNCTION public.xos_reset_user_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_default_categories TEXT[] := ARRAY[
    'Food & Dining', 'Housing', 'Utilities', 'Transport',
    'Entertainment', 'Shopping', 'Health & Fitness', 'Education',
    'Subscriptions', 'Debt', 'Other'
  ];
  v_default_sources TEXT[] := ARRAY[
    'Salary', 'Freelance', 'Business', 'Gifts', 'Investments', 'Other'
  ];
  v_default_widgets JSONB := '[
    {"id": "balance_overview", "name": "Balance & Cash Flow", "visible": true, "order": 1},
    {"id": "work_attendance", "name": "Work Attendance & Earned Salary", "visible": true, "order": 2},
    {"id": "income_expense_summary", "name": "Income vs Expenses", "visible": true, "order": 3},
    {"id": "active_goals", "name": "Active Goals & Targets", "visible": true, "order": 4},
    {"id": "savings_progress", "name": "Savings Tracker", "visible": true, "order": 5},
    {"id": "recent_activity", "name": "Recent Financial Activity", "visible": true, "order": 6},
    {"id": "quick_actions", "name": "Quick Action Shortcuts", "visible": true, "order": 7}
  ]'::jsonb;
  v_has_expense_categories BOOLEAN := false;
  v_has_custom_expense_categories BOOLEAN := false;
  v_has_income_sources BOOLEAN := false;
  v_has_custom_income_sources BOOLEAN := false;
  v_has_currency_code BOOLEAN := false;
  v_has_currency BOOLEAN := false;
  v_has_week_starts_on BOOLEAN := false;
  v_has_week_start_day BOOLEAN := false;
  v_has_dashboard_widgets BOOLEAN := false;
  v_has_widgets_config BOOLEAN := false;
  v_cat_col TEXT;
  v_src_col TEXT;
  v_cur_col TEXT;
  v_week_col TEXT;
  v_wid_col TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  PERFORM pg_catalog.set_config('app.ovelis_reset_user_data', 'true', true);

  IF pg_catalog.to_regclass('public.monthly_expense_suggestion_logs') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.monthly_expense_suggestion_logs WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.monthly_expense_prompt_states') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.monthly_expense_prompt_states WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.monthly_expense_suggestions') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.monthly_expense_suggestions WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.app_update_reads') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.app_update_reads WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.debt_repayments') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.debt_repayments WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.debts') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.debts WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.notes') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.notes WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.expenses WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.incomes WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.attendance_records') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.attendance_records WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.salary_payouts') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.salary_payouts WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.savings_transactions') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.savings_transactions WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.savings_goals') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.savings_goals WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.goals') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.goals WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.ai_chat_messages') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.ai_chat_messages WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.ai_chat_sessions') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.ai_chat_sessions WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.ai_messages') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.ai_messages WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.ai_conversations') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.ai_conversations WHERE user_id = $1' USING v_uid;
  END IF;

  IF pg_catalog.to_regclass('public.salary_configs') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.salary_configs WHERE user_id = $1' USING v_uid;
  END IF;

  IF pg_catalog.to_regclass('public.user_settings') IS NOT NULL THEN
    SELECT
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_settings' AND column_name = 'expense_categories'),
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_settings' AND column_name = 'custom_expense_categories'),
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_settings' AND column_name = 'income_sources'),
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_settings' AND column_name = 'custom_income_sources'),
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_settings' AND column_name = 'currency_code'),
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_settings' AND column_name = 'currency'),
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_settings' AND column_name = 'week_starts_on'),
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_settings' AND column_name = 'week_start_day'),
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_settings' AND column_name = 'dashboard_widgets'),
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_settings' AND column_name = 'widgets_config')
    INTO
      v_has_expense_categories,
      v_has_custom_expense_categories,
      v_has_income_sources,
      v_has_custom_income_sources,
      v_has_currency_code,
      v_has_currency,
      v_has_week_starts_on,
      v_has_week_start_day,
      v_has_dashboard_widgets,
      v_has_widgets_config;

    v_cat_col := CASE WHEN v_has_expense_categories THEN 'expense_categories' WHEN v_has_custom_expense_categories THEN 'custom_expense_categories' ELSE NULL END;
    v_src_col := CASE WHEN v_has_income_sources THEN 'income_sources' WHEN v_has_custom_income_sources THEN 'custom_income_sources' ELSE NULL END;
    v_cur_col := CASE WHEN v_has_currency_code THEN 'currency_code' WHEN v_has_currency THEN 'currency' ELSE NULL END;
    v_week_col := CASE WHEN v_has_week_starts_on THEN 'week_starts_on' WHEN v_has_week_start_day THEN 'week_start_day' ELSE NULL END;
    v_wid_col := CASE WHEN v_has_dashboard_widgets THEN 'dashboard_widgets' WHEN v_has_widgets_config THEN 'widgets_config' ELSE NULL END;

    IF v_cat_col IS NOT NULL AND v_src_col IS NOT NULL AND v_cur_col IS NOT NULL AND v_week_col IS NOT NULL AND v_wid_col IS NOT NULL THEN
      EXECUTE format(
        $u$
        INSERT INTO public.user_settings (user_id, %I, date_format, %I, %I, %I, %I, updated_at)
        VALUES ($1, 'INR', 'YYYY-MM-DD', 'Monday', $2, $3, $4, NOW())
        ON CONFLICT (user_id) DO UPDATE SET
          %I = EXCLUDED.%I,
          date_format = EXCLUDED.date_format,
          %I = EXCLUDED.%I,
          %I = EXCLUDED.%I,
          %I = EXCLUDED.%I,
          %I = EXCLUDED.%I,
          updated_at = NOW()
        $u$,
        v_cur_col, v_week_col, v_cat_col, v_src_col, v_wid_col,
        v_cur_col, v_cur_col,
        v_week_col, v_week_col,
        v_cat_col, v_cat_col,
        v_src_col, v_src_col,
        v_wid_col, v_wid_col
      ) USING v_uid, v_default_categories, v_default_sources, v_default_widgets;
    END IF;
  END IF;

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.xos_reset_user_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_reset_user_data() TO authenticated;
