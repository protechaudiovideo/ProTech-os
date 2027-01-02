// Layout (D-49, plan 4a; docs/features/layout.md): design plans tied to jobs, saved whole with a version check,
// and their plan PDFs in private file storage. Routes (server/layout/routes.ts) check access first; these
// functions check that what they touch belongs to the plan.
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { audit } from '../core/audit';
import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { projects } from '@shared/schema/core';
import { validateMediaBoxes } from '../rackbuilder/lib/media-boxes';
import { validatePlanEquipment } from './equipment';
import { validatePlanPhotos, auditPlanPhotos, freezePlanPhotos } from './photos';
import { layoutPlanRevisions, layoutPlanFiles, layoutPlans, type LayoutPlan, type LayoutPlanFile } from '@shared/schema/layout';
import { parsePlanDoc } from '@shared/layout/doc';
import {
  emptyDoc, LAYOUT_MAX_FILE_BYTES, LAYOUT_SERVER_UPLOAD_BYTES,
  type LayoutHome, type LayoutJob, type LayoutUploadPlan, type PlanDoc, type PlanFileInfo, type PlanSummary, type PlanView,
} from '@shared/layout/types';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { getStorage, storedSize, type FileStorage } from '../platform/files';
import { randomToken, sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../lib/http';
import { getJob, jobsByIds, normalize } from '../rackbuilder/lib/job-link';

const DAY = 86_400_000;
/** How long the browser has to send a big PDF once the server has handed it a token. */
const UPLOAD_WINDOW_MS = 30 * 60 * 1000;

const iso = (d: Date) => d.toISOString();

const edition = (plan: LayoutPlan) => ({
  status: plan.status, folder: plan.folder, seriesId: plan.seriesId ?? plan.id, issued: plan.issued,
});
const currentFirst = (a: PlanSummary, b: PlanSummary) => {
  const rank = { current: 0, draft: 1, previous: 2 };
  return rank[a.status ?? 'current'] - rank[b.status ?? 'current'];
};

function summary(p: LayoutPlan): PlanSummary {
  return {
    ...edition(p), id: p.id, name: p.name, coreProjectId: p.coreProjectId, version: p.version, floors: p.floorCount, devices: p.deviceCount,
    updatedAt: iso(p.updatedAt), updatedByName: p.updatedByName,
  };
}

const fileInfo = (f: LayoutPlanFile): PlanFileInfo => ({ id: f.id, name: f.name, size: f.size, pageCount: f.pageCount, status: f.status });

export async function livePlan(db: Db, id: string): Promise<LayoutPlan> {
  const [plan] = await db.select().from(layoutPlans).where(and(eq(layoutPlans.id, id), isNull(layoutPlans.deletedAt)));
  if (!plan) throw notFound('That plan was not found. It may have been deleted.');
  return plan;
}

// ---------- Lists ----------

/** Plans grouped by job, most recently changed first; `q` matches plan, job, job number, customer or address. */
export async function home(db: Db, q?: string): Promise<LayoutHome> {
  const plans = await db.select().from(layoutPlans).where(isNull(layoutPlans.deletedAt)).orderBy(desc(layoutPlans.updatedAt)).limit(1000);
  const jobs = await jobsByIds(plans.map((p) => p.coreProjectId));
  const term = normalize(q);
  const groups = new Map<string, { job: LayoutJob; plans: PlanSummary[] }>();
  for (const p of plans) {
    const job = jobs.get(p.coreProjectId);
    if (!job) continue;
    if (term && ![p.name, p.folder, job.name, job.number, job.customerName, job.address].some((v) => normalize(v).includes(term))) continue;
    const g = groups.get(job.id) ?? { job, plans: [] };
    g.plans.push(summary(p));
    groups.set(job.id, g);
  }
  for (const g of groups.values()) g.plans.sort(currentFirst);
  return { jobs: [...groups.values()] };
}

export async function plansForJob(db: Db, coreProjectId: string) {
  const job = await getJob(coreProjectId);
  if (!job) throw notFound('Job not found.');
  const plans = await db.select().from(layoutPlans)
    .where(and(eq(layoutPlans.coreProjectId, coreProjectId), isNull(layoutPlans.deletedAt))).orderBy(desc(layoutPlans.updatedAt));
  return { job, plans: plans.map(summary).sort(currentFirst) };
}

// ---------- Plans ----------

async function view(db: Db, plan: LayoutPlan): Promise<PlanView> {
  const files = await db.select().from(layoutPlanFiles)
    .where(and(eq(layoutPlanFiles.planId, plan.id), eq(layoutPlanFiles.status, 'ready'))).orderBy(layoutPlanFiles.createdAt);
  return {
    ...edition(plan), id: plan.id, name: plan.name, version: plan.version, doc: plan.doc, files: files.map(fileInfo), job: await getJob(plan.coreProjectId),
    updatedAt: iso(plan.updatedAt), updatedByName: plan.updatedByName,
  };
}

/** A new plan on a job; the title block starts with the job's address and the person's name. */
async function newPlanValues(db: Db, p: Principal, coreProjectId: string, input: { name?: string }) {
  const job = await getJob(coreProjectId);
  if (!job) throw notFound('Job not found.');
  let name = input.name?.trim();
  if (!name) {
    const n = (await db.select({ n: sql<number>`count(*)::int` }).from(layoutPlans)
      .where(and(eq(layoutPlans.coreProjectId, coreProjectId), isNull(layoutPlans.deletedAt))))[0]?.n ?? 0;
    name = n ? `Design plan ${n + 1}` : 'Design plan';
  }
  const doc = emptyDoc({ address: job.address ?? '', designer: p.via === 'session' ? p.name : '' });
  return { coreProjectId, name, doc, createdById: p.userId, createdByName: p.name, updatedById: p.userId, updatedByName: p.name };
}

export async function createPlan(db: Db, p: Principal, coreProjectId: string, input: { name?: string }): Promise<PlanView> {
  const values = await newPlanValues(db, p, coreProjectId, input);
  const [plan] = await db.insert(layoutPlans).values(values).returning();
  return view(db, plan!);
}

function requestPlanId(operation: string, p: Principal, requestId: string) {
  const h = sha256([operation, p.userId, requestId.toLowerCase()].join(':'));
  return [h.slice(0, 8), h.slice(8, 12), '8' + h.slice(13, 16), 'a' + h.slice(17, 20), h.slice(20, 32)].join('-');
}

/** A per-actor request UUID maps to one plan primary key, even on concurrent retries.
 * A soft-deleted or renamed plan still occupies that key. Never reopen or overwrite it. */
export async function preparePlanCreation(db: Db, p: Principal, coreProjectId: string, name: string, requestId: string) {
  const values = await newPlanValues(db, p, coreProjectId, { name });
  const id = requestPlanId('layout.create', p, requestId);
  return async (tx: Db) => {
    const [inserted] = await tx.insert(layoutPlans).values({ ...values, id }).onConflictDoNothing({ target: layoutPlans.id }).returning();
    if (inserted) return { ...summary(inserted), created: true };
    const existing = await livePlan(tx, id);
    if (existing.createdById !== p.userId || existing.coreProjectId !== coreProjectId || existing.name !== values.name) {
      throw conflict('This requestId has already been used. Inspect the existing plans before creating another.', 'request_conflict');
    }
    return { ...summary(existing), created: false };
  };
}

type ExpectedPlan = { expectedVersion: number; expectedName: string; expectedCoreProjectId: string };

async function lockPlan(tx: Db, id: string, expected?: ExpectedPlan) {
  const [plan] = await tx.select().from(layoutPlans)
    .where(and(eq(layoutPlans.id, id), isNull(layoutPlans.deletedAt))).for('update');
  if (!plan) throw notFound('That plan was not found. It may have been deleted.');
  if (expected && (plan.version !== expected.expectedVersion || plan.name !== expected.expectedName ||
      plan.coreProjectId !== expected.expectedCoreProjectId)) {
    throw conflict('The plan or its job changed. Review the current plan and try again.', 'stale');
  }
  return plan;
}

type SaveAs = {
  expectedVersion: number; requestId: string; name: string; folder: string;
  doc?: unknown; recoverVersion?: number;
};

function checkedDoc(raw: unknown) {
  try {
    return parsePlanDoc(raw);
  } catch (err) {
    const issue = (err as { issues?: { path: (string | number)[]; message: string }[] }).issues?.[0];
    throw badRequest(issue ? `The plan could not be saved: ${issue.path.join('.')} ${issue.message}` : 'The plan could not be saved.', 'invalid_doc');
  }
}

function checkVersion(plan: LayoutPlan, expectedVersion: number) {
  if (plan.version !== expectedVersion) {
    throw new StaleSaveError({ version: plan.version, updatedAt: iso(plan.updatedAt), updatedByName: plan.updatedByName });
  }
}

function requireEditable(plan: LayoutPlan) {
  if (plan.issued) throw conflict('This plan is issued. Edit a copy instead.', 'issued');
}

/** Checkpoints are independent of later autosaves and recover only into a new draft. */
async function checkpoint(tx: Db, plan: LayoutPlan) {
  const { id: planId, version, doc, updatedAt, updatedByName } = plan;
  await tx.insert(layoutPlanRevisions).values({ planId, version, doc, updatedAt, updatedByName }).onConflictDoNothing();
}

export async function revisions(db: Db, id: string) {
  await livePlan(db, id);
  const r = layoutPlanRevisions;
  return { items: await db.select({ version: r.version, updatedAt: r.updatedAt, updatedByName: r.updatedByName })
    .from(r).where(eq(r.planId, id)).orderBy(desc(r.version)).limit(100) };
}

/** Use an exact saved snapshot or the editor's unflushed drawing. All changes
 * are written to a new plan. Each PDF reference gets a new private file ID. */
export async function duplicatePlan(db: Db, req: Request, p: Principal, id: string,
  expected?: (ExpectedPlan & { requestId: string }) | SaveAs) {
  return db.transaction(async tx => {
    const input = expected && 'folder' in expected ? expected : undefined;
    const source = await lockPlan(tx, id, expected && 'expectedName' in expected ? expected : undefined);
    const coreProjectId = source.coreProjectId;
    const copyId = expected ? requestPlanId('layout.duplicate.' + source.id, p, expected.requestId) : randomUUID();
    const fingerprint = input ? sha256(JSON.stringify([input.name, input.folder, input.expectedVersion, input.doc, input.recoverVersion])) : null;
    if (expected) {
      const [previous] = await tx.select().from(layoutPlans).where(eq(layoutPlans.id, copyId));
      if (previous) {
        if (previous.deletedAt || previous.coreProjectId !== coreProjectId || previous.createdById !== p.userId ||
            previous.copyFingerprint !== fingerprint || (input && (previous.version !== 1 || previous.folder !== input.folder || previous.name !== input.name))) {
          throw conflict('This request was already used. Check the job before making another copy.', 'request_conflict');
        }
        return { ...summary(previous), created: false };
      }
      checkVersion(source, expected.expectedVersion);
    }
    let snapshot = source.doc;
    if (input?.recoverVersion !== undefined) {
      if (input.doc !== undefined) throw badRequest('Choose a revision or a drawing, not both.');
      const [saved] = await tx.select().from(layoutPlanRevisions).where(and(
        eq(layoutPlanRevisions.planId, id), eq(layoutPlanRevisions.version, input.recoverVersion)));
      if (!saved) throw notFound('That opening revision is unavailable.');
      snapshot = saved.doc;
    } else if (input?.doc !== undefined) {
      // Another editor may have issued the source while local edits were pending.
      // Save those edits in the new draft only. Never write to the issued plan.
      snapshot = checkedDoc(input.doc);
    }

    let name = input?.name;
    if (!name) {
      const siblings = await tx.select({ name: layoutPlans.name }).from(layoutPlans)
        .where(and(eq(layoutPlans.coreProjectId, coreProjectId), isNull(layoutPlans.deletedAt)));
      const used = new Set(siblings.map(row => row.name.toLowerCase()));
      let i = 1;
      do {
        const suffix = i === 1 ? ' (Copy)' : ` (Copy ${i})`;
        name = source.name.slice(0, 120 - suffix.length).trimEnd() + suffix;
        i++;
      } while (used.has(name.toLowerCase()));
    }
    const fileIds = [...new Set(snapshot.floors.map(f => f.fileId))];
    const files = fileIds.length ? await tx.select().from(layoutPlanFiles).where(and(
      eq(layoutPlanFiles.planId, source.id), eq(layoutPlanFiles.status, 'ready'), inArray(layoutPlanFiles.id, fileIds),
    )).for('share') : [];
    if (files.length !== fileIds.length) throw conflict('A floor PDF is missing. Check the source plan before duplicating.');
    const map = new Map(files.map(f => [f.id, randomUUID()]));
    const doc = { ...snapshot, floors: snapshot.floors.map(f => ({ ...f, fileId: map.get(f.fileId)! })) };
    await validatePlanPhotos(tx, p, source, snapshot);
    const [copy] = await tx.insert(layoutPlans).values({
      id: copyId, coreProjectId, name, doc, floorCount: doc.floors.length, deviceCount: doc.devices.length,
      status: 'draft', seriesId: source.seriesId ?? source.id, folder: input?.folder ?? source.folder, copyFingerprint: fingerprint,
      createdById: p.userId, createdByName: p.name, updatedById: p.userId, updatedByName: p.name,
    }).returning();
    await validatePlanEquipment(tx, p, { ...copy!, doc: source.doc }, doc, false);
    await validateMediaBoxes(tx, coreProjectId, doc, p, source.doc);
    if (files.length) await tx.insert(layoutPlanFiles).values(files.map(f => ({
      ...f, id: map.get(f.id)!, planId: copyId, createdAt: new Date(),
    })));
    await audit(tx, req, {
      module: 'layout', action: 'layout.plan_duplicated', entity: 'layout_plan', entityId: copyId,
      after: { sourcePlanId: source.id, sourceVersion: input?.recoverVersion ?? source.version, localChanges: input?.doc !== undefined,
        jobId: coreProjectId, name, folder: copy!.folder, status: 'draft' },
    });
    return { ...summary(copy!), created: true };
  });
}

export async function filePlan(db: Db, req: Request, id: string, expectedVersion: number, folder: string, expectedFolder?: string) {
  return db.transaction(async tx => {
    const plan = await lockPlan(tx, id);
    checkVersion(plan, expectedVersion);
    if (folder === plan.folder) return summary(plan);
    if (expectedFolder !== undefined && expectedFolder !== plan.folder) throw conflict('This plan changed folders. Check the project before moving it.');
    const [row] = await tx.update(layoutPlans).set({ folder }).where(eq(layoutPlans.id, id)).returning();
    await audit(tx, req, { module: 'layout', action: 'layout.plan_filed', entity: 'layout_plan', entityId: id,
      before: { folder: plan.folder }, after: { folder } });
    return summary(row!);
  });
}

/** Lock the entire series in deterministic order. The preview token binds
 * both revisions, so two simultaneous promotions cannot silently replace one another. */
export async function makeCurrent(db: Db, req: Request, p: Principal, id: string,
  input: { expectedVersion: number; preview: boolean; token?: string }) {
  return db.transaction(async tx => {
    const initial = await livePlan(tx, id);
    const seriesId = initial.seriesId ?? id;
    const rows = await tx.select().from(layoutPlans).where(and(
      eq(layoutPlans.coreProjectId, initial.coreProjectId), isNull(layoutPlans.deletedAt),
      sql`coalesce(${layoutPlans.seriesId}, ${layoutPlans.id}) = ${seriesId}::uuid`))
      .orderBy(layoutPlans.id).for('update');
    const target = rows.find(row => row.id === id);
    if (!target) throw conflict('This plan changed jobs. Open it again.');
    checkVersion(target, input.expectedVersion);
    const current = rows.find(row => row.status === 'current');
    const before = { target: summary(target), current: current ? summary(current) : null };
    const token = sha256(JSON.stringify([p.userId, before]));
    if (input.preview) return { ...before, token };
    if (token !== input.token) throw conflict('The current drawing changed. Review the switch again.', 'stale');
    if (target === current && target.issued) return { ...before, token };
    await validatePlanEquipment(tx, p, target, target.doc, true);
    await validateMediaBoxes(tx, target.coreProjectId, target.doc, p, undefined, true);
    let unavailablePreviousPhotos = 0;
    const changeStatus = async (plan: LayoutPlan, status: 'previous' | 'current') => {
      const missing = await freezePlanPhotos(tx, p, plan, status);
      if (status === 'previous') unavailablePreviousPhotos = missing;
      const [row] = await tx.update(layoutPlans).set({ status, issued: true, version: plan.version + 1,
        updatedAt: new Date(), updatedById: p.userId, updatedByName: p.name }).where(eq(layoutPlans.id, plan.id)).returning();
      return summary(row!);
    };
    const previous = current && current.id !== target.id ? await changeStatus(current, 'previous') : null;
    const issued = await changeStatus(target, 'current');
    await audit(tx, req, { module: 'layout', action: 'layout.plan_issued', entity: 'layout_plan', entityId: id,
      before: { currentId: current?.id, version: current?.version, unavailablePreviousPhotos }, after: { currentId: id, version: issued.version, seriesId } });
    return { target: issued, current: issued, previous, token };
  });
}

/** Agent inspection is read-only. Only the interactive editor runs orphan PDF cleanup. */
export async function inspectPlan(db: Db, id: string): Promise<PlanView> {
  return view(db, await livePlan(db, id));
}

/**
 * Opens a plan. PDFs that no floor uses (a floor removed, an upload abandoned) are deleted once they are a day old,
 * so the undo history of whoever is editing right now can still bring a removed floor back.
 */
export async function openPlan(db: Db, id: string): Promise<PlanView> {
  const plan = await livePlan(db, id);
  await sweepFiles(db, plan).catch((err) => console.error('Layout: file clean-up failed', err instanceof Error ? err.message.slice(0, 200) : ''));
  return view(db, plan);
}

async function sweepFiles(db: Db, plan: LayoutPlan) {
  const used = new Set(plan.doc.floors.map((f) => f.fileId));
  const old = await db.select().from(layoutPlanFiles)
    .where(and(eq(layoutPlanFiles.planId, plan.id), lt(layoutPlanFiles.createdAt, new Date(Date.now() - DAY))));
  const unused = old.filter((f) => !used.has(f.id));
  if (!unused.length) return;
  await removeFileReferences(db, plan.id, unused.map(f => f.id));
}

// Delete references first. A concurrent copy holds a share lock on the source file
// through commit, so the subsequent lookup sees its reference even if removal waited.
async function removeFileReferences(db: Db, planId: string, ids: string[]) {
  const removed = await db.transaction(async tx => {
    // Serialize the use check with saves, including their checkpoint inserts.
    const plan = await lockPlan(tx, planId);
    const used = new Set(plan.doc.floors.map(f => f.fileId));
    return tx.delete(layoutPlanFiles).where(and(
      eq(layoutPlanFiles.planId, planId),
      inArray(layoutPlanFiles.id, ids.filter(id => !used.has(id))),
      sql`not exists (select 1 from layout.plan_revisions r where r.plan_id = ${layoutPlanFiles.planId}
        and r.doc->'floors' @> jsonb_build_array(jsonb_build_object('fileId', ${layoutPlanFiles.id}::text)))`,
    )).returning({ key: layoutPlanFiles.storageKey });
  });
  if (!removed.length) return;
  const keys = [...new Set(removed.map(f => f.key))];
  const remaining = await db.select({ key: layoutPlanFiles.storageKey }).from(layoutPlanFiles)
    .where(inArray(layoutPlanFiles.storageKey, keys));
  const keep = new Set(remaining.map(f => f.key));
  for (const key of keys) if (!keep.has(key)) await getStorage().delete(key).catch(() => undefined);
}

export class StaleSaveError extends HttpError {
  constructor(public current: { version: number; updatedAt: string; updatedByName: string | null }) {
    super(409, `${current.updatedByName ?? 'Someone else'} saved this plan since you opened it.`, 'stale');
  }
}

/**
 * Saves the whole drawing. `expectedVersion` is the version the editor started from: if someone saved since, nothing
 * is written and the caller gets 409 with who saved (LAY-43, two people never overwrite each other).
 */
export async function savePlan(db: Db, p: Principal, id: string, expectedVersion: number, rawDoc: unknown, openingVersion?: number) {
  const doc = checkedDoc(rawDoc);
  return db.transaction(async tx => {
    const plan = await lockPlan(tx, id);
    checkVersion(plan, expectedVersion);
    requireEditable(plan);
    const fileIds = [...new Set(doc.floors.map(f => f.fileId))];
    if (fileIds.length) {
      const ready = await tx.select({ id: layoutPlanFiles.id }).from(layoutPlanFiles)
        .where(and(eq(layoutPlanFiles.planId, id), eq(layoutPlanFiles.status, 'ready'), inArray(layoutPlanFiles.id, fileIds))).for('share');
      if (ready.length !== fileIds.length) throw badRequest('A floor points at a plan PDF that is not in this plan.', 'unknown_file');
    }
    await validatePlanPhotos(tx, p, plan, doc);
    await validatePlanEquipment(tx, p, plan, doc, false);
    await validateMediaBoxes(tx, plan.coreProjectId, doc, p, plan.doc);
    // One recovery point per editing session, rather than a copy on every drag.
    if (openingVersion === undefined || openingVersion === expectedVersion || plan.updatedById !== p.userId) {
      await checkpoint(tx, plan);
    }
    const [saved] = await tx.update(layoutPlans).set({
      doc, version: plan.version + 1, floorCount: doc.floors.length, deviceCount: doc.devices.length,
      updatedById: p.userId, updatedByName: p.name, updatedAt: new Date(),
    }).where(eq(layoutPlans.id, id)).returning();
    await auditPlanPhotos(tx, p, plan, doc);
    return { version: saved!.version, updatedAt: iso(saved!.updatedAt), updatedByName: saved!.updatedByName };
  });
}

export async function renamePlan(db: Db, p: Principal, id: string, name: string, expected?: { version: number; name: string }) {
  // Browser renames historically leave the drawing version unchanged. Check both
  // fields in the same update so an agent cannot overwrite a newer browser rename.
  const [row] = await db.update(layoutPlans).set({
    name: name.trim(), updatedById: p.userId, updatedByName: p.name, updatedAt: new Date(),
    ...(expected && { version: sql`${layoutPlans.version} + 1` }),
  }).where(and(eq(layoutPlans.id, id), isNull(layoutPlans.deletedAt),
    eq(layoutPlans.issued, false), expected && eq(layoutPlans.version, expected.version), expected && eq(layoutPlans.name, expected.name))).returning();
  if (!row) {
    const now = await livePlan(db, id);
    requireEditable(now);
    throw new StaleSaveError({ version: now.version, updatedAt: iso(now.updatedAt), updatedByName: now.updatedByName });
  }
  return summary(row);
}

/** Correct a filing error without copying files or rewriting the drawing or its title block. */
export async function movePlan(db: Db, p: Principal, input: {
  planId: string; expectedVersion: number; expectedCoreProjectId: string; coreProjectId: string;
}) {
  if (!p.isAdmin) throw forbidden();
  const { planId, expectedVersion, expectedCoreProjectId, coreProjectId } = input;
  if (expectedCoreProjectId === coreProjectId) throw badRequest('Choose a different job.');
  const [job] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, coreProjectId)).for('key share');
  if (!job) throw notFound('Destination job not found.');
  const source = await lockPlan(db, planId);
  requireEditable(source);
  const copies = await db.select({ id: layoutPlans.id }).from(layoutPlans)
    .where(and(eq(layoutPlans.seriesId, planId), isNull(layoutPlans.deletedAt))).limit(1);
  if (source.seriesId || copies.length) throw conflict('A version set belongs to one job. Move only a standalone plan.');
  if (source.doc.devices.some(d => d.equipment?.length || d.photoIds?.length || d.mediaBoxId)) {
    throw conflict('Remove project equipment, photo and box links before moving this plan.');
  }
  await validateMediaBoxes(db, coreProjectId, source.doc, p);
  const [moved] = await db.update(layoutPlans).set({
    coreProjectId, folder: '', version: sql`${layoutPlans.version} + 1`,
    updatedById: p.userId, updatedByName: p.name, updatedAt: new Date(),
  }).where(and(eq(layoutPlans.id, planId), isNull(layoutPlans.deletedAt),
    eq(layoutPlans.coreProjectId, expectedCoreProjectId), eq(layoutPlans.version, expectedVersion))).returning();
  if (!moved) {
    await livePlan(db, planId);
    throw conflict('The plan or its job changed. Check the current plan before moving it.');
  }
  return summary(moved);
}

/** Deleting hides the plan (kept for a later restore by an admin); its PDFs stay in storage. */
export async function deletePlan(db: Db, req: Request, id: string, expected?: ExpectedPlan) {
  return db.transaction(async tx => {
    const plan = await lockPlan(tx, id, expected);
    const before = { id: plan.id, name: plan.name, coreProjectId: plan.coreProjectId, version: plan.version };
    await tx.update(layoutPlans).set({ deletedAt: new Date() }).where(eq(layoutPlans.id, id));
    await audit(tx, req, { module: 'layout', action: 'layout.plan_deleted', entity: 'layout_plan', entityId: id, before });
    return { ...before, deleted: true };
  });
}

// ---------- Plan PDFs ----------

function storageKeyFor(planId: string, name: string) {
  const safe = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(-80) || 'plan.pdf';
  return `layout/${planId}/${randomToken(12)}/${safe}`;
}

/**
 * Step 1 of a PDF upload: records the file as 'uploading' and says how to send the bytes: through the server (up to
 * 4 MB, Vercel's request limit), or straight to private Blob with a token for this one file, its size and 30 minutes
 * (LAY-03: big scans never pass through the server).
 */
export async function planUpload(db: Db, p: Principal, planId: string, input: { name: string; size: number; contentType: string; pageCount: number }): Promise<LayoutUploadPlan> {
  const plan = await livePlan(db, planId);
  requireEditable(plan);
  const name = input.name.trim().slice(0, 200);
  if (!name) throw badRequest('The file needs a name.');
  if (input.contentType !== 'application/pdf' && !/\.pdf$/i.test(name)) throw badRequest('Plans must be PDF files.', 'not_pdf');
  if (input.size < 1) throw badRequest('The file is empty.', 'empty');
  if (input.size > LAYOUT_MAX_FILE_BYTES) throw new HttpError(413, 'Plan PDFs can be up to 200 MB.', 'too_large');
  const storage = getStorage();
  const direct = input.size > LAYOUT_SERVER_UPLOAD_BYTES && !!storage.grantUpload;
  if (input.size > LAYOUT_SERVER_UPLOAD_BYTES && !direct && storage.kind === 'blob') throw new HttpError(413, 'Files over 4 MB need direct uploads.', 'too_large');
  const key = storageKeyFor(plan.id, name);
  const [row] = await db.insert(layoutPlanFiles).values({
    planId: plan.id, name, contentType: 'application/pdf', size: input.size, pageCount: input.pageCount, storageKey: key, status: 'uploading',
    uploadedById: p.userId, uploadedByName: p.name,
  }).returning();
  const id = row!.id;
  if (direct) {
    const clientToken = await storage.grantUpload!(key, { maxBytes: input.size, validForMs: UPLOAD_WINDOW_MS });
    return { id, mode: 'direct', pathname: key, clientToken, completeUrl: `/api/layout/plans/${plan.id}/files/${id}/complete` };
  }
  return { id, mode: 'server', url: `/api/layout/plans/${plan.id}/files/${id}/content` };
}

async function pendingUpload(db: Db, p: Principal, planId: string, fileId: string) {
  requireEditable(await livePlan(db, planId));
  const [f] = await db.select().from(layoutPlanFiles).where(and(eq(layoutPlanFiles.id, fileId), eq(layoutPlanFiles.planId, planId),
    eq(layoutPlanFiles.status, 'uploading'), eq(layoutPlanFiles.uploadedById, p.userId), sql`${layoutPlanFiles.createdAt} > now() - interval '1 day'`));
  if (!f) throw notFound('That upload is not waiting any more. Please try again.');
  return f;
}

/** Step 2, small PDFs: the bytes come through the server. */
export async function receiveUpload(db: Db, p: Principal, planId: string, fileId: string, data: Buffer): Promise<PlanFileInfo> {
  const f = await pendingUpload(db, p, planId, fileId);
  if (!data.length) throw badRequest('The file is empty.', 'empty');
  const storage = getStorage();
  if (storage.kind === 'blob' && data.length > LAYOUT_SERVER_UPLOAD_BYTES) throw new HttpError(413, 'Request too large.', 'too_large');
  if (data.length !== f.size) throw badRequest('The file that arrived is not the size that was announced. Please try again.');
  if (data.subarray(0, 1024).indexOf('%PDF-') < 0) throw badRequest('That file is not a PDF.', 'not_pdf');
  await storage.put(f.storageKey, data, 'application/pdf');
  const [row] = await db.update(layoutPlanFiles).set({ status: 'ready' }).where(eq(layoutPlanFiles.id, f.id)).returning();
  return fileInfo(row!);
}

/** Step 2, big PDFs: the browser has sent them to Blob; the server checks the object is there before using it. */
export async function completeUpload(db: Db, p: Principal, planId: string, fileId: string): Promise<PlanFileInfo> {
  const f = await pendingUpload(db, p, planId, fileId);
  const storage = getStorage();
  const size = await storedSize(storage, f.storageKey);
  if (size === null) throw badRequest('The file has not arrived yet. Please try again.', 'not_received');
  if (size > LAYOUT_MAX_FILE_BYTES || size > f.size) {
    await storage.delete(f.storageKey).catch(() => undefined);
    await db.delete(layoutPlanFiles).where(eq(layoutPlanFiles.id, f.id));
    throw new HttpError(413, 'The file is bigger than was announced.', 'too_large');
  }
  const [row] = await db.update(layoutPlanFiles).set({ status: 'ready', size }).where(eq(layoutPlanFiles.id, f.id)).returning();
  return fileInfo(row!);
}

/** Gives up an upload, or removes a PDF that no floor of the saved plan uses. */
export async function deleteFile(db: Db, p: Principal, planId: string, fileId: string) {
  const plan = await livePlan(db, planId);
  requireEditable(plan);
  const [f] = await db.select().from(layoutPlanFiles).where(and(eq(layoutPlanFiles.id, fileId), eq(layoutPlanFiles.planId, planId)));
  if (!f) return;
  if (f.status === 'ready' && plan.doc.floors.some((fl) => fl.fileId === f.id)) throw badRequest('Remove the floors that use this PDF first.', 'in_use');
  if (f.status === 'uploading' && f.uploadedById !== p.userId) throw badRequest('Someone else is uploading this file.');
  await removeFileReferences(db, planId, [f.id]);
}

/**
 * Sends a plan PDF after the route has checked access: small files through the server; bigger ones (Blob only) as a
 * redirect to a signed URL that expires in 5 minutes. Never a permanent public URL.
 */
export async function sendFile(db: Db, res: Response, planId: string, fileId: string) {
  await livePlan(db, planId);
  const [f] = await db.select().from(layoutPlanFiles)
    .where(and(eq(layoutPlanFiles.id, fileId), eq(layoutPlanFiles.planId, planId), eq(layoutPlanFiles.status, 'ready')));
  if (!f) throw notFound('That plan PDF was not found.');
  const storage: FileStorage = getStorage();
  res.setHeader('Cache-Control', 'private, no-store');
  if (storage.signedReadUrl && f.size > LAYOUT_SERVER_UPLOAD_BYTES) return void res.redirect(302, await storage.signedReadUrl(f.storageKey, 5 * 60 * 1000));
  const data = await storage.get(f.storageKey);
  if (!data) throw notFound('The plan PDF is missing from storage.');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', String(data.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `inline; filename="${f.name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.end(data);
}
