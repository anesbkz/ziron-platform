import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import * as fs from 'fs';
import * as path from 'path';

describe('ZIRON Supabase — Admin Role Governance RPC (Migration 07)', () => {
  let db: PGlite;

  const SUPER_ADMIN_ID = '00000000-0000-4000-a000-000000000001';
  const ADMIN_ID = '00000000-0000-4000-a000-000000000002';
  const MODERATOR_ID = '00000000-0000-4000-a000-000000000003';
  const CUSTOMER_ID = '00000000-0000-4000-a000-000000000004';
  const INACTIVE_ADMIN_ID = '00000000-0000-4000-a000-000000000005';

  beforeAll(async () => {
    db = new PGlite();

    // 1. Mock auth schema and uid/role helpers
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY,
        email TEXT UNIQUE,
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

    // 2. Load and execute all migrations 01 to 07 in order
    const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations');
    const migrationFiles = [
      '20261013000001_initial_schema.sql',
      '20261013000002_functions_and_triggers.sql',
      '20261013000003_rls_policies.sql',
      '20261013000004_indexes.sql',
      '20261013000005_auth_bridge_and_hooks.sql',
      '20261013000006_core_backend_operations.sql',
      '20261013000007_admin_role_governance.sql',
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

    // 4. Seed Auth users
    await db.query(`
      INSERT INTO auth.users (id, email) VALUES
      ('${SUPER_ADMIN_ID}', 'superadmin@ziron.bio'),
      ('${ADMIN_ID}', 'admin@ziron.bio'),
      ('${MODERATOR_ID}', 'mod@ziron.bio'),
      ('${CUSTOMER_ID}', 'customer@ziron.bio'),
      ('${INACTIVE_ADMIN_ID}', 'inactive_admin@ziron.bio');
    `);
  });

  beforeEach(async () => {
    // Reset public.users profiles to baseline roles before each test
    await db.exec(`
      UPDATE public.users SET roles = ARRAY['super_admin'::user_role], full_name = 'Super Admin Root', status = 'active' WHERE id = '${SUPER_ADMIN_ID}';
      UPDATE public.users SET roles = ARRAY['admin'::user_role], full_name = 'Operations Admin', status = 'active' WHERE id = '${ADMIN_ID}';
      UPDATE public.users SET roles = ARRAY['moderator'::user_role], full_name = 'Community Moderator', status = 'active' WHERE id = '${MODERATOR_ID}';
      UPDATE public.users SET roles = ARRAY['customer'::user_role], full_name = 'Verified Subject', status = 'active' WHERE id = '${CUSTOMER_ID}';
      UPDATE public.users SET roles = ARRAY['admin'::user_role], full_name = 'Suspended Admin', status = 'suspended' WHERE id = '${INACTIVE_ADMIN_ID}';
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

  describe('1. SUPER_ADMIN can assign allowed roles', () => {
    it('allows SUPER_ADMIN to assign customer and moderator roles to a user', async () => {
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
      expect(result.target_user_id).toBe(CUSTOMER_ID);
      expect(result.roles).toEqual(['customer', 'moderator']);

      // Verify table state
      const check = await db.query(`SELECT roles::text as roles_str FROM public.users WHERE id = '${CUSTOMER_ID}';`);
      expect((check.rows[0] as any).roles_str).toContain('customer');
      expect((check.rows[0] as any).roles_str).toContain('moderator');
    });

    it('allows SUPER_ADMIN to promote a user to admin', async () => {
      const res = await runAsUser(SUPER_ADMIN_ID, async () => {
        return await db.query(`
          SELECT public.assign_user_roles(
            '${CUSTOMER_ID}'::uuid,
            ARRAY['admin']
          ) AS result;
        `);
      });

      const result = (res.rows[0] as any).result;
      expect(result.success).toBe(true);
      expect(result.roles).toEqual(['admin']);
    });

    it('records an authoritative immutable audit log on role changes', async () => {
      await runAsUser(SUPER_ADMIN_ID, async () => {
        await db.query(`
          SELECT public.assign_user_roles(
            '${CUSTOMER_ID}'::uuid,
            ARRAY['admin']
          );
        `);
      });

      const audit = await db.query(`
        SELECT action, resource_type, resource_id, previous_state, new_state
        FROM public.audit_logs
        WHERE resource_id = '${CUSTOMER_ID}'
        ORDER BY created_at DESC
        LIMIT 1;
      `);

      expect(audit.rows.length).toBe(1);
      const log: any = audit.rows[0];
      expect(log.action).toBe('USER_ROLE_CHANGED');
      expect(log.resource_type).toBe('users');
      expect(JSON.stringify(log.new_state.roles)).toContain('admin');
    });
  });

  describe('2. Non-SUPER_ADMIN cannot assign privileged roles', () => {
    it('prevents ADMIN from granting admin or super_admin roles to another user', async () => {
      // Admin attempting to grant admin role
      await expect(
        runAsUser(ADMIN_ID, async () => {
          return await db.query(`
            SELECT public.assign_user_roles(
              '${MODERATOR_ID}'::uuid,
              ARRAY['admin']
            );
          `);
        })
      ).rejects.toThrow(/Privilege escalation guard: only super_admin may assign or change privileged roles/i);

      // Admin attempting to grant super_admin role
      await expect(
        runAsUser(ADMIN_ID, async () => {
          return await db.query(`
            SELECT public.assign_user_roles(
              '${MODERATOR_ID}'::uuid,
              ARRAY['super_admin']
            );
          `);
        })
      ).rejects.toThrow(/only an authorized super_admin may assign, alter, or promote the super_admin role/i);
    });

    it('prevents ADMIN from altering an existing SUPER_ADMIN account', async () => {
      await expect(
        runAsUser(ADMIN_ID, async () => {
          return await db.query(`
            SELECT public.assign_user_roles(
              '${SUPER_ADMIN_ID}'::uuid,
              ARRAY['customer']
            );
          `);
        })
      ).rejects.toThrow(/only an authorized super_admin may assign, alter, or promote the super_admin role/i);
    });

    it('prevents MODERATOR or CUSTOMER from assigning any roles', async () => {
      // Moderator
      await expect(
        runAsUser(MODERATOR_ID, async () => {
          return await db.query(`
            SELECT public.assign_user_roles(
              '${CUSTOMER_ID}'::uuid,
              ARRAY['customer']
            );
          `);
        })
      ).rejects.toThrow(/lacks administrative authority/i);

      // Customer
      await expect(
        runAsUser(CUSTOMER_ID, async () => {
          return await db.query(`
            SELECT public.assign_user_roles(
              '${CUSTOMER_ID}'::uuid,
              ARRAY['admin']
            );
          `);
        })
      ).rejects.toThrow(/lacks administrative authority/i);
    });
  });

  describe('3. SUPER_ADMIN cannot be demoted/removed through this RPC', () => {
    it('strictly prevents demoting or removing super_admin from a super_admin account', async () => {
      await expect(
        runAsUser(SUPER_ADMIN_ID, async () => {
          return await db.query(`
            SELECT public.assign_user_roles(
              '${SUPER_ADMIN_ID}'::uuid,
              ARRAY['admin']
            );
          `);
        })
      ).rejects.toThrow(/Security restriction: a super_admin cannot be demoted or removed through this RPC/i);

      // Verify SUPER_ADMIN role remains intact
      const check = await db.query(`SELECT roles::text as roles_str FROM public.users WHERE id = '${SUPER_ADMIN_ID}';`);
      expect((check.rows[0] as any).roles_str).toContain('super_admin');
    });
  });

  describe('4. Invalid roles are rejected', () => {
    it('rejects unrecognized role strings with clear domain error', async () => {
      await expect(
        runAsUser(SUPER_ADMIN_ID, async () => {
          return await db.query(`
            SELECT public.assign_user_roles(
              '${CUSTOMER_ID}'::uuid,
              ARRAY['customer', 'system_hacker']
            );
          `);
        })
      ).rejects.toThrow(/Invalid role "system_hacker": role is not recognized as a valid application role/i);
    });

    it('rejects empty role arrays because users must retain at least one role', async () => {
      await expect(
        runAsUser(SUPER_ADMIN_ID, async () => {
          return await db.query(`
            SELECT public.assign_user_roles(
              '${CUSTOMER_ID}'::uuid,
              ARRAY[]::text[]
            );
          `);
        })
      ).rejects.toThrow(/user must retain at least one role/i);
    });
  });

  describe('5. Unauthorized users and invalid callers are rejected', () => {
    it('rejects unauthenticated (anonymous) callers', async () => {
      await expect(
        runAsUser(null, async () => {
          return await db.query(`
            SELECT public.assign_user_roles(
              '${CUSTOMER_ID}'::uuid,
              ARRAY['customer']
            );
          `);
        })
      ).rejects.toThrow(/Authentication required: caller must be authenticated/i);
    });

    it('rejects inactive or suspended administrators', async () => {
      await expect(
        runAsUser(INACTIVE_ADMIN_ID, async () => {
          return await db.query(`
            SELECT public.assign_user_roles(
              '${CUSTOMER_ID}'::uuid,
              ARRAY['customer']
            );
          `);
        })
      ).rejects.toThrow(/caller account is not active/i);
    });

    it('rejects non-existent target users', async () => {
      const NON_EXISTENT_ID = '00000000-0000-4000-a000-000000000099';
      await expect(
        runAsUser(SUPER_ADMIN_ID, async () => {
          return await db.query(`
            SELECT public.assign_user_roles(
              '${NON_EXISTENT_ID}'::uuid,
              ARRAY['customer']
            );
          `);
        })
      ).rejects.toThrow(/Target user not found/i);
    });
  });

  describe('6. Existing unrelated role behavior remains unchanged', () => {
    it('preserves user field immutability trigger behavior for direct client updates', async () => {
      // Direct UPDATE on roles from customer client must still be blocked by enforce_user_field_immutability
      await expect(
        runAsUser(CUSTOMER_ID, async () => {
          return await db.query(`
            UPDATE public.users
            SET roles = ARRAY['super_admin'::user_role]
            WHERE id = '${CUSTOMER_ID}';
          `);
        })
      ).rejects.toThrow(/Cannot modify authoritative field: roles/i);
    });
  });
});
