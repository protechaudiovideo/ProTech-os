import { sql, type SQL } from 'drizzle-orm';
import type { AiCounts, AiTask, AiUsage } from '@shared/ai-usage';
import { atLeast } from '@shared/modules';
import { hasScope } from '../access/middleware';
import { isOperationsOwner } from '../access/owner';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { evidenceEnvironment } from '../engineering/cache';
import { micros } from '../engineering/usage';
import { badRequest, forbidden } from '../lib/http';
import { PROTECH_TENANT } from '../proposals/services/tenants';

const reviewTime = 'Engineering runs have no reliable finish time.';
const transcriptGap = 'Only the latest saved analysis is available, dated by completion. No fee or elapsed time is recorded.';
const tasks = {
  engineering_proposal: ['Proposal review', 'OpenAI', 'Timing is available only while the completed revision is retained.'],
  engineering_estimate: ['Estimate engineering review', 'OpenAI', reviewTime],
  engineering_other: ['Other engineering research', 'OpenAI', 'Includes follow-up research without a linked review. No finish time is recorded.'],
  engineering_field: ['Field engineering question', 'OpenAI', reviewTime],
  engineering_sample: ['Engineering connection test', 'OpenAI', null],
  sales_estimate: ['Consultation estimate', 'OpenAI', null],
  sales_replay: ['Estimate replay', 'OpenAI', null],
  sales_calibration: ['Estimate calibration', 'OpenAI', null],
  sales_transcribe: ['Consultation transcription', 'Deepgram', 'Recording length is separate from processing time. Most runs have no recorded fee.'],
  sales_draft: ['Consultation draft', 'Anthropic', null],
  sales_openai_draft: ['Consultation draft', 'OpenAI', null],
  sales_other_draft: ['Consultation draft', 'Unknown', 'The provider could not be identified.'],
  sales_sample: ['Sales connection test', 'OpenAI', 'Only completed tests are logged, without fees or timing.'],
  proposal_openai: ['Proposal transcript analysis', 'OpenAI', transcriptGap],
  proposal_anthropic: ['Proposal transcript analysis', 'Anthropic', transcriptGap],
  daily_report: ['Daily report formatting', 'OpenAI', 'Timing requires the original formatting receipt. Reopening a draft adds no charge.'],
  parking_read: ['Parking ticket reading', 'Anthropic', 'Only the latest successful read per ticket is retained, without a fee.'],
} as const;
type TaskId = keyof typeof tasks;
type Period = (column: SQL) => SQL;
const elapsed = (start: SQL, finish: SQL) => sql`case when ${finish} >= ${start}
  then round(extract(epoch from (${finish} - ${start})) * 1000)::bigint end`;

// Each query projects the same six fields. No prompt, answer, customer, actor,
// ID, source document, model name or free-text label leaves the database.
function engineering(period: Period, scope: 'field' | 'proposals') {
  const paid = sql`${period(sql`r.started_at`)} and r.environment=${evidenceEnvironment()} and r.model <> 'local-cache'`;
  const meter = sql`case when r.cost_micros is null and r.model='gpt-6.3-astra'
    then jsonb_build_array(r.input_tokens, r.cached_tokens, r.output_tokens, r.searches) end`;
  if (scope === 'field') {
    return sql`select 'engineering_field', r.cost_micros, 0, null::bigint, r.incomplete, ${meter}
      from core.engineering_runs r join core.engineering_field f on f.id=r.id where ${paid}`;
  }
  // A review gets a new revision on every edit. Use only the matching
  // completed revision to time its run. Field resolutions are manual.
  return sql`select case when e.id is not null then 'engineering_estimate'
        when r.quote_id is not null then 'engineering_proposal' else 'engineering_other' end,
      r.cost_micros, 0, ${elapsed(sql`r.started_at`, sql`review.finished`)}, r.incomplete, ${meter}
    from core.engineering_runs r
    left join proposals.estimate_runs e on e.id=r.id
    left join lateral (
      select min(v.checked_at) finished from core.engineering_reviews v
      where v.tenant_id=${PROTECH_TENANT} and v.quote_id=r.quote_id and v.revision=r.id
        and v.status='completed' and r.outcome='completed'
    ) review on true
    where ${paid} and not exists (select from core.engineering_field f where f.id=r.id)
      and (e.id is null or e.tenant_id=${PROTECH_TENANT})
      and not exists (select from proposals.quotes q where q.id=r.quote_id and q.tenant_id<>${PROTECH_TENANT})`;
}

function samples(period: Period) {
  // A delayed finish still belongs to the original attempt. Never multiply
  // a charge if a receipt was delivered twice.
  return sql`select 'engineering_sample', null::bigint, 0, ${elapsed(sql`s.at`, sql`d.at`)}, false,
      case when s.after->>'model'='gpt-6.3-astra' then d.meter end
    from core.audit_log s
    left join lateral (
      select a.at, jsonb_build_array(a.after->>'inputCount', a.after->>'cachedCount',
        a.after->>'outputCount', a.after->>'searches') meter
      from core.audit_log a where a.module='proposals' and a.entity=s.entity and a.entity_id=s.entity_id
        and a.action='engineering.sample.finished' and a.at>=s.at order by a.at, a.id limit 1
    ) d on true
    where s.module='proposals' and s.entity='engineering_sample' and s.action='engineering.sample.started'
      and coalesce(s.after->>'environment','production')=${evidenceEnvironment()} and ${period(sql`s.at`)}`;
}

function sales(period: Period) {
  // A legacy unit is one hundredth of a cent, or 100 USD micros.
  // Its default zero means no receipt. Native drafts also write a rounded
  // consultation receipt, and the estimate report repeats Engineering costs.
  // Exclude those mirrors even when a run crosses a month boundary.
  return sql`select case when kind='native' then 'sales_estimate'
        when source_id like 'blind:%' then 'sales_calibration' else 'sales_replay' end,
      cost_micros, 0, ${elapsed(sql`started_at`, sql`finished_at`)}, status<>'completed', null::jsonb
    from proposals.estimate_runs where tenant_id=${PROTECH_TENANT} and ${period(sql`started_at`)}
    union all
    select case when c.kind='transcribe' then 'sales_transcribe'
        when c.model ilike 'gpt-%' then 'sales_openai_draft'
        when c.model ilike '%claude%' then 'sales_draft' else 'sales_other_draft' end,
      nullif(c.cost_micro_cents,0)*100, 0,
      case when c.ms>=0 then c.ms else ${elapsed(sql`c.started_at`, sql`c.finished_at`)} end,
      c.status in ('failed','running'), null::jsonb
    from proposals.consultation_runs c
    where c.kind in ('transcribe','draft') and ${period(sql`c.started_at`)}
      and not (c.kind='draft' and exists (
        select from proposals.estimate_runs e where e.tenant_id=${PROTECH_TENANT} and e.kind='native'
          and e.source_id=c.consultation_id::text and e.request_id=c.id))`;
}

// Older analysis records only retain the last result. Their metadata is text
// JSON, so a damaged import must not break the monthly review.
function transcriptAnalyses(period: Period) {
  return sql`select case when source='openai' then 'proposal_openai' else 'proposal_anthropic' end,
      null::bigint, 0, null::bigint, false, null::jsonb
    from (
      select case when provider is json object then provider::json->>'provider' end as source,
        case when analysis is json object then analysis::json->>'generatedAt' end as generated
      from proposals.transcripts where tenant_id=${PROTECH_TENANT} and analysis is not null
    ) a where source in ('openai','anthropic') and
      ${period(sql`(case when generated ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$'
        and pg_input_is_valid(generated,'timestamptz') then generated::timestamptz end)`)}`;
}

function dailyReports(period: Period) {
  return sql`select 'daily_report', d.cost_micros,
      case when d.cost_micros is null then d.reserved_micros else 0 end,
      ${elapsed(sql`d.created_at`, sql`receipt.at`)}, false, null::jsonb
    from core.daily_report_dictations d
    left join lateral (
      select min(a.at) at from core.audit_log a where a.module='projects'
        and a.entity='daily_report_dictation' and a.entity_id=d.id::text
        and a.action='daily_report.organized' and a.after->>'reused'='false' and a.at>=d.created_at
    ) receipt on true where ${period(sql`d.created_at`)}`;
}

const empty = (): AiCounts => ({
  attempts: 0, metered: 0, incurredMicros: 0, reservedMicros: 0, unknownCost: 0, durationMs: 0, timed: 0,
});

// Use the same historical per-request tariff as Engineering. A missing or
// malformed receipt, or zero default counters, does not establish a free run.
function legacyCharge(meter: unknown) {
  if (!Array.isArray(meter) || meter.length !== 4) return null;
  const integer = (v: unknown) => typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v)) ? Number(v) : NaN;
  const inputTokens = integer(meter[0]), cachedTokens = integer(meter[1] ?? 0);
  const outputTokens = integer(meter[2]), searches = integer(meter[3]);
  if (![inputTokens, cachedTokens, outputTokens, searches].every(v => Number.isSafeInteger(v) && v >= 0)
    || inputTokens === 0 || cachedTokens > inputTokens) return null;
  const cost = micros({ inputTokens, cachedTokens, outputTokens, searches });
  return Number.isSafeInteger(cost) ? cost : null;
}

/** Read existing meters once, using the caller's business-month limits [from, to). */
export async function aiUsage(db: Db, principal: Principal, from: Date, to: Date): Promise<AiUsage> {
  if (!(await isOperationsOwner(db, principal))) throw forbidden();
  if (!(from < to)) throw badRequest('Choose a valid usage period.');
  const start = from.toISOString(), end = to.toISOString();
  const period: Period = column => sql`${column} >= ${start}::timestamptz and ${column} < ${end}::timestamptz`;
  const can = (module: string) => atLeast(principal.access[module] ?? 'none', 'view') && hasScope(principal, module, 'view');
  const proposals = can('proposals'), field = can('projects') && can('crm');
  const parking = can('parkingtickets'), photos = can('photos');
  const samplesAllowed = proposals && hasScope(principal, 'core', 'view');
  const sources: SQL[] = [];
  const gaps = [
    'Amounts are usage estimates in USD. Provider bills, credits, subscriptions and activity outside the app are unavailable.',
    'Attempts are workflow runs. One run can make several requests. Elapsed time may include other work and overlapping runs.',
  ];
  if (!samplesAllowed || !field || !parking || !photos) gaps.push('This connection has limited access. Totals include only permitted workflows.');
  if (proposals) sources.push(engineering(period, 'proposals'), samples(period), sales(period), transcriptAnalyses(period));
  if (samplesAllowed) sources.push(sql`select 'sales_sample', null::bigint, 0, null::bigint, false, null::jsonb
    from core.audit_log where module='core' and entity='integration' and action='integration.sales_sample'
      and entity_id='openai' and ${period(sql`at`)}`);
  if (field) sources.push(engineering(period, 'field'), dailyReports(period));
  if (can('projects')) gaps.push('Project checklists and manual matching have no reliable AI usage history.');
  if (photos) gaps.push('Photo dictation sessions have no saved usage receipts.');
  if (parking) sources.push(sql`select 'parking_read', null::bigint, 0,
      ${elapsed(sql`read_started_at`, sql`read_at`)}, false, null::jsonb
    from core.parking_tickets where ${period(sql`read_started_at`)} and read_at>=read_started_at
      and read_status='read' and read_model is not null and read_usage is not null`);

  const totals = empty();
  const byTask = new Map<TaskId, AiTask>();
  if (sources.length) {
    const { rows } = await db.execute<{
      task: TaskId; meter: unknown; attempts: number; metered: number; known: number; complete: number;
      incurred: string; reserved: string; timed: number; duration: string;
    }>(sql`with receipts(task, cost, reserve, elapsed, incomplete, meter) as (
        ${sql.join(sources, sql` union all `)}
      )
      select task, meter, count(*)::int attempts, count(*) filter (where cost>=0)::int metered,
        count(*) filter (where cost>=0 and not incomplete)::int known,
        count(*) filter (where not incomplete)::int complete,
        coalesce(sum(cost) filter (where cost>=0),0) incurred, sum(greatest(reserve,0)) reserved,
        count(elapsed)::int timed, coalesce(sum(elapsed),0) duration
      from receipts group by task, meter order by task, meter`);
    for (const row of rows) {
      const [task, provider, gap] = tasks[row.task];
      const result = byTask.get(row.task) ?? { id: row.task, task, provider, gap, ...empty() };
      const historical = legacyCharge(row.meter);
      for (const target of [result, totals]) {
        target.attempts += row.attempts;
        target.metered += historical == null ? row.metered : row.attempts;
        target.incurredMicros += Number(row.incurred) + (historical ?? 0) * row.attempts;
        target.reservedMicros += Number(row.reserved);
        target.unknownCost += row.attempts - (historical == null ? row.known : row.complete);
        target.durationMs += Number(row.duration);
        target.timed += row.timed;
      }
      byTask.set(row.task, result);
    }
  }
  if (totals.unknownCost) gaps.push('Some receipts are missing or incomplete. Known charges can include partial amounts. Reservations are held separately.');
  if (totals.timed < totals.attempts) gaps.push('Elapsed time covers only timed runs.');
  return { from: start, to: end, currency: 'USD', totals, tasks: [...byTask.values()], gaps };
}
