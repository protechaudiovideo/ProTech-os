// The data-move runner (docs/phase-6-plan.md). A run copies one app: its steps in order, each in
// batches keyset-paginated on the source key. Each batch's rows, its bookkeeping and the step's
// cursor commit together, so a run stopped at any point resumes exactly where it was. A tick works
// for about 240 s (Vercel allows 300) and the next job tick carries on. A lease keeps one worker.
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { datamoveChecks, datamoveCopiedRows, datamoveLease, datamoveRuns, datamoveSteps, datamoveUnmatched, type DatamoveRun, type DatamoveStep } from '@shared/schema';
import type { Db } from '../db';
import { randomToken } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { CONFLICT, REJECTED, columnsCheck, conflictsCheck, countAndMoneyChecks, sampleCheck, sourceName, tablesCheck, type CheckResult, type StepTotals } from './checks';
import { loadPeople, Matcher } from './matching';
import { getCopier } from './registry';
import { ident, openSource, qualified, type SourceDb } from './source';
import { adoptSeeded, bumpSequences, existingKeys, pgError, resolveKeyType, targetInfo, targetKeyText, upsert, type TargetInfo, type Tx } from './target';
import { keyCols, keyText, sourceAfter, sourceOrder } from './keys';
import { isSkip, type Copier, type CopyStep, type Row, type StepContext } from './types';

export const DEFAULT_BUDGET_MS = 240_000;
const LEASE = 'worker';
const KEEP_KEYS = 50;

/** Why a copy may not run here, or null. Production needs ALLOW_PRODUCTION_DATAMOVE=true (plan §10). */
export function datamoveBlocked(): string | null {
  if (process.env.VERCEL_ENV === 'production' && process.env.ALLOW_PRODUCTION_DATAMOVE !== 'true') {
    return 'This is production. The copy into production runs only after Ben signs off on the rehearsal and ALLOW_PRODUCTION_DATAMOVE=true is set.';
  }
  return null;
}

export const environmentName = () => process.env.VERCEL_ENV || 'local';
export const runKind = () => (process.env.VERCEL_ENV === 'production' ? 'final' : 'rehearsal');
/** Whether the app's source address is set (never its value). */
export const isConfigured = (copier: Copier) => !!process.env[copier.envVar]?.trim();

export const ACTIVE = ['queued', 'running'];

export async function startRun(db: Db, app: string, userId: string | null): Promise<DatamoveRun> {
  const blocked = datamoveBlocked();
  if (blocked) throw forbidden(blocked);
  const copier = getCopier(app);
  if (!copier) throw notFound('No copier for that app.');
  if (!isConfigured(copier)) throw badRequest(`${copier.envVar} is not set, so there is nothing to copy from yet.`, 'not_configured');
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('datamove_start'))`);
    const [active] = await tx.select().from(datamoveRuns).where(and(eq(datamoveRuns.app, app), inArray(datamoveRuns.status, ACTIVE)));
    if (active) throw conflict(`A ${copier.label} copy is already running (run ${active.id}).`, 'run_active');
    const [run] = await tx.insert(datamoveRuns).values({ app, kind: runKind(), environment: environmentName(), startedById: userId }).returning();
    await tx.insert(datamoveSteps).values(copier.steps.map((s, i) => ({ runId: run!.id, key: s.key, position: i })));
    return run!;
  });
}

/** A failed run carries on from each step's cursor. */
export async function resumeRun(db: Db, runId: number): Promise<DatamoveRun> {
  const blocked = datamoveBlocked();
  if (blocked) throw forbidden(blocked);
  const [run] = await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, runId));
  if (!run) throw notFound();
  if (run.status !== 'failed') throw conflict('Only a run that stopped with an error can be resumed.', 'not_failed');
  const [active] = await db.select().from(datamoveRuns).where(and(eq(datamoveRuns.app, run.app), inArray(datamoveRuns.status, ACTIVE)));
  if (active) throw conflict(`Run ${active.id} for this app is already active.`, 'run_active');
  await db.update(datamoveSteps).set({ status: 'pending', error: null, updatedAt: new Date() }).where(and(eq(datamoveSteps.runId, runId), eq(datamoveSteps.status, 'failed')));
  const [after] = await db.update(datamoveRuns).set({ status: 'queued', error: null, finishedAt: null, updatedAt: new Date() }).where(eq(datamoveRuns.id, runId)).returning();
  return after!;
}

export interface TickOptions {
  budgetMs?: number;
  /** Overrides each step's batch size (tests use small batches to cross ticks). */
  batchSize?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

async function takeLease(db: Db, holder: string, seconds: number): Promise<boolean> {
  const until = new Date(Date.now() + seconds * 1000);
  const res = await db.execute(sql`insert into datamove.lease (name, holder, expires_at) values (${LEASE}, ${holder}, ${until})
    on conflict (name) do update set holder = excluded.holder, expires_at = excluded.expires_at
    where datamove.lease.expires_at < now() or datamove.lease.holder = excluded.holder returning name`);
  return res.rows.length > 0;
}

async function dropLease(db: Db, holder: string) {
  await db.delete(datamoveLease).where(and(eq(datamoveLease.name, LEASE), eq(datamoveLease.holder, holder)));
}

/**
 * One worker tick: continues the oldest active run until it finishes or the time budget is used.
 * Does nothing (and touches nothing) when no run is active or the copy is blocked here.
 */
export async function tick(db: Db, opts: TickOptions = {}): Promise<string> {
  const [run] = await db.select().from(datamoveRuns).where(inArray(datamoveRuns.status, ACTIVE)).orderBy(asc(datamoveRuns.id)).limit(1);
  if (!run) return 'No data move is running.';
  const blocked = datamoveBlocked();
  if (blocked) return `Refused: ${blocked}`;
  const budget = opts.budgetMs ?? DEFAULT_BUDGET_MS;
  const holder = randomToken(8);
  if (!(await takeLease(db, holder, Math.ceil(budget / 1000) + 60))) return 'Another worker is copying.';
  try {
    return await processRun(db, run, opts, budget);
  } finally {
    await dropLease(db, holder);
  }
}

class StepFailure extends Error {}

async function processRun(db: Db, run: DatamoveRun, opts: TickOptions, budget: number): Promise<string> {
  const now = opts.now ?? Date.now;
  const started = now();
  const log = opts.log ?? (() => undefined);
  const copier = getCopier(run.app);
  const fail = async (message: string, stepKey?: string) => {
    if (stepKey) await db.update(datamoveSteps).set({ status: 'failed', error: message, updatedAt: new Date() }).where(and(eq(datamoveSteps.runId, run.id), eq(datamoveSteps.key, stepKey)));
    await db.update(datamoveRuns).set({ status: 'failed', error: message, finishedAt: new Date(), updatedAt: new Date() }).where(eq(datamoveRuns.id, run.id));
    return `Run ${run.id} (${run.app}) failed: ${message}`;
  };
  if (!copier) return fail(`No copier for "${run.app}".`);
  const url = process.env[copier.envVar]?.trim();
  if (!url) return fail(`${copier.envVar} is not set.`);
  await db
    .update(datamoveRuns)
    .set({ status: 'running', startedAt: run.startedAt ?? new Date(), ticks: sql`${datamoveRuns.ticks} + 1`, updatedAt: new Date() })
    .where(eq(datamoveRuns.id, run.id));

  let source: SourceDb;
  try {
    source = await openSource(url);
  } catch (err) {
    // pg's connection errors do not include the password; the address itself is never stored.
    return fail(`Could not open the source database (${copier.envVar}): ${pgError(err).message}`);
  }
  let current: string | undefined;
  try {
    const haveTables = await db.select({ id: datamoveChecks.id }).from(datamoveChecks).where(and(eq(datamoveChecks.runId, run.id), eq(datamoveChecks.kind, 'tables')));
    if (!haveTables.length) await saveChecks(db, run.id, null, [await tablesCheck(source, copier)]);

    const people = await loadPeople(db);
    const steps = await db.select().from(datamoveSteps).where(eq(datamoveSteps.runId, run.id)).orderBy(asc(datamoveSteps.position));
    for (const step of copier.steps) {
      const state = steps.find((s) => s.key === step.key);
      if (!state) return fail(`Step ${step.key} is missing from run ${run.id}; start a new run.`);
      if (state.status === 'done') continue;
      current = step.key;
      const outcome = await processStep(db, source, run, step, state, people, { ...opts, now, budget, started, log });
      if (outcome === 'paused') {
        await db.update(datamoveRuns).set({ updatedAt: new Date() }).where(eq(datamoveRuns.id, run.id));
        return `Run ${run.id} (${run.app}) paused in ${step.key} after ${Math.round((now() - started) / 1000)} s; it continues on the next tick.`;
      }
    }
    current = undefined;
    const unmatched = await db.select().from(datamoveUnmatched).where(eq(datamoveUnmatched.runId, run.id));
    const persons = unmatched.filter((u) => u.kind === 'person');
    const customers = unmatched.filter((u) => u.kind === 'customer');
    await saveChecks(db, run.id, null, [
      {
        kind: 'unmatched',
        status: unmatched.length ? 'warn' : 'pass',
        message: unmatched.length
          ? `${persons.length} ${persons.length === 1 ? 'person' : 'people'} and ${customers.length} customer${customers.length === 1 ? '' : 's'} could not be matched; their rows are listed below.`
          : 'Every person and customer was matched.',
        details: { people: persons.length, customers: customers.length },
      },
    ]);
    await db.update(datamoveRuns).set({ status: 'done', finishedAt: new Date(), updatedAt: new Date() }).where(eq(datamoveRuns.id, run.id));
    return `Run ${run.id} (${run.app}) finished.`;
  } catch (err) {
    const message = err instanceof StepFailure ? err.message : pgError(err).message;
    return fail(message, current);
  } finally {
    await source.close().catch(() => undefined);
  }
}

interface StepRunOpts extends TickOptions {
  now: () => number;
  budget: number;
  started: number;
  log: (msg: string) => void;
}

async function processStep(
  db: Db,
  source: SourceDb,
  run: DatamoveRun,
  step: CopyStep,
  state: DatamoveStep,
  people: Map<string, string>,
  opts: StepRunOpts,
): Promise<'done' | 'paused'> {
  const outOfTime = () => opts.now() - opts.started > opts.budget;
  const t: TargetInfo = await resolveKeyType(db, targetInfo(step));
  await db.update(datamoveSteps).set({ status: 'running', startedAt: state.startedAt ?? new Date(), updatedAt: new Date() }).where(and(eq(datamoveSteps.runId, run.id), eq(datamoveSteps.key, step.key)));

  // Columns are checked when the step starts (and again after a resume from a failure).
  if (state.cursor === null || state.error !== null || state.status === 'pending') {
    const check = await columnsCheck(source, step);
    await saveChecks(db, run.id, step.key, [check], ['columns']);
    if (check.status === 'fail') throw new StepFailure(check.message);
  }

  const matcher = new Matcher(db, people);
  const ctx: StepContext = {
    run: { id: run.id, app: run.app },
    source,
    state: {},
    person: (email, info) => matcher.person(email, info),
    lookupPerson: (email) => matcher.lookup(email),
    customer: (input, info) => matcher.customer(input, info),
  };
  await step.prepare?.(ctx);

  const totals = {
    cursor: state.cursor,
    rowsRead: state.rowsRead,
    rowsWritten: state.rowsWritten,
    rowsReplaced: state.rowsReplaced,
    rowsSkipped: state.rowsSkipped,
    skipped: { ...state.skipped },
    skippedKeys: Object.fromEntries(Object.entries(state.skippedKeys).map(([k, v]) => [k, [...v]])),
  };
  const size = opts.batchSize ?? step.batchSize ?? 500;
  const keys = keyCols(step.source.key);
  const optional = step.source.optionalColumns?.length
    ? await source.columns(step.source.table, step.source.schema).then((have) => step.source.optionalColumns!.filter((c) => have.includes(c)))
    : [];
  const cols = [...new Set([...keys, ...step.source.columns, ...optional])];
  const src = sourceName(step);
  const where = step.source.where ? `(${step.source.where.sql})` : 'true';

  for (;;) {
    if (outOfTime()) return 'paused';
    const after = totals.cursor === null ? null : sourceAfter(keys, totals.cursor);
    const batch: Row[] = await source.query(
      `select ${cols.map(ident).join(', ')} from ${src} where ${where} ${after ? `and ${after.sql}` : ''} order by ${sourceOrder(keys)} limit ${size}`,
      after ? after.params : [],
    );
    if (!batch.length) break;
    await copyBatch(db, run, step, t, batch, ctx, matcher, totals);
    opts.log(`${run.app}.${step.key}: ${totals.rowsRead} read, ${totals.rowsWritten} written, ${totals.rowsSkipped} skipped`);
    if (batch.length < size) break;
  }
  if (outOfTime()) return 'paused';

  // Checks, then the step is done.
  const checkTotals: StepTotals = { rowsSkipped: totals.rowsSkipped, skipped: totals.skipped, skippedKeys: totals.skippedKeys };
  const results: CheckResult[] = [...(await countAndMoneyChecks(db, source, run.app, step, t, checkTotals))];
  const conflicts = conflictsCheck(checkTotals);
  if (conflicts) results.push(conflicts);
  const sampler = new Matcher(db, people); // misses while sampling are not counted again
  results.push(
    await sampleCheck(db, run.id, run.app, step, t, { ...ctx, person: (e, i) => sampler.person(e, i), customer: (input, i) => sampler.customer(input, i) }, step.sample ?? 5),
  );
  await saveChecks(db, run.id, step.key, results, ['count', 'extra', 'money', 'sample', 'conflicts']);
  await bumpSequences(db, t, step.serialColumns);
  await db.update(datamoveSteps).set({ status: 'done', finishedAt: new Date(), updatedAt: new Date() }).where(and(eq(datamoveSteps.runId, run.id), eq(datamoveSteps.key, step.key)));
  return 'done';
}

type Totals = {
  cursor: string | null;
  rowsRead: number;
  rowsWritten: number;
  rowsReplaced: number;
  rowsSkipped: number;
  skipped: Record<string, number>;
  skippedKeys: Record<string, string[]>;
};

async function copyBatch(db: Db, run: DatamoveRun, step: CopyStep, t: TargetInfo, batch: Row[], ctx: StepContext, matcher: Matcher, totals: Totals) {
  const out: Array<{ sourceKey: string; row: Row }> = [];
  const skips: Array<{ sourceKey: string; reason: string }> = [];
  const sourceKeys = keyCols(step.source.key);
  for (const r of batch) {
    const sourceKey = keyText(r, sourceKeys);
    const res = await step.transform(r, ctx);
    if (isSkip(res)) {
      skips.push({ sourceKey, reason: res.skip });
      continue;
    }
    const unknownCols = Object.keys(res).filter((c) => !t.columns.includes(c));
    if (unknownCols.length) throw new StepFailure(`Copier bug: ${step.key} writes column(s) ${unknownCols.join(', ')} that ${t.schema}.${t.table} does not have.`);
    if (t.keys.some((k) => res[k] === undefined || res[k] === null)) throw new StepFailure(`Copier bug: ${step.key} must set ${t.key} (the source key).`);
    out.push({ sourceKey, row: res });
  }

  const next = { ...totals, skipped: { ...totals.skipped }, skippedKeys: { ...totals.skippedKeys } };
  try {
    await db.transaction(async (tx) => {
      const keys = out.map((o) => targetKeyText(t, o.row));
      const seed = step.seeded ? await adoptSeededRows(tx, run.app, step, t, out, skips) : { adopted: new Set<string>(), rejected: new Set<object>() };
      // Target rows that exist but were not written by an earlier copy were made in ProTech OS.
      const exists = await existingKeys(tx, t, keys);
      const copied = keys.length
        ? new Set(
            (
              await tx
                .select({ k: datamoveCopiedRows.targetKey })
                .from(datamoveCopiedRows)
                .where(and(eq(datamoveCopiedRows.app, run.app), eq(datamoveCopiedRows.step, step.key), inArray(datamoveCopiedRows.targetKey, keys)))
            ).map((r) => r.k),
          )
        : new Set<string>();
      let rows = out.filter((o) => !seed.rejected.has(o));
      const foreign = rows.filter((o) => exists.has(targetKeyText(t, o.row)) && !copied.has(targetKeyText(t, o.row)));
      // Seeded rows this batch adopted are replaced; other ProTech OS rows only where the step allows it.
      const bad = new Set(step.replaceSeeded ? [] : foreign.filter((o) => !seed.adopted.has(targetKeyText(t, o.row))));
      const replaced = foreign.length - bad.size;
      if (bad.size) {
        rows = rows.filter((o) => !bad.has(o));
        for (const f of bad) skips.push({ sourceKey: f.sourceKey, reason: CONFLICT });
      }
      const written = await writeRows(tx, t, rows, skips);
      if (written.length) {
        await tx
          .insert(datamoveCopiedRows)
          .values(written.map((o) => ({ app: run.app, step: step.key, targetKey: targetKeyText(t, o.row), sourceKey: o.sourceKey, firstRunId: run.id, lastRunId: run.id })))
          .onConflictDoUpdate({
            target: [datamoveCopiedRows.app, datamoveCopiedRows.step, datamoveCopiedRows.targetKey],
            set: { lastRunId: run.id, sourceKey: sql`excluded.source_key` },
          });
      }
      await matcher.flush(tx, run.id);
      next.cursor = keyText(batch[batch.length - 1]!, sourceKeys);
      next.rowsRead += batch.length;
      next.rowsWritten += written.length;
      next.rowsReplaced += Math.min(replaced, written.length);
      next.rowsSkipped += skips.length;
      for (const s of skips) {
        next.skipped[s.reason] = (next.skipped[s.reason] ?? 0) + 1;
        const list = (next.skippedKeys[s.reason] = [...(next.skippedKeys[s.reason] ?? [])]);
        if (list.length < KEEP_KEYS) list.push(s.sourceKey);
      }
      await tx
        .update(datamoveSteps)
        .set({
          cursor: next.cursor,
          rowsRead: next.rowsRead,
          rowsWritten: next.rowsWritten,
          rowsReplaced: next.rowsReplaced,
          rowsSkipped: next.rowsSkipped,
          skipped: next.skipped,
          skippedKeys: next.skippedKeys,
          updatedAt: new Date(),
        })
        .where(and(eq(datamoveSteps.runId, run.id), eq(datamoveSteps.key, step.key)));
      await bumpSequences(tx, t, step.serialColumns);
    });
  } catch (err) {
    matcher.reset();
    throw err;
  }
  Object.assign(totals, next);
}

/**
 * CopyStep.seeded: each row may take over a seeded ProTech OS row (one savepoint per row). A seeded row that
 * other ProTech OS rows already point at cannot change its key: that source row is skipped as rejected.
 */
async function adoptSeededRows(tx: Tx, app: string, step: CopyStep, t: TargetInfo, out: Array<{ sourceKey: string; row: Row }>, skips: Array<{ sourceKey: string; reason: string }>) {
  if (t.keys.length > 1) throw new StepFailure(`Copier bug: ${step.key} uses seeded, which needs a single-column key.`);
  const adopted = new Set<string>();
  const rejected = new Set<object>();
  const keys = out.map((o) => o.row[t.key]);
  for (const o of out) {
    try {
      if (await tx.transaction((sp) => adoptSeeded(sp, t, step.seeded!, { app, step: step.key }, o.row, keys))) adopted.add(String(o.row[t.key]));
    } catch (err) {
      if (!rowLevel(err)) throw err;
      rejected.add(o);
      skips.push({ sourceKey: o.sourceKey, reason: `${REJECTED}: the row ProTech OS seeded for it is already in use (${pgError(err).message})` });
    }
  }
  return { adopted, rejected };
}

/**
 * Upserts the rows. If Postgres refuses the batch because of one row (a unique value already used
 * under another id, a value too long, ...), the rows go in one by one and the refused ones are
 * skipped with the reason, so one bad row never blocks the rest.
 */
async function writeRows(tx: Tx, t: TargetInfo, rows: Array<{ sourceKey: string; row: Row }>, skips: Array<{ sourceKey: string; reason: string }>) {
  if (!rows.length) return [];
  const columns = [...new Set(rows.flatMap((o) => Object.keys(o.row)))];
  try {
    await tx.transaction((sp) => upsert(sp, t, rows.map((o) => o.row), columns));
    return rows;
  } catch (err) {
    if (!rowLevel(err)) throw err;
  }
  const written: typeof rows = [];
  for (const o of rows) {
    try {
      await tx.transaction((sp) => upsert(sp, t, [o.row], columns));
      written.push(o);
    } catch (err) {
      if (!rowLevel(err)) throw err;
      skips.push({ sourceKey: o.sourceKey, reason: `${REJECTED}: ${pgError(err).message}` });
    }
  }
  return written;
}

/** Integrity (23xxx) and data (22xxx) errors belong to a row; anything else stops the step. */
function rowLevel(err: unknown): boolean {
  const code = pgError(err).code ?? '';
  return code.startsWith('23') || code.startsWith('22');
}

async function saveChecks(db: Db, runId: number, step: string | null, results: CheckResult[], replaceKinds?: string[]) {
  await db.transaction(async (tx) => {
    const kinds = replaceKinds ?? results.map((r) => r.kind);
    await tx
      .delete(datamoveChecks)
      .where(and(eq(datamoveChecks.runId, runId), step === null ? sql`${datamoveChecks.step} is null` : eq(datamoveChecks.step, step), inArray(datamoveChecks.kind, kinds)));
    if (results.length) await tx.insert(datamoveChecks).values(results.map((r) => ({ runId, step, kind: r.kind, status: r.status, message: r.message, details: r.details ?? null })));
  });
}
