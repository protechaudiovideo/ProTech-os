// REST for the service desk (docs/features/money-service.md, SVC-xxx), mounted at /api/service. Everything needs
// Service "view"; what a person may change is checked here:
//   works     Service "edit" (technicians, virtual assistants, project managers): create and update tickets, log work
//   runs      Service "manage" (project managers) and admins: coverage, billing preparation, sites, plans
//   finances  admins and Account Balances users: billing amounts and rates, invoice numbers (seesFinances)
//   prices    admins, Proposals or Account Balances users: plan prices (the lifecycle's seesMoney rule)
//   approve   admins (Ben) in a signed-in session: service billing and plan renewals (until the inbox is wired)
import { guideRoutes } from './guide-routes';
import { contractRoutes } from './contract-routes';
import { actorFrom } from '../inbox/store';
import { billingKey, renewalKey, settleMoneyItem } from '../inbox/money';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { servicePlans, serviceTickets } from '@shared/schema';
import { atLeast } from '@shared/modules';
import { seesMoney } from '@shared/lifecycle';
import { seesFinances } from '@shared/money';
import {
  BILLING_PERIODS, enrollSchema, PLAN_TIERS, planPriceCents, runsService, ticketCreateSchema, worksTickets,
} from '@shared/service';
import type { Db } from '../db';
import { conflict, forbidden, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal, hasScope, requireModule } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { decidePlanRenewal, decideServiceBilling, requestServiceBillingApproval } from './approvals';
import { cancelPlan, enrollPlan, listPlans } from './plans';
import { listSites, siteEquipmentList } from './sites';
import {
  createTicket, listTickets, loadTicket, prepareBilling, serviceRateCents, setServiceRate, ticketView,
} from './tickets';
import {
  addEquipment, createSite, editEquipment, editSite, equipmentAdd, equipmentPatch, serviceSummary, siteBody, siteDetails, sitePatch,
} from './site-actions';
import { activeAssignees, logTicketWork, optUrl, ticketPatch, updateTicket, workBody } from './ticket-actions';

// Manual plans never start a Stripe subscription. Contracts has separate, permission-scoped billing controls.
const manualPlanStripe = {
  scope: 'manual_plans',
  state: 'off',
  label: 'These plans use manual billing. See Contracts for automatic Stripe billing.',
} as const;

const session = (p: Principal) => p.via === 'session';
const serviceFinance = (p: Principal) => p.via !== 'device' && seesFinances(p) && hasScope(p, 'balances', 'view');
const servicePrices = (p: Principal) => p.via !== 'device' && seesMoney(p) &&
  (serviceFinance(p) || (hasScope(p, 'proposals', 'view') && (p.isAdmin || atLeast(p.access.proposals ?? 'none', 'view'))));
const canWrite = (p: Principal) => hasScope(p, 'service', 'edit');
function need(ok: boolean, message?: string) {
  if (!ok) throw forbidden(message);
}

export function servicePermissions(p: Principal) {
  return { works: worksTickets(p), runs: runsService(p), finances: serviceFinance(p), prices: servicePrices(p), approve: p.isAdmin && session(p) };
}

const idOf = (req: Request, key = 'id') => uuidParam.parse(req.params[key]);

export function serviceRoutes(db: Db) {
  const r = Router();
  r.use(requireModule('service', 'view'));

  r.use('/contracts',contractRoutes(db));
  r.use(guideRoutes(db));
  // @mcp service_summary
  r.get('/summary', async (req, res) => {
    res.json({ ...(await serviceSummary(db)), stripe: manualPlanStripe, permissions: servicePermissions(currentPrincipal(req)) });
  });

  /** People a ticket can be assigned to (names only). */
  // @mcp service_ticket_assignees
  r.get('/people', async (req, res) => {
    res.json(await activeAssignees(db, currentPrincipal(req)));
  });

  // ---------- Tickets ----------

  // @mcp service_ticket_list
  r.get('/tickets', async (req, res) => {
    const q = z.object({ status: z.string().optional(), q: z.string().max(100).optional(), customerId: z.string().uuid().optional(), siteId: z.string().uuid().optional() }).parse(req.query);
    res.json({ tickets: await listTickets(db, { ...q, status: q.status as never }), permissions: servicePermissions(currentPrincipal(req)) });
  });

  // @mcp service_ticket_create
  r.post('/tickets', async (req, res) => {
    const p = currentPrincipal(req);
    need(worksTickets(p) && canWrite(p), 'You can view tickets but not open them.');
    const body = parseBody(ticketCreateSchema, req);
    need(body.channel!=='monitoring'||runsService(p));
    const out = await createTicket(db, { ...body, by: { userId: p.userId, name: p.name, via: p.via === 'token' ? 'bot' : 'person' } });
    await audit(db, req, { module: 'service', action: 'ticket.created', entity: 'service_ticket', entityId: out.ticket.id, after: { number: out.ticket.number, title: out.ticket.title } });
    res.status(201).json(await ticketView(db, out.ticket, serviceFinance(p), session(p)));
  });

  // @mcp service_ticket_get
  r.get('/tickets/:id', async (req, res) => {
    const p = currentPrincipal(req);
    const t = await loadTicket(db, idOf(req));
    res.json({ ...(await ticketView(db, t, serviceFinance(p), session(p))), permissions: servicePermissions(p) });
  });

  // @mcp service_ticket_update
  r.patch('/tickets/:id', async (req, res) => {
    const p = currentPrincipal(req);
    const row = await updateTicket(db, req, idOf(req), parseBody(ticketPatch, req));
    res.json({ ...(await ticketView(db, row, serviceFinance(p), session(p))), permissions: servicePermissions(p) });
  });

  // @mcp service_ticket_log_work
  r.post('/tickets/:id/logs', async (req, res) => {
    const p = currentPrincipal(req);
    const id = idOf(req);
    await logTicketWork(db, req, id, parseBody(workBody, req));
    res.status(201).json({ ...(await ticketView(db, await loadTicket(db, id), serviceFinance(p), session(p))), permissions: servicePermissions(p) });
  });

  // @mcp skip Billable time review and submission belong to a signed-in manager
  r.post('/tickets/:id/billing/prepare', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsService(p) && session(p), 'Only a project manager or an admin can prepare billing.');
    const t = await prepareBilling(db, idOf(req), p.userId);
    const sent = await requestServiceBillingApproval(db, t);
    await audit(db, req, { module: 'service', action: 'ticket.billing_prepared', entity: 'service_ticket', entityId: t.id, after: { minutes: t.billingMinutes, channel: sent.channel } });
    res.json({ ...(await ticketView(db, t, serviceFinance(p), session(p))), permissions: servicePermissions(p) });
  });

  r.post('/tickets/:id/billing/decide', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only Ben (an admin) approves service billing.');
    const body = parseBody(z.object({ decision: z.enum(['approve', 'decline']), note: z.string().trim().max(500).optional() }), req);
    const t = await decideServiceBilling(db, idOf(req), body.decision, p.userId, body.note ?? null);
    await settleMoneyItem(db, billingKey(t.id), body.decision, actorFrom(p)).catch(() => undefined);
    await audit(db, req, { module: 'service', action: `ticket.billing_${body.decision}d`, entity: 'service_ticket', entityId: t.id, after: { note: body.note } });
    res.json({ ...(await ticketView(db, t, serviceFinance(p), session(p))), permissions: servicePermissions(p) });
  });

  r.post('/tickets/:id/billing/invoiced', async (req, res) => {
    const p = currentPrincipal(req);
    need(serviceFinance(p) && session(p), 'Only the office records invoices.');
    const body = parseBody(z.object({ invoiceNumber: z.string().trim().min(1).max(60), invoiceUrl: optUrl }), req);
    const t = await loadTicket(db, idOf(req));
    if (t.billingStatus !== 'approved') throw conflict('Ben approves the billing before it is invoiced.', 'not_approved');
    const [row] = await db.update(serviceTickets).set({ billingStatus: 'invoiced', invoiceNumber: body.invoiceNumber, invoiceUrl: body.invoiceUrl || null, updatedAt: new Date() }).where(eq(serviceTickets.id, t.id)).returning();
    await audit(db, req, { module: 'service', action: 'ticket.invoiced', entity: 'service_ticket', entityId: t.id, after: { invoiceNumber: body.invoiceNumber } });
    res.json({ ...(await ticketView(db, row!, true, true)), permissions: servicePermissions(p) });
  });

  // ---------- Sites and equipment ----------

  // @mcp service_site_list service_site_equipment
  r.get('/sites', async (req, res) => {
    const q = z.object({ q: z.string().max(100).optional() }).parse(req.query);
    res.json({ sites: await listSites(db, q.q), permissions: servicePermissions(currentPrincipal(req)) });
  });

  // @mcp service_site_create
  r.post('/sites', async (req, res) => {
    // Share the MCP idempotency key for a property reviewed in Transition. Ordinary manual entry remains supported.
    const { requestId, ...site } = parseBody(siteBody.extend({ requestId: z.uuid().optional() }), req);
    res.status(201).json(await createSite(db, req, site, requestId));
  });

  // @mcp service_site_get service_site_equipment
  r.get('/sites/:id', async (req, res) => {
    const details = await siteDetails(db, idOf(req), true);
    res.json({ ...details, equipment: await siteEquipmentList(db, details.site.id), permissions: servicePermissions(currentPrincipal(req)) });
  });

  // @mcp service_site_update
  r.patch('/sites/:id', async (req, res) => {
    res.json(await editSite(db, req, idOf(req), parseBody(sitePatch, req)));
  });

  // @mcp service_equipment_add
  r.post('/sites/:id/equipment', async (req, res) => {
    res.status(201).json(await addEquipment(db, req, idOf(req), parseBody(equipmentAdd, req)));
  });

  // @mcp service_equipment_update
  r.patch('/sites/:id/equipment/:eid', async (req, res) => {
    const {expectedUpdatedAt,...patch} = parseBody(equipmentPatch.extend({expectedUpdatedAt:z.iso.datetime().optional()}).strict(),req);
    res.json(await editEquipment(db, req, idOf(req), idOf(req, 'eid'), patch,expectedUpdatedAt));
  });

  // ---------- Plans ----------

  // @mcp skip Legacy enrollment list. Read site-level plans via service_site_get and agreements via service_contract_list
  r.get('/plans', async (req, res) => {
    const p = currentPrincipal(req);
    const q = z.object({ status: z.enum(['active', 'cancelled', 'all']).optional() }).parse(req.query);
    const prices = servicePrices(p);
    const rows = await listPlans(db, { status: q.status ?? 'active' });
    res.json({
      tiers: PLAN_TIERS.map((t) => ({ key: t.key, name: t.name, ...(prices ? { monthlyCents: t.monthlyCents, annualCents: planPriceCents(t.key, 'annual') } : {}) })),
      plans: rows.map((x) => ({
        id: String(x.id), customerId: String(x.customer_id), customerName: String(x.customer_name), siteName: x.site_name ? String(x.site_name) : null, tier: String(x.tier),
        billingPeriod: String(x.billing_period), startDate: String(x.start_date), renewalDate: String(x.renewal_date), status: String(x.status),
        renewalApproval: String(x.renewal_approval), billingSetup: String(x.billing_setup), jobId: x.job_id ? String(x.job_id) : null,
        ...(prices ? { priceCents: Number(x.price_cents) } : {}),
      })),
      stripe: manualPlanStripe, permissions: servicePermissions(p),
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

  // @mcp money_service_rate
  r.get('/settings', async (req, res) => {
    const p = currentPrincipal(req);
    need(serviceFinance(p), 'The service rate is office only.');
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
