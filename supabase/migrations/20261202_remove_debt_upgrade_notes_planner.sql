-- ============================================================================
-- Migration: 20261202_remove_debt_upgrade_notes_planner.sql
-- Description:
--   1. Upgrade public.notes into a Personal Financial Planner with optional
--      content/estimated_amount, planning period, status, categories, and
--      explicit expense conversion tracking.
--   2. Add public.expenses.source_note_id with partial unique index to block
--      duplicate Note -> Expense conversions while preserving all expenses.
--   3. Idempotently migrate all existing public.debts + public.debt_repayments
--      records into public.notes (zero auto-creation of expenses or incomes).
--   4. Safely detach expenses.debt_repayment_id FK/column BEFORE dropping
--      public.debt_repayments and public.debts so existing expenses are never
--      cascade-deleted or altered.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. UPGRADE public.notes SCHEMA FOR PERSONAL FINANCIAL PLANNER
-- ============================================================================

DO $$
DECLARE
  v_constraint RECORD;
BEGIN
  IF to_regclass('public.notes') IS NOT NULL THEN
    -- Remove legacy non-empty content & note_type check constraints by inspecting pg_constraint
    FOR v_constraint IN
      SELECT c.conname, pg_get_constraintdef(c.oid) AS def
      FROM pg_constraint c
      WHERE c.conrelid = 'public.notes'::regclass
        AND c.contype = 'c'
    LOOP
      IF v_constraint.def ILIKE '%btrim(content)%'
         OR v_constraint.def ILIKE '%note_type%'
         OR v_constraint.conname IN ('notes_content_check', 'notes_note_type_check', 'notes_status_check') THEN
        EXECUTE format('ALTER TABLE public.notes DROP CONSTRAINT IF EXISTS %I', v_constraint.conname);
      END IF;
    END LOOP;
  END IF;
END $$;

ALTER TABLE public.notes
  ADD COLUMN IF NOT EXISTS category TEXT NULL,
  ADD COLUMN IF NOT EXISTS planned_year INTEGER NULL,
  ADD COLUMN IF NOT EXISTS planned_month INTEGER NULL,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS linked_expense_id UUID NULL,
  ADD COLUMN IF NOT EXISTS converted_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS migrated_from_debt_id UUID NULL;

ALTER TABLE public.notes
  ALTER COLUMN content SET DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.notes'::regclass AND conname = 'notes_content_check'
  ) THEN
    ALTER TABLE public.notes
      ADD CONSTRAINT notes_content_check
      CHECK (content IS NOT NULL AND char_length(content) <= 20000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.notes'::regclass AND conname = 'notes_note_type_check'
  ) THEN
    ALTER TABLE public.notes
      ADD CONSTRAINT notes_note_type_check
      CHECK (note_type IN ('general', 'purchase_plan', 'personal_plan', 'shopping_list', 'reminder', 'other'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.notes'::regclass AND conname = 'notes_status_check'
  ) THEN
    ALTER TABLE public.notes
      ADD CONSTRAINT notes_status_check
      CHECK (status IN ('pending', 'completed', 'archived'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.notes'::regclass AND conname = 'notes_planned_year_check'
  ) THEN
    ALTER TABLE public.notes
      ADD CONSTRAINT notes_planned_year_check
      CHECK (planned_year IS NULL OR (planned_year BETWEEN 1970 AND 2200));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.notes'::regclass AND conname = 'notes_planned_month_check'
  ) THEN
    ALTER TABLE public.notes
      ADD CONSTRAINT notes_planned_month_check
      CHECK (planned_month IS NULL OR (planned_month BETWEEN 1 AND 12));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.notes'::regclass AND conname = 'notes_category_check'
  ) THEN
    ALTER TABLE public.notes
      ADD CONSTRAINT notes_category_check
      CHECK (category IS NULL OR char_length(category) <= 80);
  END IF;

  IF to_regclass('public.expenses') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.notes'::regclass AND conname = 'fk_notes_linked_expense'
  ) THEN
    ALTER TABLE public.notes
      ADD CONSTRAINT fk_notes_linked_expense
      FOREIGN KEY (linked_expense_id)
      REFERENCES public.expenses(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Backfill planner period for existing notes where null
UPDATE public.notes
SET
  planned_year = EXTRACT(YEAR FROM COALESCE(target_date, created_at::date))::INTEGER,
  planned_month = EXTRACT(MONTH FROM COALESCE(target_date, created_at::date))::INTEGER
WHERE planned_year IS NULL OR planned_month IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_migrated_from_debt_unique
  ON public.notes(user_id, migrated_from_debt_id)
  WHERE migrated_from_debt_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notes_user_period
  ON public.notes(user_id, planned_year, planned_month, status);

CREATE OR REPLACE FUNCTION public.sync_notes_planner_period()
RETURNS TRIGGER AS $$
DECLARE
  v_ref_date DATE;
BEGIN
  v_ref_date := COALESCE(NEW.target_date, NEW.created_at::date, CURRENT_DATE);
  IF NEW.planned_year IS NULL THEN
    NEW.planned_year := EXTRACT(YEAR FROM v_ref_date)::INTEGER;
  END IF;
  IF NEW.planned_month IS NULL THEN
    NEW.planned_month := EXTRACT(MONTH FROM v_ref_date)::INTEGER;
  END IF;
  IF NEW.status IS NULL OR NEW.status NOT IN ('pending', 'completed', 'archived') THEN
    NEW.status := 'pending';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = '';

DROP TRIGGER IF EXISTS trg_notes_planner_period ON public.notes;
CREATE TRIGGER trg_notes_planner_period
  BEFORE INSERT OR UPDATE ON public.notes
  FOR EACH ROW EXECUTE FUNCTION public.sync_notes_planner_period();

-- ============================================================================
-- 2. LINK CONVERTED NOTES ON public.expenses (ONE-TO-ONE, NON-DESTRUCTIVE)
-- ============================================================================

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS source_note_id UUID NULL REFERENCES public.notes(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_source_note_unique
  ON public.expenses(source_note_id)
  WHERE source_note_id IS NOT NULL;

-- ============================================================================
-- 3. IDEMPOTENT DATA MIGRATION: public.debts + debt_repayments -> public.notes
--    Preserves every record with direction, amounts, dates, notes, and history.
--    NEVER auto-creates expenses or incomes from debt records.
-- ============================================================================

DO $$
DECLARE
  v_has_lent_date BOOLEAN := false;
  v_has_tx_date BOOLEAN := false;
  v_has_type_col BOOLEAN := false;
  v_has_remaining_col BOOLEAN := false;
  v_has_repayments BOOLEAN := false;
  v_has_repay_pm BOOLEAN := false;
  v_date_expr TEXT;
  v_type_expr TEXT;
  v_remaining_expr TEXT;
  v_repay_pm_expr TEXT;
  v_rec RECORD;
  v_repay_summary TEXT;
  v_repaid_total NUMERIC(12, 2);
  v_remaining_amt NUMERIC(12, 2);
  v_clean_desc TEXT;
  v_is_payable BOOLEAN;
  v_dir_label TEXT;
  v_prefix TEXT;
  v_note_title TEXT;
  v_note_content TEXT;
  v_note_status TEXT;
  v_note_category TEXT;
  v_target_date DATE;
  v_debt_count INTEGER := 0;
  v_migrated_count INTEGER := 0;
BEGIN
  IF to_regclass('public.debts') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'lent_date'
    ) INTO v_has_lent_date;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'transaction_date'
    ) INTO v_has_tx_date;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'type'
    ) INTO v_has_type_col;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'remaining_amount'
    ) INTO v_has_remaining_col;

    v_has_repayments := (to_regclass('public.debt_repayments') IS NOT NULL);
    IF v_has_repayments THEN
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'debt_repayments' AND column_name = 'payment_method'
      ) INTO v_has_repay_pm;
    END IF;

    v_date_expr := CASE
      WHEN v_has_lent_date AND v_has_tx_date THEN 'COALESCE(d.lent_date, d.transaction_date)'
      WHEN v_has_lent_date THEN 'd.lent_date'
      WHEN v_has_tx_date THEN 'd.transaction_date'
      ELSE 'd.created_at::date'
    END;

    v_type_expr := CASE
      WHEN v_has_type_col THEN 'd.type::text'
      ELSE 'NULL::text'
    END;

    v_remaining_expr := CASE
      WHEN v_has_remaining_col THEN 'd.remaining_amount'
      ELSE 'NULL::numeric'
    END;

    v_repay_pm_expr := CASE
      WHEN v_has_repay_pm THEN 'r.payment_method::text'
      ELSE 'NULL::text'
    END;

    FOR v_rec IN EXECUTE format(
      $q$
      SELECT
        d.id,
        d.user_id,
        d.person_name,
        d.original_amount,
        %s AS remaining_amt_col,
        %s AS debt_type_col,
        %s AS orig_date,
        d.due_date,
        d.description,
        d.notes,
        d.status,
        d.created_at
      FROM public.debts d
      ORDER BY d.created_at ASC
      $q$,
      v_remaining_expr,
      v_type_expr,
      v_date_expr
    )
    LOOP
      v_clean_desc := COALESCE(v_rec.description, '');
      v_is_payable := (
        v_clean_desc ILIKE '[direction:pay]%'
        OR LOWER(COALESCE(v_rec.debt_type_col, '')) = 'borrowed'
      );

      IF v_clean_desc ILIKE '[direction:pay]%' THEN
        v_clean_desc := btrim(substr(v_clean_desc, length('[direction:pay]') + 1));
      ELSIF v_clean_desc ILIKE '[direction:receive]%' THEN
        v_clean_desc := btrim(substr(v_clean_desc, length('[direction:receive]') + 1));
      END IF;

      v_repaid_total := 0.00;
      v_repay_summary := '';

      IF v_has_repayments THEN
        EXECUTE format(
          $r$
          SELECT
            COALESCE(SUM(r.amount), 0.00),
            COALESCE(string_agg(
              '- ' || COALESCE(to_char(r.repayment_date, 'YYYY-MM-DD'), 'Unknown date')
              || ' · ' || trim(to_char(r.amount, 'FM999999990.00'))
              || CASE WHEN NULLIF(btrim(%s), '') IS NOT NULL THEN ' (' || btrim(%s) || ')' ELSE '' END
              || CASE WHEN NULLIF(btrim(r.notes), '') IS NOT NULL THEN ' · ' || btrim(r.notes) ELSE '' END,
              E'\n'
              ORDER BY r.repayment_date ASC, r.created_at ASC
            ), '')
          FROM public.debt_repayments r
          WHERE r.debt_id = $1
          $r$,
          v_repay_pm_expr,
          v_repay_pm_expr
        )
        INTO v_repaid_total, v_repay_summary
        USING v_rec.id;
      END IF;

      v_remaining_amt := COALESCE(
        v_rec.remaining_amt_col,
        GREATEST(0.00, COALESCE(v_rec.original_amount, 0.00) - COALESCE(v_repaid_total, 0.00))
      );

      v_dir_label := CASE WHEN v_is_payable THEN 'Money to Pay (Payable)' ELSE 'Money to Receive (Receivable)' END;
      v_prefix := CASE WHEN v_is_payable THEN '[Payable] ' ELSE '[Receivable] ' END;
      v_note_title := left(v_prefix || COALESCE(NULLIF(btrim(v_rec.person_name), ''), 'Personal Record'), 200);
      v_note_category := CASE WHEN v_is_payable THEN 'Personal Payment' ELSE 'Owed / Receivable' END;
      v_target_date := COALESCE(v_rec.due_date, v_rec.orig_date, v_rec.created_at::date);
      v_note_status := CASE
        WHEN LOWER(COALESCE(v_rec.status, '')) IN ('paid', 'settled') OR v_remaining_amt <= 0 THEN 'completed'
        ELSE 'pending'
      END;

      v_note_content :=
        'Migrated personal ledger record' || E'\n'
        || 'Type: ' || v_dir_label || E'\n'
        || 'Person: ' || COALESCE(NULLIF(btrim(v_rec.person_name), ''), 'Unnamed') || E'\n'
        || 'Original Amount: ' || trim(to_char(COALESCE(v_rec.original_amount, 0), 'FM999999990.00')) || E'\n'
        || 'Total Repaid: ' || trim(to_char(COALESCE(v_repaid_total, 0), 'FM999999990.00')) || E'\n'
        || 'Remaining Balance: ' || trim(to_char(GREATEST(0, v_remaining_amt), 'FM999999990.00')) || E'\n'
        || 'Status: ' || COALESCE(NULLIF(btrim(v_rec.status), ''), CASE WHEN v_note_status = 'completed' THEN 'paid' ELSE 'outstanding' END)
        || CASE WHEN v_rec.orig_date IS NOT NULL THEN E'\nDate: ' || to_char(v_rec.orig_date, 'YYYY-MM-DD') ELSE '' END
        || CASE WHEN v_rec.due_date IS NOT NULL THEN E'\nDue Date: ' || to_char(v_rec.due_date, 'YYYY-MM-DD') ELSE '' END
        || CASE WHEN NULLIF(v_clean_desc, '') IS NOT NULL THEN E'\nDescription: ' || v_clean_desc ELSE '' END
        || CASE WHEN NULLIF(btrim(v_rec.notes), '') IS NOT NULL THEN E'\nNotes: ' || btrim(v_rec.notes) ELSE '' END
        || CASE WHEN NULLIF(v_repay_summary, '') IS NOT NULL THEN E'\n\nPayment History:\n' || v_repay_summary ELSE '' END;

      v_note_content := left(v_note_content, 20000);

      INSERT INTO public.notes (
        user_id,
        title,
        content,
        note_type,
        category,
        estimated_amount,
        target_date,
        planned_year,
        planned_month,
        status,
        additional_details,
        migrated_from_debt_id,
        created_at,
        updated_at
      )
      VALUES (
        v_rec.user_id,
        v_note_title,
        v_note_content,
        'personal_plan',
        v_note_category,
        CASE WHEN v_remaining_amt > 0 THEN v_remaining_amt ELSE v_rec.original_amount END,
        v_target_date,
        EXTRACT(YEAR FROM v_target_date)::INTEGER,
        EXTRACT(MONTH FROM v_target_date)::INTEGER,
        v_note_status,
        NULLIF(left(COALESCE(v_clean_desc, ''), 5000), ''),
        v_rec.id,
        COALESCE(v_rec.created_at, NOW()),
        NOW()
      )
      ON CONFLICT (user_id, migrated_from_debt_id) WHERE migrated_from_debt_id IS NOT NULL DO NOTHING;
    END LOOP;

    SELECT COUNT(*) INTO v_debt_count FROM public.debts;
    SELECT COUNT(*) INTO v_migrated_count
    FROM public.notes n
    WHERE n.migrated_from_debt_id IN (SELECT id FROM public.debts);

    IF v_migrated_count < v_debt_count THEN
      RAISE EXCEPTION 'Debt to Notes migration count mismatch: % debts found but only % migrated into notes.', v_debt_count, v_migrated_count;
    END IF;
  END IF;
END $$;

-- ============================================================================
-- 4. SAFE TEARDOWN: DETACH expenses.debt_repayment_id BEFORE DROPPING DEBT TABLES
-- ============================================================================

DROP TRIGGER IF EXISTS trg_sync_debt_status ON public.debt_repayments;
DROP FUNCTION IF EXISTS public.sync_debt_status();

DO $$
DECLARE
  v_fk RECORD;
  v_idx RECORD;
BEGIN
  IF to_regclass('public.expenses') IS NOT NULL THEN
    -- Drop ANY FK constraint on public.expenses referencing debt_repayments or debts BEFORE dropping tables
    FOR v_fk IN
      SELECT c.conname
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      WHERE c.conrelid = 'public.expenses'::regclass
        AND c.contype = 'f'
        AND (a.attname = 'debt_repayment_id' OR pg_get_constraintdef(c.oid) ILIKE '%debt%')
    LOOP
      EXECUTE format('ALTER TABLE public.expenses DROP CONSTRAINT IF EXISTS %I', v_fk.conname);
    END LOOP;

    -- Drop any indexes referencing debt_repayment_id
    FOR v_idx IN
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'expenses'
        AND indexdef ILIKE '%debt_repayment_id%'
    LOOP
      EXECUTE format('DROP INDEX IF EXISTS public.%I', v_idx.indexname);
    END LOOP;

    ALTER TABLE public.expenses DROP COLUMN IF EXISTS debt_repayment_id;
  END IF;
END $$;

-- Drop Debt policies, indexes, and tables ONLY AFTER detaching expenses.debt_repayment_id
DROP POLICY IF EXISTS "debt_repayments_all_own" ON public.debt_repayments;
DROP POLICY IF EXISTS "debts_all_own" ON public.debts;

DROP INDEX IF EXISTS public.idx_debt_repayments_debt_id;
DROP INDEX IF EXISTS public.idx_debts_user_status;

DROP TABLE IF EXISTS public.debt_repayments;
DROP TABLE IF EXISTS public.debts;

-- Update default categories column default for new accounts (preserves existing users' saved settings)
ALTER TABLE public.user_settings
  ALTER COLUMN custom_expense_categories SET DEFAULT ARRAY[
    'Food & Dining', 'Housing', 'Utilities', 'Transport',
    'Entertainment', 'Shopping', 'Health & Fitness', 'Education',
    'Other'
  ];

-- Update xos_reset_user_data RPC if present in DB so it never references dropped debt tables
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'xos_reset_user_data'
  ) THEN
    CREATE OR REPLACE FUNCTION public.xos_reset_user_data()
    RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = ''
    AS $fn$
    DECLARE
      v_uid UUID := auth.uid();
    BEGIN
      IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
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
      IF to_regclass('public.notes') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public.notes WHERE user_id = $1' USING v_uid;
      END IF;
      IF to_regclass('public.ai_chat_messages') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public.ai_chat_messages WHERE user_id = $1' USING v_uid;
      END IF;
      IF to_regclass('public.ai_chat_sessions') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public.ai_chat_sessions WHERE user_id = $1' USING v_uid;
      END IF;
    END;
    $fn$;
  END IF;
END $$;
