// Staff API for invoices issued by ProTech OS and the payments ledger (docs/features/payments.md), mounted inside
// /api/money. Only admins and Account Balances users (seesFinances, MNY-002, D-39) see any of it; changes need a
// signed-in session (bots read only); refunds, voids, undoing a payment and the live switch are for admins.
import { Router, type Request } from 'express';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { customers, invoiceSchedules } from '@shared/schema';
import { seesFinances } from '@shared/money';
import { INVOICE_KINDS, MANUAL_METHODS, paymentSettingsInput, PAYMENT_METHODS, PAYMENT_STATUSES } from '@shared/payments';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal, hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { jobOr404, localDate } from '../lifecycle/store';
import { randomToken } from '../lib/crypto';
import {
  appBaseUrl, invoiceViews, issue, kindForMilestone, listInvoices, loadInvoice, markSent, milestoneDueDate, recomputeInvoice, requestSendApproval, scheduleContext, sendInvoice, voidInvoice,
} from './invoices';
import { loadMilestone } from './milestones';
import { getPaymentSettings, savePaymentSettings } from './payment-settings';
import { listPayments, paymentDetail, paymentsCsv, recordManualPayment, refundPayment, voidManualPayment, type PaymentFilters } from './payments';
import { runInvoiceAutomation } from './automation';
import { stripeState } from './stripe';

const session = (p: Principal) => p.via === 'session';
const finances = (p: Principal) => seesFinances(p) && (p.via !== 'token' || hasScope(p, 'balances', 'view'));
function need(ok: boolean, message?: string) {
  if (!ok) throw forbidden(message);
}
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const cents = z.number().int().positive().max(100_000_000_00);

function filtersFrom(req: Request): PaymentFilters {
  const q = z.object({
    from: dateStr.optional(), to: dateStr.optional(), status: z.enum([...PAYMENT_STATUSES, 'voided']).optional(), method: z.enum(PAYMENT_METHODS).optional(),
    q: z.string().max(100).optional(), jobId: z.string().uuid().optional(), customerId: z.string().uuid().optional(), invoiceId: z.string().uuid().optional(),
  }).safeParse(Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === 'string' && v !== '')));
  if (!q.success) throw badRequest('Check the filters.');
  return q.data;
}

async function billing(db: Db, f: { jobId?: string; customerId?: string }) {
  const list = await listInvoices(db, f);
  const pays = await listPayments(db, f);
  const live = list.filter((i) => i.status !== 'void');
  return {
    invoices: list,
    payments: pays.rows,
    totals: {
      invoicedCents: live.reduce((t, i) => t + i.amountCents, 0), paidCents: live.reduce((t, i) => t + i.paidCents, 0),
      pendingCents: live.reduce((t, i) => t + i.pendingCents, 0), balanceCents: live.reduce((t, i) => t + i.balanceCents, 0),
      overdueCents: live.filter((i) => i.overdue).reduce((t, i) => t + i.balanceCents, 0),
      receivedCents: pays.totals.grossCents - pays.totals.refundedCents, feeCents: pays.totals.feeCents,
    },
  };
}

export function paymentsRoutes(db: Db) {
  const r = Router();

  // ---------- invoices ----------

  // @mcp money_invoices
  r.get('/invoices', async (req, res) => {
    need(finances(currentPrincipal(req)), 'Invoices are office only.');
    const q = z.object({ status: z.string().max(30).optional(), q: z.string().max(100).optional() }).parse(req.query);
    res.json({ invoices: await listInvoices(db, { status: q.status || undefined, q: q.q || undefined }) });
  });

  r.post('/invoices', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office makes invoices.');
    const body = parseBody(z.object({
      jobId: z.string().uuid().nullable().optional(), customerId: z.string().uuid().nullable().optional(),
      kind: z.enum(INVOICE_KINDS).default('other'), label: z.string().trim().min(1).max(200), amountCents: cents, dueDate: dateStr.nullable().optional(),
      lines: z.array(z.object({ label: z.string().trim().min(1).max(200), amountCents: cents })).max(50).optional(),
      send: z.enum(['approval', 'now', 'none']).default('approval'),
    }), req);
    if (!body.jobId && !body.customerId) throw badRequest('Pick the job or the customer this invoice is for.');
    if (body.send === 'now' && !p.isAdmin) throw forbidden('Only Ben (an admin) sends invoices straight away; send it for approval instead.');
    const { invoice } = await issue(db, {
      sourceKey: `manual:${randomToken(12)}`, kind: body.kind, jobId: body.jobId ?? null, customerId: body.customerId ?? null, label: body.label,
      amountCents: body.amountCents, dueDate: body.dueDate ?? null, lines: body.lines, createdById: p.userId, autoSend: body.send === 'now',
      // "none": keep it issued; nothing is asked or sent (e.g. Ben hands the link over himself).
      dispatch: body.send !== 'none',
    });
    await audit(db, req, { module: 'crm', action: 'invoice.issued', entity: 'invoice', entityId: invoice.id, after: { number: invoice.number, kind: invoice.kind, amountCents: invoice.amountCents, send: body.send } });
    res.status(201).json((await invoiceViews(db, [invoice]))[0]);
  });

  // @mcp money_invoice_get
  r.get('/invoices/:id', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p), 'Invoices are office only.');
    const inv = await loadInvoice(db, uuidParam.parse(req.params.id));
    const [view] = await invoiceViews(db, [inv]);
    const [c] = inv.customerId ? await db.select({ email: customers.email, firstName: customers.firstName }).from(customers).where(eq(customers.id, inv.customerId)) : [];
    res.json({
      invoice: view, customer: c ?? null, payments: (await listPayments(db, { invoiceId: inv.id })).rows, schedule: await scheduleContext(db, inv.jobId),
      permissions: { admin: p.isAdmin && session(p), office: finances(p) && session(p) },
    });
  });

  r.post('/invoices/:id/send', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office sends invoices.');
    const inv = await loadInvoice(db, uuidParam.parse(req.params.id));
    // Ben sends straight away; anyone else in the office asks Ben (the approvals inbox).
    const out = p.isAdmin ? (await sendInvoice(db, inv.id, { actorUserId: p.userId, auto: false })).result : await requestSendApproval(db, inv);
    await audit(db, req, { module: 'crm', action: p.isAdmin ? 'invoice.send' : 'invoice.send_requested', entity: 'invoice', entityId: inv.id, after: out });
    res.json({ ...out, invoice: (await invoiceViews(db, [await loadInvoice(db, inv.id)]))[0] });
  });

  r.post('/invoices/:id/mark-sent', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office marks invoices sent.');
    const inv = await loadInvoice(db, uuidParam.parse(req.params.id));
    if (inv.milestoneId && !p.isAdmin && inv.sendState !== 'held' && !inv.approvedAt) throw conflict('Ben approves this invoice before it goes to the client.', 'not_approved');
    const row = await markSent(db, inv, 'marked', p.userId);
    await audit(db, req, { module: 'crm', action: 'invoice.marked_sent', entity: 'invoice', entityId: inv.id });
    res.json((await invoiceViews(db, [row]))[0]);
  });

  r.post('/invoices/:id/void', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only an admin voids an invoice.');
    const body = parseBody(z.object({ reason: z.string().trim().min(3).max(300) }), req);
    const row = await voidInvoice(db, uuidParam.parse(req.params.id), body.reason, p.userId);
    await audit(db, req, { module: 'crm', action: 'invoice.voided', entity: 'invoice', entityId: row.id, after: body });
    res.json((await invoiceViews(db, [row]))[0]);
  });

  r.post('/invoices/:id/payments', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office records payments.');
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(z.object({
      amountCents: cents, method: z.enum(MANUAL_METHODS), receivedOn: dateStr.optional(), reference: z.string().trim().max(100).optional(), note: z.string().trim().max(500).optional(),
    }), req);
    const row = await recordManualPayment(db, { invoiceId: id, amountCents: body.amountCents, method: body.method, receivedOn: body.receivedOn ?? null, reference: body.reference ?? null, note: body.note ?? null, userId: p.userId });
    await audit(db, req, { module: 'crm', action: 'payment.recorded', entity: 'payment', entityId: row.id, after: { invoiceId: id, amountCents: body.amountCents, method: body.method } });
    res.status(201).json(row);
  });

  // Issue a milestone's invoice now, without waiting for its due point (it then goes to Ben or out, per the settings).
  r.post('/milestones/:id/issue', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office issues invoices.');
    const m = await loadMilestone(db, uuidParam.parse(req.params.id));
    const [s] = await db.select().from(invoiceSchedules).where(eq(invoiceSchedules.jobId, m.jobId));
    const due = await milestoneDueDate(db, m);
    const today = localDate();
    const { invoice } = await issue(db, {
      sourceKey: `milestone:${m.id}`, kind: kindForMilestone(m), jobId: m.jobId, customerId: null, milestoneId: m.id, label: m.label, amountCents: m.amountCents,
      dueDate: due && due > today ? due : today, createdById: p.userId,
      lines: [{ label: `${m.label} (${Number(m.percent)}%${s ? ` of $${(s.totalCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}` : ''})`, amountCents: m.amountCents }],
    });
    await audit(db, req, { module: 'crm', action: 'invoice.issued', entity: 'invoice', entityId: invoice.id, after: { number: invoice.number, milestoneId: m.id } });
    res.status(201).json((await invoiceViews(db, [invoice]))[0]);
  });

  // Whether the job's schedule issues invoices by itself (PAY-040).
  r.put('/jobs/:id/auto-invoice', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office changes invoicing.');
    const job = await jobOr404(db, uuidParam.parse(req.params.id));
    const body = parseBody(z.object({ enabled: z.boolean() }), req);
    const [row] = await db.update(invoiceSchedules).set({ autoInvoice: body.enabled, updatedAt: new Date(), updatedById: p.userId }).where(eq(invoiceSchedules.jobId, job.id)).returning();
    if (!row) throw conflict('Set up the invoice schedule first.', 'no_schedule');
    await audit(db, req, { module: 'crm', action: 'invoice.auto_invoice_set', entity: 'job', entityId: job.id, after: body });
    const ran = body.enabled ? await runInvoiceAutomation(db, { jobId: job.id }) : null;
    res.json({ autoInvoice: row.autoInvoice, issued: ran?.issued.length ?? 0 });
  });

  // @mcp money_invoices money_payments
  r.get('/jobs/:id/billing', async (req, res) => {
    need(finances(currentPrincipal(req)), 'Invoices are office only.');
    const job = await jobOr404(db, uuidParam.parse(req.params.id));
    const [s] = await db.select().from(invoiceSchedules).where(eq(invoiceSchedules.jobId, job.id));
    res.json({ ...(await billing(db, { jobId: job.id })), autoInvoice: s?.autoInvoice ?? null, customerId: job.customerId });
  });

  // @mcp money_invoices money_payments
  r.get('/customers/:id/billing', async (req, res) => {
    need(finances(currentPrincipal(req)), 'Invoices are office only.');
    res.json(await billing(db, { customerId: uuidParam.parse(req.params.id) }));
  });

  // ---------- the ledger ----------

  // @mcp money_payments
  r.get('/payments', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p), 'Payments are office only.');
    res.json({ ...(await listPayments(db, filtersFrom(req))), permissions: { admin: p.isAdmin && session(p), office: finances(p) && session(p) } });
  });

  r.get('/payments.csv', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p), 'Payments are office only.');
    const { rows } = await listPayments(db, { ...filtersFrom(req), limit: 5000 });
    await audit(db, req, { module: 'crm', action: 'payments.exported', after: { rows: rows.length } });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="payments-${localDate()}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(paymentsCsv(rows));
  });

  r.get('/payments/settings', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p), 'Office only.');
    const state = await stripeState(db);
    res.json({ settings: await getPaymentSettings(db), stripe: state, webhookUrl: `${appBaseUrl()}/api/webhooks/stripe`, permissions: { admin: p.isAdmin && session(p) } });
  });

  r.put('/payments/settings', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only an admin changes payment settings.');
    const body = parseBody(paymentSettingsInput, req);
    const before = await getPaymentSettings(db);
    const after = await savePaymentSettings(db, body, p.userId);
    await audit(db, req, { module: 'crm', action: 'payments.settings_updated', before, after });
    res.json(after);
  });

  // Live payments (PAY-052): an admin, signed in, who typed LIVE to confirm. Audited both ways.
  r.post('/payments/settings/live', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only an admin switches live payments.');
    const body = parseBody(z.object({ enabled: z.boolean(), confirm: z.string().optional() }), req);
    if (body.enabled && body.confirm !== 'LIVE') throw badRequest('Type LIVE to confirm that real cards and bank accounts will be charged.', 'confirm_needed');
    const before = await getPaymentSettings(db);
    await savePaymentSettings(db, { livePayments: body.enabled }, p.userId);
    await audit(db, req, { module: 'crm', action: body.enabled ? 'payments.live_on' : 'payments.live_off', before: { livePayments: before.livePayments }, after: { livePayments: body.enabled } });
    res.json({ settings: await getPaymentSettings(db), stripe: await stripeState(db) });
  });

  // @mcp money_payment_get
  r.get('/payments/:id', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p), 'Payments are office only.');
    res.json({ ...(await paymentDetail(db, uuidParam.parse(req.params.id))), permissions: { admin: p.isAdmin && session(p) } });
  });

  r.post('/payments/:id/refund', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only an admin refunds a payment.');
    const body = parseBody(z.object({ amountCents: cents, reason: z.string().trim().max(300).optional(), confirm: z.literal(true) }), req);
    const row = await refundPayment(db, uuidParam.parse(req.params.id), { amountCents: body.amountCents, reason: body.reason ?? null, userId: p.userId });
    await audit(db, req, { module: 'crm', action: 'payment.refunded', entity: 'payment', entityId: row.id, after: { amountCents: body.amountCents, reason: body.reason ?? null } });
    res.json(await paymentDetail(db, row.id));
  });

  r.delete('/payments/:id', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only an admin undoes a payment.');
    const body = z.object({ note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
    const row = await voidManualPayment(db, uuidParam.parse(req.params.id), p.userId, body.note ?? null);
    await audit(db, req, { module: 'crm', action: 'payment.undone', entity: 'payment', entityId: row.id, after: body });
    res.json(await paymentDetail(db, row.id));
  });

  // Recompute an invoice's paid amount from the ledger (a repair tool for admins).
  r.post('/invoices/:id/recompute', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Admins only.');
    const row = await recomputeInvoice(db, uuidParam.parse(req.params.id), p.userId);
    res.json((await invoiceViews(db, [row]))[0]);
  });

  return r;
}

