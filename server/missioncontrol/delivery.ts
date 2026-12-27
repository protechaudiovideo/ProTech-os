import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { mcAnswered, mcAnswerAttempts, type InboxItem } from '@shared/schema';
import type { QuestionDelivery } from '@shared/missioncontrol/api';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';

export const MC_SOURCE = 'missioncontrol';
export const MC_HANDLER = 'missioncontrol.answer';
// Both APIs accept 300 characters. Keep legacy keys where the prefix fits.
export const mcKey = (id: string) => id.length <= 300 - 'missioncontrol:'.length
  ? `missioncontrol:${id}` : `missioncontrol-long:${sha256(id)}`;

export function mirrorId(item: InboxItem) {
  const id = item.data.questionId;
  if (item.source === MC_SOURCE && item.handler === MC_HANDLER && item.type === 'decision' &&
      typeof id === 'string' && id && item.dedupeKey === mcKey(id)) return id;
}

// Only a change to the decision itself requires a fresh review. mcState keeps
// the most recent material edit even if the mirror is later repaired. Including
// that instant prevents an old reply from matching after A → B → A.
const editPrefix = 'question_edited:';
export const editKey = (id: string) => editPrefix + sha256(id);
export const editKeySql = (id: SQL) => sql`${editPrefix} || encode(sha256(convert_to(${id}, 'UTF8')), 'hex')`;

export function questionVersion(id: string, client: string, title: string, body: string, options: string[], editedAt?: Date | string | null) {
  return sha256(JSON.stringify([
    id, client.trim(), title.trim(), body.trim(), options.map(option => option.trim()),
    editedAt ? new Date(editedAt).toISOString() : null,
  ]));
}

export const UNCONFIGURED = 'Answer webhook unavailable before dispatch';
type Receipt = Pick<typeof mcAnswerAttempts.$inferSelect, 'status' | 'httpStatus' | 'error'>;

// Existing rows may have been left held *after* an unsuccessful attempt. Never
// describe a failed or interrupted transmission as safely queued for delivery.
export function deliveryState({ status, httpStatus, error }: Receipt): QuestionDelivery {
  if (status === 'sent' && httpStatus && httpStatus >= 200 && httpStatus < 300) return 'acknowledged';
  if (status === 'held' && !error && !httpStatus) return 'held';
  if (error === UNCONFIGURED || (httpStatus && httpStatus >= 300 && httpStatus < 500 && ![408, 409].includes(httpStatus))) {
    return 'not_sent';
  }
  return 'uncertain';
}

/** One bounded query for an Inbox page. Do not project attempt bodies, errors,
 * URLs or approval state. A chat acknowledgement has no corresponding delivery. */
export async function inboxDeliveries(db: Db, items: InboxItem[]) {
  const ids = new Map<string, string>();
  for (const item of items) {
    const id = mirrorId(item);
    if (item.status === 'answered' && id) ids.set(id, item.id);
  }
  const result = new Map<string, QuestionDelivery>();
  if (!ids.size) return result;
  const a = mcAnswerAttempts;
  const attempts = await db.selectDistinctOn([a.questionId], {
    id: a.questionId, status: a.status, httpStatus: a.httpStatus, error: a.error,
  }).from(a).innerJoin(mcAnswered, and(eq(mcAnswered.questionId, a.questionId), eq(mcAnswered.answer, a.answer)))
    .where(inArray(a.questionId, [...ids.keys()])).orderBy(a.questionId, desc(a.id));
  for (const row of attempts) result.set(ids.get(row.id)!, deliveryState(row));
  return result;
}
