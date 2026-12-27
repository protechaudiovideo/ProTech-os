// Read-only, owner dashboard. Never change the timecard or the quote.
// On-site presence and billed crew work measure different things. Compare
// original tasks to the original accepted quote even after a change was applied.
import { sql } from 'drizzle-orm';
import { easternDateTime } from '@shared/timeclock/payroll-period';
import { calculateQuote } from '@shared/proposals/calc';
import { quoteContentSchema } from '@shared/proposals/schemas';
import type { Db } from '../db';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { billingIdentities } from './identity';
import { lunchNeedsReview, lunchSpans, type LunchSpan } from '../timeclock/lunch-coverage';

// Read explicit labels only. Unclassified notes never establish working time by category.
const WORK_TYPES = [
  'installation', 'prewire', 'programming', 'troubleshooting', 'addition',
  'warranty', 'training', 'preparation', 'pm',
] as const;
type WorkType = typeof WORK_TYPES[number];

function workType(tag: string | null): WorkType | null {
  if (tag === 'project management') return 'pm';
  return WORK_TYPES.find(t => t === tag) ?? null;
}

type Job = {
  id: string; name: string; completed: string | null; customer: string | null; historical: boolean;
  linked: boolean; uncertainCompletion: boolean; unmatchedChange: boolean; unclockedVisit: boolean; flaggedScope: boolean;
};
type Offer = { job: string; content: string; customer: string | null; accepted: boolean; base: string; imported: boolean };
type Change = { job: string; verified: boolean; minutes: number | null; technicianHours: number | null; unclear: boolean };
type Block = {
  job: string; start: number; end: number | null; location: string; tag: string | null; minutes: number | null;
  conflict: boolean; outside: boolean; invalid: boolean; possibleRemote: boolean;
  employee: boolean; subcontractor: boolean; invoiceLabel: string | null; invoiceMinutes: number | null;
  workDate: string | null; lunchStart: string | null; lunchMinutes: number | null;
  lunchSpans: LunchSpan[] | null;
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
  const missing = { quotedHours: null, quotedProgrammingHours: null, quotedCrewHours: null, proposalUnit: 'unknown' };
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
    let minutes = 0, combined = false, unclearUnit = false;
    for (const line of quote.lines) {
      const t = totals.lines[line.id];
      if (!t?.included) continue;
      if (line.kind === 'labor') {
        if (line.laborType === 'Programming') minutes += t.laborHundredths * .6;
        // Native crew tasks default to an empty labor type. A custom
        // labor type has no guaranteed crew or technician unit.
        else if (t.laborHundredths && !['', 'Installation', 'Prewire', 'Training'].includes(line.laborType)) unclearUnit = true;
      } else if (t.programmingMinutes != null) minutes += t.programmingMinutes;
      else if (line.kind === 'equipment' && t.laborHundredths && line.laborBasis !== 'total') combined = true;
    }
    if (totals.hours <= 0) issues.add('No labor in the accepted proposal.');
    if (combined) issues.add('Some quoted installation and programming time is combined.');
    if (offer.imported) issues.add('Verify the legacy estimate and external changes.');
    if (unclearUnit) issues.add('Check the unit of the custom labor type in the accepted proposal.');
    if (combined || unclearUnit || offer.imported || !totals.hours) return { ...missing, quotedHours: totals.hours };
    const programming = rounded(minutes / 60);
    const crew = rounded(totals.hours - programming);
    const proposalUnit = !programming ? 'crew_hours' : !crew ? 'programming_person_hours' : 'crew_plus_programming_person_hours';
    return { quotedHours: totals.hours, quotedProgrammingHours: programming, quotedCrewHours: crew, proposalUnit };
  } catch {
    issues.add('The original signed totals could not be verified.');
    return missing;
  }
}

// Field changes use minutes before minimums. Capped office labor still contributes elapsed time once for variance.
// Only legacy office changes use technician-hours. Don't turn a technician-hour, monetary credit, pending
// approval or a legacy import into an assumed crew-hour.
function changesFor(job: Job, rows: Change[], issues: Set<string>) {
  const crew = rows.filter(r => r.verified && !r.unclear && r.minutes != null && r.minutes <= 60000);
  const office = rows.filter(r => r.verified && !r.unclear && r.technicianHours != null);
  const unclear = job.unmatchedChange || rows.some(r => !r.verified || r.unclear ||
    (r.minutes == null && r.technicianHours == null) || (r.minutes ?? 0) > 60000);
  if (unclear) issues.add('Check unsigned changes, credits or missing change details.');
  if (job.historical) issues.add('Legacy change hours need a separate D-Tools check.');
  const crewHours = rounded(crew.reduce((t, r) => t + r.minutes!, 0) / 60);
  return {
    approvedChangeHours: unclear || job.historical || office.length ? null : crewHours,
    signedFieldHours: crew.length ? crewHours : null,
    signedTechnicianHours: office.length ? rounded(office.reduce((n, r) => n + r.technicianHours!, 0)) : null,
  };
}

// Lunch belongs to the Eastern day of the punch. Intersect before merging
// crew coverage so one worker eating never pauses another worker's shift.
function lunchOverlap(block: Block, end: number): Interval | null {
  if (!block.workDate || !block.lunchStart || !block.lunchMinutes) return null;
  const lunch = +easternDateTime(block.workDate, block.lunchStart);
  const start = Math.max(lunch, block.start);
  const until = Math.min(lunch + block.lunchMinutes * 60_000, end);
  return until > start ? { start, end: until } : null;
}

function measure(job: Job, rows: Block[], offer: ReturnType<typeof originalProposal>, issues: Set<string>) {
  const site: Interval[] = [], direct: (Interval & { minutes: number })[] = [];
  const byWorkType: Partial<Record<WorkType, number>> = {};
  let person = 0, remote = 0, unclassified = 0, installation = 0;
  let linked = 0, includedEntries = 0, drive = 0, other = 0;
  let paidLunch = 0, missingLunchEntries = 0, ambiguousLunchEntries = 0, disputedLunchEntries = 0;
  let handsOn = 0, programming = 0, unknownInstallation = false, unknownProgramming = false;
  // An invoice supports minutes, never a claim of observed presence. Estimated
  // boundaries are a subset of the invoiced total, not extra person-hours.
  let invoiced = 0, estimated = 0, unsupported = 0;
  const subcontractorEntries = rows.filter(block => block.subcontractor).length;
  let invoicedEntries = 0, estimatedEntries = 0, unsupportedTimedEntries = 0, unknownWorkerEntries = 0;
  let complete = true;
  function hold(reason: string) {
    issues.add(reason);
    complete = false;
  }
  if (!job.linked) hold('No Timeclock project link.');
  if (!job.completed) hold('Completion date unavailable.');
  else if (job.uncertainCompletion) hold('Check the completion status and project dates.');
  if (job.unclockedVisit) hold('A daily report has no linked employee time that day.');
  if (subcontractorEntries) hold('Check subcontractor scope separately. Invoiced minutes do not establish crew presence.');
  for (const block of rows) {
    const { start, end, minutes, location } = block;
    if (!block.subcontractor && !block.employee) {
      unknownWorkerEntries++;
      hold('Check the worker type or invoice source.');
      continue;
    }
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
    const net = (span - minutes * 60000) / hour;
    if (block.subcontractor) {
      if (!block.invoiceLabel || minutes !== 0 || !block.invoiceMinutes ||
          block.invoiceMinutes > 1439 || block.invoiceMinutes * 60_000 !== span) {
        unsupported += net;
        unsupportedTimedEntries++;
        continue;
      }
      invoiced += net;
      invoicedEntries++;
      if (block.invoiceLabel !== 'Times on invoice') {
        estimated += net;
        estimatedEntries++;
      }
      continue;
    }
    // Preserve all usable employee time, including shifts with no work tag.
    linked += net;
    includedEntries++;
    // Corrections can invalidate a saved answer, even on a different stop
    // or project. Preserve paid hours while withholding unsupported splits.
    const disputed = block.lunchMinutes != null && block.workDate != null &&
      lunchNeedsReview(block.workDate, block.lunchStart, block.lunchMinutes, block.lunchSpans);
    const lunch = disputed ? null : lunchOverlap(block, end);
    const lunchHours = lunch ? (lunch.end - lunch.start) / hour : 0;
    paidLunch += lunchHours;
    // Untimed unpaid breaks are already deducted from net. Never assume a
    // second deduction is safe when both types occur on the same punch.
    const unknown = block.lunchMinutes == null || disputed || (!!lunch && minutes > 0);
    if (block.lunchMinutes == null) missingLunchEntries++;
    else if (disputed) disputedLunchEntries++;
    else if (unknown) ambiguousLunchEntries++;
    if (location === 'drive') { drive += net; continue; }
    if (location !== 'on-site' && location !== 'remote') {
      other += net;
      if (!['warehouse', 'service-call', 'consultation'].includes(location)) hold('Check an unknown activity.');
      continue;
    }
    if (block.possibleRemote) hold('Check unlinked remote work on a visit day.');
    if (location === 'on-site') site.push({ start, end });
    person += net;
    if (location === 'remote') remote += net;
    const type = workType(block.tag);
    if (!type) {
      unclassified += net;
      hold('Some time has a missing or ambiguous work type.');
      continue;
    }
    byWorkType[type] = (byWorkType[type] ?? 0) + net;
    if (type === 'programming') {
      if (unknown) unknownProgramming = true;
      else programming += net - lunchHours;
    }
    if (type === 'installation' || type === 'prewire' || type === 'training') {
      if (location !== 'on-site') { hold('Check off-site crew work.'); continue; }
      installation += net;
      if (unknown) { unknownInstallation = true; continue; }
      handsOn += net - lunchHours;
      if (!lunch) direct.push({ start, end, minutes });
      else {
        if (start < lunch.start) direct.push({ start, end: lunch.start, minutes: 0 });
        if (lunch.end < end) direct.push({ start: lunch.end, end, minutes: 0 });
      }
    }
  }
  if (!person && job.linked) hold('No usable site or remote time.');
  if (missingLunchEntries) hold('Lunch was not recorded for some shifts. Confirm lunch or no lunch.');
  if (disputedLunchEntries) hold('A saved paid lunch no longer fits the recorded shifts. Check the times.');
  if (ambiguousLunchEntries) hold('Paid lunch and an untimed unpaid break share a shift. Check the times.');
  if (offer.quotedCrewHours && !handsOn && !unknownInstallation) hold('No tagged on-site time for planned crew work.');
  if (offer.quotedProgrammingHours && !programming && !unknownProgramming) hold('No separate programming block recorded.');
  // Programming is separate labor even during an installation. Do not add
  // it to the site's elapsed duration. Other categories stay visible but
  // never train original work as though a callback were an installation.
  // A solo break is exact. For overlapping installation shifts Timeclock
  // records minutes, but cannot tell us when the whole crew stopped.
  let soloBreakMinutes = 0, sharedBreak = false;
  for (const shift of direct) {
    if (!shift.minutes) continue;
    if (direct.some(other => other !== shift && other.start < shift.end && other.end > shift.start)) {
      sharedBreak = true;
      hold('Break timing is unavailable for shared crew work.');
    } else soloBreakMinutes += shift.minutes;
  }
  const crew = elapsed(direct) - soloBreakMinutes / 60;
  const original = crew + programming;
  if (!original && person && complete) hold('No original work block recorded.');
  const originalHours = complete && original > 0 ? rounded(original) : null;
  for (const key of WORK_TYPES) if (byWorkType[key] != null) byWorkType[key] = rounded(byWorkType[key]!);
  return {
    linkedPersonHours: linked + invoiced ? rounded(linked + invoiced) : null,
    employeePersonHours: linked ? rounded(linked) : null,
    subcontractor: {
      invoicedEntries, invoicedPersonHours: invoicedEntries ? rounded(invoiced) : null,
      estimatedBoundaryEntries: estimatedEntries, estimatedBoundaryPersonHours: estimatedEntries ? rounded(estimated) : null,
      unsupportedEntries: subcontractorEntries - invoicedEntries, unsupportedTimedEntries,
      unsupportedPersonHours: unsupportedTimedEntries ? rounded(unsupported) : null,
    },
    unknownWorkerEntries, excludedEntries: rows.length - includedEntries - invoicedEntries,
    paidLunchHours: linked && !missingLunchEntries && !disputedLunchEntries ? rounded(paidLunch) : null,
    missingLunchEntries, ambiguousLunchEntries, disputedLunchEntries,
    drivePersonHours: drive ? rounded(drive) : null,
    otherPersonHours: other ? rounded(other) : null,
    pmPersonHours: byWorkType.pm ?? null,
    installationPersonHours: installation ? rounded(installation) : null,
    handsOnPersonHours: installation && !unknownInstallation ? rounded(handsOn) : null,
    installationCrewHours: installation && !unknownInstallation && !sharedBreak ? rounded(crew) : null,
    onSiteHours: site.length ? rounded(elapsed(site)) : null,
    personHours: person ? rounded(person) : null,
    remoteHours: remote ? rounded(remote) : null,
    programmingHours: byWorkType.programming && !unknownProgramming ? rounded(programming) : null,
    // The work tag carries no change order ID. Never match on duration alone.
    additionHours: byWorkType.addition ?? null, unmatchedAdditionHours: byWorkType.addition ?? null,
    unclassifiedHours: person ? rounded(unclassified) : null, originalHours, byWorkType,
  };
}

export async function fieldReconciliation(db: Db, limit = 10, offset = 0, jobId?: string) {
  const completed = sql`(lower(j.status)='completed' or (lower(j.status)='active' and j.completed_at is not null))
    ${jobId ? sql`and j.id=${jobId}::uuid` : sql``}`;
  const createdDay = sql`(coalesce(j.dtools_created_at,j.created_at) at time zone 'America/New_York')::date`;
  const completedDay = sql`(j.completed_at at time zone 'America/New_York')::date`;
  const entryDay = sql`((e.clock_in_time at time zone 'UTC') at time zone 'America/New_York')::date`;
  const employee = sql`u.employment_type='employee' and coalesce(e.notes,'') !~* '^[[:space:]]*[[]invoice'`;
  const { rows: jobs } = await db.execute<Job>(sql`
    select j.id, j.name, ${completedDay}::text as completed,
      lower(j.status)<>'completed' or ${completedDay}<${createdDay} or j.completed_at>now() as "uncertainCompletion",
      j.customer_id as customer, j.dtools_id is not null as historical,
      exists(select 1 from timeclock.projects p where p.core_project_id=j.id) as linked,
      exists(select 1 from core.daily_reports r where r.job_id=j.id and r.scope_changes <> '[]'::jsonb) as "flaggedScope",
      exists(select 1 from core.daily_reports r where r.job_id=j.id and not exists (
        select 1 from timeclock.time_entries e join timeclock.projects p on p.id=e.project_id
        join timeclock.users u on u.id=e.user_id
        where p.core_project_id=j.id and ${employee} and e.location_type in ('on-site','remote')
          and e.clock_in_time < (((r.report_date+1)::timestamp at time zone 'America/New_York') at time zone 'UTC')
          and e.clock_out_time > ((r.report_date::timestamp at time zone 'America/New_York') at time zone 'UTC')
      )) as "unclockedVisit",
      (exists(select 1 from proposals.change_orders c join proposals.projects p on p.id=c.project_id and p.tenant_id=c.tenant_id
        where p.core_project_id=j.id and c.status='accepted' and not exists (
          select 1 from proposals.change_order_links l join core.change_orders o on o.id=l.lifecycle_change_order_id
          where l.tenant_id=c.tenant_id and l.kind='change_order' and l.ref_id=c.id and o.job_id=j.id))
       or exists(select 1 from core.client_documents d left join core.change_orders o on o.id=d.change_order_id
         where d.job_id=j.id and d.kind='change_order' and (d.accepted_at is not null or d.signed_at is not null)
           and (o.job_id is distinct from j.id or o.status<>'sent' or o.field->>'kind'='courtesy'))) as "unmatchedChange"
    from core.projects j where ${completed}
    order by j.completed_at desc nulls last,j.updated_at desc,j.id limit ${limit} offset ${offset}`);
  const total = (await db.execute<{ n: number }>(sql`select count(*)::int n from core.projects j where ${completed}`)).rows[0]!.n;
  const ids = jobs.map(j => j.id);
  if (!ids.length) return { total, nextOffset: null, items: [] };
  const list = sql.join(ids.map(id => sql`${id}::uuid`), sql`,`);
  const getOffers = () => db.execute<Offer>(sql`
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
        and not exists (select 1 from proposals.projects p where p.tenant_id=q.tenant_id and p.quote_id=q.id)`);
  const getChanges = () => db.execute<Change>(sql`
      select o.job_id as job,
        (o.status='sent' and d.accepted_at is not null and d.signed_at is not null and d.declined_at is null
          and d.job_id=o.job_id and d.ref_id=o.id::text and d.customer_id=j.customer_id
          and (d.signed_at at time zone 'America/New_York')::date between ${createdDay} and ${completedDay}
          and (d.accepted_at at time zone 'America/New_York')::date between ${createdDay} and ${completedDay}
          and d.accepted_total_cents is not null and (d.signing_total_cents is null or d.signing_total_cents=d.accepted_total_cents)
          and (o.reviewed_site is null or o.reviewed_site=jsonb_build_object('customerId',j.customer_id,'propertyId',j.property_id))
          and count(*) over (partition by o.id)=1) is true as verified,
        case when o.field is null and o.labor_unit in ('elapsed_crew_hour','capped_technician_hour') then t.crew_minutes
          when jsonb_typeof(o.field->'minutes')='number' and o.field->>'minutes' ~ '^[0-9]{1,5}$'
          and o.field->>'kind' in ('addition','extension') then (o.field->>'minutes')::int end as minutes,
        case when o.field is null and coalesce(o.labor_unit,'technician_hour')='technician_hour' then t.technician_hours end as "technicianHours",
        (o.field is null and t.missing or t.credit) as unclear
      from core.change_orders o join core.projects j on j.id=o.job_id
      left join core.client_documents d on d.kind='change_order' and d.change_order_id=o.id
      cross join lateral (
        select sum(i.hours*60) filter(where i.kind='labor')::float8 crew_minutes,
          sum(i.hours*i.technicians) filter(where i.kind='labor')::float8 technician_hours,
          coalesce(bool_or(i.kind='credit'),false) credit,
          coalesce(bool_or(i.job_id<>o.job_id or (i.kind='labor' and (i.hours is null or i.hours<=0 or
            (o.labor_unit is distinct from 'elapsed_crew_hour' and (i.technicians is null or i.technicians<=0))))),true) missing
        from core.change_order_items i where i.change_order_id=o.id and i.removed_at is null and i.kind<>'note'
      ) t
      where o.job_id in (${list}) and o.status not in ('declined','courtesy') and o.field->>'kind' is distinct from 'courtesy'
        and (o.status<>'draft' or o.field is not null or exists(
          select 1 from core.change_order_items i where i.change_order_id=o.id and i.removed_at is null and i.kind<>'note'))`);
  const getBlocks = () => db.execute<Block>(sql`
      select p.core_project_id as job, e.location_type as location,
        ${employee} as employee, u.employment_type='subcontractor' as subcontractor,
        -- Only the report importer format and manual tracking-only profile
        -- qualify. Never return a reference, worker identity or note.
        case when u.employment_type='subcontractor' and not u.login_enabled and u.core_user_id is null
          and e.is_manual and e.location_type='on-site'
          and ${entryDay}=((e.clock_out_time at time zone 'UTC') at time zone 'America/New_York')::date
          then substring(e.notes from '^[[]Invoice · (Times on invoice|Estimated from crew|Estimated by admin)[]] .{1,100} · [1-9][0-9]{0,3} invoiced minutes$')
        end as "invoiceLabel",
        substring(e.notes from ' · ([1-9][0-9]{0,3}) invoiced minutes$')::int as "invoiceMinutes",
        -- A second tag can arrive in appended clock-out notes beyond the prefix.
        case when e.notes not like '%[%[%' then
          lower(substring(e.notes from '^[[:space:]]*[[]([a-zA-Z ]{1,24})[]]([[:space:]]|$)')) end as tag,
        (extract(epoch from e.clock_in_time)*1000)::float8 as start, (extract(epoch from e.clock_out_time)*1000)::float8 as "end",
        l.work_date::text as "workDate", to_char(l.start_time,'HH24:MI') as "lunchStart", l.minutes as "lunchMinutes",
        ${lunchSpans} as "lunchSpans",
        e.break_minutes as minutes, e.break_start_time is not null or nullif(trim(e.user_id),'') is null as invalid,
        ${entryDay}<${createdDay} or (j.completed_at is not null and
          (((e.clock_out_time - interval '1 microsecond') at time zone 'UTC') at time zone 'America/New_York')::date>${completedDay}) as outside,
        exists(select 1 from timeclock.time_entries x where x.user_id=e.user_id and x.id<>e.id
          and x.clock_in_time<e.clock_out_time and (x.clock_out_time is null or x.clock_out_time>e.clock_in_time)) as conflict,
        exists(select 1 from timeclock.time_entries x left join timeclock.projects xp on xp.id=x.project_id
          where x.user_id=e.user_id and x.location_type='remote' and xp.core_project_id is null
            and ((x.clock_in_time at time zone 'UTC') at time zone 'America/New_York')::date
              = ((e.clock_in_time at time zone 'UTC') at time zone 'America/New_York')::date) as "possibleRemote"
      from timeclock.time_entries e join timeclock.projects p on p.id=e.project_id join core.projects j on j.id=p.core_project_id
      left join timeclock.users u on u.id=e.user_id
      left join timeclock.paid_lunches l on l.worker_id=e.user_id and l.work_date=${entryDay} and ${employee}
      where p.core_project_id in (${list})`);
  // Exact lookups can run on a single transaction connection. Keep list reads parallel.
  const [owners, offers, changes, blocks] = jobId
    ? [await billingIdentities(db, ids), await getOffers(), await getChanges(), await getBlocks()] as const
    : await Promise.all([billingIdentities(db, ids), getOffers(), getChanges(), getBlocks()]);
  const items = jobs.map(job => {
    const issues = new Set<string>();
    const offer = originalProposal(job, offers.rows.filter(r => r.job === job.id), owners.get(job.id)?.valid === true, issues);
    const change = changesFor(job, changes.rows.filter(r => r.job === job.id), issues);
    const actual = measure(job, blocks.rows.filter(r => r.job === job.id), offer, issues);
    if (offer.quotedCrewHours === 0 && actual.installationPersonHours) issues.add('Check crew work outside the quoted programming.');
    if (offer.quotedProgrammingHours === 0 && actual.programmingHours) issues.add('Check programming outside the quoted crew work.');
    if (job.flaggedScope) issues.add('Check the scope change in the daily report.');
    if ((change.signedFieldHours || change.signedTechnicianHours) && !actual.additionHours) issues.add('Check time for the signed addition.');
    if (actual.unmatchedAdditionHours != null) issues.add('Tagged additions have no verified link to a specific signed change.');
    const varianceHours = !issues.size && actual.originalHours != null && offer.quotedHours != null
      ? rounded(actual.originalHours - offer.quotedHours) : null;
    return { jobId: job.id, jobName: job.name, completedOn: job.completed, ...offer, ...change, ...actual, varianceHours, issues: [...issues] };
  });
  return { total, nextOffset: offset + items.length < total ? offset + items.length : null, items };
}
