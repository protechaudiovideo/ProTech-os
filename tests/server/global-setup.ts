// Prepares a clean test database once per run: drops everything and applies the migrations.
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/protech_os_test';

export default async function setup() {
  const pool = new pg.Pool({ connectionString: TEST_DB });
  await pool.query('drop schema if exists core cascade; drop schema if exists intake cascade; drop schema if exists sign cascade; drop schema if exists proposals cascade; drop schema if exists projects cascade; drop schema if exists inventory cascade; drop schema if exists kgear cascade; drop schema if exists origin cascade; drop schema if exists rackbuilder cascade; drop schema if exists timeclock cascade; drop schema if exists autosms cascade; drop schema if exists missioncontrol cascade; drop schema if exists protrack cascade; drop schema if exists datamove cascade; drop schema if exists balances cascade; drop schema if exists purchasing cascade; drop schema if exists layout cascade; drop schema if exists onboarding cascade; drop schema if exists drizzle cascade;');
  await migrate(drizzle(pool), { migrationsFolder: 'migrations', migrationsSchema: 'drizzle' });
  await pool.end();
}
