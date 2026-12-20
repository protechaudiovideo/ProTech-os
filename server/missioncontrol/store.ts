// Mission Control data: the app's `lib/question-store.ts`, `lib/tasks.ts`, `lib/delivery.ts`, `lib/sync.ts` and the
// answered-in-chat route, on ProTech OS's database. Behaviour is the app's; the changes are marked:
//  - A-MC-01: last push times and the sync rate limit live in `missioncontrol.state`, not server memory
//  - A-MC-09: pushes insert in one statement; answered-in-chat is set-based
//  - A-MC-07: stale "pending" attempts are shown as failed by the inbox query and marked failed when the question is
//    answered again, instead of an UPDATE on every 10-second poll
//  - MC-028: one send at a time per question through a `sending` row instead of a session advisory lock
//  - A-MC-05: an answer to an already-answered question says so (`already_answered`) instead of "Sent"
//  - plan §1: with OUTBOUND_ENABLED off the answer is saved and held (status "held") and sent by the outbox job later
import { and, asc, eq, getTableColumns, inArray, lt, sql } from 'drizzle-orm';
import { mcAnswerAttempts, mcAnswered, mcQuestions, mcState, mcTasks } from '@shared/schema';
import type { AnswerResult, Question, QuestionGroup, QuestionList, SyncResult, Task, TaskList, TasksPush } from '@shared/missioncontrol/api';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { conflict, notFound } from '../lib/http';
import { outboundEnabled, postToWebhook } from './webhook';
import { inboxQuestionsForTv } from '../inbox/missioncontrol';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Executor = Db | Tx;

export interface StoredQuestion {
  question_id: string;
  section: 'open' | 'older';
  client: string;
  name: string;
  q: string;
  opts: string[];
  sort_order: number;
}

/** MC-015: a missing question id is the slug of "client name". */
export const slug = (client: string, name: string) =>
  `${client} ${name}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string | Date).toISOString());
const later = (a: string | null, b: string | null) => (a && (!b || a > b) ? a : b);

// ---------- state (A-MC-01) ----------

async function getState(db: Executor, key: string): Promise<string | null> {
  const [row] = await db.select().from(mcState).where(eq(mcState.key, key));
  return row ? row.at.toISOString() : null;
}

async function setState(db: Executor, key: string, at: Date) {
  await db.insert(mcState).values({ key, at }).onConflictDoUpdate({ target: mcState.key, set: { at } });
}

// ---------- questions ----------

/**
 * MC-012: replaces the whole list in one transaction; answered ids are skipped and counted (MC-016). `settled` are
 * ids whose inbox item is already settled (TOD-021): they are skipped and counted the same way (never re-asked).
 */
export async function replaceQuestions(db: Db, questions: StoredQuestion[], settled: Set<string> = new Set()) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE missioncontrol.questions IN EXCLUSIVE MODE`);
    await tx.delete(mcQuestions);
    const ids = questions.map((q) => q.question_id);
    const answered = ids.length
      ? new Set((await tx.select({ id: mcAnswered.questionId }).from(mcAnswered).where(inArray(mcAnswered.questionId, ids))).map((r) => r.id))
      : new Set<string>();
    const keep = questions.filter((q) => !answered.has(q.question_id) && !settled.has(q.question_id));
    if (keep.length) {
      await tx.insert(mcQuestions).values(keep.map((q) => ({
        questionId: q.question_id, section: q.section, client: q.client, name: q.name, q: q.q, opts: q.opts, sortOrder: q.sort_order,
      })));
    }
    await setState(tx, 'last_push_at', new Date());
    return {
      ok: true,
      kept: keep,
      open: keep.filter((q) => q.section === 'open').length,
      older: keep.filter((q) => q.section === 'older').length,
      hidden_answered: questions.length - keep.length,
    };
  });
}

/** MC-018, MC-029, MC-034: open questions grouped by client in push order, older ones flat, with each card's last attempt. */
export async function listQuestions(db: Db): Promise<QuestionList> {
  const result = await db.execute<{ question_id: string; client: string; name: string; q: string; opts: string[]; section: string; last_attempt: Question['last_attempt'] }>(sql`
    SELECT q.question_id, q.client, q.name, q.q, q.opts, q.section,
      CASE WHEN a.id IS NULL THEN NULL ELSE json_build_object(
        'status', CASE WHEN a.status = 'pending' AND a.created_at < now() - interval '2 minutes' THEN 'failed' ELSE a.status END,
        'answer', a.answer) END AS last_attempt
    FROM missioncontrol.questions q
    LEFT JOIN LATERAL (
      SELECT id, status, answer, created_at FROM missioncontrol.answer_attempts
      WHERE question_id = q.question_id ORDER BY id DESC LIMIT 1
    ) a ON true
    WHERE NOT EXISTS (SELECT 1 FROM missioncontrol.answered WHERE question_id = q.question_id)
    ORDER BY q.sort_order, q.id`);
  const open: QuestionGroup[] = [];
  const older: Question[] = [];
  for (const { section, ...row } of result.rows) {
    const q: Question = { question_id: row.question_id, client: row.client, name: row.name, q: row.q, opts: row.opts, last_attempt: row.last_attempt };
    if (section === 'older') older.push(q);
    else {
      let group = open.find((g) => g.client === q.client);
      if (!group) open.push((group = { client: q.client, qs: [] }));
      group.qs.push(q);
    }
  }
  // TOD-022: the TV shows the same inbox: the other open items (approvals, action items) follow Grok's questions.
  const fromInbox = await inboxQuestionsForTv(db);
  for (const g of fromInbox.open) {
    const same = open.find((x) => x.client === g.client);
    if (same) same.qs.push(...g.qs);
    else open.push(g);
  }
  older.push(...fromInbox.older);
  const [latest] = (await db.execute<{ at: string | null; held: number }>(sql`
    SELECT (SELECT max(created_at) FROM missioncontrol.questions) AS at,
      (SELECT count(*)::int FROM missioncontrol.answer_attempts WHERE status = 'held') AS held`)).rows;
  return {
    open,
    older,
    last_push_at: later(iso(latest?.at), await getState(db, 'last_push_at')),
    delivery: { outbound: outboundEnabled(), held: latest?.held ?? 0 },
  };
}

/** MC-017 (A-MC-09: set-based). Marks known questions "Answered in Grok chat"; never calls the webhook. */
export async function markAnsweredInChat(db: Db, ids: string[]) {
  return db.transaction(async (tx) => {
    const before = new Set((await tx.select({ id: mcAnswered.questionId }).from(mcAnswered).where(inArray(mcAnswered.questionId, ids))).map((r) => r.id));
    const known = new Set((await tx.select({ id: mcQuestions.questionId }).from(mcQuestions).where(inArray(mcQuestions.questionId, ids)).for('update')).map((r) => r.id));
    const candidates = [...new Set(ids)].filter((id) => known.has(id) && !before.has(id));
    const inserted = candidates.length
      ? new Set((await tx.insert(mcAnswered).values(candidates.map((questionId) => ({ questionId, answer: 'Answered in Grok chat', answeredAt: new Date() })))
        .onConflictDoNothing().returning({ id: mcAnswered.questionId })).map((r) => r.id))
      : new Set<string>();
    const marked = new Set<string>();
    const results = ids.map((id): { question_id: string; status: 'marked' | 'already_answered' | 'not_found' } => {
      if (before.has(id) || marked.has(id)) return { question_id: id, status: 'already_answered' };
      if (!known.has(id)) return { question_id: id, status: 'not_found' };
      if (inserted.has(id)) {
        marked.add(id);
        return { question_id: id, status: 'marked' };
      }
      return { question_id: id, status: 'already_answered' };
    });
    const count = (s: string) => results.filter((r) => r.status === s).length;
    const ok = count('marked') > 0 || count('already_answered') > 0;
    return { ok, results, marked: count('marked'), already_answered: count('already_answered'), not_found: count('not_found') };
  });
}

// ---------- tasks ----------

/** Date-only values are calendar dates: stored as UTC midnight, as the app's UTC database did. */
const dueValue = (due: string | null | undefined) => (due ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(due) ? `${due}T00:00:00Z` : due) : null);

/** MC-019: replaces all tasks in one transaction. */
export async function replaceTasks(db: Db, tasks: TasksPush['tasks']) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE missioncontrol.tasks IN EXCLUSIVE MODE`);
    await tx.delete(mcTasks);
    if (tasks.length) {
      await tx.insert(mcTasks).values(tasks.map((t, sortOrder) => ({
        id: t.id, title: t.title, client: t.client ?? null, priority: t.priority, due: dueValue(t.due), note: t.note ?? null, sortOrder,
      })));
    }
    await setState(tx, 'last_tasks_push_at', new Date());
    return { ok: true, tasks: tasks.length };
  });
}

// xmin distinguishes a concurrent replacement even if all visible fields are identical.
// Return only an opaque per-task version to agents. The screen's TaskList stays unchanged.
const taskColumns = { ...getTableColumns(mcTasks), revision: sql<string>`xmin::text` };
function taskView(t: typeof mcTasks.$inferSelect): Task {
  return {
    id: t.id, title: t.title, client: t.client, priority: t.priority, due: iso(t.due), note: t.note, sort_order: t.sortOrder, created_at: iso(t.createdAt),
  };
}
function versionedTask(t: typeof mcTasks.$inferSelect & { revision: string }) {
  const task = taskView(t);
  return { ...task, version: sha256(JSON.stringify([task, t.revision])) };
}

/** MC-020: priority, then due (none last), then push order. */
async function taskFeed(db: Db) {
  const rows = await db.select(taskColumns).from(mcTasks).orderBy(asc(mcTasks.priority), sql`${mcTasks.due} ASC NULLS LAST`, asc(mcTasks.sortOrder));
  const [latest] = (await db.execute<{ at: string | null }>(sql`SELECT max(created_at) AS at FROM missioncontrol.tasks`)).rows;
  return { rows, last_tasks_push_at: later(iso(latest?.at), await getState(db, 'last_tasks_push_at')) };
}

export async function listTasks(db: Db): Promise<TaskList> {
  const { rows, last_tasks_push_at } = await taskFeed(db);
  return { tasks: rows.map(taskView), last_tasks_push_at };
}

export async function listVersionedTasks(db: Db) {
  const { rows, last_tasks_push_at } = await taskFeed(db);
  return { tasks: rows.map(versionedTask), last_tasks_push_at };
}

/** Lock one task against edits and MC-019's exclusive feed replacement. Do not
 * change its push order or the source's last-push timestamp on a scheduling edit. */
export async function scheduleTask(tx: Tx, id: string, expectedVersion: string, change: Partial<Pick<TasksPush['tasks'][number], 'due' | 'priority'>>) {
  const [row] = await tx.select(taskColumns).from(mcTasks).where(eq(mcTasks.id, id)).for('update');
  if (!row) throw notFound('That task is no longer on the board.');
  const before = versionedTask(row);
  if (before.version !== expectedVersion) throw conflict('The task changed. Read it again before editing.', 'stale');
  const priority = change.priority ?? row.priority;
  const due = change.due === undefined ? row.due : dueValue(change.due);
  if (priority === row.priority && iso(due) === before.due) return { before, task: before, changed: false };
  const [updated] = await tx.update(mcTasks).set({ priority: change.priority, due: change.due === undefined ? undefined : due }).where(eq(mcTasks.id, id)).returning(taskColumns);
  return { before, task: versionedTask(updated!), changed: true };
}

// ---------- answers ----------

const CLAIM_STALE = sql`interval '2 minutes'`;

/** MC-028: one delivery at a time per question, across instances. A claim older than 2 minutes was abandoned. */
async function claim(db: Db, questionId: string): Promise<string | null> {
  const at = new Date().toISOString();
  const rows = await db.execute(sql`
    INSERT INTO missioncontrol.sending (question_id, claimed_at) VALUES (${questionId}, ${at}::timestamptz)
    ON CONFLICT (question_id) DO UPDATE SET claimed_at = EXCLUDED.claimed_at
      WHERE missioncontrol.sending.claimed_at < now() - ${CLAIM_STALE}
    RETURNING question_id`);
  return rows.rows.length ? at : null;
}

async function release(db: Db, questionId: string, at: string) {
  await db.execute(sql`DELETE FROM missioncontrol.sending WHERE question_id = ${questionId} AND claimed_at = ${at}::timestamptz`);
}

export interface Outcome<T> {
  status: number;
  body: T | { error: string };
}

/** MC-025 – MC-029: the server builds the webhook body and records every attempt before sending it. */
export async function deliverAnswer(db: Db, questionId: string, answer: string): Promise<Outcome<AnswerResult>> {
  const claimedAt = await claim(db, questionId);
  if (!claimedAt) return { status: 409, body: { error: 'Answer is already sending' } };
  try {
    const [done] = await db.select({ id: mcAnswered.questionId }).from(mcAnswered).where(eq(mcAnswered.questionId, questionId));
    if (done) return { status: 200, body: { ok: true, already_answered: true } };
    const [question] = await db.select().from(mcQuestions).where(eq(mcQuestions.questionId, questionId));
    if (!question) return { status: 404, body: { error: 'Question not found' } };
    const text = `Mission Control: ${question.client}: ${question.name} — ${answer}`;
    const answeredAt = new Date().toISOString();
    const payload = { client: question.client, question: question.q, answer, question_id: questionId, answered_at: answeredAt, text };
    // A-MC-07: a send interrupted by a stopped process is marked failed here (the inbox already shows it as failed).
    await db.update(mcAnswerAttempts).set({ status: 'failed', error: 'Delivery interrupted; please retry' }).where(and(
      eq(mcAnswerAttempts.questionId, questionId), eq(mcAnswerAttempts.status, 'pending'), lt(mcAnswerAttempts.createdAt, new Date(Date.now() - 120_000)),
    ));
    const [{ n }] = (await db.execute<{ n: number }>(sql`SELECT coalesce(max(attempt_no), 0)::int AS n FROM missioncontrol.answer_attempts WHERE question_id = ${questionId}`)).rows as [{ n: number }];
    const base = { questionId, client: question.client, name: question.name, answer, text };

    if (!outboundEnabled()) {
      // Sending is off in ProTech OS: keep Ben's answer and the exact body; the outbox job sends it later.
      await db.transaction(async (tx) => {
        await tx.insert(mcAnswerAttempts).values({ ...base, attemptNo: n + 1, status: 'held', payload });
        await tx.insert(mcAnswered).values({ questionId, answer, answeredAt: new Date(answeredAt) }).onConflictDoNothing();
      });
      return { status: 200, body: { ok: true, held: true } };
    }

    let attemptId = 0;
    const sent = await postToWebhook(payload, {
      beforeAttempt: async (i) => {
        const [row] = await db.insert(mcAnswerAttempts).values({ ...base, attemptNo: n + i, status: 'pending' }).returning({ id: mcAnswerAttempts.id });
        attemptId = row!.id;
      },
      afterAttempt: async ({ httpStatus, error }) => {
        if (!error) {
          // Success and its history are saved together before the browser hears "sent".
          await db.transaction(async (tx) => {
            await tx.update(mcAnswerAttempts).set({ status: 'sent', httpStatus }).where(eq(mcAnswerAttempts.id, attemptId));
            await tx.insert(mcAnswered).values({ questionId, answer, answeredAt: new Date(answeredAt) }).onConflictDoNothing();
          });
          return;
        }
        await db.update(mcAnswerAttempts).set({ status: 'failed', httpStatus, error }).where(eq(mcAnswerAttempts.id, attemptId));
      },
    });
    return { status: sent ? 200 : 502, body: { ok: sent } };
  } finally {
    await release(db, questionId, claimedAt);
  }
}

// ---------- sync (MC-031, MC-032) ----------

const SYNC_TEXT = 'Sync request from the Mission Control app: please rebuild the question list and push it';

export const syncPayload = (requestedAt: string) => ({ type: 'sync_request', requested_at: requestedAt, source: 'mission-control', text: SYNC_TEXT });

/** One sync request per minute for the whole app (A-MC-01: in the database), failed sends included. */
export async function requestSync(db: Db): Promise<Outcome<SyncResult>> {
  const now = Date.now();
  const requestedAt = new Date(now).toISOString();
  const cutoff = new Date(now - 60_000).toISOString();
  // Reserved atomically before the send, so concurrent clicks are refused.
  const reserved = await db.execute(sql`
    INSERT INTO missioncontrol.state (key, at) VALUES ('sync_requested_at', ${requestedAt}::timestamptz)
    ON CONFLICT (key) DO UPDATE SET at = EXCLUDED.at WHERE missioncontrol.state.at <= ${cutoff}::timestamptz
    RETURNING key`);
  if (!reserved.rows.length) {
    const last = (await getState(db, 'sync_requested_at'))!;
    return {
      status: 429,
      body: { ok: false, error: 'Sync already requested', retry_after_seconds: Math.ceil((60_000 - (now - Date.parse(last))) / 1000), requested_at: last },
    };
  }
  if (!outboundEnabled()) {
    await setState(db, 'sync_held_at', new Date(now));
    return { status: 200, body: { ok: true, held: true, requested_at: requestedAt } };
  }
  const sent = await postToWebhook(syncPayload(requestedAt));
  return sent ? { status: 200, body: { ok: true, requested_at: requestedAt } } : { status: 502, body: { ok: false } };
}

// ---------- outbox (answers and a sync request held while sending was off) ----------

/** Sends what was held, oldest first, once OUTBOUND_ENABLED is on. A failure stays held for the next run. */
export async function sendHeld(db: Db): Promise<{ sent: number; failed: number; sync: 'none' | 'sent' | 'failed' }> {
  const held = await db.select().from(mcAnswerAttempts).where(eq(mcAnswerAttempts.status, 'held')).orderBy(asc(mcAnswerAttempts.id)).limit(50);
  let sent = 0;
  let failed = 0;
  for (const row of held) {
    let last = { httpStatus: null as number | null, error: null as string | null };
    const ok = await postToWebhook(row.payload ?? {}, { afterAttempt: async (r) => { last = r; } });
    await db.update(mcAnswerAttempts)
      .set(ok ? { status: 'sent', httpStatus: last.httpStatus, error: null } : { httpStatus: last.httpStatus, error: last.error })
      .where(eq(mcAnswerAttempts.id, row.id));
    if (ok) sent++;
    else failed++;
  }
  let sync: 'none' | 'sent' | 'failed' = 'none';
  const heldSync = await getState(db, 'sync_held_at');
  if (heldSync) {
    sync = (await postToWebhook(syncPayload(heldSync))) ? 'sent' : 'failed';
    if (sync === 'sent') await db.delete(mcState).where(eq(mcState.key, 'sync_held_at'));
  }
  return { sent, failed, sync };
}
