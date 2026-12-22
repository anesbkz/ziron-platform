/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 5: Entitlement Service Adapter
 *
 * Adapts user entitlement queries between Supabase server-side RPC (get_my_entitlements)
 * and Firestore entitlements collection fallback.
 */

import { db } from '@/config/firebase';
import { collection, getDocs, query, where } from 'firebase/firestore';
import {
  EntitlementRecord,
  EntitlementType,
} from '@/types/entitlements';
import {
  SupabaseCommerceService,
  UserEntitlementRecord,
} from '@/services/commerce/supabaseCommerceService';
import { isSupabaseActive } from './adapterConfig';

const ENTITLEMENTS_COLLECTION = 'entitlements';

export class EntitlementAdapter {
  /**
   * Retrieves active entitlements for the user with Supabase RPC and Firestore fallback.
   */
  public static async getUserEntitlements(userId: string): Promise<EntitlementRecord[]> {
    if (!userId) return [];

    if (isSupabaseActive()) {
      try {
        const records: UserEntitlementRecord[] = await SupabaseCommerceService.getMyEntitlements();
        if (records && records.length > 0) {
          return records.map((r, idx) => ({
            id: `ent-${userId}-${r.entitlement_type}-${idx}`,
            userId,
            entitlementType: r.entitlement_type as EntitlementType,
            sourceProductSku: 'VERIFIED_CONTAINER',
            sourceCode: '',
            activationId: '',
            status: (r.is_active ? 'ACTIVE' : 'EXPIRED') as 'ACTIVE' | 'EXPIRED',
            grantedAt: new Date().toISOString(),
            expiresAt: r.expires_at || null,
            grantedBy: r.source || 'PRODUCT_ACTIVATION',
          }));
        }
      } catch (err) {
        console.warn('Supabase getMyEntitlements failed, falling back to Firestore:', err);
      }
    }

    // Production Fallback: Firestore
    try {
      const q = query(
        collection(db, ENTITLEMENTS_COLLECTION),
        where('userId', '==', userId)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<EntitlementRecord, 'id'>),
      }));
    } catch (error) {
      console.warn(`Could not load entitlements from Firestore for user ${userId}:`, error);
      return [];
    }
  }

  /**
   * Checks whether user has an active entitlement for a domain.
   */
  public static async hasActiveEntitlement(
    userId: string,
    type: EntitlementType
  ): Promise<boolean> {
    const ents = await EntitlementAdapter.getUserEntitlements(userId);
    return ents.some((e) => e.entitlementType === type && e.status === 'ACTIVE');
  }
}
