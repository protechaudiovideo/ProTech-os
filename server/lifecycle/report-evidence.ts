import { and, eq } from 'drizzle-orm';
import { dailyReports } from '@shared/schema';
import { fieldPrivate } from '@shared/field-visits';
import type { ReportDay, ReportReview, ReportSource } from '@shared/daily-reports';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { conflict, forbidden } from '../lib/http';
import { fieldReader } from './visit-checks';
import { visitBoard } from './visits';
import type { Worker } from './report-day';
import type { Candidate } from './report-plan';

export type Choice = {
  action: 'match' | 'separate';
  reason: string;
  sourceIds: string[];
};
type SavedChoice = Choice & { issueId: string };
type InternalReview = ReportReview & { itemChoices?: SavedChoice[] };

// Reasons belong only to the lead and job managers on this day's report.
// Strip them before report history, CRM audit, and general agent reads.
export function reportSummary(review: ReportReview | null): ReportReview | null {
  if (!review) return null;
  const { decisions, issueIds, noteIds, draftId } = review;
  return { decisions, issueIds, noteIds, ...(draftId && { draftId }) };
}

async function savedChoices(db: Db, day: ReportDay) {
  if (!day.report) return [];
  const [row] = await db.select({review:dailyReports.review}).from(dailyReports).where(and(
    eq(dailyReports.id, day.report.id), eq(dailyReports.jobId, day.jobId), eq(dailyReports.reportDate, day.date),
  ));
  return (row?.review as InternalReview | null)?.itemChoices ?? [];
}

function reader(p: Worker): p is Principal {
  return 'via' in p && (p.via === 'session' || p.via === 'token') && fieldReader(p as Principal);
}

// Rebuild only from the same-day, visible visit and currently valid proof.
// Store opaque IDs, never arbitrary URLs, private notes, signatures or media.
export async function reportSources(db: Db, p: Worker, day: ReportDay) {
  if (!reader(p) || !(day.canFile || day.canManage)) throw forbidden();
  const board = await visitBoard(db, day.jobId, p);
  const sources = new Map<string, ReportSource>();
  for (const visit of board.visits) {
    if (visit.cancelled || visit.changed || visit.visitDate !== day.date) continue;
    const add = (kind: ReportSource['kind'], label: string, href: string, evidenceId?: string) => {
      if (fieldPrivate.test(visit.room + ' · ' + label)) return;
      const id = sha256(JSON.stringify([day.jobId, day.date, visit.id, visit.fingerprint, kind, evidenceId, href]));
      sources.set(id, { id, kind, label: visit.room + ' · ' + label, href, visitId:visit.id, evidenceId });
    };
    for (const check of visit.checks) {
      const proof = check.proof;
      if (!proof?.current || !['passed','pending','failed'].includes(proof.outcome)) continue;
      if (check.id === 'test' || check.id === 'rack-bench' || check.id === 'network' || check.id.startsWith('feature-'))
        add('test', check.label + ' · ' + proof.outcome, '/projects/' + day.jobId + '?tab=readiness&visit=' + visit.id, proof.id);
      // The visit board filters IDs by photo access, job, customer and live file.
      if (board.canSeePhotos) proof.photos.forEach((id,index) => {
        const suffix = proof.photos.length > 1 ? ' ' + (index+1) : '';
        add('photo', check.label + suffix, '/api/photos/'+id+'/image/original', proof.id);
      });
    }
    // Drawing permissions are applied by the visit board. Accept only known
    // internal destinations and bind the choice to this room fingerprint.
    for (const drawing of visit.drawings) {
      if (/^\/(?:layout\/plans|rack-builder\/racks)\/[a-z0-9_-]+$/i.test(drawing.href)) add('drawing', drawing.name, drawing.href);
    }
  }
  return [...sources.values()];
}

export async function verifySources(db: Db, p: Worker, day: ReportDay, items: Candidate[]) {
  const ids = items.flatMap(i => i.choice?.sourceIds ?? []);
  if (!ids.length) return;
  const allowed = new Set((await reportSources(db, p, day)).map(item => item.id));
  if (ids.some(id => !allowed.has(id)))
    throw conflict('A source changed or is no longer available. Check the evidence or remove the link.', 'report_source_changed');
}

export async function reportChoices(db: Db, p: Worker, day: ReportDay, items: Candidate[]): Promise<Partial<InternalReview>> {
  await verifySources(db,p,day,items);
  const previous = await savedChoices(db, day);
  const entries = items.flatMap(item => {
    const choice = item.choice ?? previous.find(entry => entry.issueId === item.id);
    return choice ? [{...choice, issueId:item.id}] : [];
  });
  return entries.length ? { itemChoices: entries } : {};
}

export async function withReportChoices(db: Db, p: Principal, day: ReportDay) {
  if (!day.report || !(day.canFile || day.canManage) || !reader(p)) return day;
  const saved = await savedChoices(db, day);
  if (!saved.length) return day;
  // Missing access, a withdrawn source or an unavailable visit must never
  // disclose an old URL or prevent an unrelated correction.
  const allowed = saved.some(s => s.sourceIds.length) ? await reportSources(db,p,day).catch(() => []) : [];
  for (const issue of day.issues) {
    const choice = saved.find(s => s.issueId === issue.id);
    if (!choice) continue;
    issue.choice = {
      action: choice.action, reason: choice.reason,
      sources: allowed.filter(source => choice.sourceIds.includes(source.id)),
    };
  }
  return day;
}
