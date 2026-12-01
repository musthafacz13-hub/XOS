-- ============================================================================
-- Migration: 20261201_admin_role_rbac.sql
-- Description: Additive Server-Side RBAC & Audit Logging for OVELIS Admin
-- Official Admin Account: muhammedmusthafalinkdin@gmail.com
-- Safety Guarantee:
--   - 100% additive: creates new admin_users and admin_audit_logs tables only.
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

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created
  ON public.admin_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_actor
  ON public.admin_audit_logs (actor_user_id, created_at DESC);

-- ============================================================================
-- 2. ROW LEVEL SECURITY (STRICT FAIL-CLOSED)
-- ============================================================================

ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;

-- Users can only read their own admin role row; client writes are never allowed.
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
      AND u.deleted_at IS NULL
      AND COALESCE(u.email_confirmed_at, u.confirmed_at) IS NOT NULL
      AND (u.banned_until IS NULL OR u.banned_until <= NOW())
      AND LOWER(u.email) = LOWER(au.email)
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
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'is_admin', false,
      'role', null,
      'email', null,
      'user_id', null,
      'verified_at', NOW()
    );
  END IF;

  SELECT
    au.user_id,
    u.email,
    au.role,
    au.is_active
  INTO v_row
  FROM public.admin_users au
  INNER JOIN auth.users u ON u.id = au.user_id
  WHERE au.user_id = v_uid
    AND au.is_active = true
    AND u.deleted_at IS NULL
    AND COALESCE(u.email_confirmed_at, u.confirmed_at) IS NOT NULL
    AND (u.banned_until IS NULL OR u.banned_until <= NOW())
    AND LOWER(u.email) = LOWER(au.email)
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'is_admin', false,
      'role', null,
      'email', null,
      'user_id', v_uid,
      'verified_at', NOW()
    );
  END IF;

  RETURN jsonb_build_object(
    'is_admin', true,
    'role', v_row.role,
    'email', v_row.email,
    'user_id', v_row.user_id,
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
    RAISE EXCEPTION 'Forbidden: OVELIS administrator privileges required.';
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

-- Allow only verified active admins to read admin_audit_logs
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
-- 4. SYNC TRIGGERS (KEEP UPDATED_AT & APP_METADATA CONSISTENT)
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

CREATE OR REPLACE FUNCTION public.sync_admin_user_app_metadata()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.is_active THEN
    UPDATE auth.users
    SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) ||
      jsonb_build_object('role', NEW.role, 'is_admin', true)
    WHERE id = NEW.user_id;
  ELSE
    UPDATE auth.users
    SET raw_app_meta_data = (COALESCE(raw_app_meta_data, '{}'::jsonb) - 'is_admin') ||
      jsonb_build_object('role', 'user')
    WHERE id = NEW.user_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_users_sync_metadata ON public.admin_users;
CREATE TRIGGER trg_admin_users_sync_metadata
  AFTER INSERT OR UPDATE OF role, is_active ON public.admin_users
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_admin_user_app_metadata();

-- ============================================================================
-- 5. CHECK EXISTING AUTH USER & ASSIGN OFFICIAL OVELIS ADMIN ROLE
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
    confirmed_at,
    deleted_at
  INTO v_admin_user
  FROM auth.users
  WHERE LOWER(email) = v_official_email
    AND deleted_at IS NULL
  ORDER BY created_at ASC
  LIMIT 1;

  IF FOUND THEN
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
      v_admin_user.email,
      'super_admin',
      true,
      'migration_20261201',
      'Official OVELIS Super Admin account'
    )
    ON CONFLICT (user_id) DO UPDATE
    SET
      email = EXCLUDED.email,
      role = 'super_admin',
      is_active = true,
      assigned_by = EXCLUDED.assigned_by,
      updated_at = NOW();

    -- Non-destructive merge into server-managed raw_app_meta_data
    UPDATE auth.users
    SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) ||
      '{"role":"super_admin","is_admin":true}'::jsonb
    WHERE id = v_admin_user.id;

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
      v_admin_user.email,
      'admin_role_assigned',
      'admin_users',
      v_admin_user.id::text,
      jsonb_build_object(
        'role', 'super_admin',
        'email_confirmed', COALESCE(v_admin_user.email_confirmed_at, v_admin_user.confirmed_at) IS NOT NULL
      )
    );

    RAISE NOTICE 'OVELIS Admin role (super_admin) verified and assigned to existing Auth user % (%).',
      v_admin_user.email, v_admin_user.id;
  ELSE
    RAISE NOTICE 'Auth user % not yet found in auth.users. Verification trigger armed for confirmed sign-up/Google OAuth.',
      v_official_email;
  END IF;
END $$;

-- Automatically bind official verified admin if muhammedmusthafalinkdin@gmail.com signs up / signs in later
CREATE OR REPLACE FUNCTION public.assign_official_ovelis_admin_on_confirm()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF LOWER(COALESCE(NEW.email, '')) = 'muhammedmusthafalinkdin@gmail.com'
     AND NEW.deleted_at IS NULL
     AND COALESCE(NEW.email_confirmed_at, NEW.confirmed_at) IS NOT NULL THEN
    INSERT INTO public.admin_users (
      user_id,
      email,
      role,
      is_active,
      assigned_by,
      notes
    )
    VALUES (
      NEW.id,
      NEW.email,
      'super_admin',
      true,
      'verified_auth_trigger',
      'Official OVELIS Super Admin account'
    )
    ON CONFLICT (user_id) DO UPDATE
    SET
      email = EXCLUDED.email,
      role = 'super_admin',
      is_active = true,
      updated_at = NOW();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auth_users_official_ovelis_admin ON auth.users;
CREATE TRIGGER trg_auth_users_official_ovelis_admin
  AFTER INSERT OR UPDATE OF email_confirmed_at, email ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.assign_official_ovelis_admin_on_confirm();
