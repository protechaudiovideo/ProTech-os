// D-Tools move-out (D-43, docs/features/dtools-move.md DTM-001..): brings everything useful out of D-Tools Cloud
// into ProTech OS so D-Tools can be dropped. Read-only on D-Tools (GET only, paced, 429-aware: the shared client in
// server/integrations/dtools.ts). Time-budgeted: a run continues across many short calls (the every-minute job,
// or the admin page while it is open), each step keeping a cursor. Idempotent: every record is keyed by its D-Tools
// id. Never deletes anything. A dry run only reads: counts, field names and evidence for unclear units.
//
// Steps, in order:
//   customers      → core.customers (+ addresses, contacts), the hourly sync's own code
//   products       → core.products (the one catalog), every product incl. inactive, with labor hours
//   projects       → core.projects (job headers), the hourly sync's own code
//   equipment      → Projects materials lists for every D-Tools job without one, flagged "not reconciled"
//   opportunities  → Proposals opportunities for the CRM customer (one Proposals client per customer)
//   quotes         → Proposals proposals, source "D-Tools import", read-only history
import { and, asc, desc, eq, gt, isNotNull, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import {
  customers, DTOOLS_MOVE_STEPS, dtoolsMoveRecords, dtoolsMoveRuns, matchReviews, products, projects as coreProjects,
  type DToolsDryRunReport, type DToolsMoveCount, type DToolsMoveCursor, type DToolsMoveRun, type DToolsMoveStep,
} from '@shared/schema';
import { dtoolsDiffReports, items as materialItems, projects as materialLists } from '@shared/schema/projects';
import { LIMITS } from '@shared/proposals/constants';
import type { OpportunityStage } from '@shared/proposals/constants';
import { formatDToolsScope } from '@shared/projects/dtools-scope-format';
import type { Db } from '../../db';
import type { Principal as CorePrincipal } from '../../access/permissions';
import { badRequest, conflict } from '../../lib/http';
import { audit } from '../../core/audit';
import { dtools, dtoolsConfigured, DToolsError, PAGE_SIZE, type DtClient, type DtClientLite, type DtProduct, type DtProject } from '../../integrations/dtools';
import { flagPossibleDuplicates, upsertCustomer, upsertProduct, upsertProject, type SyncCounts } from '../../crm/dtools-sync';
import { matchCustomer, sameNameCustomers } from '../../crm/matching';
import { addTimeline } from '../../crm/timeline';
import { insertDToolsItems, selectImportableDToolsItems } from '../../projects/dtools-import';
import { compareDToolsLines, planMerge, summarize } from '../../projects/dtools-merge';
import type { DToolsChangeOrder, DToolsItem, DToolsProjectDetail } from '../../projects/dtools';
import { clientForCustomer } from '../../proposals/os/actions';
import { os, systemPrincipal } from '../../proposals/os/context';
import { runMutation } from '../../proposals/services/env';
import { newId } from '../../proposals/ids';
import { CUT_OVER_MESSAGE, getCutover, isDToolsCutOver } from './cutover';
import { buildImportedQuote, QUOTE_BUILDER_VERSION } from './quote-content';
import { changeOrderDetail, fieldNames, KNOWN, opportunityLite, projectDetail, quoteDetail, quoteLite, unknownFields, type DtLineItem, type DtOpportunity, type DtProjectDetail } from './shapes';

export const STEP_LABELS: Record<DToolsMoveStep, string> = {
  customers: 'Customers',
  products: 'Catalog products',
  projects: 'Jobs',
  equipment: 'Job equipment lists',
  opportunities: 'Opportunities',
  quotes: 'Quotes',
};

/** A run with no progress for this long is treated as stopped (its next start begins a new run). */
const STALE_MS = 10 * 60 * 1000;
/** Default time budget per call: well inside Vercel's 300 s function limit and the job lease. */
export const TICK_BUDGET_MS = 50_000;
const SOURCE_LABEL = 'D-Tools move-out';
const REVIEW_SOURCE = 'import:dtools-move';

const when = (s?: string | null) => {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};
const day = (s?: string | null) => (when(s) ? when(s)!.toISOString().slice(0, 10) : '');
const cents = (n?: number | null) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) : null);
const emptyCount = (): DToolsMoveCount => ({ read: 0, created: 0, updated: 0, skipped: 0, needsReview: 0 });
const syncCounts = (): SyncCounts => ({
  clientsSeen: 0, customersCreated: 0, customersUpdated: 0, customersUnchanged: 0, propertiesUpserted: 0, contactsUpserted: 0,
  projectsCreated: 0, projectsUpdated: 0, productsCreated: 0, productsUpdated: 0, possibleDuplicates: 0, finished: false,
});

function corePrincipalFor(run: DToolsMoveRun): CorePrincipal {
  return {
    userId: run.startedById ?? 'system', name: run.startedByName ?? SOURCE_LABEL, email: '', roleId: '', roleName: 'Admin', isAdmin: true, access: {}, via: 'session',
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------------------------

export async function latestRun(db: Db, mode?: 'dry_run' | 'import'): Promise<DToolsMoveRun | null> {
  const [row] = await db.select().from(dtoolsMoveRuns).where(mode ? eq(dtoolsMoveRuns.mode, mode) : undefined).orderBy(desc(dtoolsMoveRuns.id)).limit(1);
  return row ?? null;
}

async function activeRun(db: Db): Promise<DToolsMoveRun | null> {
  const [row] = await db.select().from(dtoolsMoveRuns).where(eq(dtoolsMoveRuns.status, 'running')).orderBy(desc(dtoolsMoveRuns.id)).limit(1);
  return row ?? null;
}

/** Starts a dry run or an import. Refused after the cut over, without the D-Tools key, or while one is running. */
export async function startMove(db: Db, mode: 'dry_run' | 'import', by: { id: string | null; name: string }): Promise<DToolsMoveRun> {
  if (await isDToolsCutOver(db)) throw conflict(CUT_OVER_MESSAGE, 'cut_over');
  if (!dtoolsConfigured()) throw badRequest('D-Tools is not set up on this server: DTOOLS_API_KEY and DTOOLS_BASIC_AUTH are needed (the preview has them).', 'not_configured');
  const running = await activeRun(db);
  if (running) {
    if (Date.now() - running.updatedAt.getTime() < STALE_MS) throw conflict('A D-Tools move-out run is already going. It continues by itself.', 'already_running');
    await db.update(dtoolsMoveRuns).set({ status: 'failed', error: 'Stopped: no progress for 10 minutes. A new run picks up where the data is.', finishedAt: new Date(), updatedAt: new Date() })
      .where(eq(dtoolsMoveRuns.id, running.id));
  }
  const [run] = await db.insert(dtoolsMoveRuns).values({
    mode, status: 'running', step: mode === 'import' ? DTOOLS_MOVE_STEPS[0] : null, cursor: {}, counts: {}, startedById: by.id, startedByName: by.name,
  }).returning();
  return run!;
}

interface StepCtx {
  db: Db;
  run: DToolsMoveRun;
  cursor: DToolsMoveCursor & { index?: number; seen?: number };
  outOfTime: () => boolean;
  bump: (key: keyof DToolsMoveCount, n?: number) => void;
  /** Counts under another step (catalog products found only on quote or job lines). */
  bumpStep: (step: DToolsMoveStep, key: keyof DToolsMoveCount) => void;
  save: () => Promise<void>;
  laborTimePerHour: number;
  principal: CorePrincipal;
}

type StepResult = 'done' | 'more';

/**
 * Continues the running move-out for about `budgetMs` (at least one record per call, so a run always moves).
 * The every-minute job and the admin page call it; the job lease keeps two calls from overlapping.
 */
export async function tickMove(db: Db, opts: { budgetMs?: number } = {}): Promise<{ message: string; run: DToolsMoveRun | null }> {
  const found = await activeRun(db);
  if (!found) return { message: 'No D-Tools move-out is running.', run: null };
  let run = found;
  if (await isDToolsCutOver(db)) {
    [run] = await db.update(dtoolsMoveRuns).set({ status: 'failed', error: CUT_OVER_MESSAGE, step: null, finishedAt: new Date(), updatedAt: new Date() }).where(eq(dtoolsMoveRuns.id, run.id)).returning() as [DToolsMoveRun];
    return { message: 'Stopped: D-Tools was cut over.', run };
  }
  const deadline = Date.now() + (opts.budgetMs ?? TICK_BUDGET_MS);
  const counts = structuredClone(run.counts ?? {});
  let cursor: StepCtx['cursor'] = { ...(run.cursor ?? {}) };
  let step = run.step as DToolsMoveStep | null;
  const save = async (extra: Partial<typeof dtoolsMoveRuns.$inferInsert> = {}) => {
    [run] = await db.update(dtoolsMoveRuns).set({ step, cursor, counts, updatedAt: new Date(), ...extra }).where(eq(dtoolsMoveRuns.id, run.id)).returning() as [DToolsMoveRun];
  };
  await db.update(dtoolsMoveRuns).set({ ticks: sql`${dtoolsMoveRuns.ticks} + 1`, updatedAt: new Date() }).where(eq(dtoolsMoveRuns.id, run.id));
  try {
    if (run.mode === 'dry_run') {
      const report = await dryRun(db);
      await save({ status: 'done', report, finishedAt: new Date(), step: null });
      await audit(db, null, { module: 'admin', action: 'dtools_move.dry_run', entity: 'dtools_move_run', entityId: String(run.id), after: { totals: report.totals, errors: report.errors.length } });
      return { message: 'Dry run finished.', run };
    }
    const laborTimePerHour = await laborUnit(db);
    while (step) {
      const ctx: StepCtx = {
        db, run, cursor, laborTimePerHour, principal: corePrincipalFor(run),
        outOfTime: () => Date.now() > deadline,
        bump: (key, n = 1) => {
          const c = (counts[step!] ??= emptyCount());
          c[key] += n;
        },
        bumpStep: (other, key) => {
          (counts[other] ??= emptyCount())[key] += 1;
        },
        save: () => save(),
      };
      const result = await STEPS[step](ctx);
      if (result === 'more') {
        await save();
        return { message: `${STEP_LABELS[step]}: continuing on the next call.`, run };
      }
      const next = DTOOLS_MOVE_STEPS[DTOOLS_MOVE_STEPS.indexOf(step) + 1] ?? null;
      step = next;
      cursor = {};
      await save();
      if (step && Date.now() > deadline) return { message: `${STEP_LABELS[step]}: starts on the next call.`, run };
    }
    await save({ status: 'done', finishedAt: new Date() });
    await audit(db, null, { module: 'admin', action: 'dtools_move.import_finished', entity: 'dtools_move_run', entityId: String(run.id), after: counts });
    return { message: 'D-Tools move-out finished.', run };
  } catch (err) {
    if (err instanceof DToolsError && err.status === 429) {
      await save({ error: 'D-Tools asked to slow down; the run continues on the next call.' });
      return { message: 'D-Tools asked to slow down; continuing on the next call.', run };
    }
    const message = err instanceof Error ? err.message : String(err);
    await save({ status: 'failed', error: message.slice(0, 2000), finishedAt: new Date() });
    await audit(db, null, { module: 'admin', action: 'dtools_move.failed', entity: 'dtools_move_run', entityId: String(run.id), after: { error: message.slice(0, 500), step } });
    return { message: `Stopped: ${message}`, run };
  }
}

/** Labor times: seconds unless the latest dry run found minutes (D-Tools' document does not say; see DTM-022). */
async function laborUnit(db: Db): Promise<number> {
  const dry = await latestRun(db, 'dry_run');
  return dry?.report?.notes?.some((n) => /labor times are minutes/i.test(n)) ? 60 : 3600;
}

// ---------------------------------------------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------------------------------------------

async function getRecord(db: Db, kind: string, dtoolsId: string) {
  const [row] = await db.select().from(dtoolsMoveRecords).where(and(eq(dtoolsMoveRecords.kind, kind), eq(dtoolsMoveRecords.dtoolsId, dtoolsId)));
  return row ?? null;
}

async function putRecord(ctx: StepCtx, kind: string, dtoolsId: string, v: {
  label: string; status: 'created' | 'updated' | 'skipped' | 'needs_review'; localId?: string | null; localRev?: string | null; note?: string | null;
  review?: Record<string, unknown> | null; raw?: unknown; modifiedAt?: Date | null;
}) {
  const values = {
    label: v.label.slice(0, 300), status: v.status, note: v.note ?? null, review: v.review ?? null, lastRunId: ctx.run.id, updatedAt: new Date(),
    ...(v.localId !== undefined ? { localId: v.localId } : {}),
    ...(v.localRev !== undefined ? { localRev: v.localRev } : {}),
    ...(v.raw !== undefined ? { raw: v.raw as Record<string, unknown> } : {}),
    ...(v.modifiedAt !== undefined ? { dtoolsModifiedAt: v.modifiedAt } : {}),
  };
  await ctx.db.insert(dtoolsMoveRecords).values({ kind, dtoolsId, firstRunId: ctx.run.id, ...values })
    .onConflictDoUpdate({ target: [dtoolsMoveRecords.kind, dtoolsMoveRecords.dtoolsId], set: values });
}

// ---------------------------------------------------------------------------------------------------------------
// Step helpers: a paged D-Tools list, or a keyset over records already here
// ---------------------------------------------------------------------------------------------------------------

/**
 * A paged D-Tools list. It ends on an empty page, or when D-Tools' own total is reached; without a total, on a short
 * page. (D-Tools may send fewer than asked per page; the total keeps that from ending the list early.)
 */
async function pagedStep<T>(ctx: StepCtx, fetchPage: (page: number) => Promise<{ items: T[]; total: number | null }>, each: (item: T) => Promise<void>, onDone?: () => Promise<void>): Promise<StepResult> {
  for (;;) {
    const page = ctx.cursor.page ?? 1;
    const { items, total } = await fetchPage(page);
    for (let i = ctx.cursor.index ?? 0; i < items.length; i++) {
      await each(items[i]!);
      ctx.cursor.index = i + 1;
      if (ctx.outOfTime() && i + 1 < items.length) return 'more';
    }
    const seen = (ctx.cursor.seen ?? 0) + items.length;
    const finished = items.length === 0 || (total != null && total > 0 ? seen >= total : items.length < PAGE_SIZE);
    if (finished) {
      if (onDone) await onDone();
      return 'done';
    }
    ctx.cursor.page = page + 1;
    ctx.cursor.index = 0;
    ctx.cursor.seen = seen;
    await ctx.save();
    if (ctx.outOfTime()) return 'more';
  }
}

async function keysetStep<T extends { key: string }>(ctx: StepCtx, load: (afterId: string, limit: number) => Promise<T[]>, each: (row: T) => Promise<void>): Promise<StepResult> {
  for (;;) {
    const rows = await load(ctx.cursor.afterId ?? '', 25);
    if (!rows.length) return 'done';
    for (const row of rows) {
      await each(row);
      ctx.cursor.afterId = row.key;
      await ctx.save();
      if (ctx.outOfTime()) return 'more';
    }
  }
}

const notFound = (err: unknown) => err instanceof DToolsError && err.status === 404;

// ---------------------------------------------------------------------------------------------------------------
// customers, products, projects: the hourly sync's own writes, every record
// ---------------------------------------------------------------------------------------------------------------

async function customersStep(ctx: StepCtx): Promise<StepResult> {
  return pagedStep<DtClientLite>(ctx, (page) => dtools.clients(page), async (lite) => {
    ctx.bump('read');
    const [existing] = await ctx.db.select({ id: customers.id, modified: customers.dtoolsModifiedAt }).from(customers).where(eq(customers.dtoolsId, lite.id));
    const modified = when(lite.modifiedDate);
    if (existing && modified && existing.modified && existing.modified >= modified) {
      ctx.bump('skipped');
      return;
    }
    let detail: DtClient;
    try {
      detail = await dtools.client(lite.id);
    } catch (err) {
      if (!notFound(err)) throw err;
      ctx.bump('skipped');
      return;
    }
    await upsertCustomer(ctx.db, detail, syncCounts(), !!existing);
    ctx.bump(existing ? 'updated' : 'created');
  }, async () => {
    await flagPossibleDuplicates(ctx.db);
  });
}

async function productsStep(ctx: StepCtx): Promise<StepResult> {
  return pagedStep<DtProduct>(ctx, (page) => dtools.products(page), async (p) => {
    ctx.bump('read');
    const [existing] = await ctx.db.select({ id: products.id, editedAt: products.editedAt }).from(products).where(eq(products.dtoolsId, p.id));
    if (existing?.editedAt) {
      ctx.bump('skipped'); // changed in ProTech OS: ProTech OS is its master now
      return;
    }
    await upsertProduct(ctx.db, p, syncCounts(), { force: true, laborTimePerHour: ctx.laborTimePerHour });
    ctx.bump(existing ? 'updated' : 'created');
  });
}

async function projectsStep(ctx: StepCtx): Promise<StepResult> {
  return pagedStep<DtProject>(ctx, (page) => dtools.projects(page), async (p) => {
    ctx.bump('read');
    const [existing] = await ctx.db.select({ id: coreProjects.id, modified: coreProjects.dtoolsModifiedAt }).from(coreProjects).where(eq(coreProjects.dtoolsId, p.id));
    const modified = when(p.modifiedDate);
    if (existing && modified && existing.modified && existing.modified >= modified) {
      ctx.bump('skipped');
      return;
    }
    await upsertProject(ctx.db, p, syncCounts());
    ctx.bump(existing ? 'updated' : 'created');
  });
}

/**
 * Every product a D-Tools line points at is in the one catalog (DTM-040). Products that are only on lines (gone
 * from the D-Tools catalog) are added from the line, switched off (not offered in searches) until someone turns
 * them on. Returns the catalog id, or null for a custom line.
 */
async function ensureCatalogProduct(ctx: StepCtx, i: DtLineItem): Promise<string | null> {
  if (!i.catalogId) return null;
  const [found] = await ctx.db.select({ id: products.id }).from(products).where(eq(products.dtoolsId, i.catalogId));
  if (found) return found.id;
  const time = typeof i.unitLaborTime === 'number' ? i.unitLaborTime : i.laborItems.reduce((t, l) => t + (l.time ?? 0), 0);
  const [row] = await ctx.db.insert(products).values({
    dtoolsId: i.catalogId,
    name: (i.name || [i.brand, i.model].filter(Boolean).join(' ') || i.partNumber || 'Product from D-Tools').slice(0, 300),
    brand: i.brand || null, model: i.model || null, partNumber: i.partNumber || null, shortDescription: i.shortDescription || null,
    category: i.category || null, supplier: i.supplier || null, msrpCents: cents(i.msrp), unitCostCents: cents(i.unitCost), unitPriceCents: cents(i.unitPrice),
    isTaxable: i.isTaxable ?? null, isClientSupplied: i.isClientSupplied ?? null, isActive: false,
    laborHours: time > 0 ? Math.round((time / ctx.laborTimePerHour) * 100) / 100 : null,
    imageUrl: i.imageUrl && /^https:\/\//.test(i.imageUrl) ? i.imageUrl : null,
  }).onConflictDoNothing().returning({ id: products.id });
  if (!row) return (await ctx.db.select({ id: products.id }).from(products).where(eq(products.dtoolsId, i.catalogId)))[0]?.id ?? null;
  ctx.bumpStep('products', 'created');
  await putRecord(ctx, 'product', i.catalogId, {
    label: [i.brand, i.model].filter(Boolean).join(' ') || i.name || i.catalogId, status: 'created', localId: row.id,
    note: 'Only on D-Tools lines (not in the D-Tools product list): added to the catalog switched off. Switch it on if you still sell it.',
  });
  return row.id;
}

// ---------------------------------------------------------------------------------------------------------------
// equipment: every D-Tools job's equipment list, flagged "Imported from D-Tools — not reconciled"
// ---------------------------------------------------------------------------------------------------------------

function listStatus(d: DtProjectDetail): string {
  if (/completed/i.test(d.systemState ?? '')) return 'Complete';
  if (d.isArchived) return 'Archived';
  return 'Active';
}

function addressText(a: DtProjectDetail['siteAddress']): string | null {
  if (!a) return null;
  const parts = [a.addressLine1, a.addressLine2, [a.city, a.state].filter(Boolean).join(', '), a.postalCode].filter(Boolean);
  return parts.length ? parts.join('\n') : null;
}

export const IMPORTED_NOTE = 'Imported from D-Tools — not reconciled. Check the list, then mark it reconciled before anything is ordered.';

async function equipmentStep(ctx: StepCtx): Promise<StepResult> {
  return keysetStep(ctx, async (afterId, limit) => {
    const rows = await ctx.db.select({ id: coreProjects.id, dtoolsId: coreProjects.dtoolsId, name: coreProjects.name, number: coreProjects.number, customerId: coreProjects.customerId })
      .from(coreProjects).where(and(isNotNull(coreProjects.dtoolsId), gt(coreProjects.dtoolsId, afterId))).orderBy(asc(coreProjects.dtoolsId)).limit(limit);
    return rows.map((r) => ({ ...r, key: r.dtoolsId! }));
  }, async (job) => {
    ctx.bump('read');
    const label = [job.number, job.name].filter(Boolean).join(' ');
    const [already] = await ctx.db.select({ id: materialLists.id }).from(materialLists).where(eq(materialLists.dtoolsProjectId, job.key));
    const [attached] = already ? [] : await ctx.db.select({ id: materialLists.id }).from(materialLists).where(eq(materialLists.coreProjectId, job.id)).limit(1);
    if (already || attached) {
      ctx.bump('skipped');
      const mine = await getRecord(ctx.db, 'equipment', job.key);
      if (!mine) await putRecord(ctx, 'equipment', job.key, { label, status: 'skipped', localId: (already ?? attached)!.id, note: 'The job already has an equipment list (the Projects module keeps it in step).' });
      return;
    }
    let detail: DtProjectDetail;
    try {
      const parsed = projectDetail.safeParse(await dtools.project(job.key));
      if (!parsed.success) {
        ctx.bump('needsReview');
        await putRecord(ctx, 'equipment', job.key, { label, status: 'needs_review', note: 'D-Tools sent a job ProTech OS could not read.', review: { reason: 'unreadable' } });
        return;
      }
      detail = parsed.data;
    } catch (err) {
      if (!notFound(err)) throw err;
      ctx.bump('skipped');
      await putRecord(ctx, 'equipment', job.key, { label, status: 'skipped', note: 'D-Tools no longer has this job.' });
      return;
    }
    const changeOrders: DToolsChangeOrder[] = [];
    try {
      for (const co of await dtools.changeOrders(job.key)) {
        const coId = (co as { id?: unknown })?.id;
        if (typeof coId !== 'string') continue;
        const parsed = changeOrderDetail.safeParse(await dtools.changeOrder(coId));
        if (parsed.success) changeOrders.push(parsed.data as unknown as DToolsChangeOrder);
      }
    } catch (err) {
      if (err instanceof DToolsError && err.status === 429) throw err;
      // Without change orders the list is the job's own lines; the reconcile shows any difference.
    }
    for (const i of detail.items) if ((i.type ?? '') !== 'Labor') await ensureCatalogProduct(ctx, i);
    const lines = selectImportableDToolsItems(detail.items as unknown as DToolsItem[], changeOrders);
    const status = listStatus(detail);
    const closed = status !== 'Active';
    const [customer] = job.customerId ? await ctx.db.select({ name: customers.displayName }).from(customers).where(eq(customers.id, job.customerId)) : [];
    const listId = await ctx.db.transaction(async (tx) => {
      const [list] = await tx.insert(materialLists).values({
        name: (detail.name || job.name || detail.number || job.key).slice(0, 255),
        clientName: (customer?.name ?? detail.clientName ?? null)?.slice(0, 255) ?? null,
        siteAddress: addressText(detail.siteAddress),
        scopeOfWork: formatDToolsScope(detail.scopeOfWork ?? null),
        notes: IMPORTED_NOTE,
        // Never an invented install date: history keeps its completion day, an open job its D-Tools start date.
        projectDate: (closed ? day(detail.completedDate) || day(detail.endDate) || day(detail.createdDate) : day(detail.startDate)) || null,
        status,
        dtoolsProjectId: job.key,
        dtoolsProjectNumber: detail.number ?? job.number ?? null,
        dtoolsLastSyncAt: new Date(),
        coreProjectId: job.id,
      }).returning({ id: materialLists.id });
      await insertDToolsItems(tx, list!.id, detail as unknown as Pick<DToolsProjectDetail, 'systems' | 'locations'>, lines);
      const local = await tx.select().from(materialItems).where(eq(materialItems.projectId, list!.id));
      const diff = planMerge(compareDToolsLines(lines, local));
      // Not reconciled on purpose: a person checks an imported list before anything is ordered (DTM-012).
      await tx.insert(dtoolsDiffReports).values({
        projectId: list!.id, dtoolsProjectId: job.key, trigger: 'dtools_move', summary: summarize(diff), lines: diff,
        signature: createHash('sha256').update(`dtools_move:${job.key}`).digest('hex'), needsReview: 0, createdById: null,
      });
      return list!.id;
    });
    ctx.bump('created');
    await putRecord(ctx, 'equipment', job.key, {
      label, status: 'created', localId: listId, modifiedAt: when(detail.modifiedDate),
      note: `${lines.length} equipment line${lines.length === 1 ? '' : 's'}; ${closed ? `${status.toLowerCase()} job (history only)` : 'open job: reconcile before ordering'}.`,
      raw: { ...detail, items: undefined, itemCount: detail.items.length, changeOrders: changeOrders.length },
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------
// opportunities → Proposals opportunities
// ---------------------------------------------------------------------------------------------------------------

/** Raised when the stage mapping changes, so the next import re-sorts opportunities D-Tools has not touched. */
export const OPPORTUNITY_STAGES_VERSION = 2;

/** D-Tools stage words → a Proposals stage (named as in D-Tools: Quoting, Proposals Sent, Revisions, On Hold, Won,
 * Lost). The D-Tools words are kept in the notes. */
export function opportunityStage(o: Pick<DtOpportunity, 'stage' | 'stageGroup' | 'systemState' | 'isArchived' | 'actualCloseDate'>): OpportunityStage {
  const s = `${o.stageGroup ?? ''} ${o.stage ?? ''} ${o.systemState ?? ''}`.toLowerCase();
  if (/\blost\b|declin|dead|cancel|no go|reject/.test(s)) return 'lost';
  if (/\bwon\b|closed won|contract|converted|\bproject\b/.test(s)) return 'won';
  if (o.isArchived) return 'lost';
  if (/hold|pause|waiting/.test(s)) return 'on_hold';
  if (/revis/.test(s)) return 'revisions';
  if (/proposal|quote\b|present|sent|negotiat|pending/.test(s)) return 'proposal';
  if (/quoting|estimat|design|scope|pricing/.test(s)) return 'estimating';
  if (/discover|consult|qualif|site|walk|meeting|contact/.test(s)) return 'discovery';
  return 'new';
}

function opportunityNotes(o: DtOpportunity): string {
  const money = (n?: number | null) => (typeof n === 'number' && n ? `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : '');
  return [
    `Imported from D-Tools${o.number ? ` (opportunity ${o.number})` : ''}.`,
    o.stage || o.stageGroup ? `Stage in D-Tools: ${[o.stageGroup, o.stage].filter(Boolean).join(' / ')}${o.isArchived ? ' (archived)' : ''}` : '',
    o.owner ? `Owner: ${o.owner}` : '',
    money(o.price) ? `Value: ${money(o.price)}${money(o.servicePrice) ? `, service ${money(o.servicePrice)}` : ''}${money(o.subscriptionPrice) ? `, subscriptions ${money(o.subscriptionPrice)}` : ''}` : '',
    o.priority ? `Priority: ${o.priority}` : '',
    typeof o.probability === 'number' ? `Probability: ${o.probability}%` : '',
    o.estimatedCloseDate ? `Estimated close: ${day(o.estimatedCloseDate)}` : '',
    o.actualCloseDate ? `Closed: ${day(o.actualCloseDate)}` : '',
    o.createdDate ? `Created in D-Tools: ${day(o.createdDate)}` : '',
  ].filter(Boolean).join('\n').slice(0, LIMITS.notes);
}

/** The CRM customer for a D-Tools client: by D-Tools id (reading it from D-Tools if needed), else Ben picks it. */
async function customerFor(ctx: StepCtx, o: DtOpportunity): Promise<string | null> {
  const byDtools = async (id: string) => {
    const [c] = await ctx.db.select({ id: customers.id, mergedIntoId: customers.mergedIntoId }).from(customers).where(eq(customers.dtoolsId, id));
    return c ? c.mergedIntoId ?? c.id : null;
  };
  if (o.clientId) {
    const found = await byDtools(o.clientId);
    if (found) return found;
    try {
      await upsertCustomer(ctx.db, await dtools.client(o.clientId), syncCounts(), false);
      const again = await byDtools(o.clientId);
      if (again) return again;
    } catch (err) {
      if (err instanceof DToolsError && err.status === 429) throw err;
    }
  }
  const sourceRef = o.clientId ? `client:${o.clientId}` : `opportunity:${o.id}`;
  const [review] = await ctx.db.select().from(matchReviews).where(and(eq(matchReviews.source, REVIEW_SOURCE), eq(matchReviews.sourceRef, sourceRef)));
  if (review?.status === 'resolved' && review.resolvedCustomerId) return review.resolvedCustomerId;
  if (review) return null;
  const m = await matchCustomer(ctx.db, { name: o.clientName });
  if (m.status === 'matched') return m.customerId;
  await ctx.db.insert(matchReviews).values({
    source: REVIEW_SOURCE, sourceRef, reason: m.status === 'several' ? 'several_matches' : 'no_match',
    label: `D-Tools client ${o.clientName || '(no name)'} (opportunity ${o.name || o.number || o.id})`,
    details: { match: { name: o.clientName ?? null }, candidateIds: m.status === 'several' ? m.candidateIds : await sameNameCustomers(ctx.db, o.clientName) },
    payload: { events: [] },
  }).onConflictDoNothing();
  return null;
}

/** The job (core project) a won D-Tools opportunity became: same D-Tools id, else the customer's job with its number. */
async function jobFor(db: Db, o: Pick<DtOpportunity, 'id' | 'number'>, customerId: string | null): Promise<string | null> {
  const [byId] = await db.select({ id: coreProjects.id }).from(coreProjects).where(eq(coreProjects.dtoolsId, o.id));
  if (byId) return byId.id;
  if (!o.number || !customerId) return null;
  const rows = await db.select({ id: coreProjects.id }).from(coreProjects).where(and(eq(coreProjects.customerId, customerId), eq(coreProjects.number, o.number))).limit(2);
  return rows.length === 1 ? rows[0]!.id : null;
}

async function opportunitiesStep(ctx: StepCtx): Promise<StepResult> {
  return pagedStep<unknown>(ctx, (page) => dtools.opportunities(page), async (raw) => {
    ctx.bump('read');
    const parsed = opportunityLite.safeParse(raw);
    if (!parsed.success) {
      ctx.bump('skipped');
      return;
    }
    const o = parsed.data;
    const label = [o.number, o.name, o.clientName ? `for ${o.clientName}` : ''].filter(Boolean).join(' ');
    const record = await getRecord(ctx.db, 'opportunity', o.id);
    const modified = when(o.modifiedDate);
    const mappedBy = (record?.raw as { protechStages?: number } | null | undefined)?.protechStages ?? 1;
    if (record?.localId && record.status !== 'needs_review' && mappedBy === OPPORTUNITY_STAGES_VERSION && record.dtoolsModifiedAt && modified && record.dtoolsModifiedAt >= modified) {
      ctx.bump('skipped'); // unchanged in D-Tools since the last run
      return;
    }
    const customerId = await customerFor(ctx, o);
    if (!customerId) {
      ctx.bump('needsReview');
      await putRecord(ctx, 'opportunity', o.id, {
        label, status: 'needs_review', raw: o, modifiedAt: modified,
        note: `No customer in ProTech OS matches the D-Tools client ${o.clientName || '(no name)'}. Pick the customer in Customers → Review; the next run brings it over.`,
        review: { reason: 'no_customer', clientName: o.clientName ?? null },
      });
      return;
    }
    const { ctx: pctx, tenantId } = await os();
    const clientId = await clientForCustomer(ctx.db, ctx.principal, customerId);
    const stage = opportunityStage(o);
    const jobId = stage === 'won' ? await jobFor(ctx.db, o, customerId) : null;
    const existing = await pctx.db.prepare('SELECT id, rev FROM opportunities WHERE tenant_id = ? AND dtools_id = ?').get(tenantId, o.id) as { id: string; rev: number } | undefined;
    if (existing && record?.localRev && String(existing.rev) !== record.localRev) {
      ctx.bump('skipped');
      await putRecord(ctx, 'opportunity', o.id, { label, status: 'skipped', localId: existing.id, note: 'Changed in ProTech OS since it was imported: kept as it is here.' });
      return;
    }
    const values = {
      client: clientId, name: (o.name || o.number || 'Opportunity from D-Tools').slice(0, LIMITS.name), stage,
      budget: Math.max(0, cents(o.budget && o.budget > 0 ? o.budget : o.price) ?? 0),
      target: stage === 'won' || stage === 'lost' ? day(o.actualCloseDate) || day(o.estimatedCloseDate) : day(o.estimatedCloseDate),
      notes: opportunityNotes(o), job: jobId,
    };
    const principal = systemPrincipal(tenantId, SOURCE_LABEL);
    let localId = existing?.id ?? '';
    const out = await runMutation(pctx, principal, { revision: null, operation: 'dtools.opportunity', args: { id: o.id } }, async (env) => {
      if (existing) {
        await pctx.db.prepare(`UPDATE opportunities SET client_id = @client, name = @name, stage = @stage, budget_cents = @budget, target_date = @target, notes = @notes,
            core_project_id = COALESCE(core_project_id, @job), rev = @rev, updated_at = @now WHERE tenant_id = @tenant AND id = @id`)
          .run({ ...values, rev: env.newRevision, now: env.now, tenant: tenantId, id: existing.id });
        await env.activity('opportunity.updated', `Updated ${values.name} from D-Tools`, 'opportunity', existing.id);
        return existing.id;
      }
      localId = newId('op');
      await pctx.db.prepare(`INSERT INTO opportunities (id, tenant_id, client_id, name, stage, budget_cents, target_date, notes, rev, created_at, updated_at, core_project_id, source, dtools_id)
          VALUES (@id, @tenant, @client, @name, @stage, @budget, @target, @notes, @rev, @created, @now, @job, 'dtools', @dtools)`)
        .run({ ...values, id: localId, tenant: tenantId, rev: env.newRevision, created: when(o.createdDate)?.toISOString() ?? env.now, now: env.now, dtools: o.id });
      await env.activity('opportunity.created', `Imported ${values.name} from D-Tools`, 'opportunity', localId);
      return localId;
    });
    ctx.bump(existing ? 'updated' : 'created');
    await putRecord(ctx, 'opportunity', o.id, { label, status: existing ? 'updated' : 'created', localId: out.selectedId ?? localId, localRev: String(out.revision), raw: { ...o, protechStages: OPPORTUNITY_STAGES_VERSION }, modifiedAt: modified, note: null, review: null });
  });
}

// ---------------------------------------------------------------------------------------------------------------
// quotes → Proposals proposals (read-only history)
// ---------------------------------------------------------------------------------------------------------------

async function quoteNumber(pctx: Awaited<ReturnType<typeof os>>['ctx'], tenantId: string, dtoolsId: string, candidates: string[]): Promise<string> {
  for (const c of candidates) {
    const n = c.slice(0, 60);
    const row = await pctx.db.prepare('SELECT dtools_id FROM quotes WHERE tenant_id = ? AND number = ?').get(tenantId, n) as { dtools_id: string | null } | undefined;
    if (!row || row.dtools_id === dtoolsId) return n;
  }
  return `DT-${dtoolsId.slice(0, 8)}`;
}

async function quotesStep(ctx: StepCtx): Promise<StepResult> {
  return keysetStep(ctx, async (afterId, limit) => {
    const rows = await ctx.db.select().from(dtoolsMoveRecords)
      .where(and(eq(dtoolsMoveRecords.kind, 'opportunity'), isNotNull(dtoolsMoveRecords.localId), gt(dtoolsMoveRecords.dtoolsId, afterId)))
      .orderBy(asc(dtoolsMoveRecords.dtoolsId)).limit(limit);
    return rows.map((r) => ({ ...r, key: r.dtoolsId }));
  }, async (oppRecord) => {
    const { ctx: pctx, tenantId } = await os();
    const opp = await pctx.db.prepare('SELECT o.id, o.name, o.core_project_id, c.customer_id FROM opportunities o JOIN clients c ON c.id = o.client_id WHERE o.tenant_id = ? AND o.dtools_id = ?')
      .get(tenantId, oppRecord.dtoolsId) as { id: string; name: string; core_project_id: string | null; customer_id: string | null } | undefined;
    if (!opp) return;
    const oppRaw = opportunityLite.safeParse(oppRecord.raw ?? {});
    const lites = (await dtools.quotes(oppRecord.dtoolsId)).flatMap((x) => {
      const r = quoteLite.safeParse(x);
      return r.success ? [r.data] : [];
    }).sort((a, b) => (a.version ?? 0) - (b.version ?? 0) || String(a.createdDate ?? '').localeCompare(String(b.createdDate ?? '')) || a.id.localeCompare(b.id));
    for (const lite of lites) {
      ctx.bump('read');
      const record = await getRecord(ctx.db, 'quote', lite.id);
      const modified = when(lite.modifiedDate);
      const label = `${lite.name || opp.name}${lite.number ? ` (quote ${lite.number}${lite.version != null ? ` v${lite.version}` : ''})` : ''}`;
      // A quote built by an older version of the rebuild is read again, so an improved rebuild lands on the next run.
      const builtBy = (record?.raw as { builder?: number } | null | undefined)?.builder ?? 1;
      if (record?.localId && builtBy === QUOTE_BUILDER_VERSION && record.dtoolsModifiedAt && modified && record.dtoolsModifiedAt >= modified) {
        ctx.bump('skipped');
        continue;
      }
      let q;
      try {
        const parsed = quoteDetail.safeParse(await dtools.quote(lite.id));
        if (!parsed.success) {
          ctx.bump('needsReview');
          await putRecord(ctx, 'quote', lite.id, { label, status: 'needs_review', note: 'D-Tools sent a quote ProTech OS could not read.', review: { reason: 'unreadable' }, raw: lite });
          continue;
        }
        q = parsed.data;
      } catch (err) {
        if (!notFound(err)) throw err;
        ctx.bump('skipped');
        continue;
      }
      for (const i of q.items) if ((i.type ?? '') !== 'Labor') await ensureCatalogProduct(ctx, i);
      const built = buildImportedQuote(q, { opportunityName: opp.name, laborTimePerHour: ctx.laborTimePerHour });
      const existing = await pctx.db.prepare('SELECT id, number FROM quotes WHERE tenant_id = ? AND dtools_id = ?').get(tenantId, q.id) as { id: string; number: string } | undefined;
      const oppNumber = oppRaw.success ? oppRaw.data.number : null;
      const number = existing?.number ?? await quoteNumber(pctx, tenantId, q.id, [
        `DT-${q.number || oppNumber || q.id.slice(0, 8)}`, `DT-${q.number || oppNumber || q.id.slice(0, 8)}-v${q.version ?? 1}`,
      ]);
      const createdAt = when(q.createdDate)?.toISOString();
      let quoteId = existing?.id ?? '';
      await runMutation(pctx, systemPrincipal(tenantId, SOURCE_LABEL), { revision: null, operation: 'dtools.quote', args: { id: q.id } }, async (env) => {
        const row = {
          status: built.status, expires: day(q.validUntilDate), content: JSON.stringify(built.content), total: built.totals.totalCents, rev: env.newRevision, now: env.now, tenant: tenantId,
        };
        if (existing) {
          await pctx.db.prepare("UPDATE quotes SET status = @status, expires_on = @expires, content = @content, total_cents = @total, rev = @rev, updated_at = @now WHERE tenant_id = @tenant AND id = @id AND source = 'dtools'")
            .run({ ...row, id: existing.id });
          return existing.id;
        }
        quoteId = newId('qt');
        const version = Number((await pctx.db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM quotes WHERE tenant_id = ? AND opportunity_id = ?').get(tenantId, opp.id) as { v: number }).v) + 1;
        await pctx.db.prepare(`INSERT INTO quotes (id, tenant_id, opportunity_id, number, version, status, expires_on, content, total_cents, parent_quote_id, source_transcript_id,
            accepted_publication_id, acceptance_snapshot, rev, created_at, updated_at, source, dtools_id)
          VALUES (@id, @tenant, @opp, @number, @version, @status, @expires, @content, @total, NULL, NULL, NULL, NULL, @rev, @created, @now, 'dtools', @dtools)`)
          .run({ ...row, id: quoteId, opp: opp.id, number, version, created: createdAt ?? env.now, dtools: q.id });
        await env.activity('quote.imported', `Imported ${number} from D-Tools`, 'quote', quoteId);
        return quoteId;
      });
      // An accepted quote belongs to its job (DTM-024). Linking only: no milestones, no job, no purchasing.
      if (built.status === 'accepted' && !opp.core_project_id) {
        const jobId = await jobFor(ctx.db, { id: oppRecord.dtoolsId, number: oppNumber ?? null }, opp.customer_id);
        if (jobId) {
          await pctx.db.prepare('UPDATE opportunities SET core_project_id = ? WHERE tenant_id = ? AND id = ? AND core_project_id IS NULL').run(jobId, tenantId, opp.id);
          opp.core_project_id = jobId;
        }
      }
      if (opp.customer_id) {
        const at = when(built.status === 'accepted' ? q.acceptedDate ?? q.createdDate : q.createdDate) ?? new Date();
        await addTimeline(ctx.db, {
          customerId: opp.customer_id, kind: 'proposal', occurredAt: at, module: 'proposals', sourceRef: `dtools:quote:${q.id}`, projectId: opp.core_project_id,
          title: `Proposal ${number} ${built.status === 'accepted' ? 'accepted' : built.status === 'declined' ? 'declined' : 'made'} in D-Tools`,
        });
      }
      const review = built.noProductLines.length || built.notes.length
        ? { reason: built.noProductLines.length ? 'lines_without_product' : 'check', noProductLines: built.noProductLines.slice(0, 50), notes: built.notes, skippedLines: built.skippedLines.slice(0, 50) }
        : null;
      const status = review ? 'needs_review' : existing ? 'updated' : 'created';
      ctx.bump(review ? 'needsReview' : existing ? 'updated' : 'created');
      await putRecord(ctx, 'quote', q.id, {
        label, status, localId: existing?.id ?? quoteId, modifiedAt: modified, review,
        note: review ? [built.noProductLines.length ? `${built.noProductLines.length} line${built.noProductLines.length === 1 ? ' is' : 's are'} not a catalog product in D-Tools (custom lines).` : '', ...built.notes].filter(Boolean).join(' ') : null,
        raw: { ...q, items: undefined, itemCount: q.items.length, laborTimePerHour: built.laborTimePerHour, laborEvidence: built.laborEvidence, totalsReading: built.reading, builder: QUOTE_BUILDER_VERSION },
      });
    }
  });
}

const STEPS: Record<DToolsMoveStep, (ctx: StepCtx) => Promise<StepResult>> = {
  customers: customersStep,
  products: productsStep,
  projects: projectsStep,
  equipment: equipmentStep,
  opportunities: opportunitiesStep,
  quotes: quotesStep,
};

// ---------------------------------------------------------------------------------------------------------------
// Dry run: read a little of everything, write nothing (DTM-003)
// ---------------------------------------------------------------------------------------------------------------

export async function dryRun(db: Db): Promise<DToolsDryRunReport> {
  const report: DToolsDryRunReport = { totals: {}, alreadyHere: {}, fields: {}, unknownFields: {}, notes: [], errors: [] };
  const attempt = async <T>(what: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof DToolsError && err.status === 429) throw err;
      report.errors.push(`${what}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };
  const fields = (name: string, x: unknown, schema?: { shape: Record<string, unknown> }) => {
    if (!x || typeof x !== 'object') return;
    report.fields[name] = [...new Set([...(report.fields[name] ?? []), ...fieldNames(x)])].sort();
    if (schema) {
      const extra = unknownFields(x, schema);
      if (extra.length) report.unknownFields[name] = [...new Set([...(report.unknownFields[name] ?? []), ...extra])].sort();
    }
  };
  const clients = await attempt('Customers', () => dtools.clients(1));
  if (clients) {
    report.totals.customers = clients.total;
    if (clients.items.length < Math.min(PAGE_SIZE, clients.total)) {
      report.notes.push(`D-Tools sends ${clients.items.length} records per page (ProTech OS asks for ${PAGE_SIZE}); the import pages by D-Tools' totals, but the hourly sync stops after the first short page.`);
    }
  }
  const productsPage = await attempt('Products', () => dtools.products(1));
  if (productsPage) {
    report.totals.products = productsPage.total;
    fields('product', productsPage.items[0]);
  }
  const projectsPage = await attempt('Jobs', () => dtools.projects(1));
  if (projectsPage) {
    report.totals.projects = projectsPage.total;
    report.totals.equipment = projectsPage.total;
    for (const p of projectsPage.items.slice(0, 2)) {
      const d = await attempt(`Job ${p.number ?? p.id}`, () => dtools.project(p.id));
      fields('job', d, KNOWN.project);
      const items = (d as { items?: unknown[] } | null)?.items ?? [];
      if (items[0]) fields('job line', items[0], KNOWN.item);
      const cos = await attempt(`Change orders of ${p.number ?? p.id}`, () => dtools.changeOrders(p.id));
      if (cos?.length) {
        report.totals.changeOrders = (report.totals.changeOrders ?? 0) + cos.length;
        const id = (cos[0] as { id?: unknown })?.id;
        if (typeof id === 'string') fields('change order', await attempt('Change order', () => dtools.changeOrder(id)));
      }
    }
  }
  const opps = await attempt('Opportunities', () => dtools.opportunities(1));
  if (opps) {
    report.totals.opportunities = opps.total;
    let quotesSeen = 0;
    const units: string[] = [];
    for (const raw of opps.items) {
      if (quotesSeen >= 3) break;
      fields('opportunity', raw, KNOWN.opportunity);
      const id = (raw as { id?: unknown })?.id;
      if (typeof id !== 'string') continue;
      const list = await attempt('Quotes', () => dtools.quotes(id));
      for (const lite of (list ?? []).slice(0, 2)) {
        const qid = (lite as { id?: unknown })?.id;
        if (typeof qid !== 'string') continue;
        const detail = await attempt('Quote', () => dtools.quote(qid));
        if (!detail) continue;
        quotesSeen++;
        fields('quote', detail, KNOWN.quote);
        const parsed = quoteDetail.safeParse(detail);
        if (parsed.success) {
          if (parsed.data.items[0]) fields('quote line', (detail as { items: unknown[] }).items[0], KNOWN.item);
          const built = buildImportedQuote(parsed.data, { opportunityName: '' });
          units.push(`${built.laborTimePerHour === 60 ? 'minutes' : 'seconds'} (${built.laborEvidence})`);
          if (built.notes.length) report.notes.push(`Quote ${parsed.data.number ?? qid}: ${built.notes.join(' ')}`);
        }
      }
    }
    report.totals.quotes = null; // D-Tools has no quote count; the import reads each opportunity's quotes.
    if (units.length) {
      const minutes = units.filter((u) => u.startsWith('minutes')).length;
      report.notes.push(minutes > units.length / 2 ? `Labor times are minutes: ${units.join('; ')}.` : `Labor times are seconds: ${units.join('; ')}.`);
    }
  }
  const count = async (q: Promise<Array<{ n: number }>>) => Number((await q)[0]?.n ?? 0);
  report.alreadyHere = {
    customers: await count(db.select({ n: sql<number>`count(*)::int` }).from(customers).where(isNotNull(customers.dtoolsId))),
    products: await count(db.select({ n: sql<number>`count(*)::int` }).from(products).where(isNotNull(products.dtoolsId))),
    projects: await count(db.select({ n: sql<number>`count(*)::int` }).from(coreProjects).where(isNotNull(coreProjects.dtoolsId))),
    equipment: await count(db.select({ n: sql<number>`count(*)::int` }).from(materialLists).where(isNotNull(materialLists.dtoolsProjectId))),
    opportunities: await count(db.select({ n: sql<number>`count(*)::int` }).from(dtoolsMoveRecords).where(and(eq(dtoolsMoveRecords.kind, 'opportunity'), isNotNull(dtoolsMoveRecords.localId)))),
    quotes: await count(db.select({ n: sql<number>`count(*)::int` }).from(dtoolsMoveRecords).where(and(eq(dtoolsMoveRecords.kind, 'quote'), isNotNull(dtoolsMoveRecords.localId)))),
  };
  return report;
}

// ---------------------------------------------------------------------------------------------------------------
// Status (page and bots)
// ---------------------------------------------------------------------------------------------------------------

export async function needsReview(db: Db, limit = 200) {
  return db.select({ id: dtoolsMoveRecords.id, kind: dtoolsMoveRecords.kind, dtoolsId: dtoolsMoveRecords.dtoolsId, label: dtoolsMoveRecords.label, localId: dtoolsMoveRecords.localId, note: dtoolsMoveRecords.note, review: dtoolsMoveRecords.review, updatedAt: dtoolsMoveRecords.updatedAt })
    .from(dtoolsMoveRecords).where(eq(dtoolsMoveRecords.status, 'needs_review')).orderBy(asc(dtoolsMoveRecords.kind), asc(dtoolsMoveRecords.label)).limit(limit);
}

export async function recordTotals(db: Db) {
  const rows = await db.select({ kind: dtoolsMoveRecords.kind, status: dtoolsMoveRecords.status, n: sql<number>`count(*)::int` }).from(dtoolsMoveRecords).groupBy(dtoolsMoveRecords.kind, dtoolsMoveRecords.status);
  const out: Record<string, Record<string, number>> = {};
  for (const r of rows) (out[r.kind] ??= {})[r.status] = Number(r.n);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// One caller at a time: the every-minute job and the open admin page share a lease (datamove.lease 'dtools-move').
// ---------------------------------------------------------------------------------------------------------------

const LEASE = 'dtools-move';

export async function tickWithLease(db: Db, opts: { budgetMs?: number } = {}): Promise<{ message: string; run: DToolsMoveRun | null }> {
  const holder = createHash('sha256').update(`${process.pid}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 16);
  const until = new Date(Date.now() + (opts.budgetMs ?? TICK_BUDGET_MS) + 60_000);
  const got = await db.execute(sql`insert into datamove.lease (name, holder, expires_at) values (${LEASE}, ${holder}, ${until})
    on conflict (name) do update set holder = excluded.holder, expires_at = excluded.expires_at
    where datamove.lease.expires_at < now() returning name`);
  if (!got.rows.length) return { message: 'Another call is moving D-Tools data right now.', run: await activeRun(db) };
  try {
    return await tickMove(db, opts);
  } finally {
    await db.execute(sql`delete from datamove.lease where name = ${LEASE} and holder = ${holder}`);
  }
}

/** Everything the admin page and the bots' status tool show. Counts only: no prices or costs. */
export async function moveOverview(db: Db) {
  const [cut, run, lastImport, lastDryRun, totals, review, pendingCustomers] = await Promise.all([
    getCutover(db), latestRun(db), latestRun(db, 'import'), latestRun(db, 'dry_run'), recordTotals(db), needsReview(db, 200),
    db.select({ n: sql<number>`count(*)::int` }).from(matchReviews).where(and(eq(matchReviews.source, REVIEW_SOURCE), eq(matchReviews.status, 'pending'))).then((r) => Number(r[0]?.n ?? 0)),
  ]);
  const view = (r: DToolsMoveRun | null) => r && {
    id: r.id, mode: r.mode, status: r.status, step: r.step, stepLabel: r.step ? STEP_LABELS[r.step as DToolsMoveStep] : null, counts: r.counts, report: r.report,
    error: r.error, ticks: r.ticks, startedByName: r.startedByName, startedAt: r.startedAt, finishedAt: r.finishedAt, updatedAt: r.updatedAt,
  };
  return {
    configured: dtoolsConfigured(),
    cutover: cut ? { active: cut.active, cutAt: cut.cutAt, cutByName: cut.cutByName, undoneAt: cut.undoneAt, undoneByName: cut.undoneByName } : { active: false, cutAt: null, cutByName: null, undoneAt: null, undoneByName: null },
    steps: DTOOLS_MOVE_STEPS.map((key) => ({ key, label: STEP_LABELS[key] })),
    run: view(run), lastImport: view(lastImport), lastDryRun: view(lastDryRun),
    totals,
    review: { items: review, customersToPick: pendingCustomers },
  };
}
