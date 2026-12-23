// One reviewed report creates work for a job/day. Notes never create work.
// Report, issue identities and downstream draft writes commit together.
import { and, desc, eq } from 'drizzle-orm';
import { dailyReports, timelineEvents, type DailyReport } from '@shared/schema';
import { DAILY_REPORT_TEXT_SECTIONS, type DailyReportInput } from '@shared/lifecycle';
import type { ReportReview } from '@shared/daily-reports';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { appendNotes, lockReport } from '../engineering/field-reports';
import { notify } from '../platform/notifications';
import { adminIds } from './approvals';
import { jobOr404, localDate } from './store';
import { lockDay, reportDay, advanceDay, type Author } from './report-day';
import { reportSchedule } from './report-schedule';
import { planReport } from './report-plan';
import { reportChoices, reportSummary, verifySources } from './report-evidence';
import { applyIssues, previewIssueEdits } from './report-issues';

export function reportText(r: Pick<DailyReport, 'sections' | 'toOrder' | 'scopeChanges'>): string {
  const parts: string[] = [];
  for (const s of DAILY_REPORT_TEXT_SECTIONS) {
    const v = r.sections[s.key]?.trim();
    if (v) parts.push(`${s.label}:\n${v}`);
  }
  if (r.toOrder.length) parts.push(`To order:\n${r.toOrder.map(t => `- ${t.quantity} × ${t.item}${t.note ? ` (${t.note})` : ''}`).join('\n')}`);
  if (r.scopeChanges.length) parts.push(`Scope changes:\n${r.scopeChanges.map(s => `- ${s.description}${s.note ? ` (${s.note})` : ''}`).join('\n')}`);
  return parts.join('\n\n');
}

export async function previewDailyReport(db: Db, jobId: string, author: Author, input: DailyReportInput) {
  const day = await reportDay(db, jobId, author, input.date);
  const { items, removed } = planReport(day, input);
  appendNotes(input.notes, day.engineering);
  await previewIssueEdits(db, jobId, { items, removed });
  await verifySources(db,author,day,items);
  return { jobId, date: day.date, revision: day.revision,
    followUps: items.map(({ id, existing, choice, ...item }) => ({ ...item, ...(choice && { choice: choice.action, sources: choice.sourceIds.length }), existingIssueId: existing ? id : null })),
    withdrawals: removed.map(i => i.id), filed: false };
}

export async function submitDailyReport(db: Db, jobId: string, author: Author, input: DailyReportInput) {
  const job = await jobOr404(db, jobId);
  const date = input.date;
  const submissionKey = sha256(JSON.stringify([jobId, author.userId, input]));
  const result = await db.transaction(async tx => {
    await lockDay(tx, jobId, date);
    await lockReport(tx, jobId, author.userId, date);
    const day = await reportDay(tx, jobId, author, date);
    if (day.report && day.canFile) {
      const [saved] = await tx.select().from(dailyReports)
        .where(and(eq(dailyReports.id, day.report.id), eq(dailyReports.submissionKey, submissionKey)));
      if (saved) return {
        report: saved, revision: day.revision, alreadyFiled: true,
        purchaseRequests: [], changeOrderLines: [],
      };
    }
    const plan = planReport(day, input);
    const sections = {
      done: input.done, left: input.left, wentWell: input.wentWell, didntGoWell: input.didntGoWell,
      notes: appendNotes(input.notes, day.engineering), changeOrders: input.changeOrders,
    };
    const review: ReportReview = {
      ...await reportChoices(tx, author, day, plan.items),
      decisions: input.decisions, issueIds: plan.items.map(i => i.id), noteIds: day.notes.map(n => n.id),
      draftId: input.draftId ?? day.report?.review?.draftId,
    };
    const content = {
      sections, review, submissionKey,
      toOrder: plan.items.filter(i => i.kind === 'part').map(i => ({
        issueId: i.id, item: i.description, quantity: i.quantity, note: i.note ?? undefined,
      })),
      scopeChanges: plan.items.filter(i => i.kind === 'scope').map(i => ({
        issueId: i.id, description: i.description, note: i.note ?? undefined,
      })),
    };
    const [report] = day.report
      ? await tx.update(dailyReports).set({ ...content, updatedAt: new Date() }).where(eq(dailyReports.id, day.report.id)).returning()
      : await tx.insert(dailyReports).values({ ...content, jobId, reportDate: date, authorId: author.userId, authorName: author.name }).returning();
    const effects = await applyIssues(tx, author, jobId, report!.id, plan);
    if (job.customerId) {
      const body = reportText(report!);
      await tx.insert(timelineEvents).values({
        customerId: job.customerId, projectId: jobId, kind: 'note', module: 'lifecycle', sourceRef: 'daily-report:' + report!.id,
        title: `Daily report: ${job.name}, ${date} (${author.name})`, occurredAt: new Date(), body, actorUserId: author.userId,
      }).onConflictDoUpdate({ target: [timelineEvents.module, timelineEvents.sourceRef], set: { body } });
    }
    const dayAfter = await advanceDay(tx, jobId, date);
    return { report: report!, revision: dayAfter.revision, alreadyFiled: false, ...effects };
  });

  const r = result.report;
  await notify(db, {
    userIds: (await adminIds(db)).filter(id => id !== author.userId), module: 'crm', kind: 'daily_report',
    title: `Daily report: ${job.name}`, body: `${author.name}, ${date}${r.toOrder.length ? ` · ${r.toOrder.length} to order` : ''}${r.scopeChanges.length ? ` · ${r.scopeChanges.length} scope change(s)` : ''}`,
    url: `/projects/${jobId}?tab=reports`, dedupeKey: 'daily-report:' + r.id,
  });
  return { ...result, report: { ...r, review: reportSummary(r.review) } };
}

export async function listDailyReports(db: Db, jobId: string, limit = 60) {
  return db.select().from(dailyReports).where(eq(dailyReports.jobId, jobId))
    .orderBy(desc(dailyReports.reportDate), desc(dailyReports.submittedAt)).limit(limit);
}

export async function missingDailyReports(db: Db, date = localDate()) {
  return (await reportSchedule(db, date)).filter(r => !r.filed).map(r => ({
    jobId: r.id, jobName: r.name, customerName: r.customerName, date, leadName: r.leadName, noteCount: r.noteCount,
  }));
}
