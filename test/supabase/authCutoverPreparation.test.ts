import { describe, it, expect, vi } from 'vitest';
import {
  AuthCutoverPreparation,
  PreStagedSignUpPayload,
} from '@/services/auth';

describe('ZIRON Supabase Auth Migration — Preparation & Account Safety Test Suite', () => {
  describe('1. Production Auth Mode Invariance', () => {
    it('strictly maintains FIREBASE_PRIMARY as the active production authentication mode', () => {
      const mode = AuthCutoverPreparation.getActiveAuthMode();
      expect(mode).toBe('FIREBASE_PRIMARY');
      expect(AuthCutoverPreparation.isCutoverActive()).toBe(false);
    });

    it('generates an audit readiness report confirming all safety guarantees are in place', () => {
      const report = AuthCutoverPreparation.getReadinessReport();
      expect(report.currentMode).toBe('FIREBASE_PRIMARY');
      expect(report.passwordsNeverCopied).toBe(true);
      expect(report.silentEmailMergeBlocked).toBe(true);
      expect(report.legacyAccountRecoveryGuaranteed).toBe(true);
      expect(report.staffAutomatedLinkingBlocked).toBe(true);
    });
  });

  describe('2. Account Transition & Anti-Lockout Strategy', () => {
    it('always routes to DIRECT_FIREBASE_LOGIN when cutover is not active', () => {
      // Regardless of account flags, pre-cutover behavior must remain strictly Firebase
      const strategy1 = AuthCutoverPreparation.determineTransitionStrategy({
        hasSupabaseCredential: true,
        hasFirebaseAccount: true,
      });
      const strategy2 = AuthCutoverPreparation.determineTransitionStrategy({
        hasSupabaseCredential: false,
        hasFirebaseAccount: true,
      });

      expect(strategy1).toBe('DIRECT_FIREBASE_LOGIN');
      expect(strategy2).toBe('DIRECT_FIREBASE_LOGIN');
    });

    it('guarantees PASSWORD_RESET_RECOVERY for legacy Firebase users transitioning post-cutover', () => {
      // Mock cutover active
      vi.spyOn(AuthCutoverPreparation, 'isCutoverActive').mockReturnValue(true);

      const strategyLegacy = AuthCutoverPreparation.determineTransitionStrategy({
        hasSupabaseCredential: false,
        hasFirebaseAccount: true,
      });

      // Legacy account must NOT be locked out: routed to password reset recovery
      expect(strategyLegacy).toBe('PASSWORD_RESET_RECOVERY');

      // Native Supabase account routes to direct login
      const strategyNative = AuthCutoverPreparation.determineTransitionStrategy({
        hasSupabaseCredential: true,
        hasFirebaseAccount: false,
      });
      expect(strategyNative).toBe('DIRECT_SUPABASE_LOGIN');

      vi.restoreAllMocks();
    });
  });

  describe('3. Anti-Takeover & Identity Link Safeguards', () => {
    it('strictly rejects unauthenticated or email-only identity merging', () => {
      const result = AuthCutoverPreparation.validateIdentityLinkPreconditions({
        firebaseUid: 'fb_user_123',
        email: 'user@ziron.bio',
        targetSupabaseId: '00000000-0000-4000-a000-000000000001',
        hasCryptographicProof: false, // Attempting email-only link!
      });

      expect(result.allowed).toBe(false);
      expect(result.rejectionReason).toMatch(/Cryptographic proof.*Email-only identity merging is strictly prohibited/i);
    });

    it('strictly blocks automated linking of staff and administrator accounts', () => {
      // Admin account
      const adminResult = AuthCutoverPreparation.validateIdentityLinkPreconditions({
        firebaseUid: 'fb_admin_999',
        email: 'admin@ziron.bio',
        targetSupabaseId: '00000000-0000-4000-a000-000000000099',
        roles: ['admin'],
        hasCryptographicProof: true,
      });
      expect(adminResult.allowed).toBe(false);
      expect(adminResult.rejectionReason).toMatch(/Staff and administrative accounts cannot be linked/i);

      // Super Admin account
      const superAdminResult = AuthCutoverPreparation.validateIdentityLinkPreconditions({
        firebaseUid: 'fb_super_001',
        email: 'super@ziron.bio',
        targetSupabaseId: '00000000-0000-4000-a000-000000000001',
        roles: ['SUPER_ADMIN'],
        hasCryptographicProof: true,
      });
      expect(superAdminResult.allowed).toBe(false);
      expect(superAdminResult.rejectionReason).toMatch(/Staff and administrative accounts cannot be linked/i);

      // Moderator account
      const modResult = AuthCutoverPreparation.validateIdentityLinkPreconditions({
        firebaseUid: 'fb_mod_002',
        email: 'mod@ziron.bio',
        targetSupabaseId: '00000000-0000-4000-a000-000000000002',
        roles: ['MODERATOR'],
        hasCryptographicProof: true,
      });
      expect(modResult.allowed).toBe(false);
    });

    it('permits linking for non-privileged customer accounts with verified cryptographic proof', () => {
      const customerResult = AuthCutoverPreparation.validateIdentityLinkPreconditions({
        firebaseUid: 'fb_cust_456',
        email: 'patient@ziron.bio',
        targetSupabaseId: '00000000-0000-4000-a000-000000000005',
        roles: ['customer'],
        hasCryptographicProof: true,
      });

      expect(customerResult.allowed).toBe(true);
      expect(customerResult.rejectionReason).toBeUndefined();
    });

    it('rejects empty or whitespace identifiers', () => {
      expect(
        AuthCutoverPreparation.validateIdentityLinkPreconditions({
          firebaseUid: '',
          email: 'user@ziron.bio',
          targetSupabaseId: '00000000-0000-4000-a000-000000000001',
          hasCryptographicProof: true,
        }).allowed
      ).toBe(false);

      expect(
        AuthCutoverPreparation.validateIdentityLinkPreconditions({
          firebaseUid: 'fb_uid_1',
          email: '',
          targetSupabaseId: '00000000-0000-4000-a000-000000000001',
          hasCryptographicProof: true,
        }).allowed
      ).toBe(false);
    });
  });

  describe('4. Pre-staged Supabase Sign-Up & Sign-In Primitives', () => {
    it('safely handles unconfigured Supabase environment without throwing or mutating state', async () => {
      const payload: PreStagedSignUpPayload = {
        email: 'newuser@ziron.bio',
        password: 'ValidPassword123!',
        fullName: 'New Subject',
      };

      const signUpRes = await AuthCutoverPreparation.preStagedSupabaseSignUp(payload);
      // In this environment, VITE_SUPABASE_URL and KEY are not provisioned
      expect(signUpRes.success).toBe(false);
      expect(signUpRes.error).toContain('not configured');

      const signInRes = await AuthCutoverPreparation.preStagedSupabaseSignIn(
        'newuser@ziron.bio',
        'ValidPassword123!'
      );
      expect(signInRes.success).toBe(false);
      expect(signInRes.error).toContain('not configured');

      const resetRes = await AuthCutoverPreparation.requestSupabasePasswordReset(
        'newuser@ziron.bio'
      );
      expect(resetRes.success).toBe(false);
      expect(resetRes.error).toContain('not configured');
    });
  });
});
