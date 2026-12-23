// Staff API for invoices issued by ProTech OS and the payments ledger (docs/features/payments.md), mounted inside
// /api/money. Only admins and Account Balances users (seesFinances, MNY-002, D-39) see any of it; changes need a
// signed-in session (bots read only); refunds, voids, undoing a payment and the live switch are for admins.
import { Router, type Request } from 'express';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { customers, invoiceSchedules } from '@shared/schema';
import { INVOICE_KINDS, MANUAL_METHODS, paymentSettingsInput, PAYMENT_METHODS, PAYMENT_STATUSES } from '@shared/payments';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { jobOr404, localDate } from '../lifecycle/store';
import { randomToken } from '../lib/crypto';
import {
  appBaseUrl, invoiceViews, issue, kindForMilestone, listInvoices, loadInvoice, markSent, milestoneDueDate, recomputeInvoice, requestSendApproval, reviewInvoiceDelivery, scheduleContext, sendInvoice, voidInvoice,
} from './invoices';
import { loadMilestone } from './milestones';
import { getPaymentSettings, savePaymentSettings } from './payment-settings';
import { listPayments, paymentDetail, paymentsCsv, recordManualPayment, refundPayment, voidManualPayment, type PaymentFilters } from './payments';
import { runInvoiceAutomation } from './automation';
import { archiveReview, jobInvoiceHistory } from './job-archive';
import { stripeState } from './stripe';
import * as agent from './agent-views';
import { invoiceLedger } from './settlement';
import { cardFeeReview } from './card-fees';

const session = (p: Principal) => p.via === 'session';
const { staffFinance: finances, staffLedger: ledger } = agent;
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

async function billing(db: Db, f: { jobId?: string; customerId?: string }, token: boolean) {
  const list = await listInvoices(db, f);
  const pays = await listPayments(db, f);
  const live = list.filter((i) => i.status !== 'void');
  return {
    invoices: token ? list.map(agent.invoice) : list,
    payments: token ? pays.rows.map(agent.payment) : pays.rows,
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
    const p = currentPrincipal(req);
    need(ledger(p), 'Invoices are office only.');
    const q = z.object({ status: z.string().max(30).optional(), q: z.string().max(100).optional() }).parse(req.query);
    const rows = await listInvoices(db, { status: q.status || undefined, q: q.q || undefined });
    res.json({ invoices: p.via === 'token' ? rows.map(agent.invoice) : rows });
  });

  // @mcp skip Invoice issuance and delivery controls require a signed-in person. Agents can inspect money_invoices.
  r.post('/invoices', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office makes invoices.');
    const body = parseBody(z.object({
      jobId: z.string().uuid().nullable().optional(), customerId: z.string().uuid().nullable().optional(),
      kind: z.enum(INVOICE_KINDS).default('other'), label: z.string().trim().min(1).max(200), amountCents: cents, dueDate: dateStr.nullable().optional(),
      lines: z.array(z.object({ label: z.string().trim().min(1).max(200), amountCents: cents })).max(50).optional(),
      send: z.enum(['approval', 'now', 'none']).default('approval'), archiveReview: archiveReview.optional(),
    }), req);
    if (!body.jobId && !body.customerId) throw badRequest('Pick the job or the customer this invoice is for.');
    if (body.send === 'now' && !p.isAdmin) throw forbidden('Only Ben (an admin) sends invoices straight away; send it for approval instead.');
    const { invoice } = await issue(db, {
      sourceKey: `manual:${randomToken(12)}`, kind: body.kind, jobId: body.jobId ?? null, customerId: body.customerId ?? null, label: body.label,
      amountCents: body.amountCents, dueDate: body.dueDate ?? null, lines: body.lines, createdById: p.userId, autoSend: body.send === 'now',
      // "none": keep it issued; nothing is asked or sent (e.g. Ben hands the link over himself).
      dispatch: body.send !== 'none',
      archive: body.archiveReview && { req, review: body.archiveReview },
    });
    await audit(db, req, { module: 'crm', action: 'invoice.issued', entity: 'invoice', entityId: invoice.id, after: { number: invoice.number, kind: invoice.kind, amountCents: invoice.amountCents, send: body.send } });
    res.status(201).json((await invoiceViews(db, [invoice]))[0]);
  });

  // @mcp money_invoice_get
  r.get('/invoices/:id', async (req, res) => {
    const p = currentPrincipal(req);
    need(ledger(p), 'Invoices are office only.');
    const { invoice: inv, settlement } = await invoiceLedger(db, uuidParam.parse(req.params.id));
    const [view] = await invoiceViews(db, [inv]);
    if (p.via === 'token') {
      const items = await listPayments(db, { invoiceId: inv.id });
      res.json({
        invoice: { ...agent.invoiceDetail(view!), settlement }, payments: items.rows.map(agent.payment), schedule: await scheduleContext(db, inv.jobId),
        customer: null, delivery: null, permissions: { admin: false, office: false },
      });
      return;
    }
    const [c] = inv.customerId ? await db.select({ email: customers.email, firstName: customers.firstName }).from(customers).where(eq(customers.id, inv.customerId)) : [];
    res.json({
      delivery: p.isAdmin && session(p) ? {
        attemptId: inv.deliveryAttempt, recipient: inv.deliveryRecipient, providerId: inv.deliveryProviderId,
        startedAt: inv.deliveryStartedAt, earliest: localDate(inv.deliveryStartedAt ?? inv.issuedAt), today: localDate(),
      } : null,
      invoice: { ...view, settlement }, customer: c ?? null, payments: (await listPayments(db, { invoiceId: inv.id })).rows, schedule: await scheduleContext(db, inv.jobId),
      permissions: { admin: p.isAdmin && session(p), office: finances(p) && session(p) },
    });
  });

  // @mcp skip Invoice issuance and delivery controls require a signed-in person. Agents can inspect money_invoices.
  r.post('/invoices/:id/send', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office sends invoices.');
    const inv = await loadInvoice(db, uuidParam.parse(req.params.id));
    // Ben sends straight away; anyone else in the office asks Ben (the approvals inbox).
    const out = p.isAdmin ? (await sendInvoice(db, inv.id, { actorUserId: p.userId, auto: false })).result : await requestSendApproval(db, inv);
    await audit(db, req, { module: 'crm', action: p.isAdmin ? 'invoice.send' : 'invoice.send_requested', entity: 'invoice', entityId: inv.id, after: out });
    res.json({ ...out, invoice: (await invoiceViews(db, [await loadInvoice(db, inv.id)]))[0] });
  });

  // @mcp skip Only a signed-in administrator may verify a provider response. Read status via money_invoice_get.
  r.post('/invoices/:id/delivery-review', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only an administrator can verify invoice delivery.');
    const id = uuidParam.parse(req.params.id);
    const input = parseBody(z.object({
      attemptId: z.string().uuid().nullable(), deliveredOn: z.iso.date().nullable(),
      outcome: z.enum(['sent', 'not_sent']), note: z.string().trim().min(5).max(500),
    }).strict().refine(v => (v.outcome === 'sent') === !!v.deliveredOn, 'Include the delivery date only for a confirmed message.'), req);
    const row = await db.transaction(async tx => {
      const invoice = await reviewInvoiceDelivery(tx, id, p.userId, input);
      await audit(tx, req, { module: 'balances', action: 'invoice.delivery_review', entity: 'invoice', entityId: id, after: input });
      return invoice;
    });
    res.json({ state: row.sendState });
  });

  // @mcp skip Deliberate resend requires an administrator, a current recipient, a matching balance and an explicit reason.
  r.post('/invoices/:id/resend', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Only an administrator may send an additional invoice copy.');
    const id = uuidParam.parse(req.params.id);
    const input = parseBody(z.object({
      attemptId: z.string().uuid().nullable(), recipient: z.string().trim().email().max(320),
      balanceCents: cents, note: z.string().trim().min(5).max(500),
    }).strict(), req);
    const { result, invoice } = await sendInvoice(db, id, { actorUserId: p.userId, auto: false, resend: input });
    await audit(db, req, { module: 'balances', action: 'invoice.resend', entity: 'invoice', entityId: id,
      after: { priorAttemptId: input.attemptId, attemptId: invoice.deliveryAttempt, note: input.note, state: result.state } });
    res.json(result);
  });

  // @mcp skip Invoice issuance and delivery controls require a signed-in person. Agents can inspect money_invoices.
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

  // @mcp skip Only a signed-in office user can issue an earned invoice.
  r.post('/milestones/:id/issue', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office issues invoices.');
    const m = await loadMilestone(db, uuidParam.parse(req.params.id));
    const [s] = await db.select().from(invoiceSchedules).where(eq(invoiceSchedules.jobId, m.jobId));
    const due = await milestoneDueDate(db, m);
    const body = parseBody(z.object({ archiveReview: archiveReview.optional() }), req);
    const { invoice } = await issue(db, {
      sourceKey: `milestone:${m.id}`, kind: kindForMilestone(m), jobId: m.jobId, customerId: null, milestoneId: m.id, label: m.label, amountCents: m.amountCents,
      dueDate: due, createdById: p.userId,
      archive: body.archiveReview && { req, review: body.archiveReview },
      lines: [{ label: `${m.label} (${Number(m.percent)}%${s ? ` of $${(s.totalCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}` : ''})`, amountCents: m.amountCents }],
    });
    await audit(db, req, { module: 'crm', action: 'invoice.issued', entity: 'invoice', entityId: invoice.id, after: { number: invoice.number, milestoneId: m.id } });
    res.status(201).json((await invoiceViews(db, [invoice]))[0]);
  });

  // Whether the job's schedule issues invoices by itself (PAY-040).
  // @mcp skip Invoice issuance and delivery controls require a signed-in person. Agents can inspect money_invoices.
  r.put('/jobs/:id/auto-invoice', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p) && session(p), 'Only the office changes invoicing.');
    const job = await jobOr404(db, uuidParam.parse(req.params.id));
    const body = parseBody(z.object({ enabled: z.boolean() }), req);
    if (body.enabled && await jobInvoiceHistory(db, job.id))
      throw conflict('Review the earlier invoices and issue any new charge manually from this job.', 'archive_review');
    const [row] = await db.update(invoiceSchedules).set({ autoInvoice: body.enabled, updatedAt: new Date(), updatedById: p.userId }).where(eq(invoiceSchedules.jobId, job.id)).returning();
    if (!row) throw conflict('Set up the invoice schedule first.', 'no_schedule');
    await audit(db, req, { module: 'crm', action: 'invoice.auto_invoice_set', entity: 'job', entityId: job.id, after: body });
    const ran = body.enabled ? await runInvoiceAutomation(db, { jobId: job.id }) : null;
    res.json({ autoInvoice: row.autoInvoice, issued: ran?.issued.length ?? 0 });
  });

  // @mcp money_invoices money_payments
  r.get('/jobs/:id/billing', async (req, res) => {
    const p = currentPrincipal(req);
    need(ledger(p), 'Invoices are office only.');
    const job = await jobOr404(db, uuidParam.parse(req.params.id));
    const [s] = await db.select().from(invoiceSchedules).where(eq(invoiceSchedules.jobId, job.id));
    const history = agent.reads(p, 'crm') ? (await jobInvoiceHistory(db, job.id))?.history : undefined;
    res.set('Cache-Control', 'private, no-store').json({ history, ...(await billing(db, { jobId: job.id }, p.via === 'token')), autoInvoice: s?.autoInvoice ?? null, customerId: job.customerId });
  });

  // @mcp money_invoices money_payments
  r.get('/customers/:id/billing', async (req, res) => {
    const p = currentPrincipal(req);
    need(ledger(p), 'Invoices are office only.');
    res.json(await billing(db, { customerId: uuidParam.parse(req.params.id) }, p.via === 'token'));
  });

  // ---------- the ledger ----------

  // @mcp money_payments
  r.get('/payments', async (req, res) => {
    const p = currentPrincipal(req);
    need(ledger(p), 'Payments are office only.');
    const result = await listPayments(db, { ...filtersFrom(req), publicSearch: p.via === 'token' });
    res.json({ totals: result.totals, rows: p.via === 'token' ? result.rows.map(agent.payment) : result.rows, permissions: { admin: p.isAdmin && session(p), office: finances(p) && session(p) } });
  });

  // @mcp money_payments
  r.get('/payments.csv', async (req, res) => {
    const p = currentPrincipal(req);
    need(ledger(p), 'Payments are office only.');
    const { rows } = await listPayments(db, { ...filtersFrom(req), limit: 5000, publicSearch: p.via === 'token' });
    await audit(db, req, { module: 'crm', action: 'payments.exported', after: { rows: rows.length } });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="payments-${localDate()}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(paymentsCsv(p.via === 'token' ? rows.map(row => ({ ...row, methodDetail: null, providerRef: null })) : rows));
  });

  // @mcp money_payment_settings
  r.get('/payments/settings', async (req, res) => {
    const p = currentPrincipal(req);
    need(finances(p), 'Office only.');
    const state = await stripeState(db);
    const settings = await getPaymentSettings(db);
    if (p.via === 'token') { res.json(agent.paymentSettings(settings, state)); return; }
    res.json({ settings, cardFee: cardFeeReview(settings, state), stripe: state, webhookUrl: `${appBaseUrl()}/api/webhooks/stripe`, permissions: { admin: p.isAdmin && session(p) } });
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
    need(ledger(p), 'Payments are office only.');
    const detail = await paymentDetail(db, uuidParam.parse(req.params.id));
    res.json({ ...(p.via === 'token' ? agent.paymentRecord(detail) : detail), permissions: { admin: p.isAdmin && session(p) } });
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

