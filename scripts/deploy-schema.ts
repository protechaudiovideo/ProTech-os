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
    if (index < 58) {
      // Report counts only. A row edited since review should be left alone.
      const { rows: [titles] } = await getPool().query(`
        SELECT count(*)::int AS total, count(match_name)::int AS renamed,
          count(DISTINCT name) FILTER (WHERE match_name IS NOT NULL)::int AS distinct_titles,
          count(*) FILTER (WHERE match_name IS NOT NULL AND file_name = '__link__')::int AS online
        FROM projects.product_manuals`);
      console.log('Projects manual titles', JSON.stringify(titles));
    }
  }
  if (scope === 'preview' && process.env.VERCEL_GIT_COMMIT_MESSAGE?.startsWith('[staff-auth]')) {
    const { verifyPreviewAuth } = await import('./verify-preview-auth');
    await verifyPreviewAuth(getDb());
  }
  console.log('Deployment schema ready.');
  if (scope === 'production') {
    const pool = getPool();
    const { rows: [counts] } = await pool.query(`select
      (select count(*) from core.users where is_active) as active_users,
      (select count(*) from core.users u join core.roles r on u.role_id = r.id where r.is_admin and u.is_active
        and (u.auth_method is null or u.invite_accepted_at is not null) and (u.password_hash is not null or u.google_sub is not null)) as admins,
      (select count(*) from projects.projects) as projects,
      (select count(*) from proposals.products) as catalog,
      (select count(*) from core.photos) as photos`);
    console.log('Production snapshot totals', counts);
    if (!Number(counts.admins) || !Number(counts.projects) || !Number(counts.catalog)) throw new Error('Verify snapshot before launch.');
    if (process.env.COPY_LIVE_FILES === 'true') {
      const { verifySnapshot, retireSnapshotCredentials } = await import('./prepare-live');
      verifySnapshot(scope, target);
      await retireSnapshotCredentials(pool);
      const { copyLiveFiles } = await import('./copy-live-files');
      await copyLiveFiles();
      await pool.query('update drizzle.live_snapshot set files_verified_at = now() where id = 1');
    }
    const ready = await pool.query('select id from drizzle.live_snapshot where id = 1 and files_verified_at is not null');
    if (!ready.rowCount) throw new Error('The file copy has not been verified.');
  }
} finally {
  await closeDb();
}
