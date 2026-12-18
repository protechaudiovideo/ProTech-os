// CRM core (plan §3): customers → properties → projects, contacts, and the customer timeline.
// D-Tools is the master list: on customers, addresses and contacts that came from D-Tools, the
// fields D-Tools supplies are read-only here (they would be overwritten by the next sync); notes
// stay editable. The same rule as the Projects app's D-Tools-only scope.
import { Router } from 'express';
import { and, asc, desc, eq, ilike, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { contacts, customers, followUps, leads, products, projects, properties, timelineEvents, users } from '@shared/schema';
import type { Db } from '../db';
import { notFound, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal, requireModule } from '../access/middleware';
import { PROJECT_STAGES } from '@shared/project-stages';
import { compareNames, letterOffsets } from '@shared/alphabet-index';
import { audit } from '../core/audit';
import { visibleCustomer } from './visible';
import { addTimeline, TIMELINE_KINDS } from './timeline';
import { seesMoney } from '@shared/lifecycle';
import { registerCustomerHub } from './hub';
import { registerClientProfiles } from './client-profiles';
import { registerClientInvoices } from './client-invoices';
import { canEditCatalog } from '../spine/catalog';

/** A D-Tools job's price is a total: only for people who see scope prices (admins, Proposals, Account Balances). */
const priceFor = (p: Parameters<typeof seesMoney>[0]) => <T extends { priceCents: number | null }>(row: T): T => (seesMoney(p) ? row : { ...row, priceCents: null });

const opt = (max = 200) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const PAGE = 50;

export const customerInput = z.object({
  kind: z.enum(['residential', 'commercial']).default('residential'),
  displayName: z.string().trim().min(1).max(200),
  companyName: opt(),
  firstName: opt(100),
  lastName: opt(100),
  email: z.string().trim().toLowerCase().email().max(254).optional().nullable().or(z.literal('').transform(() => null)),
  phone: opt(40),
  mobile: opt(40),
  notes: opt(5000),
});

const propertyInput = z.object({
  label: opt(100),
  address1: z.string().trim().min(1).max(200),
  address2: opt(),
  city: opt(100),
  state: opt(40),
  postalCode: opt(20),
  notes: opt(5000),
});

const contactInput = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().toLowerCase().email().max(254).optional().nullable().or(z.literal('').transform(() => null)),
  phone: opt(40),
  mobile: opt(40),
  role: opt(100),
  notes: opt(5000),
  isPrimary: z.boolean().optional(),
});

// D-51: records copied from D-Tools are no longer locked: ProTech OS is the master, so every field can be changed
// here (D-Tools is not read any more). dtoolsId / dtoolsKey stay on the rows as provenance.

export function crmRoutes(db: Db) {
  const r = Router();
  const view = requireModule('crm', 'view');
  const edit = requireModule('crm', 'edit');

  // ---------- Customers ----------

  r.get('/customers', view, async (req, res) => {
    const q = z
      .object({
        q: z.string().trim().max(100).optional(), kind: z.enum(['residential', 'commercial']).optional(),
        active: z.enum(['all', 'active', 'inactive']).default('active'), page: z.coerce.number().int().min(1).default(1),
        alphabet: z.literal('1').optional(),
      })
      .parse(req.query);
    const conds = [visibleCustomer()];
    if (q.q) {
      const like = `%${q.q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
      conds.push(or(ilike(customers.displayName, like), ilike(customers.email, like), ilike(customers.phone, like), ilike(customers.mobile, like), ilike(customers.number, like),
        sql`exists (select 1 from core.properties p where p.customer_id = "customers"."id" and (p.address1 ilike ${like} or p.city ilike ${like}))`,
        sql`exists (select 1 from core.contacts ct where ct.customer_id = "customers"."id" and (ct.name ilike ${like} or ct.email ilike ${like}))`));
    }
    if (q.kind) conds.push(eq(customers.kind, q.kind));
    if (q.active !== 'all') conds.push(eq(customers.isActive, q.active === 'active'));
    const where = conds.length ? and(...conds) : undefined;
    const start = (q.page - 1) * PAGE;
    const rows = db.select({
      id: customers.id, kind: customers.kind, displayName: customers.displayName, email: customers.email, phone: customers.phone, mobile: customers.mobile,
      number: customers.number, source: customers.source, isActive: customers.isActive,
      city: sql<string | null>`(select p.city from core.properties p where p.customer_id = "customers"."id" order by p.is_billing, p.created_at limit 1)`,
      openLeads: sql<number>`(select count(*)::int from core.leads l where l.customer_id = "customers"."id" and l.status = 'open')`,
      // The customer list's "Last activity" column (plan 5.11): the newest timeline event, read only.
      lastActivityAt: sql<string | null>`(select max(t.occurred_at) from core.timeline_events t where t.customer_id = "customers"."id")`,
    }).from(customers);
    if (q.alphabet) {
      // Use the same natural order across page boundaries as the client. Only this page needs contact and activity details.
      const names = await db.select({ id: customers.id, displayName: customers.displayName }).from(customers).where(where);
      names.sort((a, b) => compareNames(a.displayName, b.displayName) || a.id.localeCompare(b.id));
      const ids = names.slice(start, start + PAGE).map(c => c.id);
      const items = ids.length ? await rows.where(and(where, inArray(customers.id, ids))) : [];
      const rank = new Map(ids.map((id, i) => [id, i]));
      items.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
      res.json({ items, total: names.length, page: q.page, pageSize: PAGE, offsets: letterOffsets(names.map(c => c.displayName)) });
      return;
    }
    const [items, totals] = await Promise.all([
      rows.where(where).orderBy(asc(sql`lower(${customers.displayName})`)).limit(PAGE).offset(start),
      db.select({ total: sql<number>`count(*)::int` }).from(customers).where(where),
    ]);
    res.json({ items, total: totals[0]?.total ?? 0, page: q.page, pageSize: PAGE });
  });

  r.post('/customers', edit, async (req, res) => {
    const body = parseBody(customerInput.extend({ property: propertyInput.optional() }), req);
    const p = currentPrincipal(req);
    const { property, ...c } = body;
    const created = await db.transaction(async (tx) => {
      const [row] = await tx.insert(customers).values({ ...c, source: 'manual', createdById: p.userId, updatedById: p.userId }).returning();
      if (property) await tx.insert(properties).values({ ...property, customerId: row!.id });
      return row!;
    });
    await addTimeline(db, { customerId: created.id, kind: 'note', title: `Customer added by ${p.name}`, actorUserId: p.userId });
    await audit(db, req, { module: 'crm', action: 'customer.created', entity: 'customer', entityId: created.id, after: body });
    res.status(201).json(created);
  });

  r.get('/customers/:id', view, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [customer] = await db.select().from(customers).where(eq(customers.id, id));
    if (!customer) throw notFound();
    const [props, people, projs, ls] = await Promise.all([
      db.select().from(properties).where(eq(properties.customerId, id)).orderBy(desc(properties.isBilling), asc(properties.createdAt)),
      db.select().from(contacts).where(eq(contacts.customerId, id)).orderBy(desc(contacts.isPrimary), asc(contacts.name)),
      db.select().from(projects).where(eq(projects.customerId, id)).orderBy(desc(projects.dtoolsCreatedAt), desc(projects.createdAt)),
      db.select({ lead: leads, ownerName: users.name }).from(leads).leftJoin(users, eq(leads.ownerUserId, users.id)).where(eq(leads.customerId, id)).orderBy(desc(leads.createdAt)),
    ]);
    const fus = ls.length ? await db.select().from(followUps).where(inArray(followUps.leadId, ls.map((l) => l.lead.id))).orderBy(asc(followUps.dueOn)) : [];
    res.json({
      customer, properties: props, contacts: people, projects: projs.map(priceFor(currentPrincipal(req))),
      leads: ls.map((l) => ({ ...l.lead, ownerName: l.ownerName, followUps: fus.filter((f) => f.leadId === l.lead.id) })),
    });
  });

  r.patch('/customers/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    // No defaults on edit: only the fields actually sent are changed.
    const body = parseBody(customerInput.extend({ kind: z.enum(['residential', 'commercial']) }).partial(), req);
    const [before] = await db.select().from(customers).where(eq(customers.id, id));
    if (!before) throw notFound();
    const p = currentPrincipal(req);
    const [after] = await db.update(customers).set({ ...body, updatedById: p.userId, updatedAt: new Date() }).where(eq(customers.id, id)).returning();
    await audit(db, req, { module: 'crm', action: 'customer.updated', entity: 'customer', entityId: id, before, after });
    res.json(after);
  });

  // ---------- Properties and contacts ----------

  r.post('/customers/:id/properties', edit, async (req, res) => {
    const customerId = uuidParam.parse(req.params.id);
    const body = parseBody(propertyInput, req);
    const [row] = await db.insert(properties).values({ ...body, customerId }).returning();
    await audit(db, req, { module: 'crm', action: 'property.created', entity: 'property', entityId: row!.id, after: row });
    res.status(201).json(row);
  });

  r.patch('/properties/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(propertyInput.partial(), req);
    const [before] = await db.select().from(properties).where(eq(properties.id, id));
    if (!before) throw notFound();
    const [after] = await db.update(properties).set({ ...body, updatedAt: new Date() }).where(eq(properties.id, id)).returning();
    await audit(db, req, { module: 'crm', action: 'property.updated', entity: 'property', entityId: id, before, after });
    res.json(after);
  });

  r.delete('/properties/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [before] = await db.select().from(properties).where(eq(properties.id, id));
    if (!before) throw notFound();
    await db.delete(properties).where(eq(properties.id, id));
    await audit(db, req, { module: 'crm', action: 'property.deleted', entity: 'property', entityId: id, before });
    res.json({ ok: true });
  });

  r.post('/customers/:id/contacts', edit, async (req, res) => {
    const customerId = uuidParam.parse(req.params.id);
    const body = parseBody(contactInput, req);
    const [row] = await db.insert(contacts).values({ ...body, customerId }).returning();
    await audit(db, req, { module: 'crm', action: 'contact.created', entity: 'contact', entityId: row!.id, after: row });
    res.status(201).json(row);
  });

  r.patch('/contacts/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(contactInput.partial(), req);
    const [before] = await db.select().from(contacts).where(eq(contacts.id, id));
    if (!before) throw notFound();
    const [after] = await db.update(contacts).set({ ...body, updatedAt: new Date() }).where(eq(contacts.id, id)).returning();
    await audit(db, req, { module: 'crm', action: 'contact.updated', entity: 'contact', entityId: id, before, after });
    res.json(after);
  });

  r.delete('/contacts/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [before] = await db.select().from(contacts).where(eq(contacts.id, id));
    if (!before) throw notFound();
    await db.delete(contacts).where(eq(contacts.id, id));
    await audit(db, req, { module: 'crm', action: 'contact.deleted', entity: 'contact', entityId: id, before });
    res.json({ ok: true });
  });

  // ---------- Timeline ----------

  r.get('/customers/:id/timeline', view, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const before = z.string().datetime().optional().parse(req.query.before);
    const kind = z.enum(TIMELINE_KINDS).optional().parse(req.query.kind || undefined);
    const conds = [eq(timelineEvents.customerId, id)];
    if (before) conds.push(lt(timelineEvents.occurredAt, new Date(before)));
    if (kind) conds.push(eq(timelineEvents.kind, kind));
    const items = await db
      .select({ event: timelineEvents, actorName: users.name, projectName: projects.name })
      .from(timelineEvents)
      .leftJoin(users, eq(timelineEvents.actorUserId, users.id))
      .leftJoin(projects, eq(timelineEvents.projectId, projects.id))
      .where(and(...conds))
      .orderBy(desc(timelineEvents.occurredAt), desc(timelineEvents.createdAt))
      .limit(51);
    res.json({ items: items.slice(0, 50).map((i) => ({ ...i.event, actorName: i.actorName, projectName: i.projectName })), hasMore: items.length > 50 });
  });

  r.post('/customers/:id/notes', edit, async (req, res) => {
    const customerId = uuidParam.parse(req.params.id);
    const body = parseBody(
      z.object({ kind: z.enum(['note', 'call', 'email', 'text']).default('note'), title: z.string().trim().min(1).max(200), body: opt(20000), occurredAt: z.string().datetime().optional() }),
      req,
    );
    const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId));
    if (!c) throw notFound();
    const p = currentPrincipal(req);
    const row = await addTimeline(db, { customerId, kind: body.kind, title: body.title, body: body.body, occurredAt: body.occurredAt ? new Date(body.occurredAt) : undefined, actorUserId: p.userId });
    await audit(db, req, { module: 'crm', action: 'timeline.note_added', entity: 'customer', entityId: customerId, after: body });
    res.status(201).json(row);
  });

  // ---------- Projects and products (read views; the modules own the details) ----------

  r.get('/projects/:id', view, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [row] = await db.select({ project: projects, customerName: customers.displayName }).from(projects).leftJoin(customers, eq(projects.customerId, customers.id)).where(eq(projects.id, id));
    if (!row) throw notFound();
    res.json({ ...priceFor(currentPrincipal(req))(row.project), customerName: row.customerName });
  });

  r.get('/projects', view, async (req, res) => {
    const q = z.object({ q: z.string().trim().max(100).optional(), status: z.enum(['active', 'completed', 'archived', 'all']).default('active'), stage: z.string().trim().max(60).optional(), page: z.coerce.number().int().min(1).default(1) }).parse(req.query);
    const conds = [];
    if (q.status !== 'all') conds.push(eq(projects.status, q.status));
    if (q.q) {
      const like = `%${q.q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
      conds.push(or(ilike(projects.name, like), ilike(projects.number, like), ilike(customers.displayName, like)));
    }
    // Counts per project stage (D-Tools' stages, shared/project-stages.ts) before the stage filter, for the stage chips.
    const stageCounts = (await db.select({ stage: projects.dtoolsStage, n: sql<number>`count(*)::int` }).from(projects).leftJoin(customers, eq(projects.customerId, customers.id))
      .where(conds.length ? and(...conds) : undefined).groupBy(projects.dtoolsStage)).map((r) => ({ stage: r.stage, n: Number(r.n) }));
    if (q.stage === 'none') conds.push(sql`coalesce(${projects.dtoolsStage}, '') = ''`);
    else if (q.stage) conds.push(sql`lower(${projects.dtoolsStage}) = lower(${q.stage})`);
    const where = conds.length ? and(...conds) : undefined;
    // Sorted like D-Tools: by project stage (Deposit Paid … Completed), newest first within a stage.
    const stageOrder = sql.join(PROJECT_STAGES.map((st, i) => sql`when lower(${projects.dtoolsStage}) = ${st.toLowerCase()} then ${i}`), sql` `);
    const items = await db
      .select({ id: projects.id, name: projects.name, number: projects.number, status: projects.status, stage: projects.dtoolsStage, priceCents: projects.priceCents, projectManager: projects.projectManager, customerId: projects.customerId, customerName: customers.displayName })
      .from(projects).leftJoin(customers, eq(projects.customerId, customers.id)).where(where)
      .orderBy(sql`case ${stageOrder} else ${PROJECT_STAGES.length} end`, desc(projects.dtoolsCreatedAt), desc(projects.createdAt)).limit(PAGE).offset((q.page - 1) * PAGE);
    const [{ total }] = (await db.select({ total: sql<number>`count(*)::int` }).from(projects).leftJoin(customers, eq(projects.customerId, customers.id)).where(where)) as [{ total: number }];
    res.json({ items: items.map(priceFor(currentPrincipal(req))), total, page: q.page, pageSize: PAGE, stageCounts });
  });

  r.get('/products', view, async (req, res) => {
    const q = z.object({ q: z.string().trim().max(100).optional(), page: z.coerce.number().int().min(1).default(1), active: z.enum(['active', 'all']).default('active') }).parse(req.query);
    const conds = [];
    if (q.active === 'active') conds.push(eq(products.isActive, true));
    if (q.q) {
      const like = `%${q.q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
      conds.push(or(ilike(products.name, like), ilike(products.brand, like), ilike(products.model, like), ilike(products.partNumber, like), ilike(products.category, like)));
    }
    const where = conds.length ? and(...conds) : undefined;
    const p = currentPrincipal(req);
    const showCost = canEditCatalog(p);
    const items = await db.select().from(products).where(where).orderBy(asc(sql`lower(coalesce(${products.brand}, '') || ' ' || coalesce(${products.model}, ''))`)).limit(PAGE).offset((q.page - 1) * PAGE);
    const [{ total }] = (await db.select({ total: sql<number>`count(*)::int` }).from(products).where(where)) as [{ total: number }];
    // Dealer costs only for people who may edit the catalog (Customers or Proposals manage); field roles never see them.
    res.json({ items: items.map((i) => (showCost ? i : { ...i, unitCostCents: null })), total, page: q.page, pageSize: PAGE, canEdit: showCost });
  });

  // People who can be given leads and follow-ups.
  r.get('/assignees', view, async (_req, res) => {
    res.json(await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.isActive, true)).orderBy(asc(users.name)));
  });

  // Counts for the CRM home row.
  r.get('/summary', view, async (req, res) => {
    const p = currentPrincipal(req);
    const today = new Date().toISOString().slice(0, 10);
    const [[c], [l], [due]] = await Promise.all([
      db.select({ n: sql<number>`count(*)::int` }).from(customers).where(and(eq(customers.isActive, true), visibleCustomer())),
      db.select({ n: sql<number>`count(*)::int` }).from(leads).where(eq(leads.status, 'open')),
      db.select({ n: sql<number>`count(*)::int` }).from(followUps).where(and(isNull(followUps.doneAt), sql`${followUps.dueOn} <= ${today}`, eq(followUps.assigneeUserId, p.userId))),
    ]);
    res.json({ customers: c?.n ?? 0, openLeads: l?.n ?? 0, myFollowUpsDue: due?.n ?? 0 });
  });

  // The customer page as the hub (plan 5.11): Jobs, Proposals, Documents, Messages tabs.
  registerCustomerHub(r, db);
  registerClientProfiles(r, db);
  registerClientInvoices(r, db);

  return r;
}
