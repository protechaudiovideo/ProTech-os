// Read-only, owner dashboard. Never change the timecard or the quote.
// On-site presence and billed crew work measure different things. Compare
// original tasks to the original accepted quote even after a change was applied.
import { sql } from 'drizzle-orm';
import { calculateQuote } from '@shared/proposals/calc';
import { quoteContentSchema } from '@shared/proposals/schemas';
import type { Db } from '../db';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { billingIdentities } from './identity';

// Read explicit labels only. Unclassified notes never establish working time by category.
const WORK_TYPES = [
  'installation', 'prewire', 'programming', 'troubleshooting', 'addition',
  'warranty', 'training', 'preparation',
] as const;
type WorkType = typeof WORK_TYPES[number];

function prefix(notes?: string | null) {
  const match = /^\s*\[([a-z]+)\](?:[ \t]+|(?=\r?\n|$))/i.exec(notes ?? '');
  const type = WORK_TYPES.find(t => t === match?.[1]?.toLowerCase());
  return type && match ? { type, length: match[0].length } : null;
}

function workType(notes?: string | null): WorkType | null {
  const first = prefix(notes);
  return first && !prefix(notes?.slice(first.length)) ? first.type : null;
}

type Job = {
  id: string; name: string; completed: string | null; customer: string | null; historical: boolean;
  linked: boolean; unmatchedChange: boolean; unclockedVisit: boolean; flaggedScope: boolean;
};
type Offer = { job: string; content: string; customer: string | null; accepted: boolean; base: string; imported: boolean };
type Change = { job: string; verified: boolean; minutes: number | null; technicianHours: number | null; unclear: boolean };
type Block = {
  job: string; start: number; end: number | null; location: string; note: string | null; minutes: number | null;
  conflict: boolean; outside: boolean; invalid: boolean; possibleRemote: boolean;
};
type Interval = { start: number; end: number };

const hour = 3600000;
const rounded = (n: number) => Math.round(n * 100) / 100;
function elapsed(rows: Interval[]) {
  let time = 0, until = -Infinity;
  for (const { start, end } of rows.sort((a, b) => a.start - b.start)) {
    time += Math.max(0, end - Math.max(until, start));
    until = Math.max(end, until);
  }
  return time / hour;
}

function originalProposal(job: Job, offers: Offer[], valid: boolean, issues: Set<string>) {
  const missing = { quotedHours: null, quotedProgrammingHours: null };
  if (offers.length === 0) {
    issues.add('No linked accepted proposal.');
    return missing;
  }
  const offer = offers[0]!;
  if (!valid || !job.customer || offers.length !== 1 || !offer.accepted || offer.customer !== job.customer) {
    issues.add('Check the accepted version and customer link.');
    return missing;
  }
  try {
    const quote = quoteContentSchema.parse(JSON.parse(offer.content));
    const totals = calculateQuote(quote);
    if (totals.totalCents !== Number(offer.base) || !totals.includedLineCount ||
        new Set(quote.lines.map(l => l.id)).size !== quote.lines.length) throw Error();
    let minutes = 0, combined = false;
    for (const line of quote.lines) {
      const t = totals.lines[line.id];
      if (!t?.included) continue;
      if (line.kind === 'labor' && line.laborType === 'Programming') minutes += line.quantity * 60;
      else if (t.programmingMinutes != null) minutes += t.programmingMinutes;
      else if (line.kind === 'equipment' && t.laborHundredths && line.laborBasis !== 'total') combined = true;
    }
    if (totals.hours <= 0) issues.add('No labor in the accepted proposal.');
    if (combined) issues.add('Some quoted installation and programming time is combined.');
    if (offer.imported) issues.add('Verify the legacy estimate and external changes.');
    return { quotedHours: totals.hours, quotedProgrammingHours: combined ? null : rounded(minutes / 60) };
  } catch {
    issues.add('The original signed totals could not be verified.');
    return missing;
  }
}

// Field changes are crew-minutes before billing minimums. Office changes are
// technician-hours. Don't turn a technician-hour, monetary credit, pending
// approval or a legacy import into an assumed crew-hour.
function changesFor(job: Job, rows: Change[], issues: Set<string>) {
  const crew = rows.filter(r => r.verified && r.minutes != null);
  const office = rows.filter(r => r.verified && r.technicianHours != null);
  const unclear = job.unmatchedChange || rows.some(r => !r.verified || r.unclear);
  if (unclear) issues.add('Check unsigned changes, credits or missing change details.');
  if (job.historical) issues.add('Legacy change hours need a separate D-Tools check.');
  const crewHours = rounded(crew.reduce((t, r) => t + r.minutes!, 0) / 60);
  return {
    approvedChangeHours: unclear || job.historical || office.length ? null : crewHours,
    signedFieldHours: crew.length ? crewHours : null,
    signedTechnicianHours: office.length ? rounded(office.reduce((n, r) => n + r.technicianHours!, 0)) : null,
  };
}

function measure(job: Job, rows: Block[], issues: Set<string>) {
  const site: Interval[] = [], direct: (Interval & { minutes: number })[] = [];
  const byWorkType: Partial<Record<WorkType, number>> = {};
  let person = 0, remote = 0, unclassified = 0;
  let complete = true;
  function hold(reason: string) {
    issues.add(reason);
    complete = false;
  }
  if (!job.linked) hold('No Timeclock project link.');
  if (!job.completed) hold('Completion date unavailable.');
  if (job.unclockedVisit) hold('A daily report has no linked time that day.');
  for (const block of rows) {
    const { start, end, minutes, location } = block;
    if (end == null) { hold('Open time entry.'); continue; }
    const span = end - start;
    if (!Number.isFinite(span) || span < 30000 || span > 24 * hour || block.invalid ||
        minutes == null || minutes < 0 || minutes * 60000 >= span) {
      hold('Invalid shift or incomplete break record.');
      continue;
    }
    if (block.conflict) { hold('Overlapping entries for one worker.'); continue; }
    if (block.outside) { hold('Time recorded outside project dates.'); continue; }
    if (span > 16 * hour) hold('Check a shift over 16 hours.');
    if (block.possibleRemote) hold('Check unlinked remote work on a visit day.');
    if (location === 'on-site') site.push({ start, end });
    const net = (span - minutes * 60000) / hour;
    person += net;
    if (location === 'remote') remote += net;
    const type = workType(block.note);
    if (!type) {
      unclassified += net;
      hold('Some time has no explicit work type.');
      continue;
    }
    byWorkType[type] = (byWorkType[type] ?? 0) + net;
    if (type === 'installation' || type === 'prewire' || type === 'training') {
      if (location !== 'on-site') hold('Check off-site crew work.');
      else direct.push({ start, end, minutes });
    }
  }
  if (!person && job.linked) hold('No usable site or remote time.');
  // Programming is separate labor even during an installation. Do not add
  // it to the site's elapsed duration. Other categories stay visible but
  // never train original work as though a callback were an installation.
  // A solo break is exact. For overlapping installation shifts Timeclock
  // records minutes, but cannot tell us when the whole crew stopped.
  let soloBreakMinutes = 0;
  for (const shift of direct) {
    if (!shift.minutes) continue;
    if (direct.some(other => other !== shift && other.start < shift.end && other.end > shift.start))
      hold('Break timing is unavailable for shared crew work.');
    else soloBreakMinutes += shift.minutes;
  }
  const original = elapsed(direct) - soloBreakMinutes / 60 + (byWorkType.programming ?? 0);
  if (!original && person && complete) hold('No original work block recorded.');
  const originalHours = complete && original > 0 ? rounded(original) : null;
  for (const key of WORK_TYPES) if (byWorkType[key] != null) byWorkType[key] = rounded(byWorkType[key]!);
  return {
    onSiteHours: site.length ? rounded(elapsed(site)) : null,
    personHours: person ? rounded(person) : null,
    remoteHours: remote ? rounded(remote) : null,
    programmingHours: byWorkType.programming ?? null, additionHours: byWorkType.addition ?? null,
    unclassifiedHours: person ? rounded(unclassified) : null, originalHours, byWorkType,
  };
}

export async function fieldReconciliation(db: Db, limit = 10, offset = 0) {
  const completed = sql`lower(j.status)='completed' or (lower(j.status)='active' and j.completed_at is not null)`;
  const { rows: jobs } = await db.execute<Job>(sql`
    select j.id, j.name, (j.completed_at at time zone 'America/New_York')::date::text as completed,
      j.customer_id as customer, j.dtools_id is not null as historical,
      exists(select 1 from timeclock.projects p where p.core_project_id=j.id) as linked,
      exists(select 1 from core.daily_reports r where r.job_id=j.id and r.scope_changes <> '[]'::jsonb) as "flaggedScope",
      exists(select 1 from core.daily_reports r where r.job_id=j.id and not exists (
        select 1 from timeclock.time_entries e join timeclock.projects p on p.id=e.project_id
        where p.core_project_id=j.id and e.location_type in ('on-site','remote')
          and e.clock_in_time < (((r.report_date+1)::timestamp at time zone 'America/New_York') at time zone 'UTC')
          and e.clock_out_time > ((r.report_date::timestamp at time zone 'America/New_York') at time zone 'UTC')
      )) as "unclockedVisit",
      (exists(select 1 from proposals.change_orders c join proposals.projects p on p.id=c.project_id and p.tenant_id=c.tenant_id
        where p.core_project_id=j.id and c.status='accepted' and not exists (
          select 1 from proposals.change_order_links l join core.change_orders o on o.id=l.lifecycle_change_order_id
          where l.tenant_id=c.tenant_id and l.kind='change_order' and l.ref_id=c.id and o.job_id=j.id))
       or exists(select 1 from core.client_documents d left join core.change_orders o on o.id=d.change_order_id
         where d.job_id=j.id and d.kind='change_order' and (d.accepted_at is not null or d.signed_at is not null)
           and o.job_id is distinct from j.id)) as "unmatchedChange"
    from core.projects j where ${completed}
    order by j.completed_at desc nulls last,j.updated_at desc,j.id limit ${limit} offset ${offset}`);
  const total = (await db.execute<{ n: number }>(sql`select count(*)::int n from core.projects j where ${completed}`)).rows[0]!.n;
  const ids = jobs.map(j => j.id);
  if (!ids.length) return { total, nextOffset: null, items: [] };
  const list = sql.join(ids.map(id => sql`${id}::uuid`), sql`,`);
  const [owners, offers, changes, blocks] = await Promise.all([
    billingIdentities(db, ids),
    db.execute<Offer>(sql`
      select p.core_project_id as job,q.content,c.customer_id as customer,q.status='accepted' as accepted,
        p.base_contract_cents as base, q.source='dtools' as imported
      from proposals.projects p join proposals.quotes q on q.tenant_id=p.tenant_id and q.id=p.quote_id
      join proposals.clients c on c.tenant_id=p.tenant_id and c.id=p.client_id
      where p.core_project_id in (${list}) and p.tenant_id=${PROTECH_TENANT}
        and not exists (select 1 from proposals.change_order_links l where l.tenant_id=p.tenant_id and l.kind='quote' and l.ref_id=p.quote_id)
      union all
      select o.core_project_id,q.content,c.customer_id,true,q.total_cents,true
      from proposals.opportunities o join proposals.quotes q on q.tenant_id=o.tenant_id and q.opportunity_id=o.id
      join proposals.clients c on c.tenant_id=o.tenant_id and c.id=o.client_id
      where o.core_project_id in (${list}) and o.tenant_id=${PROTECH_TENANT} and q.status='accepted' and q.source='dtools'
        and not exists (select 1 from proposals.projects p where p.tenant_id=q.tenant_id and p.quote_id=q.id)`),
    db.execute<Change>(sql`
      select o.job_id as job,
        (o.status='sent' and d.accepted_at is not null and d.signed_at is not null and d.declined_at is null
          and d.job_id=o.job_id and d.ref_id=o.id::text and d.customer_id=j.customer_id
          and d.accepted_total_cents is not null and (d.signing_total_cents is null or d.signing_total_cents=d.accepted_total_cents)
          and (o.reviewed_site is null or o.reviewed_site=jsonb_build_object('customerId',j.customer_id,'propertyId',j.property_id))
          and count(*) over (partition by o.id)=1) is true as verified,
        case when o.field->>'minutes' ~ '^[0-9]{1,5}$' then (o.field->>'minutes')::int end as minutes,
        case when o.field is null then t.technician_hours end as "technicianHours",
        (o.field is not null and (o.field->>'minutes' ~ '^[0-9]{1,5}$') is not true
          or o.field is null and t.missing or t.credit) as unclear
      from core.change_orders o join core.projects j on j.id=o.job_id
      left join core.client_documents d on d.kind='change_order' and d.change_order_id=o.id
      cross join lateral (
        select sum(i.hours*i.technicians) filter(where i.kind='labor')::float8 technician_hours,
          coalesce(bool_or(i.kind='credit'),false) credit,
          coalesce(bool_or(i.job_id<>o.job_id or (i.kind='labor' and (i.hours is null or i.technicians is null or i.technicians<=0 or i.hours<=0))),true) missing
        from core.change_order_items i where i.change_order_id=o.id and i.removed_at is null and i.kind<>'note'
      ) t
      where o.job_id in (${list}) and o.status not in ('declined','courtesy') and o.field->>'kind' is distinct from 'courtesy'
        and (o.status<>'draft' or o.field is not null or exists(
          select 1 from core.change_order_items i where i.change_order_id=o.id and i.removed_at is null and i.kind<>'note'))`),
    db.execute<Block>(sql`
      select p.core_project_id as job, e.location_type as location, left(e.notes,64) as note,
        (extract(epoch from e.clock_in_time)*1000)::float8 as start, (extract(epoch from e.clock_out_time)*1000)::float8 as "end",
        e.break_minutes as minutes, e.break_start_time is not null or nullif(trim(e.user_id),'') is null as invalid,
        e.clock_in_time::date<(coalesce(j.dtools_created_at,j.created_at) at time zone 'UTC')::date
          or (j.completed_at is not null and e.clock_out_time::date>(j.completed_at at time zone 'UTC')::date) as outside,
        exists(select 1 from timeclock.time_entries x where x.user_id=e.user_id and x.id<>e.id
          and x.clock_in_time<e.clock_out_time and (x.clock_out_time is null or x.clock_out_time>e.clock_in_time)) as conflict,
        exists(select 1 from timeclock.time_entries x left join timeclock.projects xp on xp.id=x.project_id
          where x.user_id=e.user_id and x.location_type='remote' and xp.core_project_id is null
            and ((x.clock_in_time at time zone 'UTC') at time zone 'America/New_York')::date
              = ((e.clock_in_time at time zone 'UTC') at time zone 'America/New_York')::date) as "possibleRemote"
      from timeclock.time_entries e join timeclock.projects p on p.id=e.project_id join core.projects j on j.id=p.core_project_id
      where p.core_project_id in (${list}) and e.location_type in ('on-site','remote')`),
  ]);
  const items = jobs.map(job => {
    const issues = new Set<string>();
    const offer = originalProposal(job, offers.rows.filter(r => r.job === job.id), owners.get(job.id)?.valid === true, issues);
    const change = changesFor(job, changes.rows.filter(r => r.job === job.id), issues);
    const actual = measure(job, blocks.rows.filter(r => r.job === job.id), issues);
    if (offer.quotedProgrammingHours && !actual.programmingHours) issues.add('No separate programming block recorded.');
    if (offer.quotedHours && offer.quotedHours > (offer.quotedProgrammingHours ?? 0) && !actual.onSiteHours)
      issues.add('No on-site coverage for planned installation.');
    if (job.flaggedScope && !change.signedFieldHours && !change.signedTechnicianHours)
      issues.add('Check the scope change in the daily report.');
    if ((change.signedFieldHours || change.signedTechnicianHours) && !actual.additionHours) issues.add('Check time for the signed addition.');
    if (actual.additionHours && !change.signedFieldHours && !change.signedTechnicianHours) issues.add('Check work beyond the signed scope.');
    const varianceHours = !issues.size && actual.originalHours != null && offer.quotedHours != null
      ? rounded(actual.originalHours - offer.quotedHours) : null;
    return { jobId: job.id, jobName: job.name, completedOn: job.completed, ...offer, ...change, ...actual, varianceHours, issues: [...issues] };
  });
  return { total, nextOffset: offset + items.length < total ? offset + items.length : null, items };
}
