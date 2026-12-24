-- ============================================================================
-- Migration: 20261224_liquid_account_validation.sql
-- Description:
--   Forward-only, non-destructive PostgreSQL accounting guardrails enforcing
--   per-account liquid balance sufficiency and Available Money protection across
--   all direct inserts/updates and atomic SECURITY DEFINER RPCs:
--
--   1. Adds internal SECURITY DEFINER helper
--      public.xos_compute_liquid_account_balance(...) and
--      public.xos_get_available_money(...) matching application accounting rules
--      (excluding Credit Card and credit_purchase origin expenses, excluding
--      negative account balances from spendable Available Money, and deducting
--      net Savings/Goal reserves once).
--   2. Adds BEFORE INSERT OR UPDATE trigger trg_xos_guard_expense_liquid_balance
--      on public.expenses so liquid expenses ('Cash', 'Bank Transfer',
--      'Debit Card', 'Digital Wallet'), note-to-expense conversions, monthly
--      suggested expenses, and money_lent debt origin expenses cannot overdraft
--      their funding liquid account. Credit Card and credit_purchase origins
--      remain exempt. Reset GUC app.ovelis_reset_user_data = 'true' is respected.
--   3. Adds BEFORE UPDATE trigger trg_xos_guard_income_liquid_balance on
--      public.incomes so reducing or reassigning historical income cannot drop
--      an already spent liquid account further negative.
--   4. Adds BEFORE INSERT OR UPDATE trigger
--      trg_xos_guard_savings_deposit_available on public.savings_transactions
--      so Goal/Savings deposits cannot exceed spendable Available Money.
--   5. Updates public.xos_record_account_transfer,
--      public.xos_create_debt_with_accounting, and
--      public.xos_record_debt_transaction (preserving exact parameter
--      signatures and return shapes) with unified per-user advisory locks and
--      server-side liquid account balance sufficiency checks.
--   6. Preserves all existing historical rows without rewriting or deleting data.
-- ============================================================================

-- 1. Display label helper for clear user-facing errors
CREATE OR REPLACE FUNCTION public.xos_liquid_account_label(
  p_account TEXT,
  p_payment_method TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_acc TEXT := lower(btrim(COALESCE(p_account, '')));
  v_pm TEXT := lower(btrim(COALESCE(p_payment_method, '')));
BEGIN
  IF v_acc = 'bank' OR v_pm IN ('bank transfer', 'debit card') THEN
    RETURN 'Bank';
  ELSIF v_acc = 'digital_wallet' OR v_pm = 'digital wallet' THEN
    RETURN 'Digital Wallet';
  ELSIF v_acc = 'credit_card' OR v_pm = 'credit card' THEN
    RETURN 'Credit Card';
  END IF;
  RETURN 'Cash';
END;
$$;

REVOKE ALL ON FUNCTION public.xos_liquid_account_label(TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- 2. Internal authoritative liquid account balance computation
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
  v_acc TEXT := lower(btrim(COALESCE(p_account, '')));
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
  IF p_user_id IS NULL OR v_acc NOT IN ('cash', 'bank', 'digital_wallet') THEN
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
            ($3 = 'bank' AND lower(btrim(COALESCE(i.payment_method, ''))) IN ('bank transfer', 'debit card'))
            OR ($3 = 'digital_wallet' AND lower(btrim(COALESCE(i.payment_method, ''))) = 'digital wallet')
            OR (
              $3 = 'cash'
              AND lower(btrim(COALESCE(i.payment_method, ''))) NOT IN ('bank transfer', 'debit card', 'digital wallet')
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
          AND lower(btrim(COALESCE(e.payment_method, ''))) <> 'credit card'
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
            ($3 = 'bank' AND lower(btrim(COALESCE(e.payment_method, ''))) IN ('bank transfer', 'debit card'))
            OR ($3 = 'digital_wallet' AND lower(btrim(COALESCE(e.payment_method, ''))) = 'digital wallet')
            OR (
              $3 = 'cash'
              AND lower(btrim(COALESCE(e.payment_method, ''))) NOT IN ('bank transfer', 'debit card', 'digital wallet', 'credit card')
            )
          )
      $e$;
    ELSE
      v_exp_sql := $e$
        SELECT COALESCE(ROUND(SUM(e.amount), 2), 0.00)
        FROM public.expenses e
        WHERE e.user_id = $1
          AND ($2 IS NULL OR e.id <> $2)
          AND lower(btrim(COALESCE(e.payment_method, ''))) <> 'credit card'
          AND (
            ($3 = 'bank' AND lower(btrim(COALESCE(e.payment_method, ''))) IN ('bank transfer', 'debit card'))
            OR ($3 = 'digital_wallet' AND lower(btrim(COALESCE(e.payment_method, ''))) = 'digital wallet')
            OR (
              $3 = 'cash'
              AND lower(btrim(COALESCE(e.payment_method, ''))) NOT IN ('bank transfer', 'debit card', 'digital wallet', 'credit card')
            )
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
            AND lower(btrim(COALESCE(dr.payment_method, ''))) <> 'credit card'
            AND (
              ($3 = 'bank' AND lower(btrim(COALESCE(dr.payment_method, ''))) IN ('bank transfer', 'debit card'))
              OR ($3 = 'digital_wallet' AND lower(btrim(COALESCE(dr.payment_method, ''))) = 'digital wallet')
              OR (
                $3 = 'cash'
                AND lower(btrim(COALESCE(dr.payment_method, ''))) NOT IN ('bank transfer', 'debit card', 'digital wallet', 'credit card')
              )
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
            AND lower(btrim(COALESCE(dr.payment_method, ''))) <> 'credit card'
            AND (
              ($3 = 'bank' AND lower(btrim(COALESCE(dr.payment_method, ''))) IN ('bank transfer', 'debit card'))
              OR ($3 = 'digital_wallet' AND lower(btrim(COALESCE(dr.payment_method, ''))) = 'digital wallet')
              OR (
                $3 = 'cash'
                AND lower(btrim(COALESCE(dr.payment_method, ''))) NOT IN ('bank transfer', 'debit card', 'digital wallet', 'credit card')
              )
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
            WHEN t.to_account = v_acc THEN t.amount
            WHEN t.from_account = v_acc THEN -t.amount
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
      AND (t.from_account = v_acc OR t.to_account = v_acc);
  END IF;

  RETURN ROUND(v_incomes - v_expenses - v_repayments + v_transfers_net, 2);
END;
$$;

REVOKE ALL ON FUNCTION public.xos_compute_liquid_account_balance(UUID, TEXT, UUID, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;

-- 3. Available Money computation excluding negative account balances & deducting Goals/Savings reserve once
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
  v_cash NUMERIC(14, 2) := 0.00;
  v_bank NUMERIC(14, 2) := 0.00;
  v_wallet NUMERIC(14, 2) := 0.00;
  v_total_liquid NUMERIC(14, 2) := 0.00;
  v_net_savings NUMERIC(14, 2) := 0.00;
  v_tx_has_transaction_type BOOLEAN := false;
  v_tx_type_col TEXT;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN 0.00;
  END IF;

  v_cash := GREATEST(0.00, public.xos_compute_liquid_account_balance(p_user_id, 'cash'));
  v_bank := GREATEST(0.00, public.xos_compute_liquid_account_balance(p_user_id, 'bank'));
  v_wallet := GREATEST(0.00, public.xos_compute_liquid_account_balance(p_user_id, 'digital_wallet'));
  v_total_liquid := ROUND(v_cash + v_bank + v_wallet, 2);

  IF pg_catalog.to_regclass('public.savings_transactions') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'savings_transactions' AND column_name = 'transaction_type'
    ) INTO v_tx_has_transaction_type;

    v_tx_type_col := CASE WHEN v_tx_has_transaction_type THEN 'transaction_type' ELSE 'type' END;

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
      v_tx_type_col,
      v_tx_type_col
    )
    INTO v_net_savings
    USING p_user_id, p_exclude_savings_tx_id;
  END IF;

  RETURN GREATEST(0.00, ROUND(v_total_liquid - v_net_savings, 2));
END;
$$;

REVOKE ALL ON FUNCTION public.xos_get_available_money(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- 4. BEFORE INSERT OR UPDATE guard trigger on public.expenses
CREATE OR REPLACE FUNCTION public.xos_guard_expense_liquid_balance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_reset TEXT;
  v_new_pm TEXT := lower(btrim(COALESCE(NEW.payment_method, '')));
  v_old_pm TEXT;
  v_new_acc TEXT;
  v_old_acc TEXT;
  v_new_amount NUMERIC(14, 2);
  v_old_amount NUMERIC(14, 2);
  v_avail NUMERIC(14, 2);
  v_debt_origin_id UUID;
  v_debt_repayment_id UUID;
  v_is_credit_purchase BOOLEAN := false;
  v_old_is_credit_purchase BOOLEAN := false;
  v_debts_has_type BOOLEAN := false;
  v_new_debt_type TEXT;
  v_old_debt_type TEXT;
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

  -- Credit Card expenses do NOT consume Cash, Bank, or Digital Wallet
  IF v_new_pm = 'credit card' THEN
    RETURN NEW;
  END IF;

  -- Inspect debt_origin_id / debt_repayment_id safely via JSONB so schemas without debt columns never fail
  v_debt_origin_id := NULLIF(to_jsonb(NEW)->>'debt_origin_id', '')::uuid;
  v_debt_repayment_id := NULLIF(to_jsonb(NEW)->>'debt_repayment_id', '')::uuid;

  IF v_debt_origin_id IS NOT NULL AND pg_catalog.to_regclass('public.debts') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'debts' AND column_name = 'debt_type'
    ) INTO v_debts_has_type;

    IF v_debts_has_type THEN
      SELECT d.debt_type
      INTO v_new_debt_type
      FROM public.debts d
      WHERE d.id = v_debt_origin_id AND d.user_id = NEW.user_id
      LIMIT 1;

      IF v_new_debt_type = 'credit_purchase'
         OR (v_new_debt_type IS NULL AND lower(btrim(COALESCE(NEW.category, ''))) <> 'debt') THEN
        v_is_credit_purchase := true;
      END IF;
    ELSIF lower(btrim(COALESCE(NEW.category, ''))) <> 'debt' THEN
      v_is_credit_purchase := true;
    END IF;
  END IF;

  IF v_is_credit_purchase THEN
    RETURN NEW;
  END IF;

  v_new_acc := CASE
    WHEN v_new_pm IN ('bank transfer', 'debit card') THEN 'bank'
    WHEN v_new_pm = 'digital wallet' THEN 'digital_wallet'
    ELSE 'cash'
  END;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(NEW.user_id::text || ':liquid_ledger'));

  IF TG_OP = 'UPDATE' THEN
    v_old_pm := lower(btrim(COALESCE(OLD.payment_method, '')));
    v_old_amount := ROUND(COALESCE(OLD.amount, 0.00), 2);
    v_old_acc := CASE
      WHEN v_old_pm = 'credit card' THEN 'credit_card'
      WHEN v_old_pm IN ('bank transfer', 'debit card') THEN 'bank'
      WHEN v_old_pm = 'digital wallet' THEN 'digital_wallet'
      ELSE 'cash'
    END;

    IF NULLIF(to_jsonb(OLD)->>'debt_origin_id', '') IS NOT NULL
       AND pg_catalog.to_regclass('public.debts') IS NOT NULL
       AND v_debts_has_type THEN
      SELECT d.debt_type
      INTO v_old_debt_type
      FROM public.debts d
      WHERE d.id = (to_jsonb(OLD)->>'debt_origin_id')::uuid AND d.user_id = OLD.user_id
      LIMIT 1;
      IF v_old_debt_type = 'credit_purchase' THEN
        v_old_is_credit_purchase := true;
      END IF;
    END IF;

    -- Non-increasing edits on the exact same liquid account never create a new deficit
    IF v_old_acc = v_new_acc AND NOT v_old_is_credit_purchase AND v_new_amount <= v_old_amount THEN
      RETURN NEW;
    END IF;

    v_avail := public.xos_compute_liquid_account_balance(
      NEW.user_id,
      v_new_acc,
      OLD.id,
      NULL,
      v_debt_repayment_id,
      NULL
    );
  ELSE
    v_avail := public.xos_compute_liquid_account_balance(
      NEW.user_id,
      v_new_acc,
      NULL,
      NULL,
      v_debt_repayment_id,
      NULL
    );
  END IF;

  IF v_avail < v_new_amount THEN
    RAISE EXCEPTION 'Insufficient % balance (available: %, required: %). Choose another payment method or add funds first.',
      public.xos_liquid_account_label(v_new_acc, NEW.payment_method),
      to_char(GREATEST(0.00, v_avail), 'FM9999999990.00'),
      to_char(v_new_amount, 'FM9999999990.00')
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_guard_expense_liquid_balance() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF pg_catalog.to_regclass('public.expenses') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_xos_guard_expense_liquid_balance ON public.expenses;
    CREATE TRIGGER trg_xos_guard_expense_liquid_balance
      BEFORE INSERT OR UPDATE ON public.expenses
      FOR EACH ROW
      EXECUTE FUNCTION public.xos_guard_expense_liquid_balance();
  END IF;
END $$;

-- 5. BEFORE UPDATE guard trigger on public.incomes (prevents income edit from creating liquid deficit)
CREATE OR REPLACE FUNCTION public.xos_guard_income_liquid_balance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_reset TEXT;
  v_old_pm TEXT;
  v_new_pm TEXT;
  v_old_acc TEXT;
  v_new_acc TEXT;
  v_old_amount NUMERIC(14, 2);
  v_new_amount NUMERIC(14, 2);
  v_bal_without_old NUMERIC(14, 2);
  v_projected_old_acc NUMERIC(14, 2);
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

  v_old_amount := ROUND(COALESCE(OLD.amount, 0.00), 2);
  v_new_amount := ROUND(NEW.amount, 2);
  IF v_new_amount <= 0 THEN
    RETURN NEW;
  END IF;

  v_old_pm := lower(btrim(COALESCE(to_jsonb(OLD)->>'payment_method', '')));
  v_new_pm := lower(btrim(COALESCE(to_jsonb(NEW)->>'payment_method', '')));

  v_old_acc := CASE
    WHEN v_old_pm IN ('bank transfer', 'debit card') THEN 'bank'
    WHEN v_old_pm = 'digital wallet' THEN 'digital_wallet'
    ELSE 'cash'
  END;
  v_new_acc := CASE
    WHEN v_new_pm IN ('bank transfer', 'debit card') THEN 'bank'
    WHEN v_new_pm = 'digital wallet' THEN 'digital_wallet'
    ELSE 'cash'
  END;

  -- Increasing amount on the same liquid account never causes a deficit
  IF v_old_acc = v_new_acc AND v_new_amount >= v_old_amount THEN
    RETURN NEW;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(NEW.user_id::text || ':liquid_ledger'));

  v_bal_without_old := public.xos_compute_liquid_account_balance(
    NEW.user_id,
    v_old_acc,
    NULL,
    OLD.id,
    NULL,
    NULL
  );

  v_projected_old_acc := CASE
    WHEN v_old_acc = v_new_acc THEN ROUND(v_bal_without_old + v_new_amount, 2)
    ELSE v_bal_without_old
  END;

  IF v_projected_old_acc < 0.00 THEN
    -- Allow if historical deficit already existed and was not worsened
    IF NOT (
      v_old_acc = v_new_acc
      AND ROUND(v_bal_without_old + v_old_amount, 2) < 0.00
      AND v_projected_old_acc >= ROUND(v_bal_without_old + v_old_amount, 2)
    ) THEN
      RAISE EXCEPTION 'Cannot update this income because % expenses already depend on % from it.',
        public.xos_liquid_account_label(v_old_acc, to_jsonb(OLD)->>'payment_method'),
        to_char(ABS(v_projected_old_acc), 'FM9999999990.00')
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_guard_income_liquid_balance() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF pg_catalog.to_regclass('public.incomes') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_xos_guard_income_liquid_balance ON public.incomes;
    CREATE TRIGGER trg_xos_guard_income_liquid_balance
      BEFORE UPDATE ON public.incomes
      FOR EACH ROW
      EXECUTE FUNCTION public.xos_guard_income_liquid_balance();
  END IF;
END $$;

-- 6. BEFORE INSERT OR UPDATE guard trigger on public.savings_transactions (protects Available Money)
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

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(NEW.user_id::text || ':liquid_ledger'));

  IF TG_OP = 'UPDATE' THEN
    v_old_type := lower(btrim(COALESCE(
      NULLIF(to_jsonb(OLD)->>'transaction_type', ''),
      to_jsonb(OLD)->>'type',
      ''
    )));
    v_old_amount := ROUND(COALESCE(OLD.amount, 0.00), 2);

    IF v_old_type = 'deposit' AND v_new_amount <= v_old_amount THEN
      RETURN NEW;
    END IF;

    v_avail := public.xos_get_available_money(NEW.user_id, OLD.id);
  ELSE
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

-- 7. Harden public.xos_record_account_transfer with liquid source-account sufficiency check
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
  v_from_avail NUMERIC(14, 2) := 0.00;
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

  -- Unified per-user liquid ledger lock prevents concurrent transfer/expense overdraft races and CC overpayments
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_uid::text || ':liquid_ledger'));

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

  -- Enforce source liquid account balance sufficiency when transferring out of Cash / Bank / Digital Wallet
  IF v_from IN ('cash', 'bank', 'digital_wallet') THEN
    v_from_avail := public.xos_compute_liquid_account_balance(v_uid, v_from);
    IF v_from_avail < v_amount THEN
      RAISE EXCEPTION 'Insufficient % balance (available: %, required: %). Choose another account or add funds first.',
        public.xos_liquid_account_label(v_from, NULL),
        to_char(GREATEST(0.00, v_from_avail), 'FM9999999990.00'),
        to_char(v_amount, 'FM9999999990.00')
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_to = 'credit_card' THEN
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

-- 8. Harden public.xos_create_debt_with_accounting with unified liquid ledger validation before money_lent writes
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
  v_lent_acc TEXT;
  v_lent_avail NUMERIC(14, 2);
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

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_uid::text || ':liquid_ledger'));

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

  IF v_debt_type = 'money_lent' AND lower(btrim(v_method)) <> 'credit card' THEN
    v_lent_acc := CASE
      WHEN lower(btrim(v_method)) IN ('bank transfer', 'debit card') THEN 'bank'
      WHEN lower(btrim(v_method)) = 'digital wallet' THEN 'digital_wallet'
      ELSE 'cash'
    END;
    v_lent_avail := public.xos_compute_liquid_account_balance(v_uid, v_lent_acc);
    IF v_lent_avail < v_amount THEN
      RAISE EXCEPTION 'Insufficient % balance (available: %, required: %). Choose another payment method or add funds first.',
        public.xos_liquid_account_label(v_lent_acc, v_method),
        to_char(GREATEST(0.00, v_lent_avail), 'FM9999999990.00'),
        to_char(v_amount, 'FM9999999990.00')
        USING ERRCODE = '22023';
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

-- 9. Harden public.xos_record_debt_transaction with liquid balance validation on pay repayments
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
  v_pay_acc TEXT;
  v_pay_avail NUMERIC(14, 2);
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

  -- Acquire per-user liquid ledger lock first in canonical lock order
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_uid::text || ':liquid_ledger'));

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

  -- Enforce paying liquid account balance sufficiency for cash outflows (cash_borrowed, legacy, credit_purchase)
  IF COALESCE(v_debt.debt_type, '') <> 'item_debt'
     AND v_debt.direction = 'pay'
     AND lower(btrim(v_method)) <> 'credit card' THEN
    v_pay_acc := CASE
      WHEN lower(btrim(v_method)) IN ('bank transfer', 'debit card') THEN 'bank'
      WHEN lower(btrim(v_method)) = 'digital wallet' THEN 'digital_wallet'
      ELSE 'cash'
    END;
    v_pay_avail := public.xos_compute_liquid_account_balance(v_uid, v_pay_acc);
    IF v_pay_avail < v_amount THEN
      RAISE EXCEPTION 'Insufficient % balance (available: %, required: %). Choose another payment method or add funds first.',
        public.xos_liquid_account_label(v_pay_acc, v_method),
        to_char(GREATEST(0.00, v_pay_avail), 'FM9999999990.00'),
        to_char(v_amount, 'FM9999999990.00')
        USING ERRCODE = '22023';
    END IF;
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
