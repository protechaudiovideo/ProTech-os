// Fresh e2e database with one user per built-in role. Run by the Playwright web server command
// (Playwright starts the server before its globalSetup, so this cannot be a globalSetup).
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { eq } from 'drizzle-orm';
import { roles, users } from '../../shared/schema';
import { ensureBuiltInRoles } from '../../server/core/seed';
import { hashPassword } from '../../server/auth/password';
import { E2E_USERS, PASSWORD } from './users';

async function prepare() {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/protech_os_e2e';
  const admin = new pg.Client({ connectionString: url.replace(/\/[^/]+$/, '/postgres') });
  await admin.connect();
  const name = new URL(url).pathname.slice(1);
  const exists = await admin.query('select 1 from pg_database where datname = $1', [name]);
  if (!exists.rowCount) await admin.query(`create database "${name}"`);
  await admin.end();

  const pool = new pg.Pool({ connectionString: url });
  await pool.query('drop schema if exists core cascade; drop schema if exists drizzle cascade;');
  const db = drizzle(pool, { schema: { roles, users } });
  await migrate(db, { migrationsFolder: 'migrations', migrationsSchema: 'drizzle' });
  await ensureBuiltInRoles(db as never);
  const hash = await hashPassword(PASSWORD);
  for (const u of E2E_USERS) {
    const [role] = await db.select().from(roles).where(eq(roles.key, u.role));
    await db.insert(users).values({ email: u.email, name: u.name, roleId: role!.id, passwordHash: hash });
  }
  await pool.end();
}

await prepare();
console.log('E2E database ready.');
