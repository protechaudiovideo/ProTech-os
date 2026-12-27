// Mission Control data: the app's `lib/question-store.ts`, `lib/tasks.ts`, `lib/delivery.ts`, `lib/sync.ts` and the
// answered-in-chat route, on ProTech OS's database. Behaviour is the app's; the changes are marked:
//  - A-MC-01: last push times and the sync rate limit live in `missioncontrol.state`, not server memory
//  - A-MC-09: pushes merge by stable ID and commit alongside their Inbox mirrors
//  - A-MC-07: the legacy open-card query presents stale attempts without editing history
//  - MC-028: one send at a time per question through a `sending` row instead of a session advisory lock
//  - A-MC-05: an answer to an already-answered question says so (`already_answered`) instead of "Sent"
//  - save replies locally before one permitted attempt. The outbox never replays an answer.
import type { Request } from 'express';
import { and, asc, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import { mcAnswerAttempts, mcAnswered, mcQuestions, mcSending, mcState, mcTasks } from '@shared/schema';
import type { AnswerResult, Question, QuestionGroup, QuestionList, SyncResult, Task, TaskList, TasksPush } from '@shared/missioncontrol/api';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, notFound } from '../lib/http';
import { audit } from '../core/audit';
import { assertWebhookConfigured, outboundEnabled, postToWebhook, type AttemptResult } from './webhook';
import { deliveryState, editKey, editKeySql, questionVersion, UNCONFIGURED } from './delivery';
import { inboxQuestionsForTv, isInboxQuestionId, questionMirrors, settleQuestion, syncQuestionsToInbox } from '../inbox/missioncontrol';
import { notifyNew, type InboxActor } from '../inbox/store';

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

// An omitted question has no new revision. Store source time independently per ID so
// an unrelated batch, a retried delivery or an empty feed cannot advance its version.
const versionKey = (id: string) => 'question_issued:' + sha256(id);
const CLAIM_STALE = sql`interval '2 minutes'`;

function sourceTime(raw?: string) {
  if (!raw) return null;
  const at = new Date(raw);
  if (!Number.isFinite(at.getTime()) || at.getTime() > Date.now() + 60_000) {
    throw badRequest('Provide the original issued_at timestamp, not a future time.');
  }
  return at;
}

async function versions(tx: Tx, ids: string[]) {
  const rows = await tx.select().from(mcState).where(inArray(mcState.key, ids.map(versionKey)));
  return new Map(rows.map(r => [r.key, r.at]));
}

async function requireIdle(tx: Tx, ids: string[]) {
  if (!ids.length) return;
  const [busy] = await tx.select({ id: mcSending.questionId }).from(mcSending).where(and(
    inArray(mcSending.questionId, ids), sql`${mcSending.claimedAt} >= now() - ${CLAIM_STALE}`,
  )).limit(1);
  if (busy) throw conflict('An answer is already sending. Retry the same request after it finishes.', 'answer_sending');
}

/** MC-012 / TOD-021. Serialize the two copies and their tombstones. Counts describe
 * incoming questions only. Neither a missing ID nor an empty batch is a resolution. */
export async function mergeQuestions(db: Db, questions: StoredQuestion[], actor: InboxActor, issuedAt?: string, req?: Request) {
  const ids = questions.map(q => q.question_id);
  if (ids.length > 1000 || ids.some(id => !id || id !== id.trim() || id.length > 300 || isInboxQuestionId(id)) ||
      new Set(ids).size !== ids.length) {
    throw badRequest('At most 1000 questions. Use unique, trimmed IDs up to 300 characters without the reserved inbox: prefix.');
  }
  const at = sourceTime(issuedAt);
  const { created, result } = await db.transaction(async tx => {
    await tx.execute(sql`LOCK TABLE missioncontrol.questions IN EXCLUSIVE MODE`);
    const existing = new Map((await tx.select().from(mcQuestions).where(inArray(mcQuestions.questionId, ids))).map(q => [q.questionId, q]));
    const answered = new Set((await tx.select({ id: mcAnswered.questionId }).from(mcAnswered).where(inArray(mcAnswered.questionId, ids))).map(r => r.id));
    const mirrors = await questionMirrors(tx, ids);
    const dates = at ? await versions(tx, ids) : new Map<string, Date>();
    const keep = questions.filter(({ question_id: id }) => !answered.has(id) && (mirrors.get(id)?.status ?? 'open') === 'open');
    const changes: StoredQuestion[] = [];
    const mirrorChanges: StoredQuestion[] = [];
    const advances: Array<{ key: string; at: Date }> = [];
    for (const q of keep) {
      const id = q.question_id;
      const previous = existing.get(id);
      const mirror = mirrors.get(id);
      const client = previous?.client ?? mirror?.clientLabel;
      if (client && client.trim().toLowerCase() !== q.client.trim().toLowerCase()) {
        throw conflict('A question ID already belongs to another client. Use a distinct stable ID.', 'question_identity');
      }
      const key = versionKey(id);
      const prior = dates.get(key) ?? previous?.createdAt ?? mirror?.updatedAt;
      const newer = at !== null && (!prior || at > prior);
      const material = previous
        ? previous.name !== q.name || previous.q !== q.q || previous.client !== q.client || JSON.stringify(previous.opts) !== JSON.stringify(q.opts)
        : mirror && (mirror.title !== q.name.trim() || mirror.body !== q.q.trim() ||
          JSON.stringify(mirror.options) !== JSON.stringify(q.opts.map(o => o.trim())));
      const changed = material || (previous ? previous.section !== q.section : mirror && mirror.older !== (q.section === 'older'));
      if (changed && !newer) {
        throw conflict('Question edits need a newer original issued_at timestamp. No changes were saved.', 'stale_question');
      }
      if (at && newer) advances.push({ key, at });
      if (at && material) advances.push({ key: editKey(id), at });
      // A partial retry may give a question a different array position. Do not move
      // existing cards unless this is an explicitly newer published order.
      if (!previous || changed || (newer && previous.sortOrder !== q.sort_order)) {
        changes.push(q);
        mirrorChanges.push(q);
      } else if (!mirror) mirrorChanges.push({ ...q, sort_order: previous.sortOrder });
    }
    await requireIdle(tx, changes.map(q => q.question_id));
    if (changes.length) {
      await tx.insert(mcQuestions).values(changes.map(q => ({
        questionId: q.question_id, section: q.section, client: q.client, name: q.name, q: q.q, opts: q.opts, sortOrder: q.sort_order,
      }))).onConflictDoUpdate({ target: mcQuestions.questionId, set: {
        section: sql`excluded.section`, client: sql`excluded.client`, name: sql`excluded.name`,
        q: sql`excluded.q`, opts: sql`excluded.opts`, sortOrder: sql`excluded.sort_order`,
      } });
    }
    if (advances.length) await tx.insert(mcState).values(advances).onConflictDoUpdate({ target: mcState.key, set: { at: sql`excluded.at` } });
    const created = await syncQuestionsToInbox(tx, mirrorChanges, mirrors, actor);
    await setState(tx, 'last_push_at', new Date());
    const result = {
      ok: true,
      open: keep.filter(q => q.section === 'open').length,
      older: keep.filter(q => q.section === 'older').length,
      hidden_answered: questions.length - keep.length,
    };
    if (changes.length || created.length || advances.length) await audit(tx, req ?? null, {
      module: 'missioncontrol', action: 'questions.merged',
      after: { ...result, changed: changes.length, mirrored: created.length, issuedAt: at },
    });
    return { created, result };
  });
  await notifyNew(db, created).catch(() => console.error('Mission Control: Inbox notification failed'));
  return result;
}

/** MC-018, MC-029, MC-034: open questions grouped by client in push order, older ones flat, with each card's last attempt. */
export async function listQuestions(db: Db, includeAttemptAnswers = false): Promise<QuestionList> {
  const result = await db.execute<{ question_id: string; client: string; name: string; q: string; opts: string[]; section: string; edited_at: string | null; last_attempt: Question['last_attempt'] }>(sql`
    SELECT q.question_id, q.client, q.name, q.q, q.opts, q.section, revision.at AS edited_at,
      CASE WHEN a.id IS NULL THEN NULL ELSE json_build_object(
        'status', CASE WHEN a.status = 'pending' AND a.created_at < now() - interval '2 minutes' THEN 'failed' ELSE a.status END
        ${includeAttemptAnswers ? sql`, 'answer', a.answer` : sql``}) END AS last_attempt
    FROM missioncontrol.questions q
    LEFT JOIN missioncontrol.state revision ON revision.key = ${editKeySql(sql`q.question_id`)}
    LEFT JOIN LATERAL (
      SELECT id, status, answer, created_at FROM missioncontrol.answer_attempts
      WHERE question_id = q.question_id ORDER BY id DESC LIMIT 1
    ) a ON true
    WHERE NOT EXISTS (SELECT 1 FROM missioncontrol.answered WHERE question_id = q.question_id)
      AND NOT EXISTS (SELECT 1 FROM core.inbox_items i WHERE i.source = 'missioncontrol'
        AND i.handler = 'missioncontrol.answer' AND i.type = 'decision' AND i.status <> 'open'
        AND i.data->>'questionId' = q.question_id
        AND (i.dedupe_key = 'missioncontrol:' || q.question_id OR
          i.dedupe_key = 'missioncontrol-long:' || encode(sha256(convert_to(q.question_id, 'UTF8')), 'hex')))
    ORDER BY q.sort_order, q.id`);
  const open: QuestionGroup[] = [];
  const older: Question[] = [];
  for (const { section, ...row } of result.rows) {
    const q: Question = {
      question_id: row.question_id, client: row.client, name: row.name, q: row.q, opts: row.opts, last_attempt: row.last_attempt,
      questionVersion: questionVersion(row.question_id, row.client, row.name, row.q, row.opts, row.edited_at),
    };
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
export async function markAnsweredInChat(db: Db, ids: string[], actor: InboxActor, issuedAt?: string, req?: Request) {
  const at = sourceTime(issuedAt);
  return db.transaction(async (tx) => {
    const locked = await tx.select().from(mcQuestions).where(inArray(mcQuestions.questionId, ids)).orderBy(mcQuestions.id).for('update');
    const known = new Map(locked.map(q => [q.questionId, q]));
    const before = new Set((await tx.select({ id: mcAnswered.questionId }).from(mcAnswered).where(inArray(mcAnswered.questionId, ids))).map(r => r.id));
    const mirrors = await questionMirrors(tx, [...known.keys()]);
    const candidates = [...known.keys()].filter(id => !before.has(id) && (mirrors.get(id)?.status ?? 'open') === 'open');
    await requireIdle(tx, candidates);
    const dates = await versions(tx, candidates);
    if (candidates.some(id => {
      const prior = dates.get(versionKey(id));
      return at ? at < (prior ?? known.get(id)!.createdAt) : prior !== undefined;
    })) {
      throw conflict('Provide the original chat answer issued_at at or after the latest question update.', 'stale_question');
    }
    const inserted = candidates.length
      ? new Set((await tx.insert(mcAnswered).values(candidates.map((questionId) => ({ questionId, answer: 'Answered in Grok chat', answeredAt: new Date() })))
        .onConflictDoNothing().returning({ id: mcAnswered.questionId })).map((r) => r.id))
      : new Set<string>();
    for (const id of inserted) {
      if (mirrors.has(id)) await settleQuestion(tx, id, 'Answered in Grok chat', actor);
    }
    if (inserted.size) await audit(tx, req ?? null, {
      module: 'missioncontrol', action: 'questions.answered_in_chat', after: { marked: inserted.size, issuedAt: at },
    });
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

const completedKey = (id: string) => 'task_completed:' + id;
const onBoard = sql`not exists (select 1 from missioncontrol.state s where s.key = 'task_completed:' || ${mcTasks.id})`;

/** MC-019. Preserve absent tasks and local schedule edits. Only the exact
 * revision a producer reviewed can be changed or explicitly completed. */
export async function mergeTasks(db: Db, { tasks, completed = [] }: TasksPush, req: Request) {
  return db.transaction(async tx => {
    await tx.execute(sql`LOCK TABLE missioncontrol.tasks IN EXCLUSIVE MODE`);
    const active = await tx.select(taskColumns).from(mcTasks).where(onBoard);
    const current = new Map(active.map(row => [row.id, row]));
    const keys = [...tasks, ...completed].map(t => completedKey(t.id));
    const closed = new Set((await tx.select().from(mcState).where(inArray(mcState.key, keys))).map(s => s.key));
    const additions: Array<typeof mcTasks.$inferInsert> = [];
    const edits: Array<typeof mcTasks.$inferInsert> = [];
    const done = completed.filter(t => !closed.has(completedKey(t.id)));
    const stale = () => conflict('Read missioncontrol_list_tasks and verify the task version before editing or completing it.', 'stale');
    for (const t of done) {
      const row = current.get(t.id);
      if (!row || versionedTask(row).version !== t.expectedVersion) throw stale();
    }
    let hidden = 0;
    let order = active.reduce((max, row) => Math.max(max, row.sortOrder + 1), 0);
    for (const t of tasks) {
      if (closed.has(completedKey(t.id))) { hidden++; continue; }
      const row = current.get(t.id);
      if (!row && t.expectedVersion) throw stale();
      const values = {
        id: t.id, title: t.title, priority: t.priority, sortOrder: row?.sortOrder ?? order++,
        due: t.due === undefined ? row?.due ?? null : dueValue(t.due),
        client: t.client === undefined ? row?.client ?? null : t.client,
        note: t.note === undefined ? row?.note ?? null : t.note,
      };
      if (!row) { additions.push(values); continue; }
      if (row.client !== values.client) throw conflict('This task ID already belongs to a different client.', 'task_identity');
      if (row.title === values.title && row.priority === values.priority && row.note === values.note && iso(row.due) === iso(values.due)) continue;
      if (versionedTask(row).version !== t.expectedVersion) throw stale();
      edits.push(values);
    }
    if (active.length + additions.length - done.length > 500) {
      throw conflict('The board holds 500 active tasks. Complete reviewed tasks before adding more.', 'board_full');
    }
    if (additions.length) await tx.insert(mcTasks).values(additions);
    for (const { id, ...values } of edits) await tx.update(mcTasks).set(values).where(eq(mcTasks.id, id));
    const at = new Date();
    if (done.length) await tx.insert(mcState).values(done.map(t => ({ key: completedKey(t.id), at })));
    await setState(tx, 'last_tasks_push_at', at);
    if (additions.length || edits.length || done.length) await audit(tx, req, {
      module: 'missioncontrol', action: 'tasks.merged',
      after: { added: additions.length, changed: edits.length, completed: done.length },
    });
    return { ok: true, tasks: tasks.length - hidden, ...(completed.length ? { completed: done.length } : {}),
      ...(hidden ? { hidden_completed: hidden } : {}) };
  });
}

// xmin distinguishes edits, including a change reverted to the same visible fields.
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
  const rows = await db.select(taskColumns).from(mcTasks).where(onBoard).orderBy(asc(mcTasks.priority), sql`${mcTasks.due} ASC NULLS LAST`, asc(mcTasks.sortOrder));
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

/** Lock one task against edits and MC-019's exclusive feed merge. Do not
 * change its push order or the source's last-push timestamp on a scheduling edit. */
export async function scheduleTask(tx: Tx, id: string, expectedVersion: string, change: Partial<Pick<TasksPush['tasks'][number], 'due' | 'priority'>>) {
  const [row] = await tx.select(taskColumns).from(mcTasks).where(eq(mcTasks.id, id)).for('update');
  if (!row || await getState(tx, completedKey(id))) throw notFound('That task is no longer on the board.');
  const before = versionedTask(row);
  if (before.version !== expectedVersion) throw conflict('The task changed. Read it again before editing.', 'stale');
  const priority = change.priority ?? row.priority;
  const due = change.due === undefined ? row.due : dueValue(change.due);
  if (priority === row.priority && iso(due) === before.due) return { before, task: before, changed: false };
  const [updated] = await tx.update(mcTasks).set({ priority: change.priority, due: change.due === undefined ? undefined : due }).where(eq(mcTasks.id, id)).returning(taskColumns);
  return { before, task: versionedTask(updated!), changed: true };
}

// ---------- answers ----------

/** MC-028: one delivery at a time per question, across instances. A claim older than 2 minutes was abandoned. */
async function claim(db: Db, questionId: string): Promise<string | null> {
  return db.transaction(async tx => {
    // Announce an in-flight answer under the same row lock used by edits and
    // chat acknowledgements. No database lock is held while contacting Grok.
    await tx.select({ id: mcQuestions.id }).from(mcQuestions).where(eq(mcQuestions.questionId, questionId)).for('update');
    const at = new Date().toISOString();
    const rows = await tx.execute(sql`
      INSERT INTO missioncontrol.sending (question_id, claimed_at) VALUES (${questionId}, ${at}::timestamptz)
      ON CONFLICT (question_id) DO UPDATE SET claimed_at = EXCLUDED.claimed_at
        WHERE missioncontrol.sending.claimed_at < now() - ${CLAIM_STALE}
      RETURNING question_id`);
    return rows.rows.length ? at : null;
  });
}

async function release(db: Db, questionId: string, at: string) {
  await db.execute(sql`DELETE FROM missioncontrol.sending WHERE question_id = ${questionId} AND claimed_at = ${at}::timestamptz`);
}

export interface Outcome<T> {
  status: number;
  body: T | { error: string };
}

/** Save the reply, Inbox outcome and attempt before any external effect. If
 * transport or the receipt write is interrupted, the answer is already final.
 * A pending receipt is uncertain and is never eligible for automatic replay. */
export async function deliverAnswer(db: Db, questionId: string, answer: string, actor: InboxActor, req?: Request, expectedVersion?: string): Promise<Outcome<AnswerResult>> {
  const claimedAt = await claim(db, questionId);
  if (!claimedAt) return { status: 409, body: { error: 'Answer is already sending' } };
  try {
    const [done] = await db.select({ id: mcAnswered.questionId }).from(mcAnswered).where(eq(mcAnswered.questionId, questionId));
    if (done) return { status: 200, body: { ok: true, already_answered: true } };
    const [question] = await db.select().from(mcQuestions).where(eq(mcQuestions.questionId, questionId));
    if (!question) return { status: 404, body: { error: 'Question not found' } };
    const text = `Mission Control: ${question.client}: ${question.name} — ${answer}`;
    const answeredAt = new Date();
    const payload = { client: question.client, question: question.q, answer, question_id: questionId, answered_at: answeredAt.toISOString(), text };
    let status: 'held' | 'pending' | 'failed' = outboundEnabled() ? 'pending' : 'held';
    if (status === 'pending') {
      try { assertWebhookConfigured(); } catch { status = 'failed'; }
    }
    const attempt = await db.transaction(async tx => {
      // Claiming prevents a simultaneous edit. Validate the version the person
      // actually saw under the row lock too, before saving or contacting Grok.
      const [current] = await tx.select().from(mcQuestions).where(eq(mcQuestions.questionId, questionId)).for('update');
      if (!current) throw notFound('Question not found');
      const mirror = (await questionMirrors(tx, [questionId])).get(questionId);
      if (mirror && mirror.status !== 'open') return null;
      const editedAt = await getState(tx, editKey(questionId));
      const version = questionVersion(questionId, current.client, current.name, current.q, current.opts, editedAt);
      if ((editedAt || expectedVersion) && expectedVersion !== version) {
        throw conflict('This question changed. Review it again before answering.', 'stale_question');
      }
      const [saved] = await tx.insert(mcAnswered).values({ questionId, answer, answeredAt }).onConflictDoNothing().returning();
      if (!saved) return null;
      const [row] = await tx.insert(mcAnswerAttempts).values({
        questionId, answer, client: question.client, name: question.name, text, status,
        error: status === 'failed' ? UNCONFIGURED : null,
        payload: status === 'held' ? payload : null,
        attemptNo: sql`(select coalesce(max(attempt_no), 0) + 1 from missioncontrol.answer_attempts where question_id = ${questionId})`,
      }).returning({ id: mcAnswerAttempts.id });
      if (mirror) await settleQuestion(tx, questionId, answer, actor);
      await audit(tx, req ?? null, {
        module: 'missioncontrol', action: 'inbox.answered', entity: 'inbox_item', entityId: mirror?.id,
        after: { type: 'decision', source: 'missioncontrol', attempt: row!.id },
      });
      return row!;
    });
    if (!attempt) return { status: 200, body: { ok: true, already_answered: true } };
    if (status === 'held') return { status: 200, body: { ok: true, held: true, delivery: 'held' } };
    if (status === 'failed') return { status: 200, body: { ok: true, delivery: 'not_sent' } };

    let started = false;
    let result: AttemptResult = { httpStatus: null, error: null };
    try {
      const sent = await postToWebhook(payload, {
        beforeAttempt: () => { started = true; },
        afterAttempt: async response => { result = response; },
      }, { attempts: 1 });
      // A paused environment or channel declines the request before beforeAttempt.
      const receipt = { ...result, status: !started ? 'held' : sent ? 'sent' : 'failed' };
      await db.update(mcAnswerAttempts).set({ ...receipt, payload: started ? null : payload })
        .where(eq(mcAnswerAttempts.id, attempt.id));
      const delivery = deliveryState(receipt);
      return { status: 200, body: { ok: true, delivery, ...(delivery === 'held' ? { held: true } : {}) } };
    } catch {
      // The durable pending row signals uncertainty, including loss of the
      // database connection after the receiver may already have taken the reply.
      console.error('Mission Control: response saved, delivery receipt unavailable');
      return { status: 200, body: { ok: true, delivery: 'uncertain' } };
    }
  } finally {
    await release(db, questionId, claimedAt).catch(() => console.error('Mission Control: answer claim will expire'));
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

// A sync request contains no answer and retains its original separate behavior.
// Never use this job to replay a local reply or an uncertain delivery.
export async function sendHeldSync(db: Db) {
  let sync: 'none' | 'sent' | 'failed' = 'none';
  const heldSync = await getState(db, 'sync_held_at');
  if (heldSync) {
    sync = (await postToWebhook(syncPayload(heldSync))) ? 'sent' : 'failed';
    if (sync === 'sent') await db.delete(mcState).where(eq(mcState.key, 'sync_held_at'));
  }
  return sync;
}
