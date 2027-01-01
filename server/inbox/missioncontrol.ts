// Mission Control ↔ the inbox (TOD-020..TOD-023). Each pushed question is mirrored as an inbox item (dedupe key
// "missioncontrol:<question id>"), so Ben sees one list in the app and on the TV:
//  - a missing question stays open. Only an explicit answer can settle it.
//  - a question whose inbox item is settled is never shown again, even if Grok pushes it again (never re-asked);
//  - answering in the inbox sends the answer to Grok exactly as the TV does (the handler below);
//  - answering on the TV, or Grok marking it answered in chat, settles the inbox item;
//  - the TV also shows the other open inbox items (decisions, action items), answered through the inbox; approvals
//    (purchases, change orders, client messages, payment runs) need a signed-in person and stay off the TV.
import { REVIEW_SOURCE } from '../connect/review';
import { OWNER_SOURCE } from './owner-questions';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { inboxItems, type InboxItem } from '@shared/schema';
import type { Question, QuestionGroup } from '@shared/missioncontrol/api';
import { APPROVAL_TYPES } from '@shared/inbox';
import type { Db } from '../db';
import { conflict, HttpError } from '../lib/http';
import { MC_SOURCE, MC_HANDLER, mcKey, mirrorId } from '../missioncontrol/delivery';
import { deliverAnswer, type StoredQuestion } from '../missioncontrol/store';
import { postInboxItem, registerInboxHandler, settleInboxByKey, type InboxActor } from './store';

export { MC_SOURCE, MC_HANDLER, mcKey };
/** The question id the TV uses for an inbox item that did not come from Grok. */
export const INBOX_QUESTION_PREFIX = 'inbox:';

registerInboxHandler(MC_HANDLER, async ({ db, item, answer, actor, req, questionVersion }) => {
  const questionId = mirrorId(item);
  if (!questionId) return { ok: false, error: 'This item does not match the Mission Control question.' };
  const result = await deliverAnswer(db, questionId, answer, actor, req, questionVersion);
  if (result.status === 200 && 'ok' in result.body) return { ok: true, already: !!result.body.already_answered };
  if (result.status === 404) return { ok: false, error: 'This question is unavailable.' };
  if (result.status === 409) throw conflict('An answer is already being saved. Refresh the question.');
  return { ok: false, error: 'Could not save this answer.' };
});

/** Read after acquiring the question lock. Never overwrite an unrelated Inbox item on a key collision. */
export async function questionMirrors(db: Db, ids: string[]) {
  const mirrors = new Map<string, InboxItem>();
  if (!ids.length) return mirrors;
  const rows = await db.select().from(inboxItems).where(inArray(inboxItems.dedupeKey, ids.map(mcKey))).for('update');
  for (const item of rows) {
    const id = mirrorId(item);
    if (!id) {
      throw conflict('This question ID conflicts with an unrelated Inbox item.', 'question_identity');
    }
    mirrors.set(id, item);
  }
  return mirrors;
}

async function customerForClient(db: Db, client: string): Promise<string | null> {
  const rows = (await db.execute<{ id: string }>(sql`select id from core.customers
    where lower(display_name) = lower(${client}) and merged_into_id is null and removed_at is null limit 2`)).rows;
  return rows.length === 1 ? rows[0]!.id : null;
}

/** Part of the same transaction as the push. Notify only after it commits. */
export async function syncQuestionsToInbox(db: Db, changed: StoredQuestion[], mirrors: Map<string, InboxItem>, grok: InboxActor) {
  const created: InboxItem[] = [];
  const customers = new Map<string, string | null>();
  for (const q of changed) {
    const fields = {
      title: q.name.trim(), body: q.q.trim(), options: q.opts.map(o => o.trim()),
      clientLabel: q.client.trim(), older: q.section === 'older', sortOrder: q.sort_order,
    };
    const existing = mirrors.get(q.question_id);
    if (existing) {
      await db.update(inboxItems).set({ ...fields, updatedAt: new Date() })
        .where(and(eq(inboxItems.id, existing.id), eq(inboxItems.status, 'open')));
      continue;
    }
    if (!customers.has(q.client)) customers.set(q.client, await customerForClient(db, q.client));
    const { item, created: isNew } = await postInboxItem(db, {
      type: 'decision', dedupeKey: mcKey(q.question_id), customerId: customers.get(q.client) ?? null, ...fields,
      source: MC_SOURCE, onAnswer: MC_HANDLER, data: { questionId: q.question_id }, createdBy: grok, notify: false,
    });
    if (!isNew) throw conflict('This Inbox item changed during the push. Retry the same update.', 'question_conflict');
    created.push(item);
  }
  return created;
}

/** The TV / Mission Control answered (or Grok marked it answered in chat): settle the mirrored item. */
export async function settleQuestion(db: Db, questionId: string, answer: string, actor: InboxActor) {
  return settleInboxByKey(db, mcKey(questionId), answer, actor);
}

/** Open inbox items that did not come from Grok, shaped as Mission Control questions for the TV list. */
export async function inboxQuestionsForTv(db: Db): Promise<{ open: QuestionGroup[]; older: Question[] }> {
  const rows = await db.execute<{ id: string; title: string; body: string | null; options: string[]; type: string; group: string; older: boolean }>(sql`
    select i.id, i.title, i.body, i.options, i.type, i.older, coalesce(c.display_name, i.client_label, 'General') as "group"
    from core.inbox_items i left join core.customers c on c.id = i.customer_id
    where i.status = 'open' and i.source <> ${MC_SOURCE} and i.source <> ${OWNER_SOURCE} and i.source <> ${REVIEW_SOURCE} and i.type not in (${sql.join(APPROVAL_TYPES.map((t) => sql`${t}`), sql`, `)})
    order by i.older, i.sort_order, i.created_at limit 200`);
  const open: QuestionGroup[] = [];
  const older: Question[] = [];
  for (const r of rows.rows) {
    const q: Question = {
      question_id: `${INBOX_QUESTION_PREFIX}${r.id}`, client: r.group, name: r.title, q: r.body || r.title,
      opts: r.options?.length ? r.options : ['Done'], last_attempt: null,
    };
    if (r.older) older.push(q);
    else {
      let g = open.find((x) => x.client === q.client);
      if (!g) open.push((g = { client: q.client, qs: [] }));
      g.qs.push(q);
    }
  }
  return { open, older };
}

export function isInboxQuestionId(id: string) {
  return id.startsWith(INBOX_QUESTION_PREFIX);
}

export function inboxIdFromQuestionId(id: string): string {
  const v = id.slice(INBOX_QUESTION_PREFIX.length);
  if (!/^[0-9a-f-]{36}$/i.test(v)) throw new HttpError(404, 'Question not found');
  return v;
}
