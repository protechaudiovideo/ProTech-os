import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { deliveryRecipient, type DeliveryReview } from '@shared/client-delivery';
import { smsOutcome } from '@shared/autosms/delivery';
import { changeOrders, clientDocuments, clientSends, smsMessages, type ClientDocument, type ClientSend } from '@shared/schema';
import type { Db } from '../../db';
import { badRequest, conflict, notFound } from '../../lib/http';
import { emailSender } from '../../platform/email';
import { mayDeliver } from '../../platform/delivery-controls';

export const checkDelivery = 'Delivery is uncertain. Do not resend until the provider confirms the outcome.';
type Intent = 'release' | 'thanks';
type Draft = { channel: 'email' | 'sms'; recipient: string; subject?: string; body: string };
const key = (channel: string, recipient: string) => channel + ':' + deliveryRecipient(channel, recipient);
const receiptColumns = {
  id: clientSends.id, channel: clientSends.channel, recipient: clientSends.recipient, createdAt: clientSends.createdAt,
  status: clientSends.status, providerId: clientSends.providerId, checkedAt: clientSends.checkedAt, intent: clientSends.intent,
  sentById: clientSends.sentById, reminder: clientSends.reminder, subject: clientSends.subject,
};
type Receipt = Pick<ClientSend, keyof typeof receiptColumns>;
const intentOf = (row: Receipt) => row.intent ?? (!row.sentById && !row.reminder && row.subject?.startsWith('Thank you:') ? 'thanks' : 'release');

// A failed legacy request could have timed out after acceptance. No new
// timestamp, edited message, or subsequent held attempt can release it.
function review(row: Receipt): DeliveryReview | null {
  if (!row.recipient || (row.channel !== 'email' && row.channel !== 'sms')) return null;
  const status = (row.status === 'failed' && !row.intent && !row.checkedAt) || (row.status === 'sent' && !row.providerId?.trim())
    ? 'uncertain' : row.status;
  if (status !== 'sending' && status !== 'uncertain' && status !== 'queued' && status !== 'sent' && status !== 'failed') return null;
  const blocked = status === 'sending' || status === 'queued' || status === 'uncertain';
  return { id: row.id, channel: row.channel, recipient: deliveryRecipient(row.channel, row.recipient),
    status, blocked, canCheck: blocked && (row.channel === 'sms' ? !!row.intent : !!row.providerId?.trim()),
    createdAt: row.createdAt.toISOString() };
}

// An unresolved provider attempt takes precedence over a later submission
// from an older build. A held reminder records office work only.
function latest(rows: Receipt[], intent: Intent) {
  const byRecipient = new Map<string, DeliveryReview>();
  for (const row of rows) {
    if (intentOf(row) !== intent) continue;
    const item = review(row);
    if (!item) continue;
    const id = key(item.channel, item.recipient);
    const previous = byRecipient.get(id);
    if (!previous || (!previous.blocked && item.blocked)) byRecipient.set(id, item);
  }
  return byRecipient;
}

const history = (db: Db, documentId: string) => db.select(receiptColumns).from(clientSends)
  .where(and(eq(clientSends.documentId, documentId), inArray(clientSends.status, ['sending','queued','uncertain','sent','failed'])))
  .orderBy(desc(clientSends.createdAt), desc(clientSends.id));

export async function deliveryReviews(db: Db, d: ClientDocument | null) {
  if (!d) return [];
  return [...latest(await history(db, d.id), 'release').values()];
}

/** Read only the recorded state. Never return a destination, document link,
 * approval id or provider reference to a tool caller. */
export async function deliveryStates(db: Db, kind: 'proposal' | 'change_order', refs: string[], jobId?: string) {
  const states = new Map<string, { channel: string; status: string; heldForVerification: boolean }[]>();
  if (!refs.length) return states;
  const rows = await db.select({ ref: clientDocuments.refId, attempt: receiptColumns })
    .from(clientDocuments).innerJoin(clientSends, and(eq(clientSends.documentId, clientDocuments.id),
      eq(clientSends.jobId, clientDocuments.jobId)))
    .where(and(eq(clientDocuments.kind,kind), inArray(clientDocuments.refId,refs),
      jobId ? eq(clientDocuments.jobId,jobId) : undefined,
      inArray(clientSends.status, ['sending','queued','uncertain','sent','failed'])))
    .orderBy(desc(clientSends.createdAt), desc(clientSends.id));
  const grouped = new Map<string, Receipt[]>();
  for (const row of rows) {
    const attempts = grouped.get(row.ref) ?? [];
    attempts.push(row.attempt);
    grouped.set(row.ref, attempts);
  }
  for (const ref of refs) {
    const values = latest(grouped.get(ref) ?? [], 'release');
    states.set(ref, Array.from(values.values(), ({ channel, status, blocked }) => ({ channel, status, heldForVerification: blocked })));
  }
  return states;
}

/** Reserve every selected destination in one transaction. The next request
 * sees the claim even if the process dies just after the provider call. */
export async function reserveDelivery(db: Db, doc: ClientDocument, drafts: Draft[], intent: Intent,
  userId: string | null, reviewed: string[] = []) {
  return db.transaction(async tx => {
    const [d] = await tx.select().from(clientDocuments).where(eq(clientDocuments.id, doc.id)).for('update');
    if (!d || d.jobId !== doc.jobId || d.customerId !== doc.customerId || d.refId !== doc.refId || d.declinedAt ||
        (intent === 'release' ? !userId || d.signedAt || d.acceptedAt : !d.acceptedAt || !d.signedAt)) {
      throw conflict('The original document changed. Reopen it before continuing.');
    }
    const prior = latest(await history(tx, d.id), intent);
    const used = new Set<string>();
    const approvals = new Set(reviewed);
    const values = drafts.map(draft => {
      const recipient = deliveryRecipient(draft.channel, draft.recipient);
      const address = key(draft.channel, recipient);
      if (used.has(address)) throw badRequest('Choose each recipient only once.');
      used.add(address);
      const prev = prior.get(address);
      if (prev?.blocked) throw conflict(prev.status === 'queued'
        ? 'This text is awaiting approval in Auto SMS. Do not send a second copy.' : checkDelivery, 'delivery_unknown');
      if (prev && (intent !== 'release' || !approvals.delete(prev.id))) {
        throw conflict('Review the last attempt for this recipient and confirm the resend.', 'resend_review');
      }
      return { ...draft, recipient, documentId: doc.id, jobId: doc.jobId, intent, sentById: userId,
        retryOf: prev?.id ?? null, status: 'sending', detail: 'Awaiting a provider receipt. Do not resend.',
        createdAt: sql`clock_timestamp()` };
    });
    if (approvals.size || reviewed.length !== new Set(reviewed).size) throw conflict('The delivery review changed. Check the latest attempt again.', 'resend_review');
    return tx.insert(clientSends).values(values).returning();
  });
}

type Outcome = { status: 'sent' | 'failed' | 'queued' | 'held' | 'skipped' | 'uncertain'; providerId?: string | null; detail?: string | null };

export async function finishDelivery(db: Db, row: ClientSend, result: Outcome, verified = false) {
  return db.transaction(async tx => {
    const [send] = await tx.update(clientSends).set({ status: result.status, detail: result.detail ?? null,
      providerId: result.providerId ?? row.providerId, ...(verified ? { checkedAt: new Date() } : {}) })
      .where(and(eq(clientSends.id,row.id), eq(clientSends.status,row.status),
        eq(clientSends.documentId,row.documentId), eq(clientSends.jobId,row.jobId), eq(clientSends.channel,row.channel),
        eq(clientSends.recipient,row.recipient!), sql`${clientSends.providerId} is not distinct from ${row.providerId}`,
        sql`${clientSends.body} is not distinct from ${row.body}`)).returning();
    if (!send) throw conflict('The delivery history changed. Check the latest result.');
    if (send.status !== 'sent' || intentOf(send) !== 'release' || send.reminder) return send;
    const at = send.createdAt.toISOString();
    const [doc] = await tx.update(clientDocuments).set({
      firstSentAt: sql`least(${clientDocuments.firstSentAt}, ${at})`,
      lastSentAt: sql`greatest(${clientDocuments.lastSentAt}, ${at})`,
      sentById: sql`case when ${clientDocuments.lastSentAt} > ${at} then ${clientDocuments.sentById} else ${send.sentById}::uuid end`,
      updatedAt: new Date(),
    }).where(and(eq(clientDocuments.id, send.documentId),eq(clientDocuments.jobId, send.jobId))).returning();
    if (!doc) throw conflict('The original job changed. Verify the receipt before continuing.');
    if (doc.changeOrderId) {
      await tx.update(changeOrders).set({ sentAt: send.createdAt, sentById: send.sentById, updatedAt: new Date() })
        .where(and(eq(changeOrders.id, doc.changeOrderId), eq(changeOrders.jobId, doc.jobId), eq(changeOrders.status, 'sent'), isNull(changeOrders.sentAt)));
    }
    return send;
  });
}

/** A lookup can settle a saved attempt. It can never send, accept a caller's
 * provider ID, or count a missing receipt as permission to retry. */
export async function verifyDelivery(db: Db, doc: ClientDocument, attemptId: string) {
  const [row] = await db.select().from(clientSends).where(and(eq(clientSends.documentId,doc.id),
    eq(clientSends.jobId,doc.jobId),eq(clientSends.id,attemptId)));
  if (!row?.recipient || intentOf(row) !== 'release') throw notFound('Message not found.');
  if (!review(row)?.canCheck) throw conflict('No verifiable receipt is available for this message.');
  let result: Outcome | undefined;
  if (row.channel === 'email' && row.providerId) {
    const sender = await mayDeliver(db, 'portal', row.recipient) ? emailSender() : null;
    const response = await sender?.status(row.providerId).catch(() => null);
    const event = response?.ok && response.lastEvent?.toLowerCase();
    if (event && ['delivered','sent','opened','clicked'].includes(event)) result = { status: 'sent' };
    if (event && ['bounced','failed','suppressed','complained'].includes(event)) result = { status: 'failed', detail: 'Email failed. Check the recipient before resending.' };
  } else if (row.channel === 'sms') {
    const [sms] = await db.select().from(smsMessages).where(eq(smsMessages.dedupeKey, 'client-portal:' + row.id));
    if (sms && sms.direction === 'outbound' && sms.sendOffset === 'client_portal' && sms.phone === row.recipient &&
        sms.body === row.body && sms.providerMessageId?.trim() && (!row.providerId || row.providerId === sms.providerMessageId)) {
      if (sms.status === 'sent' || sms.status === 'delivered') result = { status: 'sent', providerId: sms.providerMessageId };
      if (smsOutcome(sms) === 'failed') result = { status: 'failed', providerId: sms.providerMessageId, detail: 'Text failed. Check the recipient before resending.' };
    }
  }
  if (!result) throw conflict(checkDelivery, 'delivery_unknown');
  return finishDelivery(db, row, result, true);
}
