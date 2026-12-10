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
  AND (
    (table_name = 'debts' AND column_name IN ('id', 'user_id', 'person_name', 'direction', 'debt_type', 'item_title', 'expense_category', 'origin_income_id', 'origin_expense_id', 'original_amount', 'debt_date', 'status', 'is_archived', 'idempotency_key', 'updated_at'))
    OR (table_name = 'debt_repayments' AND column_name IN ('id', 'debt_id', 'user_id', 'amount', 'transaction_date', 'linked_expense_id', 'linked_income_id', 'idempotency_key', 'updated_at'))
    OR (table_name = 'expenses' AND column_name IN ('debt_repayment_id', 'debt_origin_id', 'source_note_id'))
    OR (table_name = 'incomes' AND column_name IN ('debt_repayment_id', 'debt_origin_id'))
  )
ORDER BY table_name, column_name;

-- 2. Aggregate data counts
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

-- 3. RPC signature, overload count, config & privilege verification
SELECT
  p.proname AS function_name,
  COUNT(*) OVER (PARTITION BY p.proname) AS overload_count,
  pg_get_function_identity_arguments(p.oid) AS arguments,
  p.prosecdef AS security_definer,
  p.proconfig AS config,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec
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
    'xos_guard_debt_update',
    'xos_guard_debt_repayment_before',
    'xos_sync_debt_to_origin_ledger',
    'xos_sync_debt_after_repayment',
    'xos_cleanup_debt_before_delete',
    'xos_cleanup_debt_after_delete',
    'xos_guard_linked_ledger_before',
    'xos_sync_debt_from_expense',
    'xos_sync_debt_from_income'
  )
ORDER BY p.proname, arguments;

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

-- 7. Origin constraint, deferrable FK & partial unique index verification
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
    'idx_debt_repayments_idempotency'
  )
ORDER BY indexname;

-- 8. Post-migration accounting & link integrity checks (expect 0 rows / all 0 counts)
SELECT
  (SELECT COUNT(*) FROM public.debts WHERE debt_type IS NULL) AS unclassified_debts,
  (SELECT COUNT(*) FROM public.debts WHERE origin_income_id IS NOT NULL AND debt_type <> 'cash_borrowed') AS invalid_origin_incomes,
  (SELECT COUNT(*) FROM public.debts WHERE origin_expense_id IS NOT NULL AND debt_type NOT IN ('money_lent', 'credit_purchase')) AS invalid_origin_expenses,
  (SELECT COUNT(*) FROM public.debts WHERE debt_type = 'item_debt' AND (origin_income_id IS NOT NULL OR origin_expense_id IS NOT NULL)) AS invalid_item_debt_links,
  (SELECT COUNT(*) FROM public.expenses e LEFT JOIN public.debts d ON d.id = e.debt_origin_id WHERE e.debt_origin_id IS NOT NULL AND d.id IS NULL) AS orphaned_origin_expenses,
  (SELECT COUNT(*) FROM public.incomes i LEFT JOIN public.debts d ON d.id = i.debt_origin_id WHERE i.debt_origin_id IS NOT NULL AND d.id IS NULL) AS orphaned_origin_incomes;
