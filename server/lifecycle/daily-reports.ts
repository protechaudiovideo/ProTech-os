// The daily report (plan 5.6, LIF-060..065): 8 sections (done, left, went well, didn't go well, notes, to order,
// change orders, scope changes). On submit:
//  - "To order" lines become purchase requests through purchasing-hooks.ts (a technician's are "needed" flags);
//  - "Scope changes" go on the job's rolling change-order draft;
//  - the report is filed on the job's timeline (the customer's timeline, with the job) and admins are notified.
// One report per job, day and person; submitting again updates it (and adds only new lines, never twice).
import { and, desc, eq, sql } from 'drizzle-orm';
import { dailyReports, type DailyReport } from '@shared/schema';
import { DAILY_REPORT_TEXT_SECTIONS, normText, runsJobs, type DailyReportInput, type Who } from '@shared/lifecycle';
import type { Db } from '../db';
import { appendNotes, lockReport, reportNotes } from '../engineering/field-reports';
import { addTimeline } from '../crm/timeline';
import { notify } from '../platform/notifications';
import { adminIds } from './approvals';
import { addChangeOrderItem } from './change-orders';
import { createPurchaseRequest } from './purchasing-hooks';
import { jobOr404, localDate } from './store';

export interface Author extends Who { userId: string; name: string }

export function reportText(r: Pick<DailyReport, 'sections' | 'toOrder' | 'scopeChanges'>): string {
  const parts: string[] = [];
  for (const s of DAILY_REPORT_TEXT_SECTIONS) {
    const v = (r.sections as unknown as Record<string, string>)[s.key]?.trim();
    if (v) parts.push(`${s.label}:\n${v}`);
  }
  if (r.toOrder.length) parts.push(`To order:\n${r.toOrder.map((t) => `- ${t.quantity} × ${t.item}${t.note ? ` (${t.note})` : ''}`).join('\n')}`);
  if (r.scopeChanges.length) parts.push(`Scope changes:\n${r.scopeChanges.map((s) => `- ${s.description}${s.note ? ` (${s.note})` : ''}`).join('\n')}`);
  return parts.join('\n\n');
}

export async function submitDailyReport(db: Db, jobId: string, author: Author, input: DailyReportInput) {
  const job = await jobOr404(db, jobId);
  const reportDate = input.date ?? localDate();
  const report = await db.transaction(async (tx) => {
    await lockReport(tx, jobId, author.userId, reportDate);
    const notes = appendNotes(input.notes, await reportNotes(tx, jobId, author.userId, reportDate));
    const sections = { done: input.done, left: input.left, wentWell: input.wentWell, didntGoWell: input.didntGoWell, notes, changeOrders: input.changeOrders };
    const [row] = await tx.insert(dailyReports).values({
      jobId, reportDate, authorId: author.userId, authorName: author.name, sections, toOrder: input.toOrder, scopeChanges: input.scopeChanges,
    }).onConflictDoUpdate({
      target: [dailyReports.jobId, dailyReports.reportDate, dailyReports.authorId],
      set: { sections, toOrder: input.toOrder, scopeChanges: input.scopeChanges, updatedAt: new Date() },
    }).returning();
    return row!;
  });

  const fieldOnly = !runsJobs(author);
  const requests = [];
  for (const t of input.toOrder) {
    requests.push(await createPurchaseRequest(db, {
      jobId, description: t.item, quantity: t.quantity, note: t.note ?? null, source: 'daily_report', sourceRef: report.id,
      dedupeKey: `daily-report:${report.id}:${normText(t.item)}`, requestedBy: { userId: author.userId, name: author.name, fieldOnly },
    }));
  }
  const changes = [];
  for (const s of input.scopeChanges) {
    changes.push(await addChangeOrderItem(db, {
      jobId, kind: 'scope', description: s.description, note: s.note ?? null, source: 'daily_report', sourceRef: report.id,
      dedupeKey: `daily-report:${report.id}:${normText(s.description)}`, by: { userId: author.userId, name: author.name },
    }));
  }

  if (job.customerId) {
    await addTimeline(db, {
      customerId: job.customerId, projectId: jobId, kind: 'note', module: 'lifecycle', sourceRef: `daily-report:${report.id}`,
      title: `Daily report: ${job.name}, ${reportDate} (${author.name})`, body: reportText(report), actorUserId: author.userId,
    });
  }
  await notify(db, {
    userIds: (await adminIds(db)).filter((id) => id !== author.userId), module: 'crm', kind: 'daily_report',
    title: `Daily report: ${job.name}`, body: `${author.name}, ${reportDate}${input.toOrder.length ? ` · ${input.toOrder.length} to order` : ''}${input.scopeChanges.length ? ` · ${input.scopeChanges.length} scope change(s)` : ''}`,
    url: `/projects/${jobId}?tab=reports`, dedupeKey: `daily-report:${report.id}`,
  });
  return { report, purchaseRequests: requests, changeOrderLines: changes.map((c) => ({ id: c.item.id, deduped: c.deduped })) };
}

export async function listDailyReports(db: Db, jobId: string, limit = 60) {
  return db.select().from(dailyReports).where(eq(dailyReports.jobId, jobId)).orderBy(desc(dailyReports.reportDate), desc(dailyReports.submittedAt)).limit(limit);
}

export async function myReport(db: Db, jobId: string, userId: string, date: string) {
  const [r] = await db.select().from(dailyReports).where(and(eq(dailyReports.jobId, jobId), eq(dailyReports.authorId, userId), eq(dailyReports.reportDate, date)));
  return r ?? null;
}

/**
 * Jobs being installed on a day (the install window covers it, or a calendar "project" booking is that day) that
 * have no daily report for it yet. For the Today page ("missing daily reports").
 */
export async function missingDailyReports(db: Db, date = localDate()) {
  const rows = (await db.execute(sql`select p.id, p.name, c.display_name as customer_name from core.projects p
    left join core.customers c on c.id = p.customer_id left join core.job_lifecycle l on l.job_id = p.id
    where (
      (l.install_start is not null and l.install_start <= ${date}::date and coalesce(l.install_end, l.install_start) >= ${date}::date)
      or exists (select 1 from core.calendar_bookings b where b.project_id = p.id and b.event_type = 'project' and b.status <> 'cancelled'
        and (b.starts_at at time zone 'America/New_York')::date <= ${date}::date and (b.ends_at at time zone 'America/New_York')::date >= ${date}::date)
    )
    and not exists (select 1 from core.daily_reports r where r.job_id = p.id and r.report_date = ${date}::date)
    order by p.name`)).rows as Array<Record<string, unknown>>;
  return rows.map((r) => ({ jobId: String(r.id), jobName: String(r.name), customerName: (r.customer_name as string | null) ?? null, date }));
}
