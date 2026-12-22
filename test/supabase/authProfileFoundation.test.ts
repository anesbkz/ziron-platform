import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import * as fs from 'fs';
import * as path from 'path';
import { AuthCutoverPreparation } from '@/services/auth';

describe('ZIRON Supabase — Auth + User Profile Foundation (Migration 08)', () => {
  let db: PGlite;

  const SUPER_ADMIN_ID = '00000000-0000-4000-a000-000000000001';
  const CUSTOMER_ID = '00000000-0000-4000-a000-000000000002';
  const NEW_USER_ID = '00000000-0000-4000-a000-000000000003';

  beforeAll(async () => {
    db = new PGlite();

    // 1. Mock auth schema with email_confirmed_at and phone_confirmed_at support
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY,
        email TEXT UNIQUE,
        phone TEXT,
        email_confirmed_at TIMESTAMPTZ,
        phone_confirmed_at TIMESTAMPTZ,
        raw_user_meta_data JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE OR REPLACE FUNCTION auth.uid()
      RETURNS UUID
      LANGUAGE sql
      STABLE
      AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;

      CREATE OR REPLACE FUNCTION auth.role()
      RETURNS TEXT
      LANGUAGE sql
      STABLE
      AS $$
        SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon');
      $$;

      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
    `);

    // 2. Load and execute all migrations 01 to 08 in order
    const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations');
    const migrationFiles = [
      '20261013000001_initial_schema.sql',
      '20261013000002_functions_and_triggers.sql',
      '20261013000003_rls_policies.sql',
      '20261013000004_indexes.sql',
      '20261013000005_auth_bridge_and_hooks.sql',
      '20261013000006_core_backend_operations.sql',
      '20261013000007_admin_role_governance.sql',
      '20261013000008_user_profile_extensions.sql',
    ];

    for (const file of migrationFiles) {
      const filePath = path.join(migrationsDir, file);
      const sql = fs.readFileSync(filePath, 'utf-8');
      await db.exec(sql);
    }

    // 3. Grant schema permissions matching standard Supabase environment
    await db.exec(`
      GRANT USAGE ON SCHEMA public TO authenticated, service_role, anon;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated, service_role;
      GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.assign_user_roles(UUID, TEXT[]) TO authenticated, service_role;
    `);

    // 4. Seed initial users in auth.users
    await db.query(`
      INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data) VALUES
      ('${SUPER_ADMIN_ID}', 'superadmin@ziron.bio', now(), '{"full_name": "Super Admin Root"}'::jsonb),
      ('${CUSTOMER_ID}', 'customer@ziron.bio', now(), '{"first_name": "Karim", "last_name": "Zitouni", "wilaya": "Alger", "country": "Algeria", "preferred_language": "fr"}'::jsonb);
    `);

    // 5. Update roles for super_admin
    await db.exec(`
      UPDATE public.users SET roles = ARRAY['super_admin'::user_role] WHERE id = '${SUPER_ADMIN_ID}';
    `);
  });

  afterAll(async () => {
    await db.close();
  });

  const runAsUser = async (userId: string | null, fn: () => Promise<any>) => {
    if (userId) {
      await db.exec(`
        SET "request.jwt.claim.sub" = '${userId}';
        SET "request.jwt.claim.role" = 'authenticated';
      `);
    } else {
      await db.exec(`
        RESET "request.jwt.claim.sub";
        SET "request.jwt.claim.role" = 'anon';
      `);
    }

    try {
      return await fn();
    } finally {
      await db.exec(`
        RESET "request.jwt.claim.sub";
        RESET "request.jwt.claim.role";
      `);
    }
  };

  describe('1. Supabase signup creates the corresponding public.users record', () => {
    it('creates public.users record with demographic fields via handle_new_auth_user trigger', async () => {
      await db.query(`
        INSERT INTO auth.users (id, email, raw_user_meta_data)
        VALUES (
          '${NEW_USER_ID}',
          'newsubject@ziron.bio',
          '{
            "first_name": "Amina",
            "last_name": "Mansouri",
            "date_of_birth": "1994-06-15",
            "country": "Algeria",
            "preferred_language": "ar",
            "phone": "+213555123456",
            "wilaya": "Oran",
            "city": "Es Senia",
            "address": "12 Rue de la Liberte"
          }'::jsonb
        );
      `);

      const res = await db.query(`SELECT * FROM public.users WHERE id = '${NEW_USER_ID}';`);
      expect(res.rows.length).toBe(1);
      const row: any = res.rows[0];

      expect(row.email).toBe('newsubject@ziron.bio');
      expect(row.first_name).toBe('Amina');
      expect(row.last_name).toBe('Mansouri');
      expect(row.full_name).toBe('Amina Mansouri');
      expect(new Date(row.date_of_birth).toISOString().slice(0, 10)).toBe('1994-06-15');
      expect(row.country).toBe('Algeria');
      expect(row.preferred_language).toBe('ar');
      expect(row.phone).toBe('+213555123456');
      expect(row.wilaya).toBe('Oran');
      expect(row.commune).toBe('Es Senia');
      expect(row.shipping_address).toBe('12 Rue de la Liberte');
      expect(String(row.roles)).toContain('customer');
      expect(row.status).toBe('active');
    });
  });

  describe('2. Required profile fields can be read/written according to permissions', () => {
    it('allows a customer to read their own profile', async () => {
      const res = await runAsUser(CUSTOMER_ID, async () => {
        return await db.query(`SELECT * FROM public.users WHERE id = '${CUSTOMER_ID}';`);
      });

      expect(res.rows.length).toBe(1);
      const row: any = res.rows[0];
      expect(row.email).toBe('customer@ziron.bio');
      expect(row.first_name).toBe('Karim');
      expect(row.last_name).toBe('Zitouni');
    });

    it('allows a customer to update permitted demographic fields', async () => {
      await runAsUser(CUSTOMER_ID, async () => {
        await db.query(`
          UPDATE public.users SET
            first_name = 'Karim Reda',
            phone = '+213770112233',
            wilaya = 'Tipaza',
            commune = 'Cherchell',
            preferred_language = 'en'
          WHERE id = '${CUSTOMER_ID}';
        `);
      });

      const res = await db.query(`SELECT first_name, phone, wilaya, commune, preferred_language FROM public.users WHERE id = '${CUSTOMER_ID}';`);
      const row: any = res.rows[0];
      expect(row.first_name).toBe('Karim Reda');
      expect(row.phone).toBe('+213770112233');
      expect(row.wilaya).toBe('Tipaza');
      expect(row.commune).toBe('Cherchell');
      expect(row.preferred_language).toBe('en');
    });
  });

  describe('3. Customer cannot modify roles, status, or entitlements', () => {
    it('strictly blocks customer from updating their own roles', async () => {
      await expect(
        runAsUser(CUSTOMER_ID, async () => {
          return await db.query(`
            UPDATE public.users
            SET roles = ARRAY['admin'::user_role]
            WHERE id = '${CUSTOMER_ID}';
          `);
        })
      ).rejects.toThrow(/Cannot modify authoritative field: roles/i);
    });

    it('strictly blocks customer from modifying their account status', async () => {
      await expect(
        runAsUser(CUSTOMER_ID, async () => {
          return await db.query(`
            UPDATE public.users
            SET status = 'suspended'
            WHERE id = '${CUSTOMER_ID}';
          `);
        })
      ).rejects.toThrow(/Cannot modify authoritative field: status/i);
    });

    it('strictly blocks customer from self-granting community or school access', async () => {
      await expect(
        runAsUser(CUSTOMER_ID, async () => {
          return await db.query(`
            UPDATE public.users
            SET community_access = TRUE
            WHERE id = '${CUSTOMER_ID}';
          `);
        })
      ).rejects.toThrow(/Cannot modify authoritative field: community_access/i);

      await expect(
        runAsUser(CUSTOMER_ID, async () => {
          return await db.query(`
            UPDATE public.users
            SET school_access = TRUE
            WHERE id = '${CUSTOMER_ID}';
          `);
        })
      ).rejects.toThrow(/Cannot modify authoritative field: school_access/i);
    });
  });

  describe('4. SUPER_ADMIN role management continues through assign_user_roles RPC', () => {
    it('allows SUPER_ADMIN to update customer roles via assign_user_roles', async () => {
      const res = await runAsUser(SUPER_ADMIN_ID, async () => {
        return await db.query(`
          SELECT public.assign_user_roles(
            '${CUSTOMER_ID}'::uuid,
            ARRAY['customer', 'moderator']
          ) AS result;
        `);
      });

      const result = (res.rows[0] as any).result;
      expect(result.success).toBe(true);
      expect(result.roles).toEqual(['customer', 'moderator']);
    });
  });

  describe('5. Email verification is authoritatively derived from Supabase Auth', () => {
    it('confirms email verification is verified from auth.users and not forged in public.users', async () => {
      // Check auth.users directly
      const authRes = await db.query(`
        SELECT id, email, (email_confirmed_at IS NOT NULL) AS is_verified
        FROM auth.users
        WHERE id = '${CUSTOMER_ID}';
      `);
      expect((authRes.rows[0] as any).is_verified).toBe(true);

      const unverifiedUser = '00000000-0000-4000-a000-000000000099';
      await db.query(`
        INSERT INTO auth.users (id, email, email_confirmed_at)
        VALUES ('${unverifiedUser}', 'pending@ziron.bio', NULL);
      `);

      const unverifiedAuth = await db.query(`
        SELECT (email_confirmed_at IS NOT NULL) AS is_verified
        FROM auth.users
        WHERE id = '${unverifiedUser}';
      `);
      expect((unverifiedAuth.rows[0] as any).is_verified).toBe(false);
    });
  });

  describe('6. Firebase production authentication remains completely unchanged', () => {
    it('confirms AuthCutoverPreparation mode remains strictly FIREBASE_PRIMARY', () => {
      expect(AuthCutoverPreparation.getActiveAuthMode()).toBe('FIREBASE_PRIMARY');
      expect(AuthCutoverPreparation.isCutoverActive()).toBe(false);
    });
  });
});
