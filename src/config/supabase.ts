import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ENV } from './env';

/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE CLIENT CONFIGURATION
 * Phase 3: Auth Foundation & Bridge
 *
 * Provides initialized Supabase client configured for Auth and RLS.
 * Production auth remains primarily on Firebase Auth during Phase 3,
 * while Supabase Auth is initialized in parallel for progressive bridge migration.
 */

export const isSupabaseConfigured = (): boolean => {
  return ENV.supabase.isConfigured;
};

export const getSupabaseClientConfig = () => {
  return {
    url: ENV.supabase.url,
    anonKey: ENV.supabase.anonKey,
    isConfigured: ENV.supabase.isConfigured,
  };
};

export const supabase: SupabaseClient = createClient(
  ENV.supabase.url,
  ENV.supabase.anonKey,
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: typeof window !== 'undefined',
      storage: typeof window !== 'undefined' ? window.localStorage : undefined,
      flowType: 'pkce',
    },
  }
);
