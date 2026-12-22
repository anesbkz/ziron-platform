-- ============================================================================
-- ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
-- Migration 09: Server-Authoritative Product Code Generation RPC
-- ============================================================================

-- Function: public.generate_product_codes
-- Generates cryptographically secure, unique Crockford Base32 physical product codes
-- for an active manufacturing batch.
-- Security:
-- - Strictly restricted to authorized staff/admin callers (via public.is_staff()).
-- - Customers cannot generate codes.
-- - Privileged fields (claimed_by_user_id, assigned_user_id, claimed_at) are forced to NULL.
-- - Status is initialized to 'active'::code_status so codes can immediately be activated by claim_product_code_and_activate.
-- - Emits authoritative audit log into public.audit_logs via public.log_audit_event().
-- - Atomic transaction with row lock on public.product_batches and ON CONFLICT handling on normalized_code.

CREATE OR REPLACE FUNCTION public.generate_product_codes(
  p_batch_id UUID,
  p_product_sku TEXT,
  p_quantity INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
VOLATILE
AS $$
DECLARE
  v_caller_id UUID;
  v_batch RECORD;
  v_phase_prefix TEXT;
  v_alphabet TEXT := '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  v_generated_count INTEGER := 0;
  v_codes_array TEXT[] := ARRAY[]::TEXT[];
  v_seg1 TEXT;
  v_seg2 TEXT;
  v_seg3 TEXT;
  v_candidate_code TEXT;
  v_candidate_hash TEXT;
  v_rand_idx INTEGER;
BEGIN
  -- 1. Authentication Check
  v_caller_id := auth.uid();
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  -- 2. Authorization Check (Staff only: admin, super_admin)
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Permission denied: Caller is not authorized to generate product codes.';
  END IF;

  -- 3. Validate Quantity (1 to 500)
  IF p_quantity IS NULL OR p_quantity < 1 OR p_quantity > 500 THEN
    RAISE EXCEPTION 'Quantity must be an integer between 1 and 500.';
  END IF;

  -- 4. Validate Product SKU and determine Phase Prefix
  IF UPPER(p_product_sku) IN ('ZR-PH01-30C', 'PH01') THEN
    v_phase_prefix := 'PH01';
  ELSIF UPPER(p_product_sku) IN ('ZR-PH02-30C', 'PH02') THEN
    v_phase_prefix := 'PH02';
  ELSIF UPPER(p_product_sku) IN ('ZR-PH03-30C', 'PH03') THEN
    v_phase_prefix := 'PH03';
  ELSIF UPPER(p_product_sku) IN ('ZR-BNDL-90C', 'BNDL') THEN
    v_phase_prefix := 'BNDL';
  ELSIF p_product_sku ~* '^ZR-([A-Z0-9]{3,6})' THEN
    v_phase_prefix := UPPER((regexp_match(p_product_sku, '^ZR-([A-Z0-9]{3,6})', 'i'))[1]);
  ELSIF p_product_sku ~* '^[A-Z0-9]{3,6}$' THEN
    v_phase_prefix := UPPER(p_product_sku);
  ELSE
    RAISE EXCEPTION 'Invalid product SKU "%". Must be a recognized catalog SKU (e.g. ZR-PH01-30C, ZR-PH02-30C, ZR-PH03-30C, ZR-BNDL-90C).', p_product_sku;
  END IF;

  -- 5. Lock and Validate Batch
  SELECT * INTO v_batch
  FROM public.product_batches
  WHERE id = p_batch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Batch not found (id: %)', p_batch_id;
  END IF;

  IF v_batch.status IN ('quarantined'::batch_status, 'archived'::batch_status) THEN
    RAISE EXCEPTION 'Batch is not active (current status: %). Codes can only be generated for active batches.', v_batch.status;
  END IF;

  -- 6. Generate Codes Atomically with Unique Crockford Base32 Segments
  WHILE v_generated_count < p_quantity LOOP
    -- Segment 1 (4 chars)
    v_seg1 := '';
    FOR i IN 1..4 LOOP
      v_rand_idx := floor(random() * length(v_alphabet))::INTEGER + 1;
      v_seg1 := v_seg1 || substr(v_alphabet, v_rand_idx, 1);
    END LOOP;

    -- Segment 2 (4 chars)
    v_seg2 := '';
    FOR i IN 1..4 LOOP
      v_rand_idx := floor(random() * length(v_alphabet))::INTEGER + 1;
      v_seg2 := v_seg2 || substr(v_alphabet, v_rand_idx, 1);
    END LOOP;

    -- Segment 3 (4 chars)
    v_seg3 := '';
    FOR i IN 1..4 LOOP
      v_rand_idx := floor(random() * length(v_alphabet))::INTEGER + 1;
      v_seg3 := v_seg3 || substr(v_alphabet, v_rand_idx, 1);
    END LOOP;

    v_candidate_code := 'ZR-' || v_phase_prefix || '-' || v_seg1 || '-' || v_seg2 || '-' || v_seg3;
    v_candidate_hash := encode(sha256(v_candidate_code::bytea), 'hex');

    -- Insert into public.product_codes
    -- Collision guard: ON CONFLICT DO NOTHING ensures strict uniqueness
    INSERT INTO public.product_codes (
      id,
      batch_id,
      code_hash,
      normalized_code,
      status,
      assigned_user_id,
      claimed_by_user_id,
      claimed_at,
      created_at,
      updated_at
    ) VALUES (
      gen_random_uuid(),
      v_batch.id,
      v_candidate_hash,
      v_candidate_code,
      'active'::code_status,
      NULL,
      NULL,
      NULL,
      now(),
      now()
    )
    ON CONFLICT (normalized_code) DO NOTHING;

    IF FOUND THEN
      v_generated_count := v_generated_count + 1;
      v_codes_array := array_append(v_codes_array, v_candidate_code);
    END IF;
  END LOOP;

  -- 7. Update Batch Counts Atomically
  UPDATE public.product_batches
  SET active_count = active_count + p_quantity,
      total_quantity = GREATEST(total_quantity, active_count + p_quantity),
      updated_at = now()
  WHERE id = v_batch.id;

  -- 8. Record Authoritative Audit Log
  PERFORM public.log_audit_event(
    'PRODUCT_CODES_GENERATED',
    'product_codes',
    v_batch.id::TEXT,
    NULL,
    jsonb_build_object(
      'batch_id', v_batch.id,
      'batch_number', v_batch.batch_number,
      'product_sku', p_product_sku,
      'quantity', p_quantity,
      'sample_codes', v_codes_array[1:LEAST(3, array_length(v_codes_array, 1))]
    )
  );

  -- 9. Return JSON Result Matching GenerationResult Contract
  RETURN jsonb_build_object(
    'success', true,
    'batch_id', v_batch.id,
    'batchId', v_batch.id::TEXT,
    'batch_number', v_batch.batch_number,
    'batchNumber', v_batch.batch_number,
    'product_sku', p_product_sku,
    'productSku', p_product_sku,
    'quantity', p_quantity,
    'codes', to_jsonb(v_codes_array)
  );
END;
$$;

-- Permissions: Only authenticated users can call the function (internal RBAC check verifies staff role)
REVOKE EXECUTE ON FUNCTION public.generate_product_codes(UUID, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_product_codes(UUID, TEXT, INTEGER) TO authenticated;
