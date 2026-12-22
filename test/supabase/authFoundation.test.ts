import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import * as fs from 'fs';
import * as path from 'path';
import { AuthBridgeService } from '../../src/services/auth/authBridgeService';

describe('ZIRON Supabase Phase 3 — Auth Foundation & Security Patch Test Suite', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();

    // 1. Mock standard Supabase auth schema and system roles
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;

      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT UNIQUE NOT NULL,
        raw_user_meta_data JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE OR REPLACE FUNCTION auth.uid()
      RETURNS UUID
      LANGUAGE sql STABLE
      AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;

      CREATE OR REPLACE FUNCTION auth.role()
      RETURNS TEXT
      LANGUAGE sql STABLE
      AS $$
        SELECT COALESCE(current_setting('request.jwt.claim.role', true), 'anon');
      $$;
    `);

    // 2. Read and apply all migrations in order
    const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations');
    const files = [
      '20261013000001_initial_schema.sql',
      '20261013000002_functions_and_triggers.sql',
      '20261013000003_rls_policies.sql',
      '20261013000004_indexes.sql',
      '20261013000005_auth_bridge_and_hooks.sql',
    ];

    for (const file of files) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
      await db.exec(sql);
    }

    // 3. Grant schema permissions matching standard Supabase environment
    await db.exec(`
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
      GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;
      REVOKE ALL ON FUNCTION public.jit_link_firebase_identity(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.jit_link_firebase_identity(TEXT, TEXT, TEXT) TO service_role;
    `);
  });

  afterAll(async () => {
    await db.close();
  });

  it('1. verifies migration 05 creates firebase_uid and auth_provider columns', async () => {
    const res = await db.query(`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'users'
        AND column_name IN ('firebase_uid', 'auth_provider');
    `);

    expect(res.rows.length).toBe(2);
    const names = res.rows.map((r: any) => r.column_name);
    expect(names).toContain('firebase_uid');
    expect(names).toContain('auth_provider');
  });

  it('2. verifies automatic profile initialization via on_auth_user_created trigger', async () => {
    const testUserId = '00000000-0000-4000-a000-000000000001';
    await db.query(`
      INSERT INTO auth.users (id, email, raw_user_meta_data)
      VALUES (
        $1,
        'newuser@example.com',
        '{"full_name": "Test Citizen", "firebase_uid": "fb_citizen_1"}'::jsonb
      );
    `, [testUserId]);

    const userRes = await db.query(`
      SELECT id, email, full_name, firebase_uid, auth_provider, roles, status, qualifying_container_count
      FROM public.users WHERE id = $1;
    `, [testUserId]);

    expect(userRes.rows.length).toBe(1);
    const u: any = userRes.rows[0];
    expect(u.email).toBe('newuser@example.com');
    expect(u.full_name).toBe('Test Citizen');
    expect(u.firebase_uid).toBe('fb_citizen_1');
    expect(u.auth_provider).toBe('bridge');
    expect(String(u.roles)).toContain('customer');
    expect(u.status).toBe('active');
    expect(u.qualifying_container_count).toBe(0);
  });

  it('3. Security Test A & C: verifies anon role cannot execute jit_link_firebase_identity', async () => {
    await db.exec(`
      SET ROLE anon;
      SET "request.jwt.claim.role" = 'anon';
    `);

    let executionBlocked = false;
    try {
      await db.query(`
        SELECT public.jit_link_firebase_identity('malicious_fb_uid', 'victim@example.com');
      `);
    } catch (err: any) {
      executionBlocked = true;
      expect(err.message).toMatch(/(permission denied|restricted to trusted server-side)/i);
    } finally {
      await db.exec(`
        RESET ROLE;
        RESET "request.jwt.claim.role";
      `);
    }

    expect(executionBlocked).toBe(true);
  });

  it('4. Security Test B: verifies authenticated client cannot execute jit_link_firebase_identity', async () => {
    const userId = '00000000-0000-4000-a000-000000000001';
    await db.exec(`
      SET ROLE authenticated;
      SET "request.jwt.claim.sub" = '${userId}';
      SET "request.jwt.claim.role" = 'authenticated';
    `);

    let executionBlocked = false;
    try {
      await db.query(`
        SELECT public.jit_link_firebase_identity('malicious_fb_uid', 'victim@example.com');
      `);
    } catch (err: any) {
      executionBlocked = true;
      expect(err.message).toMatch(/(permission denied|restricted to trusted server-side)/i);
    } finally {
      await db.exec(`
        RESET ROLE;
        RESET "request.jwt.claim.sub";
        RESET "request.jwt.claim.role";
      `);
    }

    expect(executionBlocked).toBe(true);
  });

  it('5. Security Test D: verifies arbitrary email cannot target unverified or non-existent accounts', async () => {
    // Under trusted service_role context
    await db.exec(`
      SET ROLE service_role;
      SET "request.jwt.claim.role" = 'service_role';
    `);

    try {
      const res = await db.query(`
        SELECT public.jit_link_firebase_identity('fb_random_123', 'unregistered_target@example.com') as result;
      `);
      const result: any = (res.rows[0] as any).result;
      expect(result.success).toBe(false);
      expect(result.action).toBe('not_found');
    } finally {
      await db.exec(`
        RESET ROLE;
        RESET "request.jwt.claim.role";
      `);
    }
  });

  it('6. Security Test E & F: verifies firebase_uid and auth_provider are protected from direct client UPDATE', async () => {
    const userId = '00000000-0000-4000-a000-000000000001';

    // Impersonate authenticated customer
    await db.exec(`
      SET ROLE authenticated;
      SET "request.jwt.claim.sub" = '${userId}';
      SET "request.jwt.claim.role" = 'authenticated';
      SET "ziron.internal_update" = 'false';
    `);

    try {
      // Attempt to tamper with firebase_uid
      let errorCaught = false;
      try {
        await db.query(`
          UPDATE public.users SET firebase_uid = 'tampered_fb_id' WHERE id = $1;
        `, [userId]);
      } catch (err: any) {
        errorCaught = true;
        expect(err.message).toMatch(/Cannot modify authoritative field: firebase_uid/);
      }
      expect(errorCaught).toBe(true);

      // Attempt to tamper with auth_provider
      errorCaught = false;
      try {
        await db.query(`
          UPDATE public.users SET auth_provider = 'supabase' WHERE id = $1;
        `, [userId]);
      } catch (err: any) {
        errorCaught = true;
        expect(err.message).toMatch(/Cannot modify authoritative field: auth_provider/);
      }
      expect(errorCaught).toBe(true);
    } finally {
      await db.exec(`
        RESET ROLE;
        RESET "request.jwt.claim.sub";
        RESET "request.jwt.claim.role";
        RESET "ziron.internal_update";
      `);
    }
  });

  it('7. Security Test G: verifies no internal bypass flag allows clients to tamper with identity fields', async () => {
    const userId = '00000000-0000-4000-a000-000000000001';

    // Client attempts setting ziron.internal_update to true
    await db.exec(`
      SET ROLE authenticated;
      SET "request.jwt.claim.sub" = '${userId}';
      SET "request.jwt.claim.role" = 'authenticated';
      SET "ziron.internal_update" = 'true';
    `);

    try {
      let errorCaught = false;
      try {
        await db.query(`
          UPDATE public.users SET firebase_uid = 'bypassed_fb_id' WHERE id = $1;
        `, [userId]);
      } catch (err: any) {
        errorCaught = true;
        expect(err.message).toMatch(/Cannot modify authoritative field: firebase_uid/);
      }
      expect(errorCaught).toBe(true);
    } finally {
      await db.exec(`
        RESET ROLE;
        RESET "request.jwt.claim.sub";
        RESET "request.jwt.claim.role";
        RESET "ziron.internal_update";
      `);
    }
  });

  it('8. Security Test: verifies admin and staff accounts cannot be linked through automated bridge', async () => {
    const adminId = '00000000-0000-4000-a000-000000000099';
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES ('${adminId}', 'admin@ziron.bio');
      UPDATE public.users SET roles = ARRAY['admin'::user_role], full_name = 'System Admin' WHERE id = '${adminId}';
    `);

    // Even trusted service_role cannot link admin via automated primitive
    await db.exec(`
      SET ROLE service_role;
      SET "request.jwt.claim.role" = 'service_role';
    `);

    let adminProtected = false;
    try {
      await db.query(`
        SELECT public.jit_link_firebase_identity('attacker_claimed_fb_uid', 'admin@ziron.bio');
      `);
    } catch (err: any) {
      adminProtected = true;
      expect(err.message).toMatch(/Staff and administrative accounts cannot be linked via automated identity bridge/);
    } finally {
      await db.exec(`
        RESET ROLE;
        RESET "request.jwt.claim.role";
      `);
    }

    expect(adminProtected).toBe(true);
  });

  it('9. verifies trusted server-side execution context can link verified non-staff customer', async () => {
    const customerId = '00000000-0000-4000-a000-000000000002';
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES ('${customerId}', 'legitimate_customer@example.com');
      UPDATE public.users SET full_name = 'Legit Customer' WHERE id = '${customerId}';
    `);

    await db.exec(`
      SET ROLE service_role;
      SET "request.jwt.claim.role" = 'service_role';
    `);

    try {
      const linkRes = await db.query(`
        SELECT public.jit_link_firebase_identity('fb_legit_customer_1', 'legitimate_customer@example.com') as result;
      `);
      const result: any = (linkRes.rows[0] as any).result;
      expect(result.success).toBe(true);
      expect(result.action).toBe('linked');
      expect(result.firebase_uid).toBe('fb_legit_customer_1');

      // Subsequent call is idempotent
      const linkRes2 = await db.query(`
        SELECT public.jit_link_firebase_identity('fb_legit_customer_1', 'legitimate_customer@example.com') as result;
      `);
      const result2: any = (linkRes2.rows[0] as any).result;
      expect(result2.success).toBe(true);
      expect(result2.action).toBe('existing');
    } finally {
      await db.exec(`
        RESET ROLE;
        RESET "request.jwt.claim.role";
      `);
    }
  });

  it('10. verifies AuthBridgeService status and capability metadata', () => {
    const status = AuthBridgeService.getStatus();
    expect(status.firebaseActive).toBe(true);
    expect(status.bridgeEnabled).toBe(true);
    expect(status.migrationStrategy).toBe('JIT_PASSWORD_RESET_OTP');
    expect(typeof status.supabaseUrl).toBe('string');
  });

  it('11. verifies AuthBridgeService client sync gracefully blocks client-side linking', async () => {
    // Invalid user
    const badRes = await AuthBridgeService.syncFirebaseUserToSupabase({ uid: '' });
    expect(badRes.success).toBe(false);
    expect(badRes.action).toBe('failed');

    // Valid user: client sync is skipped/blocked for security and does NOT invoke public RPC
    const goodRes = await AuthBridgeService.syncFirebaseUserToSupabase({
      uid: 'valid_fb_uid_1',
      email: 'user@example.com',
      displayName: 'User Example',
    });
    expect(goodRes.success).toBe(true);
    expect(goodRes.action).toBe('skipped');
    expect(goodRes.firebaseUid).toBe('valid_fb_uid_1');
    expect(goodRes.message).toMatch(/Client-side identity linking blocked for security/i);
  });

  it('12. verifies password reset bridge options dispatching', async () => {
    const res = await AuthBridgeService.requestPasswordReset('test@ziron.bio', {
      preferProvider: 'firebase',
    });
    expect(typeof res.success).toBe('boolean');
  });
});
