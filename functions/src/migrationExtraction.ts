/**
 * ZIRON Phase 6B: Server-Side Read-Only Migration Extraction
 * 
 * Strict Read-Only Server Function:
 * - Reads ONLY: users, products, productVariants, orders, productCodes, activations, entitlements.
 * - Reuses existing Firebase Admin SDK and named database instance.
 * - ZERO write/update/delete operations across all Firestore collections.
 * - Strictly guarded by existing SUPER_ADMIN / ADMIN authorization.
 * - Inaccessible to normal customers (CUSTOMER role).
 */

import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';

export const MIGRATION_TARGET_COLLECTIONS = [
  'users',
  'products',
  'productVariants',
  'orders',
  'productCodes',
  'activations',
  'entitlements',
] as const;

export type MigrationTargetCollection = (typeof MIGRATION_TARGET_COLLECTIONS)[number];

export interface ExtractedDocument {
  id: string;
  data: Record<string, any>;
}

export interface CollectionExtractionResult {
  collectionName: MigrationTargetCollection;
  count: number;
  documents: ExtractedDocument[];
}

export interface MigrationExtractionResponse {
  success: boolean;
  extractionTimestamp: string;
  totalDocumentCount: number;
  collections: Record<MigrationTargetCollection, CollectionExtractionResult>;
}

export interface CallerAuthContext {
  uid: string;
  email?: string;
  email_verified?: boolean;
  token?: Record<string, any>;
}

/**
 * Extracts authentication context across both v1 (context.auth) and v2 (request.auth) call signatures.
 */
export function extractAuth(reqOrData: any, maybeContext?: any): CallerAuthContext | null {
  if (maybeContext?.auth) {
    return {
      uid: maybeContext.auth.uid,
      email: maybeContext.auth.token?.email || '',
      email_verified: maybeContext.auth.token?.email_verified,
      token: maybeContext.auth.token,
    };
  }
  if (reqOrData?.auth) {
    return {
      uid: reqOrData.auth.uid,
      email: reqOrData.auth.token?.email || '',
      email_verified: reqOrData.auth.token?.email_verified,
      token: reqOrData.auth.token,
    };
  }
  return null;
}

/**
 * Asserts that the caller possesses active SUPER_ADMIN or ADMIN authority.
 * Uses existing Firestore users collection lookup.
 */
export async function assertAdminMigrationAuthority(
  firestore: admin.firestore.Firestore,
  authContext: CallerAuthContext | null
): Promise<{ callerUid: string; callerEmail: string; callerRoles: string[] }> {
  if (!authContext || !authContext.uid) {
    throw new functions.https.HttpsError(
      'unauthenticated',
      'Caller must be authenticated to invoke migration extraction.'
    );
  }

  const callerUid = authContext.uid;
  const callerSnap = await firestore.collection('users').doc(callerUid).get();

  if (!callerSnap.exists) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Caller profile does not exist in users collection.'
    );
  }

  const callerData = callerSnap.data() || {};
  if (callerData.status !== 'active') {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Caller account is not active.'
    );
  }

  const callerRoles: string[] = Array.isArray(callerData.roles) ? callerData.roles : [];
  const isAuthorized =
    callerRoles.includes('SUPER_ADMIN') ||
    callerRoles.includes('ADMIN');

  if (!isAuthorized) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Access denied: Caller lacks administrative authority (requires SUPER_ADMIN or ADMIN).'
    );
  }

  return {
    callerUid,
    callerEmail: authContext.email || callerData.email || '',
    callerRoles,
  };
}

/**
 * Performs strict read-only extraction of the 7 designated collections.
 * ZERO database writes, updates, deletes, or mutations are executed.
 */
export async function readTargetCollections(
  firestore: admin.firestore.Firestore
): Promise<MigrationExtractionResponse> {
  const timestamp = new Date().toISOString();
  const results: Partial<Record<MigrationTargetCollection, CollectionExtractionResult>> = {};
  let grandTotal = 0;

  try {
    for (const colName of MIGRATION_TARGET_COLLECTIONS) {
      const snap = await firestore.collection(colName).get();
      const docs: ExtractedDocument[] = snap.docs.map((docSnap) => ({
        id: docSnap.id,
        data: docSnap.data(),
      }));

      results[colName] = {
        collectionName: colName,
        count: docs.length,
        documents: docs,
      };
      grandTotal += docs.length;
    }

    return {
      success: true,
      extractionTimestamp: timestamp,
      totalDocumentCount: grandTotal,
      collections: results as Record<MigrationTargetCollection, CollectionExtractionResult>,
    };
  } catch (err: any) {
    // Return exact Firebase Admin error without retrying
    const msg = err?.message || String(err);
    throw new functions.https.HttpsError(
      'internal',
      `Firestore read extraction failed: ${msg}`
    );
  }
}

/**
 * Cloud Function Handler Factory
 */
export function createMigrationExtractionHandler(firestore: admin.firestore.Firestore) {
  return async (reqOrData: any, maybeContext?: any): Promise<MigrationExtractionResponse> => {
    // 1. Extract auth context from v1 or v2 invocation
    const authContext = extractAuth(reqOrData, maybeContext);

    // 2. Authorize caller
    await assertAdminMigrationAuthority(firestore, authContext);

    // 3. Read only target collections (zero writes)
    return await readTargetCollections(firestore);
  };
}
