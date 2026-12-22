/**
 * ZIRON Phase 6B — Step 2: Firebase Read-Only Extractor Interface & Implementations
 * 
 * Strict Read-Only Extraction:
 * - Only queries Firestore collections.
 * - ZERO write, update, delete, or mutation operations.
 * - Handles missing Admin credentials gracefully without inventing credentials or looping.
 * - Explicitly reports exact missing access and permissions.
 */

import { collection, getDocs, Firestore as ClientFirestore } from 'firebase/firestore';
import { db as defaultClientDb } from '@/config/firebase';
import * as admin from 'firebase-admin';
import { getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import { ExtractedCollectionResult, RawExtractedDataSet } from './types';

export interface IFirebaseExtractor {
  extractUsers(): Promise<ExtractedCollectionResult>;
  extractProducts(): Promise<ExtractedCollectionResult>;
  extractProductVariants(): Promise<ExtractedCollectionResult>;
  extractOrders(): Promise<ExtractedCollectionResult>;
  extractProductCodes(): Promise<ExtractedCollectionResult>;
  extractActivations(): Promise<ExtractedCollectionResult>;
  extractEntitlements(): Promise<ExtractedCollectionResult>;
  extractAll(): Promise<RawExtractedDataSet>;
  checkAccess(): Promise<{ available: boolean; missingAccess?: string }>;
}

/**
 * Client-SDK Read-Only Extractor
 * Uses the Web Firestore SDK (subject to client-side Firestore Security Rules).
 */
export class FirebaseClientExtractor implements IFirebaseExtractor {
  private firestore: ClientFirestore;

  constructor(customDb?: ClientFirestore) {
    this.firestore = customDb || defaultClientDb;
  }

  private async readCollection(collectionName: string): Promise<ExtractedCollectionResult> {
    try {
      const snap = await getDocs(collection(this.firestore, collectionName));
      const records = snap.docs.map((docSnap) => ({
        id: docSnap.id,
        ...docSnap.data(),
      }));

      return {
        collectionName,
        count: records.length,
        records,
      };
    } catch (err: any) {
      const isAccessDenied =
        err?.code === 'permission-denied' ||
        err?.message?.includes('insufficient permissions') ||
        err?.message?.includes('permission-denied') ||
        err?.code === 'unauthenticated';

      const errorMsg = err?.message || String(err);

      return {
        collectionName,
        count: 0,
        records: [],
        error: errorMsg,
        isAccessDenied,
      };
    }
  }

  public async extractUsers(): Promise<ExtractedCollectionResult> {
    return this.readCollection('users');
  }

  public async extractProducts(): Promise<ExtractedCollectionResult> {
    return this.readCollection('products');
  }

  public async extractProductVariants(): Promise<ExtractedCollectionResult> {
    return this.readCollection('productVariants');
  }

  public async extractOrders(): Promise<ExtractedCollectionResult> {
    return this.readCollection('orders');
  }

  public async extractProductCodes(): Promise<ExtractedCollectionResult> {
    return this.readCollection('productCodes');
  }

  public async extractActivations(): Promise<ExtractedCollectionResult> {
    return this.readCollection('activations');
  }

  public async extractEntitlements(): Promise<ExtractedCollectionResult> {
    return this.readCollection('entitlements');
  }

  public async checkAccess(): Promise<{ available: boolean; missingAccess?: string }> {
    // Quick canary probe on products collection
    const testResult = await this.readCollection('products');
    if (testResult.isAccessDenied) {
      return {
        available: false,
        missingAccess:
          'Client SDK probe failed with permission-denied. Firestore Security Rules disallow anonymous client collection listing for protected collections (users, orders, productCodes, activations, entitlements).',
      };
    }
    if (testResult.error) {
      return {
        available: false,
        missingAccess: `Firestore client probe failed: ${testResult.error}`,
      };
    }
    return { available: true };
  }

  public async extractAll(): Promise<RawExtractedDataSet> {
    const access = await this.checkAccess();

    if (!access.available) {
      return {
        users: { collectionName: 'users', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        products: { collectionName: 'products', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        productVariants: { collectionName: 'productVariants', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        orders: { collectionName: 'orders', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        productCodes: { collectionName: 'productCodes', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        activations: { collectionName: 'activations', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        entitlements: { collectionName: 'entitlements', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        accessStatus: {
          hasFullAccess: false,
          missingAccessDescription: access.missingAccess,
        },
      };
    }

    const [users, products, productVariants, orders, productCodes, activations, entitlements] =
      await Promise.all([
        this.extractUsers(),
        this.extractProducts(),
        this.extractProductVariants(),
        this.extractOrders(),
        this.extractProductCodes(),
        this.extractActivations(),
        this.extractEntitlements(),
      ]);

    const hasAnyAccessDenied = [
      users,
      products,
      productVariants,
      orders,
      productCodes,
      activations,
      entitlements,
    ].some((r) => r.isAccessDenied);

    return {
      users,
      products,
      productVariants,
      orders,
      productCodes,
      activations,
      entitlements,
      accessStatus: {
        hasFullAccess: !hasAnyAccessDenied,
        missingAccessDescription: hasAnyAccessDenied
          ? 'One or more Firestore collections were blocked by security rules.'
          : undefined,
      },
    };
  }
}

/**
 * Admin-SDK Read-Only Extractor
 * Uses the Server Firebase Admin SDK (bypasses client Firestore Security Rules when granted IAM).
 * 
 * STRICT READ-ONLY:
 * Zero write operations (no set, update, delete, create, or batch commits).
 */
export class FirebaseAdminExtractor implements IFirebaseExtractor {
  private databaseId: string;
  private projectId: string;

  constructor(databaseId?: string, projectId?: string) {
    this.databaseId =
      databaseId ||
      process.env.VITE_FIREBASE_DATABASE_ID ||
      'ai-studio-zironvirexonbios-f7d3e78d-aa70-4ff3-ae14-d8f7ce2b420b';
    this.projectId =
      projectId ||
      process.env.VITE_FIREBASE_PROJECT_ID ||
      'micro-opus-sghtt';
  }

  private getAdminDb(): FirebaseFirestore.Firestore {
    if (!admin.apps.length) {
      admin.initializeApp({
        projectId: this.projectId,
      });
    }
    return getAdminFirestore(this.databaseId);
  }

  private async readAdminCollection(collectionName: string): Promise<ExtractedCollectionResult> {
    try {
      const db = this.getAdminDb();
      const snap = await db.collection(collectionName).get();
      const records = snap.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      }));

      return {
        collectionName,
        count: records.length,
        records,
      };
    } catch (err: any) {
      const isAccessDenied =
        err?.code === 7 || // PERMISSION_DENIED
        err?.code === 'permission-denied' ||
        String(err?.message || '').toLowerCase().includes('permission');

      return {
        collectionName,
        count: 0,
        records: [],
        error: err?.message || String(err),
        isAccessDenied,
      };
    }
  }

  public async extractUsers(): Promise<ExtractedCollectionResult> {
    return this.readAdminCollection('users');
  }

  public async extractProducts(): Promise<ExtractedCollectionResult> {
    return this.readAdminCollection('products');
  }

  public async extractProductVariants(): Promise<ExtractedCollectionResult> {
    return this.readAdminCollection('productVariants');
  }

  public async extractOrders(): Promise<ExtractedCollectionResult> {
    return this.readAdminCollection('orders');
  }

  public async extractProductCodes(): Promise<ExtractedCollectionResult> {
    return this.readAdminCollection('productCodes');
  }

  public async extractActivations(): Promise<ExtractedCollectionResult> {
    return this.readAdminCollection('activations');
  }

  public async extractEntitlements(): Promise<ExtractedCollectionResult> {
    return this.readAdminCollection('entitlements');
  }

  public async checkAccess(): Promise<{ available: boolean; missingAccess?: string }> {
    try {
      const db = this.getAdminDb();
      // Read canary probe on products collection with limit 1
      await db.collection('products').limit(1).get();
      return { available: true };
    } catch (err: any) {
      const code = err?.code ?? '';
      const msg = err?.message ?? String(err);
      return {
        available: false,
        missingAccess: `Firebase Admin SDK read failed (code: ${code}): ${msg}. A service account with minimum IAM role 'roles/datastore.viewer' on project '${this.projectId}' and database '${this.databaseId}' is required.`,
      };
    }
  }

  public async extractAll(): Promise<RawExtractedDataSet> {
    const access = await this.checkAccess();

    if (!access.available) {
      return {
        users: { collectionName: 'users', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        products: { collectionName: 'products', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        productVariants: { collectionName: 'productVariants', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        orders: { collectionName: 'orders', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        productCodes: { collectionName: 'productCodes', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        activations: { collectionName: 'activations', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        entitlements: { collectionName: 'entitlements', count: 0, records: [], isAccessDenied: true, error: access.missingAccess },
        accessStatus: {
          hasFullAccess: false,
          missingAccessDescription: access.missingAccess,
        },
      };
    }

    const [users, products, productVariants, orders, productCodes, activations, entitlements] =
      await Promise.all([
        this.extractUsers(),
        this.extractProducts(),
        this.extractProductVariants(),
        this.extractOrders(),
        this.extractProductCodes(),
        this.extractActivations(),
        this.extractEntitlements(),
      ]);

    const hasAnyAccessDenied = [
      users,
      products,
      productVariants,
      orders,
      productCodes,
      activations,
      entitlements,
    ].some((r) => r.isAccessDenied);

    return {
      users,
      products,
      productVariants,
      orders,
      productCodes,
      activations,
      entitlements,
      accessStatus: {
        hasFullAccess: !hasAnyAccessDenied,
        missingAccessDescription: hasAnyAccessDenied
          ? 'One or more Firestore collections were blocked by IAM permissions.'
          : undefined,
      },
    };
  }
}

/**
 * Fixture Extractor for testing and offline validation dry-runs
 */
export class FixtureExtractor implements IFirebaseExtractor {
  private fixtures: {
    users?: any[];
    products?: any[];
    productVariants?: any[];
    orders?: any[];
    productCodes?: any[];
    activations?: any[];
    entitlements?: any[];
  };

  constructor(fixtures: {
    users?: any[];
    products?: any[];
    productVariants?: any[];
    orders?: any[];
    productCodes?: any[];
    activations?: any[];
    entitlements?: any[];
  } = {}) {
    this.fixtures = fixtures;
  }

  public async extractUsers(): Promise<ExtractedCollectionResult> {
    const records = this.fixtures.users || [];
    return { collectionName: 'users', count: records.length, records };
  }

  public async extractProducts(): Promise<ExtractedCollectionResult> {
    const records = this.fixtures.products || [];
    return { collectionName: 'products', count: records.length, records };
  }

  public async extractProductVariants(): Promise<ExtractedCollectionResult> {
    const records = this.fixtures.productVariants || [];
    return { collectionName: 'productVariants', count: records.length, records };
  }

  public async extractOrders(): Promise<ExtractedCollectionResult> {
    const records = this.fixtures.orders || [];
    return { collectionName: 'orders', count: records.length, records };
  }

  public async extractProductCodes(): Promise<ExtractedCollectionResult> {
    const records = this.fixtures.productCodes || [];
    return { collectionName: 'productCodes', count: records.length, records };
  }

  public async extractActivations(): Promise<ExtractedCollectionResult> {
    const records = this.fixtures.activations || [];
    return { collectionName: 'activations', count: records.length, records };
  }

  public async extractEntitlements(): Promise<ExtractedCollectionResult> {
    const records = this.fixtures.entitlements || [];
    return { collectionName: 'entitlements', count: records.length, records };
  }

  public async checkAccess(): Promise<{ available: boolean; missingAccess?: string }> {
    return { available: true };
  }

  public async extractAll(): Promise<RawExtractedDataSet> {
    const [users, products, productVariants, orders, productCodes, activations, entitlements] =
      await Promise.all([
        this.extractUsers(),
        this.extractProducts(),
        this.extractProductVariants(),
        this.extractOrders(),
        this.extractProductCodes(),
        this.extractActivations(),
        this.extractEntitlements(),
      ]);

    return {
      users,
      products,
      productVariants,
      orders,
      productCodes,
      activations,
      entitlements,
      accessStatus: {
        hasFullAccess: true,
      },
    };
  }
}
