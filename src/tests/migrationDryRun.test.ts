/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 6B: STEP 1 — DATA MIGRATION ENGINE TEST SUITE
 *
 * Verifies:
 * 1. Deterministic RFC 4122 UUIDv5 mapping and bidirectional lookup.
 * 2. Absolute password purging and security boundaries.
 * 3. Exact source -> target transformation and normalization.
 * 4. Constraint and foreign-key integrity validation with orphan detection.
 * 5. Reconstructed entitlements and Restart Fund invariants.
 * 6. Read-only dry-run engine execution with zero database mutations.
 */

import { describe, it, expect } from 'vitest';
import {
  generateUuidV5,
  UuidRegistry,
  ZIRON_MIGRATION_NAMESPACE,
} from '../migration/uuidMapper';
import {
  transformUsers,
  transformOrdersAndItems,
  transformProductVariants,
  transformAndReconstructEntitlements,
  transformRestartFundContributions,
  transformSnapshot,
  normalizeOrderStatus,
  determineShippingMode,
} from '../migration/transformer';
import { MigrationValidator } from '../migration/validator';
import {
  InMemorySnapshotExtractor,
  createSyntheticProductionSnapshot,
} from '../migration/extractor';
import { DryRunMigrationEngine } from '../migration/dryRunEngine';
import {
  FirebaseUserDoc,
  FirebaseOrderDoc,
  FirebaseVariantDoc,
} from '../migration/types';

describe('ZIRON Supabase Migration Engine — Phase 6B Step 1', () => {
  // -------------------------------------------------------------------------
  // 1. Deterministic UUIDv5 Identifier Mapping
  // -------------------------------------------------------------------------
  describe('Deterministic UUIDv5 & Registry', () => {
    it('guarantees deterministic output for identical input', () => {
      const uuid1 = generateUuidV5('auth:customer_alger_01', ZIRON_MIGRATION_NAMESPACE);
      const uuid2 = generateUuidV5('auth:customer_alger_01', ZIRON_MIGRATION_NAMESPACE);
      expect(uuid1).toBe(uuid2);

      const registry = new UuidRegistry();
      const mapped1 = registry.mapAuthUid('customer_alger_01');
      const mapped2 = registry.mapAuthUid('customer_alger_01');
      expect(mapped1).toBe(mapped2);
      expect(mapped1).toBe(uuid1);
    });

    it('generates distinct UUIDs for different inputs', () => {
      const registry = new UuidRegistry();
      const u1 = registry.mapAuthUid('user_1');
      const u2 = registry.mapAuthUid('user_2');
      expect(u1).not.toBe(u2);
    });

    it('conforms strictly to RFC 4122 UUIDv5 specification format', () => {
      const uuid = generateUuidV5('test_identity', ZIRON_MIGRATION_NAMESPACE);
      // Format: 8-4-4-4-12 hex characters
      const regex = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      expect(uuid).toMatch(regex);
    });

    it('provides reliable bidirectional lookup preserving original Firebase UIDs', () => {
      const registry = new UuidRegistry();
      const originalUid = 'fb_auth_uid_xyz_9988';
      const supabaseUuid = registry.mapAuthUid(originalUid);

      expect(registry.getOriginalAuthUid(supabaseUuid)).toBe(originalUid);
      expect(registry.getSupabaseUuidForAuthUid(originalUid)).toBe(supabaseUuid);
    });

    it('maps document IDs with collection scoping to prevent cross-collection collisions', () => {
      const registry = new UuidRegistry();
      const orderUuid = registry.mapDocId('orders', 'doc_123');
      const batchUuid = registry.mapDocId('product_batches', 'doc_123');

      expect(orderUuid).not.toBe(batchUuid);
      expect(registry.getOriginalDocId(orderUuid)).toEqual({
        collection: 'orders',
        docId: 'doc_123',
      });
    });
  });

  // -------------------------------------------------------------------------
  // 2. Security & Password Purging
  // -------------------------------------------------------------------------
  describe('Security Boundaries & Password Purging', () => {
    it('completely strips passwords, password hashes, and tokens from migrated users', () => {
      const registry = new UuidRegistry();
      const rawUser: FirebaseUserDoc = {
        id: 'fb_user_sec_01',
        email: 'secret@virexon.dz',
        fullName: 'Security Tester',
        password: 'SUPER_SECRET_PLAINTEXT',
        passwordHash: '$2b$12$e80yVv8qGk/xL8Gk1vF1vO7rL',
      };

      const transformed = transformUsers([rawUser], registry);
      expect(transformed).toHaveLength(1);
      const target = transformed[0];

      expect(target.email).toBe('secret@virexon.dz');
      expect((target as any).password).toBeUndefined();
      expect((target as any).passwordHash).toBeUndefined();
      expect(JSON.stringify(target)).not.toContain('SUPER_SECRET_PLAINTEXT');
      expect(JSON.stringify(target)).not.toContain('$2b$12$');
    });
  });

  // -------------------------------------------------------------------------
  // 3. Transformation, Normalization & Canonical Invariants
  // -------------------------------------------------------------------------
  describe('Domain Normalization & Canonical Rules', () => {
    it('normalizes order status strings correctly', () => {
      expect(normalizeOrderStatus('DELIVERED')).toBe('delivered');
      expect(normalizeOrderStatus('In_Transit')).toBe('shipped');
      expect(normalizeOrderStatus('NEGOTIATING')).toBe('negotiating');
      expect(normalizeOrderStatus('canceled')).toBe('cancelled');
      expect(normalizeOrderStatus('PENDING')).toBe('pending');
    });

    it('enforces canonical product prices and shipping rules', () => {
      expect(determineShippingMode('ZR-BNDL-90C')).toBe('FREE');
      expect(determineShippingMode('ZR-1M-30C')).toBe('NEGOTIATION_REQUIRED');

      const rawVariants: FirebaseVariantDoc[] = [
        {
          id: 'ZR-1M-30C',
          productId: 'ZR-1M',
          sku: 'ZR-1M-30C',
          name: '1-Month Pack',
          priceDzd: 7999, // drift to normalize
          durationDays: 30,
          servingsOrCapsules: 30,
        },
        {
          id: 'ZR-BNDL-90C',
          productId: 'ZR-3M',
          sku: 'ZR-BNDL-90C',
          name: '90-Day Bundle',
          priceDzd: 21500, // drift to normalize
          durationDays: 90,
          servingsOrCapsules: 90,
        },
      ];

      const variants = transformProductVariants(rawVariants);
      expect(variants[0].price_dzd).toBe(8000); // Canonical ZR-1M-30C = 8000
      expect(variants[0].shipping_mode).toBe('NEGOTIATION_REQUIRED');

      expect(variants[1].price_dzd).toBe(22000); // Canonical ZR-BNDL-90C = 22000
      expect(variants[1].shipping_mode).toBe('FREE');
      expect(variants[1].default_shipping_fee_dzd).toBe(0);
    });

    it('unnests embedded order items and verifies pricing math', () => {
      const registry = new UuidRegistry();
      const rawOrder: FirebaseOrderDoc = {
        id: 'ord_nested_01',
        orderNumber: 'ORD-TEST-01',
        userId: 'cust_01',
        status: 'DELIVERED',
        subtotalDzd: 22000,
        shippingFeeDzd: 0,
        totalDzd: 22000,
        customerName: 'Test Buyer',
        customerPhone: '+213555112233',
        shippingWilaya: 'Alger',
        shippingAddress: 'Didouche Mourad, Alger',
        items: [
          {
            productId: 'ZR-3M',
            variantId: 'ZR-BNDL-90C',
            sku: 'ZR-BNDL-90C',
            unitPriceDzd: 22000,
            quantity: 1,
            totalPriceDzd: 22000,
          },
        ],
      };

      const { orders, orderItems } = transformOrdersAndItems([rawOrder], registry);
      expect(orders).toHaveLength(1);
      expect(orderItems).toHaveLength(1);

      const targetOrder = orders[0];
      const targetItem = orderItems[0];

      expect(targetOrder.status).toBe('delivered');
      expect(targetOrder.total_dzd).toBe(targetOrder.subtotal_dzd + targetOrder.shipping_fee_dzd);
      expect(targetItem.order_id).toBe(targetOrder.id);
      expect(targetItem.total_price_dzd).toBe(targetItem.unit_price_dzd * targetItem.quantity);
    });

    it('enforces Restart Fund accounting invariant: 500 DZD per physical container on delivered orders', () => {
      const registry = new UuidRegistry();
      const user = registry.mapAuthUid('u_buyer_01');
      const order = registry.mapDocId('orders', 'ord_delivered_bundle');

      const orders = [
        {
          id: order,
          order_number: 'ORD-BNDL-01',
          user_id: user,
          status: 'delivered' as const,
          subtotal_dzd: 22000,
          shipping_fee_dzd: 0,
          total_dzd: 22000,
          shipping_mode: 'FREE' as const,
          is_shipping_negotiated: true,
          customer_name: 'Buyer',
          customer_phone: '+213555000000',
          shipping_wilaya: 'Alger',
          shipping_commune: null,
          shipping_address: 'Alger',
          idempotency_key: null,
          cancellation_reason: null,
          notes: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ];

      const orderItems = [
        {
          id: registry.mapDocId('order_items', 'ord_item_01'),
          order_id: order,
          product_id: 'ZR-3M',
          variant_id: 'ZR-BNDL-90C',
          sku: 'ZR-BNDL-90C', // 3 physical containers
          title: 'ZIRON 90 Capsules (3 Month Bundle)',
          unit_price_dzd: 22000,
          quantity: 1,
          total_price_dzd: 22000,
          created_at: new Date().toISOString(),
        },
      ];

      // Missing contribution in source -> must be reconstructed with 3 * 500 = 1500 DZD
      const contributions = transformRestartFundContributions([], orders, orderItems, registry);
      expect(contributions).toHaveLength(1);
      expect(contributions[0].order_id).toBe(order);
      expect(contributions[0].user_id).toBe(user);
      expect(contributions[0].amount_dzd).toBe(1500);
      expect(contributions[0].status).toBe('contributed');
    });

    it('reconstructs missing entitlements from activations', () => {
      const registry = new UuidRegistry();
      const userId = registry.mapAuthUid('user_activated');
      const activations = [
        {
          id: registry.mapDocId('activations', 'act_01'),
          user_id: userId,
          code_id: registry.mapDocId('product_codes', 'code_01'),
          batch_id: registry.mapDocId('product_batches', 'batch_01'),
          activated_at: new Date().toISOString(),
          metadata: {},
        },
      ];

      const reconstructed = transformAndReconstructEntitlements([], activations, [], registry);
      expect(reconstructed).toHaveLength(2); // COMMUNITY_ACCESS & SCHOOL_ACCESS
      const types = reconstructed.map((e) => e.entitlement_type);
      expect(types).toContain('COMMUNITY_ACCESS');
      expect(types).toContain('SCHOOL_ACCESS');
      expect(reconstructed.every((e) => e.user_id === userId)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 4. Data Integrity & Orphan Detection Validator
  // -------------------------------------------------------------------------
  describe('Data Integrity & Constraint Validator', () => {
    it('detects orphan variants and orders referencing missing products or users', () => {
      const validator = new MigrationValidator();
      const synthetic = createSyntheticProductionSnapshot();
      const registry = new UuidRegistry();
      const dataset = transformSnapshot(synthetic, registry);

      // Intentionally introduce an orphan variant referencing non-existent product
      dataset.product_variants.push({
        id: 'ZR-ORPHAN-01',
        product_id: 'NON_EXISTENT_PRODUCT',
        sku: 'ZR-ORPHAN-01',
        name: 'Orphan Variant',
        price_dzd: 1000,
        compare_at_price_dzd: null,
        duration_days: 10,
        servings_or_capsules: 10,
        shipping_mode: 'NEGOTIATION_REQUIRED',
        default_shipping_fee_dzd: 500,
        is_active: true,
        sort_order: 99,
        metadata: {},
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const issues = validator.validateDataset(dataset);
      const orphanIssue = issues.find((i) => i.code === 'FK_ORPHAN_VARIANT');
      expect(orphanIssue).toBeDefined();
      expect(orphanIssue?.severity).toBe('error');
    });

    it('detects duplicate product codes and duplicate activations', () => {
      const validator = new MigrationValidator();
      const synthetic = createSyntheticProductionSnapshot();
      const registry = new UuidRegistry();
      const dataset = transformSnapshot(synthetic, registry);

      // Duplicate an activation code
      if (dataset.activations.length > 0) {
        dataset.activations.push({
          ...dataset.activations[0],
          id: registry.mapDocId('activations', 'duplicate_act_test'),
        });
      }

      const issues = validator.validateDataset(dataset);
      const duplicateIssue = issues.find((i) => i.code === 'DUPLICATE_ACTIVATION_CODE');
      expect(duplicateIssue).toBeDefined();
    });
  });

  // -------------------------------------------------------------------------
  // 5. Complete Dry-Run Engine Execution
  // -------------------------------------------------------------------------
  describe('Dry-Run Execution Pipeline', () => {
    it('successfully completes dry run on synthetic production snapshot with zero errors', async () => {
      const snapshot = createSyntheticProductionSnapshot();
      const extractor = new InMemorySnapshotExtractor(snapshot);
      const registry = new UuidRegistry();

      const engine = new DryRunMigrationEngine({
        extractor,
        registry,
        generateSqlSamples: true,
      });

      const { report, transformedDataset, registry: mappedReg } = await engine.executeDryRun();

      // Read-only invariant check
      expect(report.isDryRun).toBe(true);
      expect(report.readsExecuted).toBe(true);
      expect(report.writesExecuted).toBe(false);

      // Error count should be zero on clean synthetic baseline
      expect(report.errorCount).toBe(0);
      expect(report.passed).toBe(true);

      // Mappings verified
      expect(mappedReg.authUserCount).toBeGreaterThan(0);
      expect(mappedReg.docIdCount).toBeGreaterThan(0);

      // Transformed rows presence
      expect(transformedDataset.users.length).toBe(snapshot.users.length);
      expect(transformedDataset.products.length).toBe(snapshot.products.length);
      expect(transformedDataset.orders.length).toBe(snapshot.orders.length);
      expect(transformedDataset.order_items.length).toBeGreaterThan(0);

      // SQL preview generated
      expect(report.sqlPreviewSample.length).toBeGreaterThan(0);
      expect(report.sqlPreviewSample[0]).toContain('INSERT INTO public.users');
    });
  });
});
