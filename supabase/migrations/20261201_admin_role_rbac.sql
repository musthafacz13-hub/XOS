-- ============================================================================
-- Migration: 20261201_admin_role_rbac.sql
-- Description: Additive Server-Side RBAC, Audit Logging & Read-Only Admin
--              Telemetry RPCs for OVELIS Owner Admin
-- Owner Admin Account: muhammedmusthafalinkdin@gmail.com
-- Authorization Model:
--   - Requires authenticated Supabase user
--   - Requires verified email = 'muhammedmusthafalinkdin@gmail.com'
--   - Requires trusted server-managed app_metadata.role = 'super_admin'
--     (assigned via Supabase Auth Admin API / service_role, never user_metadata)
--   - Requires active 'super_admin' row in public.admin_users
-- Safety Guarantee:
--   - 100% additive & reversible: creates admin_users, admin_audit_logs,
--     and read-only SECURITY DEFINER telemetry/audit functions.
--   - Never modifies auth.users directly or attaches triggers to auth.users.
--   - Preserves all existing auth.users, profiles, and all financial records.
--   - Never resets, updates, or deletes user expenses, incomes, debts, savings,
--     goals, attendance, salary configs, payouts, notes, or AI chat history.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. ADMIN ROLES & AUDIT TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.admin_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID UNIQUE NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL CHECK (char_length(btrim(email)) BETWEEN 3 AND 320),
  role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('super_admin', 'admin')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  assigned_by TEXT NOT NULL DEFAULT 'system_migration',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Drift safety: ensure columns exist if an earlier draft of public.admin_users existed
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS assigned_by TEXT NOT NULL DEFAULT 'system_migration';
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Ensure role constraint supports both ('super_admin', 'admin') cleanly on re-runs
DO $$
DECLARE
  v_constraint_name TEXT;
BEGIN
  FOR v_constraint_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.admin_users'::regclass
      AND contype = 'c'
      AND (conname = 'admin_users_role_admin_check' OR pg_get_constraintdef(oid) ILIKE '%role%')
  LOOP
    EXECUTE format('ALTER TABLE public.admin_users DROP CONSTRAINT IF EXISTS %I', v_constraint_name);
  END LOOP;

  ALTER TABLE public.admin_users
    ADD CONSTRAINT admin_users_role_check CHECK (role IN ('super_admin', 'admin'));
END $$;

-- Clean up any legacy auth.users triggers if an earlier draft migration was run
DROP TRIGGER IF EXISTS trg_admin_users_sync_metadata ON public.admin_users;
DROP FUNCTION IF EXISTS public.sync_admin_user_app_metadata();
DROP TRIGGER IF EXISTS trg_auth_users_official_ovelis_admin ON auth.users;
DROP FUNCTION IF EXISTS public.assign_official_ovelis_admin_on_confirm();

CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_users_email_lower
  ON public.admin_users (LOWER(email));

CREATE INDEX IF NOT EXISTS idx_admin_users_active_user
  ON public.admin_users (user_id, is_active);

CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_email TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL CHECK (char_length(btrim(action)) BETWEEN 1 AND 120),
  target_type TEXT NOT NULL DEFAULT '' CHECK (char_length(target_type) <= 80),
  target_id TEXT NOT NULL DEFAULT '' CHECK (char_length(target_id) <= 160),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admin_audit_logs ADD COLUMN IF NOT EXISTS actor_email TEXT NOT NULL DEFAULT '';
ALTER TABLE public.admin_audit_logs ADD COLUMN IF NOT EXISTS target_type TEXT NOT NULL DEFAULT '';
ALTER TABLE public.admin_audit_logs ADD COLUMN IF NOT EXISTS target_id TEXT NOT NULL DEFAULT '';
ALTER TABLE public.admin_audit_logs ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.admin_audit_logs ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created
  ON public.admin_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_actor
  ON public.admin_audit_logs (actor_user_id, created_at DESC);

-- ============================================================================
-- 2. ROW LEVEL SECURITY & PRIVILEGES (STRICT FAIL-CLOSED, NO CLIENT WRITES)
-- ============================================================================

ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.admin_users FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.admin_audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_users TO authenticated;
GRANT SELECT ON public.admin_audit_logs TO authenticated;

-- Users can only inspect their own admin_users row; client writes are completely blocked.
DROP POLICY IF EXISTS "admin_users_select_own" ON public.admin_users;
CREATE POLICY "admin_users_select_own"
  ON public.admin_users
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

-- ============================================================================
-- 3. AUTHORITATIVE SERVER-SIDE VERIFICATION FUNCTIONS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_ovelis_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.admin_users au
    INNER JOIN auth.users u ON u.id = au.user_id
    WHERE au.user_id = auth.uid()
      AND au.is_active = true
      AND au.role = 'super_admin'
      AND LOWER(au.email) = 'muhammedmusthafalinkdin@gmail.com'
      AND LOWER(COALESCE(u.email, '')) = 'muhammedmusthafalinkdin@gmail.com'
      AND COALESCE(u.raw_app_meta_data->>'role', '') = 'super_admin'
      AND u.deleted_at IS NULL
      AND COALESCE(u.email_confirmed_at, u.confirmed_at) IS NOT NULL
      AND (u.banned_until IS NULL OR u.banned_until <= NOW())
  );
$$;

CREATE OR REPLACE FUNCTION public.get_my_admin_status()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row RECORD;
  v_auth RECORD;
  v_dir RECORD;
  v_diag TEXT := NULL;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'is_admin', false,
      'role', null,
      'email', null,
      'user_id', null,
      'app_metadata_role', null,
      'diagnostic_code', null,
      'verified_at', NOW()
    );
  END IF;

  SELECT
    au.user_id,
    u.email,
    au.role,
    au.is_active,
    u.raw_app_meta_data->>'role' AS app_role
  INTO v_row
  FROM public.admin_users au
  INNER JOIN auth.users u ON u.id = au.user_id
  WHERE au.user_id = v_uid
    AND au.is_active = true
    AND au.role = 'super_admin'
    AND LOWER(au.email) = 'muhammedmusthafalinkdin@gmail.com'
    AND LOWER(COALESCE(u.email, '')) = 'muhammedmusthafalinkdin@gmail.com'
    AND COALESCE(u.raw_app_meta_data->>'role', '') = 'super_admin'
    AND u.deleted_at IS NULL
    AND COALESCE(u.email_confirmed_at, u.confirmed_at) IS NOT NULL
    AND (u.banned_until IS NULL OR u.banned_until <= NOW())
  LIMIT 1;

  IF NOT FOUND THEN
    -- Emit a safe diagnostic code ONLY when the verified caller is the designated owner email;
    -- ordinary users always receive diagnostic_code = null.
    SELECT
      LOWER(COALESCE(u.email, '')) AS email,
      COALESCE(u.raw_app_meta_data->>'role', '') AS app_role,
      u.deleted_at,
      u.email_confirmed_at,
      u.confirmed_at,
      u.banned_until
    INTO v_auth
    FROM auth.users u
    WHERE u.id = v_uid
    LIMIT 1;

    IF FOUND AND v_auth.email = 'muhammedmusthafalinkdin@gmail.com' THEN
      IF v_auth.deleted_at IS NOT NULL
        OR COALESCE(v_auth.email_confirmed_at, v_auth.confirmed_at) IS NULL
        OR (v_auth.banned_until IS NOT NULL AND v_auth.banned_until > NOW())
      THEN
        v_diag := 'OWNER_EMAIL_UNCONFIRMED';
      ELSIF NULLIF(BTRIM(v_auth.app_role), '') IS NULL THEN
        v_diag := 'OWNER_ROLE_MISSING';
      ELSIF v_auth.app_role <> 'super_admin' THEN
        v_diag := 'ADMIN_ROLE_MISMATCH';
      ELSE
        SELECT au.role, au.is_active, LOWER(au.email) AS email
        INTO v_dir
        FROM public.admin_users au
        WHERE au.user_id = v_uid
        LIMIT 1;

        IF NOT FOUND THEN
          v_diag := 'ADMIN_DIRECTORY_RECORD_MISSING';
        ELSIF v_dir.is_active IS NOT TRUE THEN
          v_diag := 'ADMIN_ACCOUNT_INACTIVE';
        ELSE
          v_diag := 'ADMIN_ROLE_MISMATCH';
        END IF;
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'is_admin', false,
      'role', null,
      'email', null,
      'user_id', v_uid,
      'app_metadata_role', null,
      'diagnostic_code', v_diag,
      'verified_at', NOW()
    );
  END IF;

  RETURN jsonb_build_object(
    'is_admin', true,
    'role', 'super_admin',
    'email', LOWER(v_row.email),
    'user_id', v_row.user_id,
    'app_metadata_role', v_row.app_role,
    'diagnostic_code', null,
    'verified_at', NOW()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.log_admin_event(
  p_action TEXT,
  p_target_type TEXT DEFAULT '',
  p_target_id TEXT DEFAULT '',
  p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_email TEXT := '';
  v_log_id UUID;
BEGIN
  IF NOT public.is_ovelis_admin() THEN
    RAISE EXCEPTION 'Forbidden: OVELIS super_admin privileges required.';
  END IF;

  SELECT COALESCE(email, '') INTO v_email
  FROM auth.users
  WHERE id = v_uid;

  INSERT INTO public.admin_audit_logs (
    actor_user_id,
    actor_email,
    action,
    target_type,
    target_id,
    metadata
  )
  VALUES (
    v_uid,
    v_email,
    LEFT(BTRIM(COALESCE(p_action, 'admin_action')), 120),
    LEFT(COALESCE(p_target_type, ''), 80),
    LEFT(COALESCE(p_target_id, ''), 160),
    COALESCE(p_metadata, '{}'::jsonb)
  )
  RETURNING id INTO v_log_id;

  RETURN v_log_id;
END;
$$;

-- Allow only verified active super_admin users to read admin_audit_logs
DROP POLICY IF EXISTS "admin_audit_logs_select_admin" ON public.admin_audit_logs;
CREATE POLICY "admin_audit_logs_select_admin"
  ON public.admin_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.is_ovelis_admin());

REVOKE ALL ON FUNCTION public.is_ovelis_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_ovelis_admin() TO authenticated;

REVOKE ALL ON FUNCTION public.get_my_admin_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_admin_status() TO authenticated;

REVOKE ALL ON FUNCTION public.log_admin_event(TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_admin_event(TEXT, TEXT, TEXT, JSONB) TO authenticated;

-- ============================================================================
-- 4. UPDATED_AT TRIGGER ON public.admin_users
-- ============================================================================

CREATE OR REPLACE FUNCTION public.touch_admin_users_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_users_updated_at ON public.admin_users;
CREATE TRIGGER trg_admin_users_updated_at
  BEFORE UPDATE ON public.admin_users
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_admin_users_updated_at();

-- ============================================================================
-- 5. REGISTER OWNER ADMIN IN public.admin_users (READ-ONLY LOOKUP IN auth.users)
--    NOTE: Trusted Auth app_metadata.role = 'super_admin' MUST be synchronized
--          via the server-side Supabase Auth Admin API (service_role).
-- ============================================================================

DO $$
DECLARE
  v_official_email CONSTANT TEXT := 'muhammedmusthafalinkdin@gmail.com';
  v_admin_user RECORD;
BEGIN
  SELECT
    id,
    email,
    email_confirmed_at,
    confirmed_at
  INTO v_admin_user
  FROM auth.users
  WHERE LOWER(email) = v_official_email
    AND deleted_at IS NULL
  ORDER BY created_at ASC
  LIMIT 1;

  IF FOUND THEN
    -- Reconcile any pre-existing owner row whose user_id became stale before upserting by user_id
    UPDATE public.admin_users
    SET
      user_id = v_admin_user.id,
      email = LOWER(v_admin_user.email),
      role = 'super_admin',
      is_active = true,
      assigned_by = 'migration_20261201',
      updated_at = NOW()
    WHERE LOWER(email) = v_official_email
      AND user_id <> v_admin_user.id;

    INSERT INTO public.admin_users (
      user_id,
      email,
      role,
      is_active,
      assigned_by,
      notes
    )
    VALUES (
      v_admin_user.id,
      LOWER(v_admin_user.email),
      'super_admin',
      true,
      'migration_20261201',
      'Official OVELIS Owner Super Admin account'
    )
    ON CONFLICT (user_id) DO UPDATE
    SET
      email = EXCLUDED.email,
      role = 'super_admin',
      is_active = true,
      assigned_by = EXCLUDED.assigned_by,
      updated_at = NOW();

    INSERT INTO public.admin_audit_logs (
      actor_user_id,
      actor_email,
      action,
      target_type,
      target_id,
      metadata
    )
    VALUES (
      v_admin_user.id,
      LOWER(v_admin_user.email),
      'owner_admin_registered_in_directory',
      'admin_users',
      v_admin_user.id::text,
      jsonb_build_object(
        'role', 'super_admin',
        'email_confirmed', COALESCE(v_admin_user.email_confirmed_at, v_admin_user.confirmed_at) IS NOT NULL
      )
    );

    RAISE NOTICE 'Registered % (%) in public.admin_users as super_admin. Next: sync app_metadata.role="super_admin" via Auth Admin API.',
      v_admin_user.email, v_admin_user.id;
  ELSE
    RAISE NOTICE 'Auth user % not yet found in auth.users. Sign in once, then run Auth Admin API role sync.',
      v_official_email;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Insufficient privilege to read auth.users in SQL block; sync owner admin via server-side Auth Admin API script.';
END $$;

-- ============================================================================
-- 6. READ-ONLY ADMIN TELEMETRY RPCS (STRICTLY GATED BY is_ovelis_admin())
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_get_dashboard_overview(p_days INTEGER DEFAULT 30)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_days INTEGER := LEAST(GREATEST(COALESCE(p_days, 30), 7), 90);
  v_has_expenses BOOLEAN := to_regclass('public.expenses') IS NOT NULL;
  v_has_incomes BOOLEAN := to_regclass('public.incomes') IS NOT NULL;
  v_has_ai_conv BOOLEAN := to_regclass('public.ai_conversations') IS NOT NULL;
  v_has_ai_msg BOOLEAN := to_regclass('public.ai_messages') IS NOT NULL;
  v_has_notes BOOLEAN := to_regclass('public.notes') IS NOT NULL;
  v_has_attendance BOOLEAN := to_regclass('public.attendance_records') IS NOT NULL;
  v_has_goals BOOLEAN := to_regclass('public.goals') IS NOT NULL;
  v_has_savings BOOLEAN := to_regclass('public.savings_goals') IS NOT NULL;
  v_has_debts BOOLEAN := to_regclass('public.debts') IS NOT NULL;
  v_has_user_settings BOOLEAN := to_regclass('public.user_settings') IS NOT NULL;

  v_total_users BIGINT := 0;
  v_verified_users BIGINT := 0;
  v_active_7d BIGINT := 0;
  v_active_30d BIGINT := 0;
  v_new_today BIGINT := 0;
  v_new_7d BIGINT := 0;
  v_new_30d BIGINT := 0;
  v_providers JSONB := '[]'::jsonb;

  v_expenses_count BIGINT := 0;
  v_expenses_30d BIGINT := 0;
  v_incomes_count BIGINT := 0;
  v_incomes_30d BIGINT := 0;
  v_currency_totals JSONB := '[]'::jsonb;

  v_ai_convs BIGINT := 0;
  v_ai_msgs BIGINT := 0;
  v_ai_msgs_30d BIGINT := 0;
  v_ai_users BIGINT := 0;
  v_ai_languages JSONB := '[]'::jsonb;

  v_notes_count BIGINT := 0;
  v_attendance_count BIGINT := 0;
  v_goals_count BIGINT := 0;
  v_savings_count BIGINT := 0;
  v_debts_count BIGINT := 0;

  v_daily_series JSONB := '[]'::jsonb;
  v_recent_activity JSONB := '[]'::jsonb;
BEGIN
  IF NOT public.is_ovelis_admin() THEN
    RAISE EXCEPTION 'Forbidden: OVELIS super_admin privileges required.';
  END IF;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE COALESCE(email_confirmed_at, confirmed_at) IS NOT NULL),
    COUNT(*) FILTER (WHERE last_sign_in_at >= NOW() - INTERVAL '7 days'),
    COUNT(*) FILTER (WHERE last_sign_in_at >= NOW() - INTERVAL '30 days'),
    COUNT(*) FILTER (WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')),
    COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days'),
    COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')
  INTO
    v_total_users,
    v_verified_users,
    v_active_7d,
    v_active_30d,
    v_new_today,
    v_new_7d,
    v_new_30d
  FROM auth.users
  WHERE deleted_at IS NULL;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object('provider', p.provider, 'count', p.cnt)
      ORDER BY p.cnt DESC, p.provider ASC
    ),
    '[]'::jsonb
  )
  INTO v_providers
  FROM (
    SELECT
      COALESCE(NULLIF(LOWER(raw_app_meta_data->>'provider'), ''), 'email') AS provider,
      COUNT(*) AS cnt
    FROM auth.users
    WHERE deleted_at IS NULL
    GROUP BY 1
  ) p;

  IF v_has_expenses THEN
    SELECT
      COUNT(*),
      COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')
    INTO v_expenses_count, v_expenses_30d
    FROM public.expenses;
  END IF;

  IF v_has_incomes THEN
    SELECT
      COUNT(*),
      COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')
    INTO v_incomes_count, v_incomes_30d
    FROM public.incomes;
  END IF;

  IF v_has_expenses OR v_has_incomes THEN
    IF v_has_user_settings THEN
      WITH exp_by_curr AS (
        SELECT
          COALESCE(NULLIF(UPPER(COALESCE(to_jsonb(us)->>'currency_code', to_jsonb(us)->>'currency')), ''), 'UNSPECIFIED') AS currency,
          COUNT(*)::bigint AS expense_count,
          COALESCE(SUM(e.amount), 0)::numeric AS expense_total
        FROM public.expenses e
        LEFT JOIN public.user_settings us ON us.user_id = e.user_id
        GROUP BY 1
      ),
      inc_by_curr AS (
        SELECT
          COALESCE(NULLIF(UPPER(COALESCE(to_jsonb(us)->>'currency_code', to_jsonb(us)->>'currency')), ''), 'UNSPECIFIED') AS currency,
          COUNT(*)::bigint AS income_count,
          COALESCE(SUM(i.amount), 0)::numeric AS income_total
        FROM public.incomes i
        LEFT JOIN public.user_settings us ON us.user_id = i.user_id
        GROUP BY 1
      ),
      merged AS (
        SELECT
          COALESCE(e.currency, i.currency) AS currency,
          COALESCE(e.expense_count, 0) AS expense_count,
          COALESCE(e.expense_total, 0) AS expense_total,
          COALESCE(i.income_count, 0) AS income_count,
          COALESCE(i.income_total, 0) AS income_total
        FROM exp_by_curr e
        FULL OUTER JOIN inc_by_curr i ON e.currency = i.currency
      )
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'currency', m.currency,
            'expenseCount', m.expense_count,
            'expenseTotal', m.expense_total,
            'incomeCount', m.income_count,
            'incomeTotal', m.income_total
          )
          ORDER BY (m.expense_count + m.income_count) DESC, m.currency ASC
        ),
        '[]'::jsonb
      )
      INTO v_currency_totals
      FROM merged m;
    END IF;
  END IF;

  IF v_has_ai_conv THEN
    SELECT
      COUNT(*),
      COUNT(DISTINCT user_id)
    INTO v_ai_convs, v_ai_users
    FROM public.ai_conversations;

    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object('language', l.language, 'count', l.cnt)
        ORDER BY l.cnt DESC, l.language ASC
      ),
      '[]'::jsonb
    )
    INTO v_ai_languages
    FROM (
      SELECT
        COALESCE(NULLIF(LOWER(language_preference), ''), 'auto') AS language,
        COUNT(*) AS cnt
      FROM public.ai_conversations
      GROUP BY 1
    ) l;
  END IF;

  IF v_has_ai_msg THEN
    SELECT
      COUNT(*),
      COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')
    INTO v_ai_msgs, v_ai_msgs_30d
    FROM public.ai_messages;
  END IF;

  IF v_has_notes THEN
    SELECT COUNT(*) INTO v_notes_count FROM public.notes;
  END IF;
  IF v_has_attendance THEN
    SELECT COUNT(*) INTO v_attendance_count FROM public.attendance_records;
  END IF;
  IF v_has_goals THEN
    SELECT COUNT(*) INTO v_goals_count FROM public.goals;
  END IF;
  IF v_has_savings THEN
    SELECT COUNT(*) INTO v_savings_count FROM public.savings_goals;
  END IF;
  IF v_has_debts THEN
    SELECT COUNT(*) INTO v_debts_count FROM public.debts;
  END IF;

  WITH days AS (
    SELECT generate_series(
      (CURRENT_DATE - (v_days - 1)),
      CURRENT_DATE,
      INTERVAL '1 day'
    )::date AS day_date
  ),
  reg_daily AS (
    SELECT (created_at AT TIME ZONE 'UTC')::date AS d, COUNT(*) AS cnt
    FROM auth.users
    WHERE deleted_at IS NULL
      AND created_at >= (CURRENT_DATE - (v_days - 1))::timestamp AT TIME ZONE 'UTC'
    GROUP BY 1
  ),
  signin_daily AS (
    SELECT (last_sign_in_at AT TIME ZONE 'UTC')::date AS d, COUNT(*) AS cnt
    FROM auth.users
    WHERE deleted_at IS NULL
      AND last_sign_in_at IS NOT NULL
      AND last_sign_in_at >= (CURRENT_DATE - (v_days - 1))::timestamp AT TIME ZONE 'UTC'
    GROUP BY 1
  ),
  exp_daily AS (
    SELECT (created_at AT TIME ZONE 'UTC')::date AS d, COUNT(*) AS cnt
    FROM public.expenses
    WHERE v_has_expenses
      AND created_at >= (CURRENT_DATE - (v_days - 1))::timestamp AT TIME ZONE 'UTC'
    GROUP BY 1
  ),
  inc_daily AS (
    SELECT (created_at AT TIME ZONE 'UTC')::date AS d, COUNT(*) AS cnt
    FROM public.incomes
    WHERE v_has_incomes
      AND created_at >= (CURRENT_DATE - (v_days - 1))::timestamp AT TIME ZONE 'UTC'
    GROUP BY 1
  ),
  ai_daily AS (
    SELECT (created_at AT TIME ZONE 'UTC')::date AS d, COUNT(*) AS cnt
    FROM public.ai_messages
    WHERE v_has_ai_msg
      AND created_at >= (CURRENT_DATE - (v_days - 1))::timestamp AT TIME ZONE 'UTC'
    GROUP BY 1
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'date', to_char(days.day_date, 'YYYY-MM-DD'),
        'registrations', COALESCE(r.cnt, 0),
        'activeUsers', COALESCE(s.cnt, 0),
        'expenses', COALESCE(e.cnt, 0),
        'incomes', COALESCE(i.cnt, 0),
        'aiMessages', COALESCE(a.cnt, 0)
      )
      ORDER BY days.day_date ASC
    ),
    '[]'::jsonb
  )
  INTO v_daily_series
  FROM days
  LEFT JOIN reg_daily r ON r.d = days.day_date
  LEFT JOIN signin_daily s ON s.d = days.day_date
  LEFT JOIN exp_daily e ON e.d = days.day_date
  LEFT JOIN inc_daily i ON i.d = days.day_date
  LEFT JOIN ai_daily a ON a.d = days.day_date;

  WITH activity_union AS (
    SELECT
      'reg-' || u.id::text AS id,
      COALESCE(u.email, 'Unknown user') AS actor,
      'Registered OVELIS account' AS action,
      'Authentication' AS module,
      u.created_at AS occurred_at
    FROM auth.users u
    WHERE u.deleted_at IS NULL

    UNION ALL

    SELECT
      'audit-' || l.id::text AS id,
      COALESCE(NULLIF(l.actor_email, ''), 'Admin') AS actor,
      l.action AS action,
      'Admin Security' AS module,
      l.created_at AS occurred_at
    FROM public.admin_audit_logs l

    UNION ALL

    SELECT
      'exp-' || e.id::text AS id,
      COALESCE(u.email, e.user_id::text) AS actor,
      'Recorded an expense entry' AS action,
      'Expenses' AS module,
      e.created_at AS occurred_at
    FROM public.expenses e
    LEFT JOIN auth.users u ON u.id = e.user_id

    UNION ALL

    SELECT
      'inc-' || i.id::text AS id,
      COALESCE(u.email, i.user_id::text) AS actor,
      'Recorded an income entry' AS action,
      'Income' AS module,
      i.created_at AS occurred_at
    FROM public.incomes i
    LEFT JOIN auth.users u ON u.id = i.user_id

    UNION ALL

    SELECT
      'ai-' || c.id::text AS id,
      COALESCE(u.email, c.user_id::text) AS actor,
      'Used OVELIS AI conversation' AS action,
      'OVELIS AI' AS module,
      COALESCE(c.last_message_at, c.created_at) AS occurred_at
    FROM public.ai_conversations c
    LEFT JOIN auth.users u ON u.id = c.user_id
  ),
  recent_limited AS (
    SELECT *
    FROM activity_union
    WHERE occurred_at IS NOT NULL
    ORDER BY occurred_at DESC
    LIMIT 20
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'actor', r.actor,
        'action', r.action,
        'module', r.module,
        'occurredAt', r.occurred_at
      )
      ORDER BY r.occurred_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_recent_activity
  FROM recent_limited r;

  RETURN jsonb_build_object(
    'windowDays', v_days,
    'generatedAt', NOW(),
    'users', jsonb_build_object(
      'totalUsers', v_total_users,
      'verifiedUsers', v_verified_users,
      'activeUsers7d', v_active_7d,
      'activeUsers30d', v_active_30d,
      'newUsersToday', v_new_today,
      'newUsers7d', v_new_7d,
      'newUsers30d', v_new_30d,
      'providers', v_providers
    ),
    'activity', jsonb_build_object(
      'expensesCount', v_expenses_count,
      'expensesLast30dCount', v_expenses_30d,
      'incomesCount', v_incomes_count,
      'incomesLast30dCount', v_incomes_30d,
      'currencyTotals', v_currency_totals,
      'aiConversationsCount', v_ai_convs,
      'aiMessagesCount', v_ai_msgs,
      'aiMessagesLast30dCount', v_ai_msgs_30d,
      'aiActiveUsersCount', v_ai_users,
      'aiLanguageBreakdown', v_ai_languages,
      'notesCount', v_notes_count,
      'attendanceCount', v_attendance_count,
      'goalsCount', v_goals_count,
      'savingsGoalsCount', v_savings_count,
      'debtsCount', v_debts_count
    ),
    'dailySeries', v_daily_series,
    'recentActivity', v_recent_activity,
    'capabilities', jsonb_build_object(
      'subscriptionsAvailable', to_regclass('public.subscription_plans') IS NOT NULL AND to_regclass('public.user_subscriptions') IS NOT NULL,
      'aiLatencyTelemetryAvailable', false,
      'supportTicketsAvailable', to_regclass('public.support_tickets') IS NOT NULL,
      'announcementsAvailable', to_regclass('public.admin_announcements') IS NOT NULL OR to_regclass('public.announcements') IS NOT NULL,
      'adminSettingsAvailable', to_regclass('public.admin_settings') IS NOT NULL
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_users(
  p_search TEXT DEFAULT '',
  p_page INTEGER DEFAULT 1,
  p_page_size INTEGER DEFAULT 20
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_search TEXT := LOWER(BTRIM(COALESCE(p_search, '')));
  v_page INTEGER := GREATEST(COALESCE(p_page, 1), 1);
  v_page_size INTEGER := LEAST(GREATEST(COALESCE(p_page_size, 20), 1), 50);
  v_offset INTEGER := (v_page - 1) * v_page_size;
  v_total_count BIGINT := 0;
  v_users JSONB := '[]'::jsonb;
BEGIN
  IF NOT public.is_ovelis_admin() THEN
    RAISE EXCEPTION 'Forbidden: OVELIS super_admin privileges required.';
  END IF;

  SELECT COUNT(*)
  INTO v_total_count
  FROM auth.users u
  LEFT JOIN public.profiles p ON p.id = u.id
  WHERE u.deleted_at IS NULL
    AND (
      v_search = ''
      OR LOWER(COALESCE(u.email, '')) LIKE '%' || v_search || '%'
      OR LOWER(COALESCE(to_jsonb(p)->>'display_name', '')) LIKE '%' || v_search || '%'
    );

  WITH page_users AS (
    SELECT
      u.id,
      COALESCE(u.email, '') AS email,
      COALESCE(NULLIF(BTRIM(COALESCE(to_jsonb(p)->>'display_name', '')), ''), SPLIT_PART(COALESCE(u.email, 'User'), '@', 1)) AS display_name,
      COALESCE(NULLIF(LOWER(u.raw_app_meta_data->>'role'), ''), 'user') AS app_role,
      COALESCE(NULLIF(LOWER(u.raw_app_meta_data->>'provider'), ''), 'email') AS auth_provider,
      COALESCE(u.email_confirmed_at, u.confirmed_at) IS NOT NULL AS email_confirmed,
      (u.banned_until IS NOT NULL AND u.banned_until > NOW()) AS is_banned,
      COALESCE(NULLIF(UPPER(COALESCE(to_jsonb(us)->>'currency_code', to_jsonb(us)->>'currency')), ''), 'INR') AS currency,
      u.created_at,
      u.last_sign_in_at
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    LEFT JOIN public.user_settings us ON us.user_id = u.id
    WHERE u.deleted_at IS NULL
      AND (
        v_search = ''
        OR LOWER(COALESCE(u.email, '')) LIKE '%' || v_search || '%'
        OR LOWER(COALESCE(to_jsonb(p)->>'display_name', '')) LIKE '%' || v_search || '%'
      )
    ORDER BY u.created_at DESC
    LIMIT v_page_size
    OFFSET v_offset
  ),
  exp_counts AS (
    SELECT user_id, COUNT(*)::bigint AS cnt
    FROM public.expenses
    WHERE user_id IN (SELECT id FROM page_users)
    GROUP BY user_id
  ),
  inc_counts AS (
    SELECT user_id, COUNT(*)::bigint AS cnt
    FROM public.incomes
    WHERE user_id IN (SELECT id FROM page_users)
    GROUP BY user_id
  ),
  ai_conv_counts AS (
    SELECT user_id, COUNT(*)::bigint AS cnt
    FROM public.ai_conversations
    WHERE user_id IN (SELECT id FROM page_users)
    GROUP BY user_id
  ),
  ai_msg_counts AS (
    SELECT user_id, COUNT(*)::bigint AS cnt
    FROM public.ai_messages
    WHERE user_id IN (SELECT id FROM page_users)
    GROUP BY user_id
  ),
  note_counts AS (
    SELECT user_id, COUNT(*)::bigint AS cnt
    FROM public.notes
    WHERE user_id IN (SELECT id FROM page_users)
    GROUP BY user_id
  ),
  att_counts AS (
    SELECT user_id, COUNT(*)::bigint AS cnt
    FROM public.attendance_records
    WHERE user_id IN (SELECT id FROM page_users)
    GROUP BY user_id
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', pu.id,
        'email', pu.email,
        'displayName', pu.display_name,
        'role', pu.app_role,
        'provider', pu.auth_provider,
        'emailConfirmed', pu.email_confirmed,
        'isBanned', pu.is_banned,
        'currency', pu.currency,
        'createdAt', pu.created_at,
        'lastSignInAt', pu.last_sign_in_at,
        'expensesCount', COALESCE(ec.cnt, 0),
        'incomesCount', COALESCE(ic.cnt, 0),
        'aiConversationsCount', COALESCE(acc.cnt, 0),
        'aiMessagesCount', COALESCE(amc.cnt, 0),
        'notesCount', COALESCE(nc.cnt, 0),
        'attendanceCount', COALESCE(ac.cnt, 0)
      )
      ORDER BY pu.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_users
  FROM page_users pu
  LEFT JOIN exp_counts ec ON ec.user_id = pu.id
  LEFT JOIN inc_counts ic ON ic.user_id = pu.id
  LEFT JOIN ai_conv_counts acc ON acc.user_id = pu.id
  LEFT JOIN ai_msg_counts amc ON amc.user_id = pu.id
  LEFT JOIN note_counts nc ON nc.user_id = pu.id
  LEFT JOIN att_counts ac ON ac.user_id = pu.id;

  RETURN jsonb_build_object(
    'users', v_users,
    'totalCount', v_total_count,
    'page', v_page,
    'pageSize', v_page_size,
    'generatedAt', NOW()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_dashboard_overview(INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_dashboard_overview(INTEGER) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_list_users(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_users(TEXT, INTEGER, INTEGER) TO authenticated;
