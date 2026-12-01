-- ============================================================================
-- Migration: 20261201_admin_console_modules.sql
-- Description: Additive Admin Backend Tables & Security Hardening for OVELIS:
--              - public.admin_announcements
--              - public.support_tickets & public.support_ticket_messages
--              - public.subscription_plans & public.user_subscriptions
--              - public.admin_settings
--              - Search-path hardening for existing AI trigger functions
-- Safety Guarantee:
--   - 100% additive & reversible: never touches user financial tables,
--     profiles, auth.users, or on_auth_user_created signup triggers.
--   - RLS enabled on every new table; zero client writes to admin-managed tables.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. HARDEN EXISTING FUNCTION SEARCH_PATH (NON-BREAKING)
-- ============================================================================
DO $$
BEGIN
  IF to_regprocedure('public.prevent_ai_conversation_user_change()') IS NOT NULL THEN
    ALTER FUNCTION public.prevent_ai_conversation_user_change() SET search_path = '';
  END IF;
  IF to_regprocedure('public.validate_ai_message_ownership_and_immutability()') IS NOT NULL THEN
    ALTER FUNCTION public.validate_ai_message_ownership_and_immutability() SET search_path = '';
  END IF;
  IF to_regprocedure('public.sync_ai_conversation_on_message_insert()') IS NOT NULL THEN
    ALTER FUNCTION public.sync_ai_conversation_on_message_insert() SET search_path = '';
  END IF;
END $$;

-- Shared updated_at helper with fixed empty search_path
CREATE OR REPLACE FUNCTION public.touch_ovelis_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 2. ANNOUNCEMENTS (public.admin_announcements)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.admin_announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 4000),
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'success', 'warning', 'critical')),
  audience TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'authenticated', 'new_users')),
  is_published BOOLEAN NOT NULL DEFAULT false,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_email TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_announcements_published
  ON public.admin_announcements (is_published, created_at DESC);

DROP TRIGGER IF EXISTS trg_admin_announcements_updated_at ON public.admin_announcements;
CREATE TRIGGER trg_admin_announcements_updated_at
  BEFORE UPDATE ON public.admin_announcements
  FOR EACH ROW EXECUTE FUNCTION public.touch_ovelis_updated_at();

ALTER TABLE public.admin_announcements ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.admin_announcements FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_announcements TO authenticated;

DROP POLICY IF EXISTS "admin_announcements_select_published_or_admin" ON public.admin_announcements;
CREATE POLICY "admin_announcements_select_published_or_admin"
  ON public.admin_announcements
  FOR SELECT
  TO authenticated
  USING (
    public.is_ovelis_admin()
    OR (
      is_published = true
      AND (starts_at IS NULL OR starts_at <= NOW())
      AND (ends_at IS NULL OR ends_at >= NOW())
    )
  );

-- Safely reconcile any legacy rows from public.announcements (if that table exists)
-- into public.admin_announcements without dropping or altering public.announcements.
DO $$
BEGIN
  IF to_regclass('public.announcements') IS NOT NULL THEN
    INSERT INTO public.admin_announcements (
      id,
      title,
      body,
      severity,
      audience,
      is_published,
      starts_at,
      ends_at,
      created_by_email,
      created_at,
      updated_at
    )
    SELECT
      COALESCE(NULLIF(j->>'id', '')::uuid, gen_random_uuid()),
      LEFT(COALESCE(NULLIF(BTRIM(j->>'title'), ''), 'Announcement'), 160),
      LEFT(COALESCE(NULLIF(BTRIM(COALESCE(j->>'body', j->>'content', j->>'message')), ''), 'Announcement'), 4000),
      CASE WHEN (j->>'severity') IN ('info', 'success', 'warning', 'critical') THEN j->>'severity' ELSE 'info' END,
      CASE WHEN (j->>'audience') IN ('all', 'authenticated', 'new_users') THEN j->>'audience' ELSE 'all' END,
      COALESCE((j->>'is_published')::boolean, true),
      NULLIF(j->>'starts_at', '')::timestamptz,
      NULLIF(j->>'ends_at', '')::timestamptz,
      COALESCE(j->>'created_by_email', ''),
      COALESCE(NULLIF(j->>'created_at', '')::timestamptz, NOW()),
      COALESCE(NULLIF(j->>'updated_at', '')::timestamptz, NOW())
    FROM public.announcements a
    CROSS JOIN LATERAL to_jsonb(a) AS j
    ON CONFLICT (id) DO NOTHING;
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'Skipped legacy public.announcements reconciliation: %', SQLERRM;
END $$;

-- ============================================================================
-- 3. SUPPORT TICKETS & MESSAGES
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL CHECK (char_length(btrim(subject)) BETWEEN 1 AND 200),
  category TEXT NOT NULL DEFAULT 'general' CHECK (category IN ('general', 'billing', 'bug', 'account', 'ai')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_user_status
  ON public.support_tickets (user_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_status_updated
  ON public.support_tickets (status, updated_at DESC);

DROP TRIGGER IF EXISTS trg_support_tickets_updated_at ON public.support_tickets;
CREATE TRIGGER trg_support_tickets_updated_at
  BEFORE UPDATE ON public.support_tickets
  FOR EACH ROW EXECUTE FUNCTION public.touch_ovelis_updated_at();

CREATE TABLE IF NOT EXISTS public.support_ticket_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  sender_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  sender_role TEXT NOT NULL DEFAULT 'user' CHECK (sender_role IN ('user', 'admin')),
  sender_email TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL CHECK (char_length(btrim(message)) BETWEEN 1 AND 5000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_messages_ticket_created
  ON public.support_ticket_messages (ticket_id, created_at ASC);

ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_ticket_messages ENABLE ROW LEVEL SECURITY;

REVOKE DELETE, TRUNCATE ON public.support_tickets FROM PUBLIC, anon, authenticated;
REVOKE UPDATE, DELETE, TRUNCATE ON public.support_ticket_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.support_tickets TO authenticated;
GRANT SELECT, INSERT ON public.support_ticket_messages TO authenticated;

DROP POLICY IF EXISTS "support_tickets_select_own_or_admin" ON public.support_tickets;
CREATE POLICY "support_tickets_select_own_or_admin"
  ON public.support_tickets
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_ovelis_admin());

DROP POLICY IF EXISTS "support_tickets_insert_own" ON public.support_tickets;
CREATE POLICY "support_tickets_insert_own"
  ON public.support_tickets
  FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid() AND status = 'open');

DROP POLICY IF EXISTS "support_ticket_messages_select_own_or_admin" ON public.support_ticket_messages;
CREATE POLICY "support_ticket_messages_select_own_or_admin"
  ON public.support_ticket_messages
  FOR SELECT
  TO authenticated
  USING (
    public.is_ovelis_admin()
    OR EXISTS (
      SELECT 1 FROM public.support_tickets t
      WHERE t.id = ticket_id AND t.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "support_ticket_messages_insert_own" ON public.support_ticket_messages;
CREATE POLICY "support_ticket_messages_insert_own"
  ON public.support_ticket_messages
  FOR INSERT
  TO authenticated
  WITH CHECK (
    sender_user_id = auth.uid()
    AND sender_role = 'user'
    AND EXISTS (
      SELECT 1 FROM public.support_tickets t
      WHERE t.id = ticket_id AND t.user_id = auth.uid()
    )
  );

-- ============================================================================
-- 4. SUBSCRIPTION PLANS & USER SUBSCRIPTIONS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.subscription_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL CHECK (char_length(btrim(code)) BETWEEN 1 AND 64),
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  price_monthly NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (price_monthly >= 0),
  price_yearly NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (price_yearly >= 0),
  currency VARCHAR(10) NOT NULL DEFAULT 'INR',
  ai_monthly_limit INTEGER NOT NULL DEFAULT 100 CHECK (ai_monthly_limit >= 0),
  features JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_subscription_plans_updated_at ON public.subscription_plans;
CREATE TRIGGER trg_subscription_plans_updated_at
  BEFORE UPDATE ON public.subscription_plans
  FOR EACH ROW EXECUTE FUNCTION public.touch_ovelis_updated_at();

CREATE TABLE IF NOT EXISTS public.user_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID UNIQUE NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL DEFAULT '',
  plan_id UUID NOT NULL REFERENCES public.subscription_plans(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'trialing', 'past_due', 'canceled')),
  billing_cycle TEXT NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly', 'yearly')),
  current_period_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  current_period_end TIMESTAMPTZ,
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT false,
  notes TEXT NOT NULL DEFAULT '' CHECK (char_length(notes) <= 500),
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_subscriptions_plan_status
  ON public.user_subscriptions (plan_id, status);

DROP TRIGGER IF EXISTS trg_user_subscriptions_updated_at ON public.user_subscriptions;
CREATE TRIGGER trg_user_subscriptions_updated_at
  BEFORE UPDATE ON public.user_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.touch_ovelis_updated_at();

ALTER TABLE public.subscription_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_subscriptions ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.subscription_plans FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.user_subscriptions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.subscription_plans TO authenticated;
GRANT SELECT ON public.user_subscriptions TO authenticated;

DROP POLICY IF EXISTS "subscription_plans_select_active_or_admin" ON public.subscription_plans;
CREATE POLICY "subscription_plans_select_active_or_admin"
  ON public.subscription_plans
  FOR SELECT
  TO authenticated
  USING (is_active = true OR public.is_ovelis_admin());

DROP POLICY IF EXISTS "user_subscriptions_select_own_or_admin" ON public.user_subscriptions;
CREATE POLICY "user_subscriptions_select_own_or_admin"
  ON public.user_subscriptions
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_ovelis_admin());

-- ============================================================================
-- 5. ADMIN SETTINGS (public.admin_settings)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.admin_settings (
  key TEXT PRIMARY KEY CHECK (char_length(btrim(key)) BETWEEN 1 AND 80),
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 300),
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by_email TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_admin_settings_updated_at ON public.admin_settings;
CREATE TRIGGER trg_admin_settings_updated_at
  BEFORE UPDATE ON public.admin_settings
  FOR EACH ROW EXECUTE FUNCTION public.touch_ovelis_updated_at();

ALTER TABLE public.admin_settings ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.admin_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_settings TO authenticated;

DROP POLICY IF EXISTS "admin_settings_select_admin_only" ON public.admin_settings;
CREATE POLICY "admin_settings_select_admin_only"
  ON public.admin_settings
  FOR SELECT
  TO authenticated
  USING (public.is_ovelis_admin());
