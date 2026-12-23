// Pipeline (plan §3): each lead sits at one lifecycle stage, with follow-up reminders (due date,
// assignee, done). Stage and status changes are written to the customer's timeline.
import { Router, type Request } from 'express';
import { easternDate } from '@shared/today';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { customers, followUps, LEAD_STAGES, leads, properties, users } from '@shared/schema';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { isOperationsOwner } from '../access/owner';
import { currentPrincipal, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { notify } from '../platform/notifications';
import { addTimeline } from './timeline';
import { customerInput } from './customer-actions';
import { visibleCustomer } from './visible';
import { matchCustomer, normEmail, normPhone } from './matching';
import { readVisit } from './visits';
import { updateVisit, visitAction, visitId } from './visit-actions';
import { callAction, recordCall } from './call-actions';
import { callPageInput, listCalls } from './call-queue';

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
const day = z.iso.date();

export const leadCreate = z
  .strictObject({
    customerId: z.string().uuid().optional(),
    newCustomer: customerInput.pick({ displayName: true, kind: true, email: true, phone: true }).optional(),
    propertyId: z.string().uuid().optional().nullable(),
    title: z.string().trim().min(1).max(200),
    stage: stage.default('lead'),
    source: z.string().trim().max(40).optional().nullable(),
    ownerUserId: z.string().uuid().optional().nullable(),
    estimatedValueCents: z.number().int().min(0).max(1e11).optional().nullable()
      .describe('Known estimate for this project only. Never request a budget or infer it from other amounts.'),
    notes: z.string().trim().max(5000).optional().nullable(),
    followUp: z.object({ dueOn: day, assigneeUserId: z.string().uuid().optional().nullable(), note: z.string().trim().max(500).optional().nullable() }).optional(),
  });

// Leave private contact details, source text and notes on their access-controlled records.
// Audit entries retain the actor, identity links, dates and what changed.
function leadReceipt(row: typeof leads.$inferSelect) {
  return { customerId: row.customerId, propertyId: row.propertyId, stage: row.stage, status: row.status, ownerUserId: row.ownerUserId };
}
function reminderReceipt(row: typeof followUps.$inferSelect) {
  return { leadId: row.leadId, assigneeUserId: row.assigneeUserId, dueOn: row.dueOn, done: !!row.doneAt };
}

export async function createLead(db: Db, req: Request, body: z.infer<typeof leadCreate>) {
  if (Boolean(body.customerId) === Boolean(body.newCustomer)) throw badRequest('Pick an existing customer or enter a new one.');
  const p = currentPrincipal(req);
  return db.transaction(async tx => {
    let customerId = body.customerId;
    if (body.newCustomer) {
      // Serialize only competing claims on the same normalized contact.
      const keys = [normPhone(body.newCustomer.phone), normEmail(body.newCustomer.email)].filter(Boolean).sort();
      for (const key of keys) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`crm.contact:${key}`}, 0))`);
      const match = await matchCustomer(tx, body.newCustomer);
      if (match.status !== 'none') throw conflict('This phone or email is already on file. Pick the existing contact to keep its history.');
      const [c] = await tx.insert(customers).values({ ...body.newCustomer, source: 'lead', createdById: p.userId, updatedById: p.userId }).returning();
      customerId = c.id;
    } else {
      const [c] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.id, customerId!), visibleCustomer()));
      if (!c) throw badRequest('That customer does not exist.');
    }
    if (body.propertyId) {
      const [site] = await tx.select({ id: properties.id }).from(properties)
        .where(and(eq(properties.id, body.propertyId), eq(properties.customerId, customerId!)));
      if (!site) throw badRequest('Choose a property belonging to this contact.');
    }
    const [lead] = await tx.insert(leads).values({
      customerId, propertyId: body.propertyId ?? null, title: body.title, stage: body.stage, source: body.source ?? null,
      ownerUserId: body.ownerUserId === undefined ? p.userId : body.ownerUserId,
      estimatedValueCents: body.estimatedValueCents ?? null, notes: body.notes ?? null, createdById: p.userId,
    }).returning();
    if (body.followUp) {
      const { assigneeUserId, dueOn, note } = body.followUp;
      await tx.insert(followUps).values({ leadId: lead.id, dueOn, assigneeUserId: assigneeUserId === undefined ? lead.ownerUserId : assigneeUserId,
        note: note ?? null, createdById: p.userId });
    }
    await addTimeline(tx, { customerId: customerId!, kind: 'lead', title: `New lead: ${lead.title} (${STAGE_LABELS[body.stage]})`, body: lead.notes, actorUserId: p.userId });
    await audit(tx, req, { module: 'crm', action: 'lead.created', entity: 'lead', entityId: lead.id, after: { ...leadReceipt(lead), withFollowUp: !!body.followUp } });
    return lead;
  });
}

const leadPatch = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  stage: stage.optional(),
  status: z.enum(['open', 'won', 'lost']).optional(),
  closedReason: z.string().trim().max(500).optional().nullable(),
  ownerUserId: z.string().uuid().optional().nullable(),
  estimatedValueCents: z.number().int().min(0).max(1e11).optional().nullable(),
  notes: z.string().trim().max(5000).optional().nullable(),
  propertyId: z.string().uuid().optional().nullable(),
  clientDeclined: z.literal(true).optional(),
});

// A human may document the client's own decision after a consultation or
// proposal. Only the owner can choose to pass on an inquiry.
export function lossChoice(stage: string, owner: boolean) {
  if (owner) return 'lost' as const;
  return ['site_consultation', 'design_services', 'proposal', 'signature'].includes(stage)
    ? 'client_declined' as const : null;
}

export async function updateLead(db: Db, req: Request, id: string, input: z.infer<typeof leadPatch>) {
  const p = currentPrincipal(req);
  const { clientDeclined, ...body } = input;
  return db.transaction(async tx => {
    const [before] = await tx.select().from(leads).where(eq(leads.id, id)).for('update');
    if (!before) throw notFound();
    const closing = body.status === 'lost' && before.status !== 'lost';
    if (clientDeclined && !closing) throw badRequest('Confirm a decline only when marking a lead lost.');
    if (closing) {
      if (p.via !== 'session') throw forbidden('A signed-in person must confirm this decision.');
      const choice = lossChoice(before.stage, await isOperationsOwner(tx, p));
      if (choice !== 'lost') {
        if (choice !== 'client_declined' || !clientDeclined || before.status !== 'open'
          || (body.stage && body.stage !== before.stage)) throw forbidden('Only the owner can pass on this inquiry.');
        if (!body.closedReason) throw badRequest('Record how the client confirmed the decline.');
      }
    }
    if (body.propertyId !== undefined && body.propertyId !== before.propertyId) {
      const booked = await tx.execute(sql`select 1 from core.lead_call_outcomes
        where lead_id=${id} and outcome='booked' limit 1`);
      if (booked.rowCount) throw conflict('Confirm the project site on the booked opportunity.');
    }
    if (body.propertyId) {
      const [site] = await tx.select({ id: properties.id }).from(properties)
        .where(and(eq(properties.id, body.propertyId), eq(properties.customerId, before.customerId!)));
      if (!site) throw badRequest('Choose a property belonging to this contact.');
    }
    const updatedAt = new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1));
    const set: Partial<typeof leads.$inferInsert> = { ...body, updatedAt };
    if (body.stage && body.stage !== before.stage) set.stageChangedAt = updatedAt;
    if (body.status && body.status !== before.status) set.closedAt = body.status === 'open' ? null : updatedAt;
    const [after] = await tx.update(leads).set(set).where(eq(leads.id, id)).returning();
    if (after.customerId) {
      if (body.stage && body.stage !== before.stage) {
        await addTimeline(tx, { customerId: after.customerId, kind: 'lead', title: `${after.title}: ${STAGE_LABELS[before.stage as keyof typeof STAGE_LABELS]} → ${STAGE_LABELS[body.stage]}`, actorUserId: p.userId });
      }
      if (body.status && body.status !== before.status) {
        const word = clientDeclined ? 'client declined' : body.status === 'open' ? 'reopened' : body.status;
        await addTimeline(tx, { customerId: after.customerId, kind: 'lead', title: `${after.title}: ${word}`, body: body.closedReason, actorUserId: p.userId });
      }
    }
    await audit(tx, req, { module: 'crm', action: 'lead.updated', entity: 'lead', entityId: id,
      before: leadReceipt(before), after: { ...leadReceipt(after), clientDeclined, fields: Object.keys(body).filter(k => Reflect.get(body, k) !== undefined) } });
    return after;
  });
}

export function pipelineRoutes(db: Db) {
  const r = Router();
  const view = requireModule('crm', 'view');
  const edit = requireModule('crm', 'edit');

  r.get('/stages', view, (_req, res) => {
    res.json(LEAD_STAGES.map((s) => ({ key: s, label: STAGE_LABELS[s], optional: s === 'design_agreement' || s === 'design_services' })));
  });

  // @mcp crm_list_leads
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
    const owner = rows.length > 0 && p.via === 'session' && await isOperationsOwner(db, p);
    res.json(rows.map((r) => ({ ...r.lead, lossChoice: lossChoice(r.lead.stage, owner), customerName: r.customerName, ownerName: r.ownerName, nextFollowUp: r.nextFollowUp })));
  });

  // @mcp crm_create_lead
  r.post('/leads', edit, async (req, res) => {
    res.status(201).json(await createLead(db, req, parseBody(leadCreate, req)));
  });

  // @mcp crm_calls
  r.get('/calls', view, async (req, res) => {
    const parsed = z.strictObject(callPageInput).safeParse(req.query);
    if (!parsed.success) throw badRequest('Check the call list filters.');
    res.set('Cache-Control', 'private, no-store');
    res.json(await listCalls(db, currentPrincipal(req), parsed.data));
  });

  // @mcp crm_record_call
  r.post('/leads/:id/call', edit, async (req, res) => {
    res.json(await recordCall(db, req, uuidParam.parse(req.params.id), parseBody(callAction, req)));
  });

  // @mcp crm_visit
  r.get('/visits/:id', view, async (req, res) => {
    const { visit } = await readVisit(db, currentPrincipal(req), visitId.parse(req.params.id));
    res.set('Cache-Control', 'private, no-store').json(visit);
  });

  // @mcp crm_update_visit
  r.post('/visits/:id', edit, async (req, res) => {
    res.json(await updateVisit(db, req, visitId.parse(req.params.id), parseBody(visitAction, req)));
  });

  // @mcp crm_move_lead
  r.patch('/leads/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    res.json(await updateLead(db, req, id, parseBody(leadPatch, req)));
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
    await audit(db, req, { module: 'crm', action: 'follow_up.created', entity: 'follow_up', entityId: row!.id, after: reminderReceipt(row) });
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
    await audit(db, req, { module: 'crm', action: 'follow_up.updated', entity: 'follow_up', entityId: id,
      before: reminderReceipt(before), after: { ...reminderReceipt(after), fields: Object.keys(body) } });
    res.json(after);
  });

  return r;
}

/** Daily: tells each assignee about follow-ups due today or overdue (once per person per day). */
export async function remindFollowUps(db: Db, today = easternDate()) {
  const due = await db
    .select({ assignee: followUps.assigneeUserId, n: sql<number>`count(*)::int`, overdue: sql<number>`count(*) filter (where ${followUps.dueOn} < ${today})::int` })
    .from(followUps)
    .innerJoin(leads, eq(followUps.leadId, leads.id))
    .leftJoin(customers, eq(leads.customerId, customers.id))
    .where(and(visibleCustomer(), isNull(followUps.doneAt), sql`${followUps.dueOn} <= ${today}`, eq(leads.status, 'open')))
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
