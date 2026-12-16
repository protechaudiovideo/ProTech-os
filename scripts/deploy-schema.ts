// Vercel deploys apply SQL only. The historical rehearsal/import script is never a deploy hook.
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { closeDb, getDb, getPool } from '../server/db';
import { pickDatabaseUrl } from '../server/platform/rehearsal-db';

const scope = process.env.VERCEL_ENV;
const config = { migrationsFolder: 'migrations', migrationsSchema: 'drizzle' };
const migrations = readMigrationFiles(config);
const target = pickDatabaseUrl();
if (!target || (scope !== 'preview' && scope !== 'production')) throw new Error('Missing deployment target');
const endpoint = (url: string) => new URL(url).hostname.replace(/-pooler\./, '.');
if (scope === 'preview' && process.env.DATABASE_URL && endpoint(target) === endpoint(process.env.DATABASE_URL)) {
  throw new Error('Refusing to migrate a shared preview endpoint.');
}
if (scope === 'production') {
  const e = process.env;
  if (!e.APP_URL?.startsWith('https://') || !e.DATA_ENCRYPTION_KEY || !e.LIVE_BLOB_READ_WRITE_TOKEN ||
      e.LIVE_BLOB_READ_WRITE_TOKEN === e.BLOB_READ_WRITE_TOKEN || !e.GOOGLE_CLIENT_ID || !e.GOOGLE_CLIENT_SECRET) {
    throw new Error('Production requires an HTTPS origin, Google login, encryption and its own private file store.');
  }
  if (e.REHEARSAL_DATABASE_URL || (e.DATABASE_URL && endpoint(target) === endpoint(e.DATABASE_URL))) {
    throw new Error('Production must use a dedicated live snapshot.');
  }
}
try {
  const { rows } = await getPool().query('select created_at, hash from drizzle.__drizzle_migrations order by created_at desc limit 1');
  const index = migrations.findIndex(m => m.folderMillis === Number(rows[0]?.created_at) && m.hash === rows[0]?.hash);
  if (index < 46) throw new Error('Unknown database version. Review before migrating.');
  if (index < migrations.length - 1) {
    if (scope === 'production' && process.env.ALLOW_PRODUCTION_MIGRATIONS !== 'true') {
      throw new Error('Live schema needs an approved migration.');
    }
    await migrate(getDb(), config);
  }
  console.log('Deployment schema ready. No data imports run.');
} finally {
  await closeDb();
}
