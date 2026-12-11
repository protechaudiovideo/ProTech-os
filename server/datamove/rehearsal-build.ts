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
