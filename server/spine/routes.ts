// REST for the job spine (SPN-001..015), mounted at /api/jobs. Every path here has two or more segments:
// /api/jobs/<name> (one segment) is the Vercel Cron runner (server/platform/jobs.ts).
//   GET  /api/jobs/:id/summary                 customer, address, stage, per-module counts   (Customers view)
//   GET  /api/jobs/:id/equipment|time|packages|documents   the job hub tabs (each also needs its module)
//   GET  /api/jobs/links/:module/:recordId     the job a module record belongs to            (that module's view)
//   PUT  /api/jobs/links/:module/:recordId     pick or change it                              (admins, Customers manage;
//                                                                                              a calculator design's owner with edit)
//   GET  /api/jobs/link-review/items           records not linked automatically               (Customers manage)
//   POST /api/jobs/link-review/:id/resolve|dismiss, POST /api/jobs/link-review/run
import { Router, type Request } from 'express';
import { and, desc, eq, inArray, like, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { atLeast } from '@shared/modules';
import { matchReviews } from '@shared/schema';
import { sha256 } from '../lib/crypto';
import { jobLinkReviewSource, isJobLinkModule, JOB_LINK_MODULES, JOB_LINK_REVIEW_PREFIX, type JobLinkModule } from '@shared/job-links';
import { equipmentStatusLabel } from '@shared/projects/equipment-status';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal, hasScope, requireModule } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { autoLinkJobs, getJobLink, getJobRef, linkedRecords, lockMaterialsList, setJobLink } from './links';
import { getJobSummary } from './summary';
import { canReadJobSign, JOB_SIGN } from './job-sign';

type Row = Record<string, unknown>;

/** Who may pick or change a record's job: admins and Customers managers, in a signed-in session. */
export function canSetJobLinks(p: Principal) {
  return p.via === 'session' && (p.isAdmin || p.access.crm === 'manage');
}

/** Saved calculator designs (Origin, KGEAR): the person who saved one may attach it to a job (DES-004). */
const DESIGN_OWNERS: Partial<Record<JobLinkModule, SQL>> = {
  origin: sql`select user_id from origin.saved_configs where id::text = `,
  kgear: sql`select user_id from kgear.projects where id::text = `,
};

/**
 * Who may pick or change this record's job: admins and Customers managers for every module; for a calculator
 * design also its owner, signed in with that calculator's "edit" (the designer attaches the design when saving).
 */
export async function canEditRecordLink(db: Db, p: Principal, module: JobLinkModule, recordId: string) {
  if (canSetJobLinks(p)) return true;
  const owner = DESIGN_OWNERS[module];
  if (!owner || p.via !== 'session' || !atLeast(p.access[module] ?? 'none', 'edit')) return false;
  const [row] = (await db.execute(sql`${owner}${recordId}`)).rows as Row[];
  return !!row && String(row.user_id) === p.userId;
}

function moduleParam(req: Request): JobLinkModule {
  const m = String(req.params.module);
  if (!isJobLinkModule(m)) throw notFound('Unknown module.');
  return m;
}

function canReadModule(p: Principal, module: string) {
  return atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view');
}

function needModule(p: Principal, module: string) {
  if (!canReadModule(p, module)) throw forbidden();
}

async function jobOr404(db: Db, req: Request) {
  const id = uuidParam.parse(req.params.id);
  const job = await getJobRef(db, id);
  if (!job) throw notFound('No such job.');
  return job;
}

const inList = (list: string[]) => sql.join(list.map((v) => sql`${v}`), sql`, `);

export function designOwnerFilter(module: JobLinkModule, recordId: string | typeof matchReviews.sourceRef, userId: string) {
  const owner = DESIGN_OWNERS[module];
  return owner ? sql`(${owner}${recordId}) = ${userId}` : undefined;
}

export function reviewVersion(row: typeof matchReviews.$inferSelect) {
  return sha256(JSON.stringify([row.id, row.source, row.sourceRef, row.status, row.label, row.reason, row.details]));
}

const versionInput = z.string().regex(/^[0-9a-f]{64}$/).optional();

/** Lock in the same order as matching. A pending review is never authority to replace a saved link. */
async function pendingReview(db: Db, p: Principal, id: string, expectedVersion?: string, toolSource?: JobLinkModule) {
  const where = and(eq(matchReviews.id, id),
    toolSource ? eq(matchReviews.source, jobLinkReviewSource(toolSource)) : like(matchReviews.source, `${JOB_LINK_REVIEW_PREFIX}%`),
    toolSource && designOwnerFilter(toolSource, matchReviews.sourceRef, p.userId));
  const [initial] = await db.select().from(matchReviews).where(where);
  if (!initial || (toolSource && initial.status !== 'pending')) throw notFound();
  const module = initial.source.slice(JOB_LINK_REVIEW_PREFIX.length);
  if (!isJobLinkModule(module)) throw badRequest('Unknown module.');
  needModule(p, module);
  if (module === 'projects' && (await lockMaterialsList(db, initial.sourceRef))?.coreProjectId)
    throw conflict('The list is already linked. Reload the review.');
  const [row] = await db.select().from(matchReviews).where(where).for('update');
  if (!row || row.status !== 'pending' || row.source !== initial.source || row.sourceRef !== initial.sourceRef ||
      ((module === 'projects' || expectedVersion) && reviewVersion(row) !== expectedVersion))
    throw conflict('Review changed. Read the candidates again.');
  return { module, row };
}

export async function dismissReview(db: Db, req: Request, id: string, check?: { module: JobLinkModule; expectedVersion: string }) {
  const p = currentPrincipal(req);
  if (!check && !canSetJobLinks(p)) throw forbidden();
  const version = check?.expectedVersion ?? parseBody(z.object({ expectedVersion: versionInput }), req).expectedVersion;
  return db.transaction(async tx => {
    await pendingReview(tx, p, id, version, check?.module);
    await tx.update(matchReviews).set({ status: 'dismissed', outcome: 'not_a_job', resolvedById: p.userId, resolvedAt: new Date() })
      .where(eq(matchReviews.id, id));
    await audit(tx, req, { module: 'crm', action: 'job_links.dismissed', entity: 'match_review', entityId: id });
    return { ok: true };
  });
}

async function saveLink(db: Db, req: Request, module: JobLinkModule, recordId: string, jobId: string | null, expected?: string | null) {
  const change = await setJobLink(db, module, recordId, jobId, currentPrincipal(req).userId, expected);
  await audit(db, req, { module: 'crm', action: 'job_links.set', entity: `${module}_record`, entityId: recordId, before: change.before, after: change.after });
}

export function spineRoutes(db: Db) {
  const r = Router();
  const crmView = requireModule('crm', 'view');
  const crmManage = requireModule('crm', 'manage');

  // ---------- Link review (before /links/:module/:recordId) ----------

  // @mcp crm_link_reviews
  r.get('/link-review/items', crmManage, async (req, res) => {
    const p = currentPrincipal(req);
    if (!canSetJobLinks(p)) throw forbidden();
    const modules = JOB_LINK_MODULES.filter(m => canReadModule(p, m));
    const sources = inArray(matchReviews.source, modules.map(jobLinkReviewSource));
    const status = z.enum(['pending', 'resolved', 'dismissed', 'all']).default('pending').parse(req.query.status || undefined);
    const rows = await db.select().from(matchReviews)
      .where(and(sources, status === 'all' ? undefined : eq(matchReviews.status, status)))
      .orderBy(desc(matchReviews.createdAt)).limit(500);
    const candidateIds = [...new Set(rows.flatMap((r) => ((r.details as { candidateIds?: string[] } | null)?.candidateIds ?? [])))];
    const jobs = candidateIds.length
      ? ((await db.execute(sql`select p.id, p.name, p.number, c.display_name as customer_name from core.projects p left join core.customers c on c.id = p.customer_id where p.id in (${inList(candidateIds)})`)).rows as Row[])
      : [];
    const [counts] = (await db.execute(sql`select count(*) filter (where status = 'pending')::int as pending, count(*) filter (where status = 'resolved')::int as resolved,
      count(*) filter (where status = 'dismissed')::int as dismissed from core.match_reviews where ${sources}`)).rows as Row[];
    res.json({
      items: rows.map((r) => ({ ...r, module: r.source.slice(JOB_LINK_REVIEW_PREFIX.length), version: reviewVersion(r) })),
      jobs: jobs.map((j) => ({ id: j.id, name: j.name, number: j.number, customerName: j.customer_name })),
      counts, canRun: modules.length > 0,
    });
  });

  r.post('/link-review/run', crmManage, async (req, res) => {
    const p = currentPrincipal(req);
    const modules = JOB_LINK_MODULES.filter(m => canReadModule(p, m));
    if (!canSetJobLinks(p) || !modules.length) throw forbidden();
    const counts = await autoLinkJobs(db, modules);
    await audit(db, req, { module: 'crm', action: 'job_links.auto_link', after: counts });
    res.json(counts);
  });

  // @mcp skip Choosing a job requires an authorized signed-in session.
  r.post('/link-review/:id/resolve', crmManage, async (req, res) => {
    const p = currentPrincipal(req);
    if (!canSetJobLinks(p)) throw forbidden('Only an admin or a Customers manager can link records to jobs.');
    const id = uuidParam.parse(req.params.id);
    const { coreProjectId, expectedVersion } = parseBody(z.object({ coreProjectId: z.string().uuid(), expectedVersion: versionInput }), req);
    await db.transaction(async tx => {
      const { module, row } = await pendingReview(tx, p, id, expectedVersion);
      await saveLink(tx, req, module, row.sourceRef, coreProjectId);
    });
    res.json({ ok: true });
  });

  // @mcp crm_dismiss_link_review
  r.post('/link-review/:id/dismiss', crmManage, async (req, res) => {
    res.json(await dismissReview(db, req, uuidParam.parse(req.params.id)));
  });

  // ---------- One record's job ----------

  // @mcp crm_job_link
  r.get('/links/:module/:recordId', async (req, res) => {
    const p = currentPrincipal(req);
    const module = moduleParam(req);
    needModule(p, module);
    const recordId = String(req.params.recordId);
    if (p.via === 'token') {
      needModule(p, 'crm');
      const owner = designOwnerFilter(module, recordId, p.userId);
      if (owner && !(await db.execute(sql`select 1 where ${owner}`)).rows.length) throw notFound();
    }
    const link = await getJobLink(db, module, recordId);
    res.json({ ...link, canEdit: await canEditRecordLink(db, p, module, recordId) });
  });

  // @mcp skip Setting or removing a job link requires an authorized signed-in session.
  r.put('/links/:module/:recordId', async (req, res) => {
    const p = currentPrincipal(req);
    const module = moduleParam(req);
    needModule(p, module);
    const recordId = String(req.params.recordId);
    if (!(await canEditRecordLink(db, p, module, recordId))) throw forbidden('Only an admin or a Customers manager can link records to jobs.');
    const { coreProjectId, expectedCoreProjectId } = parseBody(z.object({
      coreProjectId: z.string().uuid().nullable(), expectedCoreProjectId: z.string().uuid().nullable().optional(),
    }), req);
    const link = await db.transaction(async tx => {
      await saveLink(tx, req, module, recordId, coreProjectId, expectedCoreProjectId);
      return getJobLink(tx, module, recordId);
    });
    res.json(link);
  });

  // ---------- The job hub ----------

  r.get('/:id/summary', crmView, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const summary = await getJobSummary(db, id, undefined, currentPrincipal(req));
    if (!summary) throw notFound('No such job.');
    res.json(summary);
  });

  r.get('/:id/equipment', crmView, async (req, res) => {
    needModule(currentPrincipal(req), 'projects');
    const job = await jobOr404(db, req);
    const links = await linkedRecords(db, job.id);
    const ids = links.projects.map((x) => x.id);
    // Field-safe columns only: no cost, discount or extended cost (plan principle 6).
    const items = ids.length
      ? ((await db.execute(sql`select i.id, i.project_id, i.system, i.location, i.item_name, i.brand, i.model_part_sku, i.qty_required, i.qty_ordered,
          i.qty_from_locker, i.qty_staged, i.qty_installed, i.last_updated_status_1 as status, i.in_bin_ready, i.installed, i.pickup_location_1,
          i.estimated_arrival_date from projects.items i where i.project_id in (${inList(ids)})
          and coalesce(i.item_name, '') not like '[Add %' order by i.system nulls last, i.location nulls last, i.item_name`)).rows as Row[])
      : [];
    res.json({
      projects: links.projects,
      items: items.map((i) => ({
        id: i.id, projectId: i.project_id, system: i.system, location: i.location, itemName: i.item_name, brand: i.brand, modelPartSku: i.model_part_sku,
        qtyRequired: i.qty_required, qtyOrdered: i.qty_ordered, qtyFromLocker: i.qty_from_locker, qtyStaged: i.qty_staged, qtyInstalled: i.qty_installed,
        status: i.status, statusLabel: equipmentStatusLabel(i.status as string | null), staged: i.in_bin_ready, installed: i.installed,
        pickupLocation: i.pickup_location_1, estimatedArrival: i.estimated_arrival_date,
      })),
    });
  });

  r.get('/:id/time', crmView, async (req, res) => {
    const p = currentPrincipal(req);
    needModule(p, 'timeclock');
    const job = await jobOr404(db, req);
    const links = await linkedRecords(db, job.id);
    const ids = links.timeclock.map((x) => x.id);
    // Admins and Timeclock managers see everyone's entries; others only their own (hours only, never pay).
    const everyone = p.isAdmin || p.access.timeclock === 'manage';
    const mine = everyone ? sql`true` : sql`u.core_user_id = ${p.userId}`;
    const rows = ids.length
      ? ((await db.execute(sql`select e.id, e.project_id, e.clock_in_time, e.clock_out_time, e.break_minutes, e.location_type, e.notes,
          coalesce(nullif(u.display_name, ''), trim(u.first_name || ' ' || u.last_name)) as worker
          from timeclock.time_entries e left join timeclock.users u on u.id = e.user_id
          where e.project_id in (${inList(ids)}) and ${mine} order by e.clock_in_time desc limit 500`)).rows as Row[])
      : [];
    const entries = rows.map((e) => {
      const start = new Date(String(e.clock_in_time));
      const end = e.clock_out_time ? new Date(String(e.clock_out_time)) : null;
      const minutes = end ? Math.max(0, (end.getTime() - start.getTime()) / 60000 - Number(e.break_minutes ?? 0)) : null;
      return { id: e.id, projectId: e.project_id, worker: e.worker, clockIn: start.toISOString(), clockOut: end?.toISOString() ?? null, hours: minutes === null ? null : Math.round(minutes / 6) / 10, locationType: e.location_type, notes: e.notes };
    });
    res.json({ projects: links.timeclock, entries, everyone, totalHours: Math.round(entries.reduce((t, e) => t + (e.hours ?? 0), 0) * 10) / 10 });
  });

  r.get('/:id/packages', crmView, async (req, res) => {
    needModule(currentPrincipal(req), 'protrack');
    const job = await jobOr404(db, req);
    const links = await linkedRecords(db, job.id);
    const ids = links.projects.map((x) => x.id);
    const rows = ids.length
      ? ((await db.execute(sql`select p.id, p.tracking_number, p.carrier, p.name, p.status, p.estimated_delivery, p.actual_delivery, p.delivery_location,
          p.processed_location, p.po_number, array_agg(distinct coalesce(i.item_name, '')) as items
          from projects.package_item_links l join projects.items i on i.id = l.project_item_id join protrack.packages p on p.id = l.package_id
          where i.project_id in (${inList(ids)}) group by p.id order by p.created_at desc`)).rows as Row[])
      : [];
    res.json({
      packages: rows.map((p) => ({
        id: p.id, trackingNumber: p.tracking_number, carrier: p.carrier, name: p.name, status: p.status, estimatedDelivery: p.estimated_delivery,
        actualDelivery: p.actual_delivery, deliveryLocation: p.delivery_location, processedLocation: p.processed_location, poNumber: p.po_number,
        items: (p.items as string[]).filter(Boolean),
      })),
    });
  });

  r.get('/:id/documents', crmView, async (req, res) => {
    const p = currentPrincipal(req);
    const job = await jobOr404(db, req);
    const sign = canReadJobSign(p);
    const intake = atLeast(p.access.intake ?? 'none', 'view') && hasScope(p, 'intake', 'view');
    const [docs, intakes] = await Promise.all([
      sign && job.customerId
        ? db.execute(sql`select d.id, d.title, d.status, d.sent_at, d.completed_at, d.updated_at
            from ${JOB_SIGN} js join sign.documents d on d.id=js.doc_id
            where js.job_id=${job.id} and js.customer_id=${job.customerId} order by d.updated_at desc, d.id limit 100`)
        : null,
      intake && job.customerId
        ? db.execute(sql`select i.id, i.name, i.updated_at, s.state from intake.intakes i
          join intake.site_status s on s.id=i.id where s.job_id=${job.id}
            and (i.customer_id=${job.customerId} or i.customer_id is null) order by i.updated_at desc limit 100`)
        : null,
    ]);
    const forms = (intakes?.rows ?? []) as Row[];
    const intakeReview = forms.filter(i => i.state !== 'current').map(i => ({ id: i.id, name: i.name, updatedAt: i.updated_at, state: i.state }));
    res.json({
      ...(intakeReview.length ? { intakeReview } : {}),
      sign: sign ? ((docs?.rows ?? []) as Row[]).map((d) => ({ id: d.id, title: d.title, status: d.status, sentAt: d.sent_at, completedAt: d.completed_at, updatedAt: d.updated_at })) : null,
      intakes: intake ? forms.filter(i => i.state === 'current').map((i) => ({ id: i.id, name: i.name, updatedAt: i.updated_at })) : null,
    });
  });

  return r;
}
