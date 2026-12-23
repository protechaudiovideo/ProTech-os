import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { getLifecycle } from '../lifecycle/store';
import { fieldCrewForDay } from '../lifecycle/visit-schedule';
import { notFound } from '../lib/http';

type ProofEvent = 'training' | 'programming' | 'handover' | 'support';

// Use the most recent attestation for each event, never any older proof that
// happened to concern the same property. The joined core.projects alias is j.
export const currentSiteProof = (event: ProofEvent) => sql`coalesce((
  select e.detail->'site' = jsonb_build_object('customerId', j.customer_id, 'propertyId', j.property_id)
    from core.job_handover_events e where e.job_id=j.id and e.event=${event}
    order by e.revision desc limit 1
), false)`;

export async function handoverSite(db: Db, jobId: string) {
  const [row] = (await db.execute<{
    customer: string | null; property: string | null;
    trained: boolean; programmed: boolean; handed: boolean; support: boolean;
  }>(sql`select j.customer_id as customer, j.property_id as property,
    ${currentSiteProof('training')} as trained, ${currentSiteProof('programming')} as programmed,
    ${currentSiteProof('handover')} as handed, ${currentSiteProof('support')} as support
    from core.projects j where j.id=${jobId}`)).rows;
  if (!row) throw notFound('No such job.');
  const { customer, property, ...valid } = row;
  return { site: { customerId: customer, propertyId: property }, ...valid };
}

// Match daily-report attendance first, then the active visit crew for the
// actual day of the work. A cancelled visit alone is not an assignment.
export async function crewMember(db: Db, jobId: string, userId: string, date: string) {
  const [day] = (await db.execute<{ present: boolean }>(sql`
    select ${userId}::uuid=any(attendee_ids) as present from core.daily_report_days
      where job_id=${jobId} and report_date=${date} and cardinality(attendee_ids)>0`)).rows;
  if (day) return day.present;
  const visit = (await fieldCrewForDay(db, date)).find(v => v.jobId === jobId);
  if (visit) return visit.crewUserIds.includes(userId);
  const cancelled = await db.execute(sql`select 1 from core.field_visits where job_id=${jobId}
    and visit_date=${date} and cancelled_at is not null limit 1`);
  if (cancelled.rows.length) return false;
  return (await getLifecycle(db, jobId)).crewUserIds.includes(userId);
}
