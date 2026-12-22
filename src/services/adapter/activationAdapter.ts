/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 5 SECURITY PATCH: Ambiguity-Safe Product Code Activation Adapter
 *
 * Rules:
 * - Pre-dispatch: Firebase fallback is permitted ONLY if Supabase is unconfigured or explicitly disabled.
 * - Post-dispatch: If an error is ambiguous (transport/timeout/AbortError),
 *   DO NOT call Firebase! Reconcile against Supabase:
 *   A. Code is already claimed by current user: return successful/idempotent activation.
 *   B. Code remains unclaimed: return safe retryable activation result.
 *   C. Code is claimed by another user: return already-claimed domain error.
 *   NEVER invoke Firebase automatically after an ambiguous Supabase activation.
 */

import { functionsInstance } from '@/config/firebase';
import { httpsCallable } from 'firebase/functions';
import { UserProfile } from '@/types/models';
import {
  ActivationRecord,
  EntitlementRecord,
  EntitlementType,
} from '@/types/entitlements';
import {
  SupabaseCommerceService,
  ProductCodeActivationResult,
} from '@/services/commerce/supabaseCommerceService';
import {
  checkPreDispatchStatus,
  classifyMutationError,
  AmbiguousMutationError,
} from './errorClassification';

export class ActivationAdapter {
  private static mapActivationResult(
    result: ProductCodeActivationResult,
    cleanCode: string,
    actor: UserProfile
  ): { activation: ActivationRecord; entitlements: EntitlementRecord[] } {
    const grantedEntitlements: EntitlementType[] = [];
    if (result.community_access) grantedEntitlements.push('COMMUNITY_ACCESS');
    if (result.school_access) grantedEntitlements.push('SCHOOL_ACCESS');

    const activationRecord: ActivationRecord = {
      id: result.code_id,
      code: cleanCode,
      userId: actor.uid,
      productSku: 'VERIFIED_CONTAINER',
      activatedAt: new Date().toISOString(),
      entitlementsGranted: grantedEntitlements,
    };

    const entitlementRecords: EntitlementRecord[] = grantedEntitlements.map((type) => ({
      id: `ent-${actor.uid}-${type.toLowerCase()}`,
      userId: actor.uid,
      entitlementType: type,
      sourceProductSku: 'VERIFIED_CONTAINER',
      sourceCode: cleanCode,
      activationId: result.code_id,
      status: 'ACTIVE',
      grantedAt: new Date().toISOString(),
      expiresAt: null,
      grantedBy: 'PRODUCT_ACTIVATION',
    }));

    return {
      activation: activationRecord,
      entitlements: entitlementRecords,
    };
  }

  /**
   * Activates a product container code via Supabase with pre-dispatch fallback to Firebase.
   * Enforces code claim reconciliation on post-dispatch ambiguous outcomes.
   */
  public static async activateProductCode(
    rawCode: string,
    actor: UserProfile
  ): Promise<{ activation: ActivationRecord; entitlements: EntitlementRecord[] }> {
    if (!actor || !actor.uid) {
      throw new Error('Authentication required to activate product code.');
    }

    const cleanCode = (rawCode || '').trim().toUpperCase();
    if (!cleanCode) {
      throw new Error('Please enter a valid product verification code.');
    }

    const preCheck = checkPreDispatchStatus();
    if (!preCheck.canDispatchToSupabase) {
      // Safe Pre-dispatch Fallback: Firebase Cloud Function
      const activateCallable = httpsCallable<
        { code: string },
        { success: boolean; activationId: string; entitlements: EntitlementType[] }
      >(functionsInstance, 'activateContainerCode');

      const response = await activateCallable({ code: cleanCode });
      const { activationId, entitlements } = response.data;

      const activationRecord: ActivationRecord = {
        id: activationId,
        code: cleanCode,
        userId: actor.uid,
        productSku: 'VERIFIED_CONTAINER',
        activatedAt: new Date().toISOString(),
        entitlementsGranted: entitlements,
      };

      const entitlementRecords: EntitlementRecord[] = (entitlements || []).map((type) => ({
        id: `ent-${actor.uid}-${type.toLowerCase()}`,
        userId: actor.uid,
        entitlementType: type,
        sourceProductSku: 'VERIFIED_CONTAINER',
        sourceCode: cleanCode,
        activationId: activationId,
        status: 'ACTIVE',
        grantedAt: new Date().toISOString(),
        expiresAt: null,
        grantedBy: 'PRODUCT_ACTIVATION',
      }));

      return {
        activation: activationRecord,
        entitlements: entitlementRecords,
      };
    }

    try {
      const result: ProductCodeActivationResult =
        await SupabaseCommerceService.activateProductCode(cleanCode);

      if (result.success) {
        return ActivationAdapter.mapActivationResult(result, cleanCode, actor);
      }
      throw new Error('Supabase product code activation returned unsuccessful status');
    } catch (err: any) {
      const category = classifyMutationError(err);
      if (category === 'SUPABASE_DETERMINISTIC_REJECTION') {
        // Deterministic rejection from PostgreSQL (e.g. invalid format, not eligible, already claimed)
        // DO NOT call Firebase! Preserve domain error.
        throw err;
      }

      // Ambiguous Transport Outcome:
      // CRITICAL: NEVER automatically call Firebase!
      const reconciliation = await SupabaseCommerceService.reconcileProductCodeStatus(
        cleanCode,
        actor.uid
      );

      if (reconciliation.status === 'CLAIMED_BY_CURRENT_USER') {
        // Result A: Code is already claimed by current user -> return successful/idempotent activation!
        const qualifyingCount = reconciliation.qualifying_container_count || 1;
        const grantedEntitlements: EntitlementType[] = ['COMMUNITY_ACCESS'];
        if (qualifyingCount >= 3) {
          grantedEntitlements.push('SCHOOL_ACCESS');
        }

        const activationRecord: ActivationRecord = {
          id: reconciliation.code_id || `pc-reconciled-${cleanCode}`,
          code: cleanCode,
          userId: actor.uid,
          productSku: 'VERIFIED_CONTAINER',
          activatedAt: reconciliation.claimed_at || new Date().toISOString(),
          entitlementsGranted: grantedEntitlements,
        };

        const entitlementRecords: EntitlementRecord[] = grantedEntitlements.map((type) => ({
          id: `ent-${actor.uid}-${type.toLowerCase()}`,
          userId: actor.uid,
          entitlementType: type,
          sourceProductSku: 'VERIFIED_CONTAINER',
          sourceCode: cleanCode,
          activationId: activationRecord.id,
          status: 'ACTIVE',
          grantedAt: new Date().toISOString(),
          expiresAt: null,
          grantedBy: 'PRODUCT_ACTIVATION',
        }));

        return {
          activation: activationRecord,
          entitlements: entitlementRecords,
        };
      }

      if (reconciliation.status === 'CLAIMED_BY_ANOTHER_USER') {
        // Result C: Code is claimed by another user
        throw new Error('Product code has already been claimed');
      }

      if (reconciliation.status === 'UNCLAIMED') {
        // Result B: Code remains unclaimed -> return safe retryable activation result
        throw new AmbiguousMutationError(
          'Product code activation timed out or connection was interrupted. The product code remains unclaimed and was not activated. Please retry.',
          {
            operation: 'activateProductCode',
            retryable: true,
            originalError: err,
            reconciliationState: 'UNCOMMITTED',
          }
        );
      }

      // Result unresolved
      throw new AmbiguousMutationError(
        'Product activation state could not be verified due to network interruption. Please check your activated containers or retry.',
        {
          operation: 'activateProductCode',
          retryable: true,
          originalError: err,
          reconciliationState: 'UNRESOLVED',
        }
      );
    }
  }

  /**
   * Generates physical product codes via Supabase RPC with fallback to Firebase.
   */
  public static async generateProductCodes(
    params: import('@/types/models').GenerationRequest
  ): Promise<import('@/types/models').GenerationResult> {
    return SupabaseCommerceService.generateProductCodes(params);
  }
}
