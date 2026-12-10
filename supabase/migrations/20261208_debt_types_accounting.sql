-- ============================================================================
-- Migration: 20261208_debt_types_accounting.sql
-- Description:
--   Separates Debt into Money vs Item/Purchase flows while keeping existing
--   legacy debt records completely intact and immutable:
--     1. cash_borrowed (Money to Pay, category 'Money'): adds Income
--        ('Debt Borrowed') + Debt on creation; repayments create a linked
--        'Debt' Expense and reduce Debt balance + Available Money.
--     2. money_lent (Money to Receive, category 'Money'): adds Expense
--        ('Debt') + Debt on creation (reducing Available Money immediately);
--        collections create a linked 'Debt Collection' Income and reduce Debt
--        balance + increase Available Money.
--     3. item_debt (Item / Purchase category): saves item_title + category
--        exclusively inside the Debt module; neither creation nor repayments
--        create Expense or Income rows.
--     4. receivable & legacy (and historical credit_purchase if present):
--        preserves all pre-existing Debt records, balances, and updated_at
--        timestamps without retroactive mutation.
-- ============================================================================

-- ============================================================================
-- 0. FAIL-CLOSED PREREQUISITE SCHEMA GUARD (READ-ONLY CHECK)
-- ============================================================================

DO $$
DECLARE
  v_missing TEXT[];
BEGIN
  IF pg_catalog.to_regclass('public.debts') IS NULL
     OR pg_catalog.to_regclass('public.debt_repayments') IS NULL
     OR pg_catalog.to_regclass('public.expenses') IS NULL
     OR pg_catalog.to_regclass('public.incomes') IS NULL THEN
    RAISE EXCEPTION 'OVELIS prerequisite tables missing: debts, debt_repayments, expenses, and incomes must exist before applying 20261208_debt_types_accounting.sql.';
  END IF;

  SELECT ARRAY_AGG(req.col)
  INTO v_missing
  FROM (VALUES
    ('debts', 'id'),
    ('debts', 'user_id'),
    ('debts', 'person_name'),
    ('debts', 'direction'),
    ('debts', 'original_amount'),
    ('debts', 'debt_date'),
    ('debts', 'due_date'),
    ('debts', 'notes'),
    ('debts', 'status'),
    ('debts', 'is_archived'),
    ('debts', 'archived_at'),
    ('debt_repayments', 'id'),
    ('debt_repayments', 'debt_id'),
    ('debt_repayments', 'user_id'),
    ('debt_repayments', 'amount'),
    ('debt_repayments', 'transaction_date'),
    ('debt_repayments', 'payment_method'),
    ('debt_repayments', 'notes'),
    ('expenses', 'id'),
    ('expenses', 'user_id'),
    ('expenses', 'title'),
    ('expenses', 'amount'),
    ('expenses', 'category'),
    ('expenses', 'payment_method'),
    ('expenses', 'notes'),
    ('incomes', 'id'),
    ('incomes', 'user_id'),
    ('incomes', 'title'),
    ('incomes', 'amount'),
    ('incomes', 'source'),
    ('incomes', 'notes')
  ) AS req(tbl, col)
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = req.tbl
      AND c.column_name = req.col
  );

  IF v_missing IS NOT NULL AND array_length(v_missing, 1) > 0 THEN
    RAISE EXCEPTION 'OVELIS prerequisite columns missing (apply 20261204_restore_debt_module.sql first): %', array_to_string(v_missing, ', ');
  END IF;
END $$;

-- ============================================================================
-- 1. ADDITIVE SCHEMA EXTENSIONS (NO EXISTING DATA MUTATION YET)
-- ============================================================================

DO $$
BEGIN
  IF pg_catalog.to_regclass('public.debts') IS NOT NULL THEN
    ALTER TABLE public.debts
      ADD COLUMN IF NOT EXISTS debt_type TEXT,
      ADD COLUMN IF NOT EXISTS item_title TEXT NULL,
      ADD COLUMN IF NOT EXISTS expense_category TEXT NULL,
      ADD COLUMN IF NOT EXISTS origin_income_id UUID NULL,
      ADD COLUMN IF NOT EXISTS origin_expense_id UUID NULL,
      ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL,
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  END IF;

  IF pg_catalog.to_regclass('public.debt_repayments') IS NOT NULL THEN
    ALTER TABLE public.debt_repayments
      ADD COLUMN IF NOT EXISTS linked_expense_id UUID NULL,
      ADD COLUMN IF NOT EXISTS linked_income_id UUID NULL,
      ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL,
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  END IF;

  IF pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
    ALTER TABLE public.expenses
      ADD COLUMN IF NOT EXISTS debt_repayment_id UUID NULL,
      ADD COLUMN IF NOT EXISTS debt_origin_id UUID NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_debt_origin_unique
      ON public.expenses(debt_origin_id)
      WHERE debt_origin_id IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_expenses_debt_origin_id
      ON public.expenses(debt_origin_id)
      WHERE debt_origin_id IS NOT NULL;
  END IF;

  IF pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
    ALTER TABLE public.incomes
      ADD COLUMN IF NOT EXISTS debt_repayment_id UUID NULL,
      ADD COLUMN IF NOT EXISTS debt_origin_id UUID NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_incomes_debt_origin_unique
      ON public.incomes(debt_origin_id)
      WHERE debt_origin_id IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_incomes_debt_origin_id
      ON public.incomes(debt_origin_id)
      WHERE debt_origin_id IS NOT NULL;
  END IF;
END $$;

-- ============================================================================
-- 2. TRIGGER FUNCTIONS FOR DEBT INTEGRITY, ORIGIN LINKS & DELETE SAFETY
-- ============================================================================

-- Note: Installed BEFORE backfill so app.ovelis_debt_migration preserves
-- original updated_at timestamps on pre-existing debt records.
CREATE OR REPLACE FUNCTION public.xos_guard_debt_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_total_paid NUMERIC(12, 2);
  v_has_reps BOOLEAN;
  v_is_reset TEXT;
  v_is_sync TEXT;
  v_is_migration TEXT;
  v_origin_ok BOOLEAN;
BEGIN
  v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  v_is_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);
  v_is_migration := pg_catalog.current_setting('app.ovelis_debt_migration', true);

  IF v_is_migration = 'true' THEN
    RETURN NEW;
  END IF;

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

  NEW.notes := btrim(COALESCE(NEW.notes, ''));
  NEW.item_title := NULLIF(btrim(COALESCE(NEW.item_title, '')), '');
  NEW.expense_category := NULLIF(btrim(COALESCE(NEW.expense_category, '')), '');
  NEW.idempotency_key := NULLIF(btrim(COALESCE(NEW.idempotency_key, '')), '');
  IF NEW.idempotency_key IS NOT NULL AND char_length(NEW.idempotency_key) > 160 THEN
    RAISE EXCEPTION 'Idempotency key is too long.';
  END IF;

  NEW.debt_type := COALESCE(
    NULLIF(btrim(COALESCE(NEW.debt_type, '')), ''),
    CASE WHEN NEW.direction = 'receive' THEN 'receivable' ELSE 'legacy' END
  );

  IF NEW.debt_type NOT IN ('cash_borrowed', 'money_lent', 'item_debt', 'credit_purchase', 'receivable', 'legacy') THEN
    RAISE EXCEPTION 'Invalid debt type.';
  END IF;

  IF NEW.direction = 'receive' THEN
    IF NEW.debt_type IN ('cash_borrowed', 'credit_purchase', 'legacy') THEN
      RAISE EXCEPTION 'Cash Borrowed and legacy payable types only apply to Money to Pay debts.';
    END IF;
  ELSE
    IF NEW.debt_type IN ('money_lent', 'receivable') THEN
      RAISE EXCEPTION 'Money Lent and Receivable types only apply to Money to Receive debts.';
    END IF;
  END IF;

  IF NEW.debt_type = 'item_debt' THEN
    IF NEW.item_title IS NULL THEN
      RAISE EXCEPTION 'Item name is required for item purchase debts.';
    END IF;
    IF NEW.expense_category IS NULL OR lower(NEW.expense_category) IN ('debt', 'money') THEN
      RAISE EXCEPTION 'Item debt category must be a valid item category instead of Money or Debt.';
    END IF;
  ELSIF NEW.debt_type = 'credit_purchase' THEN
    IF lower(COALESCE(NEW.expense_category, '')) = 'debt' THEN
      RAISE EXCEPTION 'Credit Purchase expense category cannot be Debt; choose the actual item expense category.';
    END IF;
  ELSE
    NEW.item_title := NULL;
    NEW.expense_category := NULL;
  END IF;

  IF NEW.origin_income_id IS NOT NULL AND NEW.origin_expense_id IS NOT NULL THEN
    RAISE EXCEPTION 'A debt record cannot link to both an origin income and origin expense.';
  END IF;
  IF NEW.origin_income_id IS NOT NULL AND NEW.debt_type <> 'cash_borrowed' THEN
    RAISE EXCEPTION 'Origin income links are restricted to Cash Borrowed debts.';
  END IF;
  IF NEW.origin_expense_id IS NOT NULL AND NEW.debt_type NOT IN ('money_lent', 'credit_purchase') THEN
    RAISE EXCEPTION 'Origin expense links are restricted to Money Lent or Credit Purchase debts.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF COALESCE(v_is_reset, '') <> 'true' AND COALESCE(v_is_sync, '') <> 'true' THEN
      IF NEW.debt_type IN ('cash_borrowed', 'money_lent', 'item_debt', 'credit_purchase') THEN
        RAISE EXCEPTION 'Structured debt entries must be created through xos_create_debt_with_accounting.';
      END IF;
      IF NEW.origin_income_id IS NOT NULL OR NEW.origin_expense_id IS NOT NULL THEN
        RAISE EXCEPTION 'Cannot manually attach debt origin ledger links.';
      END IF;
    END IF;

    NEW.status := 'Pending';
    IF NEW.is_archived THEN
      NEW.archived_at := COALESCE(NEW.archived_at, NOW());
    ELSE
      NEW.archived_at := NULL;
    END IF;
    NEW.updated_at := NOW();
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Cannot reassign debt ownership.';
  END IF;

  IF COALESCE(v_is_sync, '') <> 'true' THEN
    IF NEW.debt_type IS DISTINCT FROM OLD.debt_type THEN
      RAISE EXCEPTION 'Cannot change debt accounting type after creation.';
    END IF;
    IF NEW.origin_income_id IS DISTINCT FROM OLD.origin_income_id THEN
      RAISE EXCEPTION 'Cannot manually modify debt origin income link.';
    END IF;
    IF NEW.origin_expense_id IS DISTINCT FROM OLD.origin_expense_id THEN
      RAISE EXCEPTION 'Cannot manually modify debt origin expense link.';
    END IF;
    IF NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key THEN
      RAISE EXCEPTION 'Cannot modify debt idempotency key.';
    END IF;
    IF NEW.direction IS DISTINCT FROM OLD.direction
       AND OLD.debt_type IN ('cash_borrowed', 'money_lent', 'credit_purchase') THEN
      RAISE EXCEPTION 'Cannot change direction for linked Money or Credit Purchase debts.';
    END IF;
  END IF;

  IF NEW.origin_income_id IS NOT NULL
     AND NEW.origin_income_id IS DISTINCT FROM OLD.origin_income_id THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.incomes i
      WHERE i.id = NEW.origin_income_id
        AND i.user_id = NEW.user_id
        AND i.debt_origin_id = NEW.id
        AND btrim(COALESCE(i.source, '')) = 'Debt Borrowed'
    ) INTO v_origin_ok;
    IF NOT v_origin_ok THEN
      RAISE EXCEPTION 'Origin income link must reference a matching Cash Borrowed income owned by the user.';
    END IF;
  END IF;

  IF NEW.origin_expense_id IS NOT NULL
     AND NEW.origin_expense_id IS DISTINCT FROM OLD.origin_expense_id THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.expenses e
      WHERE e.id = NEW.origin_expense_id
        AND e.user_id = NEW.user_id
        AND e.debt_origin_id = NEW.id
        AND (
          (NEW.debt_type = 'money_lent' AND btrim(COALESCE(e.category, '')) = 'Debt')
          OR (NEW.debt_type = 'credit_purchase' AND lower(btrim(COALESCE(e.category, ''))) <> 'debt')
        )
    ) INTO v_origin_ok;
    IF NOT v_origin_ok THEN
      RAISE EXCEPTION 'Origin expense link must reference a matching debt expense owned by the user.';
    END IF;
  END IF;

  IF OLD.debt_type = 'credit_purchase' THEN
    NEW.item_title := COALESCE(NEW.item_title, OLD.item_title, 'Credit Purchase: ' || NEW.person_name);
    NEW.expense_category := COALESCE(NEW.expense_category, OLD.expense_category, 'Other');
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

-- ============================================================================
-- 3. NON-MUTATING BACKFILL, CONSTRAINTS & INDEXES
-- ============================================================================

DO $$
DECLARE
  v_prev_mig TEXT;
BEGIN
  IF pg_catalog.to_regclass('public.debts') IS NOT NULL THEN
    v_prev_mig := pg_catalog.current_setting('app.ovelis_debt_migration', true);
    BEGIN
      PERFORM pg_catalog.set_config('app.ovelis_debt_migration', 'true', true);

      UPDATE public.debts
      SET debt_type = CASE
        WHEN direction = 'receive' THEN 'receivable'
        ELSE 'legacy'
      END
      WHERE debt_type IS NULL
         OR debt_type NOT IN ('cash_borrowed', 'money_lent', 'item_debt', 'credit_purchase', 'receivable', 'legacy');

      PERFORM pg_catalog.set_config('app.ovelis_debt_migration', COALESCE(v_prev_mig, ''), true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM pg_catalog.set_config('app.ovelis_debt_migration', COALESCE(v_prev_mig, ''), true);
      RAISE;
    END;

    ALTER TABLE public.debts
      ALTER COLUMN debt_type DROP DEFAULT,
      ALTER COLUMN debt_type SET NOT NULL;

    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.debts'::regclass
        AND conname = 'chk_debts_debt_type'
    ) THEN
      ALTER TABLE public.debts DROP CONSTRAINT chk_debts_debt_type;
    END IF;

    ALTER TABLE public.debts
      ADD CONSTRAINT chk_debts_debt_type
      CHECK (debt_type IN ('cash_borrowed', 'money_lent', 'item_debt', 'credit_purchase', 'receivable', 'legacy'));

    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.debts'::regclass
        AND conname = 'chk_debts_origin_links_exclusive'
    ) THEN
      ALTER TABLE public.debts DROP CONSTRAINT chk_debts_origin_links_exclusive;
    END IF;

    ALTER TABLE public.debts
      ADD CONSTRAINT chk_debts_origin_links_exclusive
      CHECK (
        NOT (origin_income_id IS NOT NULL AND origin_expense_id IS NOT NULL)
        AND (origin_income_id IS NULL OR debt_type = 'cash_borrowed')
        AND (origin_expense_id IS NULL OR debt_type IN ('money_lent', 'credit_purchase'))
      );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_debts_origin_income_unique
      ON public.debts(origin_income_id)
      WHERE origin_income_id IS NOT NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_debts_origin_expense_unique
      ON public.debts(origin_expense_id)
      WHERE origin_expense_id IS NOT NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_debts_idempotency
      ON public.debts(user_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
  END IF;

  -- Recreate bidirectional link FKs as ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED
  -- so triggers perform atomic cascade cleanup without RI_FKey_setnull_del firing first
  -- and without TM_SelfModified conflicts on debts/expenses/incomes/debt_repayments.
  IF pg_catalog.to_regclass('public.debts') IS NOT NULL
     AND pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
    PERFORM 1;
    DECLARE
      v_fk RECORD;
    BEGIN
      FOR v_fk IN
        SELECT c.conname, c.conrelid::regclass AS tbl
        FROM pg_constraint c
        WHERE c.contype = 'f'
          AND (
            (c.conrelid = 'public.debts'::regclass AND c.conname = 'fk_debts_origin_expense')
            OR (c.conrelid = 'public.expenses'::regclass AND EXISTS (
              SELECT 1 FROM pg_attribute a
              WHERE a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey) AND a.attname IN ('debt_origin_id', 'debt_repayment_id')
            ))
            OR (c.conrelid = 'public.debt_repayments'::regclass AND c.conname = 'fk_debt_repayments_linked_expense')
          )
      LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', v_fk.tbl, v_fk.conname);
      END LOOP;
    END;

    ALTER TABLE public.debts
      ADD CONSTRAINT fk_debts_origin_expense
      FOREIGN KEY (origin_expense_id)
      REFERENCES public.expenses(id)
      ON DELETE NO ACTION
      DEFERRABLE INITIALLY DEFERRED;

    ALTER TABLE public.expenses
      ADD CONSTRAINT fk_expenses_debt_origin
      FOREIGN KEY (debt_origin_id)
      REFERENCES public.debts(id)
      ON DELETE NO ACTION
      DEFERRABLE INITIALLY DEFERRED;

    IF pg_catalog.to_regclass('public.debt_repayments') IS NOT NULL THEN
      ALTER TABLE public.expenses
        ADD CONSTRAINT fk_expenses_debt_repayment
        FOREIGN KEY (debt_repayment_id)
        REFERENCES public.debt_repayments(id)
        ON DELETE NO ACTION
        DEFERRABLE INITIALLY DEFERRED;

      ALTER TABLE public.debt_repayments
        ADD CONSTRAINT fk_debt_repayments_linked_expense
        FOREIGN KEY (linked_expense_id)
        REFERENCES public.expenses(id)
        ON DELETE NO ACTION
        DEFERRABLE INITIALLY DEFERRED;
    END IF;
  END IF;

  IF pg_catalog.to_regclass('public.debts') IS NOT NULL
     AND pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
    DECLARE
      v_fk RECORD;
    BEGIN
      FOR v_fk IN
        SELECT c.conname, c.conrelid::regclass AS tbl
        FROM pg_constraint c
        WHERE c.contype = 'f'
          AND (
            (c.conrelid = 'public.debts'::regclass AND c.conname = 'fk_debts_origin_income')
            OR (c.conrelid = 'public.incomes'::regclass AND EXISTS (
              SELECT 1 FROM pg_attribute a
              WHERE a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey) AND a.attname IN ('debt_origin_id', 'debt_repayment_id')
            ))
            OR (c.conrelid = 'public.debt_repayments'::regclass AND c.conname = 'fk_debt_repayments_linked_income')
          )
      LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', v_fk.tbl, v_fk.conname);
      END LOOP;
    END;

    ALTER TABLE public.debts
      ADD CONSTRAINT fk_debts_origin_income
      FOREIGN KEY (origin_income_id)
      REFERENCES public.incomes(id)
      ON DELETE NO ACTION
      DEFERRABLE INITIALLY DEFERRED;

    ALTER TABLE public.incomes
      ADD CONSTRAINT fk_incomes_debt_origin
      FOREIGN KEY (debt_origin_id)
      REFERENCES public.debts(id)
      ON DELETE NO ACTION
      DEFERRABLE INITIALLY DEFERRED;

    IF pg_catalog.to_regclass('public.debt_repayments') IS NOT NULL THEN
      ALTER TABLE public.incomes
        ADD CONSTRAINT fk_incomes_debt_repayment
        FOREIGN KEY (debt_repayment_id)
        REFERENCES public.debt_repayments(id)
        ON DELETE NO ACTION
        DEFERRABLE INITIALLY DEFERRED;

      ALTER TABLE public.debt_repayments
        ADD CONSTRAINT fk_debt_repayments_linked_income
        FOREIGN KEY (linked_income_id)
        REFERENCES public.incomes(id)
        ON DELETE NO ACTION
        DEFERRABLE INITIALLY DEFERRED;
    END IF;
  END IF;
END $$;

-- ============================================================================
-- 4. SYNC & DELETE TRIGGERS (AVOIDING TM_SelfModified AND CLOBBERING NOTES)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.xos_sync_debt_to_origin_ledger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_reset TEXT;
  v_is_sync TEXT;
  v_prev_sync TEXT;
  v_exp_date_col TEXT;
  v_inc_date_col TEXT;
  v_next_title TEXT;
  v_prev_default_title TEXT;
  v_next_note TEXT;
  v_notes_changed BOOLEAN;
  v_person_changed BOOLEAN;
BEGIN
  v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  v_is_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);

  IF v_is_reset = 'true' OR v_is_sync = 'true' THEN
    RETURN NEW;
  END IF;

  -- Skip origin ledger writes when only archive/status/metadata changed
  IF NEW.person_name IS NOT DISTINCT FROM OLD.person_name
     AND NEW.original_amount IS NOT DISTINCT FROM OLD.original_amount
     AND NEW.debt_date IS NOT DISTINCT FROM OLD.debt_date
     AND NEW.item_title IS NOT DISTINCT FROM OLD.item_title
     AND NEW.expense_category IS NOT DISTINCT FROM OLD.expense_category
     AND NEW.notes IS NOT DISTINCT FROM OLD.notes THEN
    RETURN NEW;
  END IF;

  v_notes_changed := NEW.notes IS DISTINCT FROM OLD.notes;
  v_person_changed := NEW.person_name IS DISTINCT FROM OLD.person_name;

  IF NEW.debt_type = 'cash_borrowed'
     AND NEW.origin_income_id IS NOT NULL
     AND pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
    v_prev_sync := v_is_sync;
    BEGIN
      PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);

      SELECT CASE WHEN EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'incomes' AND column_name = 'income_date'
      ) THEN 'income_date' ELSE 'date' END
      INTO v_inc_date_col;

      v_prev_default_title := 'Debt Borrowed: ' || OLD.person_name;
      v_next_title := 'Debt Borrowed: ' || NEW.person_name;
      v_next_note := CASE
        WHEN btrim(COALESCE(NEW.notes, '')) <> '' THEN btrim(NEW.notes)
        ELSE 'Cash borrowed from ' || NEW.person_name
      END;

      EXECUTE format(
        'UPDATE public.incomes
         SET title = CASE
               WHEN $1 OR NULLIF(btrim(title), '''') IS NULL OR btrim(title) = $2
                 THEN $3
               ELSE title
             END,
             amount = $4,
             %I = $5,
             notes = CASE WHEN $6 THEN $7 ELSE COALESCE(NULLIF(btrim(notes), ''''), $7) END
         WHERE id = $8 AND user_id = $9',
        v_inc_date_col
      )
      USING v_person_changed, v_prev_default_title, v_next_title, NEW.original_amount, NEW.debt_date, v_notes_changed, v_next_note, NEW.origin_income_id, NEW.user_id;

      PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
      RAISE;
    END;
  ELSIF NEW.debt_type = 'money_lent'
        AND NEW.origin_expense_id IS NOT NULL
        AND pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
    v_prev_sync := v_is_sync;
    BEGIN
      PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);

      SELECT CASE WHEN EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'expense_date'
      ) THEN 'expense_date' ELSE 'date' END
      INTO v_exp_date_col;

      v_prev_default_title := 'Money Lent: ' || OLD.person_name;
      v_next_title := 'Money Lent: ' || NEW.person_name;
      v_next_note := CASE
        WHEN btrim(COALESCE(NEW.notes, '')) <> '' THEN btrim(NEW.notes)
        ELSE 'Money lent to ' || NEW.person_name
      END;

      EXECUTE format(
        'UPDATE public.expenses
         SET title = CASE
               WHEN $1 OR NULLIF(btrim(title), '''') IS NULL OR btrim(title) = $2
                 THEN $3
               ELSE title
             END,
             amount = $4,
             category = ''Debt'',
             %I = $5,
             notes = CASE WHEN $6 THEN $7 ELSE COALESCE(NULLIF(btrim(notes), ''''), $7) END
         WHERE id = $8 AND user_id = $9',
        v_exp_date_col
      )
      USING v_person_changed, v_prev_default_title, v_next_title, NEW.original_amount, NEW.debt_date, v_notes_changed, v_next_note, NEW.origin_expense_id, NEW.user_id;

      PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
      RAISE;
    END;
  ELSIF NEW.debt_type = 'credit_purchase'
        AND NEW.origin_expense_id IS NOT NULL
        AND pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
    v_prev_sync := v_is_sync;
    BEGIN
      PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);

      SELECT CASE WHEN EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'expense_date'
      ) THEN 'expense_date' ELSE 'date' END
      INTO v_exp_date_col;

      v_next_title := COALESCE(NEW.item_title, 'Credit Purchase: ' || NEW.person_name);
      v_next_note := CASE
        WHEN btrim(COALESCE(NEW.notes, '')) <> '' THEN btrim(NEW.notes)
        ELSE 'Credit purchase from ' || NEW.person_name
      END;

      EXECUTE format(
        'UPDATE public.expenses
         SET title = $1,
             amount = $2,
             category = COALESCE($3, category),
             %I = $4,
             notes = CASE WHEN $5 THEN $6 ELSE COALESCE(NULLIF(btrim(notes), ''''), $6) END
         WHERE id = $7 AND user_id = $8',
        v_exp_date_col
      )
      USING v_next_title, NEW.original_amount, NEW.expense_category, NEW.debt_date, v_notes_changed, v_next_note, NEW.origin_expense_id, NEW.user_id;

      PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
      RAISE;
    END;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_xos_sync_debt_to_origin_ledger ON public.debts;
CREATE TRIGGER trg_xos_sync_debt_to_origin_ledger
  AFTER UPDATE ON public.debts
  FOR EACH ROW EXECUTE FUNCTION public.xos_sync_debt_to_origin_ledger();

-- Skip rewriting debt status on debt_repayments deletion when the parent debt itself is being deleted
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
  v_deleting_debt_id TEXT;
  v_target_debt_id UUID;
  v_orig NUMERIC(12, 2);
  v_total_paid NUMERIC(12, 2);
  v_next_status TEXT;
BEGIN
  v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  v_is_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);
  v_deleting_debt_id := pg_catalog.current_setting('app.ovelis_deleting_debt_id', true);

  IF v_is_reset = 'true' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.debt_id = NEW.debt_id AND OLD.amount = NEW.amount THEN
    RETURN NEW;
  END IF;

  v_target_debt_id := COALESCE(NEW.debt_id, OLD.debt_id);

  IF v_deleting_debt_id IS NOT NULL AND v_deleting_debt_id = v_target_debt_id::text THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT original_amount INTO v_orig
  FROM public.debts
  WHERE id = v_target_debt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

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

  v_prev_sync := v_is_sync;
  BEGIN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);
    UPDATE public.debts
    SET status = v_next_status,
        updated_at = NOW()
    WHERE id = v_target_debt_id;
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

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

-- Two-phase cleanup for direct DELETE FROM public.debts:
--   BEFORE DELETE cleans repayment expenses/incomes & debt_repayments (skipping debt UPDATE via ovelis_deleting_debt_id)
--   AFTER DELETE cleans origin expenses/incomes (after the debts row is deleted, avoiding FK ON DELETE SET NULL TM_SelfModified)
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
  v_prev_deleting TEXT;
BEGIN
  v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  v_is_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);

  IF v_is_reset = 'true' OR v_is_sync = 'true' THEN
    RETURN OLD;
  END IF;

  v_prev_sync := v_is_sync;
  v_prev_deleting := pg_catalog.current_setting('app.ovelis_deleting_debt_id', true);
  BEGIN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);
    PERFORM pg_catalog.set_config('app.ovelis_deleting_debt_id', OLD.id::text, true);

    PERFORM 1
    FROM public.debt_repayments
    WHERE debt_id = OLD.id AND user_id = OLD.user_id
    FOR UPDATE;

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

    PERFORM pg_catalog.set_config('app.ovelis_deleting_debt_id', COALESCE(v_prev_deleting, ''), true);
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_deleting_debt_id', COALESCE(v_prev_deleting, ''), true);
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

  RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION public.xos_cleanup_debt_after_delete()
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
          debt_origin_id = OLD.id
          OR (OLD.origin_expense_id IS NOT NULL AND id = OLD.origin_expense_id)
        );
    END IF;

    IF pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
      DELETE FROM public.incomes
      WHERE user_id = OLD.user_id
        AND (
          debt_origin_id = OLD.id
          OR (OLD.origin_income_id IS NOT NULL AND id = OLD.origin_income_id)
        );
    END IF;

    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_xos_cleanup_debt_after_delete ON public.debts;
CREATE TRIGGER trg_xos_cleanup_debt_after_delete
  AFTER DELETE ON public.debts
  FOR EACH ROW EXECUTE FUNCTION public.xos_cleanup_debt_after_delete();

-- ============================================================================
-- 5. GUARD LINKED ORIGIN & REPAYMENT EXPENSES / INCOMES BIDIRECTIONALLY
-- ============================================================================

CREATE OR REPLACE FUNCTION public.xos_guard_linked_ledger_before()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_reset TEXT;
  v_is_sync TEXT;
  v_paid NUMERIC(12, 2);
  v_origin_debt_type TEXT;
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
    IF NEW.debt_origin_id IS NOT NULL THEN
      RAISE EXCEPTION 'Debt-originated transactions must be created through xos_create_debt_with_accounting.';
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF OLD.debt_repayment_id IS DISTINCT FROM NEW.debt_repayment_id THEN
    RAISE EXCEPTION 'Cannot manually attach or detach a debt repayment link.';
  END IF;

  IF OLD.debt_origin_id IS DISTINCT FROM NEW.debt_origin_id THEN
    RAISE EXCEPTION 'Cannot manually attach or detach a debt origin link.';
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

    IF TG_TABLE_NAME = 'expenses' THEN
      IF btrim(COALESCE(to_jsonb(NEW)->>'category', '')) <> 'Debt' THEN
        RAISE EXCEPTION 'Debt-linked expense category must remain Debt.';
      END IF;
    ELSIF TG_TABLE_NAME = 'incomes' THEN
      IF btrim(COALESCE(to_jsonb(NEW)->>'source', '')) <> 'Debt Collection' THEN
        RAISE EXCEPTION 'Debt-linked income source must remain Debt Collection.';
      END IF;
    END IF;
  END IF;

  IF OLD.debt_origin_id IS NOT NULL THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'Cannot change owner of a debt-originated transaction.';
    END IF;

    IF btrim(COALESCE(NEW.title, '')) = '' THEN
      RAISE EXCEPTION 'Transaction title is required.';
    END IF;

    IF NEW.amount IS NULL
       OR NEW.amount = 'NaN'::numeric
       OR NEW.amount = 'Infinity'::numeric
       OR NEW.amount = '-Infinity'::numeric
       OR ROUND(NEW.amount, 2) <= 0 THEN
      RAISE EXCEPTION 'Transaction amount must be a finite number greater than zero.';
    END IF;

    -- Serialize with concurrent repayments on the parent debt before checking category/paid total
    SELECT debt_type
    INTO v_origin_debt_type
    FROM public.debts
    WHERE id = OLD.debt_origin_id AND user_id = NEW.user_id
    FOR UPDATE;

    IF TG_TABLE_NAME = 'incomes' THEN
      IF btrim(COALESCE(to_jsonb(NEW)->>'source', '')) <> 'Debt Borrowed' THEN
        RAISE EXCEPTION 'Cash Borrowed income source must remain Debt Borrowed.';
      END IF;
    ELSIF TG_TABLE_NAME = 'expenses' THEN
      IF btrim(COALESCE(to_jsonb(NEW)->>'category', '')) = '' THEN
        RAISE EXCEPTION 'Expense category is required.';
      END IF;
      IF v_origin_debt_type = 'money_lent' THEN
        IF btrim(COALESCE(to_jsonb(NEW)->>'category', '')) <> 'Debt' THEN
          RAISE EXCEPTION 'Money Lent expense category must remain Debt.';
        END IF;
      ELSE
        IF lower(btrim(COALESCE(to_jsonb(NEW)->>'category', ''))) = 'debt' THEN
          RAISE EXCEPTION 'Credit Purchase expense category cannot be Debt; choose the actual item expense category.';
        END IF;
      END IF;
    END IF;

    SELECT COALESCE(ROUND(SUM(amount), 2), 0.00)
    INTO v_paid
    FROM public.debt_repayments
    WHERE debt_id = OLD.debt_origin_id;

    IF ROUND(NEW.amount, 2) < v_paid THEN
      RAISE EXCEPTION 'Amount cannot be lower than the amount already repaid (%).', v_paid;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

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
  v_prev_deleting TEXT;
  v_rep_id UUID;
  v_rep_debt_id UUID;
  v_origin_debt_id UUID;
  v_origin_debt_type TEXT;
  v_new_date DATE;
BEGIN
  v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  v_is_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);

  IF v_is_reset = 'true' OR v_is_sync = 'true' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_rep_id := OLD.debt_repayment_id;
  v_origin_debt_id := OLD.debt_origin_id;

  IF v_rep_id IS NULL AND v_origin_debt_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_prev_sync := v_is_sync;
  v_prev_deleting := pg_catalog.current_setting('app.ovelis_deleting_debt_id', true);
  BEGIN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);

    IF v_rep_id IS NOT NULL THEN
      SELECT debt_id INTO v_rep_debt_id
      FROM public.debt_repayments
      WHERE id = v_rep_id AND user_id = OLD.user_id;

      IF v_rep_debt_id IS NOT NULL THEN
        PERFORM 1 FROM public.debts
        WHERE id = v_rep_debt_id AND user_id = OLD.user_id
        FOR UPDATE;
      END IF;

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
          notes = btrim(COALESCE(NEW.notes, '')),
          updated_at = NOW()
        WHERE id = v_rep_id AND user_id = NEW.user_id;
      END IF;
    END IF;

    IF v_origin_debt_id IS NOT NULL THEN
      SELECT debt_type
      INTO v_origin_debt_type
      FROM public.debts
      WHERE id = v_origin_debt_id AND user_id = COALESCE(NEW.user_id, OLD.user_id)
      FOR UPDATE;

      IF TG_OP = 'DELETE' THEN
        PERFORM pg_catalog.set_config('app.ovelis_deleting_debt_id', v_origin_debt_id::text, true);

        PERFORM 1 FROM public.debt_repayments
        WHERE debt_id = v_origin_debt_id AND user_id = OLD.user_id
        FOR UPDATE;

        IF pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
          DELETE FROM public.incomes
          WHERE user_id = OLD.user_id
            AND debt_repayment_id IN (
              SELECT id FROM public.debt_repayments WHERE debt_id = v_origin_debt_id AND user_id = OLD.user_id
            );
        END IF;

        DELETE FROM public.expenses
        WHERE user_id = OLD.user_id
          AND id <> OLD.id
          AND debt_repayment_id IN (
            SELECT id FROM public.debt_repayments WHERE debt_id = v_origin_debt_id AND user_id = OLD.user_id
          );

        DELETE FROM public.debt_repayments
        WHERE debt_id = v_origin_debt_id AND user_id = OLD.user_id;

        DELETE FROM public.debts
        WHERE id = v_origin_debt_id AND user_id = OLD.user_id;
      ELSE
        v_new_date := COALESCE(
          NULLIF(to_jsonb(NEW)->>'expense_date', '')::date,
          NULLIF(to_jsonb(NEW)->>'date', '')::date,
          CURRENT_DATE
        );

        IF v_origin_debt_type = 'money_lent' THEN
          UPDATE public.debts
          SET
            original_amount = ROUND(NEW.amount, 2),
            debt_date = v_new_date,
            notes = btrim(COALESCE(NEW.notes, '')),
            updated_at = NOW()
          WHERE id = v_origin_debt_id AND user_id = NEW.user_id;
        ELSE
          UPDATE public.debts
          SET
            original_amount = ROUND(NEW.amount, 2),
            debt_date = v_new_date,
            item_title = btrim(NEW.title),
            expense_category = btrim(NEW.category),
            notes = btrim(COALESCE(NEW.notes, '')),
            updated_at = NOW()
          WHERE id = v_origin_debt_id AND user_id = NEW.user_id;
        END IF;
      END IF;
    END IF;

    PERFORM pg_catalog.set_config('app.ovelis_deleting_debt_id', COALESCE(v_prev_deleting, ''), true);
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_deleting_debt_id', COALESCE(v_prev_deleting, ''), true);
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

  RETURN COALESCE(NEW, OLD);
END;
$$;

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
  v_prev_deleting TEXT;
  v_rep_id UUID;
  v_rep_debt_id UUID;
  v_origin_debt_id UUID;
  v_new_date DATE;
BEGIN
  v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  v_is_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);

  IF v_is_reset = 'true' OR v_is_sync = 'true' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_rep_id := OLD.debt_repayment_id;
  v_origin_debt_id := OLD.debt_origin_id;

  IF v_rep_id IS NULL AND v_origin_debt_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_prev_sync := v_is_sync;
  v_prev_deleting := pg_catalog.current_setting('app.ovelis_deleting_debt_id', true);
  BEGIN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);

    IF v_rep_id IS NOT NULL THEN
      SELECT debt_id INTO v_rep_debt_id
      FROM public.debt_repayments
      WHERE id = v_rep_id AND user_id = OLD.user_id;

      IF v_rep_debt_id IS NOT NULL THEN
        PERFORM 1 FROM public.debts
        WHERE id = v_rep_debt_id AND user_id = OLD.user_id
        FOR UPDATE;
      END IF;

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
          notes = btrim(COALESCE(NEW.notes, '')),
          updated_at = NOW()
        WHERE id = v_rep_id AND user_id = NEW.user_id;
      END IF;
    END IF;

    IF v_origin_debt_id IS NOT NULL THEN
      PERFORM 1 FROM public.debts
      WHERE id = v_origin_debt_id AND user_id = COALESCE(NEW.user_id, OLD.user_id)
      FOR UPDATE;

      IF TG_OP = 'DELETE' THEN
        PERFORM pg_catalog.set_config('app.ovelis_deleting_debt_id', v_origin_debt_id::text, true);

        PERFORM 1 FROM public.debt_repayments
        WHERE debt_id = v_origin_debt_id AND user_id = OLD.user_id
        FOR UPDATE;

        IF pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
          DELETE FROM public.expenses
          WHERE user_id = OLD.user_id
            AND debt_repayment_id IN (
              SELECT id FROM public.debt_repayments WHERE debt_id = v_origin_debt_id AND user_id = OLD.user_id
            );
        END IF;

        DELETE FROM public.incomes
        WHERE user_id = OLD.user_id
          AND id <> OLD.id
          AND debt_repayment_id IN (
            SELECT id FROM public.debt_repayments WHERE debt_id = v_origin_debt_id AND user_id = OLD.user_id
          );

        DELETE FROM public.debt_repayments
        WHERE debt_id = v_origin_debt_id AND user_id = OLD.user_id;

        DELETE FROM public.debts
        WHERE id = v_origin_debt_id AND user_id = OLD.user_id;
      ELSE
        v_new_date := COALESCE(
          NULLIF(to_jsonb(NEW)->>'income_date', '')::date,
          NULLIF(to_jsonb(NEW)->>'date', '')::date,
          CURRENT_DATE
        );

        UPDATE public.debts
        SET
          original_amount = ROUND(NEW.amount, 2),
          debt_date = v_new_date,
          notes = btrim(COALESCE(NEW.notes, '')),
          updated_at = NOW()
        WHERE id = v_origin_debt_id AND user_id = NEW.user_id;
      END IF;
    END IF;

    PERFORM pg_catalog.set_config('app.ovelis_deleting_debt_id', COALESCE(v_prev_deleting, ''), true);
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_deleting_debt_id', COALESCE(v_prev_deleting, ''), true);
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

  RETURN COALESCE(NEW, OLD);
END;
$$;

-- Self-contained repayment guard so migration never relies on prior xos_guard_debt_repayment_before() definition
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

  NEW.notes := btrim(COALESCE(NEW.notes, ''));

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

-- Ensure all debt, debt_repayments, expense, and income triggers are idempotently bound
DO $$
BEGIN
  IF pg_catalog.to_regclass('public.debts') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_xos_guard_debt_update ON public.debts;
    CREATE TRIGGER trg_xos_guard_debt_update
      BEFORE INSERT OR UPDATE ON public.debts
      FOR EACH ROW EXECUTE FUNCTION public.xos_guard_debt_update();

    DROP TRIGGER IF EXISTS trg_xos_cleanup_debt_before_delete ON public.debts;
    CREATE TRIGGER trg_xos_cleanup_debt_before_delete
      BEFORE DELETE ON public.debts
      FOR EACH ROW EXECUTE FUNCTION public.xos_cleanup_debt_before_delete();
  END IF;

  IF pg_catalog.to_regclass('public.debt_repayments') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_sync_debt_status ON public.debt_repayments;

    DROP TRIGGER IF EXISTS trg_xos_guard_debt_repayment_before ON public.debt_repayments;
    CREATE TRIGGER trg_xos_guard_debt_repayment_before
      BEFORE INSERT OR UPDATE OR DELETE ON public.debt_repayments
      FOR EACH ROW EXECUTE FUNCTION public.xos_guard_debt_repayment_before();

    DROP TRIGGER IF EXISTS trg_xos_sync_debt_after_repayment ON public.debt_repayments;
    CREATE TRIGGER trg_xos_sync_debt_after_repayment
      AFTER INSERT OR UPDATE OR DELETE ON public.debt_repayments
      FOR EACH ROW EXECUTE FUNCTION public.xos_sync_debt_after_repayment();
  END IF;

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
-- 6. ATOMIC IDEMPOTENT DEBT CREATION, REPAYMENT & DELETE RPCs
--    Canonical lock hierarchy across all RPCs:
--      1. public.debts FOR UPDATE
--      2. public.debt_repayments FOR UPDATE
--      3. public.expenses / public.incomes
-- ============================================================================

DROP FUNCTION IF EXISTS public.xos_create_debt_with_accounting(
  TEXT, TEXT, TEXT, NUMERIC, DATE, DATE, TEXT, TEXT, TEXT, TEXT
);

CREATE OR REPLACE FUNCTION public.xos_create_debt_with_accounting(
  p_person_name TEXT,
  p_direction TEXT,
  p_debt_type TEXT DEFAULT NULL,
  p_original_amount NUMERIC DEFAULT NULL,
  p_debt_date DATE DEFAULT NULL,
  p_due_date DATE DEFAULT NULL,
  p_notes TEXT DEFAULT '',
  p_item_title TEXT DEFAULT NULL,
  p_expense_category TEXT DEFAULT NULL,
  p_payment_method TEXT DEFAULT 'Credit Card',
  p_debt_time TIME DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_person TEXT := btrim(COALESCE(p_person_name, ''));
  v_direction TEXT := CASE WHEN p_direction = 'receive' THEN 'receive' ELSE 'pay' END;
  v_debt_type TEXT;
  v_amount NUMERIC(12, 2);
  v_notes TEXT := btrim(COALESCE(p_notes, ''));
  v_item_title TEXT := NULLIF(btrim(COALESCE(p_item_title, '')), '');
  v_category TEXT := COALESCE(NULLIF(btrim(COALESCE(p_expense_category, '')), ''), 'Other');
  v_method TEXT := left(COALESCE(NULLIF(btrim(COALESCE(p_payment_method, '')), ''), 'Credit Card'), 30);
  v_time TIME := COALESCE(p_debt_time, '12:00:00'::time);
  v_idem TEXT := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
  v_debt RECORD;
  v_income_id UUID := NULL;
  v_expense_id UUID := NULL;
  v_income_json JSONB := NULL;
  v_expense_json JSONB := NULL;
  v_inc_date_col TEXT;
  v_inc_time_col TEXT;
  v_exp_date_col TEXT;
  v_exp_time_col TEXT;
  v_prev_sync TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF char_length(v_person) = 0 OR char_length(v_person) > 160 THEN
    RAISE EXCEPTION 'Person or lender/borrower name is required.';
  END IF;

  IF p_original_amount IS NULL
     OR p_original_amount = 'NaN'::numeric
     OR p_original_amount = 'Infinity'::numeric
     OR p_original_amount = '-Infinity'::numeric THEN
    RAISE EXCEPTION 'Debt amount must be a valid finite number.';
  END IF;

  v_amount := ROUND(p_original_amount, 2);
  IF v_amount <= 0 OR v_amount > 9999999999.99 THEN
    RAISE EXCEPTION 'Debt amount must be greater than zero.';
  END IF;

  IF p_debt_date IS NULL THEN
    RAISE EXCEPTION 'Please provide a valid date.';
  END IF;

  IF v_idem IS NOT NULL AND char_length(v_idem) > 160 THEN
    RAISE EXCEPTION 'Idempotency key is too long.';
  END IF;

  IF v_direction = 'receive' THEN
    v_debt_type := COALESCE(NULLIF(btrim(COALESCE(p_debt_type, '')), ''), 'receivable');
    IF v_debt_type NOT IN ('money_lent', 'item_debt', 'receivable') THEN
      RAISE EXCEPTION 'Invalid receivable debt type.';
    END IF;
  ELSE
    v_debt_type := COALESCE(NULLIF(btrim(COALESCE(p_debt_type, '')), ''), 'legacy');
    IF v_debt_type NOT IN ('cash_borrowed', 'item_debt', 'credit_purchase', 'legacy') THEN
      RAISE EXCEPTION 'Invalid payable debt type.';
    END IF;
  END IF;

  IF v_debt_type = 'item_debt' THEN
    IF v_item_title IS NULL THEN
      RAISE EXCEPTION 'Item name is required for item purchase debts.';
    END IF;
    IF char_length(v_item_title) > 200 THEN
      v_item_title := left(v_item_title, 200);
    END IF;
    IF NULLIF(btrim(COALESCE(p_expense_category, '')), '') IS NULL
       OR lower(v_category) IN ('debt', 'money') THEN
      RAISE EXCEPTION 'Item debt category must be a valid item category instead of Money or Debt.';
    END IF;
  ELSIF v_debt_type = 'credit_purchase' THEN
    IF lower(v_category) = 'debt' THEN
      RAISE EXCEPTION 'Credit Purchase expense category cannot be Debt; choose the actual item expense category.';
    END IF;
    v_item_title := COALESCE(v_item_title, 'Credit Purchase: ' || v_person);
    IF char_length(v_item_title) > 200 THEN
      v_item_title := left(v_item_title, 200);
    END IF;
  ELSE
    v_item_title := NULL;
    v_category := NULL;
  END IF;

  IF v_idem IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_uid::text || ':debt:' || v_idem));

    SELECT *
    INTO v_debt
    FROM public.debts
    WHERE user_id = v_uid
      AND idempotency_key = v_idem
    LIMIT 1;

    IF FOUND THEN
      IF v_debt.origin_income_id IS NOT NULL THEN
        SELECT to_jsonb(i.*) INTO v_income_json
        FROM public.incomes i
        WHERE i.id = v_debt.origin_income_id AND i.user_id = v_uid;
      END IF;
      IF v_debt.origin_expense_id IS NOT NULL THEN
        SELECT to_jsonb(e.*) INTO v_expense_json
        FROM public.expenses e
        WHERE e.id = v_debt.origin_expense_id AND e.user_id = v_uid;
      END IF;

      RETURN jsonb_build_object(
        'debt', to_jsonb(v_debt),
        'income', v_income_json,
        'expense', v_expense_json,
        'idempotent_replay', true
      );
    END IF;
  END IF;

  v_prev_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);
  BEGIN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);

    INSERT INTO public.debts (
      user_id,
      person_name,
      direction,
      debt_type,
      original_amount,
      debt_date,
      due_date,
      notes,
      item_title,
      expense_category,
      status,
      is_archived,
      idempotency_key
    )
    VALUES (
      v_uid,
      v_person,
      v_direction,
      v_debt_type,
      v_amount,
      p_debt_date,
      p_due_date,
      v_notes,
      v_item_title,
      v_category,
      'Pending',
      false,
      v_idem
    )
    RETURNING * INTO v_debt;

    IF v_debt_type = 'cash_borrowed' THEN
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
        'INSERT INTO public.incomes (user_id, title, amount, source, %I, %I, notes, debt_origin_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, to_jsonb(incomes.*)',
        v_inc_date_col, v_inc_time_col
      )
      INTO v_income_id, v_income_json
      USING
        v_uid,
        'Debt Borrowed: ' || v_person,
        v_amount,
        'Debt Borrowed',
        p_debt_date,
        v_time,
        CASE WHEN v_notes <> '' THEN v_notes ELSE 'Cash borrowed from ' || v_person END,
        v_debt.id;

      UPDATE public.debts
      SET origin_income_id = v_income_id, updated_at = NOW()
      WHERE id = v_debt.id
      RETURNING * INTO v_debt;
    ELSIF v_debt_type = 'money_lent' THEN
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
        'INSERT INTO public.expenses (user_id, title, amount, category, %I, %I, payment_method, notes, debt_origin_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, to_jsonb(expenses.*)',
        v_exp_date_col, v_exp_time_col
      )
      INTO v_expense_id, v_expense_json
      USING
        v_uid,
        'Money Lent: ' || v_person,
        v_amount,
        'Debt',
        p_debt_date,
        v_time,
        v_method,
        CASE WHEN v_notes <> '' THEN v_notes ELSE 'Money lent to ' || v_person END,
        v_debt.id;

      UPDATE public.debts
      SET origin_expense_id = v_expense_id, updated_at = NOW()
      WHERE id = v_debt.id
      RETURNING * INTO v_debt;
    ELSIF v_debt_type = 'credit_purchase' THEN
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
        'INSERT INTO public.expenses (user_id, title, amount, category, %I, %I, payment_method, notes, debt_origin_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, to_jsonb(expenses.*)',
        v_exp_date_col, v_exp_time_col
      )
      INTO v_expense_id, v_expense_json
      USING
        v_uid,
        v_item_title,
        v_amount,
        v_category,
        p_debt_date,
        v_time,
        v_method,
        CASE WHEN v_notes <> '' THEN v_notes ELSE 'Credit purchase from ' || v_person END,
        v_debt.id;

      UPDATE public.debts
      SET origin_expense_id = v_expense_id, updated_at = NOW()
      WHERE id = v_debt.id
      RETURNING * INTO v_debt;
    END IF;

    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

  RETURN jsonb_build_object(
    'debt', to_jsonb(v_debt),
    'income', v_income_json,
    'expense', v_expense_json,
    'idempotent_replay', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.xos_create_debt_with_accounting(
  TEXT, TEXT, TEXT, NUMERIC, DATE, DATE, TEXT, TEXT, TEXT, TEXT, TIME, TEXT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_create_debt_with_accounting(
  TEXT, TEXT, TEXT, NUMERIC, DATE, DATE, TEXT, TEXT, TEXT, TEXT, TIME, TEXT
) TO authenticated;

-- Repayment & collection RPC (no duplicate Expense/Income for cash_borrowed & credit_purchase)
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
  v_method TEXT := left(COALESCE(NULLIF(btrim(COALESCE(p_payment_method, '')), ''), 'Cash'), 30);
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

  SELECT *
  INTO v_debt
  FROM public.debts
  WHERE id = p_debt_id AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debt record not found.';
  END IF;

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

    IF COALESCE(v_debt.debt_type, '') = 'item_debt' THEN
      -- Item / Purchase debts stay strictly inside the Debt module (no Expense or Income rows).
      NULL;
    ELSIF v_debt.direction = 'pay' THEN
      -- Cash Borrowed (Money to Pay) and Legacy payables create a linked 'Debt' expense upon repayment;
      -- historical credit_purchase (if any) settles balance without duplicating origin Expense.
      IF COALESCE(v_debt.debt_type, 'legacy') IN ('cash_borrowed', 'legacy') THEN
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
      END IF;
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

-- Canonical lock order fix: lock parent public.debts BEFORE locking public.debt_repayments
CREATE OR REPLACE FUNCTION public.xos_delete_debt_transaction(p_repayment_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_debt_id UUID;
  v_rep RECORD;
  v_debt RECORD;
  v_prev_sync TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF p_repayment_id IS NULL THEN
    RAISE EXCEPTION 'Repayment ID is required.';
  END IF;

  SELECT debt_id INTO v_debt_id
  FROM public.debt_repayments
  WHERE id = p_repayment_id AND user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debt repayment transaction not found.';
  END IF;

  SELECT * INTO v_debt
  FROM public.debts
  WHERE id = v_debt_id AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debt record not found.';
  END IF;

  SELECT * INTO v_rep
  FROM public.debt_repayments
  WHERE id = p_repayment_id AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debt repayment transaction not found.';
  END IF;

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
  WHERE id = v_debt_id AND user_id = v_uid;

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

-- Atomic debt deletion in canonical lock order; deletes debts row before origin ledger
-- rows so fk_debts_origin_* ON DELETE SET NULL never triggers TM_SelfModified.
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
  v_prev_deleting TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF p_debt_id IS NULL THEN
    RAISE EXCEPTION 'Debt ID is required.';
  END IF;

  SELECT * INTO v_debt
  FROM public.debts
  WHERE id = p_debt_id AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debt record not found.';
  END IF;

  -- Lock child repayments deterministically before deleting linked ledger items
  PERFORM 1
  FROM public.debt_repayments
  WHERE debt_id = p_debt_id AND user_id = v_uid
  FOR UPDATE;

  v_prev_sync := pg_catalog.current_setting('app.ovelis_debt_sync', true);
  v_prev_deleting := pg_catalog.current_setting('app.ovelis_deleting_debt_id', true);
  BEGIN
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', 'true', true);
    PERFORM pg_catalog.set_config('app.ovelis_deleting_debt_id', p_debt_id::text, true);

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

    IF pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
      DELETE FROM public.expenses
      WHERE user_id = v_uid
        AND (
          debt_origin_id = p_debt_id
          OR (v_debt.origin_expense_id IS NOT NULL AND id = v_debt.origin_expense_id)
        );
    END IF;

    IF pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
      DELETE FROM public.incomes
      WHERE user_id = v_uid
        AND (
          debt_origin_id = p_debt_id
          OR (v_debt.origin_income_id IS NOT NULL AND id = v_debt.origin_income_id)
        );
    END IF;

    PERFORM pg_catalog.set_config('app.ovelis_deleting_debt_id', COALESCE(v_prev_deleting, ''), true);
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.ovelis_deleting_debt_id', COALESCE(v_prev_deleting, ''), true);
    PERFORM pg_catalog.set_config('app.ovelis_debt_sync', COALESCE(v_prev_sync, ''), true);
    RAISE;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'deleted_debt_id', p_debt_id,
    'deleted_origin_income_id', v_debt.origin_income_id,
    'deleted_origin_expense_id', v_debt.origin_expense_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.xos_delete_debt(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_delete_debt(UUID) TO authenticated;

-- Revoke direct execute privileges from all internal trigger functions
REVOKE ALL ON FUNCTION public.xos_guard_debt_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_guard_debt_repayment_before() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_sync_debt_to_origin_ledger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_sync_debt_after_repayment() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_cleanup_debt_before_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_cleanup_debt_after_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_guard_linked_ledger_before() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_sync_debt_from_expense() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.xos_sync_debt_from_income() FROM PUBLIC, anon, authenticated;
