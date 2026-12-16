-- ============================================================================
-- OVELIS Complete Post-Migration Verification Script (READ-ONLY)
-- Target Supabase Project: ufqoimwporqdmjkzpmbh
-- Purpose:
--   - Verifies schema columns across core, debt, notes, AI, app updates,
--     auth security, and monthly suggested expenses tables.
--   - Verifies all RPC signatures, overload counts, search_path configs, and
--     anon/public/authenticated execution grants.
--   - Verifies RLS enabled status and policies on ALL public tables.
--   - Verifies triggers, constraints, unique indexes, and cross-table integrity.
-- ============================================================================

-- 1. Schema check (mandatory columns across updated modules)
SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
    (table_name = 'debts' AND column_name IN ('id', 'user_id', 'person_name', 'direction', 'debt_type', 'item_title', 'expense_category', 'origin_income_id', 'origin_expense_id', 'original_amount', 'debt_date', 'status', 'is_archived', 'idempotency_key', 'updated_at'))
    OR (table_name = 'debt_repayments' AND column_name IN ('id', 'debt_id', 'user_id', 'amount', 'transaction_date', 'linked_expense_id', 'linked_income_id', 'idempotency_key', 'updated_at'))
    OR (table_name = 'expenses' AND column_name IN ('debt_repayment_id', 'debt_origin_id', 'source_note_id'))
    OR (table_name = 'incomes' AND column_name IN ('debt_repayment_id', 'debt_origin_id'))
    OR (table_name = 'monthly_expense_suggestions' AND column_name IN ('id', 'user_id', 'title', 'category', 'suggested_amount', 'due_day', 'is_active', 'template_key', 'sort_order', 'updated_at'))
    OR (table_name = 'monthly_expense_suggestion_logs' AND column_name IN ('id', 'user_id', 'suggestion_id', 'target_month', 'status', 'idempotency_key', 'expense_title', 'expense_amount', 'expense_category', 'expense_date', 'linked_expense_id'))
    OR (table_name = 'monthly_expense_prompt_states' AND column_name IN ('id', 'user_id', 'target_month', 'dismissed_at', 'last_shown_at', 'updated_at'))
    OR (table_name = 'ai_daily_usage' AND column_name IN ('user_id', 'usage_date', 'request_count', 'updated_at'))
    OR (table_name = 'app_updates' AND column_name IN ('id', 'version_number', 'version_label', 'status', 'published_at'))
  )
ORDER BY table_name, column_name;

-- 2. Aggregate data counts (core ledger + statistical snapshot across all public tables)
SELECT
  (SELECT COUNT(*) FROM public.debts) AS debts_total,
  (SELECT COUNT(*) FROM public.debts WHERE debt_type = 'cash_borrowed') AS cash_borrowed_total,
  (SELECT COUNT(*) FROM public.debts WHERE debt_type = 'money_lent') AS money_lent_total,
  (SELECT COUNT(*) FROM public.debts WHERE debt_type = 'item_debt') AS item_debt_total,
  (SELECT COUNT(*) FROM public.debts WHERE debt_type = 'credit_purchase') AS credit_purchase_total,
  (SELECT COUNT(*) FROM public.debt_repayments) AS repayments_total,
  (SELECT COUNT(*) FROM public.expenses WHERE debt_repayment_id IS NOT NULL) AS debt_linked_expenses,
  (SELECT COUNT(*) FROM public.expenses WHERE debt_origin_id IS NOT NULL) AS debt_origin_expenses,
  (SELECT COUNT(*) FROM public.incomes WHERE debt_repayment_id IS NOT NULL) AS debt_linked_incomes,
  (SELECT COUNT(*) FROM public.incomes WHERE debt_origin_id IS NOT NULL) AS debt_origin_incomes;

SELECT relname AS table_name, n_live_tup AS estimated_rows
FROM pg_stat_user_tables
WHERE schemaname = 'public'
ORDER BY relname;

-- 3. RPC & trigger function signature, overload count, search_path & privilege verification
SELECT
  p.proname AS function_name,
  COUNT(*) OVER (PARTITION BY p.proname) AS overload_count,
  pg_get_function_identity_arguments(p.oid) AS arguments,
  p.prosecdef AS security_definer,
  p.proconfig AS config,
  has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'xos_create_debt_with_accounting',
    'xos_record_debt_transaction',
    'xos_delete_debt_transaction',
    'xos_delete_debt',
    'convert_note_to_expense',
    'xos_reset_user_data',
    'xos_add_monthly_suggested_expense',
    'xos_consume_ai_daily_quota',
    'xos_save_app_update',
    'xos_mark_app_updates_read',
    'xos_guard_monthly_suggestion_row',
    'xos_guard_monthly_suggestion_log_row',
    'xos_guard_monthly_prompt_state_row',
    'xos_guard_debt_update',
    'xos_guard_debt_repayment_before',
    'xos_sync_debt_to_origin_ledger',
    'xos_sync_debt_after_repayment',
    'xos_cleanup_debt_before_delete',
    'xos_cleanup_debt_after_delete',
    'xos_guard_linked_ledger_before',
    'xos_sync_debt_from_expense',
    'xos_sync_debt_from_income',
    'xos_guard_finite_numeric_amounts',
    'xos_sync_savings_balance'
  )
ORDER BY p.proname, arguments;

-- 4. RLS status check across ALL OVELIS tables
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
ORDER BY c.relname;

-- 5. Table privilege check on restricted tables (verify anon=NONE and logs have NO UPDATE/DELETE)
SELECT
  table_name,
  grantee,
  STRING_AGG(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
    'monthly_expense_suggestions',
    'monthly_expense_suggestion_logs',
    'monthly_expense_prompt_states',
    'app_updates',
    'app_update_reads',
    'app_update_publishers',
    'ai_daily_usage',
    'auth_captcha_tokens',
    'auth_rate_limits',
    'auth_security_events',
    'debts',
    'debt_repayments'
  )
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
GROUP BY table_name, grantee
ORDER BY table_name, grantee;

-- 6. Policy & Trigger verification
SELECT tablename, policyname, cmd, roles
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'debts',
    'debt_repayments',
    'monthly_expense_suggestions',
    'monthly_expense_suggestion_logs',
    'monthly_expense_prompt_states',
    'app_updates',
    'app_update_reads',
    'ai_daily_usage'
  )
ORDER BY tablename, policyname;

SELECT event_object_table AS table_name, trigger_name, action_timing, event_manipulation
FROM information_schema.triggers
WHERE trigger_schema = 'public'
  AND event_object_table IN (
    'debts',
    'debt_repayments',
    'expenses',
    'incomes',
    'savings_transactions',
    'monthly_expense_suggestions',
    'monthly_expense_suggestion_logs',
    'monthly_expense_prompt_states'
  )
ORDER BY event_object_table, trigger_name;

-- 7. Origin constraint, deferrable FK & unique / partial unique index verification
SELECT
  conrelid::regclass AS table_name,
  conname,
  contype,
  condeferrable,
  condeferred,
  pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid IN (
  'public.debts'::regclass,
  'public.debt_repayments'::regclass,
  'public.expenses'::regclass,
  'public.incomes'::regclass
)
  AND conname IN (
    'chk_debts_debt_type',
    'chk_debts_origin_links_exclusive',
    'fk_debts_origin_expense',
    'fk_debts_origin_income',
    'fk_expenses_debt_origin',
    'fk_incomes_debt_origin',
    'fk_expenses_debt_repayment',
    'fk_incomes_debt_repayment',
    'fk_debt_repayments_linked_expense',
    'fk_debt_repayments_linked_income'
  )
ORDER BY conrelid::regclass::text, conname;

SELECT schemaname, tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN (
    'idx_debts_origin_income_unique',
    'idx_debts_origin_expense_unique',
    'idx_debts_idempotency',
    'idx_expenses_debt_origin_unique',
    'idx_incomes_debt_origin_unique',
    'idx_expenses_debt_repayment_unique',
    'idx_incomes_debt_repayment_unique',
    'idx_debt_repayments_idempotency',
    'uq_monthly_suggestions_user_template_key',
    'uq_monthly_suggestion_logs_linked_expense'
  )
ORDER BY tablename, indexname;

-- 8. Post-migration accounting & link integrity checks (expect 0 counts everywhere)
SELECT
  (SELECT COUNT(*) FROM public.debts WHERE debt_type IS NULL) AS unclassified_debts,
  (SELECT COUNT(*) FROM public.debts WHERE origin_income_id IS NOT NULL AND debt_type <> 'cash_borrowed') AS invalid_origin_incomes,
  (SELECT COUNT(*) FROM public.debts WHERE origin_expense_id IS NOT NULL AND debt_type NOT IN ('money_lent', 'credit_purchase')) AS invalid_origin_expenses,
  (SELECT COUNT(*) FROM public.debts WHERE debt_type = 'item_debt' AND (origin_income_id IS NOT NULL OR origin_expense_id IS NOT NULL)) AS invalid_item_debt_links,
  (SELECT COUNT(*) FROM public.expenses e LEFT JOIN public.debts d ON d.id = e.debt_origin_id WHERE e.debt_origin_id IS NOT NULL AND d.id IS NULL) AS orphaned_origin_expenses,
  (SELECT COUNT(*) FROM public.incomes i LEFT JOIN public.debts d ON d.id = i.debt_origin_id WHERE i.debt_origin_id IS NOT NULL AND d.id IS NULL) AS orphaned_origin_incomes;

DO $$
DECLARE
  v_bad_logs BIGINT := 0;
BEGIN
  IF pg_catalog.to_regclass('public.monthly_expense_suggestion_logs') IS NOT NULL THEN
    EXECUTE 'SELECT COUNT(*) FROM public.monthly_expense_suggestion_logs WHERE to_char(expense_date, ''YYYY-MM'') <> target_month OR status <> ''added'' OR expense_amount <= 0'
    INTO v_bad_logs;
    IF v_bad_logs > 0 THEN
      RAISE EXCEPTION 'Found % invalid monthly_expense_suggestion_logs row(s).', v_bad_logs;
    END IF;
  END IF;
END $$;
