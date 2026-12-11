// Phase 6 rehearsal copies, run by the rehearsal preview's build (scripts/migrate.ts), so nobody has to press Start
// for each app (D-35). Previews don't run Vercel's scheduled jobs, so the build does the work itself, in the same
// runner and lease as the every-minute job. What a build copies is decided by runFirstRehearsalCopy below. It never
// runs in production (the caller only calls it on a rehearsal preview, and the runner refuses production on its own).
import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { datamoveChecks, datamoveRuns, datamoveUnmatched, syncRuns, users } from '@shared/schema';
import type { Db } from '../db';
import { columnsCheck, tablesCheck } from './checks';
import { COPIERS } from './registry';
import { openSource } from './source';
import { ACTIVE, isConfigured, startRun, tick } from './runner';

/**
 * The rehearsal preview's build runs the copies itself (previews have no scheduled jobs):
 *  - an app with an address (SRC_*) and no copy yet is copied (the first build copies them all; an address
 *    added later, as KGEAR's, is copied by the next build);
 *  - once, the CRM customers are imported from D-Tools (read only) so copied rows can link to them, and every
 *    app whose copy had unmatched customers before that import is copied again;
 *  - an app is copied again when people it could not match now have a ProTech OS account, or when the copy
 *    has been updated for the columns or tables its last run warned about.
 * A copy run again updates rows; it never duplicates them. Anything else is run from Admin → Data move.
 */
export async function runFirstRehearsalCopy(db: Db, opts: { budgetMs?: number; log?: (msg: string) => void; importCustomers?: (db: Db) => Promise<boolean> } = {}): Promise<'skipped' | 'done' | 'partial'> {
  const log = opts.log ?? ((m: string) => console.log(`Rehearsal copy: ${m}`));
  const end = Date.now() + (opts.budgetMs ?? 25 * 60_000);
  const apps = COPIERS.filter(isConfigured);
  if (!apps.length) {
    log('no SRC_*_DATABASE_URL settings, nothing to copy.');
    return 'skipped';
  }
  const notSet = COPIERS.filter((c) => !isConfigured(c)).map((c) => c.envVar);
  if (notSet.length) log(`not set: ${notSet.join(', ')}.`);

  const runs = await db.select().from(datamoveRuns).orderBy(desc(datamoveRuns.id));
  const latest = new Map<string, (typeof runs)[number]>();
  for (const r of runs) if (!latest.has(r.app)) latest.set(r.app, r);
  // A copy an earlier build left running is carried on below; it is not started again.
  const running = [...latest.values()].filter((r) => ACTIVE.includes(r.status)).map((r) => r.app);
  for (const app of running) latest.delete(app);

  const reasons = new Map<string, string>();
  for (const c of apps) if (!latest.has(c.key) && !running.includes(c.key)) reasons.set(c.key, 'not copied yet');

  // Customers from D-Tools, once, then the apps that were missing them.
  const importedNow = await (opts.importCustomers ?? importCustomersOnce)(db).catch((err: unknown) => {
    log(`D-Tools customer import stopped (${err instanceof Error ? err.message : String(err)}).`);
    return false;
  });
  if (importedNow) {
    for (const [app, r] of latest) {
      const [{ n }] = await db.select({ n: count() }).from(datamoveUnmatched).where(and(eq(datamoveUnmatched.runId, r.id), eq(datamoveUnmatched.kind, 'customer')));
      if (n > 0 && apps.some((c) => c.key === app)) reasons.set(app, reasons.get(app) ?? `${n} customer(s) were unmatched before the D-Tools import`);
    }
  }
  // People who have an account now.
  for (const [app, r] of latest) {
    if (reasons.has(app) || !apps.some((c) => c.key === app)) continue;
    const [{ n }] = await db
      .select({ n: count() })
      .from(datamoveUnmatched)
      .innerJoin(users, sql`lower(${users.email}) = ${datamoveUnmatched.key}`)
      .where(and(eq(datamoveUnmatched.runId, r.id), eq(datamoveUnmatched.kind, 'person')));
    if (n > 0) reasons.set(app, `${n} unmatched person(s) now have an account`);
  }

  // Column or table warnings the copy has since learned about (an update to the copier).
  for (const [app, r] of latest) {
    if (reasons.has(app)) continue;
    const copier = apps.find((c) => c.key === app);
    if (!copier) continue;
    const warned = await db
      .select({ step: datamoveChecks.step, kind: datamoveChecks.kind })
      .from(datamoveChecks)
      .where(and(eq(datamoveChecks.runId, r.id), eq(datamoveChecks.status, 'warn'), inArray(datamoveChecks.kind, ['columns', 'tables'])));
    if (!warned.length) continue;
    const source = await openSource(process.env[copier.envVar]!.trim());
    try {
      let resolved = true;
      for (const w of warned) {
        const step = copier.steps.find((st) => st.key === w.step);
        const now = w.kind === 'tables' ? await tablesCheck(source, copier) : step ? await columnsCheck(source, step) : null;
        if (now?.status !== 'pass') resolved = false;
      }
      if (resolved) reasons.set(app, `the copy now handles the ${warned.length} column/table warning(s) of its last run`);
    } finally {
      await source.close();
    }
  }

  if (!reasons.size && !running.length) {
    log('nothing new to copy; run it again from Admin → Data move.');
    return 'skipped';
  }
  for (const app of running) log(`carrying on ${app}: started earlier.`);
  for (const [app, why] of reasons) log(`copying ${app}: ${why}.`);
  for (const app of reasons.keys()) await startRun(db, app, null);

  let finished = false;
  while (Date.now() < end) {
    const msg = await tick(db, { budgetMs: Math.max(10_000, Math.min(240_000, end - Date.now())) });
    log(msg);
    if (msg === 'No data move is running.') {
      finished = true;
      break;
    }
    if (msg.startsWith('Refused')) break;
  }
  const done = await db.select().from(datamoveRuns).where(inArray(datamoveRuns.app, [...reasons.keys(), ...running])).orderBy(desc(datamoveRuns.id));
  const shown = new Set<string>();
  for (const r of done) {
    if (shown.has(r.app)) continue;
    shown.add(r.app);
    log(`${r.app}: ${r.status}${r.error ? ` (${r.error.slice(0, 200)})` : ''}`);
  }
  if (!finished) log('time is up for this build; open Admin → Data move to let it finish.');
  return finished ? 'done' : 'partial';
}

/** Imports the CRM customers from D-Tools (read only) if that has never finished here. True when it ran now. */
async function importCustomersOnce(db: Db): Promise<boolean> {
  const { dtoolsConfigured } = await import('../integrations/dtools');
  const { runDToolsSync } = await import('../crm/dtools-sync');
  if (!dtoolsConfigured()) return false;
  const [{ n }] = await db.select({ n: count() }).from(syncRuns).where(and(eq(syncRuns.source, 'dtools'), eq(syncRuns.status, 'ok'), sql`(${syncRuns.counts}->>'finished')::boolean`));
  if (n > 0) return false;
  for (let i = 0; i < 4; i++) {
    const { counts } = await runDToolsSync(db, { trigger: 'manual', budgetMs: 240_000 });
    console.log(`Rehearsal copy: D-Tools import: ${counts.clientsSeen} customers read, ${counts.customersCreated} added, ${counts.projectsCreated} projects, ${counts.productsCreated} products${counts.finished ? '' : ' (continuing)'}.`);
    if (counts.finished) return true;
  }
  return true;
}

/**
 * Each rehearsal build prints the latest copy of every app to its build log, so the results can be read without
 * signing in. Counts, table and column names, row ids and check messages only: never sampled values or the names
 * and emails on the unmatched lists (those stay on the Admin → Data move page).
 */
export async function logRehearsalReport(db: Db, log: (msg: string) => void = (m) => console.log(`Rehearsal report: ${m}`)) {
  const { datamoveSteps } = await import('@shared/schema');
  const runs = await db.select().from(datamoveRuns).orderBy(datamoveRuns.id);
  const latest = [...new Map(runs.map((r) => [r.app, r] as const)).values()]; // the newest run of each app
  if (!latest.length) return;
  for (const run of latest.sort((a, b) => a.id - b.id)) {
    log(`== ${run.app} (run ${run.id}): ${run.status}${run.error ? ` (${run.error.slice(0, 200)})` : ''}`);
    const steps = await db.select().from(datamoveSteps).where(eq(datamoveSteps.runId, run.id)).orderBy(datamoveSteps.position);
    for (const s of steps) {
      const reasons = Object.entries(s.skipped ?? {}).map(([why, n]) => `${why}: ${n}`).join('; ');
      log(`   ${s.key}: ${s.status}, read ${s.rowsRead}, written ${s.rowsWritten}, replaced ${s.rowsReplaced}, skipped ${s.rowsSkipped}${reasons ? ` (${reasons})` : ''}`);
    }
    const checks = await db.select().from(datamoveChecks).where(eq(datamoveChecks.runId, run.id)).orderBy(datamoveChecks.id);
    const tally = { pass: 0, warn: 0, fail: 0 } as Record<string, number>;
    for (const c of checks) tally[c.status] = (tally[c.status] ?? 0) + 1;
    log(`   checks: ${tally.pass} pass, ${tally.warn} warn, ${tally.fail} fail`);
    for (const c of checks.filter((c) => c.status !== 'pass')) {
      const text = c.kind === 'sample' || c.kind === 'unmatched' ? `${c.kind} ${c.status}` : c.message.slice(0, 400);
      log(`   [${c.status}] ${c.step ?? 'run'} ${c.kind}: ${text}`);
    }
    const unmatched = await db.select({ kind: datamoveUnmatched.kind }).from(datamoveUnmatched).where(inArray(datamoveUnmatched.runId, [run.id]));
    const people = unmatched.filter((u) => u.kind === 'person').length;
    const customers = unmatched.length - people;
    if (unmatched.length) log(`   unmatched: ${people} people, ${customers} customers (names on Admin → Data move)`);
  }
}
