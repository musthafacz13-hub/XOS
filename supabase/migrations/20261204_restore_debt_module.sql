-- ============================================================================
-- Migration: 20261204_restore_debt_module.sql
-- Description:
--   Restores a dedicated, obligation-isolated Debt Management module with
--   hardened RLS, trigger-level link integrity, concurrency row locking,
--   database-enforced idempotency, and full reset compatibility:
--   1. Creates public.debts & public.debt_repayments with finite/precision
--      checks, indexes, and idempotency unique index.
--   2. Adds nullable debt_repayment_id linking columns with partial unique
--      indexes on public.expenses and public.incomes (zero modification to
--      existing expense/income/note records).
--   3. Enforces Row Level Security on both tables:
--      - public.debts: owner-only SELECT/INSERT/UPDATE/DELETE via (select auth.uid())
--      - public.debt_repayments: owner-only SELECT via (select auth.uid()); all
--        repayment writes must go through atomic SECURITY DEFINER RPCs or
--        bidirectional ledger sync triggers so orphan repayments cannot exist.
--   4. Installs triggers preventing NaN/Infinity/overpayment, guarding
--      original_amount & direction edits, preventing manual detachment of
--      linked expenses/incomes, auto-maintaining status, cascading direct
--      debt deletes cleanly, and preventing transaction-local GUC leaks.
--   5. Adds atomic SECURITY DEFINER RPCs (SET search_path = '', REVOKE PUBLIC/anon,
--      GRANT authenticated):
--      - public.xos_record_debt_transaction
--      - public.xos_delete_debt_transaction
--      - public.xos_delete_debt
--   6. Updates public.xos_reset_user_data() to clear debt_repayments & debts
--      alongside savings_transactions (preserving app.ovelis_reset_user_data,
--      'Debt' expense category, and { success: true }).
-- ============================================================================

-- ============================================================================
-- 0. DEFENSIVE DRIFT CHECK (FAIL CLOSED IF UNRETIRED LEGACY DEBT TABLE EXISTS)
-- ============================================================================

DO $$
BEGIN
  IF pg_catalog.to_regclass('public.debts') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'debts'
         AND column_name = 'direction'
     ) THEN
    RAISE EXCEPTION 'Incompatible legacy public.debts schema detected. Apply 20261202_remove_debt_upgrade_notes_planner.sql before restoring the Debt module.';
  END IF;
END $$;

-- ============================================================================
-- 1. TABLES & INDEXES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.debts (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  person_name TEXT NOT NULL CHECK (char_length(btrim(person_name)) > 0 AND char_length(person_name) <= 160),
  direction TEXT NOT NULL CHECK (direction IN ('receive', 'pay')),
  original_amount NUMERIC(12, 2) NOT NULL CHECK (
    original_amount IS NOT NULL
    AND original_amount <> 'NaN'::numeric
    AND original_amount <> 'Infinity'::numeric
    AND original_amount <> '-Infinity'::numeric
    AND original_amount > 0
    AND original_amount <= 9999999999.99
  ),
  debt_date DATE NOT NULL,
  due_date DATE NULL,
  notes TEXT NOT NULL DEFAULT '' CHECK (char_length(notes) <= 5000),
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Partially Paid', 'Paid')),
  is_archived BOOLEAN NOT NULL DEFAULT false,
  archived_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.debt_repayments (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  debt_id UUID NOT NULL REFERENCES public.debts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  amount NUMERIC(12, 2) NOT NULL CHECK (
    amount IS NOT NULL
    AND amount <> 'NaN'::numeric
    AND amount <> 'Infinity'::numeric
    AND amount <> '-Infinity'::numeric
    AND amount > 0
    AND amount <= 9999999999.99
  ),
  transaction_date DATE NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'Cash' CHECK (char_length(btrim(payment_method)) > 0 AND char_length(payment_method) <= 60),
  notes TEXT NOT NULL DEFAULT '' CHECK (char_length(notes) <= 5000),
  linked_expense_id UUID NULL,
  linked_income_id UUID NULL,
  idempotency_key TEXT NULL CHECK (idempotency_key IS NULL OR (char_length(btrim(idempotency_key)) > 0 AND char_length(idempotency_key) <= 160)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_debts_user_dir_archived
  ON public.debts(user_id, direction, is_archived, debt_date DESC);

CREATE INDEX IF NOT EXISTS idx_debts_user_status
  ON public.debts(user_id, status);

CREATE INDEX IF NOT EXISTS idx_debt_repayments_debt_date
  ON public.debt_repayments(debt_id, transaction_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_debt_repayments_user_id
  ON public.debt_repayments(user_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_debt_repayments_idempotency
  ON public.debt_repayments(user_id, debt_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- ============================================================================
-- 2. LINKING COLUMNS ON EXPENSES & INCOMES (NON-DESTRUCTIVE)
-- ============================================================================

DO $$
BEGIN
  IF pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
    ALTER TABLE public.expenses
      ADD COLUMN IF NOT EXISTS debt_repayment_id UUID NULL
      REFERENCES public.debt_repayments(id) ON DELETE SET NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_debt_repayment_unique
      ON public.expenses(debt_repayment_id)
      WHERE debt_repayment_id IS NOT NULL;
  END IF;

  IF pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
    ALTER TABLE public.incomes
      ADD COLUMN IF NOT EXISTS debt_repayment_id UUID NULL
      REFERENCES public.debt_repayments(id) ON DELETE SET NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_incomes_debt_repayment_unique
      ON public.incomes(debt_repayment_id)
      WHERE debt_repayment_id IS NOT NULL;
  END IF;

  IF pg_catalog.to_regclass('public.expenses') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint
       WHERE conrelid = 'public.debt_repayments'::regclass
         AND conname = 'fk_debt_repayments_linked_expense'
     ) THEN
    ALTER TABLE public.debt_repayments
      ADD CONSTRAINT fk_debt_repayments_linked_expense
      FOREIGN KEY (linked_expense_id)
      REFERENCES public.expenses(id) ON DELETE SET NULL;
  END IF;

  IF pg_catalog.to_regclass('public.incomes') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint
       WHERE conrelid = 'public.debt_repayments'::regclass
         AND conname = 'fk_debt_repayments_linked_income'
     ) THEN
    ALTER TABLE public.debt_repayments
      ADD CONSTRAINT fk_debt_repayments_linked_income
      FOREIGN KEY (linked_income_id)
      REFERENCES public.incomes(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ============================================================================
-- 3. ROW LEVEL SECURITY POLICIES
-- ============================================================================

ALTER TABLE public.debts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.debt_repayments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS debts_all_own ON public.debts;
DROP POLICY IF EXISTS debts_select_own ON public.debts;
CREATE POLICY debts_select_own ON public.debts
  FOR SELECT TO authenticated
  USING (user_id = (select auth.uid()));

DROP POLICY IF EXISTS debts_insert_own ON public.debts;
CREATE POLICY debts_insert_own ON public.debts
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (select auth.uid()));

DROP POLICY IF EXISTS debts_update_own ON public.debts;
CREATE POLICY debts_update_own ON public.debts
  FOR UPDATE TO authenticated
  USING (user_id = (select auth.uid()))
  WITH CHECK (user_id = (select auth.uid()));

DROP POLICY IF EXISTS debts_delete_own ON public.debts;
CREATE POLICY debts_delete_own ON public.debts
  FOR DELETE TO authenticated
  USING (user_id = (select auth.uid()));

-- debt_repayments: SELECT-only for authenticated users.
-- All repayments/collections must be created or deleted through atomic
-- SECURITY DEFINER RPCs or bidirectional triggers so linked Expense/Income
-- invariants cannot be bypassed via direct REST writes.
DROP POLICY IF EXISTS debt_repayments_all_own ON public.debt_repayments;
DROP POLICY IF EXISTS debt_repayments_select_own ON public.debt_repayments;
CREATE POLICY debt_repayments_select_own ON public.debt_repayments
  FOR SELECT TO authenticated
  USING (user_id = (select auth.uid()));

DROP POLICY IF EXISTS debt_repayments_insert_own ON public.debt_repayments;
DROP POLICY IF EXISTS debt_repayments_update_own ON public.debt_repayments;
DROP POLICY IF EXISTS debt_repayments_delete_own ON public.debt_repayments;

-- ============================================================================
-- 4. INTEGRITY & BIDIRECTIONAL SYNC TRIGGERS
-- ============================================================================

-- 4.1 Guard debts INSERT and UPDATE (finite amounts, direction lock, status integrity)
CREATE OR REPLACE FUNCTION public.xos_guard_debt_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_total_paid NUMERIC(12, 2);
  v_has_reps BOOLEAN;
BEGIN
  IF NEW.original_amount IS NULL
     OR NEW.original_amount = 'NaN'::numeric
     OR NEW.original_amount = 'Infinity'::numeric
     OR NEW.original_amount = '-Infinity'::numeric THEN
    RAISE EXCEPTION 'Debt amount must be a valid finite number.';
  END IF;

  NEW.original_amount := ROUND(NEW.original_amount, 2);
  IF NEW.original_amount <= 0 OR NEW.original_amount > 9999999999.99 THEN
    RAISE EXCEPTION 'Debt amount must be greater than zero.';
  END IF;

  NEW.person_name := btrim(COALESCE(NEW.person_name, ''));
  IF char_length(NEW.person_name) = 0 OR char_length(NEW.person_name) > 160 THEN
    RAISE EXCEPTION 'Person or lender/borrower name is required.';
  END IF;

  NEW.notes := COALESCE(NEW.notes, '');

  IF TG_OP = 'INSERT' THEN
    NEW.status := 'Pending';
    IF NEW.is_archived THEN
      NEW.archived_at := COALESCE(NEW.archived_at, NOW());
    ELSE
      NEW.archived_at := NULL;
    END IF;
    NEW.updated_at := NOW();
    RETURN NEW;
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Cannot reassign debt ownership.';
  END IF;

  SELECT
    EXISTS (SELECT 1 FROM public.debt_repayments WHERE debt_id = NEW.id),
    COALESCE(ROUND(SUM(amount), 2), 0.00)
  INTO v_has_reps, v_total_paid
  FROM public.debt_repayments
  WHERE debt_id = NEW.id;

  IF NEW.direction IS DISTINCT FROM OLD.direction AND v_has_reps THEN
    RAISE EXCEPTION 'Cannot change debt direction after repayments or collections exist.';
  END IF;

  IF NEW.original_amount < v_total_paid THEN
    RAISE EXCEPTION 'Original debt amount cannot be less than total paid/received amount (%).', v_total_paid;
  END IF;

  IF v_total_paid >= NEW.original_amount THEN
    NEW.status := 'Paid';
  ELSIF v_total_paid > 0 THEN
    NEW.status := 'Partially Paid';
  ELSE
    NEW.status := 'Pending';
  END IF;

  IF NEW.is_archived THEN
    IF NEW.archived_at IS NULL THEN
      NEW.archived_at := NOW();
    END IF;
  ELSE
    NEW.archived_at := NULL;
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_xos_guard_debt_update ON public.debts;
CREATE TRIGGER trg_xos_guard_debt_update
  BEFORE INSERT OR UPDATE ON public.debts
  FOR EACH ROW EXECUTE FUNCTION public.xos_guard_debt_update();

-- 4.2 Guard direct DELETE on public.debts so linked expenses/incomes are never orphaned
CREATE OR REPLACE FUNCTION public.xos_cleanup_debt_before_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_reset TEXT;
  v_is_sync TEXT;
  v_prev_sync TEXT;
BEGIN
  v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  v_is_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);

  IF v_is_reset = 'true' OR v_is_sync = 'true' THEN
    RETURN OLD;
  END IF;

  v_prev_sync := v_is_sync;
  BEGIN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);

    IF pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
      DELETE FROM public.expenses
      WHERE user_id = OLD.user_id
        AND (
          debt_repayment_id IN (SELECT id FROM public.debt_repayments WHERE debt_id = OLD.id AND user_id = OLD.user_id)
          OR id IN (SELECT linked_expense_id FROM public.debt_repayments WHERE debt_id = OLD.id AND user_id = OLD.user_id AND linked_expense_id IS NOT NULL)
        );
    END IF;

    IF pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
      DELETE FROM public.incomes
      WHERE user_id = OLD.user_id
        AND (
          debt_repayment_id IN (SELECT id FROM public.debt_repayments WHERE debt_id = OLD.id AND user_id = OLD.user_id)
          OR id IN (SELECT linked_income_id FROM public.debt_repayments WHERE debt_id = OLD.id AND user_id = OLD.user_id AND linked_income_id IS NOT NULL)
        );
    END IF;

    DELETE FROM public.debt_repayments
    WHERE debt_id = OLD.id AND user_id = OLD.user_id;

    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_xos_cleanup_debt_before_delete ON public.debts;
CREATE TRIGGER trg_xos_cleanup_debt_before_delete
  BEFORE DELETE ON public.debts
  FOR EACH ROW EXECUTE FUNCTION public.xos_cleanup_debt_before_delete();

-- 4.3 Guard debt_repayments BEFORE INSERT/UPDATE/DELETE
CREATE OR REPLACE FUNCTION public.xos_guard_debt_repayment_before()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_reset TEXT;
  v_is_sync TEXT;
  v_debt RECORD;
  v_other_paid NUMERIC(12, 2);
BEGIN
  v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  v_is_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);

  IF v_is_reset = 'true' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- Block any direct DML on debt_repayments outside atomic RPCs or ledger sync triggers
  IF COALESCE(v_is_sync, '') <> 'true' THEN
    RAISE EXCEPTION 'Debt repayments must be managed through atomic debt RPCs or synced ledger transactions.';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  IF NEW.amount IS NULL
     OR NEW.amount = 'NaN'::numeric
     OR NEW.amount = 'Infinity'::numeric
     OR NEW.amount = '-Infinity'::numeric THEN
    RAISE EXCEPTION 'Repayment amount must be a valid finite number.';
  END IF;

  NEW.amount := ROUND(NEW.amount, 2);
  IF NEW.amount <= 0 OR NEW.amount > 9999999999.99 THEN
    RAISE EXCEPTION 'Repayment amount must be greater than zero.';
  END IF;

  IF TG_OP = 'UPDATE' AND (NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.debt_id IS DISTINCT FROM OLD.debt_id) THEN
    RAISE EXCEPTION 'Cannot reassign debt repayment ownership or parent debt.';
  END IF;

  SELECT id, user_id, original_amount, is_archived
  INTO v_debt
  FROM public.debts
  WHERE id = NEW.debt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debt record not found.';
  END IF;

  IF v_debt.user_id <> NEW.user_id THEN
    RAISE EXCEPTION 'Unauthorized: Debt belongs to a different user.';
  END IF;

  IF TG_OP = 'INSERT' AND v_debt.is_archived THEN
    RAISE EXCEPTION 'Cannot record a transaction on an archived debt.';
  END IF;

  SELECT COALESCE(ROUND(SUM(amount), 2), 0.00)
  INTO v_other_paid
  FROM public.debt_repayments
  WHERE debt_id = NEW.debt_id
    AND (TG_OP = 'INSERT' OR id <> NEW.id);

  IF v_other_paid + NEW.amount > v_debt.original_amount THEN
    RAISE EXCEPTION 'Transaction amount exceeds remaining debt balance.';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_xos_guard_debt_repayment_before ON public.debt_repayments;
CREATE TRIGGER trg_xos_guard_debt_repayment_before
  BEFORE INSERT OR UPDATE OR DELETE ON public.debt_repayments
  FOR EACH ROW EXECUTE FUNCTION public.xos_guard_debt_repayment_before();

-- 4.4 Sync parent debt status after repayment mutations (skip no-op link-id updates)
CREATE OR REPLACE FUNCTION public.xos_sync_debt_after_repayment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_reset TEXT;
  v_is_sync TEXT;
  v_prev_sync TEXT;
  v_target_debt_id UUID;
  v_orig NUMERIC(12, 2);
  v_total_paid NUMERIC(12, 2);
  v_next_status TEXT;
BEGIN
  v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  v_is_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);

  IF v_is_reset = 'true' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.debt_id = NEW.debt_id AND OLD.amount = NEW.amount THEN
    RETURN NEW;
  END IF;

  v_target_debt_id := COALESCE(NEW.debt_id, OLD.debt_id);

  SELECT original_amount INTO v_orig
  FROM public.debts
  WHERE id = v_target_debt_id
  FOR UPDATE;

  IF FOUND THEN
    SELECT COALESCE(ROUND(SUM(amount), 2), 0.00)
    INTO v_total_paid
    FROM public.debt_repayments
    WHERE debt_id = v_target_debt_id;

    IF v_total_paid >= v_orig THEN
      v_next_status := 'Paid';
    ELSIF v_total_paid > 0 THEN
      v_next_status := 'Partially Paid';
    ELSE
      v_next_status := 'Pending';
    END IF;

    UPDATE public.debts
    SET status = v_next_status,
        updated_at = NOW()
    WHERE id = v_target_debt_id;
  END IF;

  IF TG_OP = 'DELETE' AND COALESCE(v_is_sync, '') <> 'true' THEN
    v_prev_sync := v_is_sync;
    BEGIN
      PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);
      IF OLD.linked_expense_id IS NOT NULL AND pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
        DELETE FROM public.expenses
        WHERE id = OLD.linked_expense_id AND user_id = OLD.user_id;
      END IF;
      IF OLD.linked_income_id IS NOT NULL AND pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
        DELETE FROM public.incomes
        WHERE id = OLD.linked_income_id AND user_id = OLD.user_id;
      END IF;
      PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
      RAISE;
    END;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_xos_sync_debt_after_repayment ON public.debt_repayments;
CREATE TRIGGER trg_xos_sync_debt_after_repayment
  AFTER INSERT OR UPDATE OR DELETE ON public.debt_repayments
  FOR EACH ROW EXECUTE FUNCTION public.xos_sync_debt_after_repayment();

-- 4.5 Prevent manual attach/detach or non-finite edits on linked expenses/incomes
CREATE OR REPLACE FUNCTION public.xos_guard_linked_ledger_before()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_reset TEXT;
  v_is_sync TEXT;
BEGIN
  v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  v_is_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);

  IF v_is_reset = 'true' OR v_is_sync = 'true' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.debt_repayment_id IS NOT NULL THEN
      RAISE EXCEPTION 'Debt-linked transactions must be created through xos_record_debt_transaction.';
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF OLD.debt_repayment_id IS DISTINCT FROM NEW.debt_repayment_id THEN
    RAISE EXCEPTION 'Cannot manually attach or detach a debt repayment link.';
  END IF;

  IF OLD.debt_repayment_id IS NOT NULL THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'Cannot change owner of a debt-linked transaction.';
    END IF;

    IF NEW.amount IS NULL
       OR NEW.amount = 'NaN'::numeric
       OR NEW.amount = 'Infinity'::numeric
       OR NEW.amount = '-Infinity'::numeric
       OR ROUND(NEW.amount, 2) <= 0 THEN
      RAISE EXCEPTION 'Transaction amount must be a finite number greater than zero.';
    END IF;

    IF TG_TABLE_NAME = 'expenses' AND btrim(COALESCE(NEW.category, '')) <> 'Debt' THEN
      RAISE EXCEPTION 'Debt-linked expense category must remain Debt.';
    END IF;

    IF TG_TABLE_NAME = 'incomes' AND btrim(COALESCE(NEW.source, '')) <> 'Debt Collection' THEN
      RAISE EXCEPTION 'Debt-linked income source must remain Debt Collection.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 4.6 Bidirectional sync AFTER UPDATE / DELETE on public.expenses
CREATE OR REPLACE FUNCTION public.xos_sync_debt_from_expense()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_reset TEXT;
  v_is_sync TEXT;
  v_prev_sync TEXT;
  v_rep_id UUID;
  v_new_date DATE;
BEGIN
  v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  v_is_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);

  IF v_is_reset = 'true' OR v_is_sync = 'true' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_rep_id := OLD.debt_repayment_id;
  IF v_rep_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_prev_sync := v_is_sync;
  BEGIN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);

    IF TG_OP = 'DELETE' THEN
      DELETE FROM public.debt_repayments
      WHERE id = v_rep_id AND user_id = OLD.user_id;
    ELSE
      v_new_date := COALESCE(
        NULLIF(to_jsonb(NEW)->>'expense_date', '')::date,
        NULLIF(to_jsonb(NEW)->>'date', '')::date,
        CURRENT_DATE
      );

      UPDATE public.debt_repayments
      SET
        amount = ROUND(NEW.amount, 2),
        transaction_date = v_new_date,
        payment_method = COALESCE(NULLIF(btrim(to_jsonb(NEW)->>'payment_method'), ''), payment_method),
        notes = COALESCE(NEW.notes, ''),
        updated_at = NOW()
      WHERE id = v_rep_id AND user_id = NEW.user_id;
    END IF;

    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DO $$
BEGIN
  IF pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_xos_guard_expense_debt_link ON public.expenses;
    CREATE TRIGGER trg_xos_guard_expense_debt_link
      BEFORE INSERT OR UPDATE ON public.expenses
      FOR EACH ROW EXECUTE FUNCTION public.xos_guard_linked_ledger_before();

    DROP TRIGGER IF EXISTS trg_xos_sync_debt_from_expense ON public.expenses;
    CREATE TRIGGER trg_xos_sync_debt_from_expense
      AFTER UPDATE OR DELETE ON public.expenses
      FOR EACH ROW EXECUTE FUNCTION public.xos_sync_debt_from_expense();
  END IF;
END $$;

-- 4.7 Bidirectional sync AFTER UPDATE / DELETE on public.incomes
CREATE OR REPLACE FUNCTION public.xos_sync_debt_from_income()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_reset TEXT;
  v_is_sync TEXT;
  v_prev_sync TEXT;
  v_rep_id UUID;
  v_new_date DATE;
BEGIN
  v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  v_is_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);

  IF v_is_reset = 'true' OR v_is_sync = 'true' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_rep_id := OLD.debt_repayment_id;
  IF v_rep_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_prev_sync := v_is_sync;
  BEGIN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);

    IF TG_OP = 'DELETE' THEN
      DELETE FROM public.debt_repayments
      WHERE id = v_rep_id AND user_id = OLD.user_id;
    ELSE
      v_new_date := COALESCE(
        NULLIF(to_jsonb(NEW)->>'income_date', '')::date,
        NULLIF(to_jsonb(NEW)->>'date', '')::date,
        CURRENT_DATE
      );

      UPDATE public.debt_repayments
      SET
        amount = ROUND(NEW.amount, 2),
        transaction_date = v_new_date,
        notes = COALESCE(NEW.notes, ''),
        updated_at = NOW()
      WHERE id = v_rep_id AND user_id = NEW.user_id;
    END IF;

    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DO $$
BEGIN
  IF pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_xos_guard_income_debt_link ON public.incomes;
    CREATE TRIGGER trg_xos_guard_income_debt_link
      BEFORE INSERT OR UPDATE ON public.incomes
      FOR EACH ROW EXECUTE FUNCTION public.xos_guard_linked_ledger_before();

    DROP TRIGGER IF EXISTS trg_xos_sync_debt_from_income ON public.incomes;
    CREATE TRIGGER trg_xos_sync_debt_from_income
      AFTER UPDATE OR DELETE ON public.incomes
      FOR EACH ROW EXECUTE FUNCTION public.xos_sync_debt_from_income();
  END IF;
END $$;

-- ============================================================================
-- 5. ATOMIC SECURITY DEFINER RPCs
-- ============================================================================

CREATE OR REPLACE FUNCTION public.xos_record_debt_transaction(
  p_debt_id UUID,
  p_amount NUMERIC,
  p_transaction_date DATE,
  p_payment_method TEXT DEFAULT 'Cash',
  p_notes TEXT DEFAULT '',
  p_transaction_time TIME DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_debt RECORD;
  v_repayment RECORD;
  v_existing_rep RECORD;
  v_paid NUMERIC(12, 2);
  v_amount NUMERIC(12, 2);
  v_idem TEXT := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
  v_method TEXT := COALESCE(NULLIF(btrim(COALESCE(p_payment_method, '')), ''), 'Cash');
  v_notes TEXT := btrim(COALESCE(p_notes, ''));
  v_expense_id UUID := NULL;
  v_income_id UUID := NULL;
  v_expense_json JSONB := NULL;
  v_income_json JSONB := NULL;
  v_exp_date_col TEXT;
  v_exp_time_col TEXT;
  v_inc_date_col TEXT;
  v_inc_time_col TEXT;
  v_title TEXT;
  v_ledger_note TEXT;
  v_prev_sync TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF p_debt_id IS NULL THEN
    RAISE EXCEPTION 'Debt ID is required.';
  END IF;

  IF p_amount IS NULL
     OR p_amount = 'NaN'::numeric
     OR p_amount = 'Infinity'::numeric
     OR p_amount = '-Infinity'::numeric THEN
    RAISE EXCEPTION 'Transaction amount must be a valid finite number.';
  END IF;

  v_amount := ROUND(p_amount, 2);
  IF v_amount <= 0 OR v_amount > 9999999999.99 THEN
    RAISE EXCEPTION 'Transaction amount must be greater than zero.';
  END IF;

  IF p_transaction_date IS NULL THEN
    RAISE EXCEPTION 'Transaction date is required.';
  END IF;

  IF v_idem IS NOT NULL AND char_length(v_idem) > 160 THEN
    RAISE EXCEPTION 'Idempotency key is too long.';
  END IF;

  -- Lock parent debt row first to serialize concurrent repayments/collections
  SELECT *
  INTO v_debt
  FROM public.debts
  WHERE id = p_debt_id AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debt record not found.';
  END IF;

  -- Idempotency check under parent lock
  IF v_idem IS NOT NULL THEN
    SELECT *
    INTO v_existing_rep
    FROM public.debt_repayments
    WHERE user_id = v_uid
      AND debt_id = p_debt_id
      AND idempotency_key = v_idem
    LIMIT 1;

    IF FOUND THEN
      IF v_existing_rep.linked_expense_id IS NOT NULL THEN
        SELECT to_jsonb(e.*) INTO v_expense_json
        FROM public.expenses e
        WHERE e.id = v_existing_rep.linked_expense_id AND e.user_id = v_uid;
      END IF;
      IF v_existing_rep.linked_income_id IS NOT NULL THEN
        SELECT to_jsonb(i.*) INTO v_income_json
        FROM public.incomes i
        WHERE i.id = v_existing_rep.linked_income_id AND i.user_id = v_uid;
      END IF;

      RETURN jsonb_build_object(
        'debt', to_jsonb(v_debt),
        'repayment', to_jsonb(v_existing_rep),
        'expense', v_expense_json,
        'income', v_income_json,
        'idempotent_replay', true
      );
    END IF;
  END IF;

  IF v_debt.is_archived THEN
    RAISE EXCEPTION 'Cannot record a transaction on an archived debt.';
  END IF;

  SELECT COALESCE(ROUND(SUM(amount), 2), 0.00)
  INTO v_paid
  FROM public.debt_repayments
  WHERE debt_id = p_debt_id;

  IF v_paid + v_amount > v_debt.original_amount THEN
    RAISE EXCEPTION 'Transaction amount exceeds remaining debt balance.';
  END IF;

  v_prev_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);
  BEGIN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);

    INSERT INTO public.debt_repayments (
      debt_id,
      user_id,
      amount,
      transaction_date,
      payment_method,
      notes,
      idempotency_key
    )
    VALUES (
      p_debt_id,
      v_uid,
      v_amount,
      p_transaction_date,
      v_method,
      v_notes,
      v_idem
    )
    RETURNING * INTO v_repayment;

    IF v_debt.direction = 'pay' THEN
      v_title := 'Debt Repayment: ' || v_debt.person_name;
      v_ledger_note := CASE
        WHEN v_notes <> '' THEN v_notes
        ELSE 'Debt repayment to ' || v_debt.person_name
      END;

      SELECT
        CASE WHEN EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'expense_date'
        ) THEN 'expense_date' ELSE 'date' END,
        CASE WHEN EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'expense_time'
        ) THEN 'expense_time' ELSE 'time' END
      INTO v_exp_date_col, v_exp_time_col;

      EXECUTE format(
        'INSERT INTO public.expenses (user_id, title, amount, category, %I, %I, payment_method, notes, debt_repayment_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, to_jsonb(expenses.*)',
        v_exp_date_col, v_exp_time_col
      )
      INTO v_expense_id, v_expense_json
      USING v_uid, v_title, v_amount, 'Debt', p_transaction_date, p_transaction_time, v_method, v_ledger_note, v_repayment.id;

      UPDATE public.debt_repayments
      SET linked_expense_id = v_expense_id
      WHERE id = v_repayment.id
      RETURNING * INTO v_repayment;
    ELSE
      v_title := 'Debt Collection: ' || v_debt.person_name;
      v_ledger_note := CASE
        WHEN v_notes <> '' THEN v_notes
        ELSE 'Debt collection from ' || v_debt.person_name
      END;

      SELECT
        CASE WHEN EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'incomes' AND column_name = 'income_date'
        ) THEN 'income_date' ELSE 'date' END,
        CASE WHEN EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'incomes' AND column_name = 'income_time'
        ) THEN 'income_time' ELSE 'time' END
      INTO v_inc_date_col, v_inc_time_col;

      EXECUTE format(
        'INSERT INTO public.incomes (user_id, title, amount, source, %I, %I, notes, debt_repayment_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, to_jsonb(incomes.*)',
        v_inc_date_col, v_inc_time_col
      )
      INTO v_income_id, v_income_json
      USING v_uid, v_title, v_amount, 'Debt Collection', p_transaction_date, p_transaction_time, v_ledger_note, v_repayment.id;

      UPDATE public.debt_repayments
      SET linked_income_id = v_income_id
      WHERE id = v_repayment.id
      RETURNING * INTO v_repayment;
    END IF;

    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

  SELECT * INTO v_debt
  FROM public.debts
  WHERE id = p_debt_id AND user_id = v_uid;

  RETURN jsonb_build_object(
    'debt', to_jsonb(v_debt),
    'repayment', to_jsonb(v_repayment),
    'expense', v_expense_json,
    'income', v_income_json,
    'idempotent_replay', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.xos_record_debt_transaction(UUID, NUMERIC, DATE, TEXT, TEXT, TIME, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_record_debt_transaction(UUID, NUMERIC, DATE, TEXT, TEXT, TIME, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.xos_delete_debt_transaction(p_repayment_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_rep RECORD;
  v_debt RECORD;
  v_prev_sync TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_rep
  FROM public.debt_repayments
  WHERE id = p_repayment_id AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debt repayment transaction not found.';
  END IF;

  SELECT * INTO v_debt
  FROM public.debts
  WHERE id = v_rep.debt_id AND user_id = v_uid
  FOR UPDATE;

  v_prev_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);
  BEGIN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);

    IF pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
      DELETE FROM public.expenses
      WHERE user_id = v_uid
        AND (debt_repayment_id = v_rep.id OR (v_rep.linked_expense_id IS NOT NULL AND id = v_rep.linked_expense_id));
    END IF;

    IF pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
      DELETE FROM public.incomes
      WHERE user_id = v_uid
        AND (debt_repayment_id = v_rep.id OR (v_rep.linked_income_id IS NOT NULL AND id = v_rep.linked_income_id));
    END IF;

    DELETE FROM public.debt_repayments
    WHERE id = v_rep.id AND user_id = v_uid;

    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

  SELECT * INTO v_debt
  FROM public.debts
  WHERE id = v_rep.debt_id AND user_id = v_uid;

  RETURN jsonb_build_object(
    'debt', to_jsonb(v_debt),
    'deleted_repayment_id', v_rep.id,
    'deleted_expense_id', v_rep.linked_expense_id,
    'deleted_income_id', v_rep.linked_income_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.xos_delete_debt_transaction(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_delete_debt_transaction(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.xos_delete_debt(p_debt_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_debt RECORD;
  v_prev_sync TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_debt
  FROM public.debts
  WHERE id = p_debt_id AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debt record not found.';
  END IF;

  v_prev_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);
  BEGIN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);

    IF pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
      DELETE FROM public.expenses
      WHERE user_id = v_uid
        AND (
          debt_repayment_id IN (SELECT id FROM public.debt_repayments WHERE debt_id = p_debt_id AND user_id = v_uid)
          OR id IN (SELECT linked_expense_id FROM public.debt_repayments WHERE debt_id = p_debt_id AND user_id = v_uid AND linked_expense_id IS NOT NULL)
        );
    END IF;

    IF pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
      DELETE FROM public.incomes
      WHERE user_id = v_uid
        AND (
          debt_repayment_id IN (SELECT id FROM public.debt_repayments WHERE debt_id = p_debt_id AND user_id = v_uid)
          OR id IN (SELECT linked_income_id FROM public.debt_repayments WHERE debt_id = p_debt_id AND user_id = v_uid AND linked_income_id IS NOT NULL)
        );
    END IF;

    DELETE FROM public.debt_repayments
    WHERE debt_id = p_debt_id AND user_id = v_uid;

    DELETE FROM public.debts
    WHERE id = p_debt_id AND user_id = v_uid;

    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'deleted_debt_id', p_debt_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.xos_delete_debt(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_delete_debt(UUID) TO authenticated;

-- ============================================================================
-- 6. UPDATE xos_reset_user_data() TO INCLUDE debt_repayments & debts CLEANUP
--    WHILE PRESERVING app.ovelis_reset_user_data SAVINGS TRIGGER FIX & 'Debt'
-- ============================================================================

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

-- Revoke direct execute privileges from all internal trigger functions
REVOKE ALL ON FUNCTION public.xos_guard_debt_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_cleanup_debt_before_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_guard_debt_repayment_before() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_sync_debt_after_repayment() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_guard_linked_ledger_before() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_sync_debt_from_expense() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_sync_debt_from_income() FROM PUBLIC, anon, authenticated;
