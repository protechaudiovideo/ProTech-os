import { and, eq, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { customers, integrationEvents as receipts, matchReviews, salesInquiries, timelineEvents } from '@shared/schema';
import { inquiryStates } from '@shared/inquiries';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { badRequest } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { timelineVisibility } from './timeline';
import { visibleCustomer } from './visible';

const identifier = /^[A-Za-z0-9_-]{1,160}$/;
const missing = { status: 'not_found' };
const ambiguous = { status: 'ambiguous' };

async function trace(db: Db, p: Principal, sourceId: string, eventId?: string) {
  // A numeric provider ID can also be another call's primary key. Never
  // prefer one match over another or treat a phone number as a fallback.
  const [receipt, other] = await db.select({
    key: receipts.externalId, receivedAt: receipts.createdAt, initial: receipts.status, customerId: receipts.customerId,
  }).from(receipts).where(and(eq(receipts.integration, 'justcall'), eq(receipts.kind, 'call'),
    or(eq(receipts.externalId, 'call:' + sourceId), /^\d{1,20}$/.test(sourceId)
      ? sql`${receipts.data}->>'numericId' = ${sourceId}` : undefined))).limit(2);
  if (other) return ambiguous;
  if (!receipt && !eventId) return missing;
  if (receipt && !receipt.key?.startsWith('call:')) return missing;
  const canonical = receipt?.key?.slice(5) ?? sourceId;
  if (!identifier.test(canonical)) return missing;
  // An event reference names a primary key. A different call's numeric
  // alias must never substitute for that key, even when it is the only hit.
  if (eventId && canonical !== sourceId) return ambiguous;
  const ref = 'justcall:call:' + canonical;

  // The original receipt stays in review after attachment. Use the exact
  // current event and guard against hidden records before returning any IDs.
  const [event] = await db.select({
    eventId: timelineEvents.id, customerId: timelineEvents.customerId, recordedAt: timelineEvents.occurredAt,
  }).from(timelineEvents).where(and(eq(timelineEvents.module, 'import:justcall'), eq(timelineEvents.sourceRef, ref),
    eq(timelineEvents.kind, 'call'), timelineVisibility(p)));
  if ((event && !event.customerId) || (eventId && event?.eventId !== eventId)) return missing;

  // Only test membership of this one call. Never load the group's details,
  // neighboring calls, candidate customers or transcript into the result.
  const [review, duplicate] = await db.select({
    status: matchReviews.status, customerId: matchReviews.resolvedCustomerId,
  }).from(matchReviews).where(and(eq(matchReviews.source, 'import:justcall'),
    sql`${matchReviews.payload} @> ${JSON.stringify({ events: [{ kind: 'call', sourceRef: ref }] })}::jsonb`)).limit(2);
  if (duplicate) return ambiguous;

  // Sales capture is optional and separate from the timeline. Staff-created
  // inquiries and texts can reuse an ID and must never count as call evidence.
  const [inquiry] = await db.select({
    inquiryId: salesInquiries.id, state: salesInquiries.state, customerId: salesInquiries.customerId,
    receivedAt: salesInquiries.receivedAt,
  }).from(salesInquiries).where(and(eq(salesInquiries.sourceKey, ref), eq(salesInquiries.origin, 'justcall'),
    eq(salesInquiries.sourceId, canonical), eq(salesInquiries.channel, 'missed_call')));
  // Only a visible, explicitly selected timeline event can stand alone.
  // Its local label is not a provider receipt or a link to an inquiry.
  if (!receipt) {
    if (!event || !eventId) return missing;
    if (review || inquiry) return ambiguous;
    return { status: 'timeline_only', receiptAt: null, timeline: event, inquiry: null };
  }
  const ids = new Set([receipt.customerId, event?.customerId, review?.customerId, inquiry?.customerId].filter(Boolean));
  if (ids.size > 1) return ambiguous;
  const [id] = ids;
  if (id) {
    const [visible] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, id), visibleCustomer()));
    if (!visible) return missing;
  }
  if (event && ((review && review.status !== 'resolved') || !['filed', 'review'].includes(receipt.initial))) return ambiguous;
  if (!event && (receipt.initial === 'filed' || review?.status === 'resolved')) return missing;
  if (inquiry && !inquiryStates.includes(inquiry.state)) return { status: 'unavailable' };

  // The review route itself requires CRM write scope. A read-only caller can
  // see the receipt's initial hold, never the subsequent operator decision.
  let status = 'unconfirmed';
  if (event) status = 'filed';
  else if (receipt.initial === 'held' || receipt.initial === 'ignored' || receipt.initial === 'error') status = receipt.initial;
  else if (receipt.initial === 'review' && review && ['pending', 'dismissed'].includes(review.status)) {
    status = review.status === 'dismissed' && hasScope(p, 'crm', 'manage') ? 'dismissed' : 'held';
  }
  return {
    status, receiptAt: receipt.receivedAt, timeline: event ?? null,
    inquiry: inquiry ? { inquiryId: inquiry.inquiryId, state: inquiry.state,
      receivedAt: inquiry.receivedAt } : null,
  };
}

registerTool({
  name: 'crm_justcall_trace', module: 'crm', access: 'read', strictInput: true,
  permitted: p => p.isAdmin && p.access.crm === 'manage' && p.via !== 'device' && p.roleKey !== 'technician',
  description: 'Admin with CRM manage and crm:read. Give exactly one sourceId (JustCall SID or numeric ID as a string) or eventId (visible call from crm_timeline, useful for older calls). timeline_only confirms a local entry without provider proof. Held means originally held without a visible filing. Only crm:write can distinguish a dismissal. Timeline time can be receipt time. A miss is inconclusive and no result proves identity, a booking or attendance. No phone search, media, provider request, import or replay.',
  input: { sourceId: z.string().regex(identifier).optional(), eventId: z.uuid().optional() },
  async handler({ sourceId, eventId }, { db, principal }) {
    if (!!sourceId === !!eventId) throw badRequest('Give exactly one sourceId or eventId.');
    try {
      return await db.transaction(async tx => {
        if (sourceId) return trace(tx, principal, sourceId);
        // Older receipts can carry a SID without a numeric alias. Read the
        // exact key privately, using the same visibility rules as call detail.
        const [selected] = await tx.select({ id: timelineEvents.id, ref: timelineEvents.sourceRef })
          .from(timelineEvents).innerJoin(customers, eq(customers.id, timelineEvents.customerId))
          .where(and(eq(timelineEvents.id, eventId!), eq(timelineEvents.module, 'import:justcall'),
            eq(timelineEvents.kind, 'call'), visibleCustomer(), timelineVisibility(principal)));
        const id = selected?.ref?.match(/^justcall:call:([A-Za-z0-9_-]{1,160})$/)?.[1];
        return id && selected ? trace(tx, principal, id, selected.id) : missing;
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    } catch {
      // Database errors may contain private query parameters.
      return { status: 'unavailable' };
    }
  },
});
