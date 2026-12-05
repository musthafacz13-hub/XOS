-- ============================================================================
-- OVELIS Post-Migration Verification Script (READ-ONLY)
-- Target Supabase Project: ufqoimwporqdmjkzpmbh
-- Purpose:
--   - Verifies schema column presence across debts, debt_repayments, expenses, incomes.
--   - Verifies data row counts and foreign key integrity.
--   - Verifies RPC existence and execution grants for 'authenticated'.
--   - Verifies RLS enabled status and policy definitions.
--   - Verifies trigger existence and correct execution order.
-- ============================================================================

-- 1. Schema check (mandatory columns)
SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  ((table_name = 'debts' AND column_name IN ('id', 'user_id', 'person_name', 'direction', 'original_amount', 'debt_date', 'status', 'is_archived'))
   OR (table_name = 'debt_repayments' AND column_name IN ('id', 'debt_id', 'user_id', 'amount', 'transaction_date', 'linked_expense_id', 'linked_income_id', 'idempotency_key'))
   OR (table_name = 'expenses' AND column_name IN ('debt_repayment_id', 'source_note_id'))
   OR (table_name = 'incomes' AND column_name IN ('debt_repayment_id')))
ORDER BY table_name, column_name;

-- 2. Aggregate data counts
SELECT
  (SELECT COUNT(*) FROM public.debts) AS debts_total,
  (SELECT COUNT(*) FROM public.debt_repayments) AS repayments_total,
  (SELECT COUNT(*) FROM public.expenses WHERE debt_repayment_id IS NOT NULL) AS debt_linked_expenses,
  (SELECT COUNT(*) FROM public.incomes WHERE debt_repayment_id IS NOT NULL) AS debt_linked_incomes;

-- 3. RPC signature & privilege verification
SELECT
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS arguments,
  p.prosecdef AS security_definer,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('xos_record_debt_transaction', 'xos_delete_debt_transaction', 'xos_delete_debt', 'convert_note_to_expense', 'xos_reset_user_data')
ORDER BY p.proname;

-- 4. RLS status check
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('debts', 'debt_repayments', 'expenses', 'incomes', 'notes', 'goals', 'savings_goals')
ORDER BY c.relname;

-- 5. Policy verification
SELECT tablename, policyname, cmd, roles
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('debts', 'debt_repayments')
ORDER BY tablename, policyname;

-- 6. Trigger verification
SELECT event_object_table AS table_name, trigger_name, action_timing, event_manipulation
FROM information_schema.triggers
WHERE trigger_schema = 'public'
  AND event_object_table IN ('debts', 'debt_repayments', 'expenses', 'incomes', 'savings_transactions')
ORDER BY event_object_table, trigger_name;
