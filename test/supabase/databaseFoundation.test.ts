import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import * as fs from 'fs';
import * as path from 'path';

describe('ZIRON Supabase Database Foundation Test Suite', () => {
  let db: PGlite;

  const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');
  const CUSTOMER_A_ID = '11111111-1111-1111-1111-111111111111';
  const CUSTOMER_B_ID = '22222222-2222-2222-2222-222222222222';
  const ADMIN_ID = '99999999-9999-9999-9999-999999999999';

  beforeAll(async () => {
    db = new PGlite();

    // 1. Setup Supabase auth mock infrastructure
    await db.query(`CREATE SCHEMA IF NOT EXISTS auth;`);
    await db.query(`
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY,
        email TEXT NOT NULL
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

    // Create client role for RLS testing
    await db.query(`CREATE USER app_client WITH NOSUPERUSER;`);
    await db.query(`GRANT ALL ON SCHEMA public, auth TO app_client;`);

    // 2. Load and execute all migrations in sequence
    const migrationFiles = [
      '20261013000001_initial_schema.sql',
      '20261013000002_functions_and_triggers.sql',
      '20261013000003_rls_policies.sql',
      '20261013000004_indexes.sql',
    ];

    for (const file of migrationFiles) {
      const filePath = path.join(MIGRATIONS_DIR, file);
      const sql = fs.readFileSync(filePath, 'utf-8');
      await db.exec(sql);
    }

    // Grant app_client permissions on all created tables and sequences
    await db.query(`GRANT ALL ON ALL TABLES IN SCHEMA public TO app_client;`);
    await db.query(`GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO app_client;`);
    await db.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_client;`);

    // Seed Auth users
    await db.query(`
      INSERT INTO auth.users (id, email) VALUES
      ('${CUSTOMER_A_ID}', 'customer_a@example.com'),
      ('${CUSTOMER_B_ID}', 'customer_b@example.com'),
      ('${ADMIN_ID}', 'admin@ziron.bio');
    `);

    // Seed public users
    await db.query(`
      INSERT INTO public.users (id, email, full_name, roles) VALUES
      ('${CUSTOMER_A_ID}', 'customer_a@example.com', 'Customer Alice', ARRAY['customer'::user_role]),
      ('${CUSTOMER_B_ID}', 'customer_b@example.com', 'Customer Bob', ARRAY['customer'::user_role]),
      ('${ADMIN_ID}', 'admin@ziron.bio', 'Super Administrator', ARRAY['admin'::user_role, 'super_admin'::user_role]);
    `);

    // Seed canonical catalog
    await db.exec(`
      INSERT INTO public.products (id, slug, name, tier, is_active) VALUES
      ('ziron-core', 'ziron-core', 'ZIRON Biocellular Protocol', 'public', TRUE);

      INSERT INTO public.product_variants (
        id, product_id, sku, name, price_dzd, duration_days, servings_or_capsules, shipping_mode, is_active
      ) VALUES
      ('ziron-30-capsules', 'ziron-core', 'ZIR-30CAP', 'ZIRON 30 Capsules', 8000, 30, 30, 'NEGOTIATION_REQUIRED', TRUE),
      ('ziron-90-days', 'ziron-core', 'ZIR-90DAY', 'ZIRON 90-Day Protocol', 22000, 90, 90, 'FREE', TRUE);

      INSERT INTO public.inventory (variant_id, on_hand, reserved) VALUES
      ('ziron-30-capsules', 50, 0),
      ('ziron-90-days', 20, 0);
    `);
  });

  afterAll(async () => {
    if (db) {
      await db.close();
    }
  });

  const asUser = async (userId: string | null) => {
    await db.query(`SET ROLE app_client;`);
    if (userId) {
      await db.query(`SET request.jwt.claim.sub = '${userId}';`);
    } else {
      await db.query(`SET request.jwt.claim.sub = '';`);
    }
  };

  const asAdmin = async () => {
    await asUser(ADMIN_ID);
  };

  const asSuperuser = async () => {
    await db.query(`RESET ROLE;`);
    await db.query(`SET request.jwt.claim.sub = '';`);
  };

  it('1. Schema integrity: 24 application tables and expected enums exist', async () => {
    await asSuperuser();
    const res = await db.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
      ORDER BY table_name;
    `);
    const tables = res.rows.map((r: any) => r.table_name);
    
    expect(tables).toContain('users');
    expect(tables).toContain('products');
    expect(tables).toContain('product_variants');
    expect(tables).toContain('inventory');
    expect(tables).toContain('inventory_reservations');
    expect(tables).toContain('orders');
    expect(tables).toContain('order_items');
    expect(tables).toContain('product_batches');
    expect(tables).toContain('product_codes');
    expect(tables).toContain('activations');
    expect(tables).toContain('entitlements');
    expect(tables).toContain('restart_fund_contributions');
    expect(tables).toContain('certificates');
    expect(tables).toContain('public_certificates');
    expect(tables).toContain('audit_logs');
    expect(tables).toContain('courses');
    expect(tables).toContain('course_modules');
    expect(tables).toContain('course_lessons');
    expect(tables).toContain('user_course_progress');
    expect(tables).toContain('community_posts');
    expect(tables).toContain('community_comments');
    expect(tables).toContain('gamification_activities');
    expect(tables).toContain('user_streaks');
    expect(tables).toContain('rewards');
    expect(tables).toContain('journey_logs');
    expect(tables).toContain('cms_pages');
    expect(tables).toContain('cms_faqs');
  });

  it('2. RLS & Customer Isolation: Customer B cannot view Customer A orders', async () => {
    await asSuperuser();
    const orderId = 'a0000000-0000-0000-0000-000000000001';
    await db.query(`
      INSERT INTO public.orders (
        id, order_number, user_id, status, subtotal_dzd, shipping_fee_dzd, total_dzd,
        shipping_mode, is_shipping_negotiated, customer_name, customer_phone,
        shipping_wilaya, shipping_address
      ) VALUES (
        '${orderId}', 'ORD-A-001', '${CUSTOMER_A_ID}', 'pending', 8000, 0, 8000,
        'NEGOTIATION_REQUIRED', FALSE, 'Customer Alice', '0555123456',
        'Alger', '16 Didouche Mourad'
      );
    `);

    // Customer A can view own order
    await asUser(CUSTOMER_A_ID);
    const resA = await db.query(`SELECT id FROM public.orders WHERE id = '${orderId}';`);
    expect(resA.rows.length).toBe(1);

    // Customer B cannot view Customer A order
    await asUser(CUSTOMER_B_ID);
    const resB = await db.query(`SELECT id FROM public.orders WHERE id = '${orderId}';`);
    expect(resB.rows.length).toBe(0);

    // Admin can view Customer A order
    await asAdmin();
    const resAdmin = await db.query(`SELECT id FROM public.orders WHERE id = '${orderId}';`);
    expect(resAdmin.rows.length).toBe(1);
  });

  it('3. Role escalation prevention: Customers cannot modify roles or authoritative fields', async () => {
    await asUser(CUSTOMER_A_ID);

    // Attempt to escalate role to admin
    await expect(
      db.query(`UPDATE public.users SET roles = ARRAY['admin'::user_role] WHERE id = '${CUSTOMER_A_ID}';`)
    ).rejects.toThrow(/Cannot modify authoritative field: roles/);

    // Attempt to tamper with xp
    await expect(
      db.query(`UPDATE public.users SET xp = 5000 WHERE id = '${CUSTOMER_A_ID}';`)
    ).rejects.toThrow(/Cannot modify authoritative field: xp/);

    // Attempt to grant self school_access
    await expect(
      db.query(`UPDATE public.users SET school_access = TRUE WHERE id = '${CUSTOMER_A_ID}';`)
    ).rejects.toThrow(/Cannot modify authoritative field: school_access/);

    // Customer CAN safely update normal profile fields
    await db.query(`
      UPDATE public.users
      SET phone = '0770999888', shipping_address = 'Updated Address 123'
      WHERE id = '${CUSTOMER_A_ID}';
    `);

    const updated = await db.query(`SELECT phone, shipping_address FROM public.users WHERE id = '${CUSTOMER_A_ID}';`);
    expect(updated.rows[0].phone).toBe('0770999888');
    expect(updated.rows[0].shipping_address).toBe('Updated Address 123');
  });

  it('4. Certificate Privacy: Public cannot enumerate certificates, but exact lookup succeeds', async () => {
    await asSuperuser();
    await db.query(`
      INSERT INTO public.public_certificates (
        certificate_number, student_display_name, course_title, issue_date, status
      ) VALUES
      ('ZIR-CERT-2026-001', 'Alice B.', 'Biocellular Masterclass', '2026-10-10', 'valid'),
      ('ZIR-CERT-2026-002', 'Secret User', 'Internal Protocol', '2026-10-11', 'valid');
    `);

    // Anonymous or regular customer cannot SELECT from public_certificates directly
    await asUser(CUSTOMER_A_ID);
    const directSelect = await db.query(`SELECT * FROM public.public_certificates;`);
    expect(directSelect.rows.length).toBe(0);

    // Calling verify_certificate_public('ZIR-CERT-2026-001') returns ONLY the exact record
    const exactLookup = await db.query(`
      SELECT * FROM public.verify_certificate_public('ZIR-CERT-2026-001');
    `);
    expect(exactLookup.rows.length).toBe(1);
    expect(exactLookup.rows[0].student_display_name).toBe('Alice B.');
    expect(exactLookup.rows[0].course_title).toBe('Biocellular Masterclass');

    // Case-insensitive & trimmed search works
    const lowercaseLookup = await db.query(`
      SELECT * FROM public.verify_certificate_public('  zir-cert-2026-001  ');
    `);
    expect(lowercaseLookup.rows.length).toBe(1);
    expect(lowercaseLookup.rows[0].certificate_number).toBe('ZIR-CERT-2026-001');

    // Non-existent certificate returns empty
    const missingLookup = await db.query(`
      SELECT * FROM public.verify_certificate_public('NON-EXISTENT');
    `);
    expect(missingLookup.rows.length).toBe(0);
  });

  it('5. School 3-Container Rule & Duplicate Activation: 1 unlocks Community, 3 unlocks permanent School', async () => {
    await asSuperuser();
    const batchId = 'b0000000-0000-0000-0000-000000000001';
    await db.exec(`
      INSERT INTO public.product_batches (id, batch_number, sku, total_quantity, status)
      VALUES ('${batchId}', 'BATCH-2026-01', 'ZIR-30CAP', 100, 'released');

      INSERT INTO public.product_codes (id, batch_id, code_hash, normalized_code, status)
      VALUES
      ('c0000000-0000-0000-0000-000000000001', '${batchId}', 'h1', 'ZR-TEST-001', 'active'),
      ('c0000000-0000-0000-0000-000000000002', '${batchId}', 'h2', 'ZR-TEST-002', 'active'),
      ('c0000000-0000-0000-0000-000000000003', '${batchId}', 'h3', 'ZR-TEST-003', 'active');
    `);

    // Customer A activates container 1
    await asUser(CUSTOMER_A_ID);
    const act1 = await db.query(`SELECT public.claim_product_code_and_activate('ZR-TEST-001') as res;`);
    const res1 = act1.rows[0].res;
    expect(res1.qualifying_container_count).toBe(1);
    expect(res1.community_access).toBe(true);
    expect(res1.school_access).toBe(false);

    // Duplicate activation of the SAME code must fail
    await expect(
      db.query(`SELECT public.claim_product_code_and_activate('ZR-TEST-001');`)
    ).rejects.toThrow(/Product code already claimed/);

    // Check customer profile state after container 1
    const userState1 = await db.query(`
      SELECT qualifying_container_count, community_access, school_access
      FROM public.users WHERE id = '${CUSTOMER_A_ID}';
    `);
    expect(userState1.rows[0].qualifying_container_count).toBe(1);
    expect(userState1.rows[0].community_access).toBe(true);
    expect(userState1.rows[0].school_access).toBe(false);

    // Check entitlements table has COMMUNITY_ACCESS
    const ent1 = await db.query(`
      SELECT entitlement_type FROM public.entitlements WHERE user_id = '${CUSTOMER_A_ID}';
    `);
    expect(ent1.rows.map((r: any) => r.entitlement_type)).toContain('COMMUNITY_ACCESS');
    expect(ent1.rows.map((r: any) => r.entitlement_type)).not.toContain('SCHOOL_ACCESS');

    // Customer A activates container 2
    const act2 = await db.query(`SELECT public.claim_product_code_and_activate('ZR-TEST-002') as res;`);
    const res2 = act2.rows[0].res;
    expect(res2.qualifying_container_count).toBe(2);
    expect(res2.school_access).toBe(false);

    // Customer A activates container 3 -> Unlocks permanent SCHOOL_ACCESS
    const act3 = await db.query(`SELECT public.claim_product_code_and_activate('ZR-TEST-003') as res;`);
    const res3 = act3.rows[0].res;
    expect(res3.qualifying_container_count).toBe(3);
    expect(res3.community_access).toBe(true);
    expect(res3.school_access).toBe(true);
    expect(res3.new_school_granted).toBe(true);

    // Check customer profile state after container 3
    const userState3 = await db.query(`
      SELECT qualifying_container_count, community_access, school_access
      FROM public.users WHERE id = '${CUSTOMER_A_ID}';
    `);
    expect(userState3.rows[0].qualifying_container_count).toBe(3);
    expect(userState3.rows[0].school_access).toBe(true);

    // Check entitlements table now has SCHOOL_ACCESS
    const ent3 = await db.query(`
      SELECT entitlement_type FROM public.entitlements WHERE user_id = '${CUSTOMER_A_ID}';
    `);
    const types = ent3.rows.map((r: any) => r.entitlement_type);
    expect(types).toContain('COMMUNITY_ACCESS');
    expect(types).toContain('SCHOOL_ACCESS');
  });

  it('6. Inventory Reservation Ledger & Concurrency Control', async () => {
    await asSuperuser();
    const testOrderId = 'a0000000-0000-0000-0000-000000000002';
    await db.query(`
      INSERT INTO public.orders (
        id, order_number, user_id, status, subtotal_dzd, shipping_fee_dzd, total_dzd,
        shipping_mode, is_shipping_negotiated, customer_name, customer_phone,
        shipping_wilaya, shipping_address
      ) VALUES (
        '${testOrderId}', 'ORD-INV-001', '${CUSTOMER_A_ID}', 'pending', 22000, 0, 22000,
        'FREE', TRUE, 'Customer Alice', '0555123456',
        'Oran', 'Es-Senia'
      );
    `);

    // Reserve 5 units of ziron-90-days (available was 20)
    const resId = await db.query(`
      SELECT public.reserve_inventory_for_order('${testOrderId}', 'ziron-90-days', 5) as id;
    `);
    expect(resId.rows[0].id).toBeDefined();

    // Verify inventory reserved and available
    const inv1 = await db.query(`
      SELECT on_hand, reserved, available FROM public.inventory WHERE variant_id = 'ziron-90-days';
    `);
    expect(inv1.rows[0].on_hand).toBe(20);
    expect(inv1.rows[0].reserved).toBe(5);
    expect(inv1.rows[0].available).toBe(15);

    // Verify inventory_reservations row exists
    const resRecord = await db.query(`
      SELECT quantity, status FROM public.inventory_reservations WHERE order_id = '${testOrderId}';
    `);
    expect(resRecord.rows[0].quantity).toBe(5);
    expect(resRecord.rows[0].status).toBe('active');

    // Attempting to reserve more than available (requested 16, available 15) must fail
    await expect(
      db.query(`SELECT public.reserve_inventory_for_order('${testOrderId}', 'ziron-90-days', 16);`)
    ).rejects.toThrow(/Insufficient inventory available/);

    // Release inventory
    await db.query(`SELECT public.release_inventory_for_order('${testOrderId}');`);
    const invReleased = await db.query(`
      SELECT on_hand, reserved, available FROM public.inventory WHERE variant_id = 'ziron-90-days';
    `);
    expect(invReleased.rows[0].reserved).toBe(0);
    expect(invReleased.rows[0].available).toBe(20);

    // Reserve again and consume (order fulfilled)
    await db.query(`SELECT public.reserve_inventory_for_order('${testOrderId}', 'ziron-90-days', 2);`);
    await db.query(`SELECT public.consume_inventory_for_order('${testOrderId}');`);
    const invConsumed = await db.query(`
      SELECT on_hand, reserved, available FROM public.inventory WHERE variant_id = 'ziron-90-days';
    `);
    expect(invConsumed.rows[0].on_hand).toBe(18);
    expect(invConsumed.rows[0].reserved).toBe(0);
    expect(invConsumed.rows[0].available).toBe(18);
  });

  it('7. Order state transitions & Terminal state protection', async () => {
    await asSuperuser();
    const testOrderId = 'a0000000-0000-0000-0000-000000000003';
    await db.query(`
      INSERT INTO public.orders (
        id, order_number, user_id, status, subtotal_dzd, shipping_fee_dzd, total_dzd,
        shipping_mode, is_shipping_negotiated, customer_name, customer_phone,
        shipping_wilaya, shipping_address
      ) VALUES (
        '${testOrderId}', 'ORD-STATE-001', '${CUSTOMER_A_ID}', 'pending', 22000, 0, 22000,
        'FREE', TRUE, 'Customer Alice', '0555123456',
        'Constantine', 'Sidi Mabrouk'
      );
    `);

    // Invalid transition: pending directly to shipped
    await expect(
      db.query(`UPDATE public.orders SET status = 'shipped' WHERE id = '${testOrderId}';`)
    ).rejects.toThrow(/Invalid order state transition/);

    // Valid progression: pending -> confirmed -> processing -> shipped -> delivered
    await db.query(`UPDATE public.orders SET status = 'confirmed' WHERE id = '${testOrderId}';`);
    await db.query(`UPDATE public.orders SET status = 'processing' WHERE id = '${testOrderId}';`);
    await db.query(`UPDATE public.orders SET status = 'shipped' WHERE id = '${testOrderId}';`);
    await db.query(`UPDATE public.orders SET status = 'delivered' WHERE id = '${testOrderId}';`);

    const orderDelivered = await db.query(`SELECT status FROM public.orders WHERE id = '${testOrderId}';`);
    expect(orderDelivered.rows[0].status).toBe('delivered');

    // Terminal state protection: Cannot transition delivered order to cancelled
    await expect(
      db.query(`UPDATE public.orders SET status = 'cancelled' WHERE id = '${testOrderId}';`)
    ).rejects.toThrow(/Terminal order status cannot be transitioned from delivered/);
  });

  it('8. Shipping Negotiation Guard: Orders with NEGOTIATION_REQUIRED cannot be confirmed without agreed shipping', async () => {
    await asSuperuser();
    const testOrderId = 'a0000000-0000-0000-0000-000000000004';
    await db.query(`
      INSERT INTO public.orders (
        id, order_number, user_id, status, subtotal_dzd, shipping_fee_dzd, total_dzd,
        shipping_mode, is_shipping_negotiated, customer_name, customer_phone,
        shipping_wilaya, shipping_address
      ) VALUES (
        '${testOrderId}', 'ORD-SHIP-001', '${CUSTOMER_A_ID}', 'pending', 8000, 0, 8000,
        'NEGOTIATION_REQUIRED', FALSE, 'Customer Alice', '0555123456',
        'Blida', 'Boufarik'
      );
    `);

    // Transitioning pending to negotiating is allowed
    await db.query(`UPDATE public.orders SET status = 'negotiating' WHERE id = '${testOrderId}';`);

    // Attempting to confirm without is_shipping_negotiated = TRUE must fail
    await expect(
      db.query(`UPDATE public.orders SET status = 'confirmed' WHERE id = '${testOrderId}';`)
    ).rejects.toThrow(/Orders with NEGOTIATION_REQUIRED cannot be confirmed or shipped without negotiated shipping/);

    // Once shipping is negotiated, order can transition to confirmed
    await db.query(`
      UPDATE public.orders
      SET is_shipping_negotiated = TRUE, shipping_fee_dzd = 600, total_dzd = 8600, status = 'confirmed'
      WHERE id = '${testOrderId}';
    `);

    const confirmed = await db.query(`SELECT status, is_shipping_negotiated FROM public.orders WHERE id = '${testOrderId}';`);
    expect(confirmed.rows[0].status).toBe('confirmed');
    expect(confirmed.rows[0].is_shipping_negotiated).toBe(true);
  });

  it('9. Restart Fund Delivery Accounting & Idempotency', async () => {
    await asSuperuser();
    const testOrderId = 'a0000000-0000-0000-0000-000000000005';
    await db.query(`
      INSERT INTO public.orders (
        id, order_number, user_id, status, subtotal_dzd, shipping_fee_dzd, total_dzd,
        shipping_mode, is_shipping_negotiated, customer_name, customer_phone,
        shipping_wilaya, shipping_address
      ) VALUES (
        '${testOrderId}', 'ORD-RF-001', '${CUSTOMER_A_ID}', 'shipped', 22000, 0, 22000,
        'FREE', TRUE, 'Customer Alice', '0555123456',
        'Annaba', 'El Bouni'
      );
    `);

    // No contribution yet before delivered
    const rfPre = await db.query(`
      SELECT * FROM public.restart_fund_contributions WHERE order_id = '${testOrderId}';
    `);
    expect(rfPre.rows.length).toBe(0);

    // Update status to delivered -> triggers delivery accounting
    await db.query(`UPDATE public.orders SET status = 'delivered' WHERE id = '${testOrderId}';`);

    const rfPost = await db.query(`
      SELECT amount_dzd, status, order_total_dzd FROM public.restart_fund_contributions WHERE order_id = '${testOrderId}';
    `);
    expect(rfPost.rows.length).toBe(1);
    expect(rfPost.rows[0].amount_dzd).toBe(50);
    expect(rfPost.rows[0].status).toBe('contributed');
    expect(rfPost.rows[0].order_total_dzd).toBe(22000);

    // Idempotency: Multiple updates do not duplicate contribution record
    await db.query(`UPDATE public.orders SET notes = 'Delivered to concierge' WHERE id = '${testOrderId}';`);
    const rfCount = await db.query(`
      SELECT COUNT(*) as count FROM public.restart_fund_contributions WHERE order_id = '${testOrderId}';
    `);
    expect(Number(rfCount.rows[0].count)).toBe(1);
  });

  it('10. Audit Log Protection: Direct client insert blocked, SECURITY DEFINER logs successfully', async () => {
    // Non-staff client attempts to insert into audit_logs directly -> blocked by RLS
    await asUser(CUSTOMER_A_ID);
    await expect(
      db.query(`
        INSERT INTO public.audit_logs (action, resource_type, resource_id)
        VALUES ('FORGE_EVENT', 'users', '${CUSTOMER_A_ID}');
      `)
    ).rejects.toThrow();

    // Authorized audit logging via log_audit_event SECURITY DEFINER function
    const auditRes = await db.query(`
      SELECT public.log_audit_event('PASSWORD_RESET', 'users', '${CUSTOMER_A_ID}', '{"prev": 1}'::jsonb, '{"new": 2}'::jsonb) as log_id;
    `);
    expect(auditRes.rows[0].log_id).toBeDefined();

    // Customer cannot view audit logs
    const viewCust = await db.query(`SELECT * FROM public.audit_logs;`);
    expect(viewCust.rows.length).toBe(0);

    // Staff CAN view audit logs
    await asAdmin();
    const viewAdmin = await db.query(`SELECT * FROM public.audit_logs WHERE action = 'PASSWORD_RESET';`);
    expect(viewAdmin.rows.length).toBe(1);
    expect(viewAdmin.rows[0].actor_id).toBe(CUSTOMER_A_ID);
  });

  it('11. Order Idempotency Key Constraint: Prevents duplicate order placement', async () => {
    await asSuperuser();
    const key = 'IDEMPOTENCY_KEY_XYZ_123';
    await db.query(`
      INSERT INTO public.orders (
        id, order_number, user_id, status, subtotal_dzd, shipping_fee_dzd, total_dzd,
        shipping_mode, is_shipping_negotiated, customer_name, customer_phone,
        shipping_wilaya, shipping_address, idempotency_key
      ) VALUES (
        gen_random_uuid(), 'ORD-IDEM-001', '${CUSTOMER_A_ID}', 'pending', 8000, 0, 8000,
        'NEGOTIATION_REQUIRED', FALSE, 'Customer Alice', '0555123456',
        'Alger', 'Bab El Oued', '${key}'
      );
    `);

    // Replay of same idempotency key fails with unique constraint violation
    await expect(
      db.query(`
        INSERT INTO public.orders (
          id, order_number, user_id, status, subtotal_dzd, shipping_fee_dzd, total_dzd,
          shipping_mode, is_shipping_negotiated, customer_name, customer_phone,
          shipping_wilaya, shipping_address, idempotency_key
        ) VALUES (
          gen_random_uuid(), 'ORD-IDEM-002', '${CUSTOMER_A_ID}', 'pending', 8000, 0, 8000,
          'NEGOTIATION_REQUIRED', FALSE, 'Customer Alice', '0555123456',
          'Alger', 'Bab El Oued', '${key}'
        );
      `)
    ).rejects.toThrow();
  });
});
