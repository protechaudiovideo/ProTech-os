// Phase 6: the Mission Control copier against the app's real schema (its drizzle-kit push) and fictional rows.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asc, sql } from 'drizzle-orm';
import { mcAnswerAttempts, mcAnswered, mcQuestions, mcTasks } from '@shared/schema';
import { createUser, db, resetDb } from '../helpers';
import { listQuestions, mergeQuestions } from '../../../server/missioncontrol/store';
import { createSourceDb, dropSourceDb, onSource } from './source-db';
import { checksOf, copyApp, failures, stepsOf } from './run-helpers';

let url: string;

beforeAll(async () => {
  url = await createSourceDb('missioncontrol', ['missioncontrol-schema.sql', 'missioncontrol-seed.sql']);
});
afterAll(() => dropSourceDb('missioncontrol'));

beforeEach(async () => {
  await resetDb();
  process.env.SRC_MISSIONCONTROL_DATABASE_URL = url;
  await createUser({ email: 'ben@protech.example', name: 'Ben', role: 'admin' });
});

const push = (ids: string[]) =>
  mergeQuestions(db, ids.map((id, i) => ({ question_id: id, section: 'open' as const, client: 'Lakeside', name: id, q: `Question ${id}?`, opts: ['Yes', 'No'], sort_order: i })), { id: null, kind: 'bot', label: 'Test' });

describe('Mission Control copier', () => {
  it('copies every answered id, the latest questions and tasks, and the delivery attempts', async () => {
    const runId = await copyApp('missioncontrol');
    expect(await failures(runId)).toEqual([]);

    // Compare the instants independently of the database session's display zone.
    const answered = await db.select().from(mcAnswered).orderBy(asc(mcAnswered.questionId));
    expect(answered.map(row => [row.questionId, row.answer, row.answeredAt.toISOString()])).toEqual([
      ['q-chat-1', 'Answered in Grok chat', '2026-03-15T18:00:00.000Z'],
      ['q-hilltop-rack', 'Basement', '2026-04-01T13:00:00.250Z'],
      ['q-old-2025-07', '48 inches', '2025-07-04T09:00:00.000Z'],
    ]);
    const questions = await db.select().from(mcQuestions).orderBy(asc(mcQuestions.id));
    expect(questions.map((q) => [q.id, q.questionId, q.section, q.opts])).toEqual([
      [3, 'q-lakeside-tv', 'open', ['42 inches', '48 inches']],
      [4, 'q-hilltop-rack', 'older', ['Basement', 'Closet', 'Ask the client']],
    ]);
    expect((await db.select().from(mcAnswerAttempts).orderBy(asc(mcAnswerAttempts.id))).map((a) => [a.id, a.status, a.httpStatus, a.payload])).toEqual([
      [7, 'failed', 502, null],
      [8, 'sent', 200, null],
    ]);
    const tasks = await db.select().from(mcTasks).orderBy(asc(mcTasks.sortOrder));
    expect(tasks.map((t) => [t.id, t.priority, t.due?.toISOString() ?? null, t.client])).toEqual([
      ['t-1', 1, '2026-04-03T00:00:00.000Z', 'Lakeside'],
      ['t-2', 40, null, null],
    ]);

    // The inbox hides the answered question, and a later push from Grok keeps every answered id hidden.
    const inbox = await listQuestions(db);
    expect(inbox.open.flatMap((g) => g.qs.map((q) => q.question_id))).toEqual(['q-lakeside-tv']);
    expect(inbox.older).toEqual([]);
    const pushed = await push(['q-new', 'q-old-2025-07', 'q-chat-1', 'q-hilltop-rack']);
    expect(pushed).toMatchObject({ open: 1, hidden_answered: 3 });
    // New rows get ids after the copied ones.
    const merged = await db.select().from(mcQuestions);
    expect(merged.find(q => q.questionId === 'q-new')!.id).toBeGreaterThan(4);
    expect(merged.find(q => q.questionId === 'q-lakeside-tv')!.id).toBe(3);
    const [{ next }] = (await db.execute<{ next: string }>(sql`select nextval(pg_get_serial_sequence('missioncontrol.answer_attempts', 'id'))::text as next`)).rows as [{ next: string }];
    expect(Number(next)).toBeGreaterThan(8);

    const checks = await checksOf(runId);
    expect(checks['run.tables']).toMatchObject({ status: 'pass', message: 'All 6 source tables are known to the copy.' });
    for (const step of ['answered', 'questions', 'answer_attempts', 'tasks']) {
      expect(checks[`${step}.count`]!.status, step).toBe('pass');
      expect(checks[`${step}.sample`]!.status, step).toBe('pass');
    }
  });

  it('an id answered in ProTech OS before the copy is kept (and stays hidden); the rest are copied', async () => {
    await db.insert(mcAnswered).values({ questionId: 'q-old-2025-07', answer: 'Answered in ProTech OS' });
    const runId = await copyApp('missioncontrol');
    const checks = await checksOf(runId);
    expect(checks['answered.conflicts']).toMatchObject({ status: 'fail' });
    expect(checks['answered.conflicts']!.message).toContain('q-old-2025-07');
    const rows = await db.select().from(mcAnswered).orderBy(asc(mcAnswered.questionId));
    expect(rows.map((r) => [r.questionId, r.answer])).toEqual([
      ['q-chat-1', 'Answered in Grok chat'],
      ['q-hilltop-rack', 'Basement'],
      ['q-old-2025-07', 'Answered in ProTech OS'],
    ]);
  });

  it('a rerun updates instead of duplicating; an unknown column is a warning', async () => {
    await copyApp('missioncontrol');
    const before = (await db.execute(sql`select to_jsonb(a) from missioncontrol.answered a order by question_id`)).rows;
    await onSource(url, (c) => c.query("insert into answered (question_id, answer) values ('q-late', 'Yes'); alter table tasks add column owner text"));
    try {
      const runId = await copyApp('missioncontrol');
      expect(await db.$count(mcAnswered)).toBe(4);
      expect(await db.$count(mcTasks)).toBe(2);
      expect((await stepsOf(runId)).answered!.rowsWritten).toBe(4);
      expect((await checksOf(runId))['tasks.columns']).toMatchObject({ status: 'warn', message: 'public.tasks has 1 column the copy does not know (not copied): owner.' });
    } finally {
      await onSource(url, (c) => c.query("delete from answered where question_id = 'q-late'; alter table tasks drop column if exists owner"));
    }
    expect((await db.execute(sql`select to_jsonb(a) from missioncontrol.answered a where question_id <> 'q-late' order by question_id`)).rows).toEqual(before);
  });
});
