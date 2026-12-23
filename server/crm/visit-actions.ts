import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Request } from 'express';
import { z } from 'zod';
import * as schema from '@shared/schema';
import { consultationUpdates } from '@shared/schema';
import { VISIT_CHANGES, VISIT_DECISIONS, VISIT_LABELS } from '@shared/visits';
import { currentPrincipal } from '../access/middleware';
import { isOperationsOwner } from '../access/owner';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden } from '../lib/http';
import { addTimeline } from './timeline';
import { canUpdateVisit, readVisit } from './visits';

export const visitId = z.string().regex(/^[a-zA-Z0-9_:-]{1,100}$/);
export const visitAction = z.strictObject({
  action: z.enum([...VISIT_CHANGES, ...VISIT_DECISIONS]),
  requestId: z.string().uuid().describe('New UUID for this change. Reuse only with identical input on retry.'),
  expectedVersion: z.string().regex(/^[\da-f]{64}$/).describe('Use the latest crm_visit version for this opportunity.'),
  propertyId: z.string().uuid().optional().describe('For site only. One confirmed property from sites.'),
  visitOn: z.iso.date().optional().describe('For date only. Eastern date explicitly booked with the customer.'),
  calendarBookingId: z.string().uuid().optional().describe('For calendar only. Use the exact appointment ID in crm_visit.'),
  consultationId: z.string().uuid().optional().describe('For recording only. One unlinked consultation from recordings.'),
});
type Change = z.infer<typeof visitAction>;

export async function updateVisit(db: Db, req: Request, opportunityId: string, change: Change) {
  const p = currentPrincipal(req);
  const { action, requestId, expectedVersion, propertyId, calendarBookingId, consultationId } = change;
  if (!canUpdateVisit(p)) throw forbidden();
  if (VISIT_DECISIONS.some(v => v === action) && (p.via !== 'session' || !await isOperationsOwner(db, p))) {
    throw forbidden('Only the signed-in owner can review or stop this follow-up.');
  }
  if ((action === 'site') !== !!propertyId || (action === 'date') !== !!change.visitOn ||
      (action === 'calendar') !== !!calendarBookingId || (action === 'recording') !== !!consultationId) {
    throw badRequest('Use only the field that matches this visit change.');
  }
  const fingerprint = sha256(JSON.stringify([p.userId, opportunityId, change]));
  const { os, fieldlinePrincipal } = await import('../proposals/os/context');
  const { getTenant } = await import('../proposals/services/repo');
  const { runMutation } = await import('../proposals/services/env');
  const { ctx, tenantId } = await os();
  // Serialize with presentation and acceptance. No calendar, drafting, delivery
  // or transcription commands run here. References stay on this exact booking.
  return ctx.db.transaction(async client => {
    const tx = drizzle(client, { schema });
    const [prior] = await tx.select().from(consultationUpdates).where(eq(consultationUpdates.id, requestId));
    if (prior) {
      if (prior.requestFingerprint !== fingerprint) throw conflict('This request ID was already used for a different change.');
      return { requestId, opportunityId, action, replayed: true, revision: (await getTenant(ctx.db, tenantId)).revision };
    }
    await tx.execute(sql`select l.id from core.leads l join core.lead_call_outcomes a on a.lead_id=l.id
      where a.opportunity_id=${opportunityId} for update of l`);
    if (propertyId) await tx.execute(sql`select id from core.properties where id=${propertyId} for share`);
    if (calendarBookingId) await tx.execute(sql`select id from core.calendar_bookings where id=${calendarBookingId} for share`);
    if (consultationId) await tx.execute(sql`select id from proposals.consultations where id=${consultationId} for update`);
    const { visit, row, today } = await readVisit(tx, p, opportunityId);
    if (visit.version !== expectedVersion || !visit.actions.includes(action)) throw conflict('This visit changed. Refresh the opportunity and review it again.');

    const appointment = visit.appointments.find(a => a.id === calendarBookingId);
    const visitOn = change.visitOn ?? appointment?.day;
    if (calendarBookingId && !appointment) throw badRequest('Choose a consultation appointment for this contact and project.');
    if (visitOn && row.result !== 'booked' && visitOn < today) throw badRequest('Choose a new appointment for today or later.');
    if (propertyId && !visit.sites.some(s => s.id === propertyId && s.id !== row.propertyId)) {
      throw badRequest('Choose a new site belonging to this contact and project.');
    }
    if (consultationId && !visit.recordings.some(r => r.id === consultationId && !r.linked)) {
      throw badRequest('Choose an unlinked consultation belonging to this contact.');
    }
    const { revision } = await runMutation(ctx, fieldlinePrincipal(p, tenantId), {
      operation: 'crm.visit', revision: null, args: { opportunityId, action },
    }, async env => {
      if (propertyId) await tx.execute(sql`update core.leads set property_id=${propertyId}, updated_at=now() where id=${row.leadId}`);
      if (consultationId) {
        const assigned = await tx.execute(sql`update proposals.consultations set opportunity_id=${opportunityId}, updated_at=now()
          where id=${consultationId} and customer_id=${row.customerId} and opportunity_id is null and quote_id is null
            and status not in ('transcribing','drafting') and (lease_until is null or lease_until < now()) returning id`);
        if (!assigned.rowCount) throw conflict('The consultation is already in use. Refresh before linking it.');
      }
      await tx.insert(consultationUpdates).values({
        id: requestId, bookingId: row.bookingId, actorUserId: p.userId, requestFingerprint: fingerprint, action,
        propertyId, visitOn, calendarBookingId, consultationId,
      });
      await tx.execute(sql`update proposals.opportunities set rev=${env.newRevision}, updated_at=${env.now}
        where id=${opportunityId} and tenant_id=${tenantId}`);
      await addTimeline(tx, {
        customerId: row.customerId, actorUserId: p.userId, kind: 'lead', module: 'crm.calls',
        sourceRef: `visit:${requestId}`, title: `${row.name} · ${VISIT_LABELS[action]}`, body: visitOn ?? null,
      });
      await audit(tx, req, { module: 'crm', action: 'lead.consultation_updated', entity: 'lead', entityId: row.leadId,
        after: { action, requestId, opportunityId, propertyId, calendarBookingId, consultationId, visitOn } });
      return opportunityId;
    });
    return { requestId, opportunityId, action, replayed: false, revision };
  });
}
