import { db, functionsInstance } from '@/config/firebase';
import {
  collection,
  getDocs,
  query,
  where,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { UserProfile } from '@/types/models';
import {
  EntitlementRecord,
  EntitlementType,
  ActivationRecord,
} from '@/types/entitlements';

const ENTITLEMENTS_COLLECTION = 'entitlements';
const ACTIVATIONS_COLLECTION = 'activations';

import { ActivationAdapter } from '@/services/adapter/activationAdapter';
import { EntitlementAdapter } from '@/services/adapter/entitlementAdapter';

/**
 * Lists all verified entitlements for a given user via EntitlementAdapter (Supabase RPC with Firestore fallback).
 */
export async function getUserEntitlements(userId: string): Promise<EntitlementRecord[]> {
  return EntitlementAdapter.getUserEntitlements(userId);
}

/**
 * Lists all verified product container activations for a given user.
 * Queries the authoritative `activations` collection.
 */
export async function getUserActivations(userId: string): Promise<ActivationRecord[]> {
  try {
    const q = query(
      collection(db, ACTIVATIONS_COLLECTION),
      where('userId', '==', userId)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<ActivationRecord, 'id'>),
    }));
  } catch (error) {
    console.warn(`Could not load activations for user ${userId}:`, error);
    return [];
  }
}

/**
 * Checks whether user has an active entitlement for a specific domain.
 * Evaluates the authoritative `entitlements` collection.
 */
export async function hasActiveEntitlement(
  userId: string,
  type: EntitlementType
): Promise<boolean> {
  return EntitlementAdapter.hasActiveEntitlement(userId, type);
}

/**
 * Activates a serialized product container code for an authenticated subject.
 * AUTHORITATIVE ARCHITECTURE:
 * Routes through ActivationAdapter (Supabase RPC with Firebase Cloud Function fallback).
 */
export async function activateProductCode(
  rawCode: string,
  actor: UserProfile
): Promise<{ activation: ActivationRecord; entitlements: EntitlementRecord[] }> {
  return ActivationAdapter.activateProductCode(rawCode, actor);
}

/**
 * Administrative manual grant of entitlement (e.g. for clinical trials or VIP subjects).
 * Delegates to the authoritative Cloud Function `grantEntitlement`.
 */
export async function adminGrantEntitlement(
  userId: string,
  entType: EntitlementType,
  actor: UserProfile
): Promise<EntitlementRecord> {
  if (!actor || !actor.uid) {
    throw new Error('Authentication required.');
  }

  const grantCallable = httpsCallable<
    { targetUserId: string; entitlementType: EntitlementType },
    { success: boolean; entitlementId: string }
  >(functionsInstance, 'grantEntitlement');

  try {
    const response = await grantCallable({
      targetUserId: userId,
      entitlementType: entType,
    });

    return {
      id: response.data.entitlementId,
      userId,
      entitlementType: entType,
      sourceProductSku: 'MANUAL_OVERRIDE',
      sourceCode: 'STAFF_GRANT',
      activationId: 'STAFF_ACTION',
      status: 'ACTIVE',
      grantedAt: new Date().toISOString(),
      expiresAt: null,
      grantedBy: `STAFF_${actor.uid}`,
    };
  } catch (err: unknown) {
    const error = err as { message?: string };
    throw new Error(error.message || 'Failed to grant entitlement.');
  }
}
