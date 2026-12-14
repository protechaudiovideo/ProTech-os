// GrokBot tools for the CRM (plan §5). Read tools need crm:read, write tools crm:write, and the
// token's user needs Customers view or edit like anyone else.
import { and, asc, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import { visibleCustomer } from './visible';
import { z } from 'zod';
import { contacts, customers, followUps, LEAD_STAGES, leads, projects, properties, timelineEvents } from '@shared/schema';
import { registerTool } from '../platform/mcp';
import { addTimeline, TIMELINE_KINDS } from './timeline';
import { importBody, importTimeline } from './admin';
import { STAGE_LABELS } from './pipeline';

const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;

registerTool({
  name: 'crm_search_customers', module: 'crm', access: 'read',
  description: 'Find customers by name, email, phone, address or customer number. Returns up to 20.',
  input: { query: z.string().min(2).max(100) },
  async handler({ query }, { db }) {
    return db
      .select({ id: customers.id, name: customers.displayName, kind: customers.kind, email: customers.email, phone: customers.phone, number: customers.number, active: customers.isActive })
      .from(customers)
      .where(and(visibleCustomer(), or(ilike(customers.displayName, like(query)), ilike(customers.email, like(query)), ilike(customers.phone, like(query)), ilike(customers.number, like(query)),
        sql`exists (select 1 from core.properties p where p.customer_id = "customers"."id" and p.address1 ilike ${like(query)})`)))
      .orderBy(asc(customers.displayName))
      .limit(20);
  },
});

registerTool({
  name: 'crm_get_customer', module: 'crm', access: 'read',
  description: 'One customer with addresses, contacts, projects, open leads and the 20 latest timeline events.',
  input: { customerId: z.string().uuid() },
  async handler({ customerId }, { db }) {
    const [c] = await db.select().from(customers).where(eq(customers.id, customerId));
    if (!c) throw new Error('Customer not found.');
    const [props, people, projs, ls, tl] = await Promise.all([
      db.select().from(properties).where(eq(properties.customerId, customerId)),
      db.select().from(contacts).where(eq(contacts.customerId, customerId)),
      db.select({ id: projects.id, name: projects.name, number: projects.number, status: projects.status, stage: projects.dtoolsStage }).from(projects).where(eq(projects.customerId, customerId)),
      db.select().from(leads).where(and(eq(leads.customerId, customerId), eq(leads.status, 'open'))),
      db.select({ kind: timelineEvents.kind, title: timelineEvents.title, occurredAt: timelineEvents.occurredAt }).from(timelineEvents).where(eq(timelineEvents.customerId, customerId)).orderBy(desc(timelineEvents.occurredAt)).limit(20),
    ]);
    return { customer: c, properties: props, contacts: people, projects: projs, openLeads: ls, timeline: tl };
  },
});

registerTool({
  name: 'crm_list_leads', module: 'crm', access: 'read',
  description: `Open leads in the pipeline with stage and next follow-up. Stages: ${LEAD_STAGES.join(', ')}.`,
  input: { stage: z.enum(LEAD_STAGES).optional() },
  async handler({ stage }, { db }) {
    return db
      .select({ id: leads.id, title: leads.title, stage: leads.stage, customerId: leads.customerId, customerName: customers.displayName,
        nextFollowUp: sql<string | null>`(select min(f.due_on)::text from core.follow_ups f where f.lead_id = "leads"."id" and f.done_at is null)` })
      .from(leads).leftJoin(customers, eq(leads.customerId, customers.id))
      .where(and(eq(leads.status, 'open'), stage ? eq(leads.stage, stage) : undefined))
      .orderBy(desc(leads.stageChangedAt));
  },
});

registerTool({
  name: 'crm_create_lead', module: 'crm', access: 'write',
  description: 'Add a lead for an existing customer (find them with crm_search_customers first).',
  input: { customerId: z.string().uuid(), title: z.string().min(1).max(200), stage: z.enum(LEAD_STAGES).default('lead'), source: z.string().max(40).optional(), notes: z.string().max(5000).optional() },
  async handler(args, { db, principal }) {
    const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, args.customerId));
    if (!c) throw new Error('Customer not found.');
    const [row] = await db.insert(leads).values({ ...args, ownerUserId: principal.userId, createdById: principal.userId }).returning();
    await addTimeline(db, { customerId: args.customerId, kind: 'lead', title: `New lead: ${args.title} (${STAGE_LABELS[args.stage]})`, body: args.notes, actorUserId: principal.userId });
    return row;
  },
});

registerTool({
  name: 'crm_move_lead', module: 'crm', access: 'write',
  description: 'Move a lead to another stage, or mark it won or lost.',
  input: { leadId: z.string().uuid(), stage: z.enum(LEAD_STAGES).optional(), status: z.enum(['open', 'won', 'lost']).optional(), reason: z.string().max(500).optional() },
  async handler({ leadId, stage, status, reason }, { db, principal }) {
    const [before] = await db.select().from(leads).where(eq(leads.id, leadId));
    if (!before) throw new Error('Lead not found.');
    const [after] = await db
      .update(leads)
      .set({
        ...(stage ? { stage, stageChangedAt: stage !== before.stage ? new Date() : before.stageChangedAt } : {}),
        ...(status ? { status, closedAt: status === 'open' ? null : new Date(), closedReason: reason ?? null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(leads.id, leadId))
      .returning();
    if (before.customerId && stage && stage !== before.stage) {
      await addTimeline(db, { customerId: before.customerId, kind: 'lead', title: `${before.title}: ${STAGE_LABELS[before.stage as keyof typeof STAGE_LABELS]} → ${STAGE_LABELS[stage]}`, actorUserId: principal.userId });
    }
    if (before.customerId && status && status !== before.status) {
      await addTimeline(db, { customerId: before.customerId, kind: 'lead', title: `${before.title}: ${status === 'open' ? 'reopened' : status}`, body: reason, actorUserId: principal.userId });
    }
    return after;
  },
});

registerTool({
  name: 'crm_list_follow_ups', module: 'crm', access: 'read',
  description: 'Open follow-ups due on or before a date (default today), oldest first.',
  input: { dueBy: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() },
  async handler({ dueBy }, { db }) {
    const day = dueBy ?? new Date().toISOString().slice(0, 10);
    return db
      .select({ id: followUps.id, dueOn: followUps.dueOn, note: followUps.note, leadId: leads.id, leadTitle: leads.title, customerName: customers.displayName })
      .from(followUps).innerJoin(leads, eq(followUps.leadId, leads.id)).leftJoin(customers, eq(leads.customerId, customers.id))
      .where(and(isNull(followUps.doneAt), sql`${followUps.dueOn} <= ${day}`))
      .orderBy(asc(followUps.dueOn));
  },
});

registerTool({
  name: 'crm_add_follow_up', module: 'crm', access: 'write',
  description: 'Add a follow-up reminder to a lead.',
  input: { leadId: z.string().uuid(), dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().max(500).optional() },
  async handler({ leadId, dueOn, note }, { db, principal }) {
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    if (!lead) throw new Error('Lead not found.');
    const [row] = await db.insert(followUps).values({ leadId, dueOn, note, assigneeUserId: lead.ownerUserId ?? principal.userId, createdById: principal.userId }).returning();
    return row;
  },
});

registerTool({
  name: 'crm_complete_follow_up', module: 'crm', access: 'write',
  description: 'Mark a follow-up done.',
  input: { followUpId: z.string().uuid() },
  async handler({ followUpId }, { db }) {
    const [row] = await db.update(followUps).set({ doneAt: new Date() }).where(and(eq(followUps.id, followUpId), isNull(followUps.doneAt))).returning();
    if (!row) throw new Error('Follow-up not found or already done.');
    return row;
  },
});

registerTool({
  name: 'crm_add_note', module: 'crm', access: 'write',
  description: `Add an entry to a customer's timeline (kinds: ${TIMELINE_KINDS.join(', ')}).`,
  input: { customerId: z.string().uuid(), kind: z.enum(['note', 'call', 'email', 'text']).default('note'), title: z.string().min(1).max(200), body: z.string().max(20_000).optional(), occurredAt: z.string().datetime({ offset: true }).optional() },
  async handler(args, { db, principal }) {
    const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, args.customerId));
    if (!c) throw new Error('Customer not found.');
    return addTimeline(db, { ...args, occurredAt: args.occurredAt ? new Date(args.occurredAt) : undefined, actorUserId: principal.userId });
  },
});

registerTool({
  name: 'crm_import_timeline', module: 'crm', access: 'write',
  description:
    'Import history into customer timelines (e.g. from Notion). Each event is matched to a customer by email, then phone, then name + address; unmatched events go to the review list. Safe to repeat: the same sourceRef is stored once. Up to 500 events per call.',
  input: importBody.shape,
  async handler(args, { db, principal }) {
    return importTimeline(db, args, principal.userId);
  },
});
