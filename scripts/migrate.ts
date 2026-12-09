// Applies migrations/*.sql. On Vercel it runs during the build (scripts/vercel-build.sh) for preview
// deployments; production migrations only run when ALLOW_PRODUCTION_MIGRATIONS=true.
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { closeDb, getDb } from '../server/db';
import { ensureBuiltInRoles } from '../server/core/seed';

const db = getDb();
await migrate(db, { migrationsFolder: 'migrations', migrationsSchema: 'drizzle' });
await ensureBuiltInRoles(db);
await closeDb();
console.log('Migrations applied.');
