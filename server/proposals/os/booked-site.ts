import { sql } from 'drizzle-orm';
import { audit } from '../../core/audit';
import { addTimeline } from '../../crm/timeline';
import type { Db } from '../../db';

// The same client can have concurrent opportunities at different properties.
// A booking with an unknown site must leave the proposal address empty.
// Older opportunities without a booking keep their existing client address.
export const bookedSiteJoin = `
  left join lateral (
    select a.lead_id, a.property_id, l.customer_id, p.id as verified_site,
      left(concat_ws(', ', nullif(p.address1,''), nullif(p.address2,''), nullif(p.city,''),
        nullif(concat_ws(' ',nullif(p.state,''),nullif(p.postal_code,'')),'')), 500) as address
    from core.lead_call_outcomes a
    join core.leads l on l.id=a.lead_id
    join proposals.clients c on c.id=o.client_id and c.tenant_id=o.tenant_id
    left join core.properties p on p.id=a.property_id and p.customer_id=l.customer_id and p.customer_id=c.customer_id
    where a.opportunity_id=o.id and a.outcome='booked'
    order by a.created_at desc, a.id desc limit 1
  ) booking on true`;

type BookingLink = {
  tenantId: string;
  opportunityId: string;
  projectId: string;
  jobId: string;
  customerId: string | null;
  signedAddress: string;
};

/** Inside the existing handoff transaction. Never find a lead by name,
 * by customer alone, or by address. Leave conflicting links for review. */
export async function linkBookedLead(db: Db, input: BookingLink) {
  const { tenantId, opportunityId, projectId, jobId, customerId, signedAddress } = input;
  const [booking] = (await db.execute<{
    leadId: string; propertyId: string | null; verifiedSite: string | null; address: string;
    leadCustomerId: string | null; leadSite: string | null; leadTitle: string; stage: string; status: string;
    jobLead: string | null; jobSite: string | null; jobCustomer: string | null;
  }>(sql`
    select booking.lead_id as "leadId", booking.property_id as "propertyId", booking.verified_site as "verifiedSite",
      booking.address, l.customer_id as "leadCustomerId", l.property_id as "leadSite", l.title as "leadTitle", l.stage, l.status,
      j.lead_id as "jobLead", j.property_id as "jobSite", j.customer_id as "jobCustomer"
    from proposals.opportunities o
    ${sql.raw(bookedSiteJoin)}
    join core.leads l on l.id=booking.lead_id
    join core.projects j on j.id=${jobId}
    where o.id=${opportunityId} and o.tenant_id=${tenantId}
    for update of l,j
  `)).rows;
  if (!booking) return 'unbooked';
  const { leadId, propertyId, stage, status } = booking;
  if (!customerId || customerId !== booking.leadCustomerId || customerId !== booking.jobCustomer
    || propertyId !== booking.verifiedSite || propertyId !== booking.leadSite || booking.address !== signedAddress
    || (booking.jobLead && booking.jobLead !== leadId) || (booking.jobSite && booking.jobSite !== propertyId)) {
    await audit(db, null, { module: 'crm', action: 'lead.booking_conflict', entity: 'project', entityId: jobId,
      after: { projectId, opportunityId, leadId, propertyId } });
    return 'conflict';
  }

  await db.execute(sql`update core.projects set lead_id=${leadId}, property_id=${propertyId}, updated_at=now() where id=${jobId}`);
  const won = status === 'open';
  if (won) {
    // Preserve progress if staff already advanced this lead beyond acceptance.
    const promote = ['lead', 'discovery_call', 'design_agreement', 'site_consultation', 'design_services', 'proposal', 'signature'].includes(stage);
    await db.execute(sql`update core.leads set status='won', closed_at=now(), closed_reason='Proposal accepted',
      stage=case when ${promote} then 'project' else stage end,
      stage_changed_at=case when ${promote} then now() else stage_changed_at end,
      updated_at=now() where id=${leadId}`);
    await addTimeline(db, {
      customerId, projectId: jobId, kind: 'lead', module: 'crm.calls', sourceRef: `accepted:${projectId}`,
      title: `${booking.leadTitle} · Proposal accepted`,
    });
  }
  await audit(db, null, { module: 'crm', action: 'lead.booking_linked', entity: 'lead', entityId: leadId,
    before: { stage, status }, after: { projectId, opportunityId, jobId, propertyId, status: won ? 'won' : status } });
  return 'linked';
}
