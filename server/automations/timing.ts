// Timing reminders (AUT-030..AUT-035), from the business rules' order timing (stored once: Admin → Business rules →
// Order timing; this file never keeps its own numbers):
//   courier_check     T-courier (4 days by default): job lines still not ordered → "courier needed"
//   recheck           T-recheck (2 days by default): lines ordered but not received → "recheck deliveries"
//   missing_tomorrow  the day before the first install day: equipment still short → notification + inbox item
// The first install day is the job's install start (Schedule on the job), else its materials list's project date.
// Each point fires once per job per install date (a moved date re-arms it) on the first scheduled run from its day
// until the install, and only when there is something to say. Ben (admins) and the project managers are told in the
// app. Field-safe: names and quantities only, no prices.
import { sql } from 'drizzle-orm';
import { MISSING_TOMORROW_DAYS_BEFORE, type AutomationRuleKey } from '@shared/automations';
import type { BusinessRules } from '@shared/business-rules';
import type { Db } from '../db';
import { notify } from '../platform/notifications';
import { postInboxItem } from '../inbox/store';
import { getBusinessRules } from '../rules/store';
import { jobInstallDate } from '../lifecycle/install-date';
import { isDeliveryStatus, jobLines, lineReadiness, type ReadinessLine } from '../lifecycle/readiness';
import { loadJobs } from '../purchasing/context';
import { computeShortages, isAllowance } from '../purchasing/shortage';
import { fulfillmentEvidence } from '../purchasing/fulfillment';
import { addDays, localDate, prettyDate } from '../lifecycle/store';
import { benAndManagers, isRuleOn, markRuleRun, runSafely } from './store';

type Row = Record<string, unknown>;

export interface InstallJob { id: string; name: string; customerId: string | null; installDate: string }

/** Active jobs whose first install day is after today and at most `withinDays` away. */
export async function upcomingInstalls(db: Db, today: string, withinDays: number): Promise<InstallJob[]> {
  const last = addDays(today, withinDays);
  const rows = (await db.execute(sql`
    select j.id, j.name, j.customer_id,
      to_char(${jobInstallDate(sql`(select min(p.project_date) from projects.projects p
        where p.core_project_id = j.id and p.project_date > ${today}::date)`)}, 'YYYY-MM-DD') as install_date
    from core.projects j left join core.job_lifecycle jl on jl.job_id = j.id
    where j.status not in ('archived', 'completed', 'cancelled') and j.completed_at is null`)).rows as Row[];
  return rows
    .filter((r) => r.install_date && String(r.install_date) > today && String(r.install_date) <= last)
    .map((r) => ({ id: String(r.id), name: String(r.name), customerId: (r.customer_id as string | null) ?? null, installDate: String(r.install_date) }))
    .sort((a, b) => a.installDate.localeCompare(b.installDate));
}

type ReminderLine = { l: ReadinessLine; n: number };
const lineText = (l: ReadinessLine, n: number) => `${n} × ${l.name}${l.location ? ` (${l.location})` : ''}`;
const listOf = (lines: ReminderLine[]) => `${lines.slice(0, 8).map((x) => lineText(x.l, x.n)).join('; ')}${lines.length > 8 ? `; and ${lines.length - 8} more` : ''}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

// A field shortage means we cannot yet use a unit. Only Purchasing can tell
// us whether it still needs ordering. Neither a location nor a reservation
// proves receipt, and a counted delivery may still be awaiting inspection.
async function timingLines(db: Db, jobId: string, rules: BusinessRules) {
  const { rows } = await jobLines(db, jobId);
  const lists = await loadJobs(db, [...new Set(rows.map(r => String(r.project_id)))]);
  const short: ReminderLine[] = [], transit: ReminderLine[] = [], verify: ReminderLine[] = [];
  const checkTracking: string[] = [];
  for (const list of lists) {
    if (!list.active) continue;
    const items = rows.filter(r => r.project_id === list.projectId);
    const counts = await fulfillmentEvidence(db, items.map(i => String(i.id)));
    const shortages = await computeShortages(db, list, rules);
    const order = new Map(shortages.map(s => [s.line.id, s.toOrder]));
    for (const item of items) {
      const stock = counts.get(String(item.id));
      const l = lineReadiness(item, stock);
      if (!l.required || l.ready || isAllowance(l.name, rules)) continue;
      // A booked courier is a delivery to confirm, never an instruction to
      // order the same units again. Actual shipping counts take precedence.
      const dueOnSite = stock?.rooms.reduce((n, r) =>
        n + (r.courier ? Math.max(0, r.required - r.received - r.reserved) : 0), 0) ?? 0;
      const accounted = stock ? stock.received + stock.reserved + Math.max(dueOnSite, stock.inTransit) : l.onHand + l.inTransit;
      const buy = Math.min(order.get(l.id) ?? 0, l.short, Math.max(0, l.required - accounted));
      if (buy) short.push({ l, n: buy });
      if (l.inTransit) transit.push({ l, n: l.inTransit });
      // Older lists allowed "Ordered" without a count. Keep the tracking
      // reminder without claiming a quantity was shipped.
      if (!stock && !Number(item.qty_ordered) && isDeliveryStatus(l.status)) checkTracking.push(l.name);
      const unconfirmed = l.short - buy;
      if (unconfirmed || l.hold) verify.push({ l, n: unconfirmed || l.required });
    }
  }
  return { short, transit, verify, checkTracking };
}

interface Point { rule: AutomationRuleKey; daysBefore: number }

export interface TimingRunResult { checked: number; fired: Record<string, number> }

/** The daily timing check. `today` (yyyy-mm-dd, ProTech's time zone) is for tests. */
export async function runTimingReminders(db: Db, today = localDate()): Promise<TimingRunResult> {
  const rules = await getBusinessRules(db);
  const timing = rules.orderTiming;
  const points: Point[] = [];
  for (const p of [
    { rule: 'courier_check' as const, daysBefore: timing.courierDaysBefore },
    { rule: 'recheck' as const, daysBefore: timing.recheckDaysBefore },
    { rule: 'missing_tomorrow' as const, daysBefore: MISSING_TOMORROW_DAYS_BEFORE },
  ]) if (await isRuleOn(db, p.rule)) points.push(p);
  const fired: Record<string, number> = Object.fromEntries(points.map((p) => [p.rule, 0]));
  if (!points.length) return { checked: 0, fired };
  const jobs = await upcomingInstalls(db, today, Math.max(...points.map((p) => p.daysBefore)));
  let people: string[] | null = null;
  const recipients = async () => (people ??= await benAndManagers(db));

  for (const job of jobs) {
    const due = points.filter((p) => p.daysBefore > 0 && addDays(job.installDate, -p.daysBefore) <= today);
    if (!due.length) continue;
    const { short, transit, verify, checkTracking } = await timingLines(db, job.id, rules);
    const recheck = transit.length + checkTracking.length;
    const install = prettyDate(job.installDate)!;
    const url = `/projects/${job.id}?tab=readiness`;
    for (const p of due) {
      const key = `${job.id}:${job.installDate}`;
      if (p.rule === 'courier_check' && short.length) {
        const r = await runSafely(db, p.rule, key, { id: job.id, name: job.name }, async () => {
          await notify(db, {
            userIds: await recipients(), module: 'purchasing', kind: 'automation_courier',
            title: `Courier needed for ${job.name}: ${plural(short.length, 'line')} not ordered`.slice(0, 300),
            body: `Install ${install}. Still not ordered: ${listOf(short)}. Check existing orders and stock before arranging a courier.`.slice(0, 1000),
            url, dedupeKey: `automation:courier:${key}`,
          });
          return { status: 'done', summary: `Install ${install}: ${plural(short.length, 'line')} not ordered (courier needed): ${listOf(short)}.`, patch: { detail: { installDate: job.installDate, lines: short.length } } };
        });
        if (r?.status === 'done') fired[p.rule]!++;
      }
      if (p.rule === 'recheck' && recheck) {
        const detail = [
          transit.length ? `Ordered but not received: ${listOf(transit)}.` : '',
          checkTracking.length ? `Confirm delivery quantities for ${checkTracking.slice(0, 8).join(', ')}.` : '',
        ].filter(Boolean).join(' ');
        const r = await runSafely(db, p.rule, key, { id: job.id, name: job.name }, async () => {
          await notify(db, {
            userIds: await recipients(), module: 'purchasing', kind: 'automation_recheck',
            title: `Recheck deliveries for ${job.name}: ${plural(recheck, 'line')} ${checkTracking.length ? 'to confirm' : 'not here yet'}`.slice(0, 300),
            body: `Install ${install}. ${detail} Check tracking and call the vendor if needed.`.slice(0, 1000),
            url, dedupeKey: `automation:recheck:${key}`,
          });
          return { status: 'done', summary: `Install ${install}: ${plural(recheck, 'line')} to recheck. ${detail}`, patch: { detail: { installDate: job.installDate, lines: recheck } } };
        });
        if (r?.status === 'done') fired[p.rule]!++;
      }
      if (p.rule === 'missing_tomorrow' && (short.length || transit.length || verify.length)) {
        const missing = new Set([...short, ...transit].map(x => x.l.id)).size;
        const lines = new Set([...short, ...transit, ...verify].map(x => x.l.id)).size;
        const title = (missing ? `Missing for tomorrow: ${job.name} (${plural(missing, 'line')})`
          : `Verify equipment for tomorrow: ${job.name} (${plural(verify.length, 'line')})`).slice(0, 300);
        const r = await runSafely(db, p.rule, key, { id: job.id, name: job.name }, async () => {
          const text = [
            short.length ? `Not ordered or short: ${listOf(short)}.` : '',
            transit.length ? `Still on the way: ${listOf(transit)}.` : '',
            verify.length ? `Verify quantity and condition before dispatch for ${listOf(verify)}.` : '',
          ].filter(Boolean).join(' ');
          await notify(db, {
            userIds: await recipients(), module: 'purchasing', kind: 'automation_missing_tomorrow',
            title,
            body: `Install ${install}. ${text}`.slice(0, 1000), url, dedupeKey: `automation:missing-tomorrow:${key}`,
          });
          await postInboxItem(db, {
            type: 'action_item', dedupeKey: `automation:missing-tomorrow:${key}`, customerId: job.customerId, coreProjectId: job.id,
            title,
            body: `Install ${install}. ${text}`.slice(0, 2000), evidenceUrl: url, source: 'automations', createdBy: 'Automations',
            data: { jobId: job.id, installDate: job.installDate },
          });
          return { status: 'done', summary: `Install ${install}. ${title}. ${text}`, patch: { detail: { installDate: job.installDate, lines, missing, verify: verify.length } } };
        });
        if (r?.status === 'done') fired[p.rule]!++;
      }
    }
  }
  for (const p of points) {
    const n = fired[p.rule]!;
    await markRuleRun(db, p.rule, `Checked ${plural(jobs.length, 'job')} installing soon: ${n ? plural(n, 'reminder') : 'nothing to tell'}.`);
  }
  return { checked: jobs.length, fired };
}
