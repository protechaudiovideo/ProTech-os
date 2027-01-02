import './research-status';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Request } from 'express';
import type { DesignReview, LayoutSnapshot } from '@shared/engineering-design';
import type { EngineeringReview, ReviewResult } from '@shared/engineering';
import type { QuoteContent } from '@shared/proposals/schemas';
import type { RackDoc, Totals } from '@shared/rackbuilder-rules';
import { layoutPlans } from '@shared/schema/layout';
import { projectRacks, projects, rackVersions } from '@shared/schema/rackbuilder';
import { atLeast } from '@shared/modules';
import { hasScope } from '../access/middleware';
import { loadPrincipal, type Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { canRead } from '../crm/hub';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { addTest } from './bench-sync';
import { designChecks } from './design-checks';
import { designGate, holdCategory, quoteContext } from './design-holds';
import { latestMap } from './network-map';
import { addObservations } from './observations';
import { wireRuns } from './wire-routes';
import { routeEquipment, routeSteps, routeTitle } from './route-measurements';
import { lockProtection } from './protection';
import { visibility } from './reviews';

const editor = (p: Principal) => atLeast(p.access.proposals ?? 'none', 'edit') && hasScope(p, 'proposals', 'edit');
const id = z.string().regex(/^[A-Za-z0-9_:.-]{1,120}$/);
const count = (value: number, label: string) => value + ' ' + label + (value === 1 ? '' : 's');

async function drawings(db: Db, p: Principal, job: string | null) {
  const access = (module: string) => canRead(p, 'crm') && canRead(p, module);
  const out: Pick<DesignReview, 'layouts' | 'racks' | 'layoutUrl' | 'rackUrl'> = {
    layouts: access('layout') ? [] : null,
    racks: access('rackbuilder') ? [] : null,
  };
  const sizes = new Set<number>();
  if (job && out.layouts) {
    out.layoutUrl = '/layout/jobs/' + job;
    const plans = await db
      .select({ id: layoutPlans.id, name: layoutPlans.name, version: layoutPlans.version, doc: layoutPlans.doc })
      .from(layoutPlans)
      .where(and(eq(layoutPlans.coreProjectId, job), isNull(layoutPlans.deletedAt), eq(layoutPlans.status, 'current')))
      .orderBy(layoutPlans.id);
    for (const { id, name, version, doc } of plans) {
      const questions: string[] = [];
      if (doc.homeSqft) sizes.add(doc.homeSqft);
      if (!doc.floors.length) questions.push('Add the floor sheets.');
      if (!doc.devices.length) questions.push('Mock up equipment locations before presenting.');
      if (doc.devices.some((d) => d.flagged)) questions.push('Review the flagged device locations.');
      if (doc.floors.some((f) => !(Number(f.ptsPerFt) > 0)))
        questions.push('Confirm scale before relying on distances.');
      out.layouts.push({
        label: name + ' · v' + version,
        url: '/layout/plans/' + id,
        plan: doc.floors.length ? { id, jobId: job, version } : undefined,
        summary: [
          count(doc.floors.length, 'floor'),
          count(doc.devices.length, 'device'),
          count(doc.cables.length, 'route'),
        ].join(' · '),
        questions,
      });
    }
  }
  if (job && out.racks) {
    out.rackUrl = '/rack-builder/jobs/' + job;
    const racks = await db
      .select({
        id: projectRacks.id,
        version: projectRacks.currentVersion,
        approved: projectRacks.approvedVersion,
        doc: rackVersions.doc,
        totals: rackVersions.totals,
        findings: rackVersions.findings,
        draft: rackVersions.unverifiedDraft,
      })
      .from(projects)
      .innerJoin(projectRacks, eq(projects.id, projectRacks.projectId))
      .innerJoin(
        rackVersions,
        and(eq(rackVersions.rackId, projectRacks.id), eq(rackVersions.version, projectRacks.currentVersion)),
      )
      .where(and(eq(projects.coreProjectId, job), eq(projects.archived, false)))
      .orderBy(projectRacks.id);
    for (const r of racks) {
      const doc = r.doc as RackDoc,
        totals = r.totals as Partial<Totals>;
      if (!doc?.rack || doc.isSample) continue;
      const questions: string[] = [];
      if (!doc.devices?.length) questions.push('Place the equipment before checking available space.');
      if (r.draft || (Array.isArray(r.findings) && r.findings.length))
        questions.push('Review fit, ventilation and weight in Rack Builder.');
      if (totals?.ruFree == null || totals.unknown?.ru) questions.push('Confirm missing rack heights.');
      else if (totals.ruFree < doc.rack.heightU * 0.2) questions.push('Less than 20% of this rack is free.');
      if (totals?.watts == null || totals.unknown?.watts)
        questions.push('Verify missing power ratings before sizing backup power.');
      out.racks.push({
        label: doc.rack.name + ' · v' + r.version,
        url: '/rack-builder/racks/' + r.id,
        summary:
          (r.approved === r.version ? 'Locked' : 'Draft') +
          ' · ' +
          (totals?.ruUsed ?? '?') +
          '/' +
          doc.rack.heightU +
          'U · ' +
          (totals?.watts ?? '?') +
          ' W known',
        questions,
      });
    }
  }
  return { out, planArea: sizes.size === 1 ? [...sizes][0] : undefined };
}

type Source = {
  content: string | null;
  acceptedChange: number;
  revision: number;
  status: string;
  source: string;
  job: string | null;
  review: DesignReview['review'] | null;
};
async function source(db: Db, p: Principal, quoteId: string) {
  // Never link plans by a household, address or name. Every available reference
  // must agree on one job belonging to the proposal's customer.
  const {
    rows: [q],
  } = await db.execute<Source>(sql`
    select case when q.status='accepted' and s.change_order_revision>0 then
      case when h.core_project_id=s.core_project_id and core.engineering_quote_content(q.id)=s.contract_quote::jsonb then s.contract_quote end
      else q.content end as content,q.rev::float8 as revision,q.status,q.source,
      case when q.status='accepted' then coalesce(s.change_order_revision,0)::int else 0 end as "acceptedChange",
      (select j.id from core.projects j where j.id=coalesce(h.core_project_id,s.core_project_id,o.core_project_id)
        and j.customer_id=c.customer_id and (o.core_project_id is null or o.core_project_id=j.id)
        and (s.core_project_id is null or s.core_project_id=j.id)) job,
      case when r.id is null then 'unreviewed'
        when r.design_basis is distinct from core.engineering_design_basis(q.id)
          or r.checked_at<now()-interval '30 days' then 'stale'
        when r.status='researching' and r.next_check<now() then 'failed'
        when r.status='completed' and coalesce(jsonb_array_length(r.result->'findings'),0)=0 then 'incomplete'
        else r.status end review
    from proposals.quotes q
      join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id and o.deleted_at is null
      join proposals.clients c on c.id=o.client_id and c.tenant_id=q.tenant_id
      left join proposals.projects s on s.quote_id=q.id and s.opportunity_id=o.id and s.client_id=c.id and s.tenant_id=q.tenant_id
      left join proposals.job_handoffs h on h.project_id=s.id and h.quote_id=q.id and h.tenant_id=q.tenant_id
      left join core.engineering_reviews r on r.quote_id=q.id and r.tenant_id=q.tenant_id and r.visibility=${visibility(p)}
    where q.id=${quoteId} and q.tenant_id=${PROTECH_TENANT}`);
  if (!q) throw notFound('Proposal not found.');
  if (!q.content) throw conflict('Verify the approved project changes before reviewing this design.');
  return { ...q, content: q.content };
}

export async function designReview(
  db: Db,
  p: Principal,
  quoteId: string,
  view?: EngineeringReview,
): Promise<DesignReview> {
  if (!editor(p)) throw forbidden();
  const q = await source(db, p, quoteId);
  if (view && (q.revision !== view.context.quoteRevision || q.acceptedChange !== (view.context.acceptedChange ?? 0)))
    throw conflict('Refresh the changed proposal before reviewing the design.');
  const [{ out, planArea }, map, gate, tasks] = await Promise.all([
    drawings(db, p, q.job),
    latestMap(db, quoteId, q.revision),
    designGate(db, quoteId),
    db.execute<{
      id: string;
      lines: string[];
      route: boolean;
      critical: boolean;
      measured: boolean;
      stale: boolean;
      pending: boolean;
      name: string | null;
    }>(sql`
      select t.id, array(select e->>'id' from jsonb_array_elements(t.equipment) e) as lines,
        t.critical,t.finding_id like 'route:%' as route,t.outcome='passed' and t.resolution_basis=t.basis as measured,
        t.basis<>core.bench_basis(t.quote_id,t.equipment) as stale, p.id is not null as pending,u.name
        from core.engineering_tests t left join core.users u on u.id=t.assignee
        left join core.engineering_pending_tests p on p.id=t.id and p.quote_id=t.quote_id
        where t.quote_id=${quoteId} and (t.critical or t.finding_id like 'route:%') order by t.updated_at desc,t.id`),
  ]);
  const content: QuoteContent = JSON.parse(q.content);
  const checks = designChecks(content, map, planArea);
  const stage =
    q.source === 'dtools' || q.status === 'declined' ? 'history' : q.status === 'accepted' ? 'accepted' : 'proposal';
  if (stage !== 'proposal') checks.fees = [];
  // The signed-in review already includes these cautions. For the tool, use
  // only exact, same-room matches on the caller's saved proposal equipment.
  let equipmentLessons: string[] | undefined;
  if (!view) {
    const result: ReviewResult = { requirements: [], findings: [], warnings: [] };
    await addObservations(db, quoteContext(content, quoteId), result);
    equipmentLessons = result.findings.map((f) =>
      [result.requirements.find((r) => r.id === f.requirementId)?.room, f.title, f.detail, f.nextStep]
        .filter(Boolean)
        .join(' · '),
    );
  }
  for (const room of checks.systems)
    for (const route of room.routes) {
      const task = tasks.rows.find((t) => t.route && !t.stale && t.lines[0] === route.lineId);
      if (task) route.task = { id: task.id, critical: task.critical, status: task.measured ? 'measured' : 'open', assignedTo: task.name };
    }
  if (out.racks?.length && !checks.sizing.some((s) => s.name === 'Rack Builder')) {
    checks.sizing.push({
      name: 'Rack Builder',
      summary: 'Review each saved elevation.',
      questions: ['Check power, available space and battery runtime.'],
    });
  }
  const pendingTests = tasks.rows
    .filter((t) => t.pending)
    .map((t) => ({
      id: t.id,
      lineIds: t.lines,
      assignedTo: t.name,
      nextStep: t.stale
        ? 'Verify the redesign and create a new test for the changed equipment.'
        : t.route
          ? 'Record the measured runs, wire type and installation notes.'
          : 'Record the actual result of each step in Equipment tests.',
    }));
  return {
    quoteId,
    quoteRevision: q.revision,
    stage,
    acceptedChange: q.acceptedChange || undefined,
    editable: q.status === 'open' && q.source !== 'dtools',
    ...checks,
    ...out,
    pendingTests,
    review: view?.stale ? 'stale' : (q.review ?? 'unreviewed'),
    hold: holdCategory(gate),
    holdDetails: gate.details,
    equipmentLessons,
  };
}

// Opening the full Layout editor also sweeps old unused uploads. This view
// stays read-only and excludes addresses, private notes and file metadata.
export async function previewPlan(
  db: Db,
  p: Principal,
  quoteId: string,
  planId: string,
  version: number,
): Promise<LayoutSnapshot> {
  if (!editor(p) || !canRead(p, 'layout') || !canRead(p, 'crm')) throw forbidden();
  const { job } = await source(db, p, quoteId);
  if (!job) throw notFound('Drawing not found.');
  const [plan] = await db
    .select({ doc: layoutPlans.doc })
    .from(layoutPlans)
    .where(
      and(
        eq(layoutPlans.id, planId),
        eq(layoutPlans.version, version),
        eq(layoutPlans.coreProjectId, job),
        isNull(layoutPlans.deletedAt), eq(layoutPlans.status, 'current'),
      ),
    );
  if (!plan) throw notFound('Refresh Engineering to check the current drawing.');
  const { floors, devices, cables, iconScale } = plan.doc;
  return {
    id: planId,
    jobId: job,
    version,
    doc: {
      floors,
      iconScale,
      devices: devices.map(({ id, type, floorId, x, y, size, rot, flagged, stretchX, stretchY }) => ({
        id,
        type,
        floorId,
        x,
        y,
        size,
        rot,
        stretchX,
        stretchY,
        flagged,
      })),
      cables: cables.map(({ id, floorId, points, color }) => ({ id, floorId, points, color })),
    },
  };
}

export const measureInput = z.strictObject({ quoteRevision: z.int().min(0), lineId: id });
export async function measureRoute(
  db: Db,
  p: Principal,
  req: Request,
  quoteId: string,
  input: z.infer<typeof measureInput>,
) {
  if (!editor(p)) throw forbidden();
  return db.transaction(async (tx) => {
    await lockProtection(tx, quoteId);
    const actor = await loadPrincipal(tx, p.userId);
    if (!actor || !editor(actor)) throw forbidden();
    const q = await source(tx, p, quoteId);
    if (q.status !== 'open' || q.source === 'dtools' || q.revision !== input.quoteRevision)
      throw conflict('Refresh the editable proposal before assigning measurements.');
    const content: QuoteContent = JSON.parse(q.content);
    const room = designChecks(content).systems.find((s) => s.routes.some((r) => r.lineId === input.lineId));
    if (!room) throw badRequest('Choose a selected wire route on this proposal.');
    const run = wireRuns(content).find(r => r.endpoint.id === input.lineId);
    const items = routeEquipment(quoteContext(content, quoteId), input.lineId, run?.cableIds);
    const findingId = 'route:' + input.lineId;
    const existing = await tx.execute<{
      id: string;
    }>(sql`select id from core.engineering_tests where quote_id=${quoteId}
      and finding_id like 'route:%' and equipment->0->>'id'=${input.lineId} and basis=core.bench_basis(quote_id,equipment)`);
    if (existing.rows.length) return { id: existing.rows[0].id, created: false };
    const created = await addTest(
      tx,
      { quoteId, quoteRevision: q.revision },
      p.userId,
      true,
      routeTitle(room.room, items[0].name),
      items,
      routeSteps,
      findingId,
    );
    if (!created) throw conflict('Review the existing measurement task.');
    await audit(tx, req, {
      module: 'proposals',
      action: 'engineering.route.create',
      entity: 'bench',
      entityId: created.id,
      after: { quoteId, lineId: input.lineId },
    });
    return { id: created.id, created: true };
  });
}

registerTool({
  module: 'proposals',
  access: 'read',
  name: 'proposals_design_review',
  permitted: editor,
  strictInput: true,
  description:
    'Inspect the saved design before presenting. Returns review status, holds, room equipment and labor gaps, Rack Builder sizing with Strong 2U shelf recommendations for unsupported standard Sonos Amps, matching equipment cautions without source customer details, assigned route measurements (critical before presentation, others before wire purchase), calculator estimates, private design fee suggestions and linked drawings when CRM and layout or rack access permit. Unreviewed and empty results never certify the design. Check test purchase holds separately with proposals_test_purchases. Only the signed-in Engineering owner can review supplier delivery receipts. Never infer delivery or retry an uncertain inquiry. No paid research, approval, edits or delivery. Requires Proposals edit and proposals:write.',
  input: { quoteId: id },
  handler: ({ quoteId }, { db, principal }) => designReview(db, principal, quoteId),
});
registerTool({
  module: 'proposals',
  access: 'write',
  name: 'proposals_measure_route',
  permitted: editor,
  strictInput: true,
  description:
    'Design saves automatically assign required cable measurements. On explicit request assign an additional selected route to the caller as a critical presentation hold. Existing assignments and their deadlines are preserved. Use quoteRevision and lineId from proposals_design_review. Duplicate requests reuse the task. Reassignment and proof require a signed-in person in Equipment tests. No purchase, proposal edit or send.',
  input: { quoteId: id, ...measureInput.shape },
  handler: ({ quoteId, ...input }, { db, principal, req }) => measureRoute(db, principal, req, quoteId, input),
});
