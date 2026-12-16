-- ============================================================================
-- OVELIS Complete Backend Pre-Flight Inspection Script (READ-ONLY)
-- Target Supabase Project: ufqoimwporqdmjkzpmbh
-- Purpose:
--   - Audits all public tables, estimated row counts, and applied migrations.
--   - Audits RLS enabled status, policies, and unoptimized initplan patterns.
--   - Audits all SECURITY DEFINER / SECURITY INVOKER functions, search_path,
--     overload counts, and anon/PUBLIC/authenticated execute grants.
--   - Audits all triggers, constraints, and indexes across core, debt, notes,
--     AI quota/chat, app updates, auth security, and monthly suggestions.
--   - Identifies ambiguous legacy debt records, duplicate repayments, or
--     invalid balances prior to migration.
--   - PERFORMS ZERO WRITES (100% Read-only diagnostic script).
-- ============================================================================

-- 1. All public tables & estimated row counts
SELECT
  schemaname,
  relname AS table_name,
  n_live_tup AS estimated_row_count
FROM pg_stat_user_tables
WHERE schemaname = 'public'
ORDER BY relname;

-- 2. Applied Supabase migration ledger
SELECT version, name
FROM supabase_migrations.schema_migrations
ORDER BY version ASC;

-- 3. Schema columns across ALL OVELIS tables present in public schema
SELECT table_name, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN (
    'profiles', 'user_settings', 'salary_configs', 'expenses', 'incomes',
    'attendance_records', 'salary_payouts', 'goals', 'savings_goals',
    'savings_transactions', 'notes', 'debts', 'debt_repayments',
    'ai_conversations', 'ai_messages', 'ai_daily_usage',
    'app_updates', 'app_update_reads', 'app_update_publishers',
    'auth_captcha_tokens', 'auth_rate_limits', 'auth_security_events',
    'monthly_expense_suggestions', 'monthly_expense_suggestion_logs',
    'monthly_expense_prompt_states'
  )
ORDER BY table_name, ordinal_position;

-- 4. Identify ambiguous legacy debts (missing person_name / debtor_name safely across schemas)
SELECT d.id, d.user_id, d.created_at, 'Missing person_name / debtor_name' AS issue
FROM public.debts d
WHERE btrim(COALESCE(to_jsonb(d)->>'person_name', to_jsonb(d)->>'debtor_name', '')) = '';

-- 5. Identify ambiguous legacy debts (unresolvable direction / type safely across schemas)
SELECT d.id, d.user_id, d.created_at, 'Ambiguous direction / type' AS issue
FROM public.debts d
WHERE COALESCE(to_jsonb(d)->>'direction', '') NOT IN ('receive', 'pay')
  AND lower(COALESCE(to_jsonb(d)->>'type', '')) NOT IN (
    'borrowed', 'payable', 'pay', 'owed_by_me', 'outgoing',
    'lent', 'receivable', 'receive', 'owed_to_me', 'incoming'
  );

-- 6. Identify ambiguous legacy debts (missing dates safely across schemas)
SELECT d.id, d.user_id, d.created_at, 'Missing debt_date / lent_date / transaction_date' AS issue
FROM public.debts d
WHERE NULLIF(COALESCE(
  to_jsonb(d)->>'debt_date',
  to_jsonb(d)->>'lent_date',
  to_jsonb(d)->>'transaction_date',
  ''
), '') IS NULL;

-- 7. Detect duplicate linked repayment records
SELECT user_id, debt_id, idempotency_key, COUNT(*) AS duplicate_count
FROM public.debt_repayments
WHERE idempotency_key IS NOT NULL
GROUP BY user_id, debt_id, idempotency_key
HAVING COUNT(*) > 1;

-- 8. Detect invalid debt balances (total paid > original amount)
SELECT
  d.id,
  COALESCE(to_jsonb(d)->>'person_name', to_jsonb(d)->>'debtor_name') AS person_name,
  d.original_amount,
  COALESCE(SUM(r.amount), 0.00) AS total_paid
FROM public.debts d
LEFT JOIN public.debt_repayments r ON r.debt_id = d.id
GROUP BY d.id, d.original_amount
HAVING COALESCE(SUM(r.amount), 0.00) > d.original_amount;

-- 9. RLS enabled audit across ALL public base tables (expect relrowsecurity = true on all)
SELECT
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS force_rls
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
ORDER BY c.relname;

-- 10. Audit ALL RLS policies and flag policies calling bare auth.uid() without SELECT initplan wrapper
SELECT
  tablename,
  policyname,
  cmd,
  roles,
  qual,
  with_check,
  (
    (COALESCE(qual, '') ~ '\mauth\.uid\(\)' AND COALESCE(qual, '') !~* '\(\s*select\s+auth\.uid\(\)\s*\)')
    OR (COALESCE(with_check, '') ~ '\mauth\.uid\(\)' AND COALESCE(with_check, '') !~* '\(\s*select\s+auth\.uid\(\)\s*\)')
  ) AS needs_initplan_optimization
FROM pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, policyname;

-- 11. Audit ALL public table grants (flag unintended anon or PUBLIC privileges)
SELECT
  table_name,
  grantee,
  STRING_AGG(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
GROUP BY table_name, grantee
ORDER BY table_name, grantee;

-- 12. Audit ALL constraints & triggers across ALL public tables
SELECT tc.table_name, tc.constraint_name, tc.constraint_type
FROM information_schema.table_constraints tc
WHERE tc.table_schema = 'public'
ORDER BY tc.table_name, tc.constraint_type, tc.constraint_name;

SELECT event_object_table AS table_name, trigger_name, action_timing, event_manipulation
FROM information_schema.triggers
WHERE trigger_schema = 'public'
ORDER BY event_object_table, trigger_name;

-- 13. Audit ALL public functions, SECURITY DEFINER, search_path, overload counts & privileges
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
ORDER BY p.proname, arguments;

-- 14. Prerequisite readiness check before applying 20261208/20261215/20261216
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
  ('debt_repayments', 'updated_at'),
  ('expenses', 'id'),
  ('expenses', 'user_id'),
  ('expenses', 'title'),
  ('expenses', 'amount'),
  ('expenses', 'category'),
  ('expenses', 'payment_method')
) AS req(tbl, col)
ORDER BY req.tbl, req.col;
