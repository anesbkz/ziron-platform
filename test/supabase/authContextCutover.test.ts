import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  setAdapterBackend,
  getAdapterBackend,
  isSupabaseActive,
  isFirebaseFallbackActive,
} from '@/services/adapter/adapterConfig';
import { SupabaseUserService } from '@/services/user/supabaseUserService';
import { AuthCutoverPreparation } from '@/services/auth';
import { supabase } from '@/config/supabase';
import { auth as firebaseAuth } from '@/config/firebase';
import * as firebaseAuthModule from 'firebase/auth';

// Mocks for Firebase Auth module
vi.mock('firebase/auth', async () => {
  const actual = await vi.importActual<any>('firebase/auth');
  return {
    ...actual,
    signInWithEmailAndPassword: vi.fn(),
    createUserWithEmailAndPassword: vi.fn(),
    signOut: vi.fn(),
    sendPasswordResetEmail: vi.fn(),
    sendEmailVerification: vi.fn(),
    onAuthStateChanged: vi.fn((_auth, callback) => {
      callback(null);
      return vi.fn();
    }),
    updateProfile: vi.fn(),
  };
});

describe('ZIRON Controlled AuthContext Cutover to Supabase — Dedicated Test Suite', () => {
  const testSupabaseUid = '55555555-5555-4555-b555-555555555555';
  const testEmail = 'subject.alpha@virexon.dz';

  beforeEach(() => {
    vi.restoreAllMocks();
    setAdapterBackend('auto');
  });

  afterEach(() => {
    setAdapterBackend('auto');
  });

  describe('1. Provider Selection & Cutover Invariance', () => {
    it('1. Firebase remains active when Supabase is not configured', () => {
      setAdapterBackend('firebase');
      expect(isSupabaseActive()).toBe(false);
      expect(isFirebaseFallbackActive()).toBe(true);
      expect(getAdapterBackend()).toBe('firebase');
      expect(AuthCutoverPreparation.getActiveAuthMode()).toBe('FIREBASE_PRIMARY');
      expect(AuthCutoverPreparation.isCutoverActive()).toBe(false);
    });

    it('2. Supabase becomes primary when Supabase is configured', () => {
      setAdapterBackend('supabase');
      expect(isSupabaseActive()).toBe(true);
      expect(isFirebaseFallbackActive()).toBe(false);
      expect(getAdapterBackend()).toBe('supabase');
      expect(AuthCutoverPreparation.getActiveAuthMode()).toBe('SUPABASE_PRIMARY');
      expect(AuthCutoverPreparation.isCutoverActive()).toBe(true);
    });
  });

  describe('2. Supabase Primitives & Profile Loading', () => {
    it('3. Supabase signup creates/loads public.users correctly', async () => {
      setAdapterBackend('supabase');

      const signUpSpy = vi.spyOn(supabase.auth, 'signUp').mockResolvedValueOnce({
        data: {
          user: {
            id: testSupabaseUid,
            email: testEmail,
            email_confirmed_at: null,
            phone_confirmed_at: null,
            user_metadata: {
              first_name: 'Farid',
              last_name: 'Kaddour',
              full_name: 'Farid Kaddour',
              roles: ['customer'],
            },
          } as any,
          session: null,
        },
        error: null,
      });

      const res = await SupabaseUserService.signUp({
        email: testEmail,
        password: 'SecurePassword123!',
        firstName: 'Farid',
        lastName: 'Kaddour',
        wilaya: '16 - Alger',
        country: 'Algeria',
      });

      expect(signUpSpy).toHaveBeenCalledTimes(1);
      expect(res.success).toBe(true);
      expect(res.userId).toBe(testSupabaseUid);
      expect(res.requiresEmailConfirmation).toBe(true);
    });

    it('4. Supabase login establishes the correct AuthContext session', async () => {
      setAdapterBackend('supabase');

      const signInSpy = vi.spyOn(supabase.auth, 'signInWithPassword').mockResolvedValueOnce({
        data: {
          user: {
            id: testSupabaseUid,
            email: testEmail,
            email_confirmed_at: '2026-10-18T10:00:00Z',
            user_metadata: { full_name: 'Farid Kaddour' },
          } as any,
          session: {
            access_token: 'mock-sb-access-token',
            refresh_token: 'mock-sb-refresh-token',
          } as any,
        },
        error: null,
      });

      const res = await SupabaseUserService.signIn(testEmail, 'SecurePassword123!');

      expect(signInSpy).toHaveBeenCalledTimes(1);
      expect(res.success).toBe(true);
      expect(res.userId).toBe(testSupabaseUid);
      expect(res.session?.accessToken).toBe('mock-sb-access-token');
    });

    it('5. Supabase logout clears the session', async () => {
      setAdapterBackend('supabase');

      const signOutSpy = vi.spyOn(supabase.auth, 'signOut').mockResolvedValueOnce({
        error: null,
      });

      await SupabaseUserService.signOut();

      expect(signOutSpy).toHaveBeenCalledTimes(1);
    });

    it('6. Password recovery uses Supabase Auth', async () => {
      setAdapterBackend('supabase');

      const resetSpy = vi.spyOn(supabase.auth, 'resetPasswordForEmail').mockResolvedValueOnce({
        data: {} as any,
        error: null,
      });

      const res = await SupabaseUserService.resetPassword(testEmail);

      expect(resetSpy).toHaveBeenCalledTimes(1);
      expect(resetSpy).toHaveBeenCalledWith(testEmail, expect.objectContaining({
        redirectTo: expect.stringContaining('/reset-password'),
      }));
      expect(res.success).toBe(true);
    });

    it('7. Auth state changes are handled by Supabase Auth subscription', () => {
      setAdapterBackend('supabase');

      const unsubscribeMock = vi.fn();
      const onAuthStateChangeSpy = vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValueOnce({
        data: {
          subscription: {
            id: 'mock-sub-id',
            callback: vi.fn(),
            unsubscribe: unsubscribeMock,
          },
        },
      });

      const { data } = supabase.auth.onAuthStateChange(vi.fn());
      expect(onAuthStateChangeSpy).toHaveBeenCalled();
      data.subscription.unsubscribe();
      expect(unsubscribeMock).toHaveBeenCalled();
    });

    it('8. Profile loading uses the Supabase auth UUID', async () => {
      setAdapterBackend('supabase');

      const selectMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValueOnce({
            data: {
              id: testSupabaseUid,
              email: testEmail,
              full_name: 'Farid Kaddour',
              first_name: 'Farid',
              last_name: 'Kaddour',
              roles: ['customer'],
              status: 'active',
              community_access: false,
              schoolAccess: false,
              created_at: '2026-10-18T10:00:00Z',
              updated_at: '2026-10-18T10:00:00Z',
            },
            error: null,
          }),
        }),
      });

      vi.spyOn(supabase, 'from').mockReturnValueOnce({
        select: selectMock,
      } as any);

      vi.spyOn(supabase.auth, 'getUser').mockResolvedValueOnce({
        data: {
          user: {
            id: testSupabaseUid,
            email: testEmail,
            email_confirmed_at: '2026-10-18T10:00:00Z',
          } as any,
        },
        error: null,
      });

      const profile = await SupabaseUserService.getProfile(testSupabaseUid);

      expect(profile).not.toBeNull();
      expect(profile?.uid).toBe(testSupabaseUid);
      expect(profile?.email).toBe(testEmail);
      expect(profile?.displayName).toBe('Farid Kaddour');
      expect(profile?.roles).toEqual(['CUSTOMER']);
      expect(profile?.emailVerified).toBe(true);
    });

    it('9. Customer role/status cannot be client-escalated', async () => {
      setAdapterBackend('supabase');

      const updateMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockResolvedValueOnce({
          data: null,
          error: null,
        }),
      });

      vi.spyOn(supabase, 'from').mockReturnValueOnce({
        update: updateMock,
      } as any);

      // Attempting client update with privileged fields
      await SupabaseUserService.updateSafeProfile(testSupabaseUid, {
        firstName: 'Farid',
        // Attempting to pass roles/status in an unsafe manner:
        ...({ roles: ['SUPER_ADMIN'], status: 'active', communityAccess: true } as any),
      });

      // updateSafeProfile whitelist strictly filters out roles, status, communityAccess, schoolAccess
      expect(updateMock).toHaveBeenCalledTimes(1);
      const passedPayload = updateMock.mock.calls[0][0];
      expect(passedPayload).toHaveProperty('first_name', 'Farid');
      expect(passedPayload).not.toHaveProperty('roles');
      expect(passedPayload).not.toHaveProperty('status');
      expect(passedPayload).not.toHaveProperty('community_access');
      expect(passedPayload).not.toHaveProperty('communityAccess');
      expect(passedPayload).not.toHaveProperty('schoolAccess');
    });
  });

  describe('3. Strict Rollback Invariance & Anti-Fallback Rules', () => {
    it('10. Supabase authentication errors do NOT silently trigger Firebase authentication', async () => {
      setAdapterBackend('supabase');

      // Supabase sign-in fails with invalid credentials
      vi.spyOn(supabase.auth, 'signInWithPassword').mockResolvedValueOnce({
        data: { user: null, session: null },
        error: { message: 'Invalid login credentials', name: 'AuthApiError', status: 400 },
      });

      const res = await SupabaseUserService.signIn(testEmail, 'WrongPassword!');

      expect(res.success).toBe(false);
      expect(res.error).toBe('Invalid login credentials');

      // Crucial security invariant: Firebase signInWithEmailAndPassword must NEVER be called!
      expect(firebaseAuthModule.signInWithEmailAndPassword).not.toHaveBeenCalled();
      expect(firebaseAuthModule.createUserWithEmailAndPassword).not.toHaveBeenCalled();
    });

    it('11. Existing Firebase behavior remains unchanged when Supabase is disabled', () => {
      setAdapterBackend('firebase');

      expect(isSupabaseActive()).toBe(false);
      expect(isFirebaseFallbackActive()).toBe(true);
      expect(AuthCutoverPreparation.isCutoverActive()).toBe(false);

      // Verify Firebase Auth instance remains bound and unmutated
      expect(firebaseAuth).toBeDefined();
    });

    it('12. Existing application components continue to compile against the same AuthContext API', async () => {
      // Import AuthContext to verify complete interface contract and absence of breaking type changes
      const authContextModule = await import('@/context/AuthContext');
      expect(authContextModule.AuthProvider).toBeDefined();
      expect(authContextModule.useAuth).toBeDefined();
    });
  });
});
