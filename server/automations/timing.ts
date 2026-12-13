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
import type { Db } from '../db';
import { notify } from '../platform/notifications';
import { postInboxItem } from '../inbox/store';
import { getBusinessRule } from '../rules/store';
import { computeReadiness, type ReadinessLine } from '../lifecycle/readiness';
import { addDays, localDate, prettyDate } from '../lifecycle/store';
import { benAndManagers, isRuleOn, markRuleRun, runSafely } from './store';

type Row = Record<string, unknown>;

export interface InstallJob { id: string; name: string; customerId: string | null; installDate: string }

/** Active jobs whose first install day is after today and at most `withinDays` away. */
export async function upcomingInstalls(db: Db, today: string, withinDays: number): Promise<InstallJob[]> {
  const last = addDays(today, withinDays);
  const rows = (await db.execute(sql`
    select j.id, j.name, j.customer_id,
      coalesce(to_char(l.install_start, 'YYYY-MM-DD'),
        (select to_char(min(p.project_date), 'YYYY-MM-DD') from projects.projects p where p.core_project_id = j.id and p.project_date > ${today}::date)) as install_date
    from core.projects j left join core.job_lifecycle l on l.job_id = j.id
    where j.status not in ('archived', 'completed', 'cancelled') and j.completed_at is null`)).rows as Row[];
  return rows
    .filter((r) => r.install_date && String(r.install_date) > today && String(r.install_date) <= last)
    .map((r) => ({ id: String(r.id), name: String(r.name), customerId: (r.customer_id as string | null) ?? null, installDate: String(r.install_date) }))
    .sort((a, b) => a.installDate.localeCompare(b.installDate));
}

const lineText = (l: ReadinessLine, n: number) => `${n} × ${l.name}${l.location ? ` (${l.location})` : ''}`;
const listOf = (lines: Array<{ l: ReadinessLine; n: number }>) => `${lines.slice(0, 8).map((x) => lineText(x.l, x.n)).join('; ')}${lines.length > 8 ? `; and ${lines.length - 8} more` : ''}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

interface Point { rule: AutomationRuleKey; daysBefore: number }

export interface TimingRunResult { checked: number; fired: Record<string, number> }

/** The daily timing check. `today` (yyyy-mm-dd, ProTech's time zone) is for tests. */
export async function runTimingReminders(db: Db, today = localDate()): Promise<TimingRunResult> {
  const timing = await getBusinessRule(db, 'orderTiming');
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
    const readiness = await computeReadiness(db, job.id);
    const short = readiness.lines.filter((l) => l.short > 0).map((l) => ({ l, n: l.short }));
    const transit = readiness.lines.filter((l) => !l.ready && l.short === 0).map((l) => ({ l, n: l.inTransit || l.required - l.onHand }));
    const install = prettyDate(job.installDate)!;
    const url = `/projects/${job.id}?tab=readiness`;
    for (const p of due) {
      const key = `${job.id}:${job.installDate}`;
      if (p.rule === 'courier_check' && short.length) {
        const r = await runSafely(db, p.rule, key, { id: job.id, name: job.name }, async () => {
          await notify(db, {
            userIds: await recipients(), module: 'purchasing', kind: 'automation_courier',
            title: `Courier needed for ${job.name}: ${plural(short.length, 'line')} not ordered`.slice(0, 300),
            body: `Install ${install}. Still not ordered: ${listOf(short)}. Order now and courier to the site.`.slice(0, 1000),
            url, dedupeKey: `automation:courier:${key}`,
          });
          return { status: 'done', summary: `Install ${install}: ${plural(short.length, 'line')} not ordered (courier needed): ${listOf(short)}.`, patch: { detail: { installDate: job.installDate, lines: short.length } } };
        });
        if (r?.status === 'done') fired[p.rule]!++;
      }
      if (p.rule === 'recheck' && transit.length) {
        const r = await runSafely(db, p.rule, key, { id: job.id, name: job.name }, async () => {
          await notify(db, {
            userIds: await recipients(), module: 'purchasing', kind: 'automation_recheck',
            title: `Recheck deliveries for ${job.name}: ${plural(transit.length, 'line')} not here yet`.slice(0, 300),
            body: `Install ${install}. Ordered but not received: ${listOf(transit)}. Check tracking and call the vendor if needed.`.slice(0, 1000),
            url, dedupeKey: `automation:recheck:${key}`,
          });
          return { status: 'done', summary: `Install ${install}: ${plural(transit.length, 'line')} ordered but not received (recheck): ${listOf(transit)}.`, patch: { detail: { installDate: job.installDate, lines: transit.length } } };
        });
        if (r?.status === 'done') fired[p.rule]!++;
      }
      if (p.rule === 'missing_tomorrow' && (short.length || transit.length)) {
        const all = [...short, ...transit];
        const r = await runSafely(db, p.rule, key, { id: job.id, name: job.name }, async () => {
          const text = `${short.length ? `Not ordered or short: ${listOf(short)}. ` : ''}${transit.length ? `Still on the way: ${listOf(transit)}.` : ''}`.trim();
          await notify(db, {
            userIds: await recipients(), module: 'purchasing', kind: 'automation_missing_tomorrow',
            title: `Missing for tomorrow: ${job.name} (${plural(all.length, 'line')})`.slice(0, 300),
            body: `Install ${install}. ${text}`.slice(0, 1000), url, dedupeKey: `automation:missing-tomorrow:${key}`,
          });
          await postInboxItem(db, {
            type: 'action_item', dedupeKey: `automation:missing-tomorrow:${key}`, customerId: job.customerId, coreProjectId: job.id,
            title: `Missing for tomorrow: ${job.name} (${plural(all.length, 'line')})`.slice(0, 300),
            body: `Install ${install}. ${text}`.slice(0, 2000), evidenceUrl: url, source: 'automations', createdBy: 'Automations',
            data: { jobId: job.id, installDate: job.installDate },
          });
          return { status: 'done', summary: `Install ${install}: ${plural(all.length, 'line')} still missing the day before (inbox item for Ben). ${text}`, patch: { detail: { installDate: job.installDate, lines: all.length } } };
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
