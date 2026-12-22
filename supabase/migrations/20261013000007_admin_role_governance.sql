-- ==============================================================================
-- ZIRON / VIREXON BIOSCIENCES — SUPABASE DATABASE FOUNDATION
-- Migration 07: Server-Authoritative Admin Role Governance RPC
-- ==============================================================================

-- 1. SERVER-AUTHORITATIVE ROLE GOVERNANCE FUNCTION
-- Enforces:
-- 1. Caller must be authenticated and active.
-- 2. Non-staff callers (customer, moderator) are strictly rejected.
-- 3. Only an authorized super_admin may assign, alter, or promote privileged roles.
-- 4. An existing super_admin cannot be removed or demoted through this RPC.
-- 5. Validates all supplied roles against canonical user_role enum.
-- 6. Enforces immutable audit logging via public.log_audit_event.
CREATE OR REPLACE FUNCTION public.assign_user_roles(
  p_target_user_id UUID,
  p_new_roles TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID;
  v_caller_roles user_role[];
  v_caller_status TEXT;
  v_is_caller_super_admin BOOLEAN := FALSE;
  v_is_caller_admin BOOLEAN := FALSE;
  v_target_roles user_role[];
  v_target_email TEXT;
  v_target_is_super_admin BOOLEAN := FALSE;
  v_granting_super_admin BOOLEAN := FALSE;
  v_granting_admin BOOLEAN := FALSE;
  v_granting_privileged BOOLEAN := FALSE;
  v_cast_roles user_role[] := '{}';
  v_role_text TEXT;
  v_role_enum user_role;
  v_allowed_roles TEXT[] := ARRAY['customer', 'moderator', 'admin', 'super_admin'];
BEGIN
  -- 1. Authenticate caller (or explicit service_role execution)
  v_caller_id := auth.uid();
  
  IF v_caller_id IS NULL THEN
    IF COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role' THEN
      v_is_caller_super_admin := TRUE;
      v_is_caller_admin := TRUE;
    ELSE
      RAISE EXCEPTION 'Authentication required: caller must be authenticated to invoke role governance';
    END IF;
  ELSE
    -- 2. Verify caller profile existence and active status
    SELECT roles, status INTO v_caller_roles, v_caller_status
    FROM public.users
    WHERE id = v_caller_id;

    IF v_caller_roles IS NULL THEN
      RAISE EXCEPTION 'Access denied: caller profile does not exist in users table';
    END IF;

    IF v_caller_status != 'active' THEN
      RAISE EXCEPTION 'Access denied: caller account is not active';
    END IF;

    -- 3. Determine caller administrative authority
    v_is_caller_super_admin := 'super_admin'::user_role = ANY(v_caller_roles);
    v_is_caller_admin := v_is_caller_super_admin OR ('admin'::user_role = ANY(v_caller_roles));

    IF NOT v_is_caller_admin THEN
      RAISE EXCEPTION 'Access denied: caller lacks administrative authority to manage user roles';
    END IF;
  END IF;

  -- 4. Validate target user parameter
  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid argument: target user ID cannot be null';
  END IF;

  SELECT roles, email INTO v_target_roles, v_target_email
  FROM public.users
  WHERE id = p_target_user_id;

  IF v_target_roles IS NULL THEN
    RAISE EXCEPTION 'Target user not found';
  END IF;

  -- 5. Validate new roles array
  IF p_new_roles IS NULL OR array_length(p_new_roles, 1) IS NULL OR array_length(p_new_roles, 1) = 0 THEN
    RAISE EXCEPTION 'Invalid argument: user must retain at least one role';
  END IF;

  -- Validate each role against the canonical user_role enum
  FOREACH v_role_text IN ARRAY p_new_roles LOOP
    v_role_text := lower(trim(v_role_text));
    
    IF NOT (v_role_text = ANY(v_allowed_roles)) THEN
      RAISE EXCEPTION 'Invalid role "%": role is not recognized as a valid application role', v_role_text;
    END IF;

    v_role_enum := v_role_text::user_role;
    
    -- De-duplicate roles if repeated
    IF NOT (v_role_enum = ANY(v_cast_roles)) THEN
      v_cast_roles := array_append(v_cast_roles, v_role_enum);
    END IF;
  END LOOP;

  v_target_is_super_admin := 'super_admin'::user_role = ANY(v_target_roles);
  v_granting_super_admin := 'super_admin'::user_role = ANY(v_cast_roles);
  v_granting_admin := 'admin'::user_role = ANY(v_cast_roles);
  v_granting_privileged := v_granting_super_admin OR v_granting_admin OR ('moderator'::user_role = ANY(v_cast_roles));

  -- 6. Anti-Escalation & SUPER_ADMIN Security Rules:
  -- Rule A: Only SUPER_ADMIN may assign or change privileged roles (admin, super_admin, moderator)
  IF (v_granting_super_admin OR v_target_is_super_admin) AND NOT v_is_caller_super_admin THEN
    RAISE EXCEPTION 'Privilege escalation guard: only an authorized super_admin may assign, alter, or promote the super_admin role';
  END IF;

  IF (v_granting_admin OR ('moderator'::user_role = ANY(v_cast_roles))) AND NOT v_is_caller_super_admin THEN
    RAISE EXCEPTION 'Privilege escalation guard: only super_admin may assign or change privileged roles';
  END IF;

  -- Rule B: A SUPER_ADMIN must not be removable/demotable by another user through this RPC
  IF v_target_is_super_admin AND NOT v_granting_super_admin THEN
    RAISE EXCEPTION 'Security restriction: a super_admin cannot be demoted or removed through this RPC';
  END IF;

  -- 7. Execute Mutation (bypass client RLS immutability trigger via internal_update flag)
  PERFORM set_config('ziron.internal_update', 'true', true);

  UPDATE public.users
  SET roles = v_cast_roles,
      updated_at = now()
  WHERE id = p_target_user_id;

  -- 8. Record audit log using authoritative mechanism
  PERFORM public.log_audit_event(
    'USER_ROLE_CHANGED',
    'users',
    p_target_user_id::TEXT,
    jsonb_build_object('roles', v_target_roles, 'email', v_target_email),
    jsonb_build_object('roles', v_cast_roles, 'updated_by', COALESCE(v_caller_id::TEXT, 'service_role'))
  );

  RETURN jsonb_build_object(
    'success', true,
    'target_user_id', p_target_user_id,
    'roles', v_cast_roles,
    'updated_at', now()
  );
END;
$$;

-- 2. EXPLICIT PERMISSION BOUNDARIES
REVOKE ALL ON FUNCTION public.assign_user_roles(UUID, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_user_roles(UUID, TEXT[]) TO authenticated, service_role;
