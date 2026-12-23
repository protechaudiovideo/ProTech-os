import type { Request } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { atLeast } from '@shared/modules';
import type { ServiceCheckIn } from '@shared/service-guide';
import { currentPrincipal, hasScope } from '../access/middleware';
import { isOperationsOwner } from '../access/owner';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { addTimeline } from '../crm/timeline';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { localDate } from '../lifecycle/store';
import { handoverAtProperty, registeredSiteMatch } from './sites';
import { registerTodayProvider } from '../today/registry';

export const mayReadCalls = (p: Principal) =>
  p.isAdmin &&
  p.via !== 'device' &&
  ['crm', 'service'].every((key) => atLeast(p.access[key] ?? 'none', 'view') && hasScope(p, key, 'view'));

function recentWindow() {
  const days = Number(process.env.SERVICE_RECENT_CONTACT_DAYS ?? 14);
  return Number.isInteger(days) && days >= 0 && days <= 90 ? days : 14;
}

/** One row per usable handover. SQL month arithmetic clamps August 31 to
 * February's last day. A meaningful conversation around the due date retires
 * that routine reminder. A voicemail, a missed call or an unverified note does not. */
export async function personalCalls(db: Db, p: Principal, today = localDate(), jobId?: string) {
  if (!mayReadCalls(p) || !(await isOperationsOwner(db, p))) throw forbidden();
  const result = await db.execute(sql`with due as (
    select j.id,j.customer_id,j.name,c.display_name,coalesce(nullif(trim(c.mobile),''),nullif(trim(c.phone),''),
      (select case when count(*)=1 then max(coalesce(nullif(trim(ct.mobile),''),ct.phone)) end
        from core.contacts ct where ct.customer_id=c.id and ct.is_primary)) phone,
      h.handover_on,proof.revision,s.id site_id,last_event.id last_event,
      coalesce(last_event.retry_on,(h.handover_on+interval '6 months')::date) due_on,
      last_event.recorded_at
    from core.job_handovers h join core.projects j on j.id=h.job_id
    join core.customers c on c.id=j.customer_id and c.removed_at is null and c.merged_into_id is null
    cross join lateral (select revision from core.job_handover_events where job_id=j.id and event='handover'
      order by revision desc limit 1) proof
    left join core.job_closeout jc on jc.job_id=j.id
    left join core.service_sites s on s.id::text=jc.register_synced->>'siteId' and ${registeredSiteMatch}
    left join lateral (select id,recorded_at,outcome,retry_on from core.service_checkin_events e
      where e.job_id=j.id and e.handover_revision=proof.revision and e.handover_on=h.handover_on order by e.recorded_at desc,e.id desc limit 1) last_event on true
    where h.handover_on is not null and ${handoverAtProperty} and coalesce(last_event.outcome,'') not in ('spoke','already_spoke')
      ${jobId ? sql`and j.id=${jobId}` : sql``}
  )
  select d.id "jobId",d.site_id "siteId",d.display_name customer,d.phone,d.handover_on::text "handoverOn",d.revision "handoverRevision",
    d.due_on::text "dueOn",d.last_event "lastEvent",recent.spoken::text "recentOn",
    coalesce(devices.summary,d.name) as system,coalesce(cases.issues,'[]'::json) as issues
  from due d
  left join lateral (
    select max((e.occurred_at at time zone 'America/New_York')::date) spoken from core.timeline_events e
    where e.customer_id=d.customer_id and e.kind='call' and (e.project_id is null or e.project_id=d.id)
      and (e.occurred_at at time zone 'America/New_York')::date between d.due_on-${recentWindow()}::int and ${today}::date
      and (d.recorded_at is null or e.occurred_at>d.recorded_at)
      and ((e.source_ref like 'justcall:call:%' and e.title ~ '^(Incoming call from|Outgoing call to) .+ [(][1-9][0-9]* (min|s)')
        or e.title ~* '^Spoke (with|to) ' or (e.module='service.checkin' and e.title='Personal check-in completed'))
  ) recent on true
  left join lateral (
    -- An open complaint affects the client relationship, even at another
    -- property. Keep equipment, coverage and handover evidence site-specific.
    select json_agg(json_build_object('id',t.id,'title',t.title,'number',t.number,
      'otherSite',t.site_id is not null and d.site_id is not null and t.site_id<>d.site_id)
      order by t.created_at,t.id) issues
    from core.service_tickets t where t.customer_id=d.customer_id and t.status not in ('resolved','closed')
  ) cases on true
  left join lateral (
    select string_agg(item.name,' · ' order by item.name) summary from (
      select distinct e.name from core.site_equipment e where e.site_id=d.site_id and e.job_id=d.id
      and e.source_current and e.removed_at is null order by e.name limit 4
    ) item
  ) devices on true
  where d.due_on<=${today}::date and (recent.spoken is null or cases.issues is not null)
  order by cases.issues is null,d.due_on,d.id`);
  return result.rows as ServiceCheckIn[];
}

export const callOutcome = z
  .object({
    requestId: z.uuid(),
    handoverOn: z.iso.date(),
    handoverRevision: z.number().int().positive(),
    lastEvent: z.uuid().nullable(),
    outcome: z.enum(['spoke', 'already_spoke', 'no_answer', 'call_later']),
    retryOn: z.iso.date().optional(),
  })
  .strict();

export async function recordCall(db: Db, req: Request, jobId: string, input: z.infer<typeof callOutcome>) {
  const p = currentPrincipal(req);
  if (p.via !== 'session' || !(await isOperationsOwner(db, p))) throw forbidden();
  return db.transaction(async (tx) => {
    const [job] = (
      await tx.execute(sql`select j.customer_id from core.job_handovers h join core.projects j on j.id=h.job_id
      where h.job_id=${jobId} for update of h`)
    ).rows;
    if (!job) throw notFound('Handover not found.');
    const [prior] = (
      await tx.execute(sql`select actor_id,job_id,handover_on::text,handover_revision,outcome,retry_on::text
      from core.service_checkin_events where id=${input.requestId}`)
    ).rows;
    if (prior) {
      if (
        prior.actor_id !== p.userId ||
        prior.job_id !== jobId ||
        prior.handover_on !== input.handoverOn ||
        prior.handover_revision !== input.handoverRevision ||
        prior.outcome !== input.outcome ||
        prior.retry_on !== (input.retryOn ?? null)
      )
        throw conflict('This outcome ID is already used.');
      return { duplicate: true };
    }
    const [due] = await personalCalls(tx, p, localDate(), jobId);
    if (
      !due ||
      due.handoverRevision !== input.handoverRevision ||
      due.handoverOn !== input.handoverOn ||
      due.lastEvent !== input.lastEvent
    )
      throw conflict('The check-in changed. Reopen Today.');
    const retry = input.outcome === 'no_answer' || input.outcome === 'call_later';
    if (retry !== !!input.retryOn || (input.retryOn && input.retryOn <= localDate()))
      throw badRequest('Choose a future return date for a retry.');
    await tx.execute(sql`insert into core.service_checkin_events(id,job_id,handover_on,handover_revision,outcome,retry_on,actor_id)
      values(${input.requestId},${jobId},${input.handoverOn},${input.handoverRevision},${input.outcome},${input.retryOn ?? null},${p.userId})`);
    const title = {
      spoke: 'Personal check-in completed',
      already_spoke: 'Recent conversation confirmed',
      no_answer: 'No answer',
      call_later: 'Call later',
    }[input.outcome];
    await addTimeline(tx, {
      customerId: String(job.customer_id),
      projectId: jobId,
      actorUserId: p.userId,
      kind: input.outcome === 'spoke' ? 'call' : 'note',
      title,
      module: 'service.checkin',
      sourceRef: input.requestId,
      body: input.retryOn ? 'Next call ' + input.retryOn : null,
    });
    await audit(tx, req, {
      module: 'service',
      action: 'checkin.recorded',
      entity: 'job',
      entityId: jobId,
      after: { outcome: input.outcome, retryOn: input.retryOn },
    });
    return { duplicate: false };
  });
}

registerTodayProvider({
  id: 'service-check-ins',
  roles: ['admin'],
  module: 'service',
  order: 13,
  async load({ db, principal, today }) {
    if (!mayReadCalls(principal) || !(await isOperationsOwner(db, principal))) return null;
    const calls = await personalCalls(db, principal, today);
    if (!calls.length && principal.via === 'session') return null;
    return {
      title: 'Six-month check-ins',
      count: calls.length,
      empty: 'No personal calls due.',
      href: '/service/check-ins',
      linkLabel: 'Review check-ins',
      items: calls.slice(0, 6).map((c) => ({
        id: c.jobId,
        title: c.customer,
        href: '/service/check-ins/' + c.jobId,
        subtitle: [
          c.system,
          c.issues.length
            ? 'Service follow-up · ' +
              c.issues.map((t) => (t.otherSite ? 'Other property · ' : '') + '#' + t.number + ' ' + t.title).join(' · ')
            : 'Personal call',
          c.recentOn ? 'Recently spoke · review the open case first' : null,
        ]
          .filter(Boolean)
          .join(' · '),
        badge: c.issues.length ? 'Service' : c.dueOn < today ? 'Overdue' : 'Today',
        tone: c.issues.length || c.dueOn < today ? 'attention' : 'default',
      })),
    };
  },
});
