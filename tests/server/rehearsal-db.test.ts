// The Phase 6 rehearsal database switch (server/platform/rehearsal-db.ts).
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copyAccountsFromMain, pickDatabaseUrl, prepareRehearsalDatabase, usesRehearsalDatabase } from '../../server/platform/rehearsal-db';

describe('which database a process uses', () => {
  it('deployed environments require dedicated endpoints, local keeps DATABASE_URL', () => {
    const base = { LIVE_DATABASE_URL: 'postgres://live', DATABASE_URL: 'postgres://main', REHEARSAL_DATABASE_URL: 'postgres://rehearsal' };
    expect(pickDatabaseUrl({ ...base, VERCEL_ENV: 'preview' })).toBe('postgres://rehearsal');
    expect(pickDatabaseUrl({ ...base, VERCEL_ENV: 'production' })).toBe('postgres://live');
    expect(() => pickDatabaseUrl({ VERCEL_ENV: 'production', DATABASE_URL: 'postgres://main' })).toThrow(/LIVE_DATABASE_URL/);
    expect(pickDatabaseUrl({ ...base })).toBe('postgres://main');
    expect(() => pickDatabaseUrl({ DATABASE_URL: 'postgres://main', REHEARSAL_DATABASE_URL: '  ', VERCEL_ENV: 'preview' })).toThrow(/REHEARSAL_DATABASE_URL/);
    expect(usesRehearsalDatabase({ ...base, VERCEL_ENV: 'production' })).toBe(false);
  });
});

describe('preparing a schema-only rehearsal branch', () => {
  const name = 'rehearsal_prep_test';
  const adminUrl = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/protech_os_test');
  let pool: pg.Pool;
  const admin = async (sql: string) => {
    const c = new pg.Client({ connectionString: adminUrl.toString() });
    await c.connect();
    try { await c.query(sql); } finally { await c.end(); }
  };
  // What a schema-only branch of main looks like: the app's schemas and tables, an empty migration history.
  const schemaOnly = async () => {
    await pool.query(`drop schema if exists core cascade; drop schema if exists kgear cascade; drop schema if exists drizzle cascade;
      create schema core; create table core.users (id serial primary key, email text);
      create schema kgear; create table kgear.projects (id serial primary key);
      create schema drizzle; create table drizzle.__drizzle_migrations (id serial primary key, hash text, created_at bigint);`);
  };

  beforeAll(async () => {
    await admin(`drop database if exists ${name}`);
    await admin(`create database ${name}`);
    const url = new URL(adminUrl); url.pathname = `/${name}`;
    pool = new pg.Pool({ connectionString: url.toString() });
  });
  afterAll(async () => {
    await pool.end();
    await admin(`drop database if exists ${name}`);
  });

  it('an empty database needs nothing', async () => {
    expect(await prepareRehearsalDatabase(pool)).toMatchObject({ action: 'none' });
  });

  it('empty tables and no history: the empty structure is cleared so migrations rebuild it', async () => {
    await schemaOnly();
    expect(await prepareRehearsalDatabase(pool)).toEqual({ action: 'cleared', schemas: ['core', 'kgear'], tables: 2 });
    const left = (await pool.query(`select nspname from pg_namespace where nspname in ('core','kgear','drizzle')`)).rows;
    expect(left).toEqual([]);
  });

  it('refuses and changes nothing if any table has a row', async () => {
    await schemaOnly();
    await pool.query(`insert into kgear.projects default values`);
    expect(await prepareRehearsalDatabase(pool)).toMatchObject({ action: 'refused', reason: expect.stringContaining('kgear.projects has rows') });
    expect((await pool.query(`select count(*)::int as n from kgear.projects`)).rows[0].n).toBe(1);
    expect((await pool.query(`select count(*)::int as n from pg_tables where schemaname in ('core','kgear')`)).rows[0].n).toBe(2);
  });

  it('leaves a database with migration history alone', async () => {
    await schemaOnly();
    await pool.query(`insert into drizzle.__drizzle_migrations (hash, created_at) values ('x', 1)`);
    expect(await prepareRehearsalDatabase(pool)).toMatchObject({ action: 'none', reason: 'migration history present (1)' });
    expect((await pool.query(`select count(*)::int as n from pg_tables where schemaname in ('core','kgear')`)).rows[0].n).toBe(2);
  });
});

describe('bringing the ProTech OS accounts across to the rehearsal database', () => {
  it('copies roles, module levels, users and overrides from main (read-only); people keep their passwords', async () => {
    const { migrate } = await import('drizzle-orm/node-postgres/migrator');
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const { eq, sql } = await import('drizzle-orm');
    const { db, createUser, resetDb } = await import('./helpers');
    const { rolePermissions, roles, userPermissionOverrides } = await import('@shared/schema');
    const { ensureBuiltInRoles } = await import('../../server/core/seed');
    const { openSource } = await import('../../server/datamove/source');
    const { verifyPassword } = await import('../../server/auth/password');

    // "Main": the test database with an admin, a technician, a changed role level and a per-user override.
    await resetDb();
    const ben = await createUser({ email: 'ben@protech.example', role: 'admin', password: 'ben password 123' });
    const tech = await createUser({ email: 'tess@protech.example', role: 'technician' });
    const [techRole] = await db.select().from(roles).where(eq(roles.key, 'technician'));
    await db.update(rolePermissions).set({ level: 'view' }).where(sql`${rolePermissions.roleId} = ${techRole!.id} and ${rolePermissions.module} = 'kgear'`);
    await db.insert(userPermissionOverrides).values({ userId: tech.id, module: 'inventory', level: 'edit' });

    // "Rehearsal": an empty database with the schema and built-in roles, as a fresh preview build leaves it.
    const adminUrl = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/protech_os_test');
    const name = 'rehearsal_accounts_test';
    const admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name}`);
    const url = new URL(adminUrl); url.pathname = `/${name}`;
    const pool = new pg.Pool({ connectionString: url.toString() });
    let pat: { id: string } | undefined;
    try {
      const rdb = drizzle(pool);
      await migrate(rdb, { migrationsFolder: 'migrations', migrationsSchema: 'drizzle' });
      await ensureBuiltInRoles(drizzle(pool, { schema: await import('@shared/schema') }) as never);

      const main = await openSource(adminUrl.toString());
      try {
        expect(await copyAccountsFromMain(main, pool)).toEqual({ users: 2, roles: 0 });
        expect(await copyAccountsFromMain(main, pool)).toBeNull(); // nothing new on main

        // Someone invited on main later is brought across; accounts and levels already here are left alone.
        await pool.query(`update core.role_permissions set level = 'none' where module = 'kgear' and role_id = (select id from core.roles where key = 'technician')`);
        pat = await createUser({ email: 'Pat@Protech.example', role: 'technician' });
        await db.execute(sql`update core.users set name = 'Ben renamed on main' where id = ${ben.id}`);
        const added = await copyAccountsFromMain(main, pool);
        expect(added!.roles).toBe(0);
        const emails = (await pool.query(`select email from core.users order by email`)).rows.map((r) => r.email);
        expect(emails).toContain('Pat@Protech.example');
        expect(added!.users).toBe(1);
        expect(emails).toHaveLength(3);
        expect((await pool.query(`select name from core.users where id = $1`, [ben.id])).rows[0].name).not.toBe('Ben renamed on main');
        expect((await pool.query(`select level::text from core.role_permissions p join core.roles r on r.id = p.role_id where r.key = 'technician' and p.module = 'kgear'`)).rows[0].level).toBe('none');
        await pool.query(`update core.role_permissions set level = 'view' where module = 'kgear' and role_id = (select id from core.roles where key = 'technician')`);
      } finally {
        await main.close();
      }

      const rows = (await pool.query(`select u.id::text, u.email, u.password_hash, r.key from core.users u join core.roles r on r.id = u.role_id where u.id <> all($1::uuid[]) order by u.email`, [[pat!.id]])).rows;
      expect(rows.map((r) => [r.id, r.email, r.key])).toEqual([[ben.id, 'ben@protech.example', 'admin'], [tech.id, 'tess@protech.example', 'technician']]);
      expect(await verifyPassword(rows[0].password_hash, 'ben password 123')).toBe(true);
      const level = (await pool.query(`select p.level::text from core.role_permissions p join core.roles r on r.id = p.role_id where r.key = 'technician' and p.module = 'kgear'`)).rows[0];
      expect(level.level).toBe('view');
      expect((await pool.query(`select module, level::text from core.user_permission_overrides`)).rows).toEqual([{ module: 'inventory', level: 'edit' }]);
    } finally {
      await pool.end();
      await admin.query(`drop database if exists ${name}`);
      await admin.end();
    }
  }, 120_000);
});
