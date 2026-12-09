// Pipeline (plan §3): each lead sits at one lifecycle stage, with follow-up reminders (due date,
// assignee, done). Stage and status changes are written to the customer's timeline.
import { Router } from 'express';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { customers, followUps, LEAD_STAGES, leads, users } from '@shared/schema';
import type { Db } from '../db';
import { badRequest, notFound, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { notify } from '../platform/notifications';
import { addTimeline } from './timeline';
import { customerInput } from './routes';

export const STAGE_LABELS: Record<(typeof LEAD_STAGES)[number], string> = {
  lead: 'Lead',
  discovery_call: 'Discovery call',
  design_agreement: 'Design agreement',
  site_consultation: 'On-site consultation',
  design_services: 'Design services',
  proposal: 'Proposal',
  signature: 'Signature',
  project: 'Project',
  materials: 'Materials',
  scheduling: 'Scheduling',
  closeout: 'Closeout and service',
};

const stage = z.enum(LEAD_STAGES);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

const leadCreate = z
  .object({
    customerId: z.string().uuid().optional(),
    newCustomer: customerInput.pick({ displayName: true, kind: true, email: true, phone: true }).optional(),
    propertyId: z.string().uuid().optional().nullable(),
    title: z.string().trim().min(1).max(200),
    stage: stage.default('lead'),
    source: z.string().trim().max(40).optional().nullable(),
    ownerUserId: z.string().uuid().optional().nullable(),
    estimatedValueCents: z.number().int().min(0).max(1e11).optional().nullable(),
    notes: z.string().trim().max(5000).optional().nullable(),
    followUp: z.object({ dueOn: day, assigneeUserId: z.string().uuid().optional().nullable(), note: z.string().trim().max(500).optional().nullable() }).optional(),
  })
  .refine((v) => Boolean(v.customerId) !== Boolean(v.newCustomer), 'Pick an existing customer or enter a new one.');

export function pipelineRoutes(db: Db) {
  const r = Router();
  const view = requireModule('crm', 'view');
  const edit = requireModule('crm', 'edit');

  r.get('/stages', view, (_req, res) => {
    res.json(LEAD_STAGES.map((s) => ({ key: s, label: STAGE_LABELS[s], optional: s === 'design_agreement' || s === 'design_services' })));
  });

  r.get('/leads', view, async (req, res) => {
    const q = z.object({ status: z.enum(['open', 'won', 'lost', 'all']).default('open'), owner: z.enum(['me', 'all']).default('all') }).parse(req.query);
    const p = currentPrincipal(req);
    const conds = [];
    if (q.status !== 'all') conds.push(eq(leads.status, q.status));
    if (q.owner === 'me') conds.push(eq(leads.ownerUserId, p.userId));
    const rows = await db
      .select({
        lead: leads, customerName: customers.displayName, ownerName: users.name,
        nextFollowUp: sql<string | null>`(select min(f.due_on)::text from core.follow_ups f where f.lead_id = "leads"."id" and f.done_at is null)`,
      })
      .from(leads)
      .leftJoin(customers, eq(leads.customerId, customers.id))
      .leftJoin(users, eq(leads.ownerUserId, users.id))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(leads.stageChangedAt));
    res.json(rows.map((r) => ({ ...r.lead, customerName: r.customerName, ownerName: r.ownerName, nextFollowUp: r.nextFollowUp })));
  });

  r.post('/leads', edit, async (req, res) => {
    const body = parseBody(leadCreate, req);
    const p = currentPrincipal(req);
    const lead = await db.transaction(async (tx) => {
      let customerId = body.customerId;
      if (body.newCustomer) {
        const [c] = await tx.insert(customers).values({ ...body.newCustomer, source: 'lead', createdById: p.userId, updatedById: p.userId }).returning();
        customerId = c!.id;
      } else {
        const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId!));
        if (!c) throw badRequest('That customer does not exist.');
      }
      const [row] = await tx
        .insert(leads)
        .values({
          customerId, propertyId: body.propertyId ?? null, title: body.title, stage: body.stage, source: body.source ?? null,
          ownerUserId: body.ownerUserId ?? p.userId, estimatedValueCents: body.estimatedValueCents ?? null, notes: body.notes ?? null, createdById: p.userId,
        })
        .returning();
      if (body.followUp) {
        await tx.insert(followUps).values({ leadId: row!.id, dueOn: body.followUp.dueOn, assigneeUserId: body.followUp.assigneeUserId ?? row!.ownerUserId, note: body.followUp.note ?? null, createdById: p.userId });
      }
      return row!;
    });
    await addTimeline(db, { customerId: lead.customerId!, kind: 'lead', title: `New lead: ${lead.title} (${STAGE_LABELS[lead.stage as keyof typeof STAGE_LABELS]})`, body: lead.notes, actorUserId: p.userId });
    await audit(db, req, { module: 'crm', action: 'lead.created', entity: 'lead', entityId: lead.id, after: body });
    res.status(201).json(lead);
  });

  r.patch('/leads/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(
      z.object({
        title: z.string().trim().min(1).max(200).optional(),
        stage: stage.optional(),
        status: z.enum(['open', 'won', 'lost']).optional(),
        closedReason: z.string().trim().max(500).optional().nullable(),
        ownerUserId: z.string().uuid().optional().nullable(),
        estimatedValueCents: z.number().int().min(0).max(1e11).optional().nullable(),
        notes: z.string().trim().max(5000).optional().nullable(),
        propertyId: z.string().uuid().optional().nullable(),
      }),
      req,
    );
    const [before] = await db.select().from(leads).where(eq(leads.id, id));
    if (!before) throw notFound();
    const p = currentPrincipal(req);
    const set: Partial<typeof leads.$inferInsert> = { ...body, updatedAt: new Date() };
    if (body.stage && body.stage !== before.stage) set.stageChangedAt = new Date();
    if (body.status && body.status !== before.status) set.closedAt = body.status === 'open' ? null : new Date();
    const [after] = await db.update(leads).set(set).where(eq(leads.id, id)).returning();
    if (after!.customerId) {
      if (body.stage && body.stage !== before.stage) {
        await addTimeline(db, { customerId: after!.customerId, kind: 'lead', title: `${after!.title}: ${STAGE_LABELS[before.stage as keyof typeof STAGE_LABELS]} → ${STAGE_LABELS[body.stage]}`, actorUserId: p.userId });
      }
      if (body.status && body.status !== before.status) {
        const word = body.status === 'won' ? 'won' : body.status === 'lost' ? 'lost' : 'reopened';
        await addTimeline(db, { customerId: after!.customerId, kind: 'lead', title: `${after!.title}: ${word}`, body: body.closedReason, actorUserId: p.userId });
      }
    }
    await audit(db, req, { module: 'crm', action: 'lead.updated', entity: 'lead', entityId: id, before, after });
    res.json(after);
  });

  // ---------- Follow-ups ----------

  r.get('/follow-ups', view, async (req, res) => {
    const q = z.object({ scope: z.enum(['mine', 'all']).default('mine'), status: z.enum(['open', 'done', 'all']).default('open'), leadId: z.string().uuid().optional() }).parse(req.query);
    const p = currentPrincipal(req);
    const conds = [];
    if (q.leadId) conds.push(eq(followUps.leadId, q.leadId));
    if (q.scope === 'mine') conds.push(eq(followUps.assigneeUserId, p.userId));
    if (q.status === 'open') conds.push(isNull(followUps.doneAt));
    if (q.status === 'done') conds.push(sql`${followUps.doneAt} is not null`);
    const rows = await db
      .select({ f: followUps, leadTitle: leads.title, leadStage: leads.stage, customerId: leads.customerId, customerName: customers.displayName, assigneeName: users.name })
      .from(followUps)
      .innerJoin(leads, eq(followUps.leadId, leads.id))
      .leftJoin(customers, eq(leads.customerId, customers.id))
      .leftJoin(users, eq(followUps.assigneeUserId, users.id))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(followUps.dueOn))
      .limit(500);
    res.json(rows.map((r) => ({ ...r.f, leadTitle: r.leadTitle, leadStage: r.leadStage, customerId: r.customerId, customerName: r.customerName, assigneeName: r.assigneeName })));
  });

  r.post('/leads/:id/follow-ups', edit, async (req, res) => {
    const leadId = uuidParam.parse(req.params.id);
    const body = parseBody(z.object({ dueOn: day, assigneeUserId: z.string().uuid().optional().nullable(), note: z.string().trim().max(500).optional().nullable() }), req);
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    if (!lead) throw notFound();
    const p = currentPrincipal(req);
    const [row] = await db.insert(followUps).values({ leadId, dueOn: body.dueOn, assigneeUserId: body.assigneeUserId ?? lead.ownerUserId ?? p.userId, note: body.note ?? null, createdById: p.userId }).returning();
    await audit(db, req, { module: 'crm', action: 'follow_up.created', entity: 'follow_up', entityId: row!.id, after: body });
    res.status(201).json(row);
  });

  r.patch('/follow-ups/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(
      z.object({ done: z.boolean().optional(), dueOn: day.optional(), assigneeUserId: z.string().uuid().nullable().optional(), note: z.string().trim().max(500).nullable().optional() }),
      req,
    );
    const [before] = await db.select().from(followUps).where(eq(followUps.id, id));
    if (!before) throw notFound();
    const p = currentPrincipal(req);
    const { done, ...rest } = body;
    const set: Partial<typeof followUps.$inferInsert> = { ...rest };
    if (done !== undefined) set.doneAt = done ? (before.doneAt ?? new Date()) : null;
    const [after] = await db.update(followUps).set(set).where(eq(followUps.id, id)).returning();
    if (done && !before.doneAt) {
      const [lead] = await db.select().from(leads).where(eq(leads.id, before.leadId));
      if (lead?.customerId) await addTimeline(db, { customerId: lead.customerId, kind: 'lead', title: `Follow-up done: ${before.note ?? lead.title}`, actorUserId: p.userId });
    }
    await audit(db, req, { module: 'crm', action: 'follow_up.updated', entity: 'follow_up', entityId: id, before, after });
    res.json(after);
  });

  return r;
}

/** Daily: tells each assignee about follow-ups due today or overdue (once per person per day). */
export async function remindFollowUps(db: Db, today = new Date().toISOString().slice(0, 10)) {
  const due = await db
    .select({ assignee: followUps.assigneeUserId, n: sql<number>`count(*)::int`, overdue: sql<number>`count(*) filter (where ${followUps.dueOn} < ${today})::int` })
    .from(followUps)
    .innerJoin(leads, eq(followUps.leadId, leads.id))
    .where(and(isNull(followUps.doneAt), sql`${followUps.dueOn} <= ${today}`, eq(leads.status, 'open')))
    .groupBy(followUps.assigneeUserId);
  let sent = 0;
  for (const d of due) {
    if (!d.assignee) continue;
    sent += await notify(db, {
      userIds: [d.assignee], module: 'crm', kind: 'follow_ups_due', url: '/follow-ups', dedupeKey: `follow-ups:${today}`,
      title: `${d.n} follow-up${d.n === 1 ? '' : 's'} due`,
      body: d.overdue ? `${d.overdue} overdue.` : 'Due today.',
    });
  }
  return sent;
}
