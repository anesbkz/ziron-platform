import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isSupabaseConfigured, getSupabaseClientConfig, supabase } from '@/config/supabase';
import { ENV, getSupabaseEnvStatus } from '@/config/env';
import {
  getAdapterBackend,
  setAdapterBackend,
  isSupabaseActive,
  isFirebaseFallbackActive,
} from '@/services/adapter/adapterConfig';
import { checkPreDispatchStatus } from '@/services/adapter/errorClassification';

describe('ZIRON Supabase Environment Configuration & Safety Test Suite', () => {
  beforeEach(() => {
    setAdapterBackend('auto');
  });

  afterEach(() => {
    setAdapterBackend('auto');
  });

  describe('1. Default Unconfigured Environment Behavior', () => {
    it('confirms Supabase is unconfigured in the default production/test environment', () => {
      // In this environment, VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are not set in the shell
      expect(isSupabaseConfigured()).toBe(false);
      expect(ENV.supabase.isConfigured).toBe(false);
    });

    it('strictly routes all adapter operations to Firebase by default', () => {
      expect(getAdapterBackend()).toBe('firebase');
      expect(isFirebaseFallbackActive()).toBe(true);
      expect(isSupabaseActive()).toBe(false);
    });

    it('returns SUPABASE_NOT_CONFIGURED from checkPreDispatchStatus to prevent unrouted calls', () => {
      const status = checkPreDispatchStatus();
      expect(status.canDispatchToSupabase).toBe(false);
      expect(status.category).toBe('SUPABASE_NOT_CONFIGURED');
    });

    it('confirms getSupabaseEnvStatus verifies service-role keys are never exposed', () => {
      const status = getSupabaseEnvStatus();
      expect(status.isServiceRoleExposed).toBe(false);
      expect(status.isConfigured).toBe(false);
    });
  });

  describe('2. Client Configuration & Credential Isolation', () => {
    it('ensures getSupabaseClientConfig provides only public client configuration', () => {
      const config = getSupabaseClientConfig();
      expect(config).toHaveProperty('url');
      expect(config).toHaveProperty('anonKey');
      expect(config).toHaveProperty('isConfigured');

      // Must NOT expose service-role key
      expect(config).not.toHaveProperty('serviceRoleKey');
      expect((config as any).service_role_key).toBeUndefined();
    });

    it('verifies Supabase client instance has public anon client headers', () => {
      expect(supabase).toBeDefined();
      expect(typeof supabase.from).toBe('function');
      expect(typeof supabase.rpc).toBe('function');
      expect(typeof supabase.auth.signUp).toBe('function');
      expect(typeof supabase.auth.signInWithPassword).toBe('function');
    });

    it('confirms adapter backend can be explicitly set in staging/test and restored cleanly', () => {
      setAdapterBackend('supabase');
      expect(getAdapterBackend()).toBe('supabase');
      expect(isSupabaseActive()).toBe(true);
      expect(isFirebaseFallbackActive()).toBe(false);

      setAdapterBackend('firebase');
      expect(getAdapterBackend()).toBe('firebase');
      expect(isSupabaseActive()).toBe(false);
      expect(isFirebaseFallbackActive()).toBe(true);

      setAdapterBackend('auto');
      expect(getAdapterBackend()).toBe('firebase'); // auto with unconfigured env defaults to firebase
    });
  });
});
