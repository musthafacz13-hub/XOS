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

-- 1. Table row counts
SELECT
  schemaname,
  relname AS table_name,
  n_live_tup AS estimated_row_count
FROM pg_stat_user_tables
WHERE schemaname = 'public'
ORDER BY relname;

-- 2. Identify ambiguous legacy debts (missing person name)
SELECT id, user_id, created_at, 'Missing person_name / debtor_name' AS issue
FROM public.debts
WHERE (person_name IS NULL OR btrim(person_name) = '')
  AND (NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'debtor_name')
       OR debtor_name IS NULL OR btrim(debtor_name) = '');

-- 3. Identify ambiguous legacy debts (unresolvable direction / type)
SELECT id, user_id, created_at, 'Ambiguous direction / type' AS issue
FROM public.debts
WHERE direction IS NULL
  AND (NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'type')
       OR lower(COALESCE(type, '')) NOT IN ('borrowed', 'payable', 'pay', 'owed_by_me', 'outgoing', 'lent', 'receivable', 'receive', 'owed_to_me', 'incoming'));

-- 4. Identify ambiguous legacy debts (missing dates)
SELECT id, user_id, created_at, 'Missing debt_date / lent_date' AS issue
FROM public.debts
WHERE debt_date IS NULL
  AND (NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'lent_date') OR lent_date IS NULL)
  AND (NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'transaction_date') OR transaction_date IS NULL);

-- 5. Detect duplicate linked repayment records
SELECT debt_id, idempotency_key, COUNT(*) AS duplicate_count
FROM public.debt_repayments
WHERE idempotency_key IS NOT NULL
GROUP BY user_id, debt_id, idempotency_key
HAVING COUNT(*) > 1;

-- 6. Detect invalid debt balances (total paid > original amount)
SELECT
  d.id,
  d.person_name,
  d.original_amount,
  COALESCE(SUM(r.amount), 0.00) AS total_paid
FROM public.debts d
LEFT JOIN public.debt_repayments r ON r.debt_id = d.id
GROUP BY d.id, d.person_name, d.original_amount
HAVING COALESCE(SUM(r.amount), 0.00) > d.original_amount;

-- 7. Report existing constraints
SELECT tc.table_name, tc.constraint_name, tc.constraint_type
FROM information_schema.table_constraints tc
WHERE tc.table_schema = 'public'
ORDER BY tc.table_name, tc.constraint_type;

-- 8. Report existing triggers
SELECT event_object_table AS table_name, trigger_name, action_timing, event_manipulation
FROM information_schema.triggers
WHERE trigger_schema = 'public'
ORDER BY event_object_table, trigger_name;

-- 9. Report existing RLS policies
SELECT tablename, policyname, cmd, roles, qual
FROM pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, policyname;
