import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import * as fs from 'fs';
import * as path from 'path';
import {
  isValidProductCodeFormat,
  normalizeProductCode,
  CROCKFORD_ALPHABET,
} from '@/lib/codes/productCodeGenerator';
import {
  setAdapterBackend,
} from '@/services/adapter/adapterConfig';
import { generateProductCodes } from '@/services/productCodeService';
import { SupabaseCommerceService } from '@/services/commerce/supabaseCommerceService';

describe('ZIRON Supabase Product Code Generation — Dedicated Test Suite', () => {
  let db: PGlite;

  const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');
  const ADMIN_ID = '99999999-9999-4999-9999-999999999999';
  const CUSTOMER_ID = '11111111-1111-4111-1111-111111111111';
  const TEST_BATCH_ID = 'b1111111-1111-4111-b111-111111111111';

  const asSuperuser = async () => {
    await db.query(`RESET request.jwt.claim.sub;`);
    await db.query(`RESET request.jwt.claim.role;`);
    await db.query(`SET ROLE postgres;`);
  };

  const asUser = async (userId: string | null, role = 'app_client') => {
    await db.query(`SET ROLE ${role};`);
    if (userId) {
      await db.query(`SET request.jwt.claim.sub = '${userId}';`);
    } else {
      await db.query(`SET request.jwt.claim.sub = '';`);
    }
  };

  beforeAll(async () => {
    db = new PGlite();

    // 1. Setup mock auth schema and functions
    await db.query(`CREATE SCHEMA IF NOT EXISTS auth;`);
    await db.query(`
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY,
        email TEXT NOT NULL,
        phone TEXT,
        raw_user_meta_data JSONB DEFAULT '{}'::jsonb
      );
    `);
    await db.query(`
      CREATE OR REPLACE FUNCTION auth.uid()
      RETURNS UUID
      LANGUAGE sql
      STABLE
      AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
    `);

    await db.query(`CREATE ROLE anon;`);
    await db.query(`CREATE ROLE authenticated;`);
    await db.query(`CREATE ROLE service_role;`);
    await db.query(`CREATE USER app_client WITH NOSUPERUSER;`);
    await db.query(`GRANT ALL ON SCHEMA public, auth TO app_client, authenticated, anon, service_role;`);

    // 2. Load and execute migrations 01 to 09 in strict order
    const migrationFiles = [
      '20261013000001_initial_schema.sql',
      '20261013000002_functions_and_triggers.sql',
      '20261013000003_rls_policies.sql',
      '20261013000004_indexes.sql',
      '20261013000005_auth_bridge_and_hooks.sql',
      '20261013000006_core_backend_operations.sql',
      '20261013000007_admin_role_governance.sql',
      '20261013000008_user_profile_extensions.sql',
      '20261013000009_product_code_generation.sql',
    ];

    for (const file of migrationFiles) {
      const filePath = path.join(MIGRATIONS_DIR, file);
      const sql = fs.readFileSync(filePath, 'utf-8');
      await db.exec(sql);
    }

    await db.query(`GRANT ALL ON ALL TABLES IN SCHEMA public TO app_client, authenticated, service_role;`);
    await db.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_client, authenticated, service_role;`);

    // 3. Seed test users (Admin and Customer)
    await asSuperuser();
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES
      ('${ADMIN_ID}', 'admin@virexon.dz'),
      ('${CUSTOMER_ID}', 'customer@virexon.dz')
      ON CONFLICT DO NOTHING;

      INSERT INTO public.users (id, email, full_name, roles, status) VALUES
      ('${ADMIN_ID}', 'admin@virexon.dz', 'Dr. Farouk Hadj', ARRAY['admin'::user_role], 'active'),
      ('${CUSTOMER_ID}', 'customer@virexon.dz', 'Samir Benali', ARRAY['customer'::user_role], 'active')
      ON CONFLICT (id) DO UPDATE SET
        roles = EXCLUDED.roles,
        full_name = EXCLUDED.full_name;

      INSERT INTO public.product_batches (id, batch_number, sku, total_quantity, active_count, status)
      VALUES ('${TEST_BATCH_ID}', 'BATCH-2026-PH01', 'ZR-PH01-30C', 100, 0, 'released')
      ON CONFLICT DO NOTHING;
    `);
  });

  describe('1. Server-Authoritative Database RPC (public.generate_product_codes)', () => {
    it('1. Authorized staff can generate the requested number of codes', async () => {
      await asUser(ADMIN_ID);
      const res = await db.query(
        `SELECT public.generate_product_codes('${TEST_BATCH_ID}', 'ZR-PH01-30C', 10) as r;`
      );
      const result = (res.rows[0] as any).r;

      expect(result.success).toBe(true);
      expect(result.quantity).toBe(10);
      expect(result.codes).toHaveLength(10);
      expect(result.batch_id).toBe(TEST_BATCH_ID);
      expect(result.batch_number).toBe('BATCH-2026-PH01');
      expect(result.product_sku).toBe('ZR-PH01-30C');

      // Verify active_count in public.product_batches was incremented
      const batchCheck = await db.query(
        `SELECT active_count, total_quantity FROM public.product_batches WHERE id = '${TEST_BATCH_ID}';`
      );
      expect((batchCheck.rows[0] as any).active_count).toBe(10);
    });

    it('2. Unauthorized/customer callers are rejected', async () => {
      await asUser(CUSTOMER_ID);
      await expect(
        db.query(`SELECT public.generate_product_codes('${TEST_BATCH_ID}', 'ZR-PH01-30C', 5);`)
      ).rejects.toThrow(/Permission denied/i);
    });

    it('3. Unauthenticated callers are rejected', async () => {
      await asSuperuser();
      await db.query(`RESET request.jwt.claim.sub;`);
      await db.query(`SET ROLE anon;`);
      await expect(
        db.query(`SELECT public.generate_product_codes('${TEST_BATCH_ID}', 'ZR-PH01-30C', 5);`)
      ).rejects.toThrow();
    });

    it('4. Generated codes conform strictly to the existing human-readable Crockford Base32 format', async () => {
      await asUser(ADMIN_ID);
      const res = await db.query(
        `SELECT public.generate_product_codes('${TEST_BATCH_ID}', 'ZR-PH02-30C', 15) as r;`
      );
      const result = (res.rows[0] as any).r;

      for (const code of result.codes) {
        expect(isValidProductCodeFormat(code)).toBe(true);
        expect(code.startsWith('ZR-PH02-')).toBe(true);

        // Verify Crockford Alphabet: only 2-9, A-Z excluding I, L, O, U
        const stripped = code.replace(/[^A-Z0-9]/g, '');
        for (const char of stripped) {
          expect(CROCKFORD_ALPHABET + 'ZRPH02').toContain(char);
          expect(['I', 'L', 'O', 'U']).not.toContain(char);
        }
      }
    });

    it('5. Generated codes are strictly unique and do not produce duplicate collisions', async () => {
      await asUser(ADMIN_ID);
      const res = await db.query(
        `SELECT public.generate_product_codes('${TEST_BATCH_ID}', 'ZR-BNDL-90C', 50) as r;`
      );
      const result = (res.rows[0] as any).r;
      const codes: string[] = result.codes;

      const uniqueSet = new Set(codes.map(normalizeProductCode));
      expect(uniqueSet.size).toBe(50);

      // Verify records in database
      const dbRows = await db.query(
        `SELECT normalized_code, code_hash FROM public.product_codes WHERE normalized_code = ANY($1);`,
        [codes]
      );
      expect(dbRows.rows).toHaveLength(50);
    });

    it('6. Generated codes have the correct initial status "active" and reference correct batch', async () => {
      await asUser(ADMIN_ID);
      const res = await db.query(
        `SELECT public.generate_product_codes('${TEST_BATCH_ID}', 'ZR-PH03-30C', 5) as r;`
      );
      const result = (res.rows[0] as any).r;
      const firstCode = result.codes[0];

      const dbCode = await db.query(
        `SELECT * FROM public.product_codes WHERE normalized_code = '${firstCode}';`
      );
      const row = dbCode.rows[0] as any;

      expect(row.status).toBe('active');
      expect(row.batch_id).toBe(TEST_BATCH_ID);
      expect(row.assigned_user_id).toBeNull();
      expect(row.claimed_by_user_id).toBeNull();
      expect(row.claimed_at).toBeNull();
      expect(row.code_hash).toBeDefined();
    });

    it('7. Emits authoritative audit log into public.audit_logs', async () => {
      await asUser(ADMIN_ID);
      await db.query(
        `SELECT public.generate_product_codes('${TEST_BATCH_ID}', 'ZR-PH01-30C', 3);`
      );

      const logs = await db.query(`
        SELECT * FROM public.audit_logs
        WHERE action = 'PRODUCT_CODES_GENERATED' AND resource_id = '${TEST_BATCH_ID}'
        ORDER BY created_at DESC LIMIT 1;
      `);
      expect(logs.rows).toHaveLength(1);
      const log = logs.rows[0] as any;
      expect(log.actor_id).toBe(ADMIN_ID);
      expect(log.new_state.quantity).toBe(3);
    });

    it('8. Existing claim_product_code_and_activate RPC can immediately claim a generated code', async () => {
      // 1. Admin generates code
      await asUser(ADMIN_ID);
      const genRes = await db.query(
        `SELECT public.generate_product_codes('${TEST_BATCH_ID}', 'ZR-PH01-30C', 1) as r;`
      );
      const generatedCode = (genRes.rows[0] as any).r.codes[0];

      // 2. Customer activates the generated code
      await asUser(CUSTOMER_ID);
      const actRes = await db.query(
        `SELECT public.claim_product_code_and_activate('${generatedCode}') as res;`
      );
      const activation = (actRes.rows[0] as any).res;

      expect(activation.success).toBe(true);
      expect(activation.community_access).toBe(true);

      // Verify code status in database is now 'claimed' (via staff role as RLS strictly prevents customers from querying product_codes)
      await asUser(ADMIN_ID);
      const updatedCode = await db.query(
        `SELECT status, claimed_by_user_id, claimed_at FROM public.product_codes WHERE normalized_code = '${generatedCode}';`
      );
      const codeRow = updatedCode.rows[0] as any;
      expect(codeRow.status).toBe('claimed');
      expect(codeRow.claimed_by_user_id).toBe(CUSTOMER_ID);
      expect(codeRow.claimed_at).not.toBeNull();
    });

    it('9. Validates input bounds (quantity 1-500, non-existent batch, invalid SKU)', async () => {
      await asUser(ADMIN_ID);

      // Quantity < 1
      await expect(
        db.query(`SELECT public.generate_product_codes('${TEST_BATCH_ID}', 'ZR-PH01-30C', 0);`)
      ).rejects.toThrow(/Quantity must be an integer between 1 and 500/i);

      // Quantity > 500
      await expect(
        db.query(`SELECT public.generate_product_codes('${TEST_BATCH_ID}', 'ZR-PH01-30C', 501);`)
      ).rejects.toThrow(/Quantity must be an integer between 1 and 500/i);

      // Invalid SKU
      await expect(
        db.query(`SELECT public.generate_product_codes('${TEST_BATCH_ID}', 'INVALID_SKU_UNKNOWN', 5);`)
      ).rejects.toThrow(/Invalid product SKU/i);

      // Non-existent batch
      await expect(
        db.query(`SELECT public.generate_product_codes('00000000-0000-0000-0000-000000000000', 'ZR-PH01-30C', 5);`)
      ).rejects.toThrow(/Batch not found/i);
    });
  });

  describe('2. Frontend Service Wrapper (generateProductCodes in productCodeService)', () => {
    beforeEach(() => {
      vi.restoreAllMocks();
      setAdapterBackend('auto');
    });

    afterEach(() => {
      setAdapterBackend('auto');
    });

    it('delegates to Supabase RPC when Supabase is active', async () => {
      setAdapterBackend('supabase');

      const rpcSpy = vi.spyOn(SupabaseCommerceService, 'generateProductCodes').mockResolvedValueOnce({
        success: true,
        batchId: TEST_BATCH_ID,
        batchNumber: 'BATCH-2026-PH01',
        productSku: 'ZR-PH01-30C',
        quantity: 5,
        codes: [
          'ZR-PH01-7K9A-3F2W-M8PX',
          'ZR-PH01-8N4B-2V9C-K5TY',
          'ZR-PH01-3M8D-6X1R-P4WQ',
          'ZR-PH01-9Q2E-7Z4S-H8VJ',
          'ZR-PH01-5W1F-8Y3K-N2BL',
        ],
      });

      const res = await generateProductCodes({
        batchId: TEST_BATCH_ID,
        productSku: 'ZR-PH01-30C',
        quantity: 5,
      });

      expect(rpcSpy).toHaveBeenCalledWith({
        batchId: TEST_BATCH_ID,
        productSku: 'ZR-PH01-30C',
        quantity: 5,
      });
      expect(res.success).toBe(true);
      expect(res.codes).toHaveLength(5);
      expect(res.batchNumber).toBe('BATCH-2026-PH01');
    });
  });
});
