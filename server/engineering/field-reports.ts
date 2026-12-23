import { and, eq, sql } from 'drizzle-orm';
import { users } from '@shared/schema/core';
import { reportDays } from '@shared/schema/daily-reports';
import { dailyReports as reports } from '@shared/schema/lifecycle';
import { engineeringField as field } from '@shared/schema/engineering-field';
import { fieldOutcomes } from '@shared/engineering-field';
import type { Db } from '../db';
import { conflict } from '../lib/http';
import { excerpt } from './sources';

export async function reportNotes(db: Pick<Db, 'select'>, jobId: string, userId: string, date: string) {
  const turns = await db
    .select({ question: field.question, outcome: field.outcome, fix: field.fix })
    .from(field)
    .where(and(eq(field.jobId, jobId), eq(field.userId, userId), eq(field.reportDate, date)))
    .orderBy(field.createdAt);
  return turns.map(outcomeNote);
}

function outcomeNote(t: Pick<typeof field.$inferSelect, 'question' | 'outcome' | 'fix'>) {
  return 'Engineering • ' + fieldOutcomes[t.outcome!] + ': ' +
    excerpt(t.question).replace(/\s+/g, ' ').slice(0, 180) +
    (excerpt(t.fix) ? ' — ' + excerpt(t.fix).replace(/\s+/g, ' ').slice(0, 350) : '');
}

/** Only outcomes the worker explicitly chose to include are crew evidence.
 * Retain the author and the original turn, including for late attachments. */
export async function teamReportNotes(db: Pick<Db, 'select'>, jobId: string, date: string) {
  const turns = await db.select({
    id: field.id, authorId: field.userId, authorName: users.name, question: field.question,
    outcome: field.outcome, fix: field.fix, resolvedAt: field.resolvedAt, createdAt: field.createdAt,
  }).from(field).innerJoin(users, eq(field.userId, users.id))
    .where(and(eq(field.jobId, jobId), eq(field.reportDate, date))).orderBy(field.createdAt);
  return turns.map(t => ({
    id: t.id, authorId: t.authorId, authorName: t.authorName, text: outcomeNote(t),
    createdAt: (t.resolvedAt ?? t.createdAt).toISOString(),
  }));
}

export function appendNotes(notes: string, lines: string[]) {
  const result = [notes, ...new Set(lines.filter((l) => !notes.includes(l)))].filter(Boolean).join('\n');
  if (result.length > 5000)
    throw conflict('Daily report notes are full. Shorten them or save this outcome without attaching it.');
  return result;
}

// Serialize report submissions and late attachments. Never resubmit order
// lines, changes or notifications to attach an Engineering note.
export async function lockReport(db: Pick<Db, 'execute'>, jobId: string, userId: string, date: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${[jobId, userId, date].join(':')},0))`);
}
export async function updateFiledReport(
  tx: Pick<Db, 'select' | 'insert' | 'update' | 'execute'>,
  job: string,
  user: string,
  date: string,
) {
  // Match lock order with lead submission. Crew additions never create work.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'daily-report:' + job}))`);
  await tx.insert(reportDays).values({ jobId: job, reportDate: date, revision: 1 })
    .onConflictDoUpdate({ target:[reportDays.jobId,reportDays.reportDate], set:{ revision:sql`${reportDays.revision}+1` } });
  await lockReport(tx, job, user, date);
  const [existing] = await tx
    .select()
    .from(reports)
    .where(and(eq(reports.jobId, job), eq(reports.authorId, user), eq(reports.reportDate, date)))
    .for('update');
  const notes = appendNotes(existing?.sections.notes ?? '', await reportNotes(tx, job, user, date));
  if (existing)
    await tx
      .update(reports)
      .set({ sections: { ...existing.sections, notes }, updatedAt: new Date() })
      .where(eq(reports.id, existing.id));
}
