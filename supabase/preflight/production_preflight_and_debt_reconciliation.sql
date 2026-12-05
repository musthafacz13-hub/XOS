-- ============================================================================
-- OVELIS Production Pre-Flight Inspection & Safe Debt Reconciliation Script
-- Target Supabase Project: ufqoimwporqdmjkzpmbh
--
-- SAFETY NOTICE:
--   - SECTION A is 100% READ-ONLY. Run all Section A queries first in the
--     Supabase SQL Editor to inspect the live 23 public tables, migration
--     ledger, RLS policies, triggers, functions, and any legacy data anomalies.
--   - DO NOT run supabase/migrations/20261202_remove_debt_upgrade_notes_planner.sql
--     blindly on production: it drops public.debt_repayments & public.debts
--     (converting legacy debts into notes) and downgrades xos_reset_user_data()
--     to RETURNS void.
--   - SECTION B is a non-destructive, idempotent upgrade helper ONLY needed if
--     Section A confirms an unretired legacy public.debts table without column
--     "direction". It preserves every real debt and repayment record cleanly so
--     20261204_restore_debt_module.sql and 20261205_production_backend_hardening.sql
--     can then be applied without errors or data loss.
-- ============================================================================

-- ============================================================================
-- SECTION A: READ-ONLY PRODUCTION SCHEMA & DATA HEALTH INSPECTION
-- ============================================================================

-- A1. List all public tables + approximate row counts
SELECT
  schemaname,
  relname AS table_name,
  n_live_tup AS estimated_rows
FROM pg_stat_user_tables
WHERE schemaname = 'public'
ORDER BY relname;

-- A2. Inspect applied Supabase migration ledger
SELECT version, name
FROM supabase_migrations.schema_migrations
ORDER BY version ASC;

-- A3. Inspect live columns across core tables (including legacy debts check)
SELECT
  table_name,
  ordinal_position,
  column_name,
  data_type,
  is_nullable,
  column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN (
    'profiles', 'user_settings', 'salary_configs', 'expenses', 'incomes',
    'attendance_records', 'salary_payouts', 'goals', 'savings_goals',
    'savings_transactions', 'notes', 'debts', 'debt_repayments',
    'ai_conversations', 'ai_messages'
  )
ORDER BY table_name, ordinal_position;

-- A4. Verify RLS enabled status & policies on ALL public tables
SELECT
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS force_rls
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY c.relname;

SELECT
  schemaname,
  tablename,
  policyname,
  cmd,
  roles,
  qual,
  with_check
FROM pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, policyname;

-- A5. Inspect public functions, SECURITY DEFINER, search_path, and PUBLIC/anon grants
SELECT
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS args,
  p.prosecdef AS security_definer,
  p.proconfig AS config,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
  has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
ORDER BY p.proname;

-- A6. Inspect triggers on public tables
SELECT
  event_object_table AS table_name,
  trigger_name,
  action_timing,
  event_manipulation,
  action_statement
FROM information_schema.triggers
WHERE trigger_schema = 'public'
ORDER BY event_object_table, trigger_name;

-- A7. Non-destructive integrity & dirty-data health checks
-- (Run individually; wraps optional table checks safely if legacy/admin tables vary)
SELECT
  (SELECT COUNT(*) FROM public.expenses WHERE amount IS NULL OR amount::text IN ('NaN', 'Infinity', '-Infinity') OR amount <= 0) AS invalid_expenses,
  (SELECT COUNT(*) FROM public.incomes WHERE amount IS NULL OR amount::text IN ('NaN', 'Infinity', '-Infinity') OR amount <= 0) AS invalid_incomes,
  (SELECT COUNT(*) FROM public.savings_transactions WHERE amount IS NULL OR amount::text IN ('NaN', 'Infinity', '-Infinity') OR amount <= 0) AS invalid_savings_tx,
  (SELECT COUNT(*) FROM public.savings_goals sg WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = sg.user_id)) AS orphan_savings_goals,
  (SELECT COUNT(*) FROM public.expenses e WHERE e.user_id IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = e.user_id)) AS orphan_expenses;

-- A8. Inspect legacy public.debts & public.debt_repayments status BEFORE any migration
SELECT
  COUNT(*) AS debt_count,
  COUNT(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'direction'
  )) AS has_direction_col
FROM public.debts;

-- ============================================================================
-- SECTION B: SAFE LEGACY DEBT SCHEMA RECONCILIATION (ONLY RUN AFTER SECTION A)
-- ============================================================================
-- Execute this block inside ONE transaction ONLY if Section A confirms:
--   - public.debts exists WITHOUT column "direction", AND
--   - you want to upgrade legacy debt rows into the 20261204 schema cleanly
--     with ZERO data loss (never auto-creating expenses or incomes).
--
-- If you review Section A and prefer first taking an archive copy, uncomment:
--   CREATE TABLE IF NOT EXISTS public._backup_legacy_debts_20261205 AS TABLE public.debts;
--   CREATE TABLE IF NOT EXISTS public._backup_legacy_debt_repayments_20261205 AS TABLE public.debt_repayments;

/*
BEGIN;

-- 1. Upgrade public.notes planner columns safely if 20261202_remove_debt_upgrade_notes_planner was skipped
ALTER TABLE public.notes
  ADD COLUMN IF NOT EXISTS category TEXT NULL,
  ADD COLUMN IF NOT EXISTS planned_year INTEGER NULL,
  ADD COLUMN IF NOT EXISTS planned_month INTEGER NULL,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS linked_expense_id UUID NULL,
  ADD COLUMN IF NOT EXISTS converted_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS migrated_from_debt_id UUID NULL;

-- 2. Add expenses.source_note_id safely without modifying existing expenses
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS source_note_id UUID NULL REFERENCES public.notes(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_source_note_unique
  ON public.expenses(source_note_id)
  WHERE source_note_id IS NOT NULL;

-- 3. In-place non-destructive upgrade of legacy public.debts -> 20261204 schema
DO $$
DECLARE
  v_has_direction BOOLEAN;
  v_has_type BOOLEAN;
  v_has_debtor_name BOOLEAN;
  v_has_lent_date BOOLEAN;
  v_has_transaction_date BOOLEAN;
BEGIN
  IF pg_catalog.to_regclass('public.debts') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'direction'
    ) INTO v_has_direction;

    IF NOT v_has_direction THEN
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'type') INTO v_has_type;
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'debtor_name') INTO v_has_debtor_name;
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'lent_date') INTO v_has_lent_date;
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'transaction_date') INTO v_has_transaction_date;

      ALTER TABLE public.debts
        ADD COLUMN IF NOT EXISTS person_name TEXT,
        ADD COLUMN IF NOT EXISTS direction TEXT,
        ADD COLUMN IF NOT EXISTS debt_date DATE,
        ADD COLUMN IF NOT EXISTS due_date DATE NULL,
        ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL;

      IF v_has_debtor_name THEN
        EXECUTE 'UPDATE public.debts SET person_name = COALESCE(NULLIF(btrim(person_name), ''''), NULLIF(btrim(debtor_name), ''''), ''Unknown'') WHERE person_name IS NULL OR btrim(person_name) = ''''';
      ELSE
        EXECUTE 'UPDATE public.debts SET person_name = COALESCE(NULLIF(btrim(person_name), ''''), ''Unknown'') WHERE person_name IS NULL OR btrim(person_name) = ''''';
      END IF;

      IF v_has_type THEN
        EXECUTE $q$
          UPDATE public.debts
          SET direction = CASE
            WHEN lower(COALESCE(type, '')) IN ('borrowed', 'payable', 'pay', 'owed_by_me') THEN 'pay'
            ELSE 'receive'
          END
          WHERE direction IS NULL
        $q$;
      ELSE
        EXECUTE 'UPDATE public.debts SET direction = ''pay'' WHERE direction IS NULL';
      END IF;

      IF v_has_lent_date THEN
        EXECUTE 'UPDATE public.debts SET debt_date = COALESCE(debt_date, lent_date, created_at::date, CURRENT_DATE) WHERE debt_date IS NULL';
      ELSIF v_has_transaction_date THEN
        EXECUTE 'UPDATE public.debts SET debt_date = COALESCE(debt_date, transaction_date, created_at::date, CURRENT_DATE) WHERE debt_date IS NULL';
      ELSE
        EXECUTE 'UPDATE public.debts SET debt_date = COALESCE(debt_date, created_at::date, CURRENT_DATE) WHERE debt_date IS NULL';
      END IF;

      UPDATE public.debts
      SET status = CASE
        WHEN lower(COALESCE(status, '')) = 'partial' THEN 'Partially Paid'
        WHEN status IN ('Pending', 'Partially Paid', 'Paid') THEN status
        ELSE 'Pending'
      END;

      ALTER TABLE public.debts
        ALTER COLUMN person_name SET NOT NULL,
        ALTER COLUMN direction SET NOT NULL,
        ALTER COLUMN debt_date SET NOT NULL,
        ALTER COLUMN notes SET DEFAULT '';

      UPDATE public.debts SET notes = '' WHERE notes IS NULL;
      ALTER TABLE public.debts ALTER COLUMN notes SET NOT NULL;
    END IF;
  END IF;

  -- Upgrade legacy public.debt_repayments columns in-place if present
  IF pg_catalog.to_regclass('public.debt_repayments') IS NOT NULL THEN
    ALTER TABLE public.debt_repayments
      ADD COLUMN IF NOT EXISTS transaction_date DATE,
      ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'Cash',
      ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS linked_expense_id UUID NULL,
      ADD COLUMN IF NOT EXISTS linked_income_id UUID NULL,
      ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'debt_repayments' AND column_name = 'repayment_date') THEN
      EXECUTE 'UPDATE public.debt_repayments SET transaction_date = COALESCE(transaction_date, repayment_date, created_at::date, CURRENT_DATE) WHERE transaction_date IS NULL';
    ELSE
      EXECUTE 'UPDATE public.debt_repayments SET transaction_date = COALESCE(transaction_date, created_at::date, CURRENT_DATE) WHERE transaction_date IS NULL';
    END IF;

    UPDATE public.debt_repayments SET notes = '' WHERE notes IS NULL;
    ALTER TABLE public.debt_repayments ALTER COLUMN transaction_date SET NOT NULL;
  END IF;
END $$;

COMMIT;
*/
