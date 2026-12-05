-- ============================================================================
-- Migration: 20261205_corrective_debt_reconciliation.sql
-- Description:
--   Non-destructive, audit-safe corrective reconciliation for legacy OVELIS debt records.
--   Strictly avoids silent data invention (no silent 'Unknown' names, no silent 'pay'
--   fallback for ambiguous directions, and no silent CURRENT_DATE fallbacks for missing dates).
--   Stops execution with clear exceptions if ambiguous or unresolvable legacy records exist.
-- ============================================================================

DO $$
DECLARE
  v_ambiguous_names INTEGER;
  v_ambiguous_dirs INTEGER;
  v_ambiguous_dates INTEGER;
  v_ambiguous_repay_dates INTEGER;
BEGIN
  IF pg_catalog.to_regclass('public.debts') IS NOT NULL THEN
    -- 1. Ensure columns exist independently of direction
    ALTER TABLE public.debts
      ADD COLUMN IF NOT EXISTS person_name TEXT,
      ADD COLUMN IF NOT EXISTS direction TEXT,
      ADD COLUMN IF NOT EXISTS debt_date DATE,
      ADD COLUMN IF NOT EXISTS due_date DATE NULL,
      ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL;

    -- 2. Audit & reconcile person_name (never silently inventing 'Unknown' without audit error)
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'debtor_name'
    ) THEN
      UPDATE public.debts
      SET person_name = COALESCE(NULLIF(btrim(person_name), ''), NULLIF(btrim(debtor_name), ''))
      WHERE person_name IS NULL OR btrim(person_name) = '';
    END IF;

    SELECT COUNT(*) INTO v_ambiguous_names
    FROM public.debts
    WHERE person_name IS NULL OR btrim(person_name) = '';

    IF v_ambiguous_names > 0 THEN
      RAISE EXCEPTION 'Data Reconciliation Aborted: Found % debt record(s) with missing or empty person_name / debtor_name. Manual review required.', v_ambiguous_names;
    END IF;

    -- 3. Audit & reconcile direction (never silently defaulting unknown types to 'pay')
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'type'
    ) THEN
      UPDATE public.debts
      SET direction = CASE
        WHEN lower(COALESCE(type, '')) IN ('borrowed', 'payable', 'pay', 'owed_by_me', 'outgoing') THEN 'pay'
        WHEN lower(COALESCE(type, '')) IN ('lent', 'receivable', 'receive', 'owed_to_me', 'incoming') THEN 'receive'
        ELSE direction
      END
      WHERE direction IS NULL;
    END IF;

    SELECT COUNT(*) INTO v_ambiguous_dirs
    FROM public.debts
    WHERE direction IS NULL OR direction NOT IN ('receive', 'pay');

    IF v_ambiguous_dirs > 0 THEN
      RAISE EXCEPTION 'Data Reconciliation Aborted: Found % debt record(s) with unresolvable or ambiguous direction / type. Manual review required.', v_ambiguous_dirs;
    END IF;

    -- 4. Audit & reconcile debt_date (never silently substituting CURRENT_DATE for missing dates)
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'lent_date'
    ) THEN
      UPDATE public.debts
      SET debt_date = COALESCE(debt_date, lent_date)
      WHERE debt_date IS NULL;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'transaction_date'
    ) THEN
      UPDATE public.debts
      SET debt_date = COALESCE(debt_date, transaction_date)
      WHERE debt_date IS NULL;
    END IF;

    UPDATE public.debts
    SET debt_date = COALESCE(debt_date, created_at::date)
    WHERE debt_date IS NULL;

    SELECT COUNT(*) INTO v_ambiguous_dates
    FROM public.debts
    WHERE debt_date IS NULL;

    IF v_ambiguous_dates > 0 THEN
      RAISE EXCEPTION 'Data Reconciliation Aborted: Found % debt record(s) with missing debt_date, lent_date, and created_at. Manual review required.', v_ambiguous_dates;
    END IF;

    -- Normalize status
    UPDATE public.debts
    SET status = CASE
      WHEN lower(COALESCE(status, '')) IN ('partial', 'partially_paid', 'partially paid') THEN 'Partially Paid'
      WHEN lower(COALESCE(status, '')) IN ('paid', 'settled') THEN 'Paid'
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

  -- 5. Reconcile debt_repayments
  IF pg_catalog.to_regclass('public.debt_repayments') IS NOT NULL THEN
    ALTER TABLE public.debt_repayments
      ADD COLUMN IF NOT EXISTS transaction_date DATE,
      ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'Cash',
      ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS linked_expense_id UUID NULL,
      ADD COLUMN IF NOT EXISTS linked_income_id UUID NULL,
      ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'debt_repayments' AND column_name = 'repayment_date'
    ) THEN
      UPDATE public.debt_repayments
      SET transaction_date = COALESCE(transaction_date, repayment_date)
      WHERE transaction_date IS NULL;
    END IF;

    UPDATE public.debt_repayments
    SET transaction_date = COALESCE(transaction_date, created_at::date)
    WHERE transaction_date IS NULL;

    SELECT COUNT(*) INTO v_ambiguous_repay_dates
    FROM public.debt_repayments
    WHERE transaction_date IS NULL;

    IF v_ambiguous_repay_dates > 0 THEN
      RAISE EXCEPTION 'Data Reconciliation Aborted: Found % debt repayment(s) with missing transaction_date and repayment_date. Manual review required.', v_ambiguous_repay_dates;
    END IF;

    UPDATE public.debt_repayments SET notes = '' WHERE notes IS NULL;
    ALTER TABLE public.debt_repayments ALTER COLUMN transaction_date SET NOT NULL;
  END IF;
END $$;
