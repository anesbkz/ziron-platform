/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 3: Auth Foundation & Bridge Types
 */

import { UserProfile } from '@/types/models';
import { AppRole, AppPermission } from '@/types/rbac';

export type AuthProviderType = 'firebase' | 'supabase' | 'bridge';

export interface BridgeUser {
  id: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  provider: AuthProviderType;
  firebaseUid?: string;
  supabaseId?: string;
  roles: AppRole[];
  permissions: Set<AppPermission>;
}

export interface JitSyncResult {
  success: boolean;
  action: 'existing' | 'linked' | 'created' | 'skipped' | 'failed';
  userId?: string;
  firebaseUid: string;
  message?: string;
  error?: string;
}

export interface PasswordResetOptions {
  preferProvider?: 'firebase' | 'supabase' | 'both';
  redirectTo?: string;
}

export interface PasswordResetResult {
  success: boolean;
  firebaseSent: boolean;
  supabaseSent: boolean;
  errors?: string[];
}

export interface OtpVerificationOptions {
  email: string;
  token: string;
  type?: 'email' | 'recovery' | 'magiclink' | 'invite' | 'signup';
}

export interface OtpVerificationResult {
  success: boolean;
  user?: {
    id: string;
    email?: string;
  } | null;
  session?: {
    accessToken: string;
    refreshToken: string;
  } | null;
  error?: string;
}

export interface AuthBridgeStatus {
  firebaseActive: boolean;
  supabaseConfigured: boolean;
  supabaseUrl: string;
  bridgeEnabled: boolean;
  migrationStrategy: 'JIT_PASSWORD_RESET_OTP';
}
