import { sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { easternDate } from '@shared/today';
import type { Visit, VisitChange, VisitRecovery, VisitResult } from '@shared/visits';
import { hasScope } from '../access/middleware';
import { isOperationsOwner } from '../access/owner';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { forbidden, notFound } from '../lib/http';
import { bookedSiteJoin } from '../proposals/os/booked-site';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { canBookCall, canReadCalls } from './call-queue';

export function canReadVisit(p: Principal) {
  return canReadCalls(p) && atLeast(p.access.proposals ?? 'none', 'edit') && hasScope(p, 'proposals', 'view');
}

export function canUpdateVisit(p: Principal) {
  return canReadVisit(p) && canBookCall(p) && hasScope(p, 'crm', 'edit');
}

interface VisitRow extends Record<string, unknown> {
  opportunityId: string;
  bookingId: string;
  leadId: string;
  name: string;
  contact: string;
  customerId: string;
  propertyId: string | null;
  projectId: string | null;
  projectSite: string | null;
  closed: boolean;
  frozen: boolean;
  revision: string;
  updateId: string | null;
  result: VisitResult;
  visitOn: string | null;
  calendarId: string | null;
  calendarStatus: string | null;
  started: string;
  reviewed: string | null;
  checkBooking: boolean;
}

// One exact booking per opportunity. A newer, unlinked appointment warrants
// review before drafting, never an automatic link to this customer's other job.
async function visitRows(db: Db, p: Principal, id?: string) {
  return (await db.execute<VisitRow>(sql`
    select o.id as "opportunityId", o.name, c.display_name as contact, o.rev as revision, o.core_project_id as "projectId", j.property_id as "projectSite",
      booking.booking_id as "bookingId", l.id as "leadId", l.customer_id as "customerId",
      booking.verified_site as "propertyId", booking.visit_on as "visitOn", booking.visit_result as result,
      booking.calendar_id as "calendarId", booking.calendar_status as "calendarStatus",
      (o.stage in ('won','lost') or l.status <> 'open' or coalesce(quotes.accepted,false)) as closed,
      coalesce(quotes.frozen,false) as frozen,
      history.last_id as "updateId",
      (coalesce(history.restart, booking.result_at) at time zone 'America/New_York')::date::text as started,
      (history.reviewed at time zone 'America/New_York')::date::text as reviewed,
      exists (
        select 1 from core.calendar_bookings b
        where b.customer_id=l.customer_id and b.event_type='consultation' and b.status in ('held','synced')
          and (b.project_id is null or b.project_id=o.core_project_id)
          and b.updated_at > coalesce(history.restart, booking.result_at) and b.starts_at > booking.result_at
          and not exists (
            select 1 from core.consultation_updates u where u.calendar_booking_id=b.id and u.booking_id<>booking.booking_id
          )
      ) as "checkBooking"
    from proposals.opportunities o
    ${sql.raw(bookedSiteJoin)}
    join core.leads l on l.id=booking.lead_id
    join proposals.clients pc on pc.id=o.client_id and pc.tenant_id=o.tenant_id and pc.customer_id=l.customer_id
    join core.customers c on c.id=l.customer_id and c.removed_at is null and c.merged_into_id is null
    left join core.projects j on j.id=o.core_project_id
    left join lateral (
      select bool_or(q.status='accepted') as accepted, bool_or(q.status in ('presented','accepted')) as frozen
      from proposals.quotes q where q.opportunity_id=o.id and q.tenant_id=o.tenant_id
    ) quotes on true
    left join lateral (
      select (array_agg(u.id order by u.created_at desc, u.id desc))[1] as last_id,
        max(u.created_at) filter (where u.action='continue' and u.created_at > booking.result_at) as restart,
        max(u.created_at) filter (where u.action='reviewed' and u.created_at > booking.result_at) as reviewed
      from core.consultation_updates u where u.booking_id=booking.booking_id
    ) history on true
    where o.tenant_id=${PROTECH_TENANT} and o.deleted_at is null
      and (j.id is null or (j.customer_id=l.customer_id and (j.lead_id is null or j.lead_id=l.id)))
      ${p.isAdmin ? sql`` : sql`and l.owner_user_id=${p.userId}`}
      ${id ? sql`and o.id=${id}` : sql`and booking.visit_result in ('missed','cancelled')`}
  `)).rows;
}

function plusDays(date: string, days: number) {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Read-time projection only. A closed tab, a duplicate fetch and an overdue
// week can never create multiple drafts, notifications or sends.
export function visitRecovery(row: Pick<VisitRow, 'closed' | 'result' | 'started' | 'reviewed' | 'checkBooking'>,
  today: string, showDraft: boolean): VisitRecovery | null {
  if (row.closed || !['missed', 'cancelled'].includes(row.result)) return null;
  if (row.checkBooking) return { status: 'check', dueOn: today };
  const decide = plusDays(row.started, 7);
  if (today >= decide) return { status: 'decide', dueOn: decide };
  let due = plusDays(row.reviewed && row.reviewed > row.started ? row.reviewed : row.started, 2);
  if (today < due) return { status: 'waiting', dueOn: due < decide ? due : decide };
  // Refresh a still-unreviewed draft every other day. Keep just the latest
  // and always allow two days after an owner review before the next one.
  while (plusDays(due, 2) <= today) due = plusDays(due, 2);
  const draft = due >= plusDays(row.started, 6)
    ? 'Hi, is the consultation still helpful? We can find another date or put it on hold if that works better for you.'
    : due >= plusDays(row.started, 4)
      ? 'Hi, are there any days coming up that work well for the consultation? I’m happy to find another time.'
      : 'Hi, would you like to find another time for the consultation? Let me know which days work well for you.';
  return { status: 'draft', dueOn: due, ...(showDraft ? { draft } : {}) };
}

export async function dueVisits(db: Db, p: Principal, today: string) {
  if (!canReadVisit(p) || !await isOperationsOwner(db, p)) return [];
  const rows = await visitRows(db, p);
  return rows.flatMap(row => {
    const item = visitRecovery(row, today, false);
    if (!item || item.status === 'waiting') return [];
    const reason = item.status === 'draft' ? 'Review a private draft' : item.status === 'decide' ? 'Continue follow-up?' : 'Check a possible new appointment';
    return [{
      id: row.opportunityId, title: row.contact, due: item.dueOn, subtitle: [row.name, reason].join(' · '),
      href: `/proposals/opportunities?focus=${encodeURIComponent(row.opportunityId)}`,
    }];
  }).sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id));
}

async function evidence(db: Db, row: VisitRow) {
  const sites = (await db.execute<Visit['sites'][number]>(sql`
    select p.id, concat_ws(', ', p.address1, p.address2, p.city, nullif(concat_ws(' ', p.state, p.postal_code), '')) as address
    from core.properties p where p.customer_id=${row.customerId} and trim(p.address1)<>''
      ${row.projectSite ? sql`and p.id=${row.projectSite}` : sql``}
    order by p.address1,p.id
  `)).rows;
  const appointments = (await db.execute<Visit['appointments'][number]>(sql`
    select b.id, b.starts_at as "startsAt", (b.starts_at at time zone 'America/New_York')::date::text as day, b.status
    from core.calendar_bookings b where b.customer_id=${row.customerId} and b.event_type='consultation'
      and (b.project_id is null or b.project_id=${row.projectId}) and b.status in ('synced','held')
      and not exists (select 1 from core.consultation_updates u where u.calendar_booking_id=b.id and u.booking_id<>${row.bookingId})
    order by b.starts_at desc, b.id
  `)).rows;
  const recordings = (await db.execute<Visit['recordings'][number]>(sql`
    select c.id, c.title, c.recorded_at as "recordedAt", c.opportunity_id is not null as linked
    from proposals.consultations c where c.customer_id=${row.customerId}
      and (c.opportunity_id=${row.opportunityId} or (
        c.opportunity_id is null and c.quote_id is null and c.status not in ('transcribing','drafting')
        and (c.lease_until is null or c.lease_until < now())
      ))
    order by c.recorded_at desc nulls last, c.id
  `)).rows;
  return { sites, appointments, recordings };
}

export async function readVisit(db: Db, p: Principal, id: string) {
  if (!canReadVisit(p)) throw forbidden();
  const [row] = await visitRows(db, p, id);
  if (!row) throw notFound();
  const today = easternDate();
  const owner = p.via === 'session' && await isOperationsOwner(db, p);
  const details = await evidence(db, row);
  const recovery = visitRecovery(row, today, owner);
  const actions: VisitChange[] = [];
  if (!row.closed && canUpdateVisit(p)) {
    if (!row.frozen && details.sites.some(s => s.id !== row.propertyId)) actions.push('site');
    if (details.recordings.some(r => !r.linked)) actions.push('recording');
    if (row.result !== 'completed') {
      actions.push('date');
      if (details.appointments.some(a => a.id !== row.calendarId || (recovery && a.day >= today))) actions.push('calendar');
      if (!row.visitOn || row.visitOn <= today) actions.push('completed');
      if (row.result === 'booked') {
        actions.push('cancelled');
        if (!row.visitOn || row.visitOn <= today) actions.push('missed');
      }
      if (recovery) {
        actions.push('replied');
        if (owner) {
          actions.push('stop');
          if (recovery.status === 'draft') actions.push('reviewed');
          if (recovery.status === 'decide' || recovery.status === 'check') actions.push('continue');
        }
      }
    }
  }
  const status = row.calendarStatus;
  const visit: Visit = {
    opportunityId: id, customerId: row.customerId, propertyId: row.propertyId, visitOn: row.visitOn, result: row.result,
    calendarId: row.calendarId, calendarStatus: status === null || status === 'synced' || status === 'held' || status === 'cancelled' ? status : 'unavailable',
    ...details, actions, recovery, version: sha256(JSON.stringify([today, row, details])),
  };
  return { row, visit, today };
}
