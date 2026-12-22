/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * Supabase User Profile & Authentication Service
 * 
 * Provides server-authoritative Supabase Auth & public.users profile primitives.
 * Strictly maintains Firebase as active production auth until controlled cutover.
 */

import { supabase, isSupabaseConfigured } from '@/config/supabase';
import { isSupabaseActive } from '@/services/adapter/adapterConfig';
import { UserProfile, CustomerRegistrationPayload, CustomerProfileUpdatePayload } from '@/types/models';
import { AppRole } from '@/types/rbac';

export interface SupabaseSignUpPayload {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  dateOfBirth?: string;
  phone?: string;
  country?: string;
  wilaya?: string;
  city?: string;
  address?: string;
  preferredLanguage?: 'ar' | 'fr' | 'en';
}

export interface SupabaseAuthResult {
  success: boolean;
  userId?: string;
  email?: string;
  session?: {
    accessToken: string;
    refreshToken: string;
  } | null;
  requiresEmailConfirmation?: boolean;
  error?: string;
}

export class SupabaseUserService {
  /**
   * Registers a new account directly in Supabase Auth.
   * Demographic fields are passed in user metadata; public.users is auto-initialized by database trigger.
   */
  public static async signUp(payload: SupabaseSignUpPayload): Promise<SupabaseAuthResult> {
    if (!isSupabaseActive()) {
      return { success: false, error: 'Supabase Auth is not configured in this environment.' };
    }

    const normalizedEmail = payload.email.trim().toLowerCase();
    const fullName = `${payload.firstName.trim()} ${payload.lastName.trim()}`.trim();

    try {
      const { data, error } = await supabase.auth.signUp({
        email: normalizedEmail,
        password: payload.password,
        options: {
          data: {
            first_name: payload.firstName.trim(),
            last_name: payload.lastName.trim(),
            full_name: fullName,
            date_of_birth: payload.dateOfBirth || null,
            phone: payload.phone?.trim() || null,
            country: payload.country?.trim() || 'Algeria',
            wilaya: payload.wilaya?.trim() || null,
            commune: payload.city?.trim() || null,
            city: payload.city?.trim() || null,
            shipping_address: payload.address?.trim() || null,
            address: payload.address?.trim() || null,
            preferred_language: payload.preferredLanguage || 'en',
            roles: ['customer'],
            auth_provider: 'supabase',
          },
        },
      });

      if (error) {
        return { success: false, error: error.message };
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
        requiresEmailConfirmation: !data.session,
      };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Supabase signup failed' };
    }
  }

  /**
   * Authenticates an account directly via Supabase Auth credentials.
   */
  public static async signIn(email: string, pass: string): Promise<SupabaseAuthResult> {
    if (!isSupabaseActive()) {
      return { success: false, error: 'Supabase Auth is not configured in this environment.' };
    }

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password: pass,
      });

      if (error) {
        return { success: false, error: error.message };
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
      return { success: false, error: err?.message || 'Supabase sign-in failed' };
    }
  }

  /**
   * Dispatches email recovery link via Supabase Auth.
   */
  public static async resetPassword(
    email: string,
    redirectTo = 'https://ziron.bio/reset-password'
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseActive()) {
      return { success: false, error: 'Supabase Auth is not configured in this environment.' };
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

  /**
   * Signs out of active Supabase Auth session.
   */
  public static async signOut(): Promise<void> {
    if (isSupabaseActive()) {
      try {
        await supabase.auth.signOut();
      } catch (err) {
        console.warn('Supabase signOut error:', err);
      }
    }
  }

  /**
   * Retrieves profile from public.users with email verification read directly from Supabase Auth.
   */
  public static async getProfile(userId: string): Promise<UserProfile | null> {
    if (!isSupabaseActive()) return null;

    try {
      const { data: row, error } = await supabase
        .from('users')
        .select('*')
        .eq('id', userId)
        .maybeSingle();

      if (error || !row) {
        return null;
      }

      // Read email verification status directly from Supabase Auth session
      const { data: authData } = await supabase.auth.getUser();
      const authUser = authData?.user;
      const isEmailVerified = authUser?.id === userId ? Boolean(authUser.email_confirmed_at) : false;
      const isPhoneVerified = authUser?.id === userId ? Boolean(authUser.phone_confirmed_at) : false;

      const roles: AppRole[] = Array.isArray(row.roles)
        ? row.roles.map((r: string) => r.toUpperCase() as AppRole)
        : ['CUSTOMER'];

      return {
        uid: row.id,
        email: row.email,
        displayName: row.full_name || `${row.first_name || ''} ${row.last_name || ''}`.trim() || row.email.split('@')[0],
        firstName: row.first_name || '',
        lastName: row.last_name || '',
        dateOfBirth: row.date_of_birth || '',
        country: row.country || 'Algeria',
        wilaya: row.wilaya || '',
        city: row.commune || '',
        address: row.shipping_address || '',
        phone: row.phone || '',
        phoneNumber: row.phone || '',
        preferredLanguage: (row.preferred_language as 'ar' | 'fr' | 'en') || 'en',
        locale: row.preferred_language || 'en',
        profilePhotoUrl: null,
        photoURL: '',
        emailVerified: isEmailVerified,
        phoneVerified: isPhoneVerified,
        status: (row.status as any) || 'active',
        roles,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        onboardingCompleted: true,
        communityAccess: Boolean(row.community_access),
        schoolAccess: Boolean(row.school_access),
        qualifyingContainerCount: row.qualifying_container_count || 0,
        xp: row.xp || 0,
        level: row.level || 1,
        currentStreak: row.current_streak || 0,
        longestStreak: row.longest_streak || 0,
        lastActivityDate: row.last_active_date || null,
      };
    } catch (err) {
      console.warn('Supabase getProfile error:', err);
      return null;
    }
  }

  /**
   * Updates permitted demographic fields in public.users.
   * Client-side attempt to modify roles/status will be rejected by database triggers.
   */
  public static async updateSafeProfile(
    userId: string,
    updates: CustomerProfileUpdatePayload
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseActive()) {
      return { success: false, error: 'Supabase is not configured' };
    }

    const payload: Record<string, any> = {};
    if (updates.firstName !== undefined) payload.first_name = updates.firstName.trim();
    if (updates.lastName !== undefined) payload.last_name = updates.lastName.trim();
    if (updates.firstName !== undefined || updates.lastName !== undefined) {
      payload.full_name = `${updates.firstName || ''} ${updates.lastName || ''}`.trim();
    }
    if (updates.dateOfBirth !== undefined) payload.date_of_birth = updates.dateOfBirth;
    if (updates.country !== undefined) payload.country = updates.country.trim();
    if (updates.preferredLanguage !== undefined) payload.preferred_language = updates.preferredLanguage;
    if (updates.phone !== undefined) payload.phone = updates.phone.trim();
    if (updates.wilaya !== undefined) payload.wilaya = updates.wilaya.trim();
    if (updates.city !== undefined) payload.commune = updates.city.trim();
    if (updates.address !== undefined) payload.shipping_address = updates.address.trim();

    try {
      const { error } = await supabase
        .from('users')
        .update(payload)
        .eq('id', userId);

      if (error) {
        return { success: false, error: error.message };
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Update profile failed' };
    }
  }
}
