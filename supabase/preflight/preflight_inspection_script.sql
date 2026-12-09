-- ============================================================================
-- OVELIS Pre-Flight Inspection Script (READ-ONLY)
-- Target Supabase Project: ufqoimwporqdmjkzpmbh
-- Purpose:
--   - Reports current table row counts.
--   - Identifies ambiguous legacy debt records (missing names, unresolvable directions, missing dates).
--   - Detects duplicate linked repayment records.
--   - Detects invalid debt balances (total paid > original amount).
--   - Reports existing constraints, indexes, triggers, and RLS policies.
--   - PERFORMS ZERO WRITES (Read-only diagnostic query).
-- ============================================================================

-- 1. Table row counts & applied migrations
SELECT
  schemaname,
  relname AS table_name,
  n_live_tup AS estimated_row_count
FROM pg_stat_user_tables
WHERE schemaname = 'public'
ORDER BY relname;

SELECT version, name
FROM supabase_migrations.schema_migrations
ORDER BY version ASC;

SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('debts', 'debt_repayments', 'expenses', 'incomes')
ORDER BY table_name, ordinal_position;

-- 2. Identify ambiguous legacy debts (missing person_name / debtor_name safely across schemas)
SELECT d.id, d.user_id, d.created_at, 'Missing person_name / debtor_name' AS issue
FROM public.debts d
WHERE btrim(COALESCE(to_jsonb(d)->>'person_name', to_jsonb(d)->>'debtor_name', '')) = '';

-- 3. Identify ambiguous legacy debts (unresolvable direction / type safely across schemas)
SELECT d.id, d.user_id, d.created_at, 'Ambiguous direction / type' AS issue
FROM public.debts d
WHERE COALESCE(to_jsonb(d)->>'direction', '') NOT IN ('receive', 'pay')
  AND lower(COALESCE(to_jsonb(d)->>'type', '')) NOT IN (
    'borrowed', 'payable', 'pay', 'owed_by_me', 'outgoing',
    'lent', 'receivable', 'receive', 'owed_to_me', 'incoming'
  );

-- 4. Identify ambiguous legacy debts (missing dates safely across schemas)
SELECT d.id, d.user_id, d.created_at, 'Missing debt_date / lent_date / transaction_date' AS issue
FROM public.debts d
WHERE NULLIF(COALESCE(
  to_jsonb(d)->>'debt_date',
  to_jsonb(d)->>'lent_date',
  to_jsonb(d)->>'transaction_date',
  ''
), '') IS NULL;

-- 5. Detect duplicate linked repayment records
SELECT user_id, debt_id, idempotency_key, COUNT(*) AS duplicate_count
FROM public.debt_repayments
WHERE idempotency_key IS NOT NULL
GROUP BY user_id, debt_id, idempotency_key
HAVING COUNT(*) > 1;

-- 6. Detect invalid debt balances (total paid > original amount)
SELECT
  d.id,
  COALESCE(to_jsonb(d)->>'person_name', to_jsonb(d)->>'debtor_name') AS person_name,
  d.original_amount,
  COALESCE(SUM(r.amount), 0.00) AS total_paid
FROM public.debts d
LEFT JOIN public.debt_repayments r ON r.debt_id = d.id
GROUP BY d.id, d.original_amount
HAVING COALESCE(SUM(r.amount), 0.00) > d.original_amount;

-- 7. Report existing constraints
SELECT tc.table_name, tc.constraint_name, tc.constraint_type
FROM information_schema.table_constraints tc
WHERE tc.table_schema = 'public'
  AND tc.table_name IN ('debts', 'debt_repayments', 'expenses', 'incomes')
ORDER BY tc.table_name, tc.constraint_type, tc.constraint_name;

-- 8. Report existing triggers
SELECT event_object_table AS table_name, trigger_name, action_timing, event_manipulation
FROM information_schema.triggers
WHERE trigger_schema = 'public'
  AND event_object_table IN ('debts', 'debt_repayments', 'expenses', 'incomes')
ORDER BY event_object_table, trigger_name;

-- 9. Report existing RLS policies
SELECT tablename, policyname, cmd, roles, qual
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('debts', 'debt_repayments', 'expenses', 'incomes')
ORDER BY tablename, policyname;

-- 10. Report existing debt & ledger RPC functions, overload counts, and privileges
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
  AND (
    p.proname LIKE '%debt%'
    OR p.proname IN ('convert_note_to_expense', 'xos_reset_user_data')
  )
ORDER BY p.proname, arguments;

-- 11. Prerequisite readiness check before applying 20261208_debt_types_accounting.sql
SELECT
  req.tbl AS table_name,
  req.col AS required_column,
  EXISTS (
    SELECT 1
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = req.tbl
      AND c.column_name = req.col
  ) AS present
FROM (VALUES
  ('debts', 'id'),
  ('debts', 'user_id'),
  ('debts', 'person_name'),
  ('debts', 'direction'),
  ('debts', 'original_amount'),
  ('debts', 'debt_date'),
  ('debts', 'status'),
  ('debts', 'is_archived'),
  ('debts', 'updated_at'),
  ('debt_repayments', 'id'),
  ('debt_repayments', 'debt_id'),
  ('debt_repayments', 'user_id'),
  ('debt_repayments', 'amount'),
  ('debt_repayments', 'transaction_date'),
  ('debt_repayments', 'updated_at')
) AS req(tbl, col)
ORDER BY req.tbl, req.col;
