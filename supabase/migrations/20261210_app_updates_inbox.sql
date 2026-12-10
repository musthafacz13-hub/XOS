-- ============================================================================
-- Migration: 20261210_app_updates_inbox.sql
-- Description:
--   Centralized App Updates Inbox & Authorized Publisher System for OVELIS:
--   1. public.app_update_publishers — server-side allowlist of authorized
--      publishers (client writes revoked; synced with app_metadata claim).
--   2. public.app_updates — versioned updates (V1, V2, ...), update_type,
--      title, description, optional changelog_details, draft/published/archived
--      status, and exact server published_at timestamp.
--   3. public.app_update_reads — per-user read tracking for unread indicators.
--   4. Hardened RLS policies & SECURITY DEFINER RPCs (SET search_path = '').
--
-- SAFETY GUARANTEES:
--   - Additive migration only: never modifies, drops, or deletes any financial
--     tables or existing user records.
--   - Idempotent: safe to re-run without altering existing rows.
-- ============================================================================

-- ============================================================================
-- 1. PUBLISHER ALLOWLIST TABLE (READ-ONLY FOR AUTHENTICATED OWN ROW)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.app_update_publishers (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.app_update_publishers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.app_update_publishers FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.app_update_publishers FROM authenticated;
GRANT SELECT ON TABLE public.app_update_publishers TO authenticated;

DROP POLICY IF EXISTS "app_update_publishers_select_own" ON public.app_update_publishers;
CREATE POLICY "app_update_publishers_select_own"
  ON public.app_update_publishers
  FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- Non-destructive seed for confirmed owner accounts if they already exist in auth.users
DO $$
DECLARE
  v_has_deleted_at BOOLEAN := false;
  v_has_confirmed_at BOOLEAN := false;
  v_sql TEXT;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'deleted_at'
  ) INTO v_has_deleted_at;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'email_confirmed_at'
  ) INTO v_has_confirmed_at;

  v_sql := '
    INSERT INTO public.app_update_publishers (user_id, email, is_active)
    SELECT id, LOWER(email), true
    FROM auth.users
    WHERE LOWER(COALESCE(email, '''')) IN (
      ''muhammedmusthafalinkdin@gmail.com'',
      ''musthafacz13@gmail.com''
    )';

  IF v_has_deleted_at THEN
    v_sql := v_sql || ' AND deleted_at IS NULL';
  END IF;

  IF v_has_confirmed_at THEN
    v_sql := v_sql || ' AND email_confirmed_at IS NOT NULL';
  END IF;

  v_sql := v_sql || ' ON CONFLICT (user_id) DO NOTHING;';
  EXECUTE v_sql;
END $$;

-- ============================================================================
-- 2. AUTHORIZATION HELPERS (SECURITY DEFINER, FIXED SEARCH PATH)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_app_updates_publisher()
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
  v_jwt_role TEXT;
  v_is_listed BOOLEAN := false;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  v_jwt_role := LOWER(COALESCE(auth.jwt() -> 'app_metadata' ->> 'app_updates_role', ''));
  IF v_jwt_role = 'publisher' THEN
    RETURN true;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.app_update_publishers p
    WHERE p.user_id = v_uid
      AND p.is_active = true
  )
  INTO v_is_listed;

  RETURN COALESCE(v_is_listed, false);
END;
$$;

REVOKE ALL ON FUNCTION public.is_app_updates_publisher() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_app_updates_publisher() TO authenticated;

CREATE OR REPLACE FUNCTION public.xos_get_app_updates_publisher_status()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.is_app_updates_publisher();
$$;

REVOKE ALL ON FUNCTION public.xos_get_app_updates_publisher_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_get_app_updates_publisher_status() TO authenticated;

-- ============================================================================
-- 3. APP UPDATES TABLE & PER-USER READ RECEIPTS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.app_updates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  version_label TEXT GENERATED ALWAYS AS ('V' || version_number::text) STORED,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  description TEXT NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 2500),
  update_type TEXT NOT NULL CHECK (
    update_type IN (
      'Feature Added',
      'Feature Improved',
      'Bug Fixed',
      'Feature Removed',
      'Security Update'
    )
  ),
  changelog_details TEXT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  published_at TIMESTAMPTZ NULL,
  created_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_app_updates_version_number UNIQUE (version_number)
);

CREATE INDEX IF NOT EXISTS idx_app_updates_feed_order
  ON public.app_updates (status, published_at DESC NULLS LAST, version_number DESC, created_at DESC);

CREATE OR REPLACE FUNCTION public.xos_touch_app_updates_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_touch_app_updates_updated_at() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_app_updates_touch_updated_at ON public.app_updates;
CREATE TRIGGER trg_app_updates_touch_updated_at
  BEFORE INSERT OR UPDATE ON public.app_updates
  FOR EACH ROW
  EXECUTE FUNCTION public.xos_touch_app_updates_updated_at();

ALTER TABLE public.app_updates ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.app_updates FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.app_updates TO authenticated;

DROP POLICY IF EXISTS "app_updates_select_published_or_publisher" ON public.app_updates;
CREATE POLICY "app_updates_select_published_or_publisher"
  ON public.app_updates
  FOR SELECT
  TO authenticated
  USING (status = 'published' OR (SELECT public.is_app_updates_publisher()));

DROP POLICY IF EXISTS "app_updates_insert_publisher_only" ON public.app_updates;
CREATE POLICY "app_updates_insert_publisher_only"
  ON public.app_updates
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT public.is_app_updates_publisher()));

DROP POLICY IF EXISTS "app_updates_update_publisher_only" ON public.app_updates;
CREATE POLICY "app_updates_update_publisher_only"
  ON public.app_updates
  FOR UPDATE
  TO authenticated
  USING ((SELECT public.is_app_updates_publisher()))
  WITH CHECK ((SELECT public.is_app_updates_publisher()));

DROP POLICY IF EXISTS "app_updates_delete_publisher_only" ON public.app_updates;
CREATE POLICY "app_updates_delete_publisher_only"
  ON public.app_updates
  FOR DELETE
  TO authenticated
  USING ((SELECT public.is_app_updates_publisher()));

-- ============================================================================
-- 4. PER-USER READ TRACKING TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.app_update_reads (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  update_id UUID NOT NULL REFERENCES public.app_updates(id) ON DELETE CASCADE,
  read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, update_id)
);

CREATE INDEX IF NOT EXISTS idx_app_update_reads_user
  ON public.app_update_reads (user_id, read_at DESC);

ALTER TABLE public.app_update_reads ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.app_update_reads FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.app_update_reads TO authenticated;

DROP POLICY IF EXISTS "app_update_reads_select_own" ON public.app_update_reads;
CREATE POLICY "app_update_reads_select_own"
  ON public.app_update_reads
  FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "app_update_reads_insert_own_published" ON public.app_update_reads;
CREATE POLICY "app_update_reads_insert_own_published"
  ON public.app_update_reads
  FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.app_updates u
      WHERE u.id = update_id
        AND u.status = 'published'
    )
  );

DROP POLICY IF EXISTS "app_update_reads_update_own" ON public.app_update_reads;
CREATE POLICY "app_update_reads_update_own"
  ON public.app_update_reads
  FOR UPDATE
  TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "app_update_reads_delete_own" ON public.app_update_reads;
CREATE POLICY "app_update_reads_delete_own"
  ON public.app_update_reads
  FOR DELETE
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- ============================================================================
-- 5. PUBLISHER & USER RPCS (VALIDATED, ATOMIC, FIXED SEARCH PATH)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.xos_save_app_update(
  p_id UUID DEFAULT NULL,
  p_version_number INTEGER DEFAULT NULL,
  p_title TEXT DEFAULT NULL,
  p_description TEXT DEFAULT NULL,
  p_update_type TEXT DEFAULT NULL,
  p_changelog_details TEXT DEFAULT NULL,
  p_status TEXT DEFAULT 'draft'
)
RETURNS public.app_updates
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
  v_existing public.app_updates%ROWTYPE;
  v_result public.app_updates%ROWTYPE;
  v_clean_title TEXT;
  v_clean_description TEXT;
  v_clean_type TEXT;
  v_clean_details TEXT;
  v_clean_status TEXT;
  v_version_number INTEGER;
  v_published_at TIMESTAMPTZ;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_app_updates_publisher() THEN
    RAISE EXCEPTION 'Unauthorized: only authorized publishers can create or edit app updates.'
      USING ERRCODE = '42501';
  END IF;

  v_clean_title := btrim(COALESCE(p_title, ''));
  IF char_length(v_clean_title) < 1 OR char_length(v_clean_title) > 160 THEN
    RAISE EXCEPTION 'Update title must be between 1 and 160 characters.';
  END IF;

  v_clean_description := btrim(COALESCE(p_description, ''));
  IF char_length(v_clean_description) < 1 OR char_length(v_clean_description) > 2500 THEN
    RAISE EXCEPTION 'Update description must be between 1 and 2500 characters.';
  END IF;

  v_clean_type := btrim(COALESCE(p_update_type, ''));
  IF v_clean_type NOT IN (
    'Feature Added',
    'Feature Improved',
    'Bug Fixed',
    'Feature Removed',
    'Security Update'
  ) THEN
    RAISE EXCEPTION 'Invalid update type: %', COALESCE(p_update_type, 'NULL');
  END IF;

  v_clean_status := LOWER(btrim(COALESCE(p_status, 'draft')));
  IF v_clean_status NOT IN ('draft', 'published', 'archived') THEN
    RAISE EXCEPTION 'Invalid update status: %', COALESCE(p_status, 'NULL');
  END IF;

  v_clean_details := NULLIF(btrim(COALESCE(p_changelog_details, '')), '');
  IF v_clean_details IS NOT NULL AND char_length(v_clean_details) > 8000 THEN
    RAISE EXCEPTION 'Changelog details cannot exceed 8000 characters.';
  END IF;

  IF p_id IS NULL THEN
    IF p_version_number IS NULL THEN
      SELECT COALESCE(MAX(version_number), 0) + 1
      INTO v_version_number
      FROM public.app_updates;
    ELSE
      v_version_number := p_version_number;
    END IF;

    IF v_version_number < 1 THEN
      RAISE EXCEPTION 'Version number must be V1 or higher.';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.app_updates u WHERE u.version_number = v_version_number
    ) THEN
      RAISE EXCEPTION 'Version V% already exists. Choose a unique version number.', v_version_number
        USING ERRCODE = '23505';
    END IF;

    v_published_at := CASE WHEN v_clean_status = 'published' THEN NOW() ELSE NULL END;

    INSERT INTO public.app_updates (
      version_number,
      title,
      description,
      update_type,
      changelog_details,
      status,
      published_at,
      created_by
    ) VALUES (
      v_version_number,
      v_clean_title,
      v_clean_description,
      v_clean_type,
      v_clean_details,
      v_clean_status,
      v_published_at,
      v_uid
    )
    RETURNING * INTO v_result;

    RETURN v_result;
  END IF;

  SELECT *
  INTO v_existing
  FROM public.app_updates
  WHERE id = p_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'App update not found.';
  END IF;

  v_version_number := COALESCE(p_version_number, v_existing.version_number);
  IF v_version_number < 1 THEN
    RAISE EXCEPTION 'Version number must be V1 or higher.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.app_updates u
    WHERE u.version_number = v_version_number
      AND u.id <> p_id
  ) THEN
    RAISE EXCEPTION 'Version V% already exists. Choose a unique version number.', v_version_number
      USING ERRCODE = '23505';
  END IF;

  IF v_clean_status = 'published' THEN
    v_published_at := COALESCE(v_existing.published_at, NOW());
  ELSE
    v_published_at := v_existing.published_at;
  END IF;

  UPDATE public.app_updates
  SET
    version_number = v_version_number,
    title = v_clean_title,
    description = v_clean_description,
    update_type = v_clean_type,
    changelog_details = v_clean_details,
    status = v_clean_status,
    published_at = v_published_at,
    updated_at = NOW()
  WHERE id = p_id
  RETURNING * INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_save_app_update(UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_save_app_update(UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.xos_set_app_update_status(
  p_id UUID,
  p_status TEXT
)
RETURNS public.app_updates
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
  v_clean_status TEXT;
  v_existing public.app_updates%ROWTYPE;
  v_result public.app_updates%ROWTYPE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_app_updates_publisher() THEN
    RAISE EXCEPTION 'Unauthorized: only authorized publishers can change app update status.'
      USING ERRCODE = '42501';
  END IF;

  IF p_id IS NULL THEN
    RAISE EXCEPTION 'Update ID is required.';
  END IF;

  v_clean_status := LOWER(btrim(COALESCE(p_status, '')));
  IF v_clean_status NOT IN ('draft', 'published', 'archived') THEN
    RAISE EXCEPTION 'Invalid update status: %', COALESCE(p_status, 'NULL');
  END IF;

  SELECT *
  INTO v_existing
  FROM public.app_updates
  WHERE id = p_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'App update not found.';
  END IF;

  UPDATE public.app_updates
  SET
    status = v_clean_status,
    published_at = CASE
      WHEN v_clean_status = 'published' THEN COALESCE(v_existing.published_at, NOW())
      ELSE v_existing.published_at
    END,
    updated_at = NOW()
  WHERE id = p_id
  RETURNING * INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_set_app_update_status(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_set_app_update_status(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.xos_mark_app_update_read(p_update_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_update_id IS NULL THEN
    RAISE EXCEPTION 'Update ID is required.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.app_updates u
    WHERE u.id = p_update_id
      AND u.status = 'published'
  ) THEN
    RETURN false;
  END IF;

  INSERT INTO public.app_update_reads (user_id, update_id)
  VALUES (v_uid, p_update_id)
  ON CONFLICT (user_id, update_id) DO NOTHING;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_mark_app_update_read(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_mark_app_update_read(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.xos_mark_all_app_updates_read()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
  v_inserted INTEGER := 0;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  WITH inserted AS (
    INSERT INTO public.app_update_reads (user_id, update_id)
    SELECT v_uid, u.id
    FROM public.app_updates u
    WHERE u.status = 'published'
    ON CONFLICT (user_id, update_id) DO NOTHING
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_inserted FROM inserted;

  RETURN COALESCE(v_inserted, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.xos_mark_all_app_updates_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_mark_all_app_updates_read() TO authenticated;
