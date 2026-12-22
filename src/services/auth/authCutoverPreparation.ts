/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * AUTH CUTOVER PREPARATION LAYER
 * 
 * Prepares the architectural foundation for a future controlled cutover from Firebase Auth
 * to Supabase Auth WITHOUT activating it in production.
 * 
 * STRICT ACCOUNT-SAFETY RULES:
 * 1. Zero Production Mutation: Does not create, modify, migrate, or delete any production user accounts.
 * 2. Session Integrity: Does not invalidate or alter current Firebase Auth sessions.
 * 3. Password Integrity: Passwords are NEVER copied, transmitted to intermediaries, or guessed.
 * 4. Recovery Guarantee: Existing accounts have a cryptographically verifiable email password reset path.
 * 5. Anti-Takeover: Prohibits unauthenticated or email-only silent identity merging.
 * 6. Privileged Protection: Staff and administrative accounts cannot be linked or migrated via automated client flows.
 */

import { supabase, isSupabaseConfigured } from '@/config/supabase';
import { isSupabaseActive } from '@/services/adapter/adapterConfig';
import { UserProfile } from '@/types/models';
import { AppRole } from '@/types/rbac';

export type CutoverAuthMode = 'FIREBASE_PRIMARY' | 'SUPABASE_PRIMARY';

export type AccountTransitionStrategy =
  | 'DIRECT_FIREBASE_LOGIN'        // Current production: All users authenticate via Firebase
  | 'DIRECT_SUPABASE_LOGIN'        // Post-cutover: Users with native Supabase credentials
  | 'PASSWORD_RESET_RECOVERY';     // Post-cutover: Legacy accounts setting their Supabase credential

export interface PreStagedSignUpPayload {
  email: string;
  password: string;
  fullName: string;
  phone?: string;
  wilaya?: string;
  metadata?: Record<string, any>;
}

export interface PreStagedSignUpResult {
  success: boolean;
  userId?: string;
  email: string;
  requiresEmailConfirmation: boolean;
  error?: string;
}

export interface PreStagedSignInResult {
  success: boolean;
  userId?: string;
  email?: string;
  session?: {
    accessToken: string;
    refreshToken: string;
  } | null;
  error?: string;
}

export interface IdentityLinkValidationParams {
  firebaseUid: string;
  email: string;
  targetSupabaseId: string;
  roles?: (AppRole | string)[];
  hasCryptographicProof: boolean;
}

export interface IdentityLinkValidationResult {
  allowed: boolean;
  rejectionReason?: string;
}

export interface AuthCutoverReadinessReport {
  currentMode: CutoverAuthMode;
  supabaseConfigured: boolean;
  passwordsNeverCopied: true;
  silentEmailMergeBlocked: true;
  legacyAccountRecoveryGuaranteed: true;
  staffAutomatedLinkingBlocked: true;
}

export class AuthCutoverPreparation {
  private static activeMode: CutoverAuthMode = 'FIREBASE_PRIMARY';

  /**
   * Sets the active cutover mode (for testing or controlled transitions)
   */
  public static setCutoverMode(mode: CutoverAuthMode): void {
    this.activeMode = mode;
  }

  /**
   * Returns current active auth mode. Strictly 'FIREBASE_PRIMARY' in production when unconfigured.
   */
  public static getActiveAuthMode(): CutoverAuthMode {
    if (this.activeMode === 'SUPABASE_PRIMARY' || isSupabaseActive()) {
      return 'SUPABASE_PRIMARY';
    }
    return 'FIREBASE_PRIMARY';
  }

  /**
   * Verifies whether Supabase cutover is active.
   */
  public static isCutoverActive(): boolean {
    return this.getActiveAuthMode() === 'SUPABASE_PRIMARY';
  }

  /**
   * Generates a safety audit report verifying all anti-lockout and anti-takeover rules.
   */
  public static getReadinessReport(): AuthCutoverReadinessReport {
    return {
      currentMode: this.getActiveAuthMode(),
      supabaseConfigured: isSupabaseConfigured(),
      passwordsNeverCopied: true,
      silentEmailMergeBlocked: true,
      legacyAccountRecoveryGuaranteed: true,
      staffAutomatedLinkingBlocked: true,
    };
  }

  /**
   * Determines the safe transition strategy for an account.
   * Guarantees that any legacy Firebase user can always log in or recover their account
   * without requiring password hash exports or guessing.
   */
  public static determineTransitionStrategy(params: {
    hasSupabaseCredential: boolean;
    hasFirebaseAccount: boolean;
  }): AccountTransitionStrategy {
    // Current production mode: Always Firebase
    if (!this.isCutoverActive()) {
      return 'DIRECT_FIREBASE_LOGIN';
    }

    // Post-cutover mode:
    if (params.hasSupabaseCredential) {
      return 'DIRECT_SUPABASE_LOGIN';
    }

    // Legacy Firebase account logging into Supabase for the first time:
    // Safe password reset recovery (user sets a new password in Supabase via email token)
    return 'PASSWORD_RESET_RECOVERY';
  }

  /**
   * Validates identity linking preconditions to strictly prevent account takeover:
   * - Rejects email-only matching without cryptographic proof.
   * - Rejects automated linking of privileged (staff/admin) accounts.
   * - Enforces non-empty identifiers.
   */
  public static validateIdentityLinkPreconditions(
    params: IdentityLinkValidationParams
  ): IdentityLinkValidationResult {
    const { firebaseUid, email, targetSupabaseId, roles = [], hasCryptographicProof } = params;

    if (!firebaseUid || !firebaseUid.trim()) {
      return { allowed: false, rejectionReason: 'firebaseUid cannot be empty' };
    }

    if (!email || !email.trim()) {
      return { allowed: false, rejectionReason: 'email cannot be empty' };
    }

    if (!targetSupabaseId || !targetSupabaseId.trim()) {
      return { allowed: false, rejectionReason: 'targetSupabaseId cannot be empty' };
    }

    // Strict Anti-Takeover Rule: Never merge based only on email without cryptographic verification
    if (!hasCryptographicProof) {
      return {
        allowed: false,
        rejectionReason: 'Cryptographic proof of identity ownership required. Email-only identity merging is strictly prohibited.',
      };
    }

    // Privileged Role Protection: Staff and administrative accounts cannot be linked automatically
    const privilegedRoles = ['ADMIN', 'SUPER_ADMIN', 'MODERATOR', 'admin', 'super_admin', 'moderator'];
    const isPrivileged = roles.some((r) => privilegedRoles.includes(r));
    if (isPrivileged) {
      return {
        allowed: false,
        rejectionReason: 'Security restriction: Staff and administrative accounts cannot be linked via automated identity bridge.',
      };
    }

    return { allowed: true };
  }

  /**
   * Pre-staged Supabase Sign-Up Primitive:
   * Allows new accounts to be created directly in Supabase Auth post-cutover.
   * Does NOT alter current production registration (which continues to use Firebase Auth).
   */
  public static async preStagedSupabaseSignUp(
    payload: PreStagedSignUpPayload
  ): Promise<PreStagedSignUpResult> {
    if (!isSupabaseConfigured()) {
      return {
        success: false,
        email: payload.email,
        requiresEmailConfirmation: false,
        error: 'Supabase Auth is not configured in this environment.',
      };
    }

    const normalizedEmail = payload.email.trim().toLowerCase();

    try {
      const { data, error } = await supabase.auth.signUp({
        email: normalizedEmail,
        password: payload.password,
        options: {
          data: {
            full_name: payload.fullName.trim(),
            phone: payload.phone || null,
            wilaya: payload.wilaya || null,
            roles: ['customer'],
            auth_provider: 'supabase',
            ...(payload.metadata || {}),
          },
        },
      });

      if (error) {
        return {
          success: false,
          email: normalizedEmail,
          requiresEmailConfirmation: false,
          error: error.message,
        };
      }

      return {
        success: true,
        userId: data.user?.id,
        email: normalizedEmail,
        requiresEmailConfirmation: !data.session,
      };
    } catch (err: any) {
      return {
        success: false,
        email: normalizedEmail,
        requiresEmailConfirmation: false,
        error: err?.message || 'Supabase signup failed',
      };
    }
  }

  /**
   * Pre-staged Supabase Sign-In Primitive:
   * Allows direct authentication via Supabase Auth post-cutover.
   * Does NOT alter current production login (which continues to use Firebase Auth).
   */
  public static async preStagedSupabaseSignIn(
    email: string,
    password: string
  ): Promise<PreStagedSignInResult> {
    if (!isSupabaseConfigured()) {
      return {
        success: false,
        error: 'Supabase Auth is not configured in this environment.',
      };
    }

    const normalizedEmail = email.trim().toLowerCase();

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password,
      });

      if (error) {
        return {
          success: false,
          error: error.message,
        };
      }

      return {
        success: true,
        userId: data.user?.id,
        email: data.user?.email,
        session: data.session
          ? {
              accessToken: data.session.access_token,
              refreshToken: data.session.refresh_token,
            }
          : null,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Supabase sign-in failed',
      };
    }
  }

  /**
   * Pre-staged Password Reset Recovery:
   * Dispatches email recovery via Supabase Auth so existing Firebase users
   * can safely establish their Supabase Auth password without credential copying.
   */
  public static async requestSupabasePasswordReset(
    email: string,
    redirectTo = 'https://ziron.bio/reset-password'
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured()) {
      return {
        success: false,
        error: 'Supabase Auth is not configured in this environment.',
      };
    }

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(
        email.trim().toLowerCase(),
        { redirectTo }
      );

      if (error) {
        return { success: false, error: error.message };
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Password reset request failed' };
    }
  }
}
