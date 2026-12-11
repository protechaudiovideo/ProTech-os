// The Phase 6 rehearsal database switch (server/platform/rehearsal-db.ts).
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pickDatabaseUrl, prepareRehearsalDatabase, usesRehearsalDatabase } from '../../server/platform/rehearsal-db';

describe('which database a process uses', () => {
  it('a preview with REHEARSAL_DATABASE_URL uses it; production and everything else keep DATABASE_URL', () => {
    const base = { DATABASE_URL: 'postgres://main', REHEARSAL_DATABASE_URL: 'postgres://rehearsal' };
    expect(pickDatabaseUrl({ ...base, VERCEL_ENV: 'preview' })).toBe('postgres://rehearsal');
    expect(pickDatabaseUrl({ ...base, VERCEL_ENV: 'production' })).toBe('postgres://main');
    expect(pickDatabaseUrl({ ...base })).toBe('postgres://main');
    expect(pickDatabaseUrl({ DATABASE_URL: 'postgres://main', REHEARSAL_DATABASE_URL: '  ', VERCEL_ENV: 'preview' })).toBe('postgres://main');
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
