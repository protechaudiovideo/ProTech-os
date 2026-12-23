// Build the same private preview for staff, MCP and the worker. Only the existing
// email worker can send. A review or a prepared text is never a delivery request.
import { and, desc, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { COLLECTION_ACTIONS, collectionPolicy, type CollectionReview, type CollectionSubject } from '@shared/collections';
import {
  clientDocuments, customers, invoiceFollowUpControls, invoiceMilestones, invoiceReminders, invoices,
  type Invoice, type InvoiceMilestone, type InvoiceReminder,
} from '@shared/schema';
import type { Db } from '../db';
import { conflict, forbidden, notFound } from '../lib/http';
import { jobRef, localDate } from '../lifecycle/store';
import { normalizePhone } from '../autosms/parser';
import { deliveryState, unclearLegacy } from './delivery';
import { customerReview, invoiceIdentity } from './identity';
import { reminderPaused } from './follow-up';
import { milestoneEvidence } from './milestones';
import { kindForMilestone } from './invoices';

export type Subject = { subject: CollectionSubject; id: string };
export const subjectInput = z.object({ subject: z.enum(['invoices', 'milestones']), id: z.string().uuid() });

/** Native invoices own the reminder. External numbers use their milestone, never both. */
export async function openSubjects(db: Db) {
  return (await db.execute<Subject>(sql`
    select 'invoices' as subject, id from core.invoices
      where paid_cents < amount_cents and (
        (sent_at is not null and status in ('sent','partially_paid')) or
        (sent_at is null and status in ('issued','partially_paid') and (
          send_state in ('uncertain','sending') or
          (send_state='held' and send_detail ~ 'service refused it [(](0|408|5[0-9][0-9])[)]')
        ))
      )
    union all
    select 'milestones', m.id from core.invoice_milestones m
      where m.invoiced_at is not null and m.paid_at is null and m.archived_at is null
        and not exists (select 1 from core.invoices i where i.milestone_id=m.id and i.status <> 'void')
    order by id`)).rows;
}

async function loadOpen(db: Db, target: Subject, lock: boolean) {
  let inv: Invoice | undefined;
  let m: InvoiceMilestone | undefined;
  if (target.subject === 'invoices') {
    const query = db.select().from(invoices).where(eq(invoices.id, target.id));
    [inv] = await (lock ? query.for('update') : query);
    if (!inv || inv.amountCents <= inv.paidCents) return null;
    if (!inv.sentAt) {
      // The first delivery is in doubt. Put the invoice on the office list
      // without inventing a send date or starting a reminder clock.
      if (!['issued', 'partially_paid'].includes(inv.status) || deliveryState(inv) !== 'uncertain') return null;
      return { inv, m: undefined, sentAt: null, amountCents: inv.amountCents - inv.paidCents };
    }
    if (!['sent', 'partially_paid'].includes(inv.status)) return null;
    if (inv.kind === 'change_order') {
      if (!inv.changeOrderId || !inv.jobId) return null;
      const [signed] = await db.select({ id: clientDocuments.id }).from(clientDocuments).where(and(
        eq(clientDocuments.kind, 'change_order'), eq(clientDocuments.jobId, inv.jobId),
        eq(clientDocuments.refId, inv.changeOrderId), eq(clientDocuments.invoiceId, inv.id),
        isNotNull(clientDocuments.acceptedAt), isNotNull(clientDocuments.signedAt), isNull(clientDocuments.declinedAt),
      )).limit(1);
      if (!signed) return null;
    }
  }
  const milestoneId = inv ? inv.milestoneId : target.id;
  if (milestoneId) {
    const query = db.select().from(invoiceMilestones).where(eq(invoiceMilestones.id, milestoneId));
    [m] = await (lock && !inv ? query.for('update') : query);
    if (!m?.invoicedAt || m.paidAt || m.archivedAt) return null;
    if (!inv && (await db.select({ id: invoices.id }).from(invoices)
      .where(and(eq(invoices.milestoneId, m.id), ne(invoices.status, 'void'))).limit(1)).length) return null;
  }
  const sentAt = inv?.sentAt ?? m?.invoicedAt;
  const amountCents = inv ? inv.amountCents - inv.paidCents : m!.amountCents - (m!.paidCents ?? 0);
  if (!sentAt || amountCents <= 0) return null;
  return { inv, m, sentAt, amountCents };
}

// A possible reply calls for human review. Only read timestamps and explicit
// suppression signals. Never put message contents or phone numbers in tool output.
async function contactSignals(db: Db, customerId: string, jobId: string | null, phone: string | null,
  since: Date, invoiceNumber: string, today: string) {
  const routed = (await db.execute(sql`select to_regclass('core.sales_inquiries') is not null as available`)).rows[0]!.available;
  const [signal] = (await db.execute<{ contact: Date | null; stopped: boolean; contacted: boolean }>(sql`
    select (select date_trunc('milliseconds',max(at)) from (
      select occurred_at as at from core.timeline_events
        where customer_id=${customerId} and (project_id is null or project_id=${jobId})
          and kind in ('email','text','call') and title ~* '^(incoming|inbound|voicemail from|reply|re:|client replied|received)'
      ${phone ? sql`
        union all select created_at from autosms.inbound_messages where phone=${phone}
        union all select created_at from autosms.messages where direction='inbound' and phone=${phone}
      ` : sql``}
      ${routed ? sql`
        union all select received_at from core.sales_inquiries
          where customer_id=${customerId} and state in ('lead','project','service')
            and (project_id is null or project_id=${jobId})
      ` : sql``}
    ) signals where date_trunc('milliseconds',at) > ${since.toISOString()}::timestamptz and at <= now()) contact,
    exists(select 1 from autosms.opt_outs where phone=${phone}) stopped,
    (${invoiceNumber}::text <> '' and (
      exists(select 1 from autosms.messages where phone=${phone} and direction='outbound'
        and status in ('sent','delivered') and position(lower(${invoiceNumber}) in lower(body)) > 0
        and (coalesce(sent_at,created_at) at time zone 'America/New_York')::date=${today}::date)
      or exists(select 1 from core.timeline_events where customer_id=${customerId}
      and kind in ('email','text') and title ~* '(reminder|follow.up)'
      and position(lower(${invoiceNumber}) in lower(title)) > 0
      and (occurred_at at time zone 'America/New_York')::date=${today}::date))) contacted
  `)).rows;
  return signal!;
}

const amount = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const decisionRequired = (r: InvoiceReminder) => r.status === 'uncertain' ||
  (r.status === 'prepared' && Date.now() - r.preparedAt.valueOf() > 5 * 60_000) ||
  (r.status === 'held' && unclearLegacy(r.detail));

export async function inspectCollection(db: Db, target: Subject, today = localDate(), lock = false) {
  const open = await loadOpen(db, target, lock);
  if (!open) return null;
  const { inv, m, sentAt, amountCents } = open;
  const jobId = inv?.jobId ?? m?.jobId ?? null;
  const job = jobId ? await jobRef(db, jobId) : null;
  const customerId = inv?.customerId ?? job?.customerId;
  const [customer] = customerId ? await db.select({
    displayName: customers.displayName, firstName: customers.firstName, email: customers.email, mobile: customers.mobile,
    phone: customers.phone, active: customers.isActive, mergedIntoId: customers.mergedIntoId, removedAt: customers.removedAt,
  }).from(customers).where(eq(customers.id, customerId)) : [];
  const mobile = normalizePhone(customer?.mobile ?? '');
  const [control] = await db.select().from(invoiceFollowUpControls)
    .where(eq(inv ? invoiceFollowUpControls.invoiceId : invoiceFollowUpControls.milestoneId, target.id));
  const invoiceNumber = inv?.number ?? m?.invoiceNumber ?? '';
  const signals = customerId && sentAt ? await contactSignals(db, customerId, jobId, mobile ?? normalizePhone(customer?.phone ?? ''),
    control?.reviewedReplyAt && control.reviewedReplyAt > sentAt ? control.reviewedReplyAt : sentAt,
    invoiceNumber, today) : null;
  const rows = await db.select().from(invoiceReminders).where(or(
    inv ? eq(invoiceReminders.invoiceId, inv.id) : undefined,
    m ? eq(invoiceReminders.milestoneId, m.id) : undefined,
  )).orderBy(desc(invoiceReminders.preparedAt));
  const review = rows.find(decisionRequired);
  const earned = m ? await milestoneEvidence(db, m) : null;
  const due = inv ? inv.dueDate : earned?.date ?? null;
  const step = sentAt ? collectionPolicy({
    kind: inv?.kind ?? kindForMilestone({ trigger: earned!.trigger }), due, sent: localDate(sentAt), today,
    reviewed: new Set(rows.filter(r => r.status === 'reviewed').map(r => r.level)),
  }) : { action: 'invoice_delivery' as const, day: 0, level: 0, detail: 'Check delivery first.' };
  const event = review ?? rows.find(r => r.level === step.level || r.plannedOn === today);
  const emailStatus = event?.status ?? null;
  const view: CollectionReview = {
    ...target, ...step, jobId, milestoneId: m?.id ?? inv?.milestoneId ?? null, amountCents, today, invoiceNumber,
    customer: customer?.displayName ?? job?.name ?? 'Customer missing',
    url: inv ? '/invoices/' + inv.id : '/projects/' + jobId + '?tab=invoices',
    permission: !mobile ? 'unavailable' : signals?.stopped ? 'opted_out'
      : control?.permittedMobile === mobile ? 'confirmed' : 'needs_evidence',
    contactAt: signals?.contact ? new Date(signals.contact).toISOString() : null,
    eventId: event?.id ?? null, emailStatus, textStatus: event?.smsStatus ?? null,
    email: null, text: null, finished: false,
  };
  const context = { view, inv, m, event, due, mobile, customer, job, canPrepare: false };
  if (inv && !(await invoiceIdentity(db, inv))) {
    view.action = 'evidence';
    view.detail = customerReview;
    return context;
  }
  if (sentAt && review) {
    view.action = 'provider';
    view.detail = 'Delivery is unconfirmed. Check the email provider before any more reminders.';
    view.level = review.level;
    return context;
  }
  if (inv && ['sending', 'uncertain'].includes(deliveryState(inv))) {
    view.action = 'invoice_delivery';
    view.emailStatus = deliveryState(inv);
    view.detail = 'An invoice email is unconfirmed. Resolve delivery before any reminders.';
    return context;
  }
  if (await reminderPaused(db, inv ?? null, m ?? null, today)) {
    view.action = 'pause';
    view.detail = 'A payment, dispute, reply or promise is holding both channels.';
    return context;
  }
  if (signals?.contact) {
    view.action = 'reply';
    view.detail = 'A client contact was recorded after this invoice. Review it before following up.';
    return context;
  }
  if (!invoiceNumber || !customer?.active || customer.removedAt || customer.mergedIntoId ||
      (jobId && job?.customerId !== customerId) || (inv && job && !inv.customerId) ||
      rows.some(r => r.recipient && r.recipient.toLowerCase() !== customer.email?.toLowerCase()) ||
      (earned && (!earned.date || earned.date > today || (inv && inv.amountCents !== m?.amountCents)))) {
    view.action = 'evidence';
    view.detail = 'Review the client, agreed amount and work dates before contacting anyone.';
    return context;
  }
  if (signals?.contacted || (inv?.deliveryStartedAt && inv.sendState === 'sent' && localDate(inv.deliveryStartedAt) === today) ||
      rows.some(r => r.status === 'sent' && (r.level >= step.level ||
      (r.handledAt && localDate(r.handledAt) === today))) ||
      event?.status === 'reviewed' || (event && event.action !== step.action)) {
    view.finished = true;
    view.detail = 'A reminder or decision is already recorded. No repeat contact.';
    return context;
  }
  if (['waiting', 'grace'].includes(view.action)) return context;
  if (view.action === 'legacy_email' && event) {
    view.detail = event.status === 'prepared' ? 'Another worker has already claimed this email.' : event.detail ?? 'Already handled.';
    return context;
  }
  const hello = customer.firstName ? 'Hi ' + customer.firstName + ',' : 'Hello,';
  const reference = 'invoice ' + invoiceNumber + ' (' + amount(amountCents) + ')';
  if (view.action === 'personal') {
    view.email = hello + '\n\nI wanted to check in about ' + reference + '. Is there anything you need from me before payment? If you’ve already sent it, thank you.\n\nBen';
  } else if (view.action === 'progress_email' || view.action === 'progress_both') {
    view.email = hello + '\n\nJust checking in about ' + reference + '. If it’s already on the way, thank you. Please let us know if you have any questions.\n\nProTech Audio & Video';
    if (view.action === 'progress_both') {
      if (view.permission === 'confirmed') {
        view.text = hello + ' this is ProTech Audio & Video following up on invoice ' + invoiceNumber + '. Please let us know if you need anything.';
        view.textStatus = 'draft';
      } else view.textStatus = 'blocked';
    }
  }
  context.canPrepare = !event;
  return context;
}

export type CollectionContext = NonNullable<Awaited<ReturnType<typeof inspectCollection>>>;

/** No writing on reads. A worker and a logged-in review race on the same unique event. */
export async function prepareCollection(db: Db, ctx: CollectionContext, mail?: { subject: string; body: string }) {
  if (!ctx.canPrepare) return null;
  const { view: v, m, inv, customer } = ctx;
  const [event] = await db.insert(invoiceReminders).values({
    invoiceId: inv?.id ?? null, milestoneId: m?.id ?? null, jobId: v.jobId,
    plannedOn: v.today, action: v.action, level: v.level,
    status: mail ? 'prepared' : v.email ? 'draft' : 'review',
    subject: mail?.subject ?? null, body: mail?.body ?? v.email, recipient: mail ? customer?.email : null,
    smsStatus: v.textStatus, smsBody: v.text,
  }).onConflictDoNothing().returning();
  return event ?? null;
}

export async function collectionQueue(db: Db, today = localDate()) {
  const output: CollectionReview[] = [];
  for (const target of await openSubjects(db)) {
    const item = (await inspectCollection(db, target, today))?.view;
    if (item && !item.finished && !['waiting', 'pause', 'grace'].includes(item.action)) output.push(item);
  }
  const priority = (v: CollectionReview) => ['provider', 'invoice_delivery'].includes(v.action) ? 0 : v.action === 'owner' ? 1 :
    v.action === 'personal' ? 2 : v.action === 'installation' ? 3 : 4;
  return output.sort((a, b) => priority(a) - priority(b) || b.day - a.day);
}

export const collectionDecision = z.object({
  decision: z.enum(['contact_reviewed', 'sms_permitted', 'sms_revoked', 'provider_sent', 'provider_not_sent', 'reviewed']),
  expectedAction: z.enum(Object.keys(COLLECTION_ACTIONS) as [string, ...string[]]), mobile: z.string().max(32).optional(),
  today: z.iso.date(), level: z.number().int().nonnegative(), eventId: z.string().uuid().nullable(),
  contactAt: z.iso.datetime().nullable(), note: z.string().trim().min(5).max(500),
}).strict();

/** Session-only. This records evidence, with no dispatch, automatic suspension or repayment request. */
export async function decideCollection(db: Db, target: Subject, input: z.infer<typeof collectionDecision>, actor: { userId: string; isAdmin: boolean }) {
  const ctx = await inspectCollection(db, target, localDate(), true);
  if (!ctx) throw notFound('No open invoice for this review.');
  const { view, mobile } = ctx;
  if (view.action !== input.expectedAction || view.today !== input.today || view.level !== input.level || view.eventId !== input.eventId || view.contactAt !== input.contactAt)
    throw conflict('The reminder changed. Refresh and review the latest status.');
  const decision = input.decision;
  if (['provider_sent', 'provider_not_sent'].includes(decision) || (decision === 'reviewed' && (view.action === 'owner' || view.action === 'personal'))) {
    if (!actor.isAdmin) throw forbidden('This decision needs an administrator.');
  }
  if (decision === 'sms_permitted' || decision === 'sms_revoked' || decision === 'contact_reviewed') {
    if (decision === 'sms_permitted' && (view.finished || view.permission !== 'needs_evidence' || !mobile ||
      view.action !== 'progress_both' || normalizePhone(input.mobile ?? '') !== mobile))
      throw conflict('Review the client’s mobile number and text permission.');
    if (decision === 'sms_revoked' && view.permission !== 'confirmed') throw conflict('No current text permission.');
    if (decision === 'contact_reviewed' && (view.action !== 'reply' || !view.contactAt)) throw conflict('There is no new client contact.');
    const patch = decision === 'contact_reviewed'
      ? { reviewedReplyAt: new Date(view.contactAt!) }
      : { permittedMobile: decision === 'sms_permitted' ? mobile : null };
    const native = target.subject === 'invoices';
    await db.insert(invoiceFollowUpControls).values({
      ...(native ? { invoiceId: target.id } : { milestoneId: target.id }), ...patch,
    }).onConflictDoUpdate({ target: native ? invoiceFollowUpControls.invoiceId : invoiceFollowUpControls.milestoneId,
      set: { ...patch, updatedAt: new Date() } });
    if (decision === 'sms_permitted' || decision === 'sms_revoked') {
      // A saved draft must agree with the current number and suppression state.
      const refreshed = (await inspectCollection(db, target))?.view;
      const content = refreshed?.text ?? null;
      if (ctx.event?.status === 'draft')
        await db.update(invoiceReminders).set({ smsBody: content, smsStatus: content ? 'draft' : 'blocked' })
          .where(eq(invoiceReminders.id, ctx.event.id));
    }
    return;
  }
  if (decision === 'reviewed' && (view.finished || !['personal', 'installation', 'owner', 'weekend', 'dates', 'change_timing', 'final_timing', 'progress_email', 'progress_both'].includes(view.action)))
    throw conflict('Review the current reminder status first.');
  if (decision !== 'reviewed' && view.action !== 'provider') throw conflict('There is no unconfirmed email.');
  const event = ctx.event ?? await prepareCollection(db, ctx);
  if (!event) throw conflict('Another person handled this reminder. Refresh to review it.');
  const status = decision === 'provider_sent' ? 'sent' : 'reviewed';
  await db.update(invoiceReminders).set({
    status, handledAt: new Date(), detail: decision === 'provider_sent' ? 'Confirmed with the provider.' : 'Reviewed by the office.',
    review: { decision, byId: actor.userId, note: input.note, at: new Date().toISOString() },
  }).where(eq(invoiceReminders.id, event.id));
}
