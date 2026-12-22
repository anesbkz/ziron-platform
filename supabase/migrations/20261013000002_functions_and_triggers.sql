-- ==============================================================================
-- ZIRON / VIREXON BIOSCIENCES — SUPABASE DATABASE FOUNDATION
-- Migration 02: Hardened Security Functions, Business Logic & Triggers
-- ==============================================================================

-- 1. UPDATED_AT TRIGGER FUNCTION
CREATE OR REPLACE FUNCTION public.maintain_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- 2. STAFF ROLE CHECK
CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN FALSE;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid()
      AND (
        'admin'::user_role = ANY(roles)
        OR 'super_admin'::user_role = ANY(roles)
      )
  );
END;
$$;

-- 3. ENTITLEMENT VERIFICATION
CREATE OR REPLACE FUNCTION public.has_active_entitlement(
  p_user_id UUID,
  p_type entitlement_type
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RETURN FALSE;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.entitlements
    WHERE user_id = p_user_id
      AND entitlement_type = p_type
      AND is_active = TRUE
      AND (expires_at IS NULL OR expires_at > now())
  );
END;
$$;

-- 4. HARDENED EXACT-LOOKUP PUBLIC CERTIFICATE VERIFICATION
-- Prevents scraping/enumeration while enabling public verification by exact certificate number
CREATE OR REPLACE FUNCTION public.verify_certificate_public(p_cert_number TEXT)
RETURNS TABLE (
  certificate_number TEXT,
  student_display_name TEXT,
  course_title TEXT,
  issue_date DATE,
  status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
DECLARE
  v_normalized TEXT;
BEGIN
  IF p_cert_number IS NULL OR TRIM(p_cert_number) = '' THEN
    RETURN;
  END IF;

  v_normalized := UPPER(TRIM(p_cert_number));

  RETURN QUERY
  SELECT
    pc.certificate_number,
    pc.student_display_name,
    pc.course_title,
    pc.issue_date,
    pc.status
  FROM public.public_certificates pc
  WHERE pc.certificate_number = v_normalized
  LIMIT 1;
END;
$$;

-- 5. AUDIT LOGGING FUNCTION
CREATE OR REPLACE FUNCTION public.log_audit_event(
  p_action TEXT,
  p_resource_type TEXT,
  p_resource_id TEXT,
  p_prev JSONB DEFAULT NULL,
  p_new JSONB DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
VOLATILE
AS $$
DECLARE
  v_log_id UUID;
  v_actor_id UUID;
  v_actor_role TEXT := 'anonymous';
BEGIN
  v_actor_id := auth.uid();
  
  IF v_actor_id IS NOT NULL THEN
    SELECT (roles[1])::TEXT INTO v_actor_role
    FROM public.users
    WHERE id = v_actor_id;
  END IF;

  INSERT INTO public.audit_logs (
    actor_id,
    actor_role,
    action,
    resource_type,
    resource_id,
    previous_state,
    new_state
  ) VALUES (
    v_actor_id,
    COALESCE(v_actor_role, 'customer'),
    p_action,
    p_resource_type,
    p_resource_id,
    p_prev,
    p_new
  ) RETURNING id INTO v_log_id;

  RETURN v_log_id;
END;
$$;

-- 6. USER PROFILE FIELD IMMUTABILITY GUARD
CREATE OR REPLACE FUNCTION public.enforce_user_field_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- If invoked by internal trusted function (e.g. activation) or staff:
  IF current_setting('ziron.internal_update', true) = 'true' OR is_staff() THEN
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  -- If invoked by non-staff customer updating their own profile directly:
  IF NEW.roles IS DISTINCT FROM OLD.roles THEN
      RAISE EXCEPTION 'Cannot modify authoritative field: roles';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'Cannot modify authoritative field: status';
    END IF;
    IF NEW.xp IS DISTINCT FROM OLD.xp THEN
      RAISE EXCEPTION 'Cannot modify authoritative field: xp';
    END IF;
    IF NEW.level IS DISTINCT FROM OLD.level THEN
      RAISE EXCEPTION 'Cannot modify authoritative field: level';
    END IF;
    IF NEW.qualifying_container_count IS DISTINCT FROM OLD.qualifying_container_count THEN
      RAISE EXCEPTION 'Cannot modify authoritative field: qualifying_container_count';
    END IF;
    IF NEW.community_access IS DISTINCT FROM OLD.community_access THEN
      RAISE EXCEPTION 'Cannot modify authoritative field: community_access';
    END IF;
    IF NEW.school_access IS DISTINCT FROM OLD.school_access THEN
      RAISE EXCEPTION 'Cannot modify authoritative field: school_access';
    END IF;
    IF NEW.current_streak IS DISTINCT FROM OLD.current_streak THEN
      RAISE EXCEPTION 'Cannot modify authoritative field: current_streak';
    END IF;
    IF NEW.longest_streak IS DISTINCT FROM OLD.longest_streak THEN
      RAISE EXCEPTION 'Cannot modify authoritative field: longest_streak';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Cannot modify user ID';
    END IF;
    IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Cannot modify created_at';
    END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- 7. ORDER STATE TRANSITIONS & SHIPPING NEGOTIATION GUARD
CREATE OR REPLACE FUNCTION public.validate_order_state_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Terminal states cannot be changed
  IF OLD.status = 'delivered'::order_status AND NEW.status != 'delivered'::order_status THEN
    RAISE EXCEPTION 'Terminal order status cannot be transitioned from delivered';
  END IF;

  IF OLD.status = 'cancelled'::order_status AND NEW.status != 'cancelled'::order_status THEN
    RAISE EXCEPTION 'Terminal order status cannot be transitioned from cancelled';
  END IF;

  -- Validate allowed state transitions
  IF NEW.status != OLD.status THEN
    IF OLD.status = 'pending'::order_status AND NOT (NEW.status IN ('negotiating'::order_status, 'confirmed'::order_status, 'cancelled'::order_status)) THEN
      RAISE EXCEPTION 'Invalid order state transition from % to %', OLD.status, NEW.status;
    ELSIF OLD.status = 'negotiating'::order_status AND NOT (NEW.status IN ('confirmed'::order_status, 'cancelled'::order_status)) THEN
      RAISE EXCEPTION 'Invalid order state transition from % to %', OLD.status, NEW.status;
    ELSIF OLD.status = 'confirmed'::order_status AND NOT (NEW.status IN ('processing'::order_status, 'cancelled'::order_status)) THEN
      RAISE EXCEPTION 'Invalid order state transition from % to %', OLD.status, NEW.status;
    ELSIF OLD.status = 'processing'::order_status AND NOT (NEW.status IN ('shipped'::order_status, 'cancelled'::order_status)) THEN
      RAISE EXCEPTION 'Invalid order state transition from % to %', OLD.status, NEW.status;
    ELSIF OLD.status = 'shipped'::order_status AND NOT (NEW.status IN ('delivered'::order_status)) THEN
      RAISE EXCEPTION 'Invalid order state transition from % to %', OLD.status, NEW.status;
    END IF;
  END IF;

  -- Shipping negotiation guard:
  -- If shipping_mode is NEGOTIATION_REQUIRED, the order cannot transition to confirmed, processing, shipped, or delivered without negotiated shipping
  IF NEW.shipping_mode = 'NEGOTIATION_REQUIRED'::shipping_mode
     AND NEW.status IN ('confirmed'::order_status, 'processing'::order_status, 'shipped'::order_status, 'delivered'::order_status)
     AND NEW.is_shipping_negotiated = FALSE THEN
    RAISE EXCEPTION 'Orders with NEGOTIATION_REQUIRED cannot be confirmed or shipped without negotiated shipping';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- 8. RESTART FUND IDEMPOTENT DELIVERY ACCOUNTING
CREATE OR REPLACE FUNCTION public.handle_order_delivery_accounting()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'delivered'::order_status AND OLD.status != 'delivered'::order_status THEN
    INSERT INTO public.restart_fund_contributions (
      order_id,
      user_id,
      amount_dzd,
      status,
      order_total_dzd
    ) VALUES (
      NEW.id,
      NEW.user_id,
      50, -- 50 DZD fixed contribution per delivered order
      'contributed',
      NEW.total_dzd
    )
    ON CONFLICT (order_id) DO UPDATE SET
      status = 'contributed',
      updated_at = now();
  ELSIF NEW.status = 'cancelled'::order_status AND OLD.status != 'cancelled'::order_status THEN
    UPDATE public.restart_fund_contributions
    SET status = 'cancelled', updated_at = now()
    WHERE order_id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

-- 9. PRODUCT CODE ACTIVATION & 3-CONTAINER SCHOOL RULE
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

-- 10. CONCURRENCY-SAFE INVENTORY RESERVATION LEDGER FUNCTIONS
CREATE OR REPLACE FUNCTION public.reserve_inventory_for_order(
  p_order_id UUID,
  p_variant_id TEXT,
  p_quantity INTEGER
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
VOLATILE
AS $$
DECLARE
  v_inv RECORD;
  v_res_id UUID;
BEGIN
  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'Reservation quantity must be positive';
  END IF;

  -- Row-lock inventory row to prevent concurrent race conditions
  SELECT * INTO v_inv
  FROM public.inventory
  WHERE variant_id = p_variant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory record not found for variant %', p_variant_id;
  END IF;

  IF (v_inv.on_hand - v_inv.reserved) < p_quantity THEN
    RAISE EXCEPTION 'Insufficient inventory available: requested %, available %',
      p_quantity, (v_inv.on_hand - v_inv.reserved);
  END IF;

  -- Insert reservation ledger entry
  INSERT INTO public.inventory_reservations (
    order_id,
    variant_id,
    quantity,
    status
  ) VALUES (
    p_order_id,
    p_variant_id,
    p_quantity,
    'active'::reservation_status
  ) RETURNING id INTO v_res_id;

  -- Increment reserved counter
  UPDATE public.inventory
  SET reserved = reserved + p_quantity,
      updated_at = now()
  WHERE variant_id = p_variant_id;

  RETURN v_res_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_inventory_for_order(p_order_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
VOLATILE
AS $$
DECLARE
  v_res RECORD;
BEGIN
  FOR v_res IN
    SELECT * FROM public.inventory_reservations
    WHERE order_id = p_order_id AND status = 'active'::reservation_status
    FOR UPDATE
  LOOP
    PERFORM 1 FROM public.inventory
    WHERE variant_id = v_res.variant_id
    FOR UPDATE;

    UPDATE public.inventory
    SET reserved = GREATEST(0, reserved - v_res.quantity),
        updated_at = now()
    WHERE variant_id = v_res.variant_id;

    UPDATE public.inventory_reservations
    SET status = 'released'::reservation_status,
        updated_at = now()
    WHERE id = v_res.id;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.consume_inventory_for_order(p_order_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
VOLATILE
AS $$
DECLARE
  v_res RECORD;
BEGIN
  FOR v_res IN
    SELECT * FROM public.inventory_reservations
    WHERE order_id = p_order_id AND status = 'active'::reservation_status
    FOR UPDATE
  LOOP
    PERFORM 1 FROM public.inventory
    WHERE variant_id = v_res.variant_id
    FOR UPDATE;

    UPDATE public.inventory
    SET on_hand = GREATEST(0, on_hand - v_res.quantity),
        reserved = GREATEST(0, reserved - v_res.quantity),
        updated_at = now()
    WHERE variant_id = v_res.variant_id;

    UPDATE public.inventory_reservations
    SET status = 'consumed'::reservation_status,
        updated_at = now()
    WHERE id = v_res.id;
  END LOOP;
END;
$$;

-- 11. ATTACH TRIGGERS

-- User profile immutability
DROP TRIGGER IF EXISTS trg_enforce_user_field_immutability ON public.users;
CREATE TRIGGER trg_enforce_user_field_immutability
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_user_field_immutability();

-- Order state transitions & shipping negotiation guard
DROP TRIGGER IF EXISTS trg_validate_order_state_transition ON public.orders;
CREATE TRIGGER trg_validate_order_state_transition
  BEFORE UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_order_state_transition();

-- Order delivery accounting
DROP TRIGGER IF EXISTS trg_handle_order_delivery_accounting ON public.orders;
CREATE TRIGGER trg_handle_order_delivery_accounting
  AFTER UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_order_delivery_accounting();

-- updated_at maintenance triggers
DROP TRIGGER IF EXISTS trg_users_updated_at ON public.users;
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_products_updated_at ON public.products;
CREATE TRIGGER trg_products_updated_at BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_product_variants_updated_at ON public.product_variants;
CREATE TRIGGER trg_product_variants_updated_at BEFORE UPDATE ON public.product_variants FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_inventory_updated_at ON public.inventory;
CREATE TRIGGER trg_inventory_updated_at BEFORE UPDATE ON public.inventory FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_inventory_reservations_updated_at ON public.inventory_reservations;
CREATE TRIGGER trg_inventory_reservations_updated_at BEFORE UPDATE ON public.inventory_reservations FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_orders_updated_at ON public.orders;
CREATE TRIGGER trg_orders_updated_at BEFORE UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_product_batches_updated_at ON public.product_batches;
CREATE TRIGGER trg_product_batches_updated_at BEFORE UPDATE ON public.product_batches FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_product_codes_updated_at ON public.product_codes;
CREATE TRIGGER trg_product_codes_updated_at BEFORE UPDATE ON public.product_codes FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_restart_fund_updated_at ON public.restart_fund_contributions;
CREATE TRIGGER trg_restart_fund_updated_at BEFORE UPDATE ON public.restart_fund_contributions FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_courses_updated_at ON public.courses;
CREATE TRIGGER trg_courses_updated_at BEFORE UPDATE ON public.courses FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_user_course_progress_updated_at ON public.user_course_progress;
CREATE TRIGGER trg_user_course_progress_updated_at BEFORE UPDATE ON public.user_course_progress FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_community_posts_updated_at ON public.community_posts;
CREATE TRIGGER trg_community_posts_updated_at BEFORE UPDATE ON public.community_posts FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_community_comments_updated_at ON public.community_comments;
CREATE TRIGGER trg_community_comments_updated_at BEFORE UPDATE ON public.community_comments FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_user_streaks_updated_at ON public.user_streaks;
CREATE TRIGGER trg_user_streaks_updated_at BEFORE UPDATE ON public.user_streaks FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_cms_pages_updated_at ON public.cms_pages;
CREATE TRIGGER trg_cms_pages_updated_at BEFORE UPDATE ON public.cms_pages FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();

DROP TRIGGER IF EXISTS trg_cms_faqs_updated_at ON public.cms_faqs;
CREATE TRIGGER trg_cms_faqs_updated_at BEFORE UPDATE ON public.cms_faqs FOR EACH ROW EXECUTE FUNCTION public.maintain_updated_at();
