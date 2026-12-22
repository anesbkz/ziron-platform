import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import * as fs from 'fs';
import * as path from 'path';

describe('ZIRON Supabase Phase 4 — Core Trusted Backend Operations Test Suite', () => {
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
        email TEXT NOT NULL,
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

    // Create client role for testing RLS and function execution
    await db.query(`CREATE ROLE anon;`);
    await db.query(`CREATE ROLE authenticated;`);
    await db.query(`CREATE ROLE service_role;`);
    await db.query(`CREATE USER app_client WITH NOSUPERUSER;`);
    await db.query(`GRANT ALL ON SCHEMA public, auth TO app_client, authenticated, anon, service_role;`);

    // 2. Load and execute all migrations in sequence (01 to 06)
    const migrationFiles = [
      '20261013000001_initial_schema.sql',
      '20261013000002_functions_and_triggers.sql',
      '20261013000003_rls_policies.sql',
      '20261013000004_indexes.sql',
      '20261013000005_auth_bridge_and_hooks.sql',
      '20261013000006_core_backend_operations.sql',
    ];

    for (const file of migrationFiles) {
      const filePath = path.join(MIGRATIONS_DIR, file);
      const sql = fs.readFileSync(filePath, 'utf-8');
      await db.exec(sql);
    }

    // Grant app_client and authenticated permissions
    await db.query(`GRANT ALL ON ALL TABLES IN SCHEMA public TO app_client, authenticated, service_role;`);
    await db.query(`GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO app_client, authenticated, service_role;`);
    await db.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_client, authenticated, service_role;`);

    // Seed Auth users
    await db.query(`
      INSERT INTO auth.users (id, email) VALUES
      ('${CUSTOMER_A_ID}', 'customer_a@example.com'),
      ('${CUSTOMER_B_ID}', 'customer_b@example.com'),
      ('${ADMIN_ID}', 'admin@ziron.bio');
    `);

    // Seed public users (trigger may have inserted, use ON CONFLICT DO UPDATE)
    await db.query(`
      INSERT INTO public.users (id, email, full_name, roles) VALUES
      ('${CUSTOMER_A_ID}', 'customer_a@example.com', 'Customer Alice', ARRAY['customer'::user_role]),
      ('${CUSTOMER_B_ID}', 'customer_b@example.com', 'Customer Bob', ARRAY['customer'::user_role]),
      ('${ADMIN_ID}', 'admin@ziron.bio', 'Super Administrator', ARRAY['admin'::user_role, 'super_admin'::user_role])
      ON CONFLICT (id) DO UPDATE SET
        roles = EXCLUDED.roles,
        full_name = EXCLUDED.full_name;
    `);

    // Seed canonical catalog: Products, Variants, Inventory
    await db.exec(`
      INSERT INTO public.products (id, slug, name, tier, is_active) VALUES
      ('ziron-core', 'ziron-core', 'ZIRON Biocellular Protocol', 'public', TRUE),
      ('ziron-phase-01', 'ziron-phase-01', 'ZIRON Phase 1 Internal Formulation', 'internal', TRUE);

      INSERT INTO public.product_variants (
        id, product_id, sku, name, price_dzd, duration_days, servings_or_capsules, shipping_mode, is_active
      ) VALUES
      ('var-zr-1m-30c', 'ziron-core', 'ZR-1M-30C', 'ZIRON 1 Month (30 Capsules)', 8000, 30, 30, 'NEGOTIATION_REQUIRED', TRUE),
      ('var-zr-bndl-90c', 'ziron-core', 'ZR-BNDL-90C', 'ZIRON 3-Month Complete Bundle', 22000, 90, 90, 'FREE', TRUE),
      ('var-zr-ph01-30c', 'ziron-phase-01', 'ZR-PH01-30C', 'ZIRON Phase 01 Internal SKU', 8000, 30, 30, 'NEGOTIATION_REQUIRED', TRUE);

      INSERT INTO public.inventory (variant_id, on_hand, reserved) VALUES
      ('var-zr-1m-30c', 100, 0),
      ('var-zr-bndl-90c', 50, 0),
      ('var-zr-ph01-30c', 20, 0);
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

  // ============================================================================
  // 1. ORDER CREATION & CANONICAL PRICING
  // ============================================================================

  it('1. Order Creation: Canonical Single Month pricing (8000 DZD) & NEGOTIATION_REQUIRED shipping', async () => {
    await asUser(CUSTOMER_A_ID);

    const items = JSON.stringify([{ variant_id: 'var-zr-1m-30c', quantity: 2 }]);
    const address = JSON.stringify({
      recipient_name: 'Alice Boukhbiza',
      phone: '0555123456',
      wilaya: 'Alger',
      commune: 'Didouche',
      address: '16 Rue Didouche Mourad',
    });

    const res = await db.query(`
      SELECT public.create_customer_order(
        '${items}'::jsonb,
        '${address}'::jsonb,
        'IDEMP-TEST-001'
      ) as order_res;
    `);

    const result = (res.rows[0] as any).order_res;
    expect(result.success).toBe(true);
    expect(result.is_duplicate).toBe(false);
    expect(result.subtotal_dzd).toBe(16000); // 2 * 8000 DZD
    expect(result.shipping_fee_dzd).toBe(0);
    expect(result.total_dzd).toBe(16000);
    expect(result.shipping_mode).toBe('NEGOTIATION_REQUIRED');
    expect(result.is_shipping_negotiated).toBe(false);

    // Verify inventory reserved
    await asAdmin();
    const inv = await db.query(`SELECT on_hand, reserved, available FROM public.inventory WHERE variant_id = 'var-zr-1m-30c';`);
    expect(inv.rows[0].reserved).toBe(2);
    expect(inv.rows[0].available).toBe(98);
  });

  it('2. Order Creation: Canonical 3-Month Bundle pricing (22000 DZD) & FREE shipping', async () => {
    await asUser(CUSTOMER_A_ID);

    const items = JSON.stringify([{ variant_id: 'var-zr-bndl-90c', quantity: 1 }]);
    const address = JSON.stringify({
      recipient_name: 'Alice Boukhbiza',
      phone: '0555123456',
      wilaya: 'Oran',
      city: 'Es Senia',
      address: 'Boulevard de l ALN',
    });

    const res = await db.query(`
      SELECT public.create_customer_order(
        '${items}'::jsonb,
        '${address}'::jsonb,
        'IDEMP-TEST-002'
      ) as order_res;
    `);

    const result = (res.rows[0] as any).order_res;
    expect(result.success).toBe(true);
    expect(result.subtotal_dzd).toBe(22000); // 1 * 22000 DZD
    expect(result.shipping_fee_dzd).toBe(0);
    expect(result.total_dzd).toBe(22000);
    expect(result.shipping_mode).toBe('FREE');
    expect(result.is_shipping_negotiated).toBe(true);

    // Verify inventory reserved
    await asAdmin();
    const inv = await db.query(`SELECT on_hand, reserved, available FROM public.inventory WHERE variant_id = 'var-zr-bndl-90c';`);
    expect(inv.rows[0].reserved).toBe(1);
    expect(inv.rows[0].available).toBe(49);
  });

  it('3. Security: Rejects client attempts to override price, subtotal, or shipping', async () => {
    await asUser(CUSTOMER_A_ID);

    // Tampered unit price in payload
    const tamperedPriceItems = JSON.stringify([{
      variant_id: 'var-zr-1m-30c',
      quantity: 1,
      price: 100, // Attempted price override!
    }]);

    const address = JSON.stringify({
      recipient_name: 'Alice Hacker',
      phone: '0555123456',
      wilaya: 'Alger',
      address: 'Test Street',
    });

    await expect(
      db.query(`
        SELECT public.create_customer_order(
          '${tamperedPriceItems}'::jsonb,
          '${address}'::jsonb
        );
      `)
    ).rejects.toThrow(/Client price\/shipping tampering detected/);
  });

  it('4. Security: Rejects non-staff attempts to purchase internal phase SKUs directly', async () => {
    await asUser(CUSTOMER_A_ID);

    const phaseItems = JSON.stringify([{ variant_id: 'var-zr-ph01-30c', quantity: 1 }]);
    const address = JSON.stringify({
      recipient_name: 'Alice Regular',
      phone: '0555123456',
      wilaya: 'Alger',
      address: 'Test Street',
    });

    await expect(
      db.query(`
        SELECT public.create_customer_order(
          '${phaseItems}'::jsonb,
          '${address}'::jsonb
        );
      `)
    ).rejects.toThrow(/Phase formulation references .* are internal stages and not purchasable/);
  });

  it('5. Concurrency-Safe Idempotency: Replaying idempotency key returns existing order safely', async () => {
    await asUser(CUSTOMER_A_ID);

    const items = JSON.stringify([{ variant_id: 'var-zr-1m-30c', quantity: 1 }]);
    const address = JSON.stringify({
      recipient_name: 'Alice Replay',
      phone: '0555123456',
      wilaya: 'Annaba',
      address: 'Corniche',
    });

    // 1st request
    const firstRes = await db.query(`
      SELECT public.create_customer_order(
        '${items}'::jsonb,
        '${address}'::jsonb,
        'IDEMP-REPLAY-KEY-999'
      ) as order_res;
    `);
    const first = (firstRes.rows[0] as any).order_res;
    expect(first.is_duplicate).toBe(false);

    // 2nd request with exact same idempotency key
    const secondRes = await db.query(`
      SELECT public.create_customer_order(
        '${items}'::jsonb,
        '${address}'::jsonb,
        'IDEMP-REPLAY-KEY-999'
      ) as order_res;
    `);
    const second = (secondRes.rows[0] as any).order_res;
    expect(second.is_duplicate).toBe(true);
    expect(second.order_id).toBe(first.order_id);
    expect(second.order_number).toBe(first.order_number);

    // Verify inventory was NOT double-reserved!
    await asAdmin();
    const inv = await db.query(`SELECT reserved FROM public.inventory WHERE variant_id = 'var-zr-1m-30c';`);
    // Previously reserved was 2 + 1 = 3 (not 4)
    expect(inv.rows[0].reserved).toBe(3);
  });

  it('6. Inventory Concurrency: Rejects order when requested quantity exceeds available stock', async () => {
    await asUser(CUSTOMER_A_ID);

    // On-hand is 50, reserved is 1 -> available is 49. Request 50!
    const items = JSON.stringify([{ variant_id: 'var-zr-bndl-90c', quantity: 50 }]);
    const address = JSON.stringify({
      recipient_name: 'Stock Depleter',
      phone: '0555123456',
      wilaya: 'Constantine',
      address: 'Belouizdad',
    });

    await expect(
      db.query(`
        SELECT public.create_customer_order(
          '${items}'::jsonb,
          '${address}'::jsonb
        );
      `)
    ).rejects.toThrow(/Insufficient inventory available/);
  });

  // ============================================================================
  // 2. ORDER CANCELLATION & INVENTORY RELEASE
  // ============================================================================

  it('7. Order Cancellation: Customer cancels PENDING order -> inventory released', async () => {
    await asUser(CUSTOMER_A_ID);

    // Create an order to cancel
    const items = JSON.stringify([{ variant_id: 'var-zr-1m-30c', quantity: 5 }]);
    const address = JSON.stringify({
      recipient_name: 'Cancel Test',
      phone: '0555123456',
      wilaya: 'Alger',
      address: 'Test St',
    });

    const createRes = await db.query(`
      SELECT public.create_customer_order('${items}'::jsonb, '${address}'::jsonb) as order_res;
    `);
    const orderId = (createRes.rows[0] as any).order_res.order_id;

    // Check reserved increased by 5 (was 3 -> now 8)
    await asAdmin();
    const invBefore = await db.query(`SELECT reserved FROM public.inventory WHERE variant_id = 'var-zr-1m-30c';`);
    expect(invBefore.rows[0].reserved).toBe(8);

    // Customer cancels own order
    await asUser(CUSTOMER_A_ID);
    const cancelRes = await db.query(`
      SELECT public.cancel_customer_order('${orderId}', 'Changed my mind') as cancel_res;
    `);
    const cancelResult = (cancelRes.rows[0] as any).cancel_res;
    expect(cancelResult.success).toBe(true);
    expect(cancelResult.status).toBe('cancelled');

    // Verify inventory released back (reserved dropped by 5 back to 3)
    await asAdmin();
    const invAfter = await db.query(`SELECT reserved FROM public.inventory WHERE variant_id = 'var-zr-1m-30c';`);
    expect(invAfter.rows[0].reserved).toBe(3);

    // Verify order status is cancelled in table
    const order = await db.query(`SELECT status, cancellation_reason FROM public.orders WHERE id = '${orderId}';`);
    expect(order.rows[0].status).toBe('cancelled');
    expect(order.rows[0].cancellation_reason).toBe('Changed my mind');

    // Replay cancellation is idempotent
    const replayCancel = await db.query(`
      SELECT public.cancel_customer_order('${orderId}', 'Already cancelled') as cancel_res;
    `);
    expect((replayCancel.rows[0] as any).cancel_res.already_cancelled).toBe(true);
  });

  it('8. Security: Customer cannot cancel another customer order', async () => {
    await asUser(CUSTOMER_A_ID);

    // Create order for Customer A
    const items = JSON.stringify([{ variant_id: 'var-zr-1m-30c', quantity: 1 }]);
    const address = JSON.stringify({ recipient_name: 'Alice', phone: '0555123456', wilaya: 'Alger', address: 'Street' });
    const createRes = await db.query(`SELECT public.create_customer_order('${items}'::jsonb, '${address}'::jsonb) as order_res;`);
    const orderId = (createRes.rows[0] as any).order_res.order_id;

    // Customer B attempts to cancel Customer A's order
    await asUser(CUSTOMER_B_ID);
    await expect(
      db.query(`SELECT public.cancel_customer_order('${orderId}', 'Malicious attempt');`)
    ).rejects.toThrow(/Cannot cancel an order belonging to another user/);
  });

  it('9. Security: Staff cancellation requires mandatory reason and releases inventory', async () => {
    await asUser(CUSTOMER_A_ID);
    const items = JSON.stringify([{ variant_id: 'var-zr-1m-30c', quantity: 2 }]);
    const address = JSON.stringify({ recipient_name: 'Alice', phone: '0555123456', wilaya: 'Alger', address: 'Street' });
    const createRes = await db.query(`SELECT public.create_customer_order('${items}'::jsonb, '${address}'::jsonb) as order_res;`);
    const orderId = (createRes.rows[0] as any).order_res.order_id;

    await asAdmin();
    // Staff cancels without reason -> rejected
    await expect(
      db.query(`SELECT public.cancel_customer_order('${orderId}', '');`)
    ).rejects.toThrow(/mandatory cancellation reason is required/);

    // Staff cancels with valid reason
    const staffCancel = await db.query(`
      SELECT public.cancel_customer_order('${orderId}', 'Payment fraud check failed') as cancel_res;
    `);
    expect((staffCancel.rows[0] as any).cancel_res.success).toBe(true);
  });

  // ============================================================================
  // 3. ORDER SHIPPING & STATUS GOVERNANCE
  // ============================================================================

  it('10. Shipping Governance: 3-Month Bundle is protected with Free Shipping (cannot assign fee)', async () => {
    await asUser(CUSTOMER_A_ID);
    const items = JSON.stringify([{ variant_id: 'var-zr-bndl-90c', quantity: 1 }]);
    const address = JSON.stringify({ recipient_name: 'Bundle Protect', phone: '0555123456', wilaya: 'Oran', address: 'Street' });
    const createRes = await db.query(`SELECT public.create_customer_order('${items}'::jsonb, '${address}'::jsonb) as order_res;`);
    const orderId = (createRes.rows[0] as any).order_res.order_id;

    await asAdmin();
    // Attempting to charge 600 DZD shipping on 3-month bundle must fail
    await expect(
      db.query(`
        SELECT public.update_order_shipping(
          '${orderId}',
          'NEGOTIATION_REQUIRED'::shipping_mode,
          600,
          'Attempted fee'
        );
      `)
    ).rejects.toThrow(/ZIRON 3-Month Complete Program Bundle is strictly protected with Free Shipping/);
  });

  it('11. Shipping Governance & Negotiation Guard: NEGOTIATION_REQUIRED order cannot be confirmed before negotiated shipping', async () => {
    await asUser(CUSTOMER_A_ID);
    const items = JSON.stringify([{ variant_id: 'var-zr-1m-30c', quantity: 1 }]);
    const address = JSON.stringify({ recipient_name: 'Alice Single', phone: '0555123456', wilaya: 'Blida', address: 'Street' });
    const createRes = await db.query(`SELECT public.create_customer_order('${items}'::jsonb, '${address}'::jsonb) as order_res;`);
    const orderId = (createRes.rows[0] as any).order_res.order_id;

    await asAdmin();

    // Transitioning directly to confirmed without agreed shipping fails
    await expect(
      db.query(`SELECT public.transition_order_status('${orderId}', 'confirmed'::order_status);`)
    ).rejects.toThrow(/Cannot transition order while shipping fee is pending negotiation/);

    // Staff negotiates shipping fee: 700 DZD
    const shipRes = await db.query(`
      SELECT public.update_order_shipping(
        '${orderId}',
        'NEGOTIATION_REQUIRED'::shipping_mode,
        700,
        'Customer agreed to 700 DZD Yalidine express delivery'
      ) as ship_res;
    `);
    const shipData = (shipRes.rows[0] as any).ship_res;
    expect(shipData.success).toBe(true);
    expect(shipData.shipping_fee_dzd).toBe(700);
    expect(shipData.total_dzd).toBe(8700); // 8000 + 700
    expect(shipData.is_shipping_negotiated).toBe(true);

    // Now transitioning to confirmed succeeds!
    const confirmRes = await db.query(`
      SELECT public.transition_order_status('${orderId}', 'confirmed'::order_status, 'Order confirmed by staff') as trans_res;
    `);
    expect((confirmRes.rows[0] as any).trans_res.success).toBe(true);
  });

  it('12. Order State Machine & Delivery: Progression to DELIVERED consumes inventory and triggers Restart Fund', async () => {
    await asUser(CUSTOMER_A_ID);
    // Bundle order (pre-negotiated free shipping)
    const items = JSON.stringify([{ variant_id: 'var-zr-bndl-90c', quantity: 1 }]);
    const address = JSON.stringify({ recipient_name: 'Alice Lifecycle', phone: '0555123456', wilaya: 'Alger', address: 'Street' });
    const createRes = await db.query(`SELECT public.create_customer_order('${items}'::jsonb, '${address}'::jsonb) as order_res;`);
    const orderId = (createRes.rows[0] as any).order_res.order_id;

    await asAdmin();
    // Valid state machine progression: pending -> confirmed -> processing -> shipped -> delivered
    await db.query(`SELECT public.transition_order_status('${orderId}', 'confirmed'::order_status);`);
    await db.query(`SELECT public.transition_order_status('${orderId}', 'processing'::order_status);`);
    await db.query(`SELECT public.transition_order_status('${orderId}', 'shipped'::order_status);`);

    // Transition to delivered
    const delivRes = await db.query(`
      SELECT public.transition_order_status('${orderId}', 'delivered'::order_status, 'Signed for by customer') as deliv_res;
    `);
    expect((delivRes.rows[0] as any).deliv_res.new_status).toBe('delivered');

    // Inventory consumption: on_hand decremented, reserved decremented
    const inv = await db.query(`SELECT on_hand, reserved, available FROM public.inventory WHERE variant_id = 'var-zr-bndl-90c';`);
    // Started at 50 on_hand, 1 consumed for this order (tests 2 and 10 still hold active reservations):
    expect(inv.rows[0].reserved).toBe(2);
    expect(inv.rows[0].on_hand).toBe(49);

    // Restart Fund contribution record automatically created
    const rf = await db.query(`SELECT * FROM public.restart_fund_contributions WHERE order_id = '${orderId}';`);
    expect(rf.rows.length).toBe(1);
    expect(rf.rows[0].status).toBe('contributed');
    expect(rf.rows[0].amount_dzd).toBe(50);

    // Terminal state protection: Cannot cancel delivered order
    await expect(
      db.query(`SELECT public.cancel_customer_order('${orderId}', 'Too late');`)
    ).rejects.toThrow(/Orders that are shipped or delivered cannot be cancelled/);
  });

  // ============================================================================
  // 4. PRODUCT CODE ACTIVATION & ENTITLEMENTS
  // ============================================================================

  it('13. Product Code Activation: Claims container, unlocks entitlements (1 -> Community, 3 -> School), and logs audit', async () => {
    await asSuperuser();
    const batchId = 'b0000000-0000-4000-b000-000000000099';
    await db.exec(`
      INSERT INTO public.product_batches (id, batch_number, sku, total_quantity, status)
      VALUES ('${batchId}', 'BATCH-P4-01', 'ZR-1M-30C', 50, 'released');

      INSERT INTO public.product_codes (id, batch_id, code_hash, normalized_code, status)
      VALUES
      ('c0000000-0000-4000-c000-000000000091', '${batchId}', 'hash-p4-1', 'ZR-P4-CODE-1', 'active'),
      ('c0000000-0000-4000-c000-000000000092', '${batchId}', 'hash-p4-2', 'ZR-P4-CODE-2', 'active'),
      ('c0000000-0000-4000-c000-000000000093', '${batchId}', 'hash-p4-3', 'ZR-P4-CODE-3', 'active');
    `);

    // Customer B activates code 1
    await asUser(CUSTOMER_B_ID);
    const act1 = await db.query(`SELECT public.claim_product_code_and_activate('ZR-P4-CODE-1') as res;`);
    const res1 = (act1.rows[0] as any).res;
    expect(res1.success).toBe(true);
    expect(res1.qualifying_container_count).toBe(1);
    expect(res1.community_access).toBe(true);
    expect(res1.school_access).toBe(false);

    // Verify entitlements function returns COMMUNITY_ACCESS
    const myEnts1 = await db.query(`SELECT * FROM public.get_my_entitlements();`);
    expect(myEnts1.rows.map((r: any) => r.entitlement_type)).toContain('COMMUNITY_ACCESS');
    expect(myEnts1.rows.map((r: any) => r.entitlement_type)).not.toContain('SCHOOL_ACCESS');

    // Activate code 2
    await db.query(`SELECT public.claim_product_code_and_activate('ZR-P4-CODE-2');`);

    // Activate code 3 -> Unlocks permanent School access
    const act3 = await db.query(`SELECT public.claim_product_code_and_activate('ZR-P4-CODE-3') as res;`);
    const res3 = (act3.rows[0] as any).res;
    expect(res3.qualifying_container_count).toBe(3);
    expect(res3.school_access).toBe(true);
    expect(res3.new_school_granted).toBe(true);

    // Verify entitlements now includes SCHOOL_ACCESS
    const myEnts3 = await db.query(`SELECT * FROM public.get_my_entitlements();`);
    const entTypes = myEnts3.rows.map((r: any) => r.entitlement_type);
    expect(entTypes).toContain('COMMUNITY_ACCESS');
    expect(entTypes).toContain('SCHOOL_ACCESS');

    // Audit logs recorded for PRODUCT_CODE_ACTIVATED
    await asAdmin();
    const auditRes = await db.query(`
      SELECT * FROM public.audit_logs
      WHERE action = 'PRODUCT_CODE_ACTIVATED' AND actor_id = '${CUSTOMER_B_ID}';
    `);
    expect(auditRes.rows.length).toBe(3);
  });

  // ============================================================================
  // 5. RESTART FUND STATS & CERTIFICATE VERIFICATION
  // ============================================================================

  it('14. Public Restart Fund Stats & Certificate Verification', async () => {
    // Public restart fund stats RPC callable anonymously
    await asUser(null);
    const statsRes = await db.query(`SELECT public.get_restart_fund_stats() as stats;`);
    const stats = (statsRes.rows[0] as any).stats;
    expect(stats.total_contributed_dzd).toBeGreaterThanOrEqual(50);
    expect(stats.delivered_orders_count).toBeGreaterThanOrEqual(1);

    // Public certificate exact-lookup verification
    await asSuperuser();
    await db.query(`
      INSERT INTO public.public_certificates (
        certificate_number, student_display_name, course_title, issue_date, status
      ) VALUES (
        'ZIR-P4-CERT-888', 'Fatima Z.', 'Biocellular Masterclass', '2026-10-12', 'valid'
      ) ON CONFLICT (certificate_number) DO NOTHING;
    `);

    // Verify certificate exact lookup
    await asUser(null);
    const certLookup = await db.query(`
      SELECT * FROM public.verify_certificate_public('zir-p4-cert-888');
    `);
    expect(certLookup.rows.length).toBe(1);
    expect(certLookup.rows[0].student_display_name).toBe('Fatima Z.');
    expect(certLookup.rows[0].course_title).toBe('Biocellular Masterclass');
    expect(certLookup.rows[0].status).toBe('valid');
  });
});
