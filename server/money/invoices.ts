import { randomUUID } from 'node:crypto';
import { mayDeliver } from '../platform/delivery-controls';
// Invoices issued by ProTech OS (docs/features/payments.md PAY-001..PAY-012): numbered INV-1001…, one per source
// (milestone, change order, service, by hand), each with a private pay link for the client. Sending the invoice
// email waits for Ben's approval unless "Send invoices automatically" is on, and the email itself goes out only with
// "Email invoices" on, a send-from address and OUTBOUND_ENABLED=true; otherwise it is held with the reason.
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { customers, invoices, invoiceSchedules, payments, projects as coreProjects, type Invoice, type InvoiceLine, type InvoiceMilestone } from '@shared/schema';
import {
  creditedCents, formatInvoiceNumber, INVOICE_KIND_LABELS, INVOICE_KINDS, invoiceStatusFor, type InvoiceKindValue, type InvoiceStatus,
} from '@shared/payments';
import { realGreetingName } from '@shared/money';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { randomToken } from '../lib/crypto';
import { badRequest, conflict, notFound } from '../lib/http';
import { emailSender } from '../platform/email';
import { notify } from '../platform/notifications';
import { addTimeline } from '../crm/timeline';
import { adminIds } from '../lifecycle/approvals';
import { localDate, localTime } from '../lifecycle/store';
import { postInboxItem, registerInboxHandler, settleInboxByKey } from '../inbox/store';
import { onMilestoneApproved, recordPayment, requestInvoiceApproval } from './approvals';
import { emitInvoiceIssued, type InvoiceKind } from './events';
import { inspectCollection } from './collections';
import { beforeDelivery, checkAttempt, deliveryReceipt, deliveryState, lockInvoice, requireDeliveryIdle } from './delivery';
import { contractCapacity, requireSignedChange } from './contract-cap';
import { billingIdentities, billingIdentity, customerConflict, customerReview, invoiceIdentity, requireInvoiceIdentity } from './identity';
import { lockBillingJob } from './evidence';
import { reviewBeforeIssue, type SignedReview } from './job-archive';
import { checkMilestone, loadMilestone, lockMilestone, milestoneEvidence, milestoneViews, requireEarned, updateMilestone } from './milestones';
import { reminderPaused } from './follow-up';
import { earlierInstructions, getPaymentSettings } from './payment-settings';
import { getMoneySettings } from './reminders';
import { invoiceEmail } from './emails';

const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The public origin for links in emails and the pay link (APP_URL in production). */
export function appBaseUrl(): string {
  const e = env();
  if (e.APP_URL) return e.APP_URL.replace(/\/$/, '');
  const host = e.VERCEL_ENV === 'production' ? e.VERCEL_PROJECT_PRODUCTION_URL : e.VERCEL_BRANCH_URL ?? e.VERCEL_URL;
  return host ? `https://${host}` : 'http://localhost:5000';
}
export const payUrlFor = (token: string) => `${appBaseUrl()}/pay/${token}`;

export async function loadInvoice(db: Db, id: string): Promise<Invoice> {
  const [inv] = await db.select().from(invoices).where(eq(invoices.id, id));
  if (!inv) throw notFound('No such invoice.');
  return inv;
}

export async function loadMilestoneSafe(db: Db, id: string): Promise<InvoiceMilestone | null> {
  return loadMilestone(db, id).catch(() => null);
}

export async function invoiceByToken(db: Db, token: string): Promise<Invoice> {
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) throw notFound('This payment link is not valid.');
  const [inv] = await db.select().from(invoices).where(eq(invoices.payToken, token));
  if (!inv || !(await invoiceIdentity(db, inv))) throw notFound('This payment link is not valid. Ask ProTech for a new one.');
  return inv;
}

/** The next free INV- number (skips numbers already recorded on milestones from D-Tools or QuickBooks). */
async function allocateNumber(db: Db): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const [r] = (await db.execute<{ n: string }>(sql`select nextval('core.invoice_number_seq')::text as n`)).rows;
    const number = formatInvoiceNumber(Number(r!.n));
    const [used] = (await db.execute(sql`select 1 from core.invoices where number = ${number} union all select 1 from core.invoice_milestones where invoice_number = ${number} and archived_at is null limit 1`)).rows;
    if (!used) return number;
  }
  throw conflict('Could not find a free invoice number.');
}

async function customerOf(db: Db, customerId: string | null) {
  if (!customerId) return null;
  const [c] = await db.select({ id: customers.id, name: customers.displayName, firstName: customers.firstName, email: customers.email, active: customers.isActive, mergedIntoId: customers.mergedIntoId, removedAt: customers.removedAt }).from(customers).where(eq(customers.id, customerId));
  return c ?? null;
}

async function jobOf(db: Db, jobId: string | null) {
  if (!jobId) return null;
  const [j] = (await db.execute<{ id: string; name: string; number: string | null; customer_id: string | null }>(sql`select id, name, number, customer_id from core.projects where id = ${jobId}`)).rows;
  return j ?? null;
}

/** deposit on acceptance, final at substantial completion, progress otherwise. */
export function kindForMilestone(m: Pick<InvoiceMilestone, 'trigger'>): InvoiceKindValue {
  if (m.trigger === 'acceptance') return 'deposit';
  if (m.trigger === 'substantial_completion' || m.trigger === 'punch_complete') return 'final';
  return 'progress';
}

export interface IssueInput {
  sourceKey: string; kind: InvoiceKind; jobId: string | null; customerId: string | null; label: string; amountCents: number;
  dueDate?: string | null; milestoneId?: string | null; changeOrderId?: string | null; autoSend?: boolean;
  lines?: InvoiceLine[]; createdById?: string | null;
  /** false: issue only (nothing sent, nothing asked). */
  dispatch?: boolean;
  /** A worker must re-check auto-invoice and respect voids before allocating a new number. */
  automated?: boolean;
  archive?: SignedReview;
}

/**
 * Issues (creates and numbers) an invoice; idempotent per source key, and per milestone (one live invoice each).
 * Then sends it (autoSend) or asks Ben (the approvals inbox). Returns the invoice and whether it was new.
 */
export async function issue(db: Db, input: IssueInput): Promise<{ invoice: Invoice; created: boolean }> {
  const result = input.milestoneId || (input.jobId && (input.kind !== 'service' || input.sourceKey.startsWith('manual:')))
    ? await db.transaction(tx => issueRecord(tx, input))
    : await issueRecord(db, input);
  // Idempotent replays and races must not return a stale client's invoice.
  await requireInvoiceIdentity(db, result.invoice);
  if (!result.created) return result;
  const { invoice } = result;
  await emitInvoiceIssued(db, {
    invoiceId: invoice.id, number: invoice.number, kind: invoice.kind as InvoiceKind, jobId: invoice.jobId,
    customerId: invoice.customerId, amountCents: invoice.amountCents, dueDate: invoice.dueDate,
    issuedAt: invoice.issuedAt.toISOString(), milestoneId: invoice.milestoneId, changeOrderId: invoice.changeOrderId,
  });
  if (input.dispatch !== false) await dispatch(db, invoice, input.autoSend ?? (await getPaymentSettings(db)).autoSendInvoices);
  return { invoice: await loadInvoice(db, invoice.id), created: true };
}

async function issueRecord(db: Db, input: IssueInput): Promise<{ invoice: Invoice; created: boolean }> {
  if (!input.sourceKey.trim() || input.sourceKey.length > 200) throw badRequest('An invoice needs a source key.');
  if (!(INVOICE_KINDS as readonly string[]).includes(input.kind)) throw badRequest('Unknown invoice kind.');
  if (input.milestoneId && (input.kind === 'change_order' || input.changeOrderId || input.kind === 'service'))
    throw conflict('Changes and service work need separate invoices from project installments.', 'milestone_kind');
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) throw badRequest('An invoice must be more than $0.');
  if (input.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate)) throw badRequest('The due date must be yyyy-mm-dd.');

  const [same] = await db.select().from(invoices).where(eq(invoices.sourceKey, input.sourceKey));
  if (same) {
    if ((input.jobId && same.jobId !== input.jobId) || (input.customerId && same.customerId !== input.customerId) ||
      (input.milestoneId && same.milestoneId !== input.milestoneId) || (input.changeOrderId && same.changeOrderId !== input.changeOrderId))
      throw conflict('This reference belongs to another invoice.', 'invoice_mismatch');
    return { invoice: same, created: false };
  }
  let milestone: InvoiceMilestone | null = null;
  let paymentTerms: string | null | undefined;
  let dueDate = input.dueDate ?? localDate();
  let kind = input.kind;
  if (input.milestoneId) {
    const target = await loadMilestone(db, input.milestoneId);
    await lockBillingJob(db, target.jobId);
    milestone = await lockMilestone(db, input.milestoneId);
    const [live] = await db.select().from(invoices).where(and(eq(invoices.milestoneId, milestone.id), ne(invoices.status, 'void')));
    if (live) return { invoice: live, created: false };
    if (milestone.invoiceNumber || milestone.invoicedAt) throw conflict(`${milestone.label} was already invoiced${milestone.invoiceNumber ? ` as ${milestone.invoiceNumber}` : ''} outside ProTech OS.`, 'already_invoiced');
    if (milestone.paidAt) throw conflict(`${milestone.label} is already paid.`, 'paid');
    if (milestone.paidCents) throw conflict('Reconcile the existing direct payment before invoicing.', 'partial_payment');
    if (input.jobId && input.jobId !== milestone.jobId) throw badRequest('That milestone belongs to another job.');
    if (input.amountCents !== milestone.amountCents) throw conflict('Review the current installment amount before issuing.', 'milestone_changed');
    const earned = await requireEarned(db, milestone);
    dueDate = earned.date;
    kind = kindForMilestone({ trigger: earned.trigger });
    const [schedule] = await db.select().from(invoiceSchedules).where(eq(invoiceSchedules.jobId, milestone.jobId)).for('share');
    paymentTerms = schedule?.paymentTerms;
    if (input.automated && !schedule?.autoInvoice)
      throw conflict('Automatic invoicing is off for this job.', 'auto_invoice_off');
    if (input.automated || !input.createdById) {
      const [voided] = await db.select({ id: invoices.id }).from(invoices)
        .where(and(eq(invoices.milestoneId, milestone.id), eq(invoices.status, 'void'))).limit(1);
      if (voided) throw conflict('Review the voided invoice before reissuing manually.', 'voided_milestone');
    }
    const [unlinked] = await db.select({ id: invoices.id }).from(invoices).where(and(
      eq(invoices.jobId, milestone.jobId), eq(invoices.kind, kind), isNull(invoices.milestoneId), ne(invoices.status, 'void'),
    )).limit(1);
    if (unlinked) throw conflict('An existing invoice may cover this installment. Reconcile it before billing again.', 'unlinked_invoice');
  } else if (input.jobId && (kind !== 'service' || input.sourceKey.startsWith('manual:'))) {
    await lockBillingJob(db, input.jobId);
    const [schedule] = await db.select().from(invoiceSchedules).where(eq(invoiceSchedules.jobId, input.jobId));
    paymentTerms = schedule?.paymentTerms;
    if (kind === 'change_order') {
      const [raced] = await db.select().from(invoices).where(eq(invoices.sourceKey, input.sourceKey));
      if (raced && raced.jobId === input.jobId && raced.changeOrderId === input.changeOrderId)
        return { invoice: raced, created: false };
      await requireSignedChange(db, input.jobId, input.changeOrderId, input.sourceKey, input.amountCents);
    }
    if (schedule && ['other', 'change_order'].includes(kind)) {
      const capacity = await contractCapacity(db, input.jobId, schedule.totalCents);
      if (!capacity || capacity.uncertain || input.amountCents > capacity.unbilled)
        throw conflict('Review the signed total and prior invoices before billing this amount.', 'contract_limit');
    }
    if (schedule && ['deposit', 'progress', 'final'].includes(kind)) throw conflict('Issue this installment from the job’s payment schedule to avoid a duplicate.', 'milestone_required');
  }
  const jobId = input.jobId ?? milestone?.jobId ?? null;
  const job = await jobOf(db, jobId);
  if (jobId && !job) throw notFound('No such job.');
  if (job && input.customerId && job.customer_id !== input.customerId)
    throw conflict('The customer does not match the scheduled job.', 'customer_mismatch');
  const customerId = input.customerId ?? job?.customer_id ?? null;
  if (customerId && !(await customerOf(db, customerId))) throw notFound('No such customer.');

  if (jobId) {
    const owner = await billingIdentity(db, jobId);
    if (!owner.valid || owner.customerId !== customerId) throw customerConflict();
  }
  const lines: InvoiceLine[] = input.lines?.length ? input.lines : [{ label: input.label, amountCents: input.amountCents }];
  const linesTotal = lines.reduce((t, l) => t + l.amountCents, 0);
  if (linesTotal !== input.amountCents) throw badRequest(`The lines add up to ${usd(linesTotal)}, not ${usd(input.amountCents)}.`);
  // All manual job invoices and native installments, including automated
  // acceptance, pass the same check under the job lock. Ticket charges and
  // independently signed change orders have their own evidence and keys.
  const reviewed = jobId && (milestone || input.sourceKey.startsWith('manual:') || !['change_order','service'].includes(kind))
    ? await reviewBeforeIssue(db, jobId, input.automated ? null : input.createdById ?? null, input.archive)
    : null;
  // Null belongs to an earlier schedule. Undefined means a new standalone invoice.
  if (paymentTerms === null) paymentTerms = (await earlierInstructions(db)).terms;
  if (paymentTerms === undefined) paymentTerms = (await getPaymentSettings(db)).terms;
  const number = await allocateNumber(db);
  const [row] = await db.insert(invoices).values({
    number, sourceKey: input.sourceKey, kind, status: 'issued', jobId, customerId, milestoneId: milestone?.id ?? null,
    changeOrderId: input.changeOrderId ?? null, label: input.label.slice(0, 200), lines, amountCents: input.amountCents,
    dueDate, paymentTerms, payToken: randomToken(), createdById: input.createdById ?? null,
  }).onConflictDoNothing({ target: invoices.sourceKey }).returning();
  if (!row) {
    const [raced] = await db.select().from(invoices).where(eq(invoices.sourceKey, input.sourceKey));
    return { invoice: raced!, created: false };
  }
  if (reviewed) await reviewed(row.id);
  if (milestone) await updateMilestone(db, milestone.id, { invoiceNumber: number });
  if (customerId) {
    await addTimeline(db, {
      customerId, projectId: jobId, kind: 'note', module: 'money', sourceRef: `invoice-issued:${row.id}`,
      title: `Invoice ${number}: ${row.label}, ${usd(row.amountCents)}`, body: job ? job.name : null, actorUserId: input.createdById ?? null,
    });
  }
  return { invoice: row, created: true };
}

/** A new invoice goes out by itself (autoSend) or waits for Ben in the inbox. */
async function dispatch(db: Db, inv: Invoice, autoSend: boolean) {
  if (autoSend) await sendInvoice(db, inv.id, { actorUserId: null, auto: true });
  else await requestSendApproval(db, inv);
}

// ---------- approval (the inbox) ----------

export const invoiceSendKey = (invoiceId: string) => `invoice-send:${invoiceId}`;

registerInboxHandler('money.invoice_send', async ({ db, item, outcome, actor }) => {
  if (actor.kind !== 'person' || !actor.id) return { ok: false, error: 'Approve invoices signed in as yourself.' };
  const id = String(item.data.invoiceId);
  if (outcome === 'approved') {
    await requireInvoiceIdentity(db, await loadInvoice(db, id));
    await db.update(invoices).set({ approvedAt: new Date(), approvedById: actor.id, updatedAt: new Date() }).where(eq(invoices.id, id));
    await sendInvoice(db, id, { actorUserId: actor.id, auto: false });
  } else {
    await db.update(invoices).set({ sendState: 'none', sendDetail: 'Sent back by Ben.', updatedAt: new Date() }).where(beforeDelivery(id));
  }
});

/** Ben approved a milestone: its ProTech OS invoice (if any, not sent yet) goes out. */
onMilestoneApproved(async (db, m, userId) => {
  const [inv] = await db.select().from(invoices).where(and(eq(invoices.milestoneId, m.id), ne(invoices.status, 'void')));
  if (!inv || inv.sentAt || inv.status === 'paid') return;
  await requireInvoiceIdentity(db, inv);
  await db.update(invoices).set({ approvedAt: new Date(), approvedById: userId, updatedAt: new Date() }).where(eq(invoices.id, inv.id));
  await sendInvoice(db, inv.id, { actorUserId: userId, auto: false });
});

/** Puts an issued invoice in front of Ben (milestones: the milestone approval; others: an "invoice to send" item). */
export async function requestSendApproval(db: Db, inv: Invoice): Promise<{ state: string; detail: string | null }> {
  requireDeliveryIdle(inv);
  await requireInvoiceIdentity(db, inv);
  if (inv.sentAt) return { state: 'sent', detail: 'Already sent. Ask an administrator to send another copy.' };
  if (inv.milestoneId) {
    const m = await loadMilestone(db, inv.milestoneId);
    if (m.approvalStatus === 'approved') return (await sendInvoice(db, inv.id, { actorUserId: m.approvedById, auto: false })).result;
    if (m.approvalStatus !== 'pending') {
      const failed = (await checkMilestone(db, m)).filter((c) => !c.ok && c.key !== 'not_invoiced');
      if (failed.length) return hold(db, inv, `Fix before sending: ${failed.map((c) => c.detail).join(' ')}`, true);
      const row = await updateMilestone(db, m.id, { approvalStatus: 'pending', approvalRequestedAt: new Date(), approvalRequestedById: null, approvalNote: null });
      await requestInvoiceApproval(db, row);
    }
  } else {
    const c = await customerOf(db, inv.customerId);
    const job = await jobOf(db, inv.jobId);
    await postInboxItem(db, {
      type: 'invoice_send', dedupeKey: invoiceSendKey(inv.id), customerId: inv.customerId, coreProjectId: inv.jobId,
      title: `Send invoice ${inv.number} to ${c?.name ?? 'the client'}: ${inv.label}, ${usd(inv.amountCents)}`.slice(0, 300),
      body: `${job ? `${job.name}. ` : ''}Approve to email it with its pay link (only when invoice emails and sending are on; otherwise it is held and you can copy the link).`,
      evidenceUrl: `/invoices/${inv.id}`, source: 'money', createdBy: 'Invoicing', onAnswer: 'money.invoice_send', data: { invoiceId: inv.id },
    });
  }
  await db.update(invoices).set({ sendState: 'awaiting_approval', sendDetail: null, updatedAt: new Date() }).where(beforeDelivery(inv.id));
  return { state: 'awaiting_approval', detail: null };
}

async function hold(db: Db, inv: Invoice, why: string, tellAdmins: boolean) {
  await db.update(invoices).set({ sendState: 'held', sendDetail: why.slice(0, 500), updatedAt: new Date() }).where(beforeDelivery(inv.id));
  if (tellAdmins) {
    await notify(db, {
      userIds: await adminIds(db), module: 'crm', kind: 'invoice_held', title: `Invoice ${inv.number} is ready but was not emailed`,
      body: `${inv.label}, ${usd(inv.amountCents)}. ${why} You can copy its pay link from the invoice.`, url: `/invoices/${inv.id}`,
      dedupeKey: `invoice-held:${inv.id}:${why.slice(0, 40)}`,
    });
  }
  return { state: 'held', detail: why };
}

// ---------- sending ----------

type DeliveryOptions = {
  actorUserId: string | null;
  auto: boolean;
  resend?: { attemptId: string | null; recipient: string; balanceCents: number };
};

/** Claim inside a short transaction. The provider call happens after commit.
 * Duplicate invocations of the ordinary send action cannot send another copy. */
export async function sendInvoice(db: Db, id: string, opts: DeliveryOptions):
    Promise<{ invoice: Invoice; result: { state: string; detail: string | null } }> {
  const claim = await db.transaction(async tx => {
    const inv = await lockInvoice(tx, id);
    await requireInvoiceIdentity(tx, inv);
    if (inv.status === 'void') throw conflict('This invoice is void.', 'void');
    if (inv.status === 'paid') throw conflict('This invoice is already paid.', 'paid');
    if (inv.status === 'draft') throw conflict('This invoice is still a draft.', 'draft');
    requireDeliveryIdle(inv);
    if (inv.sentAt && !opts.resend)
      return { done: true as const, invoice: inv, result: { state: 'sent', detail: 'Already sent. No additional copy was sent.' } };
    if (inv.milestoneId) await requireInvoiceEvidence(tx, inv);
    if (await reminderPaused(tx, inv, inv.milestoneId ? await loadMilestone(tx, inv.milestoneId) : null, localDate()))
      throw conflict('Resolve the payment or contact hold before emailing this invoice.');
    const c = await customerOf(tx, inv.customerId);
    const job = await jobOf(tx, inv.jobId);
    if (opts.resend) {
      checkAttempt(inv, opts.resend.attemptId);
      if (opts.auto || !opts.actorUserId || !inv.sentAt || opts.resend.recipient !== c?.email ||
          opts.resend.balanceCents !== inv.amountCents - inv.paidCents)
        throw conflict('Review the current recipient and remaining balance before sending another copy.');
      const follow = await inspectCollection(tx, { subject: 'invoices', id });
      if (!follow || ['reply', 'pause', 'provider', 'evidence'].includes(follow.view.action))
        throw conflict('Resolve the payment or contact hold before sending another copy.');
    }
    const settings = await getPaymentSettings(tx);
    const money = await getMoneySettings(tx);
    const why = !c || !c.active || c.removedAt || c.mergedIntoId || (inv.jobId && job?.customer_id !== inv.customerId)
      ? 'Review the invoice customer and job.'
      : !c.email ? c.name + ' has no email address.'
      : !realGreetingName(c.firstName) ? 'Add the client’s first name on the customer before emailing this invoice.'
      : !settings.emailInvoices ? 'Emailing invoices is switched off (Payments → Settings).'
      : !outboundEnabled() ? 'Sending is off for ProTech OS (OUTBOUND_ENABLED).'
      : !money.fromEmail ? 'No send-from address is set (Invoices → Overdue reminders → Send from).'
      : null;
    const sender = !why && c?.email && await mayDeliver(tx, 'billing', c.email) ? emailSender() : null;
    if (!sender) {
      const reason = why ?? 'Email delivery is unavailable.';
      if (opts.resend) throw conflict(reason);
      const result = await hold(tx, inv, reason, opts.auto);
      return { done: true as const, invoice: await loadInvoice(tx, id), result };
    }
    const msg = invoiceEmail({
      number: inv.number, label: inv.label, amountCents: inv.amountCents, balanceCents: inv.amountCents - inv.paidCents,
      dueDate: inv.dueDate, firstName: c!.firstName!.trim(), jobName: job?.name ?? null, payUrl: payUrlFor(inv.payToken),
    });
    const attempt = randomUUID();
    const [claimed] = await tx.update(invoices).set({
      deliveryAttempt: attempt, deliveryStartedAt: new Date(), deliveryRecipient: c!.email!, deliveryProviderId: null,
      sendState: 'sending', sendDetail: null, updatedAt: new Date(),
    }).where(eq(invoices.id, id)).returning();
    return { done: false as const, invoice: claimed!, attempt, sender, message: { from: money.fromEmail, to: c!.email!, ...msg } };
  });
  if (claim.done) return { invoice: claim.invoice, result: claim.result };
  const { invoice, attempt, sender, message } = claim;
  // The provider key is also stable if processing crashes after acceptance.
  const out = await sender.send(message, 'invoice-email:' + id + ':' + (invoice.sendCount + 1))
    .catch(() => ({ ok: false, status: 0, id: undefined }));
  const receipt = deliveryReceipt(out);
  if (receipt.state !== 'sent') {
    const uncertain = receipt.state === 'uncertain';
    const detail = uncertain ? 'Verify this email with the provider before retrying.'
      : 'The email provider refused this request (' + out.status + ').';
    const state = uncertain ? 'uncertain' : invoice.sentAt ? 'sent' : 'held';
    const [current] = await db.update(invoices).set({
      sendState: state, sendDetail: detail, deliveryProviderId: receipt.providerId, updatedAt: new Date(),
    }).where(and(eq(invoices.id, id), eq(invoices.deliveryAttempt, attempt), eq(invoices.sendState, 'sending'))).returning();
    if (!current) throw conflict('The delivery record changed. Review it before taking another action.');
    await notify(db, {
      userIds: await adminIds(db), module: 'crm', kind: 'invoice_held', title: 'Review invoice ' + invoice.number + ' delivery',
      body: detail, url: '/invoices/' + id, dedupeKey: 'invoice-delivery:' + attempt,
    });
    return { invoice: current, result: { state: uncertain ? 'uncertain' : 'held', detail } };
  }
  const sent = await markSent(db, invoice, 'email', opts.actorUserId, { attemptId: attempt, providerId: receipt.providerId });
  return { invoice: sent, result: { state: 'sent', detail: null } };
}

type Receipt = { attemptId: string | null; providerId: string | null; verifiedAt?: Date };

export async function markSent(db: Db, inv: Invoice, via: 'email' | 'marked', actorUserId: string | null, receipt?: Receipt): Promise<Invoice> {
  return db.transaction(async tx => {
    const current = await lockInvoice(tx, inv.id);
    if (current.status === 'void') throw conflict('This invoice is void.', 'void');
    if (via === 'email') {
      if (!receipt) throw conflict('Missing the delivery record.');
      checkAttempt(current, receipt.attemptId);
      if (receipt.verifiedAt ? deliveryState(current) !== 'uncertain' : current.sendState !== 'sending')
        throw conflict('This delivery is already resolved. Refresh the invoice.');
    } else {
      requireDeliveryIdle(current);
      await requireInvoiceIdentity(tx, current);
      if (current.sentAt) return current;
      if (current.milestoneId) await requireInvoiceEvidence(tx, current);
    }
    const now = new Date();
    const sentAt = current.sentAt ?? receipt?.verifiedAt ?? now;
    const [row] = await tx.update(invoices).set({
      sentAt, sentVia: via, sendState: 'sent', sendDetail: null, sendCount: current.sendCount + (via === 'email' ? 1 : 0),
      deliveryProviderId: receipt?.providerId ?? null,
      status: invoiceStatusFor({ status: current.status as InvoiceStatus, amountCents: current.amountCents, sentAt }, current.paidCents),
      updatedAt: now,
    }).where(eq(invoices.id, current.id)).returning();
    if (current.milestoneId) {
      const m = await loadMilestone(tx, current.milestoneId);
      if (!m.invoicedAt) await updateMilestone(tx, m.id, { invoicedAt: sentAt, invoicedById: actorUserId, invoiceNumber: current.number });
    }
    await settleInboxByKey(tx, invoiceSendKey(current.id), 'Sent', undefined, 'answered');
    if (current.customerId && !current.sentAt) {
      await addTimeline(tx, {
        customerId: current.customerId, projectId: current.jobId, kind: via === 'email' ? 'email' : 'note', module: 'money',
        sourceRef: 'invoice-sent:' + current.id, title: 'Invoice ' + current.number + (via === 'email' ? ' emailed' : ' sent') + ' with its pay link',
        body: current.label + ', ' + usd(current.amountCents), actorUserId,
      });
    }
    return row!;
  });
}

/** An admin records the provider's outcome. This operation never dispatches an email. */
export async function reviewInvoiceDelivery(db: Db, id: string, actorId: string,
  input: { attemptId: string | null; deliveredOn: string | null }) {
  const inv = await lockInvoice(db, id);
  checkAttempt(inv, input.attemptId);
  if (deliveryState(inv) !== 'uncertain') throw conflict('This email is still in progress or has already been resolved.');
  if (input.deliveredOn) {
    const earliest = localDate(inv.deliveryStartedAt ?? inv.issuedAt);
    if (input.deliveredOn < earliest || input.deliveredOn > localDate())
      throw badRequest('The verified delivery date must be between the original request and today.');
    return markSent(db, inv, 'email', actorId, {
      attemptId: input.attemptId, providerId: inv.deliveryProviderId, verifiedAt: localTime(input.deliveredOn, 0),
    });
  }
  const [row] = await db.update(invoices).set({
    sendState: inv.sentAt ? 'sent' : 'held', sendDetail: 'Provider confirmed this request was never accepted.',
    updatedAt: new Date(),
  }).where(eq(invoices.id, id)).returning();
  return row!;
}

/** Listeners told when an invoice is voided in ProTech OS (QuickBooks voids its copy). Never throw into the caller. */
type VoidListener = (db: Db, invoiceId: string, reason: string) => Promise<void> | void;
const voidListeners: VoidListener[] = [];
export const onInvoiceVoided = (l: VoidListener) => { voidListeners.push(l); };

export async function voidInvoice(db: Db, id: string, reason: string, userId: string | null, opts: { fromQuickBooks?: boolean } = {}): Promise<Invoice> {
  const inv = await loadInvoice(db, id);
  if (inv.status === 'void') return inv;
  requireDeliveryIdle(inv);
  if (inv.paidCents > 0 || inv.pendingCents > 0) throw conflict('Payments were made on this invoice; refund them before voiding it.', 'has_payments');
  // The source key is freed (kept with a suffix), so the same source can be invoiced again with a new number.
  const [row] = await db.update(invoices).set({ status: 'void', voidedAt: new Date(), voidReason: reason, sendState: 'none', sourceKey: `${inv.sourceKey}#void:${inv.id}`, updatedAt: new Date() })
    .where(and(eq(invoices.id, id), eq(invoices.status, inv.status), eq(invoices.sendState, inv.sendState),
      inv.deliveryAttempt ? eq(invoices.deliveryAttempt, inv.deliveryAttempt) : isNull(invoices.deliveryAttempt),
      eq(invoices.paidCents, 0), eq(invoices.pendingCents, 0))).returning();
  if (!row) throw conflict('This invoice changed. Review payments and delivery before voiding it.');
  if (inv.milestoneId) {
    const m = await loadMilestone(db, inv.milestoneId).catch(() => null);
    if (m && m.invoiceNumber === inv.number && !m.paidAt) await updateMilestone(db, m.id, { invoiceNumber: null, invoicedAt: null, invoicedById: null, approvalStatus: 'none' });
  }
  await settleInboxByKey(db, invoiceSendKey(id), 'Voided', undefined, 'declined').catch(() => undefined);
  if (inv.customerId) await addTimeline(db, { customerId: inv.customerId, projectId: inv.jobId, kind: 'note', module: 'money', sourceRef: `invoice-void:${id}`, title: `Invoice ${inv.number} voided`, body: reason, actorUserId: userId });
  // A void read from QuickBooks is not sent back there.
  if (!opts.fromQuickBooks) for (const l of voidListeners) { try { await l(db, id, reason); } catch (err) { console.error('invoice void listener failed', err); } }
  return row!;
}

// ---------- paid / balance ----------

/**
 * Works out what the payments put toward the invoice, its status, and the milestone: fully paid → the milestone is
 * paid (MNY-024: "Deposit cleared" for the deposit); no longer fully paid (a refund) → the milestone's payment is undone.
 */
export async function recomputeInvoice(db: Db, id: string, actorUserId: string | null = null): Promise<Invoice> {
  const inv = await loadInvoice(db, id);
  const rows = await db.select().from(payments).where(and(eq(payments.invoiceId, id), isNull(payments.voidedAt)));
  const paid = rows.reduce((t, p) => t + creditedCents(p), 0);
  const pending = rows.filter((p) => p.status === 'pending').reduce((t, p) => t + p.appliedCents, 0);
  const status: InvoiceStatus = invoiceStatusFor(inv as { status: InvoiceStatus; amountCents: number; sentAt: Date | null }, paid);
  const nowPaid = status === 'paid';
  const [row] = await db.update(invoices).set({
    paidCents: paid, pendingCents: pending, status, paidAt: nowPaid ? inv.paidAt ?? new Date() : null, updatedAt: new Date(),
  }).where(eq(invoices.id, id)).returning();
  if (inv.milestoneId) {
    const m = await loadMilestone(db, inv.milestoneId).catch(() => null);
    if (m && nowPaid && !m.paidAt) {
      const last = rows.filter((p) => creditedCents(p) > 0).sort((a, b) => +b.receivedAt - +a.receivedAt)[0];
      if (!m.invoicedAt) await updateMilestone(db, m.id, { invoicedAt: new Date(), invoiceNumber: inv.number });
      await recordPayment(db, await loadMilestone(db, m.id), {
        paidOn: last ? localDate(last.receivedAt) : null, amountCents: paid, ref: `${inv.number}${last?.methodDetail ? ` · ${last.methodDetail}` : ''}`,
        source: last?.provider === 'stripe' ? 'stripe' : 'manual', actorUserId,
      });
    } else if (m && !nowPaid && m.paidAt && m.paidSource !== 'qbo') {
      await updateMilestone(db, m.id, { paidAt: null, paidCents: null, paidSource: null, paymentRef: null });
    }
  }
  return row!;
}

// ---------- views ----------

export interface InvoiceView {
  followUpHold: Invoice['followUpHold'];
  id: string; number: string; kind: string; kindLabel: string; status: string; label: string; lines: InvoiceLine[];
  amountCents: number; paidCents: number; pendingCents: number; balanceCents: number; dueDate: string | null; overdue: boolean; daysOverdue: number;
  issuedAt: Date; sentAt: Date | null; sentVia: string | null; sendState: string; sendDetail: string | null; paidAt: Date | null; voidedAt: Date | null; voidReason: string | null;
  jobId: string | null; jobName: string | null; customerId: string | null; customerName: string | null; milestoneId: string | null; changeOrderId: string | null;
  payUrl: string;
}

export async function invoiceViews(db: Db, rows: Invoice[], today = localDate()): Promise<InvoiceView[]> {
  if (!rows.length) return [];
  const jobIds = [...new Set(rows.map((r) => r.jobId).filter(Boolean))] as string[];
  const custIds = [...new Set(rows.map((r) => r.customerId).filter(Boolean))] as string[];
  const jobs = jobIds.length ? await db.select({ id: coreProjects.id, name: coreProjects.name }).from(coreProjects).where(inArray(coreProjects.id, jobIds)) : [];
  const custs = custIds.length ? await db.select({ id: customers.id, name: customers.displayName }).from(customers).where(inArray(customers.id, custIds)) : [];
  const owners = await billingIdentities(db, jobIds);
  const jn = new Map(jobs.map((j) => [j.id, j.name]));
  const cn = new Map(custs.map((c) => [c.id, c.name]));
  return rows.map((r) => {
    const owner = r.jobId ? owners.get(r.jobId) : null;
    const matched = !r.jobId || (owner?.valid && owner.customerId === r.customerId);
    const balance = r.status === 'void' ? 0 : Math.max(0, r.amountCents - r.paidCents);
    const overdue = !!r.sentAt && balance > r.pendingCents && !!r.dueDate && r.dueDate < today && r.status !== 'void' && r.status !== 'draft';
    return {
      followUpHold: r.followUpHold, id: r.id, number: r.number, kind: r.kind, kindLabel: INVOICE_KIND_LABELS[r.kind as InvoiceKindValue] ?? r.kind, status: r.status, label: r.label, lines: r.lines,
      amountCents: r.amountCents, paidCents: r.paidCents, pendingCents: r.pendingCents, balanceCents: balance, dueDate: r.dueDate, overdue,
      daysOverdue: overdue ? Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${r.dueDate}T12:00:00Z`)) / 86_400_000) : 0,
      issuedAt: r.issuedAt, sentAt: r.sentAt, sentVia: r.sentVia, sendState: deliveryState(r), sendDetail: !matched ? customerReview : deliveryState(r) === 'uncertain' ? 'Check the email provider before retrying.' : r.sendDetail, paidAt: r.paidAt, voidedAt: r.voidedAt, voidReason: r.voidReason,
      jobId: r.jobId, jobName: matched && r.jobId ? jn.get(r.jobId) ?? null : null, customerId: r.customerId, customerName: r.customerId ? cn.get(r.customerId) ?? null : null,
      milestoneId: r.milestoneId, changeOrderId: r.changeOrderId, payUrl: matched ? payUrlFor(r.payToken) : '',
    };
  });
}

export async function listInvoices(db: Db, f: { jobId?: string; customerId?: string; status?: string; q?: string; limit?: number; offset?: number } = {}) {
  const where = [];
  if (f.jobId) where.push(eq(invoices.jobId, f.jobId));
  if (f.customerId) where.push(eq(invoices.customerId, f.customerId));
  if (f.status === 'open') where.push(inArray(invoices.status, ['issued', 'sent', 'partially_paid']));
  else if (f.status) where.push(eq(invoices.status, f.status));
  if (f.q) {
    const like = `%${f.q.replace(/[%_]/g, '')}%`;
    where.push(sql`(${invoices.number} ilike ${like} or ${invoices.label} ilike ${like} or exists (select 1 from core.customers c where c.id = ${invoices.customerId} and c.display_name ilike ${like}) or exists (select 1 from core.projects p where p.id = ${invoices.jobId} and p.name ilike ${like}))`);
  }
  const rows = await db.select().from(invoices).where(where.length ? and(...where) : undefined).orderBy(desc(invoices.issuedAt), desc(invoices.id)).limit(f.limit ?? 200).offset(f.offset ?? 0);
  return invoiceViews(db, rows);
}

/** The job's payment schedule, for the invoice and its pay page ("payment schedule context"). */
export async function scheduleContext(db: Db, jobId: string | null) {
  if (!jobId) return null;
  const { schedule, milestones } = await milestoneViews(db, jobId);
  if (!schedule) return null;
  return {
    totalCents: schedule.totalCents, termsName: schedule.termsName,
    milestones: milestones.map((m) => ({ label: m.label, percent: m.percent, amountCents: m.amountCents, dueDate: m.dueDate, invoiceNumber: m.invoiceNumber, state: m.paidAt ? 'paid' : m.invoicedAt || m.invoiceNumber ? 'invoiced' : 'upcoming' })),
  };
}

/** The milestone's due date as worked out today (for automation and for the invoice's due date). */
export async function milestoneDueDate(db: Db, m: InvoiceMilestone): Promise<string | null> {
  return (await milestoneEvidence(db, m)).date;
}

export async function invoicesForMilestones(db: Db, milestoneIds: string[]) {
  if (!milestoneIds.length) return [];
  return db.select().from(invoices).where(and(inArray(invoices.milestoneId, milestoneIds), ne(invoices.status, 'void'))).orderBy(asc(invoices.issuedAt));
}

/** Re-check a previously issued installment before releasing a link. Delivery is separate from numbering. */
export async function requireInvoiceEvidence(db: Db, inv: Invoice) {
  if (!inv.milestoneId) return;
  const milestone = await loadMilestone(db, inv.milestoneId);
  const earned = await requireEarned(db, milestone);
  if (inv.amountCents !== milestone.amountCents || inv.kind !== kindForMilestone({ trigger: earned.trigger }) ||
    inv.jobId !== milestone.jobId || milestone.invoiceNumber !== inv.number)
    throw conflict('Review this invoice against the job’s current milestone.', 'invoice_mismatch');
}
