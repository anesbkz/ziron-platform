import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import * as fs from 'fs';
import * as path from 'path';

describe('ZIRON Supabase Security Policy Hardening (RLS Fixes & Migration 10) Test Suite', () => {
  let db: PGlite;

  const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');
  const CUSTOMER_A_ID = '11111111-1111-1111-1111-111111111111';
  const CUSTOMER_B_ID = '22222222-2222-2222-2222-222222222222';
  const ADMIN_ID = '99999999-9999-9999-9999-999999999999';

  const REWARD_A_ID = 'a1111111-0000-0000-0000-000000000001';
  const REWARD_B_ID = 'a2222222-0000-0000-0000-000000000001';

  const asUser = async (userId: string) => {
    await db.query(`SET ROLE app_client;`);
    await db.query(`SET request.jwt.claim.sub = '${userId}';`);
    await db.query(`SET request.jwt.claim.role = 'authenticated';`);
  };

  const asAdmin = async () => {
    await db.query(`SET ROLE app_client;`);
    await db.query(`SET request.jwt.claim.sub = '${ADMIN_ID}';`);
    await db.query(`SET request.jwt.claim.role = 'authenticated';`);
  };

  const asSuperuser = async () => {
    await db.query(`RESET ROLE;`);
    await db.query(`SET request.jwt.claim.sub = '';`);
    await db.query(`SET request.jwt.claim.role = '';`);
  };

  beforeAll(async () => {
    db = new PGlite();

    // 1. Setup Supabase auth mock infrastructure
    await db.query(`CREATE SCHEMA IF NOT EXISTS auth;`);
    await db.query(`
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY,
        email TEXT UNIQUE,
        phone TEXT,
        email_confirmed_at TIMESTAMPTZ,
        phone_confirmed_at TIMESTAMPTZ,
        raw_user_meta_data JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT now()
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
    await db.query(`CREATE ROLE authenticated;`);
    await db.query(`CREATE ROLE anon;`);
    await db.query(`CREATE ROLE service_role;`);
    await db.query(`GRANT ALL ON SCHEMA public, auth TO app_client, authenticated, anon, service_role;`);

    // 2. Load and execute migrations 01 through 09 plus 10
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
      '20261013000010_security_policy_fixes.sql',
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
        ('${CUSTOMER_A_ID}', 'customerA@ziron.dz'),
        ('${CUSTOMER_B_ID}', 'customerB@ziron.dz'),
        ('${ADMIN_ID}', 'admin@ziron.dz');
    `);

    // Seed public users
    await db.query(`
      INSERT INTO public.users (id, email, full_name, roles) VALUES
        ('${CUSTOMER_A_ID}', 'customerA@ziron.dz', 'Customer Alice', ARRAY['customer'::user_role]),
        ('${CUSTOMER_B_ID}', 'customerB@ziron.dz', 'Customer Bob', ARRAY['customer'::user_role]),
        ('${ADMIN_ID}', 'admin@ziron.dz', 'Admin User', ARRAY['admin'::user_role, 'customer'::user_role])
      ON CONFLICT (id) DO UPDATE SET
        roles = EXCLUDED.roles,
        full_name = EXCLUDED.full_name;
    `);

    // Seed canonical catalog: Products, Variants, Inventory
    await db.exec(`
      INSERT INTO public.products (id, slug, name, tier, is_active) VALUES
      ('ziron-core', 'ziron-core', 'ZIRON Biocellular Protocol', 'public', TRUE);

      INSERT INTO public.product_variants (
        id, product_id, sku, name, price_dzd, duration_days, servings_or_capsules, shipping_mode, is_active
      ) VALUES
      ('var-zr-1m-30c', 'ziron-core', 'ZR-1M-30C', 'ZIRON 1 Month (30 Capsules)', 8000, 30, 30, 'NEGOTIATION_REQUIRED', TRUE),
      ('var-zr-bndl-90c', 'ziron-core', 'ZR-BNDL-90C', 'ZIRON 3-Month Complete Bundle', 22000, 90, 90, 'FREE', TRUE);

      INSERT INTO public.inventory (variant_id, on_hand, reserved) VALUES
      ('var-zr-1m-30c', 50, 0),
      ('var-zr-bndl-90c', 30, 0);
    `);
  });

  describe('1. Direct Customer Writes are Denied (RLS Hardening)', () => {
    it('Customer CANNOT directly INSERT into public.orders', async () => {
      await asUser(CUSTOMER_A_ID);
      const forgedOrderId = 'b1111111-0000-0000-0000-000000000001';

      await expect(
        db.query(`
          INSERT INTO public.orders (
            id, order_number, user_id, status, subtotal_dzd, shipping_fee_dzd, total_dzd,
            shipping_mode, is_shipping_negotiated, customer_name, customer_phone,
            shipping_wilaya, shipping_address
          ) VALUES (
            '${forgedOrderId}', 'ORD-HACK-01', '${CUSTOMER_A_ID}', 'pending', 100, 0, 100,
            'FREE', TRUE, 'Hacker', '0555000000', 'Alger', 'Fake Street'
          );
        `)
      ).rejects.toThrow(/violates row-level security policy/);
    });

    it('Customer CANNOT directly UPDATE public.orders (even their own pending order)', async () => {
      // Seed a pending order for Customer A via superuser
      await asSuperuser();
      const existingOrderId = 'b1111111-0000-0000-0000-000000000002';
      await db.query(`
        INSERT INTO public.orders (
          id, order_number, user_id, status, subtotal_dzd, shipping_fee_dzd, total_dzd,
          shipping_mode, is_shipping_negotiated, customer_name, customer_phone,
          shipping_wilaya, shipping_address
        ) VALUES (
          '${existingOrderId}', 'ORD-EXIST-01', '${CUSTOMER_A_ID}', 'pending', 8000, 0, 8000,
          'NEGOTIATION_REQUIRED', FALSE, 'Customer Alice', '0555123456', 'Alger', 'Real Street'
        );
      `);

      // Customer A attempts to directly tamper with total_dzd or status
      await asUser(CUSTOMER_A_ID);
      await db.query(`
        UPDATE public.orders
        SET total_dzd = 100, status = 'delivered'
        WHERE id = '${existingOrderId}';
      `);

      // RLS policy prevents update (total_dzd remains unchanged)
      const check = await db.query(`SELECT total_dzd, status FROM public.orders WHERE id = '${existingOrderId}';`);
      expect(check.rows[0].total_dzd).toBe(8000);
      expect(check.rows[0].status).toBe('pending');
    });

    it('Customer CANNOT directly INSERT into public.order_items', async () => {
      await asUser(CUSTOMER_A_ID);
      const existingOrderId = 'b1111111-0000-0000-0000-000000000002';

      await expect(
        db.query(`
          INSERT INTO public.order_items (
            id, order_id, product_id, variant_id, sku, title, quantity, unit_price_dzd, total_price_dzd
          ) VALUES (
            gen_random_uuid(), '${existingOrderId}', 'ziron-core', 'var-zr-1m-30c',
            'ZR-1M-30C', 'Tampered Item', 10, 10, 100
          );
        `)
      ).rejects.toThrow(/violates row-level security policy/);
    });

    it('Customer CANNOT directly INSERT into public.gamification_activities', async () => {
      await asUser(CUSTOMER_A_ID);

      await expect(
        db.query(`
          INSERT INTO public.gamification_activities (
            id, user_id, activity_type, xp_earned, description
          ) VALUES (
            gen_random_uuid(), '${CUSTOMER_A_ID}', 'FAKE_ACTIVITY', 9999, 'Hacked XP'
          );
        `)
      ).rejects.toThrow(/violates row-level security policy/);
    });

    it('Customer CANNOT directly UPDATE public.rewards (cannot self-claim rewards)', async () => {
      // Seed a reward for Customer A via superuser
      await asSuperuser();
      await db.query(`
        INSERT INTO public.rewards (
          id, user_id, reward_type, title, description, is_claimed
        ) VALUES (
          '${REWARD_A_ID}', '${CUSTOMER_A_ID}', 'DISCOUNT_VOUCHER', '500 DZD Voucher', 'Test voucher', FALSE
        );
      `);

      // Customer A attempts to directly mark is_claimed = TRUE
      await asUser(CUSTOMER_A_ID);
      await db.query(`
        UPDATE public.rewards
        SET is_claimed = TRUE, claimed_at = now()
        WHERE id = '${REWARD_A_ID}';
      `);

      // Verify reward remains unclaimed
      const check = await db.query(`SELECT is_claimed, claimed_at FROM public.rewards WHERE id = '${REWARD_A_ID}';`);
      expect(check.rows[0].is_claimed).toBe(false);
      expect(check.rows[0].claimed_at).toBeNull();
    });

    it('Customer CANNOT directly mutate public.user_streaks (INSERT, UPDATE, DELETE denied)', async () => {
      // Seed a streak for Customer A via superuser
      await asSuperuser();
      await db.query(`
        INSERT INTO public.user_streaks (
          user_id, current_streak, longest_streak, last_checkin_date
        ) VALUES (
          '${CUSTOMER_A_ID}', 5, 10, CURRENT_DATE
        );
      `);

      await asUser(CUSTOMER_A_ID);

      // Attempt direct INSERT for another user
      await expect(
        db.query(`
          INSERT INTO public.user_streaks (
            user_id, current_streak, longest_streak, last_checkin_date
          ) VALUES (
            '${CUSTOMER_B_ID}', 999, 999, CURRENT_DATE
          );
        `)
      ).rejects.toThrow(/violates row-level security policy/);

      // Attempt direct UPDATE
      await db.query(`
        UPDATE public.user_streaks
        SET current_streak = 999
        WHERE user_id = '${CUSTOMER_A_ID}';
      `);
      const checkUpdate = await db.query(`SELECT current_streak FROM public.user_streaks WHERE user_id = '${CUSTOMER_A_ID}';`);
      expect(checkUpdate.rows[0].current_streak).toBe(5);

      // Attempt direct DELETE
      await db.query(`DELETE FROM public.user_streaks WHERE user_id = '${CUSTOMER_A_ID}';`);
      const checkDelete = await db.query(`SELECT user_id FROM public.user_streaks WHERE user_id = '${CUSTOMER_A_ID}';`);
      expect(checkDelete.rows.length).toBe(1);
    });
  });

  describe('2. Authorized RPC Functions Remain Functional', () => {
    let createdOrderId: string;

    it('Customer CAN create orders via create_customer_order RPC', async () => {
      await asUser(CUSTOMER_A_ID);

      const items = JSON.stringify([{ variant_id: 'var-zr-1m-30c', quantity: 2 }]);
      const address = JSON.stringify({
        recipient_name: 'Customer Alice',
        phone: '0555123456',
        wilaya: 'Alger',
        commune: 'Didouche',
        address: '16 Rue Didouche Mourad',
      });

      const res = await db.query(`
        SELECT public.create_customer_order(
          '${items}'::jsonb,
          '${address}'::jsonb,
          'SEC_RPC_ORDER_KEY_001'
        ) AS order_res;
      `);

      expect(res.rows.length).toBe(1);
      const result = (res.rows[0] as any).order_res;
      expect(result.success).toBe(true);
      expect(result.order_id).toBeDefined();
      createdOrderId = result.order_id;

      // Verify order and item were inserted properly
      const order = await db.query(`
        SELECT order_number, status, subtotal_dzd, shipping_fee_dzd, total_dzd
        FROM public.orders
        WHERE id = '${createdOrderId}';
      `);
      expect(order.rows.length).toBe(1);
      expect(order.rows[0].status).toBe('pending');
      expect(order.rows[0].subtotal_dzd).toBe(16000);
      expect(order.rows[0].total_dzd).toBe(16000);

      const itemsRows = await db.query(`
        SELECT sku, quantity, unit_price_dzd, total_price_dzd
        FROM public.order_items
        WHERE order_id = '${createdOrderId}';
      `);
      expect(itemsRows.rows.length).toBe(1);
      expect(itemsRows.rows[0].sku).toBe('ZR-1M-30C');
      expect(itemsRows.rows[0].quantity).toBe(2);
      expect(itemsRows.rows[0].unit_price_dzd).toBe(8000);
    });

    it('Customer CAN cancel their pending order via cancel_customer_order RPC', async () => {
      await asUser(CUSTOMER_A_ID);

      const res = await db.query(`
        SELECT public.cancel_customer_order(
          '${createdOrderId}',
          'Changed mind'
        ) AS cancel_res;
      `);

      expect(res.rows.length).toBe(1);
      const cancelResult = (res.rows[0] as any).cancel_res;
      expect(cancelResult.success).toBe(true);
      expect(cancelResult.status).toBe('cancelled');

      // Verify status is now cancelled
      const order = await db.query(`SELECT status FROM public.orders WHERE id = '${createdOrderId}';`);
      expect(order.rows[0].status).toBe('cancelled');
    });
  });

  describe('3. Staff Operations Remain Functional', () => {
    it('Staff CAN directly insert and update orders', async () => {
      await asAdmin();
      const staffOrderId = 'c1111111-0000-0000-0000-000000000001';

      await db.query(`
        INSERT INTO public.orders (
          id, order_number, user_id, status, subtotal_dzd, shipping_fee_dzd, total_dzd,
          shipping_mode, is_shipping_negotiated, customer_name, customer_phone,
          shipping_wilaya, shipping_address
        ) VALUES (
          '${staffOrderId}', 'ORD-STAFF-01', '${CUSTOMER_A_ID}', 'pending', 8000, 0, 8000,
          'NEGOTIATION_REQUIRED', FALSE, 'Customer Alice', '0555123456', 'Alger', 'Staff Created'
        );
      `);

      // Staff can update shipping fee and negotiate
      await db.query(`
        UPDATE public.orders
        SET shipping_fee_dzd = 600, total_dzd = 8600, is_shipping_negotiated = TRUE, status = 'confirmed'
        WHERE id = '${staffOrderId}';
      `);

      const order = await db.query(`SELECT status, total_dzd, is_shipping_negotiated FROM public.orders WHERE id = '${staffOrderId}';`);
      expect(order.rows[0].status).toBe('confirmed');
      expect(order.rows[0].total_dzd).toBe(8600);
      expect(order.rows[0].is_shipping_negotiated).toBe(true);
    });

    it('Staff CAN directly insert order items', async () => {
      await asAdmin();
      const staffOrderId = 'c1111111-0000-0000-0000-000000000001';

      await db.query(`
        INSERT INTO public.order_items (
          id, order_id, product_id, variant_id, sku, title, quantity, unit_price_dzd, total_price_dzd
        ) VALUES (
          gen_random_uuid(), '${staffOrderId}', 'ziron-core', 'var-zr-1m-30c',
          'ZR-1M-30C', 'ZIRON 1 Month', 1, 8000, 8000
        );
      `);

      const items = await db.query(`SELECT sku FROM public.order_items WHERE order_id = '${staffOrderId}';`);
      expect(items.rows.length).toBe(1);
    });

    it('Staff CAN directly insert gamification activities', async () => {
      await asAdmin();
      await db.query(`
        INSERT INTO public.gamification_activities (
          id, user_id, activity_type, xp_earned, description
        ) VALUES (
          gen_random_uuid(), '${CUSTOMER_A_ID}', 'ADMIN_BONUS', 150, 'Staff bonus grant'
        );
      `);

      const acts = await db.query(`
        SELECT xp_earned FROM public.gamification_activities
        WHERE user_id = '${CUSTOMER_A_ID}' AND activity_type = 'ADMIN_BONUS';
      `);
      expect(acts.rows.length).toBe(1);
      expect(acts.rows[0].xp_earned).toBe(150);
    });

    it('Staff CAN directly update rewards', async () => {
      await asAdmin();

      await db.query(`
        UPDATE public.rewards
        SET is_claimed = TRUE, claimed_at = now()
        WHERE id = '${REWARD_A_ID}';
      `);

      const res = await db.query(`SELECT is_claimed FROM public.rewards WHERE id = '${REWARD_A_ID}';`);
      expect(res.rows[0].is_claimed).toBe(true);
    });

    it('Staff CAN directly mutate user streaks', async () => {
      await asAdmin();

      await db.query(`
        UPDATE public.user_streaks
        SET current_streak = 15, longest_streak = 20
        WHERE user_id = '${CUSTOMER_A_ID}';
      `);

      const res = await db.query(`SELECT current_streak, longest_streak FROM public.user_streaks WHERE user_id = '${CUSTOMER_A_ID}';`);
      expect(res.rows[0].current_streak).toBe(15);
      expect(res.rows[0].longest_streak).toBe(20);
    });
  });

  describe('4. Customer SELECT Access Remains Unchanged', () => {
    it('Customer A can SELECT own orders, but CANNOT select Customer B orders', async () => {
      // Seed an order for Customer B via superuser
      await asSuperuser();
      const orderBId = 'b2222222-0000-0000-0000-000000000001';
      await db.query(`
        INSERT INTO public.orders (
          id, order_number, user_id, status, subtotal_dzd, shipping_fee_dzd, total_dzd,
          shipping_mode, is_shipping_negotiated, customer_name, customer_phone,
          shipping_wilaya, shipping_address
        ) VALUES (
          '${orderBId}', 'ORD-B-01', '${CUSTOMER_B_ID}', 'pending', 8000, 0, 8000,
          'NEGOTIATION_REQUIRED', FALSE, 'Customer Bob', '0555987654', 'Oran', 'Oran Address'
        );
      `);

      await asUser(CUSTOMER_A_ID);
      const ordersA = await db.query(`SELECT id FROM public.orders;`);
      const orderIds = ordersA.rows.map((r: any) => r.id);

      // Customer A sees their own orders
      expect(orderIds).toContain('b1111111-0000-0000-0000-000000000002');
      // Customer A DOES NOT see Customer B order
      expect(orderIds).not.toContain(orderBId);

      // Explicit single lookup on Customer B order returns 0 rows
      const lookupB = await db.query(`SELECT id FROM public.orders WHERE id = '${orderBId}';`);
      expect(lookupB.rows.length).toBe(0);
    });

    it('Customer A can SELECT own rewards, but CANNOT select Customer B rewards', async () => {
      // Seed a reward for Customer B via superuser
      await asSuperuser();
      await db.query(`
        INSERT INTO public.rewards (
          id, user_id, reward_type, title, description, is_claimed
        ) VALUES (
          '${REWARD_B_ID}', '${CUSTOMER_B_ID}', 'DISCOUNT_VOUCHER', 'Bob Voucher', 'Test voucher', FALSE
        );
      `);

      await asUser(CUSTOMER_A_ID);
      const rewardsA = await db.query(`SELECT id FROM public.rewards;`);
      const rewardIds = rewardsA.rows.map((r: any) => r.id);

      expect(rewardIds).toContain(REWARD_A_ID);
      expect(rewardIds).not.toContain(REWARD_B_ID);
    });

    it('Customer A can SELECT own user streak, but CANNOT select Customer B streak', async () => {
      // Seed a streak for Customer B via superuser
      await asSuperuser();
      await db.query(`
        INSERT INTO public.user_streaks (
          user_id, current_streak, longest_streak, last_checkin_date
        ) VALUES (
          '${CUSTOMER_B_ID}', 2, 5, CURRENT_DATE
        )
        ON CONFLICT (user_id) DO UPDATE SET current_streak = 2;
      `);

      await asUser(CUSTOMER_A_ID);
      const streaks = await db.query(`SELECT user_id, current_streak FROM public.user_streaks;`);

      expect(streaks.rows.length).toBe(1);
      expect(streaks.rows[0].user_id).toBe(CUSTOMER_A_ID);
    });

    it('Customer A can SELECT own gamification activities, but CANNOT select Customer B activities', async () => {
      // Seed an activity for Customer B via superuser
      await asSuperuser();
      await db.query(`
        INSERT INTO public.gamification_activities (
          id, user_id, activity_type, xp_earned, description
        ) VALUES (
          gen_random_uuid(), '${CUSTOMER_B_ID}', 'DAILY_CHECKIN', 20, 'Bob checkin'
        );
      `);

      await asUser(CUSTOMER_A_ID);
      const acts = await db.query(`SELECT user_id FROM public.gamification_activities;`);

      expect(acts.rows.length).toBeGreaterThan(0);
      for (const row of acts.rows) {
        expect(row.user_id).toBe(CUSTOMER_A_ID);
      }
    });
  });
});
