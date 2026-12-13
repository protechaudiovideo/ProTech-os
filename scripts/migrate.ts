// Applies migrations/*.sql. On Vercel it runs during the build (scripts/vercel-build.sh) for preview
// deployments; production migrations only run when ALLOW_PRODUCTION_MIGRATIONS=true.
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { closeDb, getDb, getPool } from '../server/db';
import { copyAccountsFromMain, prepareRehearsalDatabase, usesRehearsalDatabase } from '../server/platform/rehearsal-db';
import { openSource } from '../server/datamove/source';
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
if (usesRehearsalDatabase() && process.env.DATABASE_URL) {
  // Bring the ProTech OS accounts across from the main database (read-only), so nobody re-creates them.
  // A failure here never fails the build: /setup still works.
  try {
    const main = await openSource(process.env.DATABASE_URL);
    try {
      const copied = await copyAccountsFromMain(main, getPool());
      console.log(copied ? `Rehearsal database: brought across ${copied.users} account(s) and ${copied.roles} custom role(s) from the main database.` : 'Rehearsal database: no new accounts on main.');
    } finally {
      await main.close();
    }
  } catch (err) {
    console.error(`Rehearsal database: could not bring accounts across (${err instanceof Error ? err.message : String(err)}); use /setup instead.`);
  }
}
if (usesRehearsalDatabase()) {
  // The first rehearsal copy runs here, once (server/datamove/rehearsal-build.ts). It never fails the build.
  try {
    const { logRehearsalReport, runFirstRehearsalCopy } = await import('../server/datamove/rehearsal-build');
    await runFirstRehearsalCopy(db);
    await logRehearsalReport(db);
    // D-Tools quotes flagged for a total difference: their numbers, for checking the rebuild (read-only).
    const { logDToolsQuoteCheck, logDToolsStatusTally, refreshStaleQuotes } = await import('../server/datamove/dtools/build-check');
    await refreshStaleQuotes(db).catch((err: unknown) => console.error(`D-Tools quote check: import stopped (${err instanceof Error ? err.message : String(err)})`));
    await logDToolsQuoteCheck(db).catch((err: unknown) => console.error(`D-Tools quote check: stopped (${err instanceof Error ? err.message : String(err)})`));
    await logDToolsStatusTally(db).catch((err: unknown) => console.error(`D-Tools statuses: stopped (${err instanceof Error ? err.message : String(err)})`));
    // CompanyCam: counts only (projects, photos, matched / unmatched), when a CompanyCam token is set here. Read-only.
    const { logCompanyCamCheck } = await import('../server/datamove/companycam/build-check');
    await logCompanyCamCheck(db).catch((err: unknown) => console.error(`CompanyCam check: stopped (${err instanceof Error ? err.message : String(err)})`));
    // Crons do not run on previews: each preview build carries a CompanyCam copy Ben started forward (~30 min).
    const { continueCompanyCamMove } = await import('../server/datamove/companycam/build-check');
    await continueCompanyCamMove(db, { resumeStoppedImport: true }).catch((err: unknown) => console.error(`CompanyCam move: stopped (${err instanceof Error ? err.message : String(err)})`));
  } catch (err) {
    console.error(`Rehearsal copy: stopped (${err instanceof Error ? err.message : String(err)}); Admin → Data move can carry on.`);
  }
}
await closeDb();
console.log('Migrations applied.');
