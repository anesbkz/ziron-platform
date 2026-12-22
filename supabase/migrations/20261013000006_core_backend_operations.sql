-- ==============================================================================
-- ZIRON / VIREXON BIOSCIENCES — SUPABASE DATABASE FOUNDATION
-- Migration 06: Core Security-Sensitive Backend Operations (Phase 4)
-- ==============================================================================

-- 1. HARDEN AUDIT LOGGING IN PRODUCT CODE ACTIVATION
-- Re-define claim_product_code_and_activate to write audit log entries
CREATE OR REPLACE FUNCTION public.claim_product_code_and_activate(p_code_raw TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
VOLATILE
AS $$
DECLARE
  v_user_id UUID;
  v_normalized TEXT;
  v_code RECORD;
  v_distinct_containers INTEGER;
  v_new_community BOOLEAN := FALSE;
  v_new_school BOOLEAN := FALSE;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_code_raw IS NULL OR TRIM(p_code_raw) = '' THEN
    RAISE EXCEPTION 'Invalid product code';
  END IF;

  v_normalized := UPPER(TRIM(p_code_raw));

  -- Authorize system-level update of container and entitlement state for this transaction
  PERFORM set_config('ziron.internal_update', 'true', true);

  -- Concurrency control: Row lock on product_codes
  SELECT * INTO v_code
  FROM public.product_codes
  WHERE normalized_code = v_normalized
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product code not found';
  END IF;

  IF v_code.status = 'claimed'::code_status THEN
    IF v_code.claimed_by_user_id = v_user_id THEN
      RAISE EXCEPTION 'Product code already claimed by you';
    ELSE
      RAISE EXCEPTION 'Product code has already been claimed';
    END IF;
  END IF;

  IF v_code.status NOT IN ('active'::code_status, 'printed'::code_status) THEN
    RAISE EXCEPTION 'Product code is not eligible for activation (status: %)', v_code.status;
  END IF;

  -- Mark code as claimed
  UPDATE public.product_codes
  SET status = 'claimed'::code_status,
      claimed_by_user_id = v_user_id,
      claimed_at = now(),
      updated_at = now()
  WHERE id = v_code.id;

  -- Create immutable activation record
  INSERT INTO public.activations (
    user_id,
    code_id,
    batch_id,
    activated_at,
    metadata
  ) VALUES (
    v_user_id,
    v_code.id,
    v_code.batch_id,
    now(),
    jsonb_build_object('code', v_normalized)
  );

  -- Increment batch claimed count
  UPDATE public.product_batches
  SET claimed_count = claimed_count + 1,
      updated_at = now()
  WHERE id = v_code.batch_id;

  -- Calculate distinct activated physical containers for this customer
  SELECT COUNT(DISTINCT code_id) INTO v_distinct_containers
  FROM public.activations
  WHERE user_id = v_user_id;

  -- Update customer profile container count and flags
  UPDATE public.users
  SET qualifying_container_count = v_distinct_containers,
      community_access = CASE WHEN v_distinct_containers >= 1 THEN TRUE ELSE community_access END,
      school_access = CASE WHEN v_distinct_containers >= 3 THEN TRUE ELSE school_access END,
      updated_at = now()
  WHERE id = v_user_id;

  -- Entitlements:
  -- 1 container -> COMMUNITY_ACCESS
  IF v_distinct_containers >= 1 THEN
    INSERT INTO public.entitlements (
      user_id,
      entitlement_type,
      is_active,
      source
    ) VALUES (
      v_user_id,
      'COMMUNITY_ACCESS'::entitlement_type,
      TRUE,
      'container_activation_1'
    ) ON CONFLICT (user_id, entitlement_type) DO UPDATE SET is_active = TRUE;
    v_new_community := TRUE;
  END IF;

  -- 3 containers -> Permanent SCHOOL_ACCESS
  IF v_distinct_containers >= 3 THEN
    INSERT INTO public.entitlements (
      user_id,
      entitlement_type,
      is_active,
      source
    ) VALUES (
      v_user_id,
      'SCHOOL_ACCESS'::entitlement_type,
      TRUE,
      'container_activation_3'
    ) ON CONFLICT (user_id, entitlement_type) DO UPDATE SET is_active = TRUE;
    v_new_school := TRUE;
  END IF;

  -- Audit log entry
  PERFORM public.log_audit_event(
    'PRODUCT_CODE_ACTIVATED',
    'product_codes',
    v_code.id::text,
    jsonb_build_object('status', v_code.status),
    jsonb_build_object(
      'status', 'claimed',
      'user_id', v_user_id,
      'qualifying_container_count', v_distinct_containers,
      'community_access', v_distinct_containers >= 1,
      'school_access', v_distinct_containers >= 3
    )
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'code_id', v_code.id,
    'qualifying_container_count', v_distinct_containers,
    'community_access', v_distinct_containers >= 1,
    'school_access', v_distinct_containers >= 3,
    'new_community_granted', v_new_community,
    'new_school_granted', v_new_school
  );
END;
$$;

-- 2. CUSTOMER ORDER CREATION RPC (SECURITY DEFINER)
-- Enforces canonical catalog pricing, SKU restriction, shipping semantics, idempotency, and inventory reservation
CREATE OR REPLACE FUNCTION public.create_customer_order(
  p_items JSONB,
  p_shipping_address JSONB,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
VOLATILE
AS $$
DECLARE
  v_user_id UUID;
  v_user RECORD;
  v_trimmed_idemp TEXT;
  v_existing_order RECORD;
  v_item RECORD;
  v_variant RECORD;
  v_subtotal INTEGER := 0;
  v_has_single_month BOOLEAN := FALSE;
  v_has_bundle BOOLEAN := FALSE;
  v_is_staff_caller BOOLEAN := FALSE;
  v_shipping_mode shipping_mode;
  v_shipping_fee INTEGER := 0;
  v_is_shipping_negotiated BOOLEAN := FALSE;
  v_total_dzd INTEGER := 0;
  v_order_number TEXT;
  v_order_id UUID;
  v_recipient_name TEXT;
  v_phone TEXT;
  v_wilaya TEXT;
  v_commune TEXT;
  v_address TEXT;
  v_notes TEXT;
  v_items_count INTEGER;
BEGIN
  -- 1. Authentication check
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  -- 2. Customer profile check
  SELECT * INTO v_user
  FROM public.users
  WHERE id = v_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer profile not found';
  END IF;

  IF v_user.status IN ('suspended', 'deactivated') THEN
    RAISE EXCEPTION 'Customer account is not in active standing';
  END IF;

  v_is_staff_caller := public.is_staff();

  -- 3. Items validation
  IF p_items IS NULL OR jsonb_typeof(p_items) != 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Order must contain at least one item';
  END IF;

  v_items_count := jsonb_array_length(p_items);
  IF v_items_count > 25 THEN
    RAISE EXCEPTION 'Order item limit exceeded (max 25 items per order)';
  END IF;

  -- 4. Shipping address validation
  IF p_shipping_address IS NULL OR jsonb_typeof(p_shipping_address) != 'object' THEN
    RAISE EXCEPTION 'Shipping address is required';
  END IF;

  v_recipient_name := COALESCE(
    NULLIF(TRIM(p_shipping_address->>'recipient_name'), ''),
    NULLIF(TRIM(p_shipping_address->>'recipientName'), ''),
    NULLIF(TRIM(v_user.full_name), '')
  );
  v_phone := COALESCE(
    NULLIF(TRIM(p_shipping_address->>'phone'), ''),
    NULLIF(TRIM(v_user.phone), '')
  );
  v_wilaya := COALESCE(TRIM(p_shipping_address->>'wilaya'), '');
  v_commune := COALESCE(
    NULLIF(TRIM(p_shipping_address->>'commune'), ''),
    NULLIF(TRIM(p_shipping_address->>'city'), ''),
    ''
  );
  v_address := COALESCE(TRIM(p_shipping_address->>'address'), '');
  v_notes := COALESCE(TRIM(p_shipping_address->>'notes'), '');

  IF v_recipient_name IS NULL OR length(v_recipient_name) < 2 THEN
    RAISE EXCEPTION 'Recipient name is required (minimum 2 characters)';
  END IF;

  IF v_phone IS NULL OR length(v_phone) < 8 THEN
    RAISE EXCEPTION 'Valid phone number is required (minimum 8 characters)';
  END IF;

  IF length(v_wilaya) = 0 THEN
    RAISE EXCEPTION 'Wilaya is required';
  END IF;

  IF length(v_address) = 0 THEN
    RAISE EXCEPTION 'Delivery address is required';
  END IF;

  -- 5. Concurrency-safe Idempotency check
  v_trimmed_idemp := NULLIF(TRIM(p_idempotency_key), '');
  IF v_trimmed_idemp IS NOT NULL THEN
    SELECT * INTO v_existing_order
    FROM public.orders
    WHERE idempotency_key = v_trimmed_idemp;

    IF FOUND THEN
      IF v_existing_order.user_id = v_user_id THEN
        RETURN jsonb_build_object(
          'success', TRUE,
          'is_duplicate', TRUE,
          'order_id', v_existing_order.id,
          'order_number', v_existing_order.order_number,
          'status', v_existing_order.status,
          'subtotal_dzd', v_existing_order.subtotal_dzd,
          'shipping_fee_dzd', v_existing_order.shipping_fee_dzd,
          'total_dzd', v_existing_order.total_dzd,
          'shipping_mode', v_existing_order.shipping_mode,
          'is_shipping_negotiated', v_existing_order.is_shipping_negotiated
        );
      ELSE
        RAISE EXCEPTION 'Idempotency key collision';
      END IF;
    END IF;
  END IF;

  -- 6. Canonical pricing & inventory check
  FOR v_item IN SELECT * FROM jsonb_to_recordset(p_items) AS x(
    variant_id TEXT,
    quantity INTEGER,
    price NUMERIC,
    unit_price NUMERIC,
    unitPrice NUMERIC,
    subtotal NUMERIC,
    total NUMERIC,
    shipping_cost NUMERIC,
    shippingCost NUMERIC
  )
  LOOP
    -- Reject client price/shipping overrides
    IF v_item.price IS NOT NULL OR v_item.unit_price IS NOT NULL OR v_item.unitPrice IS NOT NULL
       OR v_item.subtotal IS NOT NULL OR v_item.total IS NOT NULL
       OR v_item.shipping_cost IS NOT NULL OR v_item.shippingCost IS NOT NULL THEN
      RAISE EXCEPTION 'Client price/shipping tampering detected. Pricing and shipping are strictly server-authoritative.';
    END IF;

    IF v_item.variant_id IS NULL OR TRIM(v_item.variant_id) = '' THEN
      RAISE EXCEPTION 'Each item must specify a valid variant_id string';
    END IF;

    IF v_item.quantity IS NULL OR v_item.quantity < 1 OR v_item.quantity > 50 THEN
      RAISE EXCEPTION 'Invalid quantity for item %: must be an integer between 1 and 50', v_item.variant_id;
    END IF;

    -- Look up canonical variant in database
    SELECT pv.*, p.is_active AS product_is_active
    INTO v_variant
    FROM public.product_variants pv
    JOIN public.products p ON p.id = pv.product_id
    WHERE pv.id = TRIM(v_item.variant_id) OR pv.sku = TRIM(v_item.variant_id);

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Product variant "%" does not exist', v_item.variant_id;
    END IF;

    IF NOT v_variant.is_active OR NOT v_variant.product_is_active THEN
      RAISE EXCEPTION 'Product variant "%" is currently unavailable (status: inactive)', v_variant.sku;
    END IF;

    -- Internal phase SKUs restriction
    IF UPPER(v_variant.sku) IN ('ZR-PH01-30C', 'ZR-PH02-30C', 'ZR-PH03-30C') AND NOT v_is_staff_caller THEN
      RAISE EXCEPTION 'Phase formulation references (%) are internal stages and not purchasable as independent products. Please order ZIRON 1 Month (ZR-1M-30C) or the Complete Program Bundle (ZR-BNDL-90C).', v_variant.sku;
    END IF;

    -- Determine canonical price
    IF UPPER(v_variant.sku) IN ('ZR-1M-30C', 'ZIR-30CAP') AND v_variant.price_dzd != 8000 THEN
      v_variant.price_dzd := 8000;
    ELSIF UPPER(v_variant.sku) IN ('ZR-BNDL-90C', 'ZIR-90DAY') AND v_variant.price_dzd != 22000 THEN
      v_variant.price_dzd := 22000;
    END IF;

    -- Determine shipping classification
    IF UPPER(v_variant.sku) IN ('ZR-BNDL-90C', 'ZIR-90DAY')
       OR v_variant.sku ILIKE '%BNDL%' OR v_variant.sku ILIKE '%90DAY%' OR v_variant.sku ILIKE '%3M%' THEN
      v_has_bundle := TRUE;
    ELSE
      v_has_single_month := TRUE;
    END IF;

    v_subtotal := v_subtotal + (v_variant.price_dzd * v_item.quantity);
  END LOOP;

  -- 7. Shipping semantics
  -- 3 Month Bundle: shipping_mode = FREE, shipping amount = 0, is_shipping_negotiated = TRUE
  -- Single month: shipping_mode = NEGOTIATION_REQUIRED, shipping amount = 0, is_shipping_negotiated = FALSE
  IF v_has_bundle AND NOT v_has_single_month THEN
    v_shipping_mode := 'FREE'::shipping_mode;
    v_shipping_fee := 0;
    v_is_shipping_negotiated := TRUE;
  ELSE
    v_shipping_mode := 'NEGOTIATION_REQUIRED'::shipping_mode;
    v_shipping_fee := 0;
    v_is_shipping_negotiated := FALSE;
  END IF;

  v_total_dzd := v_subtotal + v_shipping_fee;
  v_order_number := 'ZR-ORD-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));

  -- 8. Concurrency-Safe Order Insert
  BEGIN
    INSERT INTO public.orders (
      id, order_number, user_id, status, subtotal_dzd, shipping_fee_dzd, total_dzd,
      shipping_mode, is_shipping_negotiated, customer_name, customer_phone,
      shipping_wilaya, shipping_commune, shipping_address, idempotency_key, notes
    ) VALUES (
      gen_random_uuid(), v_order_number, v_user_id, 'pending'::order_status,
      v_subtotal, v_shipping_fee, v_total_dzd,
      v_shipping_mode, v_is_shipping_negotiated,
      v_recipient_name, v_phone, v_wilaya, v_commune, v_address,
      v_trimmed_idemp, v_notes
    ) RETURNING id INTO v_order_id;
  EXCEPTION WHEN unique_violation THEN
    -- If duplicate idempotency key occurs concurrently, retrieve and return existing order safely
    IF v_trimmed_idemp IS NOT NULL THEN
      SELECT * INTO v_existing_order FROM public.orders WHERE idempotency_key = v_trimmed_idemp;
      IF FOUND AND v_existing_order.user_id = v_user_id THEN
        RETURN jsonb_build_object(
          'success', TRUE,
          'is_duplicate', TRUE,
          'order_id', v_existing_order.id,
          'order_number', v_existing_order.order_number,
          'status', v_existing_order.status,
          'subtotal_dzd', v_existing_order.subtotal_dzd,
          'shipping_fee_dzd', v_existing_order.shipping_fee_dzd,
          'total_dzd', v_existing_order.total_dzd,
          'shipping_mode', v_existing_order.shipping_mode,
          'is_shipping_negotiated', v_existing_order.is_shipping_negotiated
        );
      END IF;
    END IF;
    RAISE;
  END;

  -- 9. Insert order items & reserve inventory
  FOR v_item IN SELECT * FROM jsonb_to_recordset(p_items) AS x(variant_id TEXT, quantity INTEGER)
  LOOP
    SELECT pv.* INTO v_variant
    FROM public.product_variants pv
    WHERE pv.id = TRIM(v_item.variant_id) OR pv.sku = TRIM(v_item.variant_id);

    -- Canonical price check
    IF UPPER(v_variant.sku) IN ('ZR-1M-30C', 'ZIR-30CAP') AND v_variant.price_dzd != 8000 THEN
      v_variant.price_dzd := 8000;
    ELSIF UPPER(v_variant.sku) IN ('ZR-BNDL-90C', 'ZIR-90DAY') AND v_variant.price_dzd != 22000 THEN
      v_variant.price_dzd := 22000;
    END IF;

    INSERT INTO public.order_items (
      order_id, product_id, variant_id, sku, title, unit_price_dzd, quantity, total_price_dzd
    ) VALUES (
      v_order_id, v_variant.product_id, v_variant.id, v_variant.sku, v_variant.name,
      v_variant.price_dzd, v_item.quantity, v_variant.price_dzd * v_item.quantity
    );

    -- Concurrency-safe inventory reservation (row-level lock in inventory table)
    PERFORM public.reserve_inventory_for_order(v_order_id, v_variant.id, v_item.quantity);
  END LOOP;

  -- 10. Audit log
  PERFORM public.log_audit_event(
    'ORDER_CREATED',
    'orders',
    v_order_id::text,
    NULL,
    jsonb_build_object(
      'order_number', v_order_number,
      'subtotal_dzd', v_subtotal,
      'shipping_fee_dzd', v_shipping_fee,
      'total_dzd', v_total_dzd,
      'shipping_mode', v_shipping_mode,
      'items_count', v_items_count
    )
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'is_duplicate', FALSE,
    'order_id', v_order_id,
    'order_number', v_order_number,
    'status', 'pending',
    'subtotal_dzd', v_subtotal,
    'shipping_fee_dzd', v_shipping_fee,
    'total_dzd', v_total_dzd,
    'shipping_mode', v_shipping_mode,
    'is_shipping_negotiated', v_is_shipping_negotiated
  );
END;
$$;

-- 3. ORDER CANCELLATION RPC (SECURITY DEFINER)
-- Enforces customer vs staff rules, releases inventory, and records audit trail
CREATE OR REPLACE FUNCTION public.cancel_customer_order(
  p_order_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
VOLATILE
AS $$
DECLARE
  v_user_id UUID;
  v_order RECORD;
  v_is_staff BOOLEAN;
  v_clean_reason TEXT;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_order_id IS NULL THEN
    RAISE EXCEPTION 'Valid order_id is required';
  END IF;

  -- Row lock order
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  -- Idempotency check: already cancelled
  IF v_order.status = 'cancelled'::order_status THEN
    RETURN jsonb_build_object(
      'success', TRUE,
      'already_cancelled', TRUE,
      'order_id', p_order_id,
      'status', 'cancelled'
    );
  END IF;

  v_is_staff := public.is_staff();

  -- Role & State Machine Governance
  IF NOT v_is_staff THEN
    -- Customer caller:
    IF v_order.user_id != v_user_id THEN
      RAISE EXCEPTION 'Cannot cancel an order belonging to another user';
    END IF;

    IF v_order.status != 'pending'::order_status THEN
      RAISE EXCEPTION 'Customers can only cancel orders that are pending. For processing or confirmed orders, please contact support.';
    END IF;
  ELSE
    -- Staff caller:
    IF v_order.status IN ('shipped'::order_status, 'delivered'::order_status) THEN
      RAISE EXCEPTION 'Orders that are shipped or delivered cannot be cancelled';
    END IF;

    IF p_reason IS NULL OR TRIM(p_reason) = '' THEN
      RAISE EXCEPTION 'A mandatory cancellation reason is required when staff cancels an order';
    END IF;
  END IF;

  v_clean_reason := COALESCE(NULLIF(TRIM(p_reason), ''), 'Cancelled by customer');

  -- Concurrency-safe inventory release
  PERFORM public.release_inventory_for_order(p_order_id);

  -- State transition: Update order to cancelled
  UPDATE public.orders
  SET status = 'cancelled'::order_status,
      cancellation_reason = v_clean_reason,
      updated_at = now()
  WHERE id = p_order_id;

  -- Audit log entry
  PERFORM public.log_audit_event(
    'ORDER_CANCELLED',
    'orders',
    p_order_id::text,
    jsonb_build_object('status', v_order.status),
    jsonb_build_object('status', 'cancelled', 'reason', v_clean_reason, 'cancelled_by_staff', v_is_staff)
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'order_id', p_order_id,
    'status', 'cancelled',
    'cancellation_reason', v_clean_reason
  );
END;
$$;

-- 4. ORDER SHIPPING GOVERNANCE RPC (STAFF ONLY)
-- Enforces 3-month bundle free shipping protection and negotiation resolution
CREATE OR REPLACE FUNCTION public.update_order_shipping(
  p_order_id UUID,
  p_shipping_mode shipping_mode,
  p_shipping_fee_dzd INTEGER,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
VOLATILE
AS $$
DECLARE
  v_order RECORD;
  v_has_bundle BOOLEAN := FALSE;
  v_new_total INTEGER;
BEGIN
  -- Staff check
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Staff permissions required';
  END IF;

  IF p_order_id IS NULL THEN
    RAISE EXCEPTION 'Valid order_id is required';
  END IF;

  IF p_shipping_fee_dzd IS NULL OR p_shipping_fee_dzd < 0 THEN
    RAISE EXCEPTION 'Shipping fee must be a non-negative integer';
  END IF;

  -- Row lock order
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  IF v_order.status IN ('cancelled'::order_status, 'delivered'::order_status) THEN
    RAISE EXCEPTION 'Cannot modify shipping for order in terminal % state', v_order.status;
  END IF;

  -- Check 3-Month Bundle protection
  SELECT EXISTS (
    SELECT 1 FROM public.order_items oi
    WHERE oi.order_id = p_order_id
      AND (
        oi.sku ILIKE '%BNDL%' OR oi.sku ILIKE '%90C%' OR oi.sku ILIKE '%90DAY%' OR oi.sku ILIKE '%3M%'
        OR oi.variant_id ILIKE '%bundle%' OR oi.variant_id ILIKE '%90-day%'
      )
  ) INTO v_has_bundle;

  IF v_has_bundle AND (p_shipping_fee_dzd > 0 OR p_shipping_mode != 'FREE'::shipping_mode) THEN
    RAISE EXCEPTION 'ZIRON 3-Month Complete Program Bundle is strictly protected with Free Shipping. Cannot assign paid shipping.';
  END IF;

  v_new_total := v_order.subtotal_dzd + p_shipping_fee_dzd;

  UPDATE public.orders
  SET shipping_fee_dzd = p_shipping_fee_dzd,
      shipping_mode = p_shipping_mode,
      is_shipping_negotiated = TRUE,
      total_dzd = v_new_total,
      notes = CASE
        WHEN p_notes IS NOT NULL AND TRIM(p_notes) != '' THEN COALESCE(notes || E'\n', '') || TRIM(p_notes)
        ELSE notes
      END,
      updated_at = now()
  WHERE id = p_order_id;

  -- Audit log entry
  PERFORM public.log_audit_event(
    'ORDER_SHIPPING_UPDATED',
    'orders',
    p_order_id::text,
    jsonb_build_object(
      'shipping_mode', v_order.shipping_mode,
      'shipping_fee_dzd', v_order.shipping_fee_dzd,
      'total_dzd', v_order.total_dzd
    ),
    jsonb_build_object(
      'shipping_mode', p_shipping_mode,
      'shipping_fee_dzd', p_shipping_fee_dzd,
      'total_dzd', v_new_total,
      'is_shipping_negotiated', TRUE
    )
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'order_id', p_order_id,
    'shipping_mode', p_shipping_mode,
    'shipping_fee_dzd', p_shipping_fee_dzd,
    'total_dzd', v_new_total,
    'is_shipping_negotiated', TRUE
  );
END;
$$;

-- 5. ORDER STATUS GOVERNANCE RPC (STAFF ONLY)
-- Enforces allowed transitions, shipping negotiation guards, inventory consumption, and delivery accounting
CREATE OR REPLACE FUNCTION public.transition_order_status(
  p_order_id UUID,
  p_new_status order_status,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
VOLATILE
AS $$
DECLARE
  v_order RECORD;
BEGIN
  -- Staff check
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Staff permissions required';
  END IF;

  IF p_order_id IS NULL THEN
    RAISE EXCEPTION 'Valid order_id is required';
  END IF;

  -- Row lock order
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  -- Idempotency check: unchanged status
  IF v_order.status = p_new_status THEN
    RETURN jsonb_build_object(
      'success', TRUE,
      'unchanged', TRUE,
      'order_id', p_order_id,
      'status', p_new_status
    );
  END IF;

  -- State machine validation
  IF v_order.status = 'delivered'::order_status THEN
    RAISE EXCEPTION 'Terminal order status cannot be transitioned from delivered';
  END IF;

  IF v_order.status = 'cancelled'::order_status THEN
    RAISE EXCEPTION 'Terminal order status cannot be transitioned from cancelled';
  END IF;

  IF v_order.status = 'pending'::order_status
     AND NOT (p_new_status IN ('negotiating'::order_status, 'confirmed'::order_status, 'cancelled'::order_status)) THEN
    RAISE EXCEPTION 'Invalid order state transition from % to %', v_order.status, p_new_status;
  ELSIF v_order.status = 'negotiating'::order_status
     AND NOT (p_new_status IN ('confirmed'::order_status, 'cancelled'::order_status)) THEN
    RAISE EXCEPTION 'Invalid order state transition from % to %', v_order.status, p_new_status;
  ELSIF v_order.status = 'confirmed'::order_status
     AND NOT (p_new_status IN ('processing'::order_status, 'cancelled'::order_status)) THEN
    RAISE EXCEPTION 'Invalid order state transition from % to %', v_order.status, p_new_status;
  ELSIF v_order.status = 'processing'::order_status
     AND NOT (p_new_status IN ('shipped'::order_status, 'cancelled'::order_status)) THEN
    RAISE EXCEPTION 'Invalid order state transition from % to %', v_order.status, p_new_status;
  ELSIF v_order.status = 'shipped'::order_status
     AND NOT (p_new_status IN ('delivered'::order_status)) THEN
    RAISE EXCEPTION 'Invalid order state transition from % to %', v_order.status, p_new_status;
  END IF;

  -- Shipping negotiation guard:
  IF v_order.shipping_mode = 'NEGOTIATION_REQUIRED'::shipping_mode
     AND p_new_status IN ('confirmed'::order_status, 'processing'::order_status, 'shipped'::order_status, 'delivered'::order_status)
     AND v_order.is_shipping_negotiated = FALSE THEN
    RAISE EXCEPTION 'Cannot transition order while shipping fee is pending negotiation. Delivery terms must be agreed with customer first.';
  END IF;

  -- Mandatory cancellation reason check
  IF p_new_status = 'cancelled'::order_status THEN
    IF p_note IS NULL OR TRIM(p_note) = '' THEN
      RAISE EXCEPTION 'A mandatory cancellation reason (note) is required when cancelling an order';
    END IF;
    -- Release inventory
    PERFORM public.release_inventory_for_order(p_order_id);
  END IF;

  -- Delivered state: Consume inventory (trigger automatically records restart fund accounting)
  IF p_new_status = 'delivered'::order_status THEN
    PERFORM public.consume_inventory_for_order(p_order_id);
  END IF;

  UPDATE public.orders
  SET status = p_new_status,
      cancellation_reason = CASE
        WHEN p_new_status = 'cancelled'::order_status THEN COALESCE(TRIM(p_note), cancellation_reason)
        ELSE cancellation_reason
      END,
      notes = CASE
        WHEN p_note IS NOT NULL AND TRIM(p_note) != '' AND p_new_status != 'cancelled'::order_status
          THEN COALESCE(notes || E'\n', '') || TRIM(p_note)
        ELSE notes
      END,
      updated_at = now()
  WHERE id = p_order_id;

  -- Audit log entry
  PERFORM public.log_audit_event(
    'ORDER_STATUS_UPDATED',
    'orders',
    p_order_id::text,
    jsonb_build_object('status', v_order.status),
    jsonb_build_object('status', p_new_status, 'note', p_note)
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'order_id', p_order_id,
    'previous_status', v_order.status,
    'new_status', p_new_status
  );
END;
$$;

-- 6. ENTITLEMENT QUERY & RESTART FUND STATS RPCs
CREATE OR REPLACE FUNCTION public.get_my_entitlements()
RETURNS TABLE (
  entitlement_type entitlement_type,
  is_active BOOLEAN,
  expires_at TIMESTAMPTZ,
  source TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT e.entitlement_type, e.is_active, e.expires_at, e.source
  FROM public.entitlements e
  WHERE e.user_id = auth.uid()
    AND e.is_active = TRUE
    AND (e.expires_at IS NULL OR e.expires_at > now());
END;
$$;

CREATE OR REPLACE FUNCTION public.get_restart_fund_stats()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
DECLARE
  v_total_contributions INTEGER;
  v_delivered_orders INTEGER;
BEGIN
  SELECT
    COALESCE(SUM(amount_dzd), 0),
    COUNT(*)
  INTO v_total_contributions, v_delivered_orders
  FROM public.restart_fund_contributions
  WHERE status = 'contributed';

  RETURN jsonb_build_object(
    'total_contributed_dzd', v_total_contributions,
    'delivered_orders_count', v_delivered_orders
  );
END;
$$;

-- 7. GRANTS AND EXECUTE PERMISSIONS
REVOKE EXECUTE ON FUNCTION public.create_customer_order(JSONB, JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_customer_order(JSONB, JSONB, TEXT) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.cancel_customer_order(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_customer_order(UUID, TEXT) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.update_order_shipping(UUID, shipping_mode, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_order_shipping(UUID, shipping_mode, INTEGER, TEXT) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.transition_order_status(UUID, order_status, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transition_order_status(UUID, order_status, TEXT) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.claim_product_code_and_activate(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_product_code_and_activate(TEXT) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.get_my_entitlements() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_entitlements() TO authenticated;

GRANT EXECUTE ON FUNCTION public.get_restart_fund_stats() TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_certificate_public(TEXT) TO PUBLIC, anon, authenticated;
