-- ============================================================================
-- Migration: 20261224_savings_source_account.sql
-- Description:
--   Forward-only, non-destructive migration adding source-account attribution
--   to public.savings_transactions so Goals & Savings allocations deduct from
--   (and withdrawals restore to) the exact funding liquid account without
--   rewriting or inventing historical source accounts.
--
--   1. Adds nullable column source_account TEXT to public.savings_transactions
--      with CHECK constraint ('cash', 'bank', 'digital_wallet') or NULL.
--   2. Adds partial index idx_savings_tx_user_source_account for fast per-user
--      per-account reserve aggregation.
--   3. Adds internal SECURITY DEFINER helpers:
--      - public.xos_normalize_liquid_account(TEXT)
--      - public.xos_compute_savings_reserve_by_account(UUID, TEXT, UUID)
--      - public.xos_compute_unattributed_savings_reserve(UUID, UUID)
--      - public.xos_compute_raw_liquid_account_balance(...)
--   4. Updates public.xos_compute_liquid_account_balance(...) (same signature)
--      to deduct attributed Savings reserve for that exact account so all
--      expense, transfer, income, and debt triggers/RPCs respect reservations.
--   5. Updates public.xos_get_available_money(...) (same signature) to match
--      application accounting:
--        GREATEST(0, raw_cash - reserve_cash)
--      + GREATEST(0, raw_bank - reserve_bank)
--      + GREATEST(0, raw_wallet - reserve_wallet)
--      - unattributed_reserve_not_in_transfers
--      (clamped >= 0; never deducts any reserve twice).
--   6. Updates public.xos_guard_savings_deposit_available() to validate the
--      chosen source_account balance (when provided) AND Available Money.
--   7. Preserves all historical rows (existing source_account stays NULL).
--      Never resets, deletes, truncates, or modifies historical amounts.
-- ============================================================================

-- 1. Add nullable source_account column and safe constraint/index
DO $$
BEGIN
  IF pg_catalog.to_regclass('public.savings_transactions') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'savings_transactions'
        AND column_name = 'source_account'
    ) THEN
      ALTER TABLE public.savings_transactions
        ADD COLUMN source_account TEXT;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'savings_transactions_source_account_check'
        AND conrelid = 'public.savings_transactions'::regclass
    ) THEN
      ALTER TABLE public.savings_transactions
        ADD CONSTRAINT savings_transactions_source_account_check
        CHECK (
          source_account IS NULL
          OR source_account IN ('cash', 'bank', 'digital_wallet')
        );
    END IF;

    CREATE INDEX IF NOT EXISTS idx_savings_tx_user_source_account
      ON public.savings_transactions(user_id, source_account)
      WHERE source_account IS NOT NULL;
  END IF;
END $$;

-- 2. Normalize liquid account keys safely (returns NULL for unknown/historical values)
CREATE OR REPLACE FUNCTION public.xos_normalize_liquid_account(p_value TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_norm TEXT := pg_catalog.regexp_replace(lower(btrim(COALESCE(p_value, ''))), '[\s-]+', '_', 'g');
BEGIN
  IF v_norm = '' THEN
    RETURN NULL;
  ELSIF v_norm = 'cash' THEN
    RETURN 'cash';
  ELSIF v_norm IN ('bank', 'bank_transfer', 'debit_card') THEN
    RETURN 'bank';
  ELSIF v_norm IN ('digital_wallet', 'wallet') THEN
    RETURN 'digital_wallet';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_normalize_liquid_account(TEXT) FROM PUBLIC, anon, authenticated;

-- 3. Net attributed Savings reserve for a single liquid account (deposits - withdrawals)
CREATE OR REPLACE FUNCTION public.xos_compute_savings_reserve_by_account(
  p_user_id UUID,
  p_account TEXT,
  p_exclude_savings_tx_id UUID DEFAULT NULL
)
RETURNS NUMERIC(14, 2)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_acc TEXT := public.xos_normalize_liquid_account(p_account);
  v_has_source_col BOOLEAN := false;
  v_has_tx_type BOOLEAN := false;
  v_type_col TEXT;
  v_net NUMERIC(14, 2) := 0.00;
BEGIN
  IF p_user_id IS NULL OR v_acc IS NULL THEN
    RETURN 0.00;
  END IF;

  IF pg_catalog.to_regclass('public.savings_transactions') IS NULL THEN
    RETURN 0.00;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'savings_transactions'
      AND column_name = 'source_account'
  ) INTO v_has_source_col;

  IF NOT v_has_source_col THEN
    RETURN 0.00;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'savings_transactions'
      AND column_name = 'transaction_type'
  ) INTO v_has_tx_type;

  v_type_col := CASE WHEN v_has_tx_type THEN 'transaction_type' ELSE 'type' END;

  EXECUTE format(
    $s$
    SELECT COALESCE(
      ROUND(
        SUM(
          CASE
            WHEN lower(btrim(COALESCE(st.%I::text, ''))) = 'deposit' THEN st.amount
            WHEN lower(btrim(COALESCE(st.%I::text, ''))) = 'withdrawal' THEN -st.amount
            ELSE 0.00
          END
        ),
        2
      ),
      0.00
    )
    FROM public.savings_transactions st
    WHERE st.user_id = $1
      AND ($2 IS NULL OR st.id <> $2)
      AND public.xos_normalize_liquid_account(st.source_account) = $3
    $s$,
    v_type_col,
    v_type_col
  )
  INTO v_net
  USING p_user_id, p_exclude_savings_tx_id, v_acc;

  RETURN COALESCE(v_net, 0.00);
END;
$$;

REVOKE ALL ON FUNCTION public.xos_compute_savings_reserve_by_account(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;

-- 4. Net unattributed (historical NULL source_account) Savings reserve
CREATE OR REPLACE FUNCTION public.xos_compute_unattributed_savings_reserve(
  p_user_id UUID,
  p_exclude_savings_tx_id UUID DEFAULT NULL
)
RETURNS NUMERIC(14, 2)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_has_source_col BOOLEAN := false;
  v_has_tx_type BOOLEAN := false;
  v_type_col TEXT;
  v_net NUMERIC(14, 2) := 0.00;
BEGIN
  IF p_user_id IS NULL OR pg_catalog.to_regclass('public.savings_transactions') IS NULL THEN
    RETURN 0.00;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'savings_transactions'
      AND column_name = 'source_account'
  ) INTO v_has_source_col;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'savings_transactions'
      AND column_name = 'transaction_type'
  ) INTO v_has_tx_type;

  v_type_col := CASE WHEN v_has_tx_type THEN 'transaction_type' ELSE 'type' END;

  IF v_has_source_col THEN
    EXECUTE format(
      $s$
      SELECT GREATEST(
        0.00,
        COALESCE(
          ROUND(
            SUM(
              CASE
                WHEN lower(btrim(COALESCE(st.%I::text, ''))) = 'deposit' THEN st.amount
                WHEN lower(btrim(COALESCE(st.%I::text, ''))) = 'withdrawal' THEN -st.amount
                ELSE 0.00
              END
            ),
            2
          ),
          0.00
        )
      )
      FROM public.savings_transactions st
      WHERE st.user_id = $1
        AND ($2 IS NULL OR st.id <> $2)
        AND public.xos_normalize_liquid_account(st.source_account) IS NULL
      $s$,
      v_type_col,
      v_type_col
    )
    INTO v_net
    USING p_user_id, p_exclude_savings_tx_id;
  ELSE
    EXECUTE format(
      $s$
      SELECT GREATEST(
        0.00,
        COALESCE(
          ROUND(
            SUM(
              CASE
                WHEN lower(btrim(COALESCE(st.%I::text, ''))) = 'deposit' THEN st.amount
                WHEN lower(btrim(COALESCE(st.%I::text, ''))) = 'withdrawal' THEN -st.amount
                ELSE 0.00
              END
            ),
            2
          ),
          0.00
        )
      )
      FROM public.savings_transactions st
      WHERE st.user_id = $1
        AND ($2 IS NULL OR st.id <> $2)
      $s$,
      v_type_col,
      v_type_col
    )
    INTO v_net
    USING p_user_id, p_exclude_savings_tx_id;
  END IF;

  RETURN GREATEST(0.00, COALESCE(v_net, 0.00));
END;
$$;

REVOKE ALL ON FUNCTION public.xos_compute_unattributed_savings_reserve(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- 5. Raw pre-reserve liquid account balance computation
CREATE OR REPLACE FUNCTION public.xos_compute_raw_liquid_account_balance(
  p_user_id UUID,
  p_account TEXT,
  p_exclude_expense_id UUID DEFAULT NULL,
  p_exclude_income_id UUID DEFAULT NULL,
  p_exclude_repayment_id UUID DEFAULT NULL,
  p_exclude_transfer_id UUID DEFAULT NULL
)
RETURNS NUMERIC(14, 2)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_acc TEXT := public.xos_normalize_liquid_account(p_account);
  v_incomes NUMERIC(14, 2) := 0.00;
  v_expenses NUMERIC(14, 2) := 0.00;
  v_repayments NUMERIC(14, 2) := 0.00;
  v_transfers_net NUMERIC(14, 2) := 0.00;
  v_inc_has_pm BOOLEAN := false;
  v_exp_has_debt_origin BOOLEAN := false;
  v_debts_exists BOOLEAN := false;
  v_debts_has_type BOOLEAN := false;
  v_rep_exists BOOLEAN := false;
  v_rep_has_links BOOLEAN := false;
  v_rep_has_pm BOOLEAN := false;
  v_exp_sql TEXT;
  v_rep_sql TEXT;
BEGIN
  IF p_user_id IS NULL OR v_acc IS NULL THEN
    RETURN 0.00;
  END IF;

  -- A. Income inflows routed to p_account
  IF pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'incomes' AND column_name = 'payment_method'
    ) INTO v_inc_has_pm;

    IF v_inc_has_pm THEN
      EXECUTE $i$
        SELECT COALESCE(ROUND(SUM(i.amount), 2), 0.00)
        FROM public.incomes i
        WHERE i.user_id = $1
          AND ($2 IS NULL OR i.id <> $2)
          AND (
            ($3 = 'bank' AND public.xos_normalize_liquid_account(i.payment_method) = 'bank')
            OR ($3 = 'digital_wallet' AND public.xos_normalize_liquid_account(i.payment_method) = 'digital_wallet')
            OR (
              $3 = 'cash'
              AND lower(btrim(COALESCE(i.payment_method, ''))) <> 'credit card'
              AND COALESCE(public.xos_normalize_liquid_account(i.payment_method), 'cash') = 'cash'
            )
          )
      $i$
      INTO v_incomes
      USING p_user_id, p_exclude_income_id, v_acc;
    ELSE
      IF v_acc = 'cash' THEN
        SELECT COALESCE(ROUND(SUM(i.amount), 2), 0.00)
        INTO v_incomes
        FROM public.incomes i
        WHERE i.user_id = p_user_id
          AND (p_exclude_income_id IS NULL OR i.id <> p_exclude_income_id);
      ELSE
        v_incomes := 0.00;
      END IF;
    END IF;
  END IF;

  -- B. Liquid expense outflows routed from p_account (excluding Credit Card & credit_purchase origins)
  IF pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'debt_origin_id'
    ) INTO v_exp_has_debt_origin;

    v_debts_exists := pg_catalog.to_regclass('public.debts') IS NOT NULL;
    IF v_debts_exists THEN
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'debt_type'
      ) INTO v_debts_has_type;
    END IF;

    IF v_exp_has_debt_origin AND v_debts_exists AND v_debts_has_type THEN
      v_exp_sql := $e$
        SELECT COALESCE(ROUND(SUM(e.amount), 2), 0.00)
        FROM public.expenses e
        LEFT JOIN public.debts d
          ON d.id = e.debt_origin_id
         AND d.user_id = $1
        WHERE e.user_id = $1
          AND ($2 IS NULL OR e.id <> $2)
          AND pg_catalog.regexp_replace(lower(btrim(COALESCE(e.payment_method, ''))), '[\s-]+', '_', 'g') <> 'credit_card'
          AND NOT (
            COALESCE(d.debt_type, '') = 'credit_purchase'
            OR (e.debt_origin_id IS NOT NULL AND d.id IS NULL AND lower(btrim(COALESCE(e.category, ''))) <> 'debt')
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.debts dp
            WHERE dp.user_id = $1
              AND dp.origin_expense_id = e.id
              AND COALESCE(dp.debt_type, '') = 'credit_purchase'
          )
          AND (
            ($3 = 'bank' AND public.xos_normalize_liquid_account(e.payment_method) = 'bank')
            OR ($3 = 'digital_wallet' AND public.xos_normalize_liquid_account(e.payment_method) = 'digital_wallet')
            OR ($3 = 'cash' AND COALESCE(public.xos_normalize_liquid_account(e.payment_method), 'cash') = 'cash')
          )
      $e$;
    ELSE
      v_exp_sql := $e$
        SELECT COALESCE(ROUND(SUM(e.amount), 2), 0.00)
        FROM public.expenses e
        WHERE e.user_id = $1
          AND ($2 IS NULL OR e.id <> $2)
          AND pg_catalog.regexp_replace(lower(btrim(COALESCE(e.payment_method, ''))), '[\s-]+', '_', 'g') <> 'credit_card'
          AND (
            ($3 = 'bank' AND public.xos_normalize_liquid_account(e.payment_method) = 'bank')
            OR ($3 = 'digital_wallet' AND public.xos_normalize_liquid_account(e.payment_method) = 'digital_wallet')
            OR ($3 = 'cash' AND COALESCE(public.xos_normalize_liquid_account(e.payment_method), 'cash') = 'cash')
          )
      $e$;
    END IF;

    EXECUTE v_exp_sql
      INTO v_expenses
      USING p_user_id, p_exclude_expense_id, v_acc;
  END IF;

  -- C. Direct pay debt repayments without linked Expense (excluding item_debt and Credit Card repayments)
  v_rep_exists := pg_catalog.to_regclass('public.debt_repayments') IS NOT NULL
    AND pg_catalog.to_regclass('public.debts') IS NOT NULL;

  IF v_rep_exists THEN
    SELECT
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'debt_repayments' AND column_name = 'linked_expense_id'
      ),
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'debt_repayments' AND column_name = 'payment_method'
      )
    INTO v_rep_has_links, v_rep_has_pm;

    IF v_rep_has_links AND v_rep_has_pm THEN
      IF v_debts_has_type THEN
        v_rep_sql := $r$
          SELECT COALESCE(ROUND(SUM(dr.amount), 2), 0.00)
          FROM public.debt_repayments dr
          JOIN public.debts d
            ON d.id = dr.debt_id
           AND d.user_id = $1
          WHERE dr.user_id = $1
            AND ($2 IS NULL OR dr.id <> $2)
            AND dr.linked_expense_id IS NULL
            AND dr.linked_income_id IS NULL
            AND d.direction = 'pay'
            AND COALESCE(d.debt_type, '') <> 'item_debt'
            AND pg_catalog.regexp_replace(lower(btrim(COALESCE(dr.payment_method, ''))), '[\s-]+', '_', 'g') <> 'credit_card'
            AND (
              ($3 = 'bank' AND public.xos_normalize_liquid_account(dr.payment_method) = 'bank')
              OR ($3 = 'digital_wallet' AND public.xos_normalize_liquid_account(dr.payment_method) = 'digital_wallet')
              OR ($3 = 'cash' AND COALESCE(public.xos_normalize_liquid_account(dr.payment_method), 'cash') = 'cash')
            )
        $r$;
      ELSE
        v_rep_sql := $r$
          SELECT COALESCE(ROUND(SUM(dr.amount), 2), 0.00)
          FROM public.debt_repayments dr
          JOIN public.debts d
            ON d.id = dr.debt_id
           AND d.user_id = $1
          WHERE dr.user_id = $1
            AND ($2 IS NULL OR dr.id <> $2)
            AND dr.linked_expense_id IS NULL
            AND dr.linked_income_id IS NULL
            AND d.direction = 'pay'
            AND pg_catalog.regexp_replace(lower(btrim(COALESCE(dr.payment_method, ''))), '[\s-]+', '_', 'g') <> 'credit_card'
            AND (
              ($3 = 'bank' AND public.xos_normalize_liquid_account(dr.payment_method) = 'bank')
              OR ($3 = 'digital_wallet' AND public.xos_normalize_liquid_account(dr.payment_method) = 'digital_wallet')
              OR ($3 = 'cash' AND COALESCE(public.xos_normalize_liquid_account(dr.payment_method), 'cash') = 'cash')
            )
        $r$;
      END IF;

      EXECUTE v_rep_sql
        INTO v_repayments
        USING p_user_id, p_exclude_repayment_id, v_acc;
    END IF;
  END IF;

  -- D. Account transfer net flows (to_account - from_account)
  IF pg_catalog.to_regclass('public.account_transfers') IS NOT NULL THEN
    SELECT COALESCE(
      ROUND(
        SUM(
          CASE
            WHEN public.xos_normalize_liquid_account(t.to_account) = v_acc THEN t.amount
            WHEN public.xos_normalize_liquid_account(t.from_account) = v_acc THEN -t.amount
            ELSE 0.00
          END
        ),
        2
      ),
      0.00
    )
    INTO v_transfers_net
    FROM public.account_transfers t
    WHERE t.user_id = p_user_id
      AND (p_exclude_transfer_id IS NULL OR t.id <> p_exclude_transfer_id)
      AND (
        public.xos_normalize_liquid_account(t.from_account) = v_acc
        OR public.xos_normalize_liquid_account(t.to_account) = v_acc
      );
  END IF;

  RETURN ROUND(v_incomes - v_expenses - v_repayments + v_transfers_net, 2);
END;
$$;

REVOKE ALL ON FUNCTION public.xos_compute_raw_liquid_account_balance(UUID, TEXT, UUID, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;

-- 6. Authoritative liquid account balance AFTER source-attributed Savings reserve
--    (preserves exact 6-arg signature used by existing expense, income, transfer, and debt guards)
CREATE OR REPLACE FUNCTION public.xos_compute_liquid_account_balance(
  p_user_id UUID,
  p_account TEXT,
  p_exclude_expense_id UUID DEFAULT NULL,
  p_exclude_income_id UUID DEFAULT NULL,
  p_exclude_repayment_id UUID DEFAULT NULL,
  p_exclude_transfer_id UUID DEFAULT NULL
)
RETURNS NUMERIC(14, 2)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_raw NUMERIC(14, 2);
  v_reserved NUMERIC(14, 2);
BEGIN
  v_raw := public.xos_compute_raw_liquid_account_balance(
    p_user_id,
    p_account,
    p_exclude_expense_id,
    p_exclude_income_id,
    p_exclude_repayment_id,
    p_exclude_transfer_id
  );
  v_reserved := public.xos_compute_savings_reserve_by_account(p_user_id, p_account, NULL);
  RETURN ROUND(v_raw - v_reserved, 2);
END;
$$;

REVOKE ALL ON FUNCTION public.xos_compute_liquid_account_balance(UUID, TEXT, UUID, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;

-- 7. Available Money = sum of spendable accounts (after attributed reserves) - remaining unattributed reserve
CREATE OR REPLACE FUNCTION public.xos_get_available_money(
  p_user_id UUID,
  p_exclude_savings_tx_id UUID DEFAULT NULL
)
RETURNS NUMERIC(14, 2)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_raw_cash NUMERIC(14, 2) := 0.00;
  v_raw_bank NUMERIC(14, 2) := 0.00;
  v_raw_wallet NUMERIC(14, 2) := 0.00;
  v_res_cash NUMERIC(14, 2) := 0.00;
  v_res_bank NUMERIC(14, 2) := 0.00;
  v_res_wallet NUMERIC(14, 2) := 0.00;
  v_total_after_attributed NUMERIC(14, 2) := 0.00;
  v_unattributed NUMERIC(14, 2) := 0.00;
  v_transfer_savings_net NUMERIC(14, 2) := 0.00;
  v_remaining_unattributed NUMERIC(14, 2) := 0.00;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN 0.00;
  END IF;

  v_raw_cash := public.xos_compute_raw_liquid_account_balance(p_user_id, 'cash');
  v_raw_bank := public.xos_compute_raw_liquid_account_balance(p_user_id, 'bank');
  v_raw_wallet := public.xos_compute_raw_liquid_account_balance(p_user_id, 'digital_wallet');

  v_res_cash := public.xos_compute_savings_reserve_by_account(p_user_id, 'cash', p_exclude_savings_tx_id);
  v_res_bank := public.xos_compute_savings_reserve_by_account(p_user_id, 'bank', p_exclude_savings_tx_id);
  v_res_wallet := public.xos_compute_savings_reserve_by_account(p_user_id, 'digital_wallet', p_exclude_savings_tx_id);

  v_total_after_attributed := ROUND(
    GREATEST(0.00, v_raw_cash - v_res_cash)
    + GREATEST(0.00, v_raw_bank - v_res_bank)
    + GREATEST(0.00, v_raw_wallet - v_res_wallet),
    2
  );

  v_unattributed := public.xos_compute_unattributed_savings_reserve(p_user_id, p_exclude_savings_tx_id);

  IF pg_catalog.to_regclass('public.account_transfers') IS NOT NULL THEN
    SELECT GREATEST(
      0.00,
      COALESCE(
        ROUND(
          SUM(
            CASE
              WHEN lower(btrim(COALESCE(t.to_account, ''))) IN ('savings', 'goals') THEN t.amount
              WHEN lower(btrim(COALESCE(t.from_account, ''))) IN ('savings', 'goals') THEN -t.amount
              ELSE 0.00
            END
          ),
          2
        ),
        0.00
      )
    )
    INTO v_transfer_savings_net
    FROM public.account_transfers t
    WHERE t.user_id = p_user_id;
  END IF;

  v_remaining_unattributed := GREATEST(0.00, ROUND(v_unattributed - v_transfer_savings_net, 2));

  RETURN GREATEST(0.00, ROUND(v_total_after_attributed - v_remaining_unattributed, 2));
END;
$$;

REVOKE ALL ON FUNCTION public.xos_get_available_money(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- 8. Guard trigger on public.savings_transactions validating both source_account & Available Money
CREATE OR REPLACE FUNCTION public.xos_guard_savings_deposit_available()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_reset TEXT;
  v_new_type TEXT;
  v_old_type TEXT;
  v_new_amount NUMERIC(14, 2);
  v_old_amount NUMERIC(14, 2);
  v_new_source TEXT;
  v_old_source TEXT;
  v_raw_acc NUMERIC(14, 2);
  v_res_acc NUMERIC(14, 2);
  v_spendable_acc NUMERIC(14, 2);
  v_avail NUMERIC(14, 2);
BEGIN
  BEGIN
    v_is_reset := pg_catalog.current_setting('app.ovelis_reset_user_data', true);
  EXCEPTION WHEN OTHERS THEN
    v_is_reset := NULL;
  END;

  IF v_is_reset = 'true' THEN
    RETURN NEW;
  END IF;

  IF NEW.user_id IS NULL OR NEW.amount IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.amount = 'NaN'::numeric OR NEW.amount = 'Infinity'::numeric OR NEW.amount = '-Infinity'::numeric THEN
    RETURN NEW;
  END IF;

  v_new_amount := ROUND(NEW.amount, 2);
  IF v_new_amount <= 0 THEN
    RETURN NEW;
  END IF;

  v_new_type := lower(btrim(COALESCE(
    NULLIF(to_jsonb(NEW)->>'transaction_type', ''),
    to_jsonb(NEW)->>'type',
    ''
  )));

  IF v_new_type <> 'deposit' THEN
    RETURN NEW;
  END IF;

  IF pg_catalog.to_regclass('public.incomes') IS NULL
     OR pg_catalog.to_regclass('public.expenses') IS NULL THEN
    RETURN NEW;
  END IF;

  v_new_source := public.xos_normalize_liquid_account(to_jsonb(NEW)->>'source_account');

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(NEW.user_id::text || ':liquid_ledger'));

  IF TG_OP = 'UPDATE' THEN
    v_old_type := lower(btrim(COALESCE(
      NULLIF(to_jsonb(OLD)->>'transaction_type', ''),
      to_jsonb(OLD)->>'type',
      ''
    )));
    v_old_amount := ROUND(COALESCE(OLD.amount, 0.00), 2);
    v_old_source := public.xos_normalize_liquid_account(to_jsonb(OLD)->>'source_account');

    IF v_old_type = 'deposit'
       AND v_new_amount <= v_old_amount
       AND COALESCE(v_old_source, '') = COALESCE(v_new_source, '') THEN
      RETURN NEW;
    END IF;

    IF v_new_source IS NOT NULL THEN
      v_raw_acc := public.xos_compute_raw_liquid_account_balance(NEW.user_id, v_new_source);
      v_res_acc := public.xos_compute_savings_reserve_by_account(NEW.user_id, v_new_source, OLD.id);
      v_spendable_acc := GREATEST(0.00, ROUND(v_raw_acc - v_res_acc, 2));
      IF v_new_amount > v_spendable_acc THEN
        RAISE EXCEPTION 'Insufficient % balance (available: %, required: %) to allocate to Goals & Savings.',
          public.xos_liquid_account_label(v_new_source, NULL),
          to_char(v_spendable_acc, 'FM9999999990.00'),
          to_char(v_new_amount, 'FM9999999990.00')
          USING ERRCODE = '22023';
      END IF;
    END IF;

    v_avail := public.xos_get_available_money(NEW.user_id, OLD.id);
  ELSE
    IF v_new_source IS NOT NULL THEN
      v_raw_acc := public.xos_compute_raw_liquid_account_balance(NEW.user_id, v_new_source);
      v_res_acc := public.xos_compute_savings_reserve_by_account(NEW.user_id, v_new_source, NULL);
      v_spendable_acc := GREATEST(0.00, ROUND(v_raw_acc - v_res_acc, 2));
      IF v_new_amount > v_spendable_acc THEN
        RAISE EXCEPTION 'Insufficient % balance (available: %, required: %) to allocate to Goals & Savings.',
          public.xos_liquid_account_label(v_new_source, NULL),
          to_char(v_spendable_acc, 'FM9999999990.00'),
          to_char(v_new_amount, 'FM9999999990.00')
          USING ERRCODE = '22023';
      END IF;
    END IF;

    v_avail := public.xos_get_available_money(NEW.user_id, NULL);
  END IF;

  IF v_new_amount > v_avail THEN
    RAISE EXCEPTION 'Insufficient Available Money balance (available: %, required: %). Add funds before allocating to Goals & Savings.',
      to_char(GREATEST(0.00, v_avail), 'FM9999999990.00'),
      to_char(v_new_amount, 'FM9999999990.00')
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_guard_savings_deposit_available() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF pg_catalog.to_regclass('public.savings_transactions') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_xos_guard_savings_deposit_available ON public.savings_transactions;
    CREATE TRIGGER trg_xos_guard_savings_deposit_available
      BEFORE INSERT OR UPDATE ON public.savings_transactions
      FOR EACH ROW
      EXECUTE FUNCTION public.xos_guard_savings_deposit_available();
  END IF;
END $$;

-- ============================================================================
-- OPTIONAL READ-ONLY INSPECTION & EXPLICIT USER-CONFIRMED RECONCILIATION GUIDE
-- (NOT EXECUTED AUTOMATICALLY — Run only after verifying exact live row IDs)
-- ============================================================================
-- 1. Inspect existing savings_transactions for user musthafacz13@gmail.com:
--    SELECT st.id, st.savings_goal_id, st.transaction_type, st.amount,
--           st.transaction_date, st.source_account, st.notes, st.created_at
--    FROM public.savings_transactions st
--    JOIN auth.users u ON u.id = st.user_id
--    WHERE u.email = 'musthafacz13@gmail.com'
--    ORDER BY st.transaction_date ASC, st.created_at ASC;
--
-- 2. Only after confirming the exact ID(s) of the ₹2,000 Cash-funded reserve:
--    UPDATE public.savings_transactions
--    SET source_account = 'cash'
--    WHERE id = '<CONFIRMED_SAVINGS_TX_UUID>'
--      AND user_id = '<CONFIRMED_USER_UUID>'
--      AND source_account IS NULL;
