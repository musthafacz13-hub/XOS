-- ============================================================================
-- Migration: 20261202164754_fix_reset_savings_transaction_trigger.sql
-- Description:
--   Aligns savings transaction balance synchronization and user data reset:
--   1. public.xos_sync_savings_balance() checks transaction-local GUC
--      app.ovelis_reset_user_data = 'true' so account resets can delete
--      savings_transactions cleanly without raising:
--      "Cannot remove this deposit because funds have already been withdrawn."
--   2. During normal operation, deleting a deposit when withdrawals depend on
--      its balance or withdrawing beyond available funds remains blocked.
--   3. public.xos_reset_user_data() sets app.ovelis_reset_user_data = 'true'
--      (transaction-local via set_config(..., true)), deletes all user-owned
--      transactional records, resets user_settings & salary_configs to clean
--      defaults (including 'Debt' in expense categories), and preserves
--      auth.users, public.profiles, and the active session.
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
BEGIN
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

  IF TG_OP = 'UPDATE' AND v_old_goal_id IS DISTINCT FROM v_new_goal_id THEN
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

DO $$
DECLARE
  v_trg RECORD;
BEGIN
  IF to_regclass('public.savings_transactions') IS NOT NULL THEN
    FOR v_trg IN
      SELECT t.tgname
      FROM pg_trigger t
      JOIN pg_proc p ON p.oid = t.tgfoid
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

  -- Mark transaction-local reset so savings trigger allows deposit cleanup when withdrawals exist
  PERFORM set_config('app.ovelis_reset_user_data', 'true', true);

  IF to_regclass('public.notes') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.notes WHERE user_id = $1' USING v_uid;
  END IF;
  IF to_regclass('public.expenses') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.expenses WHERE user_id = $1' USING v_uid;
  END IF;
  IF to_regclass('public.incomes') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.incomes WHERE user_id = $1' USING v_uid;
  END IF;
  IF to_regclass('public.attendance_records') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.attendance_records WHERE user_id = $1' USING v_uid;
  END IF;
  IF to_regclass('public.salary_payouts') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.salary_payouts WHERE user_id = $1' USING v_uid;
  END IF;
  IF to_regclass('public.savings_transactions') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.savings_transactions WHERE user_id = $1' USING v_uid;
  END IF;
  IF to_regclass('public.savings_goals') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.savings_goals WHERE user_id = $1' USING v_uid;
  END IF;
  IF to_regclass('public.goals') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.goals WHERE user_id = $1' USING v_uid;
  END IF;
  IF to_regclass('public.ai_chat_messages') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.ai_chat_messages WHERE user_id = $1' USING v_uid;
  END IF;
  IF to_regclass('public.ai_chat_sessions') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.ai_chat_sessions WHERE user_id = $1' USING v_uid;
  END IF;
  IF to_regclass('public.ai_messages') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.ai_messages WHERE user_id = $1' USING v_uid;
  END IF;
  IF to_regclass('public.ai_conversations') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.ai_conversations WHERE user_id = $1' USING v_uid;
  END IF;

  -- Reset salary configuration to unconfigured baseline (preserves profile & auth user)
  IF to_regclass('public.salary_configs') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.salary_configs WHERE user_id = $1' USING v_uid;
  END IF;

  -- Restore clean user_settings defaults dynamically across column naming variants
  IF to_regclass('public.user_settings') IS NOT NULL THEN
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

REVOKE ALL ON FUNCTION public.xos_reset_user_data() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.xos_reset_user_data() TO authenticated;
