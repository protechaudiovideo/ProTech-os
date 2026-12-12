// Mission Control ↔ the inbox (TOD-020..TOD-023). Grok keeps pushing its full question list to Mission Control
// (unchanged routes and payloads); every pushed question is mirrored as an inbox item (type decision, dedupe key
// "missioncontrol:<question id>"), so Ben sees one list in the app and on the TV:
//  - a question Grok stops pushing is no longer needed: its open inbox item expires;
//  - a question whose inbox item is settled is never shown again, even if Grok pushes it again (never re-asked);
//  - answering in the inbox sends the answer to Grok exactly as the TV does (the handler below);
//  - answering on the TV, or Grok marking it answered in chat, settles the inbox item;
//  - the TV also shows the other open inbox items (decisions, action items), answered through the inbox; approvals
//    (purchases, change orders, client messages, payment runs) need a signed-in person and stay off the TV.
import { and, eq, inArray, not, sql } from 'drizzle-orm';
import { inboxItems, type InboxItem } from '@shared/schema';
import type { Question, QuestionGroup } from '@shared/missioncontrol/api';
import { APPROVAL_TYPES } from '@shared/inbox';
import type { Db } from '../db';
import { HttpError } from '../lib/http';
import { deliverAnswer, type StoredQuestion } from '../missioncontrol/store';
import { assertWebhookConfigured } from '../missioncontrol/webhook';
import { expireInboxItems, itemsByKeys, notifyNew, postInboxItem, registerInboxHandler, settleInboxByKey, type InboxActor } from './store';

export const MC_SOURCE = 'missioncontrol';
export const MC_HANDLER = 'missioncontrol.answer';
export const mcKey = (questionId: string) => `missioncontrol:${questionId}`;
/** The question id the TV uses for an inbox item that did not come from Grok. */
export const INBOX_QUESTION_PREFIX = 'inbox:';

registerInboxHandler(MC_HANDLER, async ({ db, item, answer }) => {
  const questionId = String(item.data.questionId ?? '');
  if (!questionId) return { ok: false, error: 'This question has no Mission Control id.' };
  assertWebhookConfigured();
  const result = await deliverAnswer(db, questionId, answer);
  if (result.status === 200) return { ok: true };
  if (result.status === 404) return { ok: false, error: 'Grok no longer has this question.' };
  if (result.status === 409) return { ok: false, error: 'This answer is already being sent. Try again in a moment.' };
  return { ok: false, error: 'Grok did not take the answer. Nothing was saved; please try again.' };
});

/** Question ids whose inbox item is settled (hidden from Grok's pushes from now on). */
export async function settledQuestionIds(db: Db, ids: string[]): Promise<Set<string>> {
  const rows = await itemsByKeys(db, ids.map(mcKey));
  return new Set(rows.filter((r) => r.status !== 'open').map((r) => String(r.data.questionId ?? r.dedupeKey.slice('missioncontrol:'.length))));
}

async function customerForClient(db: Db, client: string): Promise<string | null> {
  const rows = (await db.execute<{ id: string }>(sql`select id from core.customers
    where lower(display_name) = lower(${client}) and merged_into_id is null and removed_at is null limit 2`)).rows;
  return rows.length === 1 ? rows[0]!.id : null;
}

/** Mirrors the questions Grok just pushed (those still shown) into the inbox, and expires the ones it dropped. */
export async function syncQuestionsToInbox(db: Db, kept: StoredQuestion[], grok: InboxActor) {
  const created: InboxItem[] = [];
  const customers = new Map<string, string | null>();
  for (const q of kept) {
    if (!customers.has(q.client)) customers.set(q.client, await customerForClient(db, q.client));
    const fields = {
      title: q.name.slice(0, 300), body: q.q.slice(0, 10_000), options: q.opts.slice(0, 12).map((o) => o.slice(0, 300)),
      clientLabel: q.client.slice(0, 200), older: q.section === 'older', sortOrder: q.sort_order,
    };
    const { item, created: isNew } = await postInboxItem(db, {
      type: 'decision', dedupeKey: mcKey(q.question_id), customerId: customers.get(q.client) ?? null, ...fields,
      source: MC_SOURCE, onAnswer: MC_HANDLER, data: { questionId: q.question_id }, createdBy: grok, notify: false,
    });
    if (isNew) created.push(item);
    // Grok may reword an open question or move it to "older": the open item follows.
    else if (item.status === 'open') await db.update(inboxItems).set({ ...fields, updatedAt: new Date() }).where(eq(inboxItems.id, item.id));
  }
  const keys = kept.map((q) => mcKey(q.question_id));
  const expired = await expireInboxItems(db,
    keys.length ? and(eq(inboxItems.source, MC_SOURCE), not(inArray(inboxItems.dedupeKey, keys)))! : eq(inboxItems.source, MC_SOURCE),
    'Grok no longer asks this');
  await notifyNew(db, created);
  return { created: created.length, expired: expired.length };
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
    where i.status = 'open' and i.source <> ${MC_SOURCE} and i.type not in (${sql.join(APPROVAL_TYPES.map((t) => sql`${t}`), sql`, `)})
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
