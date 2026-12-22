-- ==============================================================================
-- ZIRON / VIREXON BIOSCIENCES — SUPABASE DATABASE FOUNDATION
-- Migration 08: User Profile Foundation Extensions
-- ==============================================================================

-- 1. ADD ESSENTIAL PROFILE DEMOGRAPHIC COLUMNS
ALTER TABLE public.users 
  ADD COLUMN IF NOT EXISTS first_name TEXT,
  ADD COLUMN IF NOT EXISTS last_name TEXT,
  ADD COLUMN IF NOT EXISTS date_of_birth DATE,
  ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT 'Algeria',
  ADD COLUMN IF NOT EXISTS preferred_language TEXT NOT NULL DEFAULT 'en';

DO $$ BEGIN
  ALTER TABLE public.users 
    ADD CONSTRAINT check_preferred_language 
    CHECK (preferred_language IN ('ar', 'fr', 'en'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 2. ENHANCE AUTOMATIC PROFILE INITIALIZATION TRIGGER
-- Populates all required demographic fields from auth.users signup metadata.
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_firebase_uid TEXT;
  v_first_name TEXT;
  v_last_name TEXT;
  v_full_name TEXT;
  v_date_of_birth DATE;
  v_country TEXT;
  v_preferred_language TEXT;
  v_phone TEXT;
  v_wilaya TEXT;
  v_commune TEXT;
  v_shipping_address TEXT;
  v_existing_id UUID;
BEGIN
  -- Extract optional metadata passed during signup
  v_firebase_uid := NULLIF(trim(NEW.raw_user_meta_data->>'firebase_uid'), '');
  v_first_name := NULLIF(trim(NEW.raw_user_meta_data->>'first_name'), '');
  v_last_name := NULLIF(trim(NEW.raw_user_meta_data->>'last_name'), '');
  v_phone := NULLIF(trim(COALESCE(NEW.raw_user_meta_data->>'phone', NEW.raw_user_meta_data->>'phoneNumber', NEW.phone)), '');
  v_wilaya := NULLIF(trim(NEW.raw_user_meta_data->>'wilaya'), '');
  v_commune := NULLIF(trim(COALESCE(NEW.raw_user_meta_data->>'commune', NEW.raw_user_meta_data->>'city')), '');
  v_shipping_address := NULLIF(trim(COALESCE(NEW.raw_user_meta_data->>'shipping_address', NEW.raw_user_meta_data->>'address')), '');
  v_country := COALESCE(NULLIF(trim(NEW.raw_user_meta_data->>'country'), ''), 'Algeria');
  
  -- Language validation fallback
  v_preferred_language := COALESCE(NULLIF(trim(NEW.raw_user_meta_data->>'preferred_language'), ''), 'en');
  IF NOT (v_preferred_language IN ('ar', 'fr', 'en')) THEN
    v_preferred_language := 'en';
  END IF;

  -- Date of birth parsing with safe fallback
  IF NEW.raw_user_meta_data->>'date_of_birth' IS NOT NULL AND NEW.raw_user_meta_data->>'date_of_birth' != '' THEN
    BEGIN
      v_date_of_birth := (NEW.raw_user_meta_data->>'date_of_birth')::DATE;
    EXCEPTION WHEN OTHERS THEN
      v_date_of_birth := NULL;
    END;
  END IF;

  -- Full name composition
  v_full_name := COALESCE(
    NULLIF(trim(COALESCE(v_first_name, '') || ' ' || COALESCE(v_last_name, '')), ''),
    NULLIF(trim(NEW.raw_user_meta_data->>'full_name'), ''),
    NULLIF(trim(NEW.raw_user_meta_data->>'name'), ''),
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
      first_name,
      last_name,
      date_of_birth,
      country,
      preferred_language,
      phone,
      wilaya,
      commune,
      shipping_address,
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
      v_first_name,
      v_last_name,
      v_date_of_birth,
      v_country,
      v_preferred_language,
      v_phone,
      v_wilaya,
      v_commune,
      v_shipping_address,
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
      first_name = COALESCE(public.users.first_name, v_first_name),
      last_name = COALESCE(public.users.last_name, v_last_name),
      date_of_birth = COALESCE(public.users.date_of_birth, v_date_of_birth),
      country = COALESCE(public.users.country, v_country),
      preferred_language = COALESCE(public.users.preferred_language, v_preferred_language),
      phone = COALESCE(public.users.phone, v_phone),
      wilaya = COALESCE(public.users.wilaya, v_wilaya),
      commune = COALESCE(public.users.commune, v_commune),
      shipping_address = COALESCE(public.users.shipping_address, v_shipping_address),
      auth_provider = 'bridge',
      updated_at = now()
    WHERE id = v_existing_id;
  END IF;

  RETURN NEW;
END;
$$;
