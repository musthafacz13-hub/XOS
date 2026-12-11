-- ============================================================================
-- Migration: 20261211_auth_security_hardening.sql
-- Description:
--   Additive, non-destructive PostgreSQL security infrastructure for server-side
--   CAPTCHA replay prevention, auth rate limiting, and non-PII security auditing:
--   1. public.auth_captcha_tokens + public.xos_consume_auth_captcha_token()
--      Atomic single-use Turnstile token hash store preventing replay attacks.
--   2. public.auth_rate_limits + public.xos_check_auth_rate_limit()
--      Atomic per-IP and per-identifier rate-limit counters & lockouts.
--   3. public.auth_security_events
--      Server-only (service_role) audit log for rejected CAPTCHA/abuse events.
--   4. Strict RLS & privilege hardening (zero anon/authenticated access).
-- ============================================================================

-- ============================================================================
-- 1. SINGLE-USE CAPTCHA TOKEN REPLAY STORE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.auth_captcha_tokens (
  token_hash TEXT PRIMARY KEY,
  action TEXT NOT NULL CHECK (char_length(action) BETWEEN 1 AND 64),
  hostname TEXT,
  client_ip_hash TEXT,
  consumed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_captcha_tokens_expires_at
  ON public.auth_captcha_tokens (expires_at);

ALTER TABLE public.auth_captcha_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.auth_captcha_tokens FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.auth_captcha_tokens TO service_role;

CREATE OR REPLACE FUNCTION public.xos_consume_auth_captcha_token(
  p_token_hash TEXT,
  p_action TEXT,
  p_hostname TEXT DEFAULT NULL,
  p_ip_hash TEXT DEFAULT NULL,
  p_ttl_seconds INTEGER DEFAULT 600
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_hash TEXT;
  v_clean_action TEXT;
  v_ttl_seconds INTEGER;
  v_inserted_hash TEXT;
BEGIN
  v_clean_hash := btrim(COALESCE(p_token_hash, ''));
  v_clean_action := btrim(COALESCE(p_action, ''));
  v_ttl_seconds := GREATEST(60, LEAST(COALESCE(p_ttl_seconds, 600), 3600));

  IF char_length(v_clean_hash) < 16 OR char_length(v_clean_hash) > 128 THEN
    RAISE EXCEPTION 'Invalid token hash'
      USING ERRCODE = '22023';
  END IF;

  IF char_length(v_clean_action) = 0 OR char_length(v_clean_action) > 64 THEN
    RAISE EXCEPTION 'Invalid captcha action'
      USING ERRCODE = '22023';
  END IF;

  -- Clean up expired token hashes opportunistically without scanning active entries
  DELETE FROM public.auth_captcha_tokens
  WHERE expires_at < NOW();

  INSERT INTO public.auth_captcha_tokens (
    token_hash,
    action,
    hostname,
    client_ip_hash,
    consumed_at,
    expires_at
  )
  VALUES (
    v_clean_hash,
    v_clean_action,
    NULLIF(btrim(COALESCE(p_hostname, '')), ''),
    NULLIF(btrim(COALESCE(p_ip_hash, '')), ''),
    NOW(),
    NOW() + make_interval(secs => v_ttl_seconds)
  )
  ON CONFLICT (token_hash) DO NOTHING
  RETURNING token_hash INTO v_inserted_hash;

  RETURN v_inserted_hash IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_consume_auth_captcha_token(TEXT, TEXT, TEXT, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xos_consume_auth_captcha_token(TEXT, TEXT, TEXT, TEXT, INTEGER)
  TO service_role;

-- ============================================================================
-- 2. AUTH RATE LIMITING & PROGRESSIVE LOCKOUT COUNTERS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  request_count INTEGER NOT NULL DEFAULT 1 CHECK (request_count >= 0),
  window_reset_at TIMESTAMPTZ NOT NULL,
  blocked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_window_reset
  ON public.auth_rate_limits (window_reset_at);

ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.auth_rate_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.auth_rate_limits TO service_role;

CREATE OR REPLACE FUNCTION public.xos_check_auth_rate_limit(
  p_bucket_key TEXT,
  p_max_requests INTEGER,
  p_window_seconds INTEGER,
  p_block_seconds INTEGER DEFAULT 0
)
RETURNS TABLE (
  allowed BOOLEAN,
  current_count INTEGER,
  retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_key TEXT;
  v_max_requests INTEGER;
  v_window_seconds INTEGER;
  v_block_seconds INTEGER;
  v_now TIMESTAMPTZ := NOW();
  v_row public.auth_rate_limits%ROWTYPE;
  v_next_block TIMESTAMPTZ;
  v_retry_secs INTEGER := 0;
BEGIN
  v_clean_key := btrim(COALESCE(p_bucket_key, ''));
  v_max_requests := GREATEST(1, LEAST(COALESCE(p_max_requests, 10), 10000));
  v_window_seconds := GREATEST(1, LEAST(COALESCE(p_window_seconds, 60), 86400));
  v_block_seconds := GREATEST(0, LEAST(COALESCE(p_block_seconds, 0), 86400));

  IF char_length(v_clean_key) = 0 OR char_length(v_clean_key) > 200 THEN
    RAISE EXCEPTION 'Invalid rate limit bucket key'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.auth_rate_limits (
    bucket_key,
    request_count,
    window_reset_at,
    blocked_until,
    updated_at
  )
  VALUES (
    v_clean_key,
    0,
    v_now + make_interval(secs => v_window_seconds),
    NULL,
    v_now
  )
  ON CONFLICT (bucket_key) DO NOTHING;

  SELECT *
  INTO v_row
  FROM public.auth_rate_limits
  WHERE bucket_key = v_clean_key
  FOR UPDATE;

  IF v_row.blocked_until IS NOT NULL AND v_row.blocked_until > v_now THEN
    v_retry_secs := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_row.blocked_until - v_now)))::INTEGER);
    RETURN QUERY SELECT FALSE, v_row.request_count, v_retry_secs;
    RETURN;
  END IF;

  IF v_row.window_reset_at <= v_now THEN
    UPDATE public.auth_rate_limits
    SET request_count = 1,
        window_reset_at = v_now + make_interval(secs => v_window_seconds),
        blocked_until = NULL,
        updated_at = v_now
    WHERE bucket_key = v_clean_key
    RETURNING * INTO v_row;

    RETURN QUERY SELECT TRUE, v_row.request_count, 0;
    RETURN;
  END IF;

  IF v_row.request_count >= v_max_requests THEN
    v_next_block := CASE
      WHEN v_block_seconds > 0 THEN v_now + make_interval(secs => v_block_seconds)
      ELSE v_row.window_reset_at
    END;

    UPDATE public.auth_rate_limits
    SET blocked_until = COALESCE(GREATEST(v_row.blocked_until, v_next_block), v_next_block),
        updated_at = v_now
    WHERE bucket_key = v_clean_key
    RETURNING * INTO v_row;

    v_retry_secs := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (COALESCE(v_row.blocked_until, v_row.window_reset_at) - v_now)))::INTEGER);
    RETURN QUERY SELECT FALSE, v_row.request_count, v_retry_secs;
    RETURN;
  END IF;

  UPDATE public.auth_rate_limits
  SET request_count = v_row.request_count + 1,
      updated_at = v_now
  WHERE bucket_key = v_clean_key
  RETURNING * INTO v_row;

  RETURN QUERY SELECT TRUE, v_row.request_count, 0;
END;
$$;

REVOKE ALL ON FUNCTION public.xos_check_auth_rate_limit(TEXT, INTEGER, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.xos_check_auth_rate_limit(TEXT, INTEGER, INTEGER, INTEGER)
  TO service_role;

-- ============================================================================
-- 3. NON-PII SECURITY AUDIT LOG TABLE (SERVICE_ROLE ONLY)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.auth_security_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  reason TEXT,
  client_ip_hash TEXT,
  identifier_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_security_events_created_at
  ON public.auth_security_events (created_at DESC);

ALTER TABLE public.auth_security_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.auth_security_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.auth_security_events TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.auth_security_events_id_seq TO service_role;
