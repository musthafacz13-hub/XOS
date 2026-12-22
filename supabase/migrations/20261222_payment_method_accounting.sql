-- ============================================================================
-- Migration: 20261222_payment_method_accounting.sql
-- Description:
--   Forward-only, strictly additive migration to support accurate Payment Method
--   account routing across Income, Expenses, and Account Transfers (including
--   Credit Card repayments without double-counting expenses or creating fake income):
--
--   1. Adds nullable public.incomes.payment_method TEXT (no NOT NULL, NO historical
--      backfill) with a NOT VALID check constraint preventing 'Credit Card' income.
--      Historical rows with NULL payment_method remain untouched and are handled
--      at calculation time via the documented 'cash' fallback.
--   2. Creates public.account_transfers with strict ownership RLS policies,
--      distinct-account check, positive finite amount check, partial unique
--      idempotency index, and user+date index.
--   3. Creates atomic SECURITY DEFINER RPC public.xos_record_account_transfer(...)
--      with SET search_path = '', advisory-lock serialization for Credit Card
--      overpayment protection, idempotency replay, and restricted grants.
--   4. Safely updates public.xos_create_debt_with_accounting and
--      public.xos_record_debt_transaction (preserving exact signatures) so newly
--      created Debt Borrowed and Debt Collection income entries store their
--      sanitized non-'Credit Card' payment_method when the column exists.
--   5. Safely updates public.xos_reset_user_data() to clear user-owned rows from
--      public.account_transfers alongside all existing user modules.
-- ============================================================================

-- 1. Nullable payment_method column on public.incomes (no historical overwrite)
ALTER TABLE public.incomes
  ADD COLUMN IF NOT EXISTS payment_method TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_incomes_payment_method_valid'
      AND conrelid = 'public.incomes'::regclass
  ) THEN
    ALTER TABLE public.incomes
      ADD CONSTRAINT chk_incomes_payment_method_valid
      CHECK (
        payment_method IS NULL
        OR payment_method IN ('Cash', 'Bank Transfer', 'Digital Wallet', 'Debit Card')
      ) NOT VALID;
  END IF;
END $$;

-- 2. Account transfers table (covers Bank <-> Cash <-> Wallet and Credit Card repayments)
CREATE TABLE IF NOT EXISTS public.account_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  from_account TEXT NOT NULL,
  to_account TEXT NOT NULL,
  amount NUMERIC(12, 2) NOT NULL,
  transfer_date DATE NOT NULL,
  transfer_time TIME,
  notes TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_account_transfers_from_valid
    CHECK (from_account IN ('cash', 'bank', 'digital_wallet', 'credit_card')),
  CONSTRAINT chk_account_transfers_to_valid
    CHECK (to_account IN ('cash', 'bank', 'digital_wallet', 'credit_card')),
  CONSTRAINT chk_account_transfers_distinct
    CHECK (from_account <> to_account),
  CONSTRAINT chk_account_transfers_amount_positive
    CHECK (amount > 0 AND amount <= 9999999999.99),
  CONSTRAINT chk_account_transfers_notes_len
    CHECK (char_length(notes) <= 500),
  CONSTRAINT chk_account_transfers_idem_len
    CHECK (idempotency_key IS NULL OR (char_length(btrim(idempotency_key)) > 0 AND char_length(idempotency_key) <= 160))
);

CREATE INDEX IF NOT EXISTS idx_account_transfers_user_date
  ON public.account_transfers (user_id, transfer_date DESC, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_account_transfers_user_idempotency
  ON public.account_transfers (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE public.account_transfers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "account_transfers_select_own" ON public.account_transfers;
CREATE POLICY "account_transfers_select_own"
  ON public.account_transfers
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "account_transfers_insert_own" ON public.account_transfers;
CREATE POLICY "account_transfers_insert_own"
  ON public.account_transfers
  FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "account_transfers_update_own" ON public.account_transfers;
CREATE POLICY "account_transfers_update_own"
  ON public.account_transfers
  FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "account_transfers_delete_own" ON public.account_transfers;
CREATE POLICY "account_transfers_delete_own"
  ON public.account_transfers
  FOR DELETE
  TO authenticated
  USING (user_id = auth.uid());

REVOKE ALL ON TABLE public.account_transfers FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.account_transfers TO authenticated;

-- 3. Atomic RPC for recording an account transfer / Credit Card repayment
CREATE OR REPLACE FUNCTION public.xos_record_account_transfer(
  p_from_account TEXT,
  p_to_account TEXT,
  p_amount NUMERIC,
  p_transfer_date DATE,
  p_transfer_time TIME DEFAULT NULL,
  p_notes TEXT DEFAULT '',
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_from TEXT := lower(btrim(COALESCE(p_from_account, '')));
  v_to TEXT := lower(btrim(COALESCE(p_to_account, '')));
  v_amount NUMERIC(12, 2);
  v_notes TEXT := left(btrim(COALESCE(p_notes, '')), 500);
  v_idem TEXT := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
  v_existing RECORD;
  v_created RECORD;
  v_cc_charges NUMERIC(14, 2) := 0.00;
  v_cc_rep_transfers NUMERIC(14, 2) := 0.00;
  v_cc_rep_debts NUMERIC(14, 2) := 0.00;
  v_cc_outstanding NUMERIC(14, 2) := 0.00;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF v_from NOT IN ('cash', 'bank', 'digital_wallet', 'credit_card') THEN
    RAISE EXCEPTION 'Invalid source account.' USING ERRCODE = '22023';
  END IF;

  IF v_to NOT IN ('cash', 'bank', 'digital_wallet', 'credit_card') THEN
    RAISE EXCEPTION 'Invalid destination account.' USING ERRCODE = '22023';
  END IF;

  IF v_from = v_to THEN
    RAISE EXCEPTION 'Source and destination accounts must be different.' USING ERRCODE = '22023';
  END IF;

  IF p_amount IS NULL
     OR p_amount = 'NaN'::numeric
     OR p_amount = 'Infinity'::numeric
     OR p_amount = '-Infinity'::numeric THEN
    RAISE EXCEPTION 'Transfer amount must be a valid finite number.' USING ERRCODE = '22023';
  END IF;

  v_amount := ROUND(p_amount, 2);
  IF v_amount <= 0 OR v_amount > 9999999999.99 THEN
    RAISE EXCEPTION 'Transfer amount must be greater than zero.' USING ERRCODE = '22023';
  END IF;

  IF p_transfer_date IS NULL THEN
    RAISE EXCEPTION 'Transfer date is required.' USING ERRCODE = '22023';
  END IF;

  IF v_idem IS NOT NULL AND char_length(v_idem) > 160 THEN
    RAISE EXCEPTION 'Idempotency key is too long.' USING ERRCODE = '22023';
  END IF;

  -- Serialize per-user transfer checks (prevents concurrent double-spends and CC overpayments)
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_uid::text || ':account_transfer'));

  IF v_idem IS NOT NULL THEN
    SELECT *
    INTO v_existing
    FROM public.account_transfers
    WHERE user_id = v_uid
      AND idempotency_key = v_idem
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'transfer', to_jsonb(v_existing),
        'idempotent_replay', true
      );
    END IF;
  END IF;

  IF v_to = 'credit_card' THEN
    -- Compute Credit Card charges (Credit Card expenses + cash advances transferred out of credit_card)
    IF pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
      SELECT COALESCE(ROUND(SUM(e.amount), 2), 0.00)
      INTO v_cc_charges
      FROM public.expenses e
      WHERE e.user_id = v_uid
        AND lower(btrim(COALESCE(e.payment_method, ''))) = 'credit card';
    END IF;

    SELECT
      v_cc_charges + COALESCE(ROUND(SUM(t.amount), 2), 0.00)
    INTO v_cc_charges
    FROM public.account_transfers t
    WHERE t.user_id = v_uid
      AND t.from_account = 'credit_card';

    SELECT COALESCE(ROUND(SUM(t.amount), 2), 0.00)
    INTO v_cc_rep_transfers
    FROM public.account_transfers t
    WHERE t.user_id = v_uid
      AND t.to_account = 'credit_card';

    IF pg_catalog.to_regclass('public.debt_repayments') IS NOT NULL
       AND pg_catalog.to_regclass('public.debts') IS NOT NULL
       AND pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
      SELECT COALESCE(ROUND(SUM(dr.amount), 2), 0.00)
      INTO v_cc_rep_debts
      FROM public.debt_repayments dr
      JOIN public.debts d ON d.id = dr.debt_id AND d.user_id = v_uid
      JOIN public.expenses e ON e.id = d.origin_expense_id AND e.user_id = v_uid
      WHERE dr.user_id = v_uid
        AND dr.linked_expense_id IS NULL
        AND dr.linked_income_id IS NULL
        AND d.direction = 'pay'
        AND d.debt_type = 'credit_purchase'
        AND lower(btrim(COALESCE(e.payment_method, ''))) = 'credit card';
    END IF;

    v_cc_outstanding := GREATEST(0.00, v_cc_charges - (v_cc_rep_transfers + v_cc_rep_debts));
    IF v_amount > v_cc_outstanding THEN
      RAISE EXCEPTION 'Credit card repayment exceeds outstanding Credit Card balance (%).', v_cc_outstanding
        USING ERRCODE = '22023';
    END IF;
  END IF;

  INSERT INTO public.account_transfers (
    user_id,
    from_account,
    to_account,
    amount,
    transfer_date,
    transfer_time,
    notes,
    idempotency_key
  )
  VALUES (
    v_uid,
    v_from,
    v_to,
    v_amount,
    p_transfer_date,
    p_transfer_time,
    v_notes,
    v_idem
  )
  RETURNING * INTO v_created;

  RETURN jsonb_build_object(
    'transfer', to_jsonb(v_created),
    'idempotent_replay', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.xos_record_account_transfer(TEXT, TEXT, NUMERIC, DATE, TIME, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_record_account_transfer(TEXT, TEXT, NUMERIC, DATE, TIME, TEXT, TEXT) TO authenticated;

-- 4. Update debt accounting RPCs to persist sanitized non-'Credit Card' payment_method on incomes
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
  v_income_method TEXT;
  v_time TIME := COALESCE(p_debt_time, '12:00:00'::time);
  v_idem TEXT := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
  v_debt RECORD;
  v_income_id UUID := NULL;
  v_expense_id UUID := NULL;
  v_income_json JSONB := NULL;
  v_expense_json JSONB := NULL;
  v_inc_date_col TEXT;
  v_inc_time_col TEXT;
  v_inc_has_pm BOOLEAN := false;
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

  v_income_method := CASE
    WHEN v_method IN ('Cash', 'Bank Transfer', 'Digital Wallet', 'Debit Card') THEN v_method
    ELSE 'Cash'
  END;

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
        ) THEN 'income_time' ELSE 'time' END,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'incomes' AND column_name = 'payment_method'
        )
      INTO v_inc_date_col, v_inc_time_col, v_inc_has_pm;

      IF v_inc_has_pm THEN
        EXECUTE format(
          'INSERT INTO public.incomes (user_id, title, amount, source, %I, %I, payment_method, notes, debt_origin_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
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
          v_income_method,
          CASE WHEN v_notes <> '' THEN v_notes ELSE 'Cash borrowed from ' || v_person END,
          v_debt.id;
      ELSE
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
      END IF;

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
  v_income_method TEXT;
  v_notes TEXT := btrim(COALESCE(p_notes, ''));
  v_expense_id UUID := NULL;
  v_income_id UUID := NULL;
  v_expense_json JSONB := NULL;
  v_income_json JSONB := NULL;
  v_exp_date_col TEXT;
  v_exp_time_col TEXT;
  v_inc_date_col TEXT;
  v_inc_time_col TEXT;
  v_inc_has_pm BOOLEAN := false;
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

  v_income_method := CASE
    WHEN v_method IN ('Cash', 'Bank Transfer', 'Digital Wallet', 'Debit Card') THEN v_method
    ELSE 'Cash'
  END;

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
      NULL;
    ELSIF v_debt.direction = 'pay' THEN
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
        ) THEN 'income_time' ELSE 'time' END,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'incomes' AND column_name = 'payment_method'
        )
      INTO v_inc_date_col, v_inc_time_col, v_inc_has_pm;

      IF v_inc_has_pm THEN
        EXECUTE format(
          'INSERT INTO public.incomes (user_id, title, amount, source, %I, %I, payment_method, notes, debt_repayment_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id, to_jsonb(incomes.*)',
          v_inc_date_col, v_inc_time_col
        )
        INTO v_income_id, v_income_json
        USING v_uid, v_title, v_amount, 'Debt Collection', p_transaction_date, p_transaction_time, v_income_method, v_ledger_note, v_repayment.id;
      ELSE
        EXECUTE format(
          'INSERT INTO public.incomes (user_id, title, amount, source, %I, %I, notes, debt_repayment_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id, to_jsonb(incomes.*)',
          v_inc_date_col, v_inc_time_col
        )
        INTO v_income_id, v_income_json
        USING v_uid, v_title, v_amount, 'Debt Collection', p_transaction_date, p_transaction_time, v_ledger_note, v_repayment.id;
      END IF;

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

-- 5. Update xos_reset_user_data() to clear account_transfers alongside existing user tables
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

  IF pg_catalog.to_regclass('public.monthly_expense_suggestion_logs') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.monthly_expense_suggestion_logs WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.monthly_expense_prompt_states') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.monthly_expense_prompt_states WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.monthly_expense_suggestions') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.monthly_expense_suggestions WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.app_update_reads') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.app_update_reads WHERE user_id = $1' USING v_uid;
  END IF;
  IF pg_catalog.to_regclass('public.account_transfers') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.account_transfers WHERE user_id = $1' USING v_uid;
  END IF;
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
