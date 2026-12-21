import './dtools-link';
import { archiveRoutes } from "./dtools-archive";
// REST for money (docs/features/money-service.md, MNY-xxx), mounted at /api/money. Who may do what is checked here:
//   finances  admins and Account Balances users (seesFinances): invoices, amounts, payments, QuickBooks, reminders
//   runsJobs  project managers and admins: closeout steps, labor budget, guide PDF
//   field     technicians and up: confirm a line installed (a person, on the Closeout tab)
//   approve   admins (Ben) in a signed-in session: invoice approval (until the inbox is wired), QuickBooks connect
// Technicians never get an amount from here; project managers get hours and closeout, not invoices (D-39).
import { actorFrom } from '../inbox/store';
import { invoiceKey, settleMoneyItem } from '../inbox/money';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { and, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { invoiceMilestones, invoiceReminders, payments } from '@shared/schema';
import { MANUAL_METHODS } from '@shared/payments';
import { atLeast } from '@shared/modules';
import { isFieldUser, runsJobs } from '@shared/lifecycle';
import { moneySettingsSchema, MILESTONE_TRIGGERS, seesFinances } from '@shared/money';
import { BILLING_PERIODS, PLAN_TIER_KEYS, type PlanTier } from '@shared/service';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, parseBody, uuidParam } from '../lib/http';
import { sealingConfigured } from '../lib/seal';
import { currentPrincipal, hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { addTimeline } from '../crm/timeline';
import { jobOr404, localDate } from '../lifecycle/store';
import { enrollPlan } from '../service/plans';
import { ensureSiteForJob } from '../service/sites';
import { decideInvoiceApproval, requestInvoiceApproval } from './approvals';
import {
  buildClientGuide, closeoutView, confirmLineInstalled, getCloseout, mark, saveCloseout, syncRegister, triggerFinalInvoice,
} from './closeout';
import { jobLabor, laborOverview, setJobBudget, untaggedHours } from './labor';
import { checkMilestone, createMilestoneSchedule, loadMilestone, lockMilestone, milestoneViews, proposalFacts, updateMilestone } from './milestones';
import { qboCallback, qboConnectUrl, qboDisconnect, qboStatus, syncQbo } from './qbo';
import { invoicesForMilestones, invoiceViews } from './invoices';
import { recordManualPayment, voidManualPayment } from './payments';
import { paymentsRoutes } from './payments-routes';
import { stripeState } from './stripe';
import { getMoneySettings, saveMoneySettings } from './reminders';
import { invoicesDueCard, openClocksCard, openTicketsCard, plansRenewingCard } from './today';

const session = (p: Principal) => p.via === 'session';
function need(ok: boolean, message?: string) {
  if (!ok) throw forbidden(message);
}
const crmView = (p: Principal) => atLeast(p.access.crm ?? 'none', 'view') && hasScope(p, 'crm', 'view');
const finances = (p: Principal) => seesFinances(p) && (p.via !== 'token' || hasScope(p, 'balances', 'view'));
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const httpsUrl = z.string().trim().max(1000).refine((v) => v === '' || /^https:\/\//i.test(v), 'Use an https:// link.');

export function moneyPermissions(p: Principal) {
  return { finances: seesFinances(p), runsJobs: runsJobs(p), field: isFieldUser(p), approve: p.isAdmin && session(p) };
}

async function jobParam(db: Db, req: Request) {
  return jobOr404(db, uuidParam.parse(req.params.id));
}

export function moneyRoutes(db: Db) {
  const r = Router();
  // Invoices issued by ProTech OS and the payments ledger (docs/features/payments.md).
  r.use(paymentsRoutes(db));
  r.use(archiveRoutes(db));

  // ---------- Invoices on a job ----------

  // @mcp money_milestones
  r.get('/jobs/:id/invoices', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && crmView(p), 'Invoices are office only.');
    const job = await jobParam(db, req);
    const view = await milestoneViews(db, job.id);
    const checks: Record<string, Awaited<ReturnType<typeof checkMilestone>>> = {};
    for (const m of view.milestones) if (!m.invoicedAt) checks[m.id] = await checkMilestone(db, await loadMilestone(db, m.id), job);
    const proposal = await proposalFacts(db, job.id);
    const [price] = (await db.execute(sql`select price_cents from core.projects where id = ${job.id}`)).rows as Array<{ price_cents: number | null }>;
    const issued = await invoiceViews(db, await invoicesForMilestones(db, view.milestones.map((m) => m.id)));
    res.json({
      ...view, checks, protechInvoices: Object.fromEntries(issued.map((i) => [i.milestoneId, { id: i.id, number: i.number, status: i.status, balanceCents: i.balanceCents, pendingCents: i.pendingCents, sendState: i.sendState, sendDetail: i.sendDetail, payUrl: i.payUrl }])), sources: { proposalCents: proposal?.totalCents ?? null, proposalNames: proposal?.names ?? [], proposalHasSchedule: !!proposal?.schedule, dtoolsCents: price?.price_cents != null ? Number(price.price_cents) : null },
      today: localDate(), permissions: moneyPermissions(p),
    });
  });

  r.put('/jobs/:id/invoices/schedule', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office sets up invoices.');
    const job = await jobParam(db, req);
    const body = parseBody(z.object({
      terms: z.enum(['standard', 'wholeHome', 'proposal', 'custom']).optional(),
      totalCents: z.number().int().positive().max(100_000_000_00).optional(),
      acceptedOn: dateStr.optional(),
      milestones: z.array(z.object({ label: z.string().trim().min(1).max(100), percent: z.number().positive().max(100), trigger: z.enum(MILESTONE_TRIGGERS).optional() })).min(1).max(10).optional(),
    }), req);
    const out = await createMilestoneSchedule(db, job.id, { ...body, userId: p.userId });
    await audit(db, req, { module: 'crm', action: 'invoice.schedule_set', entity: 'job', entityId: job.id, after: { terms: out.schedule.terms, totalCents: out.schedule.totalCents, milestones: out.milestones.length } });
    res.json(await milestoneViews(db, job.id));
  });

  r.patch('/milestones/:id', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office changes invoices.');
    const result = await db.transaction(async tx => {
      const m = await lockMilestone(tx, uuidParam.parse(req.params.id));
      const body = parseBody(z.object({
        label: z.string().trim().min(1).max(100).optional(), amountCents: z.number().int().min(0).max(100_000_000_00).optional(),
        dueDate: dateStr.nullable().optional(), trigger: z.enum(MILESTONE_TRIGGERS).optional(), invoiceUrl: httpsUrl.optional(),
      }), req);
      if (m.paidCents && (body.amountCents !== undefined || body.trigger !== undefined)) throw conflict('Reconcile payments before changing an amount or trigger.', 'has_payments');
      if (m.invoicedAt && (body.amountCents !== undefined || body.label !== undefined || body.trigger !== undefined)) throw conflict('This milestone is already invoiced; only its due date and link can change.', 'invoiced');
      const [own] = await invoicesForMilestones(tx, [m.id]);
      if (own && (body.amountCents !== undefined || body.trigger !== undefined)) throw conflict(`Invoice ${own.number} is already issued for this milestone; void it first to change the amount.`, 'invoiced');
      const patch: Partial<typeof invoiceMilestones.$inferInsert> = {};
      if (body.label !== undefined) patch.label = body.label;
      if (body.amountCents !== undefined) { patch.amountCents = body.amountCents; if (m.approvalStatus !== 'none') patch.approvalStatus = 'none'; }
      if (body.dueDate !== undefined) patch.dueDateManual = body.dueDate;
      if (body.trigger !== undefined) patch.trigger = body.trigger;
      if (body.invoiceUrl !== undefined) patch.invoiceUrl = body.invoiceUrl || null;
      const row = await updateMilestone(tx, m.id, patch);
      await audit(tx, req, { module: 'crm', action: 'invoice.milestone_updated', entity: 'invoice_milestone', entityId: m.id, before: { amountCents: m.amountCents, dueDate: m.dueDateManual, label: m.label }, after: body });
      return row;
    });
    res.json(result);
  });

  // @mcp money_milestone_check
  r.get('/milestones/:id/check', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p), 'Invoices are office only.');
    const m = await loadMilestone(db, uuidParam.parse(req.params.id));
    const checks = await checkMilestone(db, m, undefined, typeof req.query.invoiceNumber === 'string' ? req.query.invoiceNumber : null);
    res.json({ checks, ok: checks.every((c) => c.ok) });
  });

  r.post('/milestones/:id/request-approval', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office sends invoices for approval.');
    const m = await loadMilestone(db, uuidParam.parse(req.params.id));
    if (m.invoicedAt) throw conflict('This milestone is already invoiced.', 'invoiced');
    if (m.approvalStatus === 'pending') throw conflict('It is already waiting for Ben.', 'pending');
    const checks = await checkMilestone(db, m);
    const failed = checks.filter((c) => !c.ok);
    if (failed.length) {
      res.status(409).json({ error: `The pre-send check found ${failed.length === 1 ? 'a problem' : `${failed.length} problems`}: ${failed.map((c) => c.detail).join(' ')}`, code: 'check_failed', checks });
      return;
    }
    const row = await updateMilestone(db, m.id, { approvalStatus: 'pending', approvalRequestedAt: new Date(), approvalRequestedById: p.userId, approvalNote: null });
    const sent = await requestInvoiceApproval(db, row);
    await audit(db, req, { module: 'crm', action: 'invoice.approval_requested', entity: 'invoice_milestone', entityId: m.id, after: { amountCents: row.amountCents, channel: sent.channel } });
    res.json(row);
  });

  r.post('/milestones/:id/decide', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only Ben (an admin) approves invoices.');
    const body = parseBody(z.object({ decision: z.enum(['approve', 'decline']), note: z.string().trim().max(500).optional() }), req);
    const row = await decideInvoiceApproval(db, uuidParam.parse(req.params.id), body.decision, p.userId, body.note ?? null);
    await settleMoneyItem(db, invoiceKey(row.id), body.decision, actorFrom(p)).catch(() => undefined);
    await audit(db, req, { module: 'crm', action: `invoice.${body.decision}d`, entity: 'invoice_milestone', entityId: row.id, after: { note: body.note } });
    res.json(row);
  });

  r.post('/milestones/:id/invoiced', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office records invoices.');
    const body = parseBody(z.object({ invoiceNumber: z.string().trim().min(1).max(60), invoiceUrl: httpsUrl.optional(), override: z.string().trim().max(300).optional() }), req);
    const m = await loadMilestone(db, uuidParam.parse(req.params.id));
    const [own] = await invoicesForMilestones(db, [m.id]);
    if (own) throw conflict(`ProTech OS already issued invoice ${own.number} for this milestone.`, 'protech_invoice');
    const checks = await checkMilestone(db, m, undefined, body.invoiceNumber);
    if (!checks.find((c) => c.key === 'not_invoiced')!.ok) throw conflict(checks.find((c) => c.key === 'not_invoiced')!.detail, 'duplicate');
    const adminOverride = p.isAdmin && !!body.override;
    if (m.approvalStatus !== 'approved' && !adminOverride) throw conflict('Ben approves the invoice before it is recorded as sent.', 'not_approved');
    const failed = checks.filter((c) => !c.ok);
    if (failed.length && !adminOverride) throw conflict(`The pre-send check found a problem: ${failed.map((c) => c.detail).join(' ')}`, 'check_failed');
    const row = await updateMilestone(db, m.id, { invoiceNumber: body.invoiceNumber, invoiceUrl: body.invoiceUrl || null, invoicedAt: new Date(), invoicedById: p.userId });
    const job = await jobOr404(db, m.jobId);
    if (job.customerId) await addTimeline(db, { customerId: job.customerId, projectId: job.id, kind: 'note', module: 'money', sourceRef: `invoice:${m.id}`, title: `Invoice ${body.invoiceNumber}: ${m.label}`, body: job.name, actorUserId: p.userId });
    await audit(db, req, { module: 'crm', action: 'invoice.recorded', entity: 'invoice_milestone', entityId: m.id, after: { invoiceNumber: body.invoiceNumber, override: body.override ?? null } });
    res.json(row);
  });

  r.post('/milestones/:id/paid', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office records payments.');
    const body = parseBody(z.object({
      paidOn: dateStr.optional(), amountCents: z.number().int().positive().max(100_000_000_00).optional(), ref: z.string().trim().max(200).optional(),
      method: z.enum(MANUAL_METHODS).optional(),
    }), req);
    const m = await loadMilestone(db, uuidParam.parse(req.params.id));
    if (m.paidAt) throw conflict('This milestone is already paid.', 'paid');
    // MNY-024 goes through the payments ledger (PAY-031): with a ProTech OS invoice the payment goes toward it (the
    // milestone is paid once the invoice is); direct installments count toward the remaining milestone balance.
    const [own] = await invoicesForMilestones(db, [m.id]);
    const amount = body.amountCents ?? (own ? own.amountCents - own.paidCents - own.pendingCents : m.amountCents - (m.paidCents ?? 0));
    const payment = await recordManualPayment(db, { milestoneId: m.id, invoiceId: own?.id ?? null, amountCents: amount, method: body.method ?? 'check', receivedOn: body.paidOn ?? null, reference: body.ref ?? null, userId: p.userId });
    const result = await loadMilestone(db, m.id);
    await audit(db, req, { module: 'crm', action: result.paidAt ? 'invoice.paid' : 'invoice.payment_recorded', entity: 'invoice_milestone', entityId: m.id, after: { ...body, amountCents: payment.amountCents, paymentId: payment.id } });
    res.json(result);
  });

  r.delete('/milestones/:id/paid', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only an admin can undo a payment.');
    const result = await db.transaction(async tx => {
      const m = await lockMilestone(tx, uuidParam.parse(req.params.id));
      const [own] = await invoicesForMilestones(tx, [m.id]);
      const recorded = await tx.select().from(payments).where(and(isNull(payments.voidedAt), own ? or(eq(payments.invoiceId, own.id), eq(payments.milestoneId, m.id)) : eq(payments.milestoneId, m.id)));
      if (recorded.some((x) => x.provider === 'stripe' && x.status !== 'failed')) throw conflict('This was paid online; refund it on the Payments page instead.', 'paid_online');
      for (const x of recorded) await voidManualPayment(tx, x.id, p.userId, 'Payment undone on the job');
      const row = await updateMilestone(tx, m.id, { paidAt: null, paidCents: null, paidSource: null, paymentRef: null });
      await audit(tx, req, { module: 'crm', action: 'invoice.payment_undone', entity: 'invoice_milestone', entityId: m.id, before: { paidAt: m.paidAt, paidCents: m.paidCents } });
      return row;
    });
    res.json(result);
  });

  // ---------- Invoices overview, settings, QuickBooks ----------

  r.get('/overview', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p), 'Invoices are office only.');
    const today = localDate();
    const jobs = (await db.execute(sql`select s.job_id, s.total_cents, s.terms_name, p.name, c.display_name,
        coalesce(sum(m.amount_cents) filter (where m.invoiced_at is not null), 0)::bigint as invoiced,
        coalesce(sum(coalesce(m.paid_cents, m.amount_cents)) filter (where m.paid_at is not null), 0)::bigint as paid,
        count(m.id)::int as milestones, count(m.id) filter (where m.paid_at is not null)::int as paid_count
      from core.invoice_schedules s join core.projects p on p.id = s.job_id left join core.customers c on c.id = p.customer_id
      left join core.invoice_milestones m on m.job_id = s.job_id and m.archived_at is null
      group by s.job_id, s.total_cents, s.terms_name, p.name, c.display_name order by c.display_name nulls last, p.name`)).rows as Array<Record<string, unknown>>;
    const due = await invoicesDueCard(db, 30, today);
    const held = await db.select().from(invoiceReminders).where(eq(invoiceReminders.status, 'held'));
    const paidRecent = await db.select().from(invoiceMilestones).where(and(isNull(invoiceMilestones.archivedAt), isNotNull(invoiceMilestones.paidAt))).orderBy(sql`paid_at desc`).limit(10);
    res.json({
      jobs: jobs.map((j) => ({
        jobId: String(j.job_id), jobName: String(j.name), customerName: (j.display_name as string | null) ?? null, terms: String(j.terms_name),
        totalCents: Number(j.total_cents), invoicedCents: Number(j.invoiced), paidCents: Number(j.paid), outstandingCents: Number(j.invoiced) - Number(j.paid),
        milestones: Number(j.milestones), paidMilestones: Number(j.paid_count),
      })),
      due, heldReminders: held.length,
      recentPayments: paidRecent.map((m) => ({ id: m.id, jobId: m.jobId, label: m.label, paidAt: m.paidAt, paidCents: m.paidCents ?? m.amountCents, source: m.paidSource })),
      labor: await laborOverview(db), untagged: await untaggedHours(db, 30),
      qbo: await qboStatus(db), stripe: await (async () => { const st = await stripeState(db); return { state: st.ready ? st.mode : 'off', mode: st.mode, label: st.label }; })(), today, permissions: moneyPermissions(p),
    });
  });

  // @mcp money_reminder_settings
  r.get('/settings', async (req, res) => {
    need(finances(currentPrincipal(req)), 'Office only.');
    res.json(await getMoneySettings(db));
  });

  r.put('/settings', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Admins only.');
    const body = parseBody(moneySettingsSchema, req);
    const before = await getMoneySettings(db);
    await saveMoneySettings(db, body, p.userId);
    await audit(db, req, { module: 'crm', action: 'invoice.settings_updated', before, after: body });
    res.json(body);
  });

  // @mcp money_quickbooks_status
  r.get('/qbo/status', async (req, res) => {
    need(finances(currentPrincipal(req)), 'Office only.');
    res.json(await qboStatus(db));
  });

  r.post('/qbo/connect', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only an admin connects QuickBooks.');
    const url = await qboConnectUrl(db);
    await audit(db, req, { module: 'crm', action: 'qbo.connect_started' });
    res.json({ url });
  });

  r.get('/qbo/callback', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only an admin connects QuickBooks.');
    const q = z.object({ code: z.string().max(2000).optional(), state: z.string().max(200).optional(), realmId: z.string().max(100).optional() }).parse(req.query);
    try {
      await qboCallback(db, q, p.userId);
      await audit(db, req, { module: 'crm', action: 'qbo.connected', after: { realmId: q.realmId } });
      res.redirect('/invoices?qbo=connected');
    } catch {
      res.redirect('/invoices?qbo=failed');
    }
  });

  r.post('/qbo/disconnect', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only an admin disconnects QuickBooks.');
    await qboDisconnect(db);
    await audit(db, req, { module: 'crm', action: 'qbo.disconnected' });
    res.json(await qboStatus(db));
  });

  r.post('/qbo/sync', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Admins only.');
    res.json(await syncQbo(db));
  });

  // ---------- Labor variance ----------

  // @mcp money_job_labor
  r.get('/jobs/:id/labor', async (req, res) => {
    const p = currentPrincipal(req);
    need(crmView(p) && (runsJobs(p) || seesFinances(p)), 'Labor hours are for project managers and the office.');
    const job = await jobParam(db, req);
    res.json({ ...(await jobLabor(db, job.id)), permissions: moneyPermissions(p) });
  });

  r.put('/jobs/:id/labor/budget', async (req, res) => {
    const p = currentPrincipal(req);
    need(crmView(p) && (runsJobs(p) || seesFinances(p)) && session(p), 'Only a project manager or the office sets the labor budget.');
    const job = await jobParam(db, req);
    const body = parseBody(z.object({ budgetHours: z.number().positive().max(100_000).nullable(), note: z.string().trim().max(500).nullable().optional() }), req);
    await setJobBudget(db, job.id, body.budgetHours, body.note ?? null, p.userId);
    await audit(db, req, { module: 'crm', action: 'job.labor_budget_set', entity: 'job', entityId: job.id, after: body });
    res.json(await jobLabor(db, job.id));
  });

  // ---------- Closeout ----------

  // @mcp money_job_closeout
  r.get('/jobs/:id/closeout', async (req, res) => {
    const p = currentPrincipal(req);
    need(crmView(p) && (runsJobs(p) || isFieldUser(p)), 'The closeout is for the field team and project managers.');
    const job = await jobParam(db, req);
    res.json({ ...(await closeoutView(db, job.id)), sealing: sealingConfigured(), permissions: moneyPermissions(p) });
  });

  r.post('/jobs/:id/closeout/lines/:itemId/installed', async (req, res) => {
    const p = currentPrincipal(req);
    need(crmView(p) && isFieldUser(p) && session(p), 'Only a person on the team confirms equipment installed.');
    const job = await jobParam(db, req);
    const body = parseBody(z.object({ installed: z.boolean().default(true) }), req);
    const itemId = z.string().min(1).max(100).parse(req.params.itemId);
    const view = await confirmLineInstalled(db, job.id, itemId, { userId: p.userId, name: p.name }, body.installed);
    await audit(db, req, { module: 'projects', action: body.installed ? 'item.installed_confirmed' : 'item.installed_undone', entity: 'project_item', entityId: itemId, after: { jobId: job.id } });
    res.json({ ...view, sealing: sealingConfigured(), permissions: moneyPermissions(p) });
  });

  r.post('/jobs/:id/closeout/change-orders/ack', async (req, res) => {
    const p = currentPrincipal(req);
    need(crmView(p) && runsJobs(p) && session(p), 'Only a project manager or an admin can acknowledge open change orders.');
    const job = await jobParam(db, req);
    const body = parseBody(z.object({ note: z.string().trim().min(3).max(300) }), req);
    await saveCloseout(db, job.id, { changeOrdersAck: mark({ userId: p.userId, name: p.name }, body.note) });
    await audit(db, req, { module: 'crm', action: 'closeout.change_orders_acknowledged', entity: 'job', entityId: job.id, after: body });
    res.json({ ...(await closeoutView(db, job.id)), sealing: sealingConfigured(), permissions: moneyPermissions(p) });
  });

  r.post('/jobs/:id/closeout/register', async (req, res) => {
    const p = currentPrincipal(req);
    need(crmView(p) && runsJobs(p) && session(p), 'Only a project manager or an admin adds a job to the service register.');
    const job = await jobParam(db, req);
    const out = await syncRegister(db, job.id, { userId: p.userId, name: p.name });
    await audit(db, req, { module: 'service', action: 'site.register_synced', entity: 'service_site', entityId: out.site.id, after: { jobId: job.id, added: out.added, updated: out.updated } });
    res.json({ ...(await closeoutView(db, job.id)), added: out.added, updated: out.updated, sealing: sealingConfigured(), permissions: moneyPermissions(p) });
  });

  r.get('/jobs/:id/closeout/guide.pdf', async (req, res) => {
    const p = currentPrincipal(req);
    need(crmView(p) && runsJobs(p) && session(p), 'Only a project manager or an admin makes the client guide.');
    const job = await jobParam(db, req);
    const withSecrets = req.query.secrets === '1';
    if (withSecrets && !sealingConfigured()) throw badRequest('Logins cannot be read without DATA_ENCRYPTION_KEY.', 'not_configured');
    const pdf = await buildClientGuide(db, job.id, withSecrets);
    const c = await getCloseout(db, job.id);
    if (!c.guideMadeAt) await saveCloseout(db, job.id, { guideMadeAt: mark({ userId: p.userId, name: p.name }, withSecrets ? 'with logins' : undefined) });
    await audit(db, req, { module: 'crm', action: withSecrets ? 'closeout.guide_with_logins' : 'closeout.guide_made', entity: 'job', entityId: job.id });
    const name = `System guide - ${job.customerName ?? job.name}`.replace(/[^\w .-]+/g, '').slice(0, 80);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${name}.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(Buffer.from(pdf));
  });

  r.post('/jobs/:id/closeout/plan', async (req, res) => {
    const p = currentPrincipal(req);
    need(crmView(p) && runsJobs(p) && session(p), 'Only a project manager or an admin records the service plan.');
    const job = await jobParam(db, req);
    const body = parseBody(z.discriminatedUnion('decision', [
      z.object({ decision: z.literal('enrolled'), tier: z.enum(PLAN_TIER_KEYS as [PlanTier, ...PlanTier[]]), billingPeriod: z.enum(BILLING_PERIODS).default('annual'), startDate: dateStr.optional() }),
      z.object({ decision: z.literal('declined'), note: z.string().trim().max(300).optional() }),
    ]), req);
    if (body.decision === 'enrolled') {
      if (!job.customerId) throw badRequest('This job has no customer to enroll.');
      const site = await ensureSiteForJob(db, job.id, p.userId);
      const plan = await enrollPlan(db, { customerId: job.customerId, siteId: site.id, jobId: job.id, tier: body.tier, billingPeriod: body.billingPeriod, startDate: body.startDate ?? localDate(), userId: p.userId });
      await saveCloseout(db, job.id, { planDecision: { ...mark({ userId: p.userId, name: p.name }), decision: 'enrolled', planId: plan.id } });
      await audit(db, req, { module: 'service', action: 'plan.enrolled', entity: 'service_plan', entityId: plan.id, after: { tier: plan.tier, billingPeriod: plan.billingPeriod, jobId: job.id } });
    } else {
      await saveCloseout(db, job.id, { planDecision: { ...mark({ userId: p.userId, name: p.name }, body.note), decision: 'declined' } });
      await audit(db, req, { module: 'crm', action: 'closeout.plan_declined', entity: 'job', entityId: job.id, after: { note: body.note } });
    }
    res.json({ ...(await closeoutView(db, job.id)), sealing: sealingConfigured(), permissions: moneyPermissions(p) });
  });

  r.post('/jobs/:id/closeout/final-invoice', async (req, res) => {
    const p = currentPrincipal(req);
    need(crmView(p) && runsJobs(p) && session(p), 'Only a project manager or an admin triggers the final invoice.');
    const job = await jobParam(db, req);
    const body = parseBody(z.object({ override: z.string().trim().max(300).optional() }), req);
    const view = await triggerFinalInvoice(db, job.id, { userId: p.userId, name: p.name, isAdmin: p.isAdmin }, body.override);
    await audit(db, req, { module: 'crm', action: 'closeout.final_invoice_triggered', entity: 'job', entityId: job.id, after: { override: body.override ?? null } });
    res.json({ ...view, sealing: sealingConfigured(), permissions: moneyPermissions(p) });
  });

  // ---------- Today cards (for the lead's Today page; also handy for checks) ----------

  // @mcp core_today
  r.get('/today', async (req, res) => {
    const p = currentPrincipal(req);
    // Each card has separate role and scope requirements. A token never inherits
    // the owner's finance or payroll access simply by reaching this aggregate.
    const service = p.access.service ?? 'none';
    const scoped = (key: string) => p.via !== 'token' || hasScope(p, key, 'view');
    const canReadClient = p.via !== 'token' || crmView(p);
    const serviceAccess = canReadClient && scoped('service');
    res.json({
      invoicesDue: canReadClient && finances(p) ? await invoicesDueCard(db) : null,
      openTickets: serviceAccess && service !== 'none' ? await openTicketsCard(db) : null,
      plansRenewing: serviceAccess && (p.isAdmin || service === 'manage')
        ? (await plansRenewingCard(db)).map(x => finances(p) ? x : { ...x, priceCents: undefined }) : null,
      openClocks: scoped('timeclock') && (p.isAdmin || (p.access.timeclock ?? 'none') === 'manage') ? await openClocksCard(db) : null,
    });
  });

  return r;
}
