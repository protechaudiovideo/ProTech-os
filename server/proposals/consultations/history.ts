import { reviewedDeviceMinutes } from '@shared/proposals/device-labor';
import { isBundledAccessory } from './standards-checks';
// Accepted estimates are evidence, not price lists. This module is entirely local.
// Only aggregate operational data leaves the query. No names, addresses, staff,
// free-form proposal copy, notes or historical sell prices go into a draft.
import { bulkWire, networkFamily } from './prewire';
import { historicalWiringRate, installationWork } from './estimate-labor';
import { sql } from 'drizzle-orm';
import type { EstimateHistory } from '@shared/estimating';
import { calculateQuote, isLineIncluded } from '@shared/proposals/calc';
import { quoteContentSchema } from '@shared/proposals/schemas';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import type { Db } from '../../db';
import { overlappingWork } from '../../money/crew-time';
import { PROTECH_TENANT } from '../services/tenants';

export type HistoryReport = EstimateHistory;
type Actuals = Pick<HistoryReport['matches'][number], 'actualHours' | 'elapsedCrewHours' | 'completedBeforeVisit' | 'purchasedCents' | 'changeOrders' | 'serviceCalls' | 'fieldIssues'>;
type Attendance = Actuals & { scopeUncertain: boolean };
interface Options {
  excludeCustomerId?: string | null;
  excludeQuoteId?: string | null;
  before?: Date | null;
  transcript?: string;
}
type Item = Pick<DraftLine, 'sku' | 'name' | 'category' | 'manufacturer' | 'quantity'>;
const key = (s: string) => s.trim().replace(/\s+/g, ' ').toUpperCase();
const identity = (line: Item) => line.sku && key(line.sku) ? key(line.manufacturer) + '|' + key(line.sku) : '';
const accessory = /\b(?:accessor(?:y|ies)|patch|plugs?|connectors?|spacers?|vent(?:ed)?|lacing|cable bars?|brackets?|adapter|faceplate|power supply|communication(?:s)? module|keystone)\b/i;
const hardware: [string, RegExp][] = [
  ['access point', /\b(?:access point|wap|ap)\b/i],
  ['camera', /\b(?:camera|cameras)\b/i],
  ['router', /\b(?:router|gateway)\b/i],
  ['switch', /\b(?:managed|network|poe)\b.*\bswitch\b|\bswitch\b.*\bpoe\b/i],
  ['cable', /\b(?:cat\s?[56]a?|cable|wire)\b/i],
  ['rack', /\brack\b/i],
  ['speaker', /\b(?:speaker|speakers)\b/i],
  ['amplifier', /\b(?:amplifier|receiver)\b/i],
  ['display', /\b(?:television|tv|projector)\b/i],
  ['security', /\b(?:door lock|alarm|contact sensor|glass break|keypad|security system)\b/i],
  ['lighting', /\b(?:lighting|dimmer)\b/i],
  ['shades', /\b(?:shade|blinds?)\b/i],
];
function family(l: Item) {
  const label = l.name + ' ' + l.category;
  if (accessory.test(l.name)) return '';
  return networkFamily(l) ?? hardware.find(([, rx]) => rx.test(label))?.[0] ?? '';
}
const building = (text: string) => {
  const existing = /\b(?:retrofit|existing (?:house|home|walls)|finished (?:walls|home)|drywall|renovat\w*|plaster|remodel\w*)\b/i.test(text);
  const newBuild = /\b(?:new (?:construction|build)|before drywall|open studs|framing stage)\b/i.test(text);
  return newBuild ? 'new' : existing ? 'existing' : '';
};
type Counts = Map<string, number>;
function profile(lines: Item[], rooms: string[], scope: string) {
  const parts: Counts = new Map(), types: Counts = new Map(), installed: Counts = new Map();
  const add = (map: Counts, id: string, n: number) => { if (id) map.set(id, (map.get(id) ?? 0) + n); };
  for (const line of lines) {
    add(parts, identity(line), line.quantity);
    // Preserve quantities for evidence, but purchasing a larger roll or
    // more boxes cannot make one crew a better match than another.
    if (bulkWire(line)) continue;
    add(installed, identity(line), line.quantity);
    add(types, family(line), line.quantity);
  }
  return { parts, installed, types, rooms: new Set(rooms.map(key).filter(Boolean)).size, build: building(scope) };
}
type Profile = ReturnType<typeof profile>;
function overlap(a: Counts, b: Counts) {
  let weight = 0, common = 0;
  // Bound each SKU's influence so a box of 1,000 connectors cannot dominate a job.
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(id) ?? 0, y = b.get(id) ?? 0;
    weight += Math.sqrt(x) + Math.sqrt(y);
    common += Math.sqrt(Math.min(x, y));
  }
  return weight ? (2 * common) / weight : 0;
}
function similarity(a: Profile, b: Profile) {
  const sku = overlap(a.installed, b.installed);
  const devices = overlap(a.types, b.types);
  if (!sku && !devices) return 0;
  const rooms = Math.min(a.rooms, b.rooms) / Math.max(1, a.rooms, b.rooms);
  const build = a.build && b.build ? +(a.build === b.build) : 0.5;
  return Math.round(40 * sku + 40 * (a.types.size ? devices : sku) + 10 * rooms + 10 * build);
}

type RecordRow = {
  id: string; number: string; content: string; job: string | null; project: string | null;
  customer: string; opportunity: string;
};
function rank(rows: RecordRow[], target: Profile, report: HistoryReport) {
  const seen = new Set<string>();
  const candidates = [];
  let skipped = 0;
  for (const r of rows) {
    try {
      const parsed = quoteContentSchema.parse(JSON.parse(r.content));
      // Price policy tags are not fees. UniFi devices still require setup.
      const items = parsed.lines.filter(l => l.kind === 'equipment' && isLineIncluded(l) &&
        (!l.ruleKey || l.ruleKey === 'unifi_markup') && l.priceCents > 0);
      if (!items.length) continue;
      const other = profile(items, items.map(l => l.location), parsed.scope);
      const totals = calculateQuote(parsed);
      const signature = JSON.stringify([r.customer, [...other.parts].sort(), totals.totalCents]);
      const ids = ['opp:' + r.opportunity, signature, ...(r.job ? ['job:' + r.job] : [])];
      if (ids.some(id => seen.has(id))) continue;
      for (const id of ids) seen.add(id);
      report.eligible++;
      const score = similarity(target, other);
      if (score < 40) continue;
      const margin = totals.costCents > 0 && totals.netCents > 0 ? Math.round(totals.marginPercent * 10) / 10 : null;
      candidates.push({
        job: r.job, project: r.project, items, other, score,
        wiringRate: historicalWiringRate(items, parsed.lines.filter(l => l.kind === 'labor' && isLineIncluded(l) && !l.ruleKey)),
        match: { quoteId: r.id, number: r.number, hours: totals.hours, score, marginPercent: margin },
      });
    } catch {
      // An invalid legacy estimate cannot determine current labor.
      skipped++;
    }
  }
  if (skipped) report.notes.push('Skipped ' + skipped + ' unreadable historical estimates.');
  return candidates.sort((a, b) => b.score - a.score).slice(0, 5);
}

type Candidates = ReturnType<typeof rank>;
function median(xs: number[]) {
  return Math.round((xs[Math.floor((xs.length - 1) / 2)] + xs[Math.floor(xs.length / 2)]) * 500) / 1000;
}

// Only independent routing tasks with the same endpoint mix inform a
// per-run comparison. A previous allowance on the stock never transfers.
function sameRuns(a: Profile, b: Profile) {
  const endpoints = ['access point', 'camera', 'speaker', 'display', 'shades'];
  return endpoints.some(type => a.types.has(type)) &&
    endpoints.every(type => a.types.get(type) === b.types.get(type));
}

function applyEvidence(plan: DraftPlan, installed: DraftLine[], target: Profile, matches: Candidates, report: HistoryReport) {
  // Infer crew hours by endpoint from similarly built installations. Keep
  // timeclock person-hours and unrelated install categories out of this rate.
  const rates = matches.filter(m => target.build && m.other.build === target.build && m.score >= 55 && sameRuns(target, m.other))
    .map(m => m.wiringRate).filter((rate): rate is number => rate !== null).sort((a, b) => a - b);
  if (rates.length) report.wiring = { median: median(rates), low: rates[0], high: rates.at(-1)!, samples: rates.length };

  const frequencies = new Map<string, number>();
  for (const m of matches) {
    const skus = new Set(m.items.filter(l => accessory.test(l.name) && !target.parts.has(identity(l)) &&
      /^[a-z0-9][a-z0-9._+-]{1,39}$/i.test(l.sku)).map(l => key(l.sku)));
    for (const sku of skus) frequencies.set(sku, (frequencies.get(sku) ?? 0) + 1);
  }
  report.accessories = Array.from(frequencies, ([sku, count]) => ({ sku, count }))
    .filter(a => a.count >= 2 && a.count * 2 >= matches.length).sort((a, b) => b.count - a.count).slice(0, 8);

  const shown = new Set<string>();
  for (const line of installed) {
    const id = identity(line);
    if (!id || line.source !== 'pricelist' || line.priceCents <= 0) continue;
    const sample = [];
    for (const m of matches) {
      const lines = m.items.filter(l => identity(l) === id);
      // A flat cable allowance is already extended across the job. It
      // cannot be compared to a per-unit rate or multiplied by quantity.
      if (!lines.length || lines.some(l => l.laborBasis === 'total' || l.laborHours <= 0.01)) continue;
      const hours = lines.reduce((sum, l) => sum + l.laborHours * l.quantity, 0) / m.other.parts.get(id)!;
      const sameQuantity = target.parts.get(id) === m.other.parts.get(id);
      const consistent = !target.build || !m.other.build || target.build === m.other.build;
      const shared = [...target.parts.keys()].filter(k => m.other.parts.has(k)).length;
      const comparable = consistent && sameQuantity && m.score >= 55 && shared >= 2 &&
        (family(line) !== 'cable' || sameRuns(target, m.other));
      sample.push({ hours, comparable, match: m.match });
    }
    if (!sample.length) continue;
    const hours = sample.map(s => s.hours).sort((a, b) => a - b);
    if (!shown.has(id)) report.benchmarks!.push({ key: line.key, sku: line.sku, low: hours[0], high: hours.at(-1)!, median: median(hours), samples: hours.length });
    shown.add(id);
    // Preserve real catalog allowances. Never stack on top of separate labor or
    // turn job-wide person-hours into per-device crew hours.
    if (reviewedDeviceMinutes(line) || isBundledAccessory(line) || bulkWire(line) || line.laborHoursPerUnit > 0.01 || plan.labor.length || accessory.test(line.name)) continue;
    const usable = sample.filter(s => s.comparable);
    // A single estimate may contain a one-off site allowance. Keep it
    // available as a comparison without changing the price of this job.
    if (usable.length < 2) continue;
    const values = usable.map(s => s.hours).sort((a, b) => a - b);
    const to = median(values);
    if (to <= 0.01 || to > 16 || to * target.parts.get(id)! > 32 || values.at(-1)! > 2 * values[0]) continue;
    report.adjustments.push({
      key: line.key, sku: line.sku, from: line.laborHoursPerUnit, to, samples: usable.length,
      reason: 'Same SKU and quantity in comparable accepted estimates ' + usable.map(s => s.match.number).join(', ') + '. Verify site conditions.',
    });
    line.laborHoursPerUnit = to;
  }
  if (report.adjustments.length) {
    const question = 'Verify historical installation allowances against the current site before presenting.';
    if (!plan.openQuestions.includes(question)) plan.openQuestions.push(question);
    plan.finished = false;
  }
}

const missing: Actuals = { actualHours: null, elapsedCrewHours: null, purchasedCents: null, changeOrders: null, serviceCalls: null, fieldIssues: null };

// Only for the top five, using explicit keys. Count approved changes in the
// originating module. Never add mirrored lifecycle and proposal counts together.
async function operations(db: Db, matches: Candidates, cutoff: string) {
  const keys = matches.filter(m => m.job || m.project).map(m => sql`(${m.match.quoteId}::text,${m.job}::uuid,${m.project}::text)`);
  const results = new Map<string, Attendance>();
  if (!keys.length) return results;
  const rows = await db.execute<{ id: string } & Attendance>(sql`
    with jobs(id,job,project) as (values ${sql.join(keys, sql`,`)}),
    shifts as (
      select j.id, e.clock_in_time as started, e.clock_out_time as ended, coalesce(e.break_minutes,0) as minutes,
        exists(${overlappingWork(sql`j.job`, cutoff)}) as conflicted
      from jobs j join timeclock.projects p on p.core_project_id=j.job
      join timeclock.time_entries e on e.project_id=p.id
      where e.location_type='on-site' and e.clock_out_time < (${cutoff}::timestamptz at time zone 'UTC')
        and coalesce(e.break_minutes,0)>=0
        and e.clock_out_time>e.clock_in_time+coalesce(e.break_minutes,0)*interval '1 minute'
    ), attendance as (
      select id, round(sum(extract(epoch from (ended-started))/3600 - minutes/60.0),2)::float8 as person,
        range_agg(tsrange(started, ended, '[)')) as onsite, bool_or(conflicted) as conflicted
      from shifts group by id
    )
    select j.id, a.person as "actualHours",
      coalesce(a.conflicted,false) or exists(select 1 from core.projects p where p.id=j.job and (
        exists(select 1 from timeclock.projects tp join timeclock.time_entries te on te.project_id=tp.id
          where tp.core_project_id=j.job and te.clock_in_time<(${cutoff}::timestamptz at time zone 'UTC')
          and (te.location_type='service-call' or (te.location_type='on-site' and (
            te.break_minutes is distinct from 0 or te.break_start_time is not null
            or te.clock_out_time > te.clock_in_time + interval '24 hours'
            or te.clock_in_time::date < (coalesce(p.dtools_created_at,p.created_at) at time zone 'UTC')::date
            or te.clock_out_time::date > (p.completed_at at time zone 'UTC')::date))))
        or exists(select 1 from core.change_orders where job_id=j.job and status in ('ready','approved','sent')
          and coalesce(decided_at,ready_at,created_at)<${cutoff}::timestamptz)
        or exists(select 1 from proposals.change_orders where tenant_id=${PROTECH_TENANT} and project_id=j.project
          and status in ('presented','accepted') and coalesce(applied_at,updated_at)<${cutoff})
        or exists(select 1 from proposals.dt_history dh where dh.kind in ('change','service')
          and dh.parent_id=p.dtools_id and dh.published)
      )) as "scopeUncertain",
      exists(select 1 from core.projects p where p.id=j.job and p.completed_at<${cutoff}::timestamptz
        and lower(p.status) not in ('cancelled','canceled','void','deleted')
        and not exists (select 1 from timeclock.projects tp join timeclock.time_entries te on te.project_id=tp.id
          where tp.core_project_id=j.job and te.location_type='on-site'
            and te.clock_in_time<(${cutoff}::timestamptz at time zone 'UTC')
            and (te.clock_out_time is null or te.clock_out_time>=(${cutoff}::timestamptz at time zone 'UTC')
              or te.clock_out_time<=te.clock_in_time+coalesce(te.break_minutes,0)*interval '1 minute'
              or coalesce(te.break_minutes,0)<0))) as "completedBeforeVisit",
      (select round(sum(extract(epoch from (upper(span)-lower(span))))/3600,2)::float8
       from unnest(a.onsite) as coverage(span)) as "elapsedCrewHours",
      (select case when count(*)=count(placed_total_cents) then sum(placed_total_cents)::float8 end
       from purchasing.orders where core_project_id=j.job and placed_at<${cutoff}::timestamptz
       and status in ('placed','shipped','partial','received')) as "purchasedCents",
      case when j.project is not null then
        (select count(*)::int from proposals.change_orders where tenant_id=${PROTECH_TENANT} and project_id=j.project
          and status='accepted' and applied_at<${cutoff})
      else (select count(*)::int from core.change_orders where job_id=j.job and status in ('approved','sent')
        and decided_at<${cutoff}::timestamptz) end as "changeOrders",
      case when j.job is not null then
        (select count(*)::int from core.service_tickets where job_id=j.job and created_at<${cutoff}::timestamptz
         and status not in ('cancelled','void')) end as "serviceCalls",
      case when j.job is not null then
        (select count(*)::int from core.engineering_field where job_id=j.job and resolved_at<${cutoff}::timestamptz
         and outcome in ('different','stuck')) end as "fieldIssues"
    from jobs j left join attendance a on a.id=j.id`);
  for (const {id, ...metrics} of rows.rows) results.set(id, metrics);
  return results;
}

// Compare elapsed hours, never dollars or summed technician shifts. This is
// a review signal only. A past overrun does not authorize a higher price.
export function crewVariance(matches: EstimateHistory['matches']): EstimateHistory['crewVariance'] {
  const ratios = matches.flatMap(m => m.completedBeforeVisit && m.score >= 55 &&
    m.hours > 0 && m.elapsedCrewHours && m.elapsedCrewHours > 0 &&
    m.changeOrders === 0 && m.serviceCalls === 0 && m.fieldIssues === 0
      ? [m.elapsedCrewHours / m.hours] : []).sort((a, b) => a - b);
  if (ratios.length < 2) return;
  return { samples: ratios.length, medianRatio: median(ratios), lowRatio: ratios[0], highRatio: ratios.at(-1)! };
}

export async function compareHistory(db: Db, plan: DraftPlan, opts: Options = {}): Promise<HistoryReport> {
  const report: HistoryReport = { eligible: 0, matches: [], adjustments: [], accessories: [], benchmarks: [], notes: [] };
  if (!plan.lines.length) {
    report.notes.push('No confirmed equipment to compare.');
    return report;
  }
  const cutoff = new Date(Math.min(opts.before?.getTime() ?? Date.now(), Date.now())).toISOString();
  const { lines } = installationWork(plan, opts.transcript ?? '');
  if (!lines.length) {
    report.notes.push('No installed equipment to compare.');
    return report;
  }
  const target = profile(lines, lines.map(l => l.room), [plan.scope, opts.transcript ?? ''].join(' '));
  const excluded = opts.excludeQuoteId ?? null;
  const customer = opts.excludeCustomerId ?? null;
  // The last update must predate the recording too. Prefer missing a late import
  // over allowing a future edit, an alternate version or the benchmark into a replay.
  const { rows } = await db.execute<RecordRow>(sql`
    with benchmark as (
      select b.id, b.source_transcript_id, bo.id as opportunity, bo.client_id, bc.customer_id
      from proposals.quotes b join proposals.opportunities bo on bo.id=b.opportunity_id and bo.tenant_id=b.tenant_id
      join proposals.clients bc on bc.id=bo.client_id and bc.tenant_id=b.tenant_id
      where b.tenant_id=${PROTECH_TENANT} and b.id=${excluded}
    )
    select q.id,q.number,q.content,o.id as opportunity,coalesce(c.customer_id::text,c.id) as customer,
      coalesce(h.core_project_id,o.core_project_id) as job, p.id as project
    from proposals.quotes q
    join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id and o.deleted_at is null
    join proposals.clients c on c.id=o.client_id and c.tenant_id=q.tenant_id
    left join proposals.projects p on p.quote_id=q.id and p.tenant_id=q.tenant_id
    left join proposals.job_handoffs h on h.project_id=p.id and h.tenant_id=q.tenant_id
    where q.tenant_id=${PROTECH_TENANT} and q.status='accepted'
      and q.created_at<${cutoff} and q.updated_at<${cutoff}
      and q.created_at<>'' and q.updated_at<>''
      and (${customer}::text is null or c.customer_id::text is distinct from ${customer})
      and not exists (select from benchmark b where q.id=b.id or q.parent_quote_id=b.id or o.id=b.opportunity
        or c.id=b.client_id or c.customer_id=b.customer_id or q.source_transcript_id=b.source_transcript_id)
      and not exists (select from proposals.change_order_links k where k.tenant_id=q.tenant_id and k.kind='quote' and k.ref_id=q.id)
    order by q.updated_at desc, q.version desc, q.id limit 500`);
  if (rows.length === 500) report.notes.push('Comparison limited to the latest 500 eligible records.');
  const matches = rank(rows, target, report);
  if (!matches.length) {
    report.notes.push('No comparable accepted proposals before the cutoff. Catalog allowances retained.');
    return report;
  }
  let actuals = new Map<string, Attendance>();
  try { actuals = await operations(db, matches, cutoff); }
  catch { report.notes.push('Operational history unavailable. Only accepted estimates were compared.'); }
  // Completed jobs can still include service returns, time outside the
  // original project window, unknown break overlap, and imported changes
  // without reliable dates or decisions. Preserve observed hours, but
  // withhold these jobs from the original-scope comparison.
  report.matches = matches.map(m => {
    const row = actuals.get(m.match.quoteId);
    if (!row) return { ...m.match, ...missing };
    const { scopeUncertain: _scopeUncertain, ...metrics } = row;
    return { ...m.match, ...metrics };
  });
  const clean = report.matches.filter(m => !actuals.get(m.quoteId)?.scopeUncertain);
  if (clean.length < report.matches.length)
    report.notes.push('Crew comparison excludes jobs with possible changes, service visits, uncertain break times, conflicting clocks or irregular attendance.');
  const variance = crewVariance(clean);
  if (variance) report.crewVariance = variance;
  applyEvidence(plan, lines, target, matches, report);
  report.notes.push('Scores compare equipment quantities, SKU overlap, room counts and construction type. Only accepted estimates inform allowances.');
  if (report.matches.some(m => m.actualHours !== null || m.purchasedCents !== null)) {
    report.notes.push('Crew time counts overlapping on-site shifts once, including breaks without timestamps. Person-hours deduct recorded breaks. Purchases are placed order totals before returns. Job records may be partial.');
  }
  if (report.matches.some(m => Object.keys(missing).some(k => m[k as keyof Actuals] === null))) {
    report.notes.push('Missing job links or incomplete records are unknown, not zero.');
  }
  return report;
}
