import { and, eq, sql } from 'drizzle-orm';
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
  return turns.map(
    (t) =>
      'Engineering • ' +
      fieldOutcomes[t.outcome!] +
      ': ' +
      excerpt(t.question).replace(/\s+/g, ' ').slice(0, 180) +
      (excerpt(t.fix) ? ' — ' + excerpt(t.fix).replace(/\s+/g, ' ').slice(0, 350) : ''),
  );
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
  tx: Pick<Db, 'select' | 'update' | 'execute'>,
  job: string,
  user: string,
  date: string,
) {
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
