// REST for the service desk (docs/features/money-service.md, SVC-xxx), mounted at /api/service. Everything needs
// Service "view"; what a person may change is checked here:
//   works     Service "edit" (technicians, virtual assistants, project managers): create and update tickets, log work
//   runs      Service "manage" (project managers) and admins: coverage, billing preparation, sites, plans
//   finances  admins and Account Balances users: billing amounts and rates, invoice numbers (seesFinances)
//   prices    admins, Proposals or Account Balances users: plan prices (the lifecycle's seesMoney rule)
//   approve   admins (Ben) in a signed-in session: service billing and plan renewals (until the inbox is wired)
import { actorFrom } from '../inbox/store';
import { billingKey, renewalKey, settleMoneyItem } from '../inbox/money';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { and, eq, sql } from 'drizzle-orm';
import { servicePlans, serviceSites, serviceTickets, serviceWorkLogs, siteEquipment } from '@shared/schema';
import { seesMoney } from '@shared/lifecycle';
import { seesFinances } from '@shared/money';
import {
  BILLING_PERIODS, COVERAGE, enrollSchema, PLAN_TIERS, planPriceCents, runsService, TICKET_PRIORITIES, TICKET_STATUSES, ticketCreateSchema, WORK_KINDS, worksTickets,
} from '@shared/service';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal, hasScope, requireModule } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { decidePlanRenewal, decideServiceBilling, requestServiceBillingApproval } from './approvals';
import { cancelPlan, enrollPlan, listPlans } from './plans';
import { listSites, loadSite, siteEquipmentList, siteLinks } from './sites';
import {
  createTicket, freeWorkSummary, listTickets, loadTicket, prepareBilling, serviceRateCents, setServiceRate, ticketView,
} from './tickets';
import { unifiHealth } from './unifi';
import { stripeStatus } from '../money/qbo';
import { localDate } from '../lifecycle/store';

const session = (p: Principal) => p.via === 'session';
const canWrite = (p: Principal) => hasScope(p, 'service', 'edit');
function need(ok: boolean, message?: string) {
  if (!ok) throw forbidden(message);
}
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optUrl = z.string().trim().max(1000).refine((v) => v === '' || /^https:\/\//i.test(v), 'Use an https:// link.').nullable().optional();

export function servicePermissions(p: Principal) {
  return { works: worksTickets(p), runs: runsService(p), finances: seesFinances(p), prices: seesMoney(p), approve: p.isAdmin && session(p) };
}

const idOf = (req: Request, key = 'id') => uuidParam.parse(req.params[key]);

export function serviceRoutes(db: Db) {
  const r = Router();
  r.use(requireModule('service', 'view'));

  r.get('/summary', async (req, res) => {
    const p = currentPrincipal(req);
    const [counts] = (await db.execute(sql`select
      (select count(*)::int from core.service_tickets where status in ('new', 'scheduled', 'in_progress', 'waiting')) as open,
      (select count(*)::int from core.service_tickets where status in ('new', 'scheduled', 'in_progress', 'waiting') and priority in ('high', 'urgent')) as urgent,
      (select count(*)::int from core.service_plans where status = 'active') as plans,
      (select count(*)::int from core.service_sites where archived_at is null) as sites`)).rows as Array<Record<string, number>>;
    res.json({ ...counts, freeWork: await freeWorkSummary(db, 30), stripe: stripeStatus(), permissions: servicePermissions(p) });
  });

  /** People a ticket can be assigned to (names only). */
  r.get('/people', async (req, res) => {
    need(worksTickets(currentPrincipal(req)));
    const rows = (await db.execute(sql`select id, name from core.users where is_active order by name`)).rows as Array<{ id: string; name: string }>;
    res.json(rows.map((u) => ({ id: String(u.id), name: String(u.name) })));
  });

  // ---------- Tickets ----------

  r.get('/tickets', async (req, res) => {
    const q = z.object({ status: z.string().optional(), q: z.string().max(100).optional(), customerId: z.string().uuid().optional(), siteId: z.string().uuid().optional() }).parse(req.query);
    res.json({ tickets: await listTickets(db, { ...q, status: q.status as never }), permissions: servicePermissions(currentPrincipal(req)) });
  });

  r.post('/tickets', async (req, res) => {
    const p = currentPrincipal(req);
    need(worksTickets(p) && canWrite(p), 'You can view tickets but not open them.');
    const body = parseBody(ticketCreateSchema, req);
    const out = await createTicket(db, { ...body, by: { userId: p.userId, name: p.name, via: p.via === 'token' ? 'bot' : 'person' } });
    await audit(db, req, { module: 'service', action: 'ticket.created', entity: 'service_ticket', entityId: out.ticket.id, after: { number: out.ticket.number, title: out.ticket.title } });
    res.status(201).json(await ticketView(db, out.ticket, seesFinances(p)));
  });

  r.get('/tickets/:id', async (req, res) => {
    const p = currentPrincipal(req);
    const t = await loadTicket(db, idOf(req));
    res.json({ ...(await ticketView(db, t, seesFinances(p))), permissions: servicePermissions(p) });
  });

  r.patch('/tickets/:id', async (req, res) => {
    const p = currentPrincipal(req);
    need(worksTickets(p) && canWrite(p), 'You can view tickets but not change them.');
    const t = await loadTicket(db, idOf(req));
    const body = parseBody(z.object({
      title: z.string().trim().min(3).max(200).optional(),
      description: z.string().trim().max(5000).nullable().optional(),
      status: z.enum(TICKET_STATUSES).optional(),
      priority: z.enum(TICKET_PRIORITIES).optional(),
      coverage: z.enum(COVERAGE).optional(),
      customerId: z.string().uuid().nullable().optional(),
      siteId: z.string().uuid().nullable().optional(),
      jobId: z.string().uuid().nullable().optional(),
      assignedUserId: z.string().uuid().nullable().optional(),
      scheduledFor: dateStr.nullable().optional(),
      timeclockProjectId: z.string().max(100).nullable().optional(),
      rmaUrl: optUrl,
      rmaNote: z.string().trim().max(1000).nullable().optional(),
      resolution: z.string().trim().max(5000).nullable().optional(),
    }), req);
    if (body.coverage !== undefined && body.coverage !== t.coverage) {
      need(runsService(p), 'Only a project manager or an admin can change whether a ticket is covered or billable.');
      if (['pending_approval', 'approved', 'invoiced'].includes(t.billingStatus)) throw conflict('Billing is already prepared for this ticket.', 'billing_locked');
    }
    const patch: Partial<typeof serviceTickets.$inferInsert> = { ...body, rmaUrl: body.rmaUrl === '' ? null : body.rmaUrl, updatedAt: new Date() };
    if (body.status && body.status !== t.status) {
      if (['resolved', 'closed'].includes(body.status) && !t.resolvedAt) patch.resolvedAt = new Date();
      if (body.status === 'closed') patch.closedAt = new Date();
      if (!['resolved', 'closed'].includes(body.status)) { patch.resolvedAt = null; patch.closedAt = null; }
    }
    const [row] = await db.update(serviceTickets).set(patch).where(eq(serviceTickets.id, t.id)).returning();
    await audit(db, req, { module: 'service', action: 'ticket.updated', entity: 'service_ticket', entityId: t.id, before: Object.fromEntries(Object.keys(body).map((k) => [k, (t as Record<string, unknown>)[k]])), after: body });
    res.json({ ...(await ticketView(db, row!, seesFinances(p))), permissions: servicePermissions(p) });
  });

  r.post('/tickets/:id/logs', async (req, res) => {
    const p = currentPrincipal(req);
    need(worksTickets(p) && canWrite(p), 'You can view tickets but not log work.');
    const t = await loadTicket(db, idOf(req));
    const body = parseBody(z.object({
      kind: z.enum(WORK_KINDS).default('remote_fix'), minutes: z.number().int().min(1).max(24 * 60), free: z.boolean().default(false),
      note: z.string().trim().max(2000).optional(), workedOn: dateStr.optional(),
    }), req);
    const [row] = await db.insert(serviceWorkLogs).values({ ticketId: t.id, userId: p.userId, userName: p.name, kind: body.kind, minutes: body.minutes, free: body.free, note: body.note ?? null, workedOn: body.workedOn ?? localDate() }).returning();
    await audit(db, req, { module: 'service', action: 'ticket.work_logged', entity: 'service_ticket', entityId: t.id, after: { minutes: row!.minutes, kind: row!.kind, free: row!.free } });
    res.status(201).json({ ...(await ticketView(db, await loadTicket(db, t.id), seesFinances(p))), permissions: servicePermissions(p) });
  });

  r.post('/tickets/:id/billing/prepare', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsService(p) && session(p), 'Only a project manager or an admin can prepare billing.');
    const t = await prepareBilling(db, await loadTicket(db, idOf(req)));
    const sent = await requestServiceBillingApproval(db, t);
    await audit(db, req, { module: 'service', action: 'ticket.billing_prepared', entity: 'service_ticket', entityId: t.id, after: { minutes: t.billingMinutes, channel: sent.channel } });
    res.json({ ...(await ticketView(db, t, seesFinances(p))), permissions: servicePermissions(p) });
  });

  r.post('/tickets/:id/billing/decide', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only Ben (an admin) approves service billing.');
    const body = parseBody(z.object({ decision: z.enum(['approve', 'decline']), note: z.string().trim().max(500).optional() }), req);
    const t = await decideServiceBilling(db, idOf(req), body.decision, p.userId, body.note ?? null);
    await settleMoneyItem(db, billingKey(t.id), body.decision, actorFrom(p)).catch(() => undefined);
    await audit(db, req, { module: 'service', action: `ticket.billing_${body.decision}d`, entity: 'service_ticket', entityId: t.id, after: { note: body.note } });
    res.json({ ...(await ticketView(db, t, seesFinances(p))), permissions: servicePermissions(p) });
  });

  r.post('/tickets/:id/billing/invoiced', async (req, res) => {
    const p = currentPrincipal(req);
    need(seesFinances(p) && session(p), 'Only the office records invoices.');
    const body = parseBody(z.object({ invoiceNumber: z.string().trim().min(1).max(60), invoiceUrl: optUrl }), req);
    const t = await loadTicket(db, idOf(req));
    if (t.billingStatus !== 'approved') throw conflict('Ben approves the billing before it is invoiced.', 'not_approved');
    const [row] = await db.update(serviceTickets).set({ billingStatus: 'invoiced', invoiceNumber: body.invoiceNumber, invoiceUrl: body.invoiceUrl || null, updatedAt: new Date() }).where(eq(serviceTickets.id, t.id)).returning();
    await audit(db, req, { module: 'service', action: 'ticket.invoiced', entity: 'service_ticket', entityId: t.id, after: { invoiceNumber: body.invoiceNumber } });
    res.json({ ...(await ticketView(db, row!, true)), permissions: servicePermissions(p) });
  });

  // ---------- Sites and equipment ----------

  r.get('/sites', async (req, res) => {
    const q = z.object({ q: z.string().max(100).optional() }).parse(req.query);
    res.json({ sites: await listSites(db, q.q), permissions: servicePermissions(currentPrincipal(req)) });
  });

  const siteBody = z.object({
    customerId: z.string().uuid(), propertyId: z.string().uuid().nullable().optional(), name: z.string().trim().min(1).max(200),
    address: z.string().trim().max(500).nullable().optional(), ovrcUrl: optUrl, unifiHostId: z.string().trim().max(200).nullable().optional(), notes: z.string().trim().max(2000).nullable().optional(),
  });

  r.post('/sites', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsService(p) && canWrite(p), 'Only a project manager or an admin can add a site.');
    const body = parseBody(siteBody, req);
    const [c] = (await db.execute(sql`select id from core.customers where id = ${body.customerId}`)).rows;
    if (!c) throw badRequest('Pick a customer.');
    const [row] = await db.insert(serviceSites).values({ ...body, ovrcUrl: body.ovrcUrl || null, createdById: p.userId }).returning();
    await audit(db, req, { module: 'service', action: 'site.created', entity: 'service_site', entityId: row!.id, after: { name: row!.name } });
    res.status(201).json(row);
  });

  r.get('/sites/:id', async (req, res) => {
    const p = currentPrincipal(req);
    const site = await loadSite(db, idOf(req));
    const [customer] = (await db.execute(sql`select id, display_name from core.customers where id = ${site.customerId}`)).rows as Array<Record<string, unknown>>;
    const [equipment, jobs, tickets, plans, health] = await Promise.all([
      siteEquipmentList(db, site.id), siteLinks(db, site), listTickets(db, { status: 'all', siteId: site.id }),
      listPlans(db, { status: 'all' }), unifiHealth(db, site.unifiHostId),
    ]);
    const plan = plans.find((x) => String(x.customer_id) === site.customerId && x.status === 'active');
    res.json({
      site, customerName: String(customer?.display_name ?? ''), equipment, jobs, tickets: tickets.slice(0, 20), unifi: health,
      plan: plan ? { id: String(plan.id), tier: String(plan.tier), billingPeriod: String(plan.billing_period), renewalDate: String(plan.renewal_date) } : null,
      permissions: servicePermissions(p),
    });
  });

  r.patch('/sites/:id', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsService(p) && canWrite(p), 'Only a project manager or an admin can change a site.');
    const site = await loadSite(db, idOf(req));
    const body = parseBody(siteBody.omit({ customerId: true }).partial(), req);
    const [row] = await db.update(serviceSites).set({ ...body, ovrcUrl: body.ovrcUrl === '' ? null : body.ovrcUrl, updatedAt: new Date() }).where(eq(serviceSites.id, site.id)).returning();
    await audit(db, req, { module: 'service', action: 'site.updated', entity: 'service_site', entityId: site.id, after: body });
    res.json(row);
  });

  const equipmentBody = z.object({
    name: z.string().trim().min(1).max(300), brand: z.string().trim().max(200).nullable().optional(), model: z.string().trim().max(200).nullable().optional(),
    location: z.string().trim().max(200).nullable().optional(), quantity: z.number().int().min(1).max(10_000).optional(),
    serial: z.string().trim().max(200).nullable().optional(), mac: z.string().trim().max(60).nullable().optional(), ip: z.string().trim().max(60).nullable().optional(),
    installedOn: dateStr.nullable().optional(), warrantyUntil: dateStr.nullable().optional(), notes: z.string().trim().max(2000).nullable().optional(),
  });

  r.post('/sites/:id/equipment', async (req, res) => {
    const p = currentPrincipal(req);
    need(worksTickets(p) && canWrite(p), 'You can view the register but not add to it.');
    const site = await loadSite(db, idOf(req));
    const body = parseBody(equipmentBody, req);
    const [row] = await db.insert(siteEquipment).values({ siteId: site.id, ...body }).returning();
    await audit(db, req, { module: 'service', action: 'equipment.added', entity: 'service_site', entityId: site.id, after: { name: row!.name } });
    res.status(201).json(row);
  });

  r.patch('/sites/:id/equipment/:eid', async (req, res) => {
    const p = currentPrincipal(req);
    need(worksTickets(p) && canWrite(p), 'You can view the register but not change it.');
    const body = parseBody(equipmentBody.partial().extend({ removed: z.boolean().optional() }), req);
    const { removed, ...rest } = body;
    const [row] = await db.update(siteEquipment).set({ ...rest, ...(removed !== undefined ? { removedAt: removed ? new Date() : null } : {}), updatedAt: new Date() })
      .where(and(eq(siteEquipment.id, idOf(req, 'eid')), eq(siteEquipment.siteId, idOf(req)))).returning();
    if (!row) throw notFound('No such equipment on this site.');
    await audit(db, req, { module: 'service', action: removed ? 'equipment.removed' : 'equipment.updated', entity: 'service_site', entityId: row.siteId, after: body });
    res.json(row);
  });

  // ---------- Plans ----------

  r.get('/plans', async (req, res) => {
    const p = currentPrincipal(req);
    const q = z.object({ status: z.enum(['active', 'cancelled', 'all']).optional() }).parse(req.query);
    const prices = seesMoney(p);
    const rows = await listPlans(db, { status: q.status ?? 'active' });
    res.json({
      tiers: PLAN_TIERS.map((t) => ({ key: t.key, name: t.name, ...(prices ? { monthlyCents: t.monthlyCents, annualCents: planPriceCents(t.key, 'annual') } : {}) })),
      plans: rows.map((x) => ({
        id: String(x.id), customerId: String(x.customer_id), customerName: String(x.customer_name), siteName: x.site_name ? String(x.site_name) : null, tier: String(x.tier),
        billingPeriod: String(x.billing_period), startDate: String(x.start_date), renewalDate: String(x.renewal_date), status: String(x.status),
        renewalApproval: String(x.renewal_approval), billingSetup: String(x.billing_setup), jobId: x.job_id ? String(x.job_id) : null,
        ...(prices ? { priceCents: Number(x.price_cents) } : {}),
      })),
      stripe: stripeStatus(), permissions: servicePermissions(p),
    });
  });

  r.post('/plans', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsService(p) && session(p), 'Only a project manager or an admin can enroll a client.');
    const body = parseBody(enrollSchema, req);
    const plan = await enrollPlan(db, { ...body, userId: p.userId });
    await audit(db, req, { module: 'service', action: 'plan.enrolled', entity: 'service_plan', entityId: plan.id, after: { tier: plan.tier, billingPeriod: plan.billingPeriod, startDate: plan.startDate } });
    res.status(201).json(plan);
  });

  r.post('/plans/:id/cancel', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsService(p) && session(p), 'Only a project manager or an admin can cancel a plan.');
    const plan = await cancelPlan(db, idOf(req));
    await audit(db, req, { module: 'service', action: 'plan.cancelled', entity: 'service_plan', entityId: plan.id });
    res.json(plan);
  });

  r.post('/plans/:id/renewal', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only Ben (an admin) decides renewals.');
    const body = parseBody(z.object({ decision: z.enum(['approve', 'decline']), note: z.string().trim().max(500).optional() }), req);
    const [before] = await db.select({ renewalDate: servicePlans.renewalDate }).from(servicePlans).where(eq(servicePlans.id, idOf(req)));
    const plan = await decidePlanRenewal(db, idOf(req), body.decision, p.userId, body.note ?? null);
    if (before) await settleMoneyItem(db, renewalKey(plan.id, before.renewalDate), body.decision, actorFrom(p)).catch(() => undefined);
    await audit(db, req, { module: 'service', action: `plan.renewal_${body.decision}d`, entity: 'service_plan', entityId: plan.id });
    res.json(plan);
  });

  // ---------- Settings ----------

  r.get('/settings', async (req, res) => {
    const p = currentPrincipal(req);
    need(seesFinances(p), 'The service rate is office only.');
    res.json({ hourlyRateCents: await serviceRateCents(db), billingPeriods: BILLING_PERIODS });
  });

  r.put('/settings', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Admins only.');
    const body = parseBody(z.object({ hourlyRateCents: z.number().int().min(100).max(10_000_00) }), req);
    const before = await serviceRateCents(db);
    await setServiceRate(db, body.hourlyRateCents, p.userId);
    await audit(db, req, { module: 'service', action: 'settings.updated', before: { hourlyRateCents: before }, after: body });
    res.json(body);
  });

  return r;
}
