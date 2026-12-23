import { and, asc, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  dailyReports, reportCrewNotes, reportDays, reportDictations, type DailyReport,
} from '@shared/schema';
import {
  type attendanceSchema, type crewNoteSchema, type ReportPerson, type ReportDay, type ReportSummary, type FiledReport,
} from '@shared/daily-reports';
import { fieldPrivate } from '@shared/field-visits';
import { isFieldUser, runsJobs, type Who } from '@shared/lifecycle';
import type { Db } from '../db';
import { badRequest, conflict, forbidden } from '../lib/http';
import { reportNotes, teamReportNotes } from '../engineering/field-reports';
import { getLifecycle, jobOr404, localDate } from './store';
import { fieldCrewForDay } from './visit-schedule';
import { listReportIssues } from './report-issues';
import { reportSummary } from './report-evidence';
import { openReportItems } from './report-matches';

export type Worker = Who & { userId: string };
export type Author = Worker & { name: string };
type Assignment = typeof reportDays.$inferSelect;
export const dayWhere = (jobId: string, date: string) => and(eq(reportDays.jobId, jobId), eq(reportDays.reportDate, date));
export const filedWhere = (jobId: string, date: string) => and(eq(dailyReports.jobId, jobId), eq(dailyReports.reportDate, date));

/** Only active field users with effective CRM access. A project manager who
 * attended owns the report. Admin rights alone do not prove attendance. */
export async function reportPeople(db: Db): Promise<ReportPerson[]> {
  return (await db.execute<ReportPerson>(sql`
    select u.id, u.name, r.key = 'project_manager' as manager
    from core.users u join core.roles r on r.id = u.role_id
    left join core.user_permission_overrides p on p.user_id=u.id and p.module='projects'
    left join core.role_permissions rp on rp.role_id=r.id and rp.module='projects'
    left join core.user_permission_overrides c on c.user_id=u.id and c.module='crm'
    left join core.role_permissions rc on rc.role_id=r.id and rc.module='crm'
    where u.is_active and (u.auth_method is null or u.invite_accepted_at is not null)
      and (r.is_admin or (coalesce(p.level, rp.level) in ('edit','manage')
        and coalesce(c.level, rc.level) in ('view','edit','manage')))
    order by u.name, u.id`)).rows;
}

const safeText = (value: string) => fieldPrivate.test(value) ? 'Private details withheld. Ask the project manager.' : value;
export function fieldSections(sections: DailyReport['sections']) {
  return {
    done: safeText(sections.done), left: safeText(sections.left), wentWell: safeText(sections.wentWell),
    didntGoWell: safeText(sections.didntGoWell), notes: safeText(sections.notes), changeOrders: safeText(sections.changeOrders),
  };
}

export function filedReport(r: DailyReport): FiledReport {
  return {
    id: r.id, date: r.reportDate, authorId: r.authorId, authorName: r.authorName, sections: fieldSections(r.sections),
    toOrder: r.toOrder.map(t => ({ ...t, item: safeText(t.item), note: t.note && safeText(t.note) })),
    scopeChanges: r.scopeChanges.map(c => ({ ...c, description: safeText(c.description), note: c.note && safeText(c.note) })),
    submittedAt: r.submittedAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(), review: reportSummary(r.review),
  };
}

export function ensureDate(date: string) {
  if (date > localDate()) throw badRequest('Choose today or an earlier work date.');
}

export function verifyRevision(actual: number, expected: number) {
  if (actual !== expected) throw conflict('The crew, notes or report changed. Review the latest version before saving.', 'report_changed');
}

/** Serialize the job, including references to open issues from other days.
 * This lock is separate from the report author's Engineering attachment lock. */
export async function lockDay(tx: Db, jobId: string, date: string) {
  ensureDate(date);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'daily-report:' + jobId}))`);
  await tx.insert(reportDays).values({ jobId, reportDate: date }).onConflictDoNothing();
  const [row] = await tx.select().from(reportDays).where(dayWhere(jobId, date)).for('update');
  return row!;
}

export async function advanceDay(tx: Db, jobId: string, date: string, patch: Partial<Assignment> = {}) {
  const [row] = await tx.update(reportDays).set({ ...patch, revision: sql`${reportDays.revision}+1` })
    .where(dayWhere(jobId, date)).returning();
  return row!;
}

export function leadFor(day: Pick<Assignment, 'leadId' | 'attendeeIds'> | undefined, people: ReportPerson[]) {
  const attendees = people.filter(p => day?.attendeeIds.includes(p.id));
  const lead = attendees.find(p => p.id === day?.leadId);
  return { attendees, lead: lead && (lead.manager || !attendees.some(p => p.manager)) ? lead : null };
}

export async function confirmAttendance(db: Db, jobId: string, actor: Worker, input: z.infer<typeof attendanceSchema>) {
  if (!runsJobs(actor)) throw forbidden('Ask a project manager to confirm who was on site.');
  await jobOr404(db, jobId);
  return db.transaction(async tx => {
    const day = await lockDay(tx, jobId, input.date);
    verifyRevision(day.revision, input.revision);
    const [filed] = await tx.select({ id: dailyReports.id }).from(dailyReports).where(filedWhere(jobId, input.date));
    if (filed) throw conflict('This day has been filed. The original lead stays on the report.');
    const { attendees, lead } = leadFor(input, await reportPeople(tx));
    if (attendees.length !== input.attendeeIds.length) throw badRequest('Select each active field worker present once.');
    if (!lead) throw badRequest('Choose a lead who was there. An on-site project manager must lead.');
    const after = await advanceDay(tx, jobId, input.date, {
      leadId: input.leadId, attendeeIds: input.attendeeIds, assignedBy: actor.userId, assignedAt: new Date(),
    });
    return { jobId, date: input.date, lead, attendees, revision: after.revision };
  });
}

export async function dayAccess(db: Db, jobId: string, actor: Worker, date: string) {
  if (!isFieldUser(actor)) throw forbidden();
  // These lookups also run on a transaction's single connection.
  const job = await jobOr404(db, jobId);
  const life = await getLifecycle(db, jobId);
  const visits = await fieldCrewForDay(db, date);
  const [day] = await db.select().from(reportDays).where(dayWhere(jobId, date));
  const scheduled = visits.find(v => v.jobId === jobId)?.crewUserIds ?? life.crewUserIds;
  const roster = day?.attendeeIds.length ? day.attendeeIds : scheduled;
  if (!runsJobs(actor) && roster.length && !roster.includes(actor.userId)) throw forbidden('This day belongs to another crew.');
  return { job, scheduled, day };
}

export async function addCrewNote(db: Db, jobId: string, actor: Author, input: z.infer<typeof crewNoteSchema>) {
  await jobOr404(db, jobId);
  return db.transaction(async tx => {
    const day = await lockDay(tx, jobId, input.date);
    await dayAccess(tx, jobId, actor, input.date);
    const [note] = await tx.insert(reportCrewNotes).values({
      jobId, reportDate: input.date, authorId: actor.userId, authorName: actor.name, requestId: input.requestId, text: input.text,
    }).onConflictDoNothing().returning({ id: reportCrewNotes.id });
    if (!note) {
      const [same] = await tx.select().from(reportCrewNotes).where(and(
        eq(reportCrewNotes.authorId, actor.userId), eq(reportCrewNotes.requestId, input.requestId),
      ));
      if (same?.jobId !== jobId || same.reportDate !== input.date || same.text !== input.text)
        throw conflict('That note was already saved with different details. Start a new note.');
      return { id: same.id, revision: day.revision, alreadySaved: true };
    }
    const after = await advanceDay(tx, jobId, input.date);
    return { id: note.id, revision: after.revision, alreadySaved: false };
  });
}

export async function dayNotes(db: Db, jobId: string, date: string) {
  const notes = await db.select().from(reportCrewNotes)
    .where(and(eq(reportCrewNotes.jobId, jobId), eq(reportCrewNotes.reportDate, date)))
    .orderBy(asc(reportCrewNotes.createdAt), asc(reportCrewNotes.id));
  return notes.map(({ id, authorId, authorName, text, createdAt }) => ({
    id, authorId, authorName, text, createdAt: createdAt.toISOString(),
  }));
}

export async function daySummary(db: Db, jobId: string, actor: Worker, date: string, people: ReportPerson[],
    day?: Assignment): Promise<ReportSummary & { notes: ReportDay['notes']; report: FiledReport | null }> {
  const { attendees, lead } = leadFor(day, people);
  const [filed] = await db.select().from(dailyReports).where(filedWhere(jobId, date)).orderBy(desc(dailyReports.submittedAt)).limit(1);
  const crew = await dayNotes(db, jobId, date);
  const optedIn = await teamReportNotes(db, jobId, date);
  const notes = [...crew, ...optedIn.filter(n => n.authorId !== lead?.id)];
  return {
    lead, attendees, canManage: runsJobs(actor), revision: day?.revision ?? 0,
    canFile: lead?.id === actor.userId && date <= localDate() && (!filed || (!!filed.review && filed.authorId === actor.userId)),
    filed: !!filed, noteCount: notes.length, report: filed ? filedReport(filed) : null, notes,
    unreviewedCount: notes.filter(n => !filed?.review?.noteIds.includes(n.id)).length,
  };
}

export async function reportDay(db: Db, jobId: string, actor: Worker, date = localDate()): Promise<ReportDay> {
  const { job, day, scheduled } = await dayAccess(db, jobId, actor, date);
  const people = await reportPeople(db);
  const summary = await daySummary(db, jobId, actor, date, people, day);
  const issues = await listReportIssues(db, actor, { jobId, reportId: summary.report?.id, linked: summary.report?.review?.issueIds });
  const engineering = await reportNotes(db, jobId, actor.userId, date);
  const [saved] = summary.canFile && !summary.filed ? await db.select({ drafts: reportDictations.drafts }).from(reportDictations)
    .where(and(eq(reportDictations.authorId, actor.userId), eq(reportDictations.reportDate, date),
      isNotNull(reportDictations.drafts), sql`${jobId}::uuid = any(${reportDictations.jobIds})`))
    .orderBy(desc(reportDictations.createdAt)).limit(1) : [];
  return {
    ...summary, jobId, jobName: job.name, date, issues, engineering,
    openItems: summary.canFile ? await openReportItems(db, jobId) : [],
    people: summary.canManage ? people : summary.canFile ? people.filter(x => x.manager || day?.attendeeIds.includes(x.id)) : [],
    scheduled: summary.canManage ? scheduled : [],
    draft: saved?.drafts?.find(d => d.jobId === jobId) ?? null,
  };
}
