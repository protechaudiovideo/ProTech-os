// The first Phase 6 rehearsal copy, run by the rehearsal preview's build (scripts/migrate.ts), so nobody has to press
// Start for each app (D-35). Previews don't run Vercel's scheduled jobs, so the build does the work itself, in the
// same runner and lease as the every-minute job. It runs only once: as soon as the rehearsal database has any copy
// run, later builds leave it alone and Admin → Data move is used to run again. It never runs in production
// (the caller only calls it on a rehearsal preview, and the runner refuses production on its own).
import { count } from 'drizzle-orm';
import { datamoveRuns } from '@shared/schema';
import type { Db } from '../db';
import { COPIERS } from './registry';
import { isConfigured, startRun, tick } from './runner';

export async function runFirstRehearsalCopy(db: Db, opts: { budgetMs?: number; log?: (msg: string) => void } = {}): Promise<'skipped' | 'done' | 'partial'> {
  const log = opts.log ?? ((m: string) => console.log(`Rehearsal copy: ${m}`));
  const [{ n }] = await db.select({ n: count() }).from(datamoveRuns);
  if (n > 0) {
    log('a copy has run here before; run it again from Admin → Data move.');
    return 'skipped';
  }
  const apps = COPIERS.filter(isConfigured);
  if (!apps.length) {
    log('no SRC_*_DATABASE_URL settings, nothing to copy.');
    return 'skipped';
  }
  log(`starting ${apps.map((c) => c.label).join(', ')}; not set: ${COPIERS.filter((c) => !isConfigured(c)).map((c) => c.envVar).join(', ') || 'none'}.`);
  for (const c of apps) await startRun(db, c.key, null);

  const end = Date.now() + (opts.budgetMs ?? 25 * 60_000);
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
  const runs = await db.select().from(datamoveRuns).orderBy(datamoveRuns.id);
  for (const r of runs) log(`${r.app}: ${r.status}${r.error ? ` (${r.error.slice(0, 200)})` : ''}`);
  if (!finished) log('time is up for this build; open Admin → Data move to let it finish.');
  return finished ? 'done' : 'partial';
}

/**
 * Each rehearsal build prints the latest copy of every app to its build log, so the results can be read without
 * signing in. Counts, table and column names, row ids and check messages only: never sampled values or the names
 * and emails on the unmatched lists (those stay on the Admin → Data move page).
 */
export async function logRehearsalReport(db: Db, log: (msg: string) => void = (m) => console.log(`Rehearsal report: ${m}`)) {
  const { desc, eq, inArray } = await import('drizzle-orm');
  const { datamoveChecks, datamoveSteps, datamoveUnmatched } = await import('@shared/schema');
  const runs = await db.select().from(datamoveRuns).orderBy(desc(datamoveRuns.id));
  const latest = [...new Map(runs.map((r) => [r.app, r] as const)).values()].reverse();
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
