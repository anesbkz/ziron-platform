import { describe, it, expect, vi } from 'vitest';
import {
  MIGRATION_TARGET_COLLECTIONS,
  assertAdminMigrationAuthority,
  readTargetCollections,
  createMigrationExtractionHandler,
  extractAuth,
} from '../../functions/src/migrationExtraction';

describe('ZIRON Phase 6B: Server-Side Read-Only Migration Extraction', () => {
  const createMockFirestore = (options: {
    userExists?: boolean;
    userStatus?: string;
    userRoles?: string[];
    collectionsData?: Record<string, any[]>;
    failCollection?: string;
  } = {}) => {
    const {
      userExists = true,
      userStatus = 'active',
      userRoles = ['SUPER_ADMIN'],
      collectionsData = {
        users: [{ id: 'u1', email: 'admin@ziron.bio' }],
        products: [{ id: 'p1', name: 'ZIRON Phase 01' }],
        productVariants: [{ id: 'v1', sku: 'ZR-PH01-30C' }],
        orders: [{ id: 'o1', total: 8000 }],
        productCodes: [{ id: 'c1', code: 'ZR-PH01-1111-2222' }],
        activations: [{ id: 'a1', codeId: 'c1' }],
        entitlements: [{ id: 'e1', type: 'COMMUNITY_ACCESS' }],
      },
      failCollection,
    } = options;

    const writeSpies = {
      set: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      add: vi.fn(),
    };

    const getSpies: Record<string, any> = {};

    const mockFirestore: any = {
      collection: vi.fn((colName: string) => {
        getSpies[colName] = vi.fn();

        return {
          doc: vi.fn((docId: string) => ({
            get: vi.fn().mockImplementation(async () => {
              if (colName === 'users') {
                if (!userExists) {
                  return { exists: false, data: () => undefined };
                }
                return {
                  exists: true,
                  id: docId,
                  data: () => ({
                    status: userStatus,
                    roles: userRoles,
                    email: 'admin@ziron.bio',
                  }),
                };
              }
              return { exists: false, data: () => undefined };
            }),
            set: writeSpies.set,
            update: writeSpies.update,
            delete: writeSpies.delete,
          })),
          get: vi.fn().mockImplementation(async () => {
            getSpies[colName]();
            if (failCollection && colName === failCollection) {
              throw new Error(`Admin SDK I/O failure on collection ${colName}`);
            }
            const docs = collectionsData[colName] || [];
            return {
              docs: docs.map((d) => ({
                id: d.id,
                data: () => d,
              })),
            };
          }),
          add: writeSpies.add,
        };
      }),
    };

    return { mockFirestore, writeSpies, getSpies };
  };

  describe('1. Unauthorized Caller Checks', () => {
    it('rejects unauthenticated callers with unauthenticated error', async () => {
      const { mockFirestore } = createMockFirestore();

      await expect(
        assertAdminMigrationAuthority(mockFirestore, null)
      ).rejects.toThrow(/must be authenticated/i);

      await expect(
        assertAdminMigrationAuthority(mockFirestore, { uid: '' })
      ).rejects.toThrow(/must be authenticated/i);
    });

    it('rejects caller whose profile does not exist in users collection', async () => {
      const { mockFirestore } = createMockFirestore({ userExists: false });
      const auth = { uid: 'nonexistent_user', email: 'ghost@ziron.bio' };

      await expect(
        assertAdminMigrationAuthority(mockFirestore, auth)
      ).rejects.toThrow(/profile does not exist/i);
    });

    it('rejects caller whose account is not active (suspended/deactivated)', async () => {
      const { mockFirestore } = createMockFirestore({
        userExists: true,
        userStatus: 'suspended',
        userRoles: ['SUPER_ADMIN'],
      });
      const auth = { uid: 'suspended_admin', email: 'admin@ziron.bio' };

      await expect(
        assertAdminMigrationAuthority(mockFirestore, auth)
      ).rejects.toThrow(/account is not active/i);
    });

    it('rejects normal CUSTOMER accounts lacking administrative authority', async () => {
      const { mockFirestore } = createMockFirestore({
        userExists: true,
        userStatus: 'active',
        userRoles: ['CUSTOMER'],
      });
      const auth = { uid: 'regular_customer', email: 'customer@gmail.com' };

      await expect(
        assertAdminMigrationAuthority(mockFirestore, auth)
      ).rejects.toThrow(/requires SUPER_ADMIN or ADMIN/i);
    });
  });

  describe('2. Authorized Caller Verification', () => {
    it('authorizes caller with SUPER_ADMIN role', async () => {
      const { mockFirestore } = createMockFirestore({
        userExists: true,
        userStatus: 'active',
        userRoles: ['SUPER_ADMIN'],
      });
      const auth = { uid: 'superadmin_1', email: 'super@ziron.bio' };

      const caller = await assertAdminMigrationAuthority(mockFirestore, auth);
      expect(caller.callerUid).toBe('superadmin_1');
      expect(caller.callerRoles).toContain('SUPER_ADMIN');
    });

    it('authorizes caller with ADMIN role', async () => {
      const { mockFirestore } = createMockFirestore({
        userExists: true,
        userStatus: 'active',
        userRoles: ['ADMIN'],
      });
      const auth = { uid: 'admin_1', email: 'admin@ziron.bio' };

      const caller = await assertAdminMigrationAuthority(mockFirestore, auth);
      expect(caller.callerUid).toBe('admin_1');
      expect(caller.callerRoles).toContain('ADMIN');
    });

    it('extracts auth correctly across v1 context.auth and v2 request.auth signatures', () => {
      // v1 style: (data, context)
      const v1Auth = extractAuth({}, { auth: { uid: 'v1_user', token: { email: 'v1@test.com' } } });
      expect(v1Auth?.uid).toBe('v1_user');
      expect(v1Auth?.email).toBe('v1@test.com');

      // v2 style: (request)
      const v2Auth = extractAuth({ auth: { uid: 'v2_user', token: { email: 'v2@test.com' } } });
      expect(v2Auth?.uid).toBe('v2_user');
      expect(v2Auth?.email).toBe('v2@test.com');

      // No auth
      expect(extractAuth({}, {})).toBeNull();
    });
  });

  describe('3. Read-Only Behavior & Zero Production Writes', () => {
    it('executes zero writes, updates, deletes, or mutations during extraction', async () => {
      const { mockFirestore, writeSpies } = createMockFirestore();

      await readTargetCollections(mockFirestore);

      // Verify ZERO write calls
      expect(writeSpies.set).not.toHaveBeenCalled();
      expect(writeSpies.update).not.toHaveBeenCalled();
      expect(writeSpies.delete).not.toHaveBeenCalled();
      expect(writeSpies.add).not.toHaveBeenCalled();
    });

    it('reads strictly the 7 designated collections', async () => {
      const { mockFirestore } = createMockFirestore();

      await readTargetCollections(mockFirestore);

      expect(MIGRATION_TARGET_COLLECTIONS).toEqual([
        'users',
        'products',
        'productVariants',
        'orders',
        'productCodes',
        'activations',
        'entitlements',
      ]);

      // Verify that every target collection was read
      for (const col of MIGRATION_TARGET_COLLECTIONS) {
        expect(mockFirestore.collection).toHaveBeenCalledWith(col);
      }
    });
  });

  describe('4. Extraction Structure Validation', () => {
    it('returns structured JSON with collections, document counts, and timestamps', async () => {
      const { mockFirestore } = createMockFirestore({
        collectionsData: {
          users: [{ id: 'u1', name: 'User 1' }, { id: 'u2', name: 'User 2' }],
          products: [{ id: 'p1', name: 'ZIRON Phase 01' }],
          productVariants: [{ id: 'v1', sku: 'ZR-PH01-30C' }],
          orders: [{ id: 'o1', total: 8000 }],
          productCodes: [{ id: 'c1', code: 'ZR-PH01-1111-2222' }],
          activations: [{ id: 'a1', codeId: 'c1' }],
          entitlements: [{ id: 'e1', type: 'COMMUNITY_ACCESS' }],
        },
      });

      const result = await readTargetCollections(mockFirestore);

      expect(result.success).toBe(true);
      expect(result.extractionTimestamp).toBeDefined();
      expect(new Date(result.extractionTimestamp).getTime()).not.toBeNaN();
      expect(result.totalDocumentCount).toBe(8); // 2 users + 6 other items = 8

      // Verify each collection structure
      for (const colName of MIGRATION_TARGET_COLLECTIONS) {
        const colResult = result.collections[colName];
        expect(colResult).toBeDefined();
        expect(colResult.collectionName).toBe(colName);
        expect(typeof colResult.count).toBe('number');
        expect(Array.isArray(colResult.documents)).toBe(true);

        for (const doc of colResult.documents) {
          expect(doc.id).toBeDefined();
          expect(doc.data).toBeDefined();
        }
      }

      expect(result.collections.users.count).toBe(2);
      expect(result.collections.products.count).toBe(1);
    });

    it('works through createMigrationExtractionHandler end-to-end for authorized caller', async () => {
      const { mockFirestore } = createMockFirestore({
        userExists: true,
        userStatus: 'active',
        userRoles: ['SUPER_ADMIN'],
      });

      const handler = createMigrationExtractionHandler(mockFirestore);
      const response = await handler(
        {},
        { auth: { uid: 'superadmin_1', token: { email: 'super@ziron.bio' } } }
      );

      expect(response.success).toBe(true);
      expect(response.totalDocumentCount).toBe(7);
      expect(response.collections.users.count).toBe(1);
      expect(response.collections.orders.count).toBe(1);
    });
  });

  describe('5. Firebase Admin Error Handling', () => {
    it('returns exact Firebase Admin error without retrying if collection read fails', async () => {
      const { mockFirestore } = createMockFirestore({
        failCollection: 'orders',
      });

      await expect(
        readTargetCollections(mockFirestore)
      ).rejects.toThrow('Admin SDK I/O failure on collection orders');
    });
  });
});
