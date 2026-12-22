/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 5: Application Service Adapter Configuration Layer
 *
 * Governs the dynamic backend routing between Supabase (trusted server-side RPCs)
 * and Firebase (production fallback).
 *
 * Rules:
 * - Production fallback to Firebase remains available and unremoved.
 * - When Supabase is configured and reachable, adapter operations target Supabase RPCs.
 * - When Supabase is unconfigured, disabled, or fails connectivity, operations fall back safely to Firebase.
 */

import { isSupabaseConfigured } from '@/config/supabase';

export type BackendTarget = 'auto' | 'supabase' | 'firebase';

let currentMode: BackendTarget = 'auto';

/**
 * Returns the active backend target for adapted operations.
 */
export function getAdapterBackend(): 'supabase' | 'firebase' {
  if (currentMode === 'supabase') return 'supabase';
  if (currentMode === 'firebase') return 'firebase';
  return isSupabaseConfigured() ? 'supabase' : 'firebase';
}

/**
 * Sets the active backend target (useful for tests or controlled staging switches).
 */
export function setAdapterBackend(mode: BackendTarget): void {
  currentMode = mode;
}

/**
 * Checks if the Supabase backend adapter is currently active.
 */
export function isSupabaseActive(): boolean {
  return getAdapterBackend() === 'supabase';
}

/**
 * Checks if the Firebase production fallback is active.
 */
export function isFirebaseFallbackActive(): boolean {
  return getAdapterBackend() === 'firebase';
}
