// Stage gates (plan 5.3, LIF-001..006): Lead → Intake → Proposal → Accepted → Deposit cleared → Reconciled →
// Ordered → Ready → Scheduled → Installing → Punch list → Complete → Final invoice → Service.
// Each stage is worked out from module data where it can be, or confirmed by a person. The job is at the first
// stage that is not done, and "what's blocking" lists why. "Ready" needs the kickoff checklist (with the project
// manager's acknowledgment) and the readiness check, and only a person can mark it.
import { sql } from 'drizzle-orm';
import {
  KICKOFF_ITEMS, MANUAL_STAGES, STAGES, runsJobs, stageLabel, type KickoffKey, type StageKey, type StageState, type Who,
} from '@shared/lifecycle';
import type { JobLifecycle } from '@shared/schema';
import type { Db } from '../db';
import { depositCustomerMatches } from '../projects/accepted-plan';
import { jobIntakes } from '../intake/sites';
import { getJobSummary, type JobSummary } from '../spine/summary';
import { PROJECT_STAGES, STAGE_REACHES } from '@shared/project-stages';
import { kickoffStatus } from './kickoff';
import { computeReadiness, type Readiness } from './readiness';
import { getLifecycle, jobOr404, localDate, prettyDate, type JobRef } from './store';

type Row = Record<string, unknown>;

export interface KickoffState { key: KickoffKey; label: string; done: boolean; how: 'auto' | 'manual' | null; detail: string | null }

export interface Racks { count: number; locked: number }

export interface LifecycleView {
  jobId: string;
  /** Project stage in D-Tools' words (Deposit Paid … Completed), shared/project-stages.ts. */
  projectStage: string | null;
  stages: StageState[];
  current: { key: StageKey; label: string } | null;
  /** Why the job cannot move past its current stage. */
  blocking: string[];
  kickoff: KickoffState[];
  kickoffDone: boolean;
  versionedKickoff: boolean;
  kickoffVersion: string | null;
  readyBlockers: string[];
  schedule: { installStart: string | null; installEnd: string | null; crew: Array<{ id: string; name: string }>; bookings: Array<{ id: string; title: string; startsAt: string; status: string }> };
  racks: Racks;
}

export async function jobRacks(db: Db, jobId: string): Promise<Racks> {
  const [r] = (await db.execute(sql`select count(*)::int as n, count(*) filter (where pr.approved_version = pr.current_version)::int as locked
    from rackbuilder.project_racks pr join rackbuilder.projects p on p.id = pr.project_id where p.core_project_id = ${jobId} and p.archived = false`)).rows as Row[];
  return { count: Number(r?.n ?? 0), locked: Number(r?.locked ?? 0) };
}

const byLine = (c: { byName: string; at: string; note?: string }) => `${c.byName}, ${new Date(c.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })}${c.note ? ` (${c.note})` : ''}`;

export function kickoffState(life: JobLifecycle, racks: Racks, pkg?: Awaited<ReturnType<typeof kickoffStatus>>): KickoffState[] {
  return KICKOFF_ITEMS.map((k) => {
    const state = (done: boolean, detail: string | null) =>
      ({ key: k.key, label: k.label, done, how: 'auto' as const, detail });
    if (pkg) {
      if (!pkg.canReview) return state(false, pkg.blockers[0]);
      switch (k.key) {
        case 'kickoff_meeting': return state(!!pkg.meeting, pkg.meeting ? 'Held ' + prettyDate(pkg.meeting) : 'Record the meeting in Kickoff.');
        case 'plan_markups': return state(pkg.reviewed, pkg.reviewed ? 'Current package reviewed' : 'Review the current plans in Kickoff.');
        case 'pm_ack': return state(pkg.accepted, pkg.accepted && pkg.checkedAt ? byLine({ byName: pkg.pm!, at: pkg.checkedAt }) :
          pkg.checkedAt ? 'The package changed after acceptance.' : 'Waiting for the assigned project manager.');
        case 'rack_design': return racks.count ? state(pkg.locked === racks.count, pkg.locked + ' of ' + racks.count + ' current rack versions locked')
          : state(pkg.noRack, pkg.noRack ? 'No rack required · confirmed in review' : 'Confirm whether a rack is needed.');
      }
    }
    if (k.key === 'rack_design' && racks.count)
      return state(racks.locked === racks.count, racks.locked + ' of ' + racks.count + ' current rack versions locked');
    const m = life.kickoff[k.key];
    if (m) return { key: k.key, label: k.label, done: true, how: 'manual' as const, detail: byLine(m) };
    return { key: k.key, label: k.label, done: false, how: null, detail: k.key === 'rack_design' && racks.count ? `${racks.count} rack${racks.count === 1 ? '' : 's'} drafted, none locked yet` : null };
  });
}

interface Facts {
  job: JobRef; life: JobLifecycle; summary: JobSummary; readiness: Readiness; racks: Racks; kickoff: KickoffState[];
  intakes: number; bookings: Array<{ id: string; title: string; startsAt: string; status: string }>; dailyReports: number; today: string;
  /** Purchasing's "deposit cleared" toggle on the job's materials list (one flag for both modules). */
  depositCleared: boolean;
}

/** Auto answer for each stage: done + detail, or not done + blockers. null = no data, a person confirms it. */
function auto(key: StageKey, f: Facts): { done: boolean; detail?: string; blockers?: string[] } | null {
  const { job, summary, readiness } = f;
  const group = `${job.dtoolsStageGroup ?? ''} ${job.dtoolsStage ?? ''}`.toLowerCase();
  const pastSales = /progress|install|complete|closed|ordering|project|service/.test(group) || job.status === 'completed';
  switch (key) {
    case 'lead': return { done: true, detail: job.leadId ? 'From a CRM lead' : 'Job created' };
    case 'intake':
      return f.intakes ? { done: true, detail: `${f.intakes} site intake${f.intakes === 1 ? '' : 's'}` } : { done: false, blockers: ['No site intake yet. Use “Start site intake”.'] };
    case 'proposal':
      if (summary.links.proposals.length) return { done: true, detail: 'Proposal linked' };
      if (summary.proposalDrafts) return { done: true, detail: 'Proposal in progress in ProTech OS' };
      if (job.dtoolsId) return { done: true, detail: 'Imported project' };
      return { done: false, blockers: ['No proposal linked to this job.'] };
    case 'accepted':
      if (summary.links.proposals.length) return { done: true, detail: 'Proposal accepted (project in Proposals)' };
      if (pastSales) return { done: true, detail: `Stage: ${[job.dtoolsStageGroup, job.dtoolsStage].filter(Boolean).join(' · ') || job.status}` };
      return null;
    case 'deposit_cleared': return f.depositCleared ? { done: true, detail: 'Deposit marked cleared in Purchasing' } : null;
    case 'reconciled':
      // D-51: nothing is compared with D-Tools any more; the job's materials list in ProTech OS is the list.
      if (!readiness.hasMaterialsList) return { done: false, blockers: ['No materials list is linked to this job.'] };
      return { done: true, detail: summary.equipment.reconciled === true ? 'Equipment list reconciled' : 'Equipment list in Projects' };
    case 'ordered': {
      if (!readiness.hasMaterialsList || !readiness.lines.length) return { done: false, blockers: ['No equipment lines yet.'] };
      const notOrdered = readiness.lines.filter((l) => l.short > 0);
      return notOrdered.length
        ? { done: false, blockers: [`${notOrdered.length} line${notOrdered.length === 1 ? '' : 's'} not ordered: ${notOrdered.slice(0, 3).map((l) => l.name).join(', ')}${notOrdered.length > 3 ? '…' : ''}`] }
        : { done: true, detail: `All ${readiness.lines.length} lines ordered or in hand` };
    }
    case 'ready': return null;
    case 'scheduled':
      if (f.life.installStart) return { done: true, detail: `Install ${prettyDate(f.life.installStart)}${f.life.installEnd && f.life.installEnd !== f.life.installStart ? ` to ${prettyDate(f.life.installEnd)}` : ''}` };
      if (f.bookings.length) return { done: true, detail: `On the calendar ${new Date(f.bookings[0]!.startsAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })}` };
      return { done: false, blockers: ['No install date yet.'] };
    case 'installing': {
      const start = f.life.installStart ?? (f.bookings[0] ? localDate(new Date(f.bookings[0].startsAt)) : null);
      if (start && start <= f.today) return { done: true, detail: `Started ${prettyDate(start)}` };
      if (f.dailyReports) return { done: true, detail: 'Daily reports filed' };
      return { done: false, blockers: [start ? `Install starts ${prettyDate(start)}.` : 'No install date yet.'] };
    }
    case 'complete':
      if (job.status === 'completed' || job.completedAt) return { done: true, detail: 'Marked complete in the CRM' };
      return null;
    default: return null;
  }
}

/**
 * Other modules work a stage out from their own data (e.g. invoicing: "Final invoice" is done once the final
 * milestone is invoiced; "Service" once the closeout's service-plan step is done). A stage is done when its own
 * rule, a registered rule or a person says so.
 */
export type StageAutoFn = (db: Db, jobId: string) => Promise<{ done: boolean; detail?: string; blockers?: string[] } | null>;
const stageAutos = new Map<StageKey, StageAutoFn>();
export function registerStageAuto(key: StageKey, fn: StageAutoFn) {
  stageAutos.set(key, fn);
}

export async function computeLifecycle(db: Db, jobId: string, who?: Who): Promise<LifecycleView> {
  const job = await jobOr404(db, jobId);
  const site = await jobIntakes(db, jobId);
  const [life, summary, readiness, racks, pkg] = await Promise.all([getLifecycle(db, jobId), getJobSummary(db, jobId, site), computeReadiness(db, jobId), jobRacks(db, jobId), kickoffStatus(db, jobId)]);
  const bookings = ((await db.execute(sql`select id, title, starts_at, status from core.calendar_bookings where project_id = ${jobId} and status <> 'cancelled'
    and event_type = 'project' order by starts_at`)).rows as Row[]).map((b) => ({ id: String(b.id), title: String(b.title), startsAt: new Date(String(b.starts_at)).toISOString(), status: String(b.status) }));
  const [reports] = (await db.execute(sql`select count(*)::int as n from core.daily_reports where job_id = ${jobId}`)).rows as Row[];
  const kickoff = kickoffState(life, racks, pkg);
  const [dep] = (await db.execute(sql`select exists(
    select 1 from purchasing.job_flags jf join projects.projects p on p.id = jf.project_id
    where p.core_project_id = ${jobId} and jf.deposit_cleared_at is not null) as cleared,
    ${depositCustomerMatches(sql`${jobId}`)} as matches`)).rows as Row[];
  const payerConflict = dep?.matches === false;
  const payerReview = 'Review the original customer and job before releasing work.';
  const facts: Facts = { job, life, summary: summary!, readiness, racks, kickoff, intakes: site.current, bookings, dailyReports: Number(reports?.n ?? 0), today: localDate(), depositCleared: !!dep?.cleared };

  const extra = new Map<StageKey, Awaited<ReturnType<StageAutoFn>>>();
  for (const [key, fn] of stageAutos) extra.set(key, await fn(db, jobId).catch(() => null));

  const kickoffDone = kickoff.every((k) => k.done);
  const readyBlockers = [
    ...(payerConflict ? [payerReview] : []),
    ...kickoff.filter((k) => !k.done).map((k) => `Kickoff: ${k.label.toLowerCase()}.`),
    ...(pkg?.blockers ?? []),
    ...readiness.blockers,
  ];
  const canRun = who ? runsJobs(who) : false;

  // The job's project stage (D-Tools' words, shared/project-stages.ts): a job already at "Installation" or
  // "Completed" shows every step up to there as done, instead of asking again for what was settled before.
  const reached = PROJECT_STAGES.find((x) => x.toLowerCase() === (facts.job.dtoolsStage ?? '').trim().toLowerCase());
  const reachIdx = reached ? STAGES.findIndex((x) => x.key === STAGE_REACHES[reached]) : -1;
  const byStage = (i: number) => (i <= reachIdx ? `Project stage: ${reached}` : null);

  const stages: StageState[] = STAGES.map((s, i) => {
    // A later project stage or an old confirmation cannot release a different customer's work.
    if (payerConflict && (s.key === 'deposit_cleared' || s.key === 'ready')) {
      return { key: s.key, label: s.label, done: false, how: null, detail: null, blockers: [payerReview], canConfirm: false };
    }
    const confirmation = life.stageConfirmations[s.key];
    if (s.key === 'intake' && !site.current && (site.blocked || (confirmation && confirmation.intakeSiteKey !== site.propertyKey))) {
      const reason = !site.propertyId ? 'Match the installation site before confirming the intake.'
        : site.blocked ? 'Review the intake in Documents or start one for this property.'
        : 'Confirm the intake again for this property.';
      return { key: s.key, label: s.label, done: false, how: null, detail: null, blockers: [reason],
        canConfirm: canRun && !!site.propertyId && !site.blocked };
    }
    const confirmed = s.key === 'ready' && pkg && confirmation?.kickoffVersion !== pkg.version ? null : confirmation;
    if (s.key === 'ready') {
      if ((pkg && readyBlockers.length) || readiness.lines.some(line => !line.ready) || readiness.blockers.some(b => b.startsWith('Engineering · '))) return { key:s.key, label:s.label, done:false, how:null,
        detail: confirmed ? 'Previously marked ready by '+byLine(confirmed) : null, blockers:readyBlockers, canConfirm:false };
      if (confirmed) return { key: s.key, label: s.label, done: true, how: 'manual', detail: `Marked ready by ${byLine(confirmed)}`, blockers: [], canConfirm: false };
      if (!pkg && byStage(i)) return { key: s.key, label: s.label, done: true, how: 'auto', detail: byStage(i), blockers: [], canConfirm: false };
      return { key: s.key, label: s.label, done: false, how: null, detail: null, blockers: readyBlockers.length ? readyBlockers : ['A project manager marks the job ready.'], canConfirm: canRun && readyBlockers.length === 0 };
    }
    const own = auto(s.key, facts);
    const more = extra.get(s.key) ?? null;
    const a = own?.done ? own : more?.done ? more : (own ?? more);
    if (a?.done) return { key: s.key, label: s.label, done: true, how: 'auto', detail: a.detail ?? null, blockers: [], canConfirm: false };
    if (byStage(i)) return { key: s.key, label: s.label, done: true, how: 'auto', detail: byStage(i), blockers: [], canConfirm: false };
    if (confirmed) return { key: s.key, label: s.label, done: true, how: 'manual', detail: `Confirmed by ${byLine(confirmed)}`, blockers: [], canConfirm: false };
    const manual = MANUAL_STAGES.includes(s.key);
    const blockers = a?.blockers ?? [`Waiting for a person to confirm “${s.label}”.`];
    return { key: s.key, label: s.label, done: false, how: null, detail: null, blockers, canConfirm: canRun && manual && (s.key !== 'intake' || !!site.propertyId) };
  });

  const currentIdx = stages.findIndex((s) => !s.done);
  const current = currentIdx === -1 ? null : { key: stages[currentIdx]!.key, label: stages[currentIdx]!.label };
  // What's blocking: the current stage's reasons, plus any later stage already done that skipped an earlier one
  // stays done (data moves on); we only list the current stage's reasons and, before Ready, Ready's own.
  const blocking = currentIdx === -1 ? [] : [...stages[currentIdx]!.blockers];
  const readyIdx = STAGES.findIndex((s) => s.key === 'ready');
  if (currentIdx !== -1 && currentIdx < readyIdx && stages[readyIdx]!.key === 'ready' && !stages[readyIdx]!.done) {
    // Shortened: the kickoff checklist as one line (the Ready stage itself lists every item).
    const openKickoff = kickoff.filter((k) => !k.done).length;
    if (openKickoff) blocking.push(`Before Ready: kickoff checklist, ${openKickoff} of ${kickoff.length} open.`);
    for (const b of [...(pkg?.blockers ?? []), ...readiness.blockers]) if (!blocking.includes(b)) blocking.push(`Before Ready: ${b}`);
  }

  const crewIds = life.crewUserIds ?? [];
  const crew = crewIds.length
    ? ((await db.execute(sql`select id, name from core.users where id in (${sql.join(crewIds.map((c) => sql`${c}`), sql`, `)}) order by name`)).rows as Row[]).map((u) => ({ id: String(u.id), name: String(u.name) }))
    : [];

  return {
    jobId, versionedKickoff: !!pkg, kickoffVersion: pkg?.version ?? null, projectStage: facts.job.dtoolsStage, stages, current, blocking, kickoff, kickoffDone, readyBlockers,
    schedule: { installStart: life.installStart, installEnd: life.installEnd, crew, bookings },
    racks,
  };
}

export const stageName = stageLabel;
