-- ============================================================================
-- Migration: 20261202_atomic_convert_note_to_expense_rpc.sql
-- Description:
--   Provides an atomic PostgreSQL RPC function convert_note_to_expense()
--   to ensure that inserting an expense and updating the corresponding note
--   happen in a single database transaction. Prevents partial failures and
--   duplicate conversions.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.convert_note_to_expense(
  p_note_id UUID,
  p_title TEXT,
  p_amount NUMERIC,
  p_category TEXT,
  p_date DATE,
  p_payment_method TEXT,
  p_notes TEXT DEFAULT NULL,
  p_final_status TEXT DEFAULT 'completed'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID;
  v_note RECORD;
  v_existing_expense_id UUID;
  v_expense_id UUID;
  v_expense_row RECORD;
  v_updated_note_row RECORD;
BEGIN
  -- Get current authenticated user id
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  -- Verify note ownership and status
  SELECT * INTO v_note
  FROM public.notes
  WHERE id = p_note_id AND user_id = v_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Note not found or access denied.';
  END IF;

  IF v_note.linked_expense_id IS NOT NULL THEN
    RAISE EXCEPTION 'This note has already been converted to an expense.';
  END IF;

  -- Check if an expense with source_note_id already exists
  SELECT id INTO v_existing_expense_id
  FROM public.expenses
  WHERE source_note_id = p_note_id AND user_id = v_user_id;

  IF v_existing_expense_id IS NOT NULL THEN
    -- Update note linkage if missing
    UPDATE public.notes
    SET linked_expense_id = v_existing_expense_id,
        status = CASE WHEN p_final_status = 'archived' THEN 'archived' ELSE 'completed' END,
        converted_at = COALESCE(converted_at, NOW()),
        updated_at = NOW()
    WHERE id = p_note_id AND user_id = v_user_id
    RETURNING * INTO v_updated_note_row;

    SELECT * INTO v_expense_row
    FROM public.expenses
    WHERE id = v_existing_expense_id;

    RETURN jsonb_build_object(
      'expense', row_to_json(v_expense_row),
      'note', row_to_json(v_updated_note_row)
    );
  END IF;

  -- Insert expense atomically
  INSERT INTO public.expenses (
    user_id,
    title,
    amount,
    category,
    date,
    payment_method,
    notes,
    source_note_id,
    created_at,
    updated_at
  )
  VALUES (
    v_user_id,
    p_title,
    p_amount,
    p_category,
    p_date,
    p_payment_method,
    p_notes,
    p_note_id,
    NOW(),
    NOW()
  )
  RETURNING * INTO v_expense_row;

  v_expense_id := v_expense_row.id;

  -- Update note atomically in the same transaction
  UPDATE public.notes
  SET linked_expense_id = v_expense_id,
      status = CASE WHEN p_final_status = 'archived' THEN 'archived' ELSE 'completed' END,
      converted_at = NOW(),
      updated_at = NOW()
  WHERE id = p_note_id AND user_id = v_user_id
  RETURNING * INTO v_updated_note_row;

  RETURN jsonb_build_object(
    'expense', row_to_json(v_expense_row),
    'note', row_to_json(v_updated_note_row)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.convert_note_to_expense(UUID, TEXT, NUMERIC, TEXT, DATE, TEXT, TEXT, TEXT) TO authenticated, service_role;
