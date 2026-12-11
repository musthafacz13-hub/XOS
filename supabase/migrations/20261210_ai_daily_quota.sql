-- ============================================================================
-- OVELIS AI Daily Quota Enforcement (100 requests/day per authenticated user)
-- Additive security hardening migration:
-- - Stores per-user UTC daily AI request counts in public.ai_daily_usage
-- - Enforces RLS so authenticated users can read ONLY their own count and
--   cannot insert, update, delete, or reset usage records directly
-- - Exposes atomic SECURITY DEFINER RPC xos_consume_ai_daily_quota(TEXT)
--   using auth.uid() and fixed search_path
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.ai_daily_usage (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  usage_date DATE NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0 AND request_count <= 100),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, usage_date)
);

ALTER TABLE public.ai_daily_usage ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ai_daily_usage FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ai_daily_usage TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_daily_usage TO service_role;

DROP POLICY IF EXISTS "Users can view own AI daily usage" ON public.ai_daily_usage;
CREATE POLICY "Users can view own AI daily usage"
  ON public.ai_daily_usage
  FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE OR REPLACE FUNCTION public.xos_consume_ai_daily_quota(
  p_endpoint TEXT DEFAULT NULL
)
RETURNS TABLE (
  allowed BOOLEAN,
  used_count INTEGER,
  remaining_count INTEGER,
  daily_limit INTEGER,
  reset_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_daily_limit CONSTANT INTEGER := 100;
  v_usage_date DATE := (NOW() AT TIME ZONE 'UTC')::DATE;
  v_reset_at TIMESTAMPTZ := ((v_usage_date + 1)::TIMESTAMP AT TIME ZONE 'UTC');
  v_new_count INTEGER;
  v_current_count INTEGER;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF p_endpoint IS NOT NULL AND p_endpoint NOT IN ('assistant', 'transcribe', 'speak') THEN
    RAISE EXCEPTION 'Invalid AI endpoint identifier'
      USING ERRCODE = '22023';
  END IF;

  WITH attempt AS (
    INSERT INTO public.ai_daily_usage AS u (user_id, usage_date, request_count, updated_at)
    VALUES (v_user_id, v_usage_date, 1, NOW())
    ON CONFLICT (user_id, usage_date) DO UPDATE
      SET request_count = u.request_count + 1,
          updated_at = NOW()
      WHERE u.request_count < v_daily_limit
    RETURNING u.request_count
  )
  SELECT a.request_count
  INTO v_new_count
  FROM attempt a;

  IF v_new_count IS NOT NULL THEN
    RETURN QUERY
    SELECT
      TRUE,
      v_new_count,
      GREATEST(0, v_daily_limit - v_new_count),
      v_daily_limit,
      v_reset_at;
    RETURN;
  END IF;

  SELECT u.request_count
  INTO v_current_count
  FROM public.ai_daily_usage u
  WHERE u.user_id = v_user_id
    AND u.usage_date = v_usage_date;

  RETURN QUERY
  SELECT
    FALSE,
    LEAST(COALESCE(v_current_count, v_daily_limit), v_daily_limit),
    0,
    v_daily_limit,
    v_reset_at;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_consume_ai_daily_quota(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.xos_consume_ai_daily_quota(TEXT) TO authenticated;
