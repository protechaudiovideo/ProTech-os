// Applies migrations/*.sql. On Vercel it runs during the build (scripts/vercel-build.sh) for preview
// deployments; production migrations only run when ALLOW_PRODUCTION_MIGRATIONS=true.
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { closeDb, getDb, getPool } from '../server/db';
import { prepareRehearsalDatabase, usesRehearsalDatabase } from '../server/platform/rehearsal-db';
import { ensureBuiltInRoles } from '../server/core/seed';

if (usesRehearsalDatabase()) {
  console.log('Preview build on the Phase 6 rehearsal database (REHEARSAL_DATABASE_URL).');
  const prep = await prepareRehearsalDatabase(getPool());
  console.log(`Rehearsal database: ${prep.action}: ${'reason' in prep ? prep.reason : `${prep.tables} empty tables in ${prep.schemas.length} schemas cleared; migrations rebuild them`}`);
  if (prep.action === 'refused') throw new Error(`Rehearsal database not migrated: ${prep.reason}`);
}
const db = getDb();
await migrate(db, { migrationsFolder: 'migrations', migrationsSchema: 'drizzle' });
await ensureBuiltInRoles(db);
await closeDb();
console.log('Migrations applied.');
