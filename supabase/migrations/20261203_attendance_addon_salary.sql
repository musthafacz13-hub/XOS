-- ============================================================================
-- Migration: 20261203_attendance_addon_salary.sql
-- Description:
--   1. Adds addon_salary (NUMERIC 12,2 >= 0, default 0) and addon_enabled
--      (BOOLEAN default false) to public.attendance_records and public.salary_configs.
--   2. Enforces non-negative check constraints on addon_salary.
--   3. Adds check constraint ensuring non-Present rows (Absent, Holiday, legacy leave)
--      cannot have non-zero addon_salary or addon_enabled = true.
--   4. Fully backward compatible; preserves all existing user attendance records,
--      daily base salary snapshots, calculated salary amounts, and RLS policies.
-- ============================================================================

ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS addon_salary NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS addon_enabled BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.attendance_records
  DROP CONSTRAINT IF EXISTS attendance_records_addon_salary_check;

ALTER TABLE public.attendance_records
  ADD CONSTRAINT attendance_records_addon_salary_check
  CHECK (addon_salary >= 0);

ALTER TABLE public.attendance_records
  DROP CONSTRAINT IF EXISTS attendance_records_present_addon_check;

ALTER TABLE public.attendance_records
  ADD CONSTRAINT attendance_records_present_addon_check
  CHECK (
    LOWER(status) = 'present'
    OR (addon_salary = 0 AND addon_enabled = false)
  );

ALTER TABLE public.salary_configs
  ADD COLUMN IF NOT EXISTS addon_salary NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS addon_enabled BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.salary_configs
  DROP CONSTRAINT IF EXISTS salary_configs_addon_salary_check;

ALTER TABLE public.salary_configs
  ADD CONSTRAINT salary_configs_addon_salary_check
  CHECK (addon_salary >= 0);
