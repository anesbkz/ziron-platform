import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  DeterministicIdMapper,
  ZIRON_MIGRATION_NAMESPACE,
  MigrationValidator,
  MigrationInspectionTool,
  FixtureExtractor,
  FirebaseClientExtractor,
  FirebaseAdminExtractor,
  normalizeUser,
  normalizeProduct,
  normalizeProductVariant,
  normalizeOrder,
  normalizeProductCode,
  normalizeActivation,
  normalizeEntitlement,
  NormalizedDataSet,
} from '@/migration';

describe('ZIRON Phase 6B — Step 1: Migration Dry-Run Inspection Tool', () => {
  let idMapper: DeterministicIdMapper;

  beforeEach(() => {
    idMapper = new DeterministicIdMapper();
  });

  describe('1. Deterministic ID Mapping', () => {
    it('produces standards-compliant RFC 4122 UUID v5 IDs using SHA-1 and fixed namespace', () => {
      // Namespace itself is a valid RFC 4122 UUID
      const generalUuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      expect(ZIRON_MIGRATION_NAMESPACE).toMatch(generalUuidRegex);

      const sourceId = 'fb_usr_99881122';
      const uuid1 = idMapper.toTargetId('user', sourceId);
      const uuid2 = idMapper.toTargetId('user', sourceId);

      // Determinism
      expect(uuid1).toBe(uuid2);

      // Verify UUID v5 format: 8-4-4-4-12 hex, version 5 (time_hi_and_version starts with 5), variant RFC 4122 (starts with 8, 9, a, or b)
      const uuidV5Regex = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      expect(uuid1).toMatch(uuidV5Regex);

      // Verify reverse lookup
      expect(idMapper.getFirebaseId('user', uuid1)).toBe(sourceId);
    });

    it('generates distinct UUIDs for different source IDs and distinct entity types', () => {
      const id1 = idMapper.toTargetId('user', 'item_1');
      const id2 = idMapper.toTargetId('user', 'item_2');
      const idOrder = idMapper.toTargetId('order', 'item_1');

      expect(id1).not.toBe(id2);
      expect(id1).not.toBe(idOrder);
    });

    it('preserves clean slug / SKU format for products and variants', () => {
      const prodId = idMapper.toTargetId('product', 'zr-ph01-single');
      const varId = idMapper.toTargetId('productVariant', 'var-zr-ph01-single');

      expect(prodId).toBe('zr-ph01-single');
      expect(varId).toBe('var-zr-ph01-single');
    });
  });

  describe('2. In-Memory Normalization', () => {
    it('normalizes raw Firebase user record into target schema', () => {
      const rawUser = {
        uid: 'usr_amina_123',
        email: 'amina@ziron.bio',
        displayName: 'Amina Mansouri',
        phoneNumber: '+213551234567',
        wilaya: '16 - Alger',
        city: 'Bab Ezzouar',
        roles: ['CUSTOMER'],
        communityAccess: true,
        schoolAccess: true,
        xp: 150,
        createdAt: '2026-03-01T10:00:00Z',
      };

      const user = normalizeUser(rawUser, idMapper);
      expect(user.firebaseUid).toBe('usr_amina_123');
      expect(user.email).toBe('amina@ziron.bio');
      expect(user.fullName).toBe('Amina Mansouri');
      expect(user.phone).toBe('+213551234567');
      expect(user.roles).toEqual(['customer']);
      expect(user.communityAccess).toBe(true);
      expect(user.schoolAccess).toBe(true);
      expect(user.status).toBe('active');
    });

    it('normalizes product and variant with pricing and unit data', () => {
      const rawProd = {
        id: 'zr-ph01-single',
        name: { en: 'ZIRON Phase 01: Core Initiation' },
        description: { en: 'Initial neuro-cellular activation' },
        tier: 'public',
        status: 'ACTIVE',
      };
      const rawVariant = {
        id: 'var-zr-ph01-30c',
        productId: 'zr-ph01-single',
        sku: 'ZR-PH01-30C',
        name: 'ZIRON Phase 01 (30 Capsules)',
        price: 8000,
        quantity: 30,
        durationDays: 30,
      };

      const prod = normalizeProduct(rawProd, idMapper);
      const variant = normalizeProductVariant(rawVariant, idMapper);

      expect(prod.id).toBe('zr-ph01-single');
      expect(prod.name).toBe('ZIRON Phase 01: Core Initiation');
      expect(variant.id).toBe('var-zr-ph01-30c');
      expect(variant.priceDzd).toBe(8000);
      expect(variant.servingsOrCapsules).toBe(30);
    });

    it('normalizes orders and nested order items with foreign key IDs', () => {
      const rawOrder = {
        id: 'ord_firebase_7788',
        orderNumber: 'ZR-2026-7788',
        userId: 'usr_amina_123',
        status: 'CONFIRMED',
        subtotal: 22000,
        shippingCost: 0,
        total: 22000,
        shippingMode: 'free',
        shippingAddress: {
          recipientName: 'Amina Mansouri',
          phone: '+213551234567',
          wilaya: '16 - Alger',
          address: 'Cité 8 Mai 1945',
        },
        items: [
          {
            variantId: 'var-zr-bndl-90c',
            productId: 'zr-bundle-90c',
            sku: 'ZR-BNDL-90C',
            title: 'ZIRON Complete 3-Month Protocol',
            unitPrice: 22000,
            quantity: 1,
            totalPrice: 22000,
          },
        ],
      };

      const order = normalizeOrder(rawOrder, idMapper);
      expect(order.firebaseId).toBe('ord_firebase_7788');
      expect(order.orderNumber).toBe('ZR-2026-7788');
      expect(order.status).toBe('confirmed');
      expect(order.subtotalDzd).toBe(22000);
      expect(order.shippingFeeDzd).toBe(0);
      expect(order.totalDzd).toBe(22000);
      expect(order.shippingMode).toBe('FREE');
      expect(order.items).toHaveLength(1);
      expect(order.items[0].orderId).toBe(order.id);
      expect(order.items[0].sku).toBe('ZR-BNDL-90C');
    });

    it('normalizes product codes, activations, and entitlements', () => {
      const rawCode = {
        id: 'code_doc_01',
        code: 'zr-ph01-k49m-9x21',
        batchId: 'batch_001',
        status: 'active',
        isActivated: false,
      };
      const rawAct = {
        id: 'act_doc_01',
        userId: 'usr_amina_123',
        codeId: 'code_doc_01',
        batchId: 'batch_001',
        activatedAt: '2026-03-02T12:00:00Z',
      };
      const rawEnt = {
        id: 'usr_amina_123_COMMUNITY_ACCESS',
        userId: 'usr_amina_123',
        entitlementType: 'COMMUNITY_ACCESS',
        status: 'ACTIVE',
        source: 'act_doc_01',
      };

      const code = normalizeProductCode(rawCode, idMapper);
      const act = normalizeActivation(rawAct, idMapper);
      const ent = normalizeEntitlement(rawEnt, idMapper);

      expect(code.normalizedCode).toBe('ZR-PH01-K49M-9X21');
      expect(code.codeHash).toHaveLength(64);
      expect(act.userId).toBe(idMapper.toTargetId('user', 'usr_amina_123'));
      expect(act.codeId).toBe(code.id);
      expect(ent.entitlementType).toBe('COMMUNITY_ACCESS');
      expect(ent.isActive).toBe(true);
    });
  });

  describe('3. Validation Engine', () => {
    const createBaseValidData = (): NormalizedDataSet => {
      const userId = idMapper.toTargetId('user', 'u1');
      const prodId = 'zr-ph01-single';
      const varId = 'var-zr-ph01-30c';
      const bndlProdId = 'zr-bundle-90c';
      const bndlVarId = 'var-zr-bndl-90c';
      const orderId = idMapper.toTargetId('order', 'o1');
      const codeId = idMapper.toTargetId('productCode', 'c1');
      const actId = idMapper.toTargetId('activation', 'a1');
      const entId = idMapper.toTargetId('entitlement', 'e1');
      const batchId = idMapper.generateDeterministicUuid('productCode', 'b1');

      return {
        users: [
          {
            id: userId,
            firebaseUid: 'u1',
            email: 'user1@ziron.bio',
            fullName: 'User One',
            phone: '0550000000',
            wilaya: '16 - Alger',
            daira: null,
            commune: 'Alger Centre',
            shippingAddress: 'Rue Didouche Mourad',
            roles: ['customer'],
            status: 'active',
            xp: 0,
            level: 1,
            qualifyingContainerCount: 1,
            communityAccess: true,
            schoolAccess: false,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
        products: [
          {
            id: prodId,
            slug: prodId,
            name: 'ZIRON Phase 01',
            subtitle: null,
            description: null,
            tier: 'public',
            isActive: true,
            metadata: {},
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
          {
            id: bndlProdId,
            slug: bndlProdId,
            name: 'ZIRON 3-Month Protocol',
            subtitle: null,
            description: null,
            tier: 'public',
            isActive: true,
            metadata: {},
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
        productVariants: [
          {
            id: varId,
            productId: prodId,
            sku: 'ZR-PH01-30C',
            name: 'ZIRON Phase 01 (30 Capsules)',
            priceDzd: 8000,
            compareAtPriceDzd: null,
            durationDays: 30,
            servingsOrCapsules: 30,
            shippingMode: 'NEGOTIATION_REQUIRED',
            defaultShippingFeeDzd: 0,
            isActive: true,
            sortOrder: 1,
            metadata: {},
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
          {
            id: bndlVarId,
            productId: bndlProdId,
            sku: 'ZR-BNDL-90C',
            name: 'ZIRON Protocol (90 Capsules)',
            priceDzd: 22000,
            compareAtPriceDzd: null,
            durationDays: 90,
            servingsOrCapsules: 90,
            shippingMode: 'FREE',
            defaultShippingFeeDzd: 0,
            isActive: true,
            sortOrder: 2,
            metadata: {},
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
        orders: [
          {
            id: orderId,
            firebaseId: 'o1',
            orderNumber: 'ZR-2026-0001',
            userId,
            status: 'confirmed',
            subtotalDzd: 8000,
            shippingFeeDzd: 0,
            totalDzd: 8000,
            shippingMode: 'NEGOTIATION_REQUIRED',
            isShippingNegotiated: true,
            customerName: 'User One',
            customerPhone: '0550000000',
            shippingWilaya: '16 - Alger',
            shippingCommune: null,
            shippingAddress: 'Rue Didouche Mourad',
            idempotencyKey: 'idemp-1',
            cancellationReason: null,
            notes: null,
            items: [
              {
                id: idMapper.toTargetId('orderItem', 'o1_item_0'),
                orderId,
                productId: prodId,
                variantId: varId,
                sku: 'ZR-PH01-30C',
                title: 'ZIRON Phase 01',
                unitPriceDzd: 8000,
                quantity: 1,
                totalPriceDzd: 8000,
                createdAt: '2026-01-01T00:00:00Z',
              },
            ],
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
        productCodes: [
          {
            id: codeId,
            firebaseId: 'c1',
            batchId,
            codeHash: 'hash-c1',
            normalizedCode: 'ZR-PH01-ABCD-1234',
            status: 'claimed',
            assignedUserId: null,
            claimedByUserId: userId,
            claimedAt: '2026-01-02T00:00:00Z',
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-02T00:00:00Z',
          },
        ],
        activations: [
          {
            id: actId,
            firebaseId: 'a1',
            userId,
            codeId,
            batchId,
            activatedAt: '2026-01-02T00:00:00Z',
            metadata: {},
          },
        ],
        entitlements: [
          {
            id: entId,
            firebaseId: 'e1',
            userId,
            entitlementType: 'COMMUNITY_ACCESS',
            isActive: true,
            source: 'activation_1',
            grantedAt: '2026-01-02T00:00:00Z',
            expiresAt: null,
            metadata: {},
          },
        ],
      };
    };

    it('passes completely on a clean, valid normalized dataset', () => {
      const data = createBaseValidData();
      const res = MigrationValidator.validate(data);

      expect(res.summary.isValid).toBe(true);
      expect(res.summary.errorCount).toBe(0);
      expect(res.issues).toHaveLength(0);
    });

    it('detects missing foreign key references', () => {
      const data = createBaseValidData();
      // Point order to nonexistent user
      data.orders[0].userId = '00000000-0000-0000-0000-000000000099';
      // Point activation to nonexistent code
      data.activations[0].codeId = '00000000-0000-0000-0000-000000000098';

      const res = MigrationValidator.validate(data);
      expect(res.summary.isValid).toBe(false);
      expect(res.summary.errorCount).toBeGreaterThanOrEqual(2);
      expect(res.issues.some((i) => i.code === 'MISSING_REFERENCE' && i.entityType === 'order')).toBe(true);
      expect(res.issues.some((i) => i.code === 'MISSING_REFERENCE' && i.entityType === 'activation')).toBe(true);
    });

    it('detects duplicate IDs across entities', () => {
      const data = createBaseValidData();
      // Add duplicate user with same ID
      data.users.push({ ...data.users[0], email: 'duplicate@ziron.bio' });

      const res = MigrationValidator.validate(data);
      expect(res.summary.isValid).toBe(false);
      expect(res.issues.some((i) => i.code === 'DUPLICATE_USER_ID')).toBe(true);
    });

    it('detects duplicate product codes (case-insensitive and trimmed)', () => {
      const data = createBaseValidData();
      data.productCodes.push({
        id: idMapper.toTargetId('productCode', 'c2'),
        firebaseId: 'c2',
        batchId: data.productCodes[0].batchId,
        codeHash: 'hash-c2',
        normalizedCode: '  zr-ph01-abcd-1234  ', // same code in lowercase with padding
        status: 'active',
        assignedUserId: null,
        claimedByUserId: null,
        claimedAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      });

      const res = MigrationValidator.validate(data);
      expect(res.summary.isValid).toBe(false);
      expect(res.issues.some((i) => i.code === 'DUPLICATE_PRODUCT_CODE')).toBe(true);
    });

    it('detects invalid activations: multiple activations for single-use code', () => {
      const data = createBaseValidData();
      data.activations.push({
        id: idMapper.toTargetId('activation', 'a2'),
        firebaseId: 'a2',
        userId: data.users[0].id,
        codeId: data.productCodes[0].id, // same code claimed again!
        batchId: data.productCodes[0].batchId,
        activatedAt: '2026-01-03T00:00:00Z',
        metadata: {},
      });

      const res = MigrationValidator.validate(data);
      expect(res.summary.isValid).toBe(false);
      expect(res.issues.some((i) => i.code === 'MULTIPLE_ACTIVATIONS_FOR_CODE')).toBe(true);
    });

    it('detects entitlement inconsistencies: duplicate active entitlement for same user', () => {
      const data = createBaseValidData();
      data.entitlements.push({
        id: idMapper.toTargetId('entitlement', 'e2'),
        firebaseId: 'e2',
        userId: data.users[0].id,
        entitlementType: 'COMMUNITY_ACCESS', // duplicate active community access
        isActive: true,
        source: 'manual_override',
        grantedAt: '2026-01-03T00:00:00Z',
        expiresAt: null,
        metadata: {},
      });

      const res = MigrationValidator.validate(data);
      expect(res.summary.isValid).toBe(false);
      expect(res.issues.some((i) => i.code === 'DUPLICATE_ACTIVE_ENTITLEMENT')).toBe(true);
    });

    it('validates canonical prices (8000 DZD for single, 22000 DZD for bundle)', () => {
      const data = createBaseValidData();
      // Set non-canonical prices
      data.productVariants[0].priceDzd = 7500; // single bottle should be 8000
      data.productVariants[1].priceDzd = 25000; // bundle should be 22000

      const res = MigrationValidator.validate(data);
      expect(res.summary.isValid).toBe(false);
      const priceIssues = res.issues.filter((i) => i.code === 'NON_CANONICAL_PRICE');
      expect(priceIssues).toHaveLength(2);
      expect(priceIssues.some((i) => i.message.includes('8,000 DZD'))).toBe(true);
      expect(priceIssues.some((i) => i.message.includes('22,000 DZD'))).toBe(true);
    });
  });

  describe('4. Dry-Run Inspection Tool & Access Handling', () => {
    it('executes a complete end-to-end dry-run inspection with FixtureExtractor', async () => {
      const fixtureExtractor = new FixtureExtractor({
        users: [
          {
            uid: 'u_dr_1',
            email: 'doctor@ziron.bio',
            displayName: 'Dr. Sofiane',
            roles: ['CUSTOMER'],
          },
        ],
        products: [
          {
            id: 'zr-ph01-single',
            name: { en: 'ZIRON Phase 01' },
            tier: 'public',
            status: 'ACTIVE',
          },
        ],
        productVariants: [
          {
            id: 'var-zr-ph01-30c',
            productId: 'zr-ph01-single',
            sku: 'ZR-PH01-30C',
            name: 'ZIRON Phase 01 (30 Caps)',
            price: 8000,
            quantity: 30,
            durationDays: 30,
          },
        ],
        orders: [],
        productCodes: [],
        activations: [],
        entitlements: [],
      });

      const tool = new MigrationInspectionTool(fixtureExtractor, idMapper);
      const report = await tool.runInspection();

      expect(report.phase).toBe('PHASE_6B_STEP_1_READ_ONLY_INSPECTION');
      expect(report.productionWritesAttempted).toBe(false);
      expect(report.firebaseReadAccess.available).toBe(true);
      expect(report.counts.users).toBe(1);
      expect(report.counts.products).toBe(1);
      expect(report.counts.productVariants).toBe(1);
      expect(report.validation.summary.isValid).toBe(true);

      const formatted = MigrationInspectionTool.formatReport(report);
      expect(formatted).toContain('ZERO (100% READ-ONLY)');
      expect(formatted).toContain('VALID / PASSED');
    });

    it('reports missing credentials cleanly when Firebase read is denied without looping or inventing credentials', async () => {
      const mockExtractor: any = {
        checkAccess: vi.fn().mockResolvedValue({
          available: false,
          missingAccess:
            'Firebase Admin credentials (GOOGLE_APPLICATION_CREDENTIALS) not found in runtime environment; Firestore security rules rejected anonymous read with permission-denied.',
        }),
      };

      const tool = new MigrationInspectionTool(mockExtractor, idMapper);
      const report = await tool.runInspection();

      expect(report.firebaseReadAccess.available).toBe(false);
      expect(report.firebaseReadAccess.reason).toContain('permission-denied');
      expect(report.productionWritesAttempted).toBe(false);
      expect(report.counts.users).toBe(0);

      const formatted = MigrationInspectionTool.formatReport(report);
      expect(formatted).toContain('Firebase Read Access:       UNAVAILABLE');
      expect(formatted).toContain('Missing Access Reason:');
    });

    it('confirms FirebaseClientExtractor reports missing credentials in sandbox without crashing', async () => {
      const clientExtractor = new FirebaseClientExtractor();
      const access = await clientExtractor.checkAccess();

      // In the server sandbox, anonymous reads fail with permission-denied
      expect(access.available).toBe(false);
      expect(access.missingAccess).toBeDefined();
    });

    it('confirms FirebaseAdminExtractor reports missing IAM permissions in sandbox without crashing', async () => {
      const adminExtractor = new FirebaseAdminExtractor();
      const access = await adminExtractor.checkAccess();

      // In the server sandbox, ambient credentials lack IAM datastore roles on target project
      expect(access.available).toBe(false);
      expect(access.missingAccess).toBeDefined();
      expect(access.missingAccess).toContain('roles/datastore.viewer');

      // Verify strict read-only nature (no write methods exist on extractor instance)
      const extractorAny = adminExtractor as any;
      expect(extractorAny.set).toBeUndefined();
      expect(extractorAny.update).toBeUndefined();
      expect(extractorAny.delete).toBeUndefined();
      expect(extractorAny.write).toBeUndefined();
    });
  });
});

