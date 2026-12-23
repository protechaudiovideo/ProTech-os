import type { Request } from 'express';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { z } from 'zod';
import { CALL_LABELS, CALL_OUTCOMES, type CallDetails, type CallReceipt } from '@shared/calls';
import { LIMITS } from '@shared/proposals/constants';
import { easternDate } from '@shared/today';
import * as schema from '@shared/schema';
import { customers, followUps, leadCallOutcomes, leads } from '@shared/schema';
import { currentPrincipal, hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { isOperationsOwner } from '../access/owner';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { bookedSiteJoin } from '../proposals/os/booked-site';
import { AppError } from '../proposals/http/errors';
import { canBookCall, canReadCalls, listCalls } from './call-queue';
import { addTimeline } from './timeline';
import { visibleCustomer } from './visible';

export const callAction = z.strictObject({
  requestId: z.string().uuid().describe('New UUID for each outcome. Reuse with the same input on retry.'),
  expectedVersion: z.string().regex(/^[\da-f]{64}$/).describe('Exact call.version returned by crm_calls or core_today.'),
  outcome: z.enum(CALL_OUTCOMES),
  retryOn: z.iso.date().optional().describe('Eastern return date. Required for call_later and waiting. No answer defaults to today.'),
  visitOn: z.iso.date().optional().describe('Consultation date already booked, if known. No calendar event is sent.'),
  propertyId: z.string().uuid().optional().describe('For booked only. Use the exact site from call.sites if confirmed. Omit when unknown.'),
  opportunityId: z.string().regex(/^[a-zA-Z0-9_:-]{1,100}$/).optional().describe('For booked only. An exact active project from call.opportunities.'),
  newOpportunity: z.literal(true).optional().describe('When other opportunities are listed, confirm explicitly that this is separate work.'),
  bookingReviewed: z.literal(true).optional().describe('Confirm that a person reviewed the booking evidence when call.bookingReview is set.'),
  note: z.string().trim().max(500).optional(),
});
type Input = z.infer<typeof callAction>;

// Use the existing workspace command and customer link. The transaction
// belongs to Proposals so its own mutations and the CRM writes share a
// connection, a rollback boundary and the normal workspace revision lock.
async function bookOpportunity(db: Db, p: Principal, lead: typeof leads.$inferSelect, call: CallDetails, input: Input) {
  if (!lead.customerId) throw badRequest('Link a customer before booking.');
  if (lead.propertyId && !call.property) throw conflict('Check which property belongs to this inquiry before booking.');
  const { os, fieldlinePrincipal } = await import('../proposals/os/context');
  const { ctx, tenantId } = await os();
  // Only an explicit lead link proves which opportunity this is. Names,
  // phone numbers and street addresses may repeat across distinct jobs.
  const prior = (await db.execute<{
    id: string; stage: string; customerId: string | null; jobCustomer: string | null;
    jobSite: string | null; bookedSite: string | null; jobLead: string | null;
  }>(sql`
    select distinct on (o.id) o.id, o.stage, c.customer_id as "customerId", j.customer_id as "jobCustomer",
      j.property_id as "jobSite", booking.property_id as "bookedSite", j.lead_id as "jobLead"
    from proposals.opportunities o
    join proposals.clients c on c.id=o.client_id and c.tenant_id=o.tenant_id
    ${sql.raw(bookedSiteJoin)}
    left join core.projects j on j.id=o.core_project_id
    left join core.lead_call_outcomes a on a.opportunity_id=o.id and a.lead_id=${lead.id}
    where o.tenant_id=${tenantId} and (a.id is not null or j.lead_id=${lead.id}) order by o.id, a.created_at desc limit 2
  `)).rows;
  if (prior.length) {
    const [match] = prior;
    if (input.newOpportunity || (input.opportunityId && input.opportunityId !== match.id)
      || prior.length !== 1 || ['won', 'lost'].includes(match.stage) || match.customerId !== lead.customerId
      || (match.jobCustomer && match.jobCustomer !== lead.customerId) || (match.jobLead && match.jobLead !== lead.id)
      || (match.jobSite && match.jobSite !== lead.propertyId) || (match.bookedSite && match.bookedSite !== lead.propertyId)) {
      throw conflict('Check the linked opportunity before booking this lead again.');
    }
    return match.id;
  }

  if (input.opportunityId) {
    const selected = call.opportunities.find(o => o.id === input.opportunityId);
    if (!selected || (selected.propertyId && selected.propertyId !== lead.propertyId)) {
      throw conflict('Check the existing opportunity and its property before linking this work.');
    }
    return selected.id;
  }
  if (call.opportunities.length && !input.newOpportunity) throw badRequest('Choose an existing opportunity or confirm separate work.');

  const { clientForCustomer } = await import('../proposals/os/actions');
  const { executeMutation } = await import('../proposals/services/workspace');
  const { getTenant } = await import('../proposals/services/repo');
  const clientId = await clientForCustomer(db, p, lead.customerId, lead.propertyId);
  const result = await executeMutation(ctx, fieldlinePrincipal(p, tenantId), {
    revision: (await getTenant(ctx.db, tenantId)).revision,
    command: {
      type: 'opportunity.create', clientId, name: lead.title.slice(0, LIMITS.name), stage: 'discovery',
      ...(lead.estimatedValueCents != null ? { budgetCents: lead.estimatedValueCents } : {}),
    },
  });
  if (!result.selectedId) throw conflict('The opportunity could not be created. The call is still open.');
  return result.selectedId;
}

function receipt(row: typeof leadCallOutcomes.$inferSelect, replayed: boolean): CallReceipt {
  return {
    requestId: row.id, leadId: row.leadId, outcome: row.outcome, retryOn: row.retryOn, visitOn: row.visitOn,
    followUpId: row.followUpId, opportunityId: row.opportunityId, propertyId: row.propertyId, replayed,
  };
}

export async function recordCall(db: Db, req: Request, leadId: string, input: Input): Promise<CallReceipt> {
  const p = currentPrincipal(req);
  if (!canReadCalls(p) || !hasScope(p, 'crm', 'edit')) throw forbidden();
  const { requestId, expectedVersion, outcome, visitOn } = input;
  if (outcome === 'booked' && !canBookCall(p)) throw forbidden('Booking also requires Proposals edit access.');
  if (outcome === 'pass' && (p.via !== 'session' || !await isOperationsOwner(db, p))) throw forbidden('Only the signed-in owner can pass on an inquiry.');
  const retry = outcome !== 'booked' && outcome !== 'pass';
  if (!retry && input.retryOn) throw badRequest('Remove the retry date for this outcome.');
  if (outcome !== 'booked' && (visitOn || input.propertyId || input.newOpportunity || input.opportunityId)) {
    throw badRequest('Only bookings can include a visit, site or opportunity.');
  }
  if (input.newOpportunity && input.opportunityId) throw badRequest('Choose one opportunity.');
  if (retry && outcome !== 'no_answer' && !input.retryOn) throw badRequest('Choose a return date.');
  const note = input.note || null;
  const identity = [leadId, p.userId, expectedVersion, outcome, input.retryOn, visitOn, note];
  // Preserve the original retry fingerprint for earlier calls.
  const fingerprint = sha256(JSON.stringify(input.propertyId || input.opportunityId || input.newOpportunity || input.bookingReviewed
    ? [...identity, input.propertyId, input.opportunityId, input.newOpportunity, input.bookingReviewed] : identity));

  async function apply(tx: Db): Promise<CallReceipt> {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId)).for('update');
    if (!lead) throw notFound();
    const [prior] = await tx.select().from(leadCallOutcomes).where(eq(leadCallOutcomes.id, requestId));
    if (prior) {
      if (prior.requestFingerprint !== fingerprint) throw conflict('This request ID was used for a different outcome.');
      return receipt(prior, true);
    }
    const today = easternDate();
    const retryOn = retry ? input.retryOn ?? today : null;
    if (retryOn && retryOn < today) throw badRequest('Choose today or a later return date.');
    if (lead.customerId) {
      const [customer] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.id, lead.customerId), visibleCustomer())).for('share');
      if (!customer) throw notFound();
    }
    await tx.select({ id: followUps.id }).from(followUps).where(eq(followUps.leadId, leadId)).for('update');
    const current = (await listCalls(tx, p, { scope: 'today', offset: 0, limit: 1, leadId }, today)).items[0]?.call;
    if (!current || current.version !== expectedVersion) throw conflict('This call changed. Refresh Today before recording an outcome.', 'call_changed');
    if (!current.allowedOutcomes.includes(outcome)) throw forbidden('That outcome is unavailable for this stage or assignment.');
    if (current.bookingReview && !input.bookingReviewed) throw conflict('Check the possible booking before recording this outcome.');
    if (input.propertyId) {
      const site = current.sites.find(s => s.id === input.propertyId);
      if (!site) throw badRequest('Choose a site belonging to this contact.');
      lead.propertyId = site.id;
      current.property = site.address;
    }
    const now = new Date(Math.max(Date.now(), lead.updatedAt.getTime() + 1));
    const opportunityId = outcome === 'booked' ? await bookOpportunity(tx, p, lead, current, input) : null;

    // Keep unrelated future work in place. A Pass closes the lead and its
    // reminders. A retry creates exactly one new open reminder for the caller.
    const settled = current.reminders.filter(r => outcome === 'pass' || r.dueOn <= today).map(r => r.id);
    if (settled.length) {
      await tx.update(followUps).set({ doneAt: now }).where(and(
        eq(followUps.leadId, leadId), inArray(followUps.id, settled), isNull(followUps.doneAt),
      ));
    }
    let followUpId: string | null = null;
    if (retryOn) {
      const [created] = await tx.insert(followUps).values({
        leadId, dueOn: retryOn, assigneeUserId: p.userId, createdById: p.userId,
        note: [CALL_LABELS[outcome], note].filter(Boolean).join(' · ').slice(0, 500),
      }).returning({ id: followUps.id });
      followUpId = created.id;
    }
    await tx.update(leads).set({
      updatedAt: now, ownerUserId: lead.ownerUserId ?? p.userId,
      ...(outcome === 'booked' ? { stage: 'site_consultation', stageChangedAt: now, propertyId: lead.propertyId } : {}),
      ...(outcome === 'pass' ? { status: 'lost', closedAt: now, closedReason: note ?? 'Pass' } : {}),
    }).where(eq(leads.id, leadId));
    const [saved] = await tx.insert(leadCallOutcomes).values({
      id: requestId, leadId, actorUserId: p.userId, requestFingerprint: fingerprint, outcome, note,
      retryOn, visitOn, opportunityId, propertyId: opportunityId ? lead.propertyId : null, followUpId, createdAt: now,
    }).onConflictDoNothing().returning();
    if (!saved) throw conflict('This request ID was already used. Refresh Today before retrying.');
    if (lead.customerId) {
      await addTimeline(tx, {
        customerId: lead.customerId, actorUserId: p.userId, kind: 'lead', module: 'crm.calls', sourceRef: requestId,
        occurredAt: now, title: `${lead.title} · ${CALL_LABELS[outcome]}`,
        body: [retryOn && `Follow up on ${retryOn}`, visitOn && `Consultation on ${visitOn}`, note].filter(Boolean).join('\n') || null,
      });
    }
    const result = receipt(saved, false);
    await audit(tx, req, { module: 'crm', action: 'lead.call_recorded', entity: 'lead', entityId: leadId,
      before: { stage: lead.stage, status: lead.status }, after: { ...result, settled, ...(current.fit ? { fit: current.fit.kind } : {}) } });
    return result;
  }

  if (outcome !== 'booked') return db.transaction(apply);
  const { os } = await import('../proposals/os/context');
  const { ctx } = await os();
  try {
    return await ctx.db.transaction(client => apply(drizzle(client, { schema })));
  } catch (err) {
    if (err instanceof AppError && err.status < 500) throw conflict(`Booking could not be saved. ${err.message}`);
    throw err;
  }
}
