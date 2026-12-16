// Shared bits for the per-app copier tests: run a copy to the end, read its checks, steps and unmatched lists.
import { asc, eq, sql } from 'drizzle-orm';
import { datamoveChecks, datamoveSteps, datamoveUnmatched } from '@shared/schema';
import { db } from '../helpers';
import { startRun, tick } from '../../../server/datamove/runner';

/** Ticks until no run is active. */
export async function runToEnd(opts: Parameters<typeof tick>[1] = {}) {
  const messages: string[] = [];
  for (let i = 0; i < 80; i++) {
    const msg = await tick(db, opts);
    messages.push(msg);
    if (msg === 'No data move is running.') return messages;
  }
  throw new Error(`Run did not finish: ${messages.join(' | ')}`);
}

/** Starts a copy of one app and runs it to the end; returns the run id. */
export async function copyApp(app: string, opts: Parameters<typeof tick>[1] = {}) {
  const run = await startRun(db, app, null);
  await runToEnd(opts);
  return run.id;
}

export async function checksOf(runId: number) {
  const rows = await db.select().from(datamoveChecks).where(eq(datamoveChecks.runId, runId)).orderBy(asc(datamoveChecks.id));
  return Object.fromEntries(rows.map((c) => [`${c.step ?? 'run'}.${c.kind}`, c]));
}

/** Every check that failed, as "step.kind: message" (empty when the run is clean). */
export async function failures(runId: number) {
  return Object.entries(await checksOf(runId))
    .filter(([, c]) => c.status === 'fail')
    .map(([k, c]) => `${k}: ${c.message}`);
}

export async function stepsOf(runId: number) {
  const rows = await db.select().from(datamoveSteps).where(eq(datamoveSteps.runId, runId)).orderBy(asc(datamoveSteps.position));
  return Object.fromEntries(rows.map((s) => [s.key, s]));
}

export async function unmatchedOf(runId: number, kind: 'person' | 'customer') {
  const rows = await db.select().from(datamoveUnmatched).where(eq(datamoveUnmatched.runId, runId)).orderBy(sql`${datamoveUnmatched.key} collate "C"`);
  return rows.filter((r) => r.kind === kind);
}
