-- ==============================================================================
-- ZIRON / VIREXON BIOSCIENCES — SUPABASE DATABASE FOUNDATION
-- Migration 05: Auth Foundation, Identity Bridge & Auth Lifecycle Hooks
-- ==============================================================================

-- 1. ADD IDENTITY BRIDGE COLUMNS TO USERS TABLE
ALTER TABLE public.users 
  ADD COLUMN IF NOT EXISTS firebase_uid TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'firebase' 
    CHECK (auth_provider IN ('firebase', 'supabase', 'bridge'));

CREATE INDEX IF NOT EXISTS idx_users_firebase_uid ON public.users(firebase_uid);
CREATE INDEX IF NOT EXISTS idx_users_auth_provider ON public.users(auth_provider);

-- 2. HARDEN FIELD IMMUTABILITY TO PROTECT BRIDGE IDENTITY FIELDS
CREATE OR REPLACE FUNCTION public.enforce_user_field_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- 1. If invoked via client JWT context (authenticated or anon), identity fields are strictly immutable
  IF COALESCE(current_setting('request.jwt.claim.role', true), '') IN ('authenticated', 'anon') OR
     current_user IN ('authenticated', 'anon') THEN
    IF (NEW.firebase_uid IS DISTINCT FROM OLD.firebase_uid OR NEW.auth_provider IS DISTINCT FROM OLD.auth_provider) THEN
      IF NEW.firebase_uid IS DISTINCT FROM OLD.firebase_uid THEN
        RAISE EXCEPTION 'Cannot modify authoritative field: firebase_uid';
      ELSE
        RAISE EXCEPTION 'Cannot modify authoritative field: auth_provider';
      END IF;
    END IF;
  ELSE
    -- 2. Trusted server-side execution context (service_role, superuser) is authorized for backend synchronization
    IF current_user IN ('service_role', 'postgres', 'supabase_admin') OR
       COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role' THEN
      NEW.updated_at := now();
      RETURN NEW;
    END IF;
  END IF;

  -- 3. If invoked by internal trusted function (e.g. activation) or staff:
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
  IF NEW.firebase_uid IS DISTINCT FROM OLD.firebase_uid THEN
    RAISE EXCEPTION 'Cannot modify authoritative field: firebase_uid';
  END IF;
  IF NEW.auth_provider IS DISTINCT FROM OLD.auth_provider THEN
    RAISE EXCEPTION 'Cannot modify authoritative field: auth_provider';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Cannot modify user ID';
  END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Cannot modify created_at timestamp';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- 3. AUTOMATIC PROFILE INITIALIZATION TRIGGER ON SUPABASE AUTH.USERS
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_firebase_uid TEXT;
  v_full_name TEXT;
  v_existing_id UUID;
BEGIN
  -- Extract optional metadata passed during signup or JIT bridge
  v_firebase_uid := NEW.raw_user_meta_data->>'firebase_uid';
  v_full_name := COALESCE(
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->>'name',
    split_part(NEW.email, '@', 1)
  );

  -- Check if a user with this email already exists
  SELECT id INTO v_existing_id FROM public.users WHERE email = NEW.email LIMIT 1;

  IF v_existing_id IS NULL THEN
    -- Fresh profile insertion
    INSERT INTO public.users (
      id,
      email,
      full_name,
      firebase_uid,
      auth_provider,
      status,
      roles,
      xp,
      level,
      qualifying_container_count,
      community_access,
      school_access,
      current_streak,
      longest_streak,
      created_at,
      updated_at
    ) VALUES (
      NEW.id,
      NEW.email,
      v_full_name,
      v_firebase_uid,
      CASE WHEN v_firebase_uid IS NOT NULL THEN 'bridge' ELSE 'supabase' END,
      'active',
      ARRAY['customer'::user_role],
      0,
      1,
      0,
      FALSE,
      FALSE,
      0,
      0,
      now(),
      now()
    );
  ELSE
    -- Link existing profile with new Supabase auth id if needed
    UPDATE public.users SET
      firebase_uid = COALESCE(public.users.firebase_uid, v_firebase_uid),
      auth_provider = 'bridge',
      updated_at = now()
    WHERE id = v_existing_id;
  END IF;

  RETURN NEW;
END;
$$;

-- Attach trigger to auth.users if auth schema is present
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth') AND
     EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'auth' AND tablename = 'users') THEN
    DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
    CREATE TRIGGER on_auth_user_created
      AFTER INSERT ON auth.users
      FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();
  END IF;
END $$;

-- 4. JIT BRIDGE IDENTITY LINKING FUNCTION (TRUSTED SERVER-SIDE PRIMITIVE)
-- Restricted strictly to backend migration / Edge Function invocation with service_role.
-- Revoked from PUBLIC, anon, and authenticated roles to prevent unauthorized account takeover.
CREATE OR REPLACE FUNCTION public.jit_link_firebase_identity(
  p_firebase_uid TEXT,
  p_email TEXT,
  p_full_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_user_roles public.user_role[];
  v_existing_firebase_uid TEXT;
  v_conflict_id UUID;
BEGIN
  -- 1. Strictly verify trusted server-side execution context (service_role or superuser)
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin') AND
     COALESCE(current_setting('request.jwt.claim.role', true), '') != 'service_role' THEN
    RAISE EXCEPTION 'Access denied: jit_link_firebase_identity is restricted to trusted server-side execution context';
  END IF;

  -- 2. Validate input parameters
  IF p_firebase_uid IS NULL OR trim(p_firebase_uid) = '' THEN
    RAISE EXCEPTION 'firebase_uid cannot be empty';
  END IF;
  IF p_email IS NULL OR trim(p_email) = '' THEN
    RAISE EXCEPTION 'email cannot be empty';
  END IF;

  -- 3. Check if already mapped by firebase_uid
  SELECT id, roles, firebase_uid INTO v_user_id, v_user_roles, v_existing_firebase_uid
  FROM public.users
  WHERE firebase_uid = trim(p_firebase_uid)
  LIMIT 1;

  IF v_user_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'success', TRUE,
      'user_id', v_user_id,
      'action', 'existing',
      'firebase_uid', p_firebase_uid
    );
  END IF;

  -- 4. NO email-only matching: Require verified account record in both auth.users and public.users
  SELECT u.id, u.roles, u.firebase_uid INTO v_user_id, v_user_roles, v_existing_firebase_uid
  FROM public.users u
  INNER JOIN auth.users a ON a.id = u.id
  WHERE lower(trim(u.email)) = lower(trim(p_email))
    AND lower(trim(a.email)) = lower(trim(p_email))
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', FALSE,
      'action', 'not_found',
      'error', 'No verified corresponding user account found'
    );
  END IF;

  -- 5. Staff and administrator protection: Explicitly block automated linking to privileged accounts
  IF 'admin'::public.user_role = ANY(v_user_roles) OR
     'super_admin'::public.user_role = ANY(v_user_roles) OR
     'moderator'::public.user_role = ANY(v_user_roles) THEN
    RAISE EXCEPTION 'Security restriction: Staff and administrative accounts cannot be linked via automated identity bridge';
  END IF;

  -- 6. Ensure target account is not already bound to another Firebase UID
  IF v_existing_firebase_uid IS NOT NULL AND v_existing_firebase_uid != trim(p_firebase_uid) THEN
    RAISE EXCEPTION 'Security conflict: User account is already linked to a different Firebase identity';
  END IF;

  -- 7. Ensure Firebase UID is not claimed by another profile
  SELECT id INTO v_conflict_id
  FROM public.users
  WHERE firebase_uid = trim(p_firebase_uid) AND id != v_user_id
  LIMIT 1;

  IF v_conflict_id IS NOT NULL THEN
    RAISE EXCEPTION 'Security conflict: Firebase identity is already linked to another account';
  END IF;

  -- 8. Perform safe link in trusted execution context
  UPDATE public.users SET
    firebase_uid = trim(p_firebase_uid),
    auth_provider = 'bridge',
    full_name = COALESCE(public.users.full_name, p_full_name),
    updated_at = now()
  WHERE id = v_user_id;

  RETURN jsonb_build_object(
    'success', TRUE,
    'user_id', v_user_id,
    'action', 'linked',
    'firebase_uid', p_firebase_uid
  );
END;
$$;

-- 5. ACCESS PRIVILEGES HARDENING
-- Explicitly revoke execution from untrusted client roles
REVOKE ALL ON FUNCTION public.jit_link_firebase_identity(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- Grant execution ONLY to trusted server-side service_role if the role exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.jit_link_firebase_identity(TEXT, TEXT, TEXT) TO service_role;
  END IF;
END $$;
