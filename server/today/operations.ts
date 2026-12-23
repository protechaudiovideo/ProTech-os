import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { INBOX_TYPE_LABELS, type InboxType } from '@shared/inbox';
import { atLeast } from '@shared/modules';
import type { OperationsReview, OperationsMetric } from '@shared/operations-review';
import { easternWallTime } from '@shared/timeclock/payroll-period';
import { easternDate } from '@shared/today';
import { hasScope } from '../access/middleware';
import { isOperationsOwner } from '../access/owner';
import type { Principal } from '../access/permissions';
import { callFitReview } from '../crm/call-fit';
import { listCalls } from '../crm/call-queue';
import { status } from '../crm/inquiries/feeds';
import type { Db } from '../db';
import { badRequest, forbidden } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { aiUsage } from './ai-usage';
import { signedChangeCoverage } from '../money/signed-change-coverage';
import { billingQueue } from '../money/today';
import { jobInvoiceHistory } from '../money/job-archive';
import { mayReadGuide } from '../service/owner-guide';
import { registeredSiteMatch, supportAtProperty } from '../service/sites';

const required = [
  'crm',
  'projects',
  'proposals',
  'balances',
  'missioncontrol',
  'purchasing',
  'inventory',
] as const;
const allowed = (p: Principal) =>
  p.isAdmin &&
  p.via !== 'device' &&
  atLeast(p.access.crm ?? 'none', 'edit') &&
  required.every((module) => atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view')) &&
  (p.via !== 'token' || p.scopes?.includes('core:read') === true);
const input = z.strictObject({ period: z.enum(['current', 'previous']).default('current') });

function metric(
  key: string,
  label: string,
  count: number | null,
  detail: string,
  href: string,
): OperationsMetric {
  return { key, label, count, detail, href };
}

function rank(rows: { label: string; count: number }[]) {
  const values = new Map<string, number>();
  for (const row of rows) values.set(row.label, (values.get(row.label) ?? 0) + Number(row.count));
  return [...values]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

// Share the Today card's signed due-date rules. A payment or archive conflict
// belongs in review even if no native invoice number was entered on the schedule.
async function dueWork(db: Db, today: string) {
  const { due, review } = await billingQueue(db, 0, today);
  const links = new Map(review.map((r) => [r.jobId, r.url]));
  const issued = new Set<string>();
  const claims = new Set<string>();
  if (due.length) {
    const rows = (
      await db.execute<{ id: string; occupied: boolean; disputed: boolean }>(sql`
      select m.id,(m.invoice_number is not null or m.invoiced_at is not null or m.paid_at is not null
        or m.amount_cents<=0 or m.archived_at is not null or exists(select from core.invoices i
          where i.milestone_id=m.id and i.status<>'void')) occupied,
        (coalesce(m.paid_cents,0)<>0 or m.approval_status='declined' or
           (m.invoice_number is null)<>(m.invoiced_at is null)) disputed
      from core.invoice_milestones m where m.id in (${sql.join(
        due.map((x) => sql`${x.milestoneId}::uuid`),
        sql`,`,
      )})`)
    ).rows;
    for (const r of rows) {
      if (r.occupied) issued.add(r.id);
      if (r.disputed) claims.add(r.id);
    }
    if (rows.length !== due.length) throw new Error('Schedule changed during review.');
  }
  const archives = new Map<string, boolean>();
  const ready: string[] = [];
  for (const item of due) {
    if (claims.has(item.milestoneId) && !item.invoiced) {
      links.set(item.jobId, item.url);
    } else if (!item.invoiced && !issued.has(item.milestoneId)) {
      if (!archives.has(item.jobId)) archives.set(item.jobId, !!(await jobInvoiceHistory(db, item.jobId)));
      if (archives.get(item.jobId)) links.set(item.jobId, item.url);
      else ready.push(item.url);
    }
  }
  return { ready, review: [...links.values()] };
}

// Read, never create, the underlying work. The current inbox and today's holds
// are a separate snapshot from historical activity during the selected month.
export async function operationsReview(
  db: Db,
  p: Principal,
  args: unknown,
  now = new Date(),
): Promise<OperationsReview> {
  if (!allowed(p) || !(await isOperationsOwner(db, p))) throw forbidden();
  const parsed = input.safeParse(args);
  if (!parsed.success) throw badRequest('Select this month or last month.');
  const asOf = easternDate(now);
  const previous = parsed.data.period === 'previous';
  const first = easternWallTime(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)) - Number(previous), 1);
  const last = previous
    ? easternWallTime(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)), 1)
    : new Date(now.getTime() + 1);
  const start = first.toISOString(),
    end = last.toISOString();
  const [queue, feeds, snapshots, sources, decisions, delays, usage, changes, service, elapsed, billing, callFit] =
    await Promise.all([
      listCalls(db, p, { scope: 'today', offset: 0, limit: 1 }, asOf).catch(() => null),
      status(db).catch(() => null),
      db.execute<Record<string, number>>(sql`
     with active as (
       select id,dtools_id from core.projects where status='active' and completed_at is null
     ), waiting as (
       select job_id from core.job_kickoff_events k join active j on j.id=k.job_id
       where k.data->>'action'='return' and k.data->>'ownerId'=${p.userId}
         and not exists(select from core.job_kickoff_events a where a.job_id=k.job_id and a.data->>'action'='resolve' and a.data->>'issueId'=k.id::text)
     ), duplicate_issue as (
       select r.core_project_id,r.issue_ref from purchasing.requests r
       where nullif(btrim(r.issue_ref),'') is not null and r.status in ('open','flagged')
       and r.core_project_id is not null group by r.core_project_id,r.issue_ref having count(*)>1
     )
     select (select count(distinct job_id) from waiting)::int as waiting,
       (select count(*) from duplicate_issue)::int as duplicates,
       (select count(*) from core.daily_report_issues i join active j on i.job_id=j.id
         where i.kind in ('change','scope','scope_review') and i.resolved_at is null and i.withdrawn_at is null)::int as extras,
       (select count(distinct i.job_id) from core.daily_report_issues i join active j on i.job_id=j.id
         where i.due_date < ${asOf}::date and i.resolved_at is null and i.withdrawn_at is null)::int as overdue,
       (select count(*) from purchasing.orders where status in ('prepared','needs_approval','approved','claimed','failed')
         and order_by < ${asOf}::date)::int as late,
       (select count(*) from purchasing.orders where uncertain_at is not null and status not in ('placed','shipped','partial','received','cancelled','declined'))::int as uncertain,
       (select count(*) from active j where not exists (select from core.invoice_schedules s where s.job_id=j.id))::int as outside,
       (select count(*) from core.job_punch_items i join active j on j.id=i.job_id
         where i.resolved_on is null and i.due_date<${asOf}::date)::int as punch`),
      db.execute<Record<string, number>>(sql`
      with leads as (
        select lead_id,count(*) as messages from core.sales_inquiries
        where received_at>=${start}::timestamptz and received_at<${end}::timestamptz
        and state='lead' and lead_id is not null group by lead_id
      )
      select (select count(*) from leads)::int as leads,
        (select coalesce(sum(messages),0) from leads)::int as messages,
        (select count(*) from core.lead_call_outcomes where created_at>=${start}::timestamptz and created_at<${end}::timestamptz
          and outcome='no_answer')::int as unanswered,
        (select count(*) from core.lead_call_outcomes where created_at>=${start}::timestamptz and created_at<${end}::timestamptz
          and outcome='booked')::int as booked,
        (select count(distinct job_id) from core.job_kickoff_events where created_at>=${start}::timestamptz and created_at<${end}::timestamptz
          and data->>'action'='return' and data->>'ownerId'=${p.userId})::int as owner_jobs`),
      db.execute<{ key: string; count: number }>(sql`
      select type as key,count(*)::int as count from core.inbox_items where answered_by_id=${p.userId}
       and answered_at>=${start}::timestamptz and answered_at<${end}::timestamptz group by type`),
      db.execute<{ label: string; count: number }>(sql`
      with reasons as (
        select distinct visit_id,check_id,case
          when check_id in ('site','placement','location','builder','external','trade','walk','conceal') then 'Site or placement'
          when check_id in ('bench','rack-bench','equipment','materials','stock','staging','load') then 'Equipment or staging'
          when check_id in ('dispatch','crew') or check_id like 'ack-%' then 'Dispatch or crew'
          when check_id like 'test%' or check_id like 'feature-%' or check_id like 'point-%'
            or check_id in ('commission','qc','photo','room-photo','identity','length') then 'Testing or proof'
          when check_id in ('network','damage','work') then 'Field work or connectivity'
          else 'Other field checks' end as reason
        from core.field_evidence where created_at>=${start}::timestamptz and created_at<${end}::timestamptz
          and outcome in ('failed','pending')
      ) select reason as label,count(*)::int as count from reasons group by reason`),
      aiUsage(db, p, first, last).catch(() => null),
      signedChangeCoverage(db, p).catch(() => null),
      mayReadGuide(p)
        ? db
            .execute<{ handoffs: number; contact: boolean }>(
              sql`
      select (select count(*) from core.job_handovers h
        join core.projects j on j.id=h.job_id
        left join core.job_closeout jc on jc.job_id=j.id
        left join core.service_sites s on s.id::text=jc.register_synced->>'siteId' and ${registeredSiteMatch}
        where h.handover_on is not null and
          (s.id is null or h.support_on is null or nullif(trim(h.support_owner), '') is null or not (${supportAtProperty})))::int handoffs,
        exists(select from core.service_support_contacts where revoked_at is null
          and ${asOf}::date between verified_on and valid_through) as contact`,
            )
            .then((r) => r.rows[0]!)
            .catch(() => null)
        : null,
      // Count due dates rather than attempts. Late logging is evidence of a gap in the
      // record. An absent event cannot establish what happened on an outside phone.
      db
        .execute<{ late: number; longest: number; delayed: number; field_days: number; retests: number }>(
          sql`
      with period as (
        select (${start}::timestamptz at time zone 'America/New_York')::date first_day,
          least(${asOf}::date,(${end}::timestamptz at time zone 'America/New_York')::date) last_day
      ), callbacks as (
        select f.lead_id,f.due_on,
          max(least(last_day,coalesce((f.done_at at time zone 'America/New_York')::date,last_day))-f.due_on) days
        from core.follow_ups f cross join period
        where f.due_on>=first_day and f.due_on<last_day
          and (f.created_at at time zone 'America/New_York')::date<=f.due_on
        group by f.lead_id,f.due_on
      ), field as (
        select job_id,least(last_day,
          coalesce((resolved_at at time zone 'America/New_York')::date,last_day),
          coalesce((withdrawn_at at time zone 'America/New_York')::date,last_day))-due_date as days
        from core.daily_report_issues cross join period
        where due_date>=first_day and due_date<last_day
          and (created_at at time zone 'America/New_York')::date<=due_date
      ), retests as (
        select distinct e.visit_id,e.check_id from core.field_evidence e
        where e.created_at>=${start}::timestamptz and e.created_at<${end}::timestamptz and e.outcome='passed'
          and exists (select from core.field_evidence failed where failed.visit_id=e.visit_id and failed.check_id=e.check_id
            and failed.revision=e.revision and failed.basis=e.basis and failed.outcome in ('failed','pending')
            and (failed.created_at at time zone 'America/New_York')::date<(e.created_at at time zone 'America/New_York')::date)
      )
      select (select count(*) from callbacks where days>0)::int late,
        (select coalesce(max(days),0) from callbacks where days>0)::int longest,
        (select count(distinct job_id) from field where days>0)::int delayed,
        (select coalesce(max(days),0) from field where days>0)::int field_days,
        (select count(*) from retests)::int retests`,
        )
        .then((r) => r.rows[0]!)
        .catch(() => null),
      dueWork(db, asOf).catch(() => null),
      callFitReview(db, p.userId, start, end).catch(() => null),
    ]);
  const w = snapshots.rows[0]!,
    m = sources.rows[0]!;
  const toInvoice = billing?.ready;
  const connected = feeds?.sources.filter((s) => s.status === 'connected').length;
  return {
    asOf,
    month: easternDate(first).slice(0, 7),
    current: [
      metric(
        'calls',
        'Overdue callbacks',
        queue?.callCounts.overdue ?? null,
        'Open leads with a promised date before today. A phone log alone cannot close a callback.',
        '/',
      ),
      metric(
        'review',
        'Inquiries to match',
        feeds?.reviewCount ?? null,
        feeds
          ? `${connected} of ${feeds.sources.length} sources connected. Check missing feeds before relying on the count.`
          : 'Source status unavailable. Check the original inbox.',
        '/pipeline',
      ),
      metric(
        'owner',
        'Jobs waiting on you',
        w.waiting,
        'Open kickoff questions assigned to you, counted once per active job.',
        '/projects',
      ),
      metric(
        'extras',
        'Possible extras',
        w.extras,
        'Unresolved field changes and scope questions. Verify before billing.',
        '/projects',
      ),
      metric(
        'due_events',
        'Due stages without an invoice',
        toInvoice?.length ?? null,
        'Signed milestones due through today. Verify any outside payments and D-Tools history before issuing.',
        toInvoice?.length === 1 ? toInvoice[0]! : '/invoices',
      ),
      metric(
        'event_review',
        'Jobs with milestones to verify',
        billing?.review.length ?? null,
        'Check installation proof, dates, scope changes and prior billing.',
        billing?.review.length === 1 ? billing.review[0]! : '/invoices',
      ),
      metric(
        'change_invoices',
        'Jobs with changes left to invoice',
        changes?.incompleteJobs ?? null,
        'Signed additions above their OS invoice totals, including completed jobs. Check original records before billing.',
        '/projects',
      ),
      metric(
        'change_review',
        'Jobs with unclear change records',
        changes?.uncertainJobs ?? null,
        'Verify the signature, site and invoice links. A job with several changes can appear in both counts.',
        '/projects',
      ),
      ...(mayReadGuide(p)
        ? [
            metric(
              'support',
              'Jobs missing a support handoff',
              service?.handoffs ?? null,
              'The site, service register or support owner needs confirmation after handover. A declined plan still needs a handoff.',
              '/service',
            ),
            metric(
              'contact',
              'Support line to verify',
              service ? Number(!service.contact) : null,
              'Confirm current ProVision contact evidence before approving a client guide.',
              '/service',
            ),
          ]
        : []),
      metric(
        'duplicates',
        'Repeated part requests',
        w.duplicates,
        'Two open requests tied to the same issue. Separate items may be intentional.',
        '/purchasing',
      ),
      metric(
        'late',
        'Orders past their order date',
        w.late,
        'Open carts still awaiting placement.',
        '/purchasing',
      ),
      metric(
        'uncertain',
        'Orders to verify',
        w.uncertain,
        'Check supplier receipts before retrying.',
        '/purchasing',
      ),
      metric(
        'overdue',
        'Jobs with late field follow-up',
        w.overdue,
        'Active jobs with an open report item past its due date.',
        '/projects',
      ),
      metric(
        'punch',
        'Past-due punch items',
        w.punch,
        'Still assigned after handover or holding completion.',
        '/projects',
      ),
      metric(
        'outside',
        'Jobs without an OS invoice schedule',
        w.outside,
        'Compare the signed agreement with existing invoices, including D-Tools history. Never assume an unpaid balance.',
        '/invoices',
      ),
    ],
    monthTotals: [
      metric(
        'leads',
        'Inquiries grouped into leads',
        m.leads,
        `${m.messages} original messages linked to ${m.leads} distinct leads. Excludes unconnected sources.`,
        '/pipeline',
      ),
      metric(
        'late_callbacks',
        'Callback dates missed in OS',
        elapsed?.late ?? null,
        elapsed
          ? `One per lead and date left open beyond the promised day. Longest delay was ${elapsed.longest} days through the reporting cutoff. Calls outside OS may be missing.`
          : 'Follow-up dates are unavailable.',
        '/pipeline',
      ),
      metric(
        'unanswered',
        'No-answer attempts',
        m.unanswered,
        'Attempts recorded without reaching the client.',
        '/pipeline',
      ),
      metric(
        'booked',
        'Booked consultations',
        m.booked,
        'Recorded bookings. Attendance is tracked separately.',
        '/pipeline',
      ),
      metric(
        'delayed_jobs',
        'Jobs with late report actions',
        elapsed?.delayed ?? null,
        elapsed
          ? `For actions due this month, the longest delay was ${elapsed.field_days} days through the reporting cutoff. The dates track follow-up work.`
          : 'Field dates are unavailable.',
        '/projects',
      ),
      metric(
        'retests',
        'Checks passed on a later day',
        elapsed?.retests ?? null,
        'Same visit and specification, previously pending or failed. Several checks can share one return visit.',
        '/projects',
      ),
      metric(
        'owner_jobs',
        'Jobs referred to you',
        m.owner_jobs,
        'Jobs with a new kickoff question assigned to you during the month.',
        '/projects',
      ),
    ],
    decisions: rank(
      decisions.rows.map((r) => ({
        label: Object.hasOwn(INBOX_TYPE_LABELS, r.key)
          ? INBOX_TYPE_LABELS[r.key as InboxType]
          : 'Other decision',
        count: r.count,
      })),
    ),
    callFit,
    recovery: rank(delays.rows),
    usage,
  };
}

registerTool({
  name: 'core_operations_review',
  module: 'core',
  access: 'read',
  strictInput: true,
  permitted: allowed,
  input: input.shape,
  description:
    'Private owner review of current workflow exceptions and this or last month in Philadelphia. Includes signed-in owner bookings and passes by saved fit suggestion, late callbacks, overdue report actions, retests, signed installments due without a recorded invoice, change invoice coverage, Inbox decisions, estimated AI fees, reservations and missing evidence. Guide-specific support checks require Service and Projects management with Service read scope. Unavailable counts are unknown. Requires core, CRM, Projects, Proposals, Balances, Mission Control, Purchasing and Inventory reads. Never sends or initiates work.',
  handler: (args, { db, principal }) => operationsReview(db, principal, args),
});
export async function canOpenOperations(db: Db, p: Principal) {
  return p.via === 'session' && allowed(p) && isOperationsOwner(db, p);
}
