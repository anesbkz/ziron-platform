/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 3: Auth Foundation & Bridge Service
 *
 * Implements JIT identity linking, password reset bridge, and OTP verification
 * between Firebase Auth (current production provider) and Supabase Auth (target provider).
 * Strict adherence to approved Phase 1 specification:
 * - Does not export Firebase password hashes.
 * - Does not break or bypass existing Firebase Auth.
 * - Bridges identities gracefully and safely.
 */

import { sendPasswordResetEmail } from 'firebase/auth';
import { auth as firebaseAuth } from '@/config/firebase';
import { supabase, isSupabaseConfigured, getSupabaseClientConfig } from '@/config/supabase';
import { UserProfile } from '@/types/models';
import { AppRole } from '@/types/rbac';
import { isSupabaseActive } from '@/services/adapter/adapterConfig';
import {
  AuthBridgeStatus,
  JitSyncResult,
  PasswordResetOptions,
  PasswordResetResult,
  OtpVerificationOptions,
  OtpVerificationResult,
} from './authBridgeTypes';

export class AuthBridgeService {
  /**
   * Returns current status and capability of the Auth Bridge
   */
  public static getStatus(): AuthBridgeStatus {
    const config = getSupabaseClientConfig();
    const isSupabase = isSupabaseActive();
    return {
      firebaseActive: !isSupabase,
      supabaseConfigured: config.isConfigured || isSupabase,
      supabaseUrl: config.url,
      bridgeEnabled: true,
      migrationStrategy: 'JIT_PASSWORD_RESET_OTP',
    };
  }

  /**
   * JIT (Just-In-Time) Synchronization:
   * Called upon successful Firebase Auth sign-in to link or record identity in Supabase.
   * Client-side execution of jit_link_firebase_identity is revoked for security.
   * Identity linking without cryptographic proof is blocked from the client.
   * Identity reconciliation is deferred to trusted server-side execution.
   */
  public static async syncFirebaseUserToSupabase(
    user: { uid: string; email?: string | null; displayName?: string | null },
    _profile?: UserProfile | null
  ): Promise<JitSyncResult> {
    if (!user || !user.uid) {
      return {
        success: false,
        action: 'failed',
        firebaseUid: '',
        error: 'Invalid user: uid required',
      };
    }

    // Client-side identity linking is blocked to prevent unverified identity claims.
    // The JIT bridge primitive is reserved for trusted server-side execution after cryptographic verification.
    return {
      success: true,
      action: 'skipped',
      firebaseUid: user.uid,
      message: 'Client-side identity linking blocked for security; reserved for trusted backend verification.',
    };
  }

  /**
   * Password Reset Bridge:
   * Dispatches reset via Firebase (current production) and/or Supabase Auth.
   */
  public static async requestPasswordReset(
    email: string,
    options: PasswordResetOptions = {}
  ): Promise<PasswordResetResult> {
    const prefer = options.preferProvider || 'firebase';
    const errors: string[] = [];
    let firebaseSent = false;
    let supabaseSent = false;

    const normalizedEmail = email.trim().toLowerCase();

    // 1. Firebase Password Reset
    if (prefer === 'firebase' || prefer === 'both') {
      try {
        await sendPasswordResetEmail(firebaseAuth, normalizedEmail);
        firebaseSent = true;
      } catch (err: any) {
        errors.push(`Firebase reset error: ${err?.message || 'Failed'}`);
      }
    }

    // 2. Supabase Password Reset (Target Provider Bridge)
    if (prefer === 'supabase' || prefer === 'both') {
      if (isSupabaseConfigured()) {
        try {
          const redirectTo = options.redirectTo || 'https://ziron.bio/reset-password';
          const { error } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
            redirectTo,
          });
          if (error) {
            errors.push(`Supabase reset error: ${error.message}`);
          } else {
            supabaseSent = true;
          }
        } catch (err: any) {
          errors.push(`Supabase reset exception: ${err?.message || 'Failed'}`);
        }
      }
    }

    return {
      success: firebaseSent || supabaseSent,
      firebaseSent,
      supabaseSent,
      errors: errors.length > 0 ? errors : undefined,
    };
  }

  /**
   * OTP / Magic Link Verification Bridge:
   * Allows customer credential verification directly through Supabase Auth.
   */
  public static async verifySupabaseOtp(
    options: OtpVerificationOptions
  ): Promise<OtpVerificationResult> {
    if (!isSupabaseConfigured()) {
      return {
        success: false,
        error: 'Supabase Auth is not configured in this environment.',
      };
    }

    try {
      const type = (options.type || 'email') as any;
      const { data, error } = await supabase.auth.verifyOtp({
        email: options.email.trim().toLowerCase(),
        token: options.token.trim(),
        type,
      });

      if (error) {
        return {
          success: false,
          error: error.message,
        };
      }

      return {
        success: true,
        user: data?.user ? { id: data.user.id, email: data.user.email } : null,
        session: data?.session
          ? {
              accessToken: data.session.access_token,
              refreshToken: data.session.refresh_token,
            }
          : null,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'OTP verification failed',
      };
    }
  }

  /**
   * Map Supabase Auth User to canonical application UserProfile representation
   */
  public static mapSupabaseUserToProfile(supabaseUser: any): Partial<UserProfile> {
    if (!supabaseUser) return {};

    const meta = supabaseUser.user_metadata || {};
    const roles: AppRole[] = Array.isArray(meta.roles) ? meta.roles : ['CUSTOMER'];

    return {
      uid: supabaseUser.id,
      email: supabaseUser.email || '',
      displayName: meta.full_name || meta.name || supabaseUser.email?.split('@')[0] || 'Subject',
      status: 'active',
      roles,
      createdAt: supabaseUser.created_at || new Date().toISOString(),
      updatedAt: supabaseUser.updated_at || new Date().toISOString(),
      emailVerified: Boolean(supabaseUser.email_confirmed_at),
      phoneVerified: Boolean(supabaseUser.phone_confirmed_at),
      xp: typeof meta.xp === 'number' ? meta.xp : 0,
      level: typeof meta.level === 'number' ? meta.level : 1,
      communityAccess: Boolean(meta.community_access),
      schoolAccess: Boolean(meta.school_access),
    };
  }

  /**
   * Sign out of Supabase Auth session safely
   */
  public static async signOutSupabase(): Promise<void> {
    if (isSupabaseConfigured()) {
      try {
        await supabase.auth.signOut();
      } catch (err) {
        console.warn('[AuthBridge] Error signing out of Supabase:', err);
      }
    }
  }
}
