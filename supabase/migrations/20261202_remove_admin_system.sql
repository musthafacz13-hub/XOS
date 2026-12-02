-- ============================================================================
-- Migration: 20261202_remove_admin_system.sql
-- Description: Complete & Idempotent Removal of the OVELIS Admin System
--              (Converts OVELIS back to a clean, user-only personal finance app)
--
-- PRE-FLIGHT SAFETY CHECK (run manually before applying in production):
--   1. Inspect row counts / export backups if any records exist:
--      SELECT table_name
--      FROM information_schema.tables
--      WHERE table_schema = 'public'
--        AND table_name IN (
--          'admin_users', 'admin_audit_logs', 'admin_announcements',
--          'support_tickets', 'support_ticket_messages',
--          'subscription_plans', 'user_subscriptions', 'admin_settings'
--        );
--   2. Verify no unexpected external FKs point at those tables:
--      SELECT conrelid::regclass AS referencing_table, conname
--      FROM pg_constraint
--      WHERE contype = 'f'
--        AND confrelid IN (
--          to_regclass('public.admin_users'),
--          to_regclass('public.admin_audit_logs'),
--          to_regclass('public.admin_announcements'),
--          to_regclass('public.support_tickets'),
--          to_regclass('public.support_ticket_messages'),
--          to_regclass('public.subscription_plans'),
--          to_regclass('public.user_subscriptions'),
--          to_regclass('public.admin_settings')
--        );
--
-- SAFETY GUARANTEES:
--   - Preserves ALL auth.users accounts (including muhammedmusthafalinkdin@gmail.com).
--   - Preserves ALL user_metadata and unrelated app_metadata (provider, providers, etc.).
--   - Preserves ALL ordinary user data & financial records:
--     profiles, user_settings, expenses, incomes, attendance_records,
--     salary_payouts, savings_goals, savings_transactions, goals, notes,
--     ai_chat_sessions, ai_chat_messages, ai_conversations, ai_messages.
--   - Legacy public.announcements (not created by OVELIS migrations) is NOT dropped
--     automatically; inspect separately in Supabase if present.
--   - Rollback: Restore from pre-migration backup and/or re-apply
--     20261201_admin_role_rbac.sql + 20261201_admin_console_modules.sql.
-- ============================================================================

-- ============================================================================
-- 1. OWNER ACCOUNT ROLE CONVERSION (RESTORE ORDINARY USER ROLE)
--    Removes only app_metadata.role ('super_admin' / 'admin') for the owner
--    while keeping the Auth account, UID, email, user_metadata, and all data.
-- ============================================================================
DO $$
DECLARE
  v_official_email CONSTANT TEXT := 'muhammedmusthafalinkdin@gmail.com';
BEGIN
  UPDATE auth.users
  SET
    raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) - 'role',
    updated_at = NOW()
  WHERE LOWER(email) = v_official_email
    AND deleted_at IS NULL
    AND COALESCE(raw_app_meta_data->>'role', '') IN ('super_admin', 'admin');

  RAISE NOTICE 'Removed admin role claim from auth.users app_metadata for % (if present).', v_official_email;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Insufficient privilege to update auth.users in SQL migration; remove app_metadata.role via Supabase Auth Admin API (PUT /auth/v1/admin/users/:id) instead.';
END $$;

-- Remove any legacy trigger on auth.users if an early draft ever existed
DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_auth_users_official_ovelis_admin ON auth.users;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Insufficient privilege on auth.users trigger cleanup; verify manually in Supabase if needed.';
END $$;

-- ============================================================================
-- 2. DROP ADMIN RLS POLICIES & TRIGGERS (SAFE WHEN TABLES ALREADY ABSENT)
-- ============================================================================
DO $$
BEGIN
  IF to_regclass('public.support_ticket_messages') IS NOT NULL THEN
    DROP POLICY IF EXISTS "support_ticket_messages_select_own_or_admin" ON public.support_ticket_messages;
    DROP POLICY IF EXISTS "support_ticket_messages_insert_own" ON public.support_ticket_messages;
  END IF;

  IF to_regclass('public.support_tickets') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_support_tickets_updated_at ON public.support_tickets;
    DROP POLICY IF EXISTS "support_tickets_select_own_or_admin" ON public.support_tickets;
    DROP POLICY IF EXISTS "support_tickets_insert_own" ON public.support_tickets;
  END IF;

  IF to_regclass('public.user_subscriptions') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_user_subscriptions_updated_at ON public.user_subscriptions;
    DROP POLICY IF EXISTS "user_subscriptions_select_own_or_admin" ON public.user_subscriptions;
  END IF;

  IF to_regclass('public.subscription_plans') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_subscription_plans_updated_at ON public.subscription_plans;
    DROP POLICY IF EXISTS "subscription_plans_select_active_or_admin" ON public.subscription_plans;
  END IF;

  IF to_regclass('public.admin_announcements') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_admin_announcements_updated_at ON public.admin_announcements;
    DROP POLICY IF EXISTS "admin_announcements_select_published_or_admin" ON public.admin_announcements;
  END IF;

  IF to_regclass('public.admin_settings') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_admin_settings_updated_at ON public.admin_settings;
    DROP POLICY IF EXISTS "admin_settings_select_admin_only" ON public.admin_settings;
  END IF;

  IF to_regclass('public.admin_audit_logs') IS NOT NULL THEN
    DROP POLICY IF EXISTS "admin_audit_logs_select_admin" ON public.admin_audit_logs;
  END IF;

  IF to_regclass('public.admin_users') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_admin_users_sync_metadata ON public.admin_users;
    DROP TRIGGER IF EXISTS trg_admin_users_updated_at ON public.admin_users;
    DROP POLICY IF EXISTS "admin_users_select_own" ON public.admin_users;
  END IF;
END $$;

-- ============================================================================
-- 3. DROP ADMIN TABLES IN STRICT CHILD -> PARENT DEPENDENCY ORDER
-- ============================================================================
DROP INDEX IF EXISTS public.idx_support_ticket_messages_ticket_created;
DROP TABLE IF EXISTS public.support_ticket_messages;

DROP INDEX IF EXISTS public.idx_support_tickets_user_status;
DROP INDEX IF EXISTS public.idx_support_tickets_status_updated;
DROP TABLE IF EXISTS public.support_tickets;

DROP INDEX IF EXISTS public.idx_user_subscriptions_plan_status;
DROP TABLE IF EXISTS public.user_subscriptions;
DROP TABLE IF EXISTS public.subscription_plans;

DROP INDEX IF EXISTS public.idx_admin_announcements_published;
DROP TABLE IF EXISTS public.admin_announcements;

DROP TABLE IF EXISTS public.admin_settings;

DROP INDEX IF EXISTS public.idx_admin_audit_logs_created;
DROP INDEX IF EXISTS public.idx_admin_audit_logs_actor;
DROP TABLE IF EXISTS public.admin_audit_logs;

DROP INDEX IF EXISTS public.idx_admin_users_email_lower;
DROP INDEX IF EXISTS public.idx_admin_users_active_user;
DROP TABLE IF EXISTS public.admin_users;

-- ============================================================================
-- 4. DROP ADMIN SECURITY DEFINER RPCS & TRIGGER FUNCTIONS
-- ============================================================================
DROP FUNCTION IF EXISTS public.admin_get_dashboard_overview(INTEGER);
DROP FUNCTION IF EXISTS public.admin_list_users(TEXT, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.log_admin_event(TEXT, TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.get_my_admin_status();
DROP FUNCTION IF EXISTS public.is_ovelis_admin();
DROP FUNCTION IF EXISTS public.touch_admin_users_updated_at();
DROP FUNCTION IF EXISTS public.touch_ovelis_updated_at();
DROP FUNCTION IF EXISTS public.sync_admin_user_app_metadata();
DROP FUNCTION IF EXISTS public.assign_official_ovelis_admin_on_confirm();

-- ============================================================================
-- 5. POST-CLEANUP VERIFICATION: ENSURE RLS REMAINS ENABLED ON ALL USER TABLES
-- ============================================================================
DO $$
DECLARE
  v_tbl TEXT;
  v_rls BOOLEAN;
  v_user_tables TEXT[] := ARRAY[
    'profiles',
    'user_settings',
    'expenses',
    'incomes',
    'attendance_records',
    'salary_payouts',
    'savings_goals',
    'savings_transactions',
    'goals',
    'notes',
    'ai_chat_sessions',
    'ai_chat_messages',
    'ai_conversations',
    'ai_messages'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_user_tables LOOP
    IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
      SELECT c.relrowsecurity
      INTO v_rls
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = v_tbl;

      IF v_rls IS NOT TRUE THEN
        RAISE EXCEPTION 'Security invariant check failed: RLS is not enabled on public.%', v_tbl;
      END IF;
    END IF;
  END LOOP;
END $$;
