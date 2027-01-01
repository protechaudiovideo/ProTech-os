// The approvals inbox (plan 5.2, docs/features/today-inbox.md TOD-010..TOD-024).
//
// For other modules (Purchasing, change orders, payment runs, Fireflies, Mission Control):
//
//   import { postInboxItem, registerInboxHandler } from '../inbox/store';
//
//   // once, at module load: what happens when Ben answers an item that names this handler
//   registerInboxHandler('purchasing.approve', async ({ db, item, outcome, actor }) => {
//     if (outcome === 'approved') await approveOrder(db, String(item.data.orderId), actor);
//     else await declineOrder(db, String(item.data.orderId), actor);
//   });
//
//   // whenever something needs Ben: a repeat with the same dedupeKey returns the existing item (created: false)
//   await postInboxItem(db, {
//     type: 'purchase_approval', dedupeKey: `purchase:${order.id}:v${order.version}`,
//     customerId, coreProjectId, title: 'Approve the ADI order for the Smith theater ($4,210)',
//     body: '12 lines, ships to NextFab', evidenceUrl: `/purchasing/orders/${order.id}`,
//     createdBy: 'Purchasing', onAnswer: 'purchasing.approve', data: { orderId: order.id },
//   });
//
// Rules: plain language, no internal codes; the same dedupe key is stored once; a settled item (answered, approved,
// declined, paid, expired) never re-opens; approvals are settled only by a person (never a bot token); a handler that
// fails leaves the item open and the answer unsaved, so nothing half-happens.
import type { Request } from 'express';
import { and, asc, desc, eq, inArray, isNotNull, lte, ne, sql, type SQL } from 'drizzle-orm';
import { customers, inboxItems, mcState, projects, type InboxItem } from '@shared/schema';
import {
  defaultOptions, INBOX_STATUS_LABELS, INBOX_TYPE_LABELS, inboxPostInput, isApprovalType, outcomeFor,
  type InboxItemView, type InboxList, type InboxPostInput, type InboxStatus, type InboxType,
} from '@shared/inbox';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../lib/http';
import { notify } from '../platform/notifications';
import { usersWithAccess } from '../access/recipients';
import { audit } from '../core/audit';
import { editKeySql, inboxDeliveries, MC_SOURCE, mirrorId, questionVersion } from '../missioncontrol/delivery';
import { closeReview, REVIEW_SOURCE, reviewPath } from '../connect/review';
import { answerOwnerQuestion, ownerSession, OWNER_SOURCE, otherThanOwner, reservedOwnerKey, restrictedView, visibleTo } from './owner-questions';
import { requireOwnerActor } from '../purchasing/owner';

export interface InboxActor {
  /** The person (or bot token's user); null for the system or a screen. */
  id: string | null;
  label: string;
  kind: 'person' | 'bot' | 'system' | 'device';
}

export function actorFrom(p: Principal): InboxActor {
  if (p.via === 'token') return { id: p.userId, label: `${p.tokenName ?? p.name} (bot)`, kind: 'bot' };
  if (p.via === 'device') return { id: null, label: `${p.name} (screen)`, kind: 'device' };
  return { id: p.userId, label: p.name, kind: 'person' };
}

const SYSTEM: InboxActor = { id: null, label: 'ProTech OS', kind: 'system' };

// ---------- handlers ----------

export interface InboxHandlerContext {
  db: Db;
  questionVersion?: string;
  req?: Request;
  item: InboxItem;
  answer: string;
  outcome: InboxStatus;
  actor: InboxActor;
}
/** Return { ok: false, error } (or throw) to refuse: the item stays open and the answer is not saved. */
export type InboxHandler = (ctx: InboxHandlerContext) => Promise<void | { ok: boolean; error?: string; already?: boolean }>;

const handlers = new Map<string, InboxHandler>();

/** Registers what runs when Ben answers an item posted with `onAnswer: key`. */
export function registerInboxHandler(key: string, fn: InboxHandler) {
  handlers.set(key, fn);
}

export function hasInboxHandler(key: string) {
  return handlers.has(key);
}

// ---------- posting ----------

export type PostInboxInput = InboxPostInput & {
  /** Who asks: a label ("Purchasing", "Fireflies") or an actor. */
  createdBy: string | InboxActor;
  /** Mission Control's older list and push order (MC mirror only). */
  older?: boolean;
  sortOrder?: number;
  /** Tell the inbox's people right away (default true). Mission Control sends one summary per push instead. */
  notify?: boolean;
};

const FIRST_REMINDER_MS = 24 * 3600_000;

/**
 * Adds an item, or returns the existing one with the same dedupe key (`created: false`, unchanged, whatever its
 * status: settled items never re-open). New items notify everyone who answers the inbox.
 */
export async function postInboxItem(db: Db, input: PostInboxInput): Promise<{ item: InboxItem; created: boolean }> {
  const v = inboxPostInput.parse(input);
  if (v.source === REVIEW_SOURCE || v.dedupeKey.toLowerCase().startsWith(REVIEW_SOURCE + ':')) throw forbidden('Use the private recap to request a review.');
  if (v.source === OWNER_SOURCE || reservedOwnerKey(v.dedupeKey)) throw forbidden('Use the private owner question workflow.');
  if ((v.source === 'meeting-flow' || v.dedupeKey.startsWith('meeting-flow:')) && typeof input.createdBy !== 'string')
    throw forbidden('Meeting records are managed by ProTech OS.');
  if (v.onAnswer && !handlers.has(v.onAnswer)) throw badRequest(`No inbox handler named ${v.onAnswer}.`);
  const actor: InboxActor = typeof input.createdBy === 'string' ? { id: null, label: input.createdBy, kind: 'system' } : input.createdBy;
  const [created] = await db.insert(inboxItems).values({
    type: v.type,
    dedupeKey: v.dedupeKey,
    customerId: v.customerId ?? null,
    coreProjectId: v.coreProjectId ?? null,
    clientLabel: v.clientLabel ?? null,
    title: v.title,
    body: v.body || null,
    options: v.options?.length ? v.options : defaultOptions(v.type),
    evidenceUrl: v.evidenceUrl ?? null,
    source: v.source ?? (actor.kind === 'bot' ? 'bot' : actor.kind === 'person' ? 'person' : 'system'),
    handler: v.onAnswer ?? null,
    data: v.data ?? {},
    older: input.older ?? false,
    sortOrder: input.sortOrder ?? 0,
    createdById: actor.id,
    createdByKind: actor.kind === 'device' ? 'person' : actor.kind,
    createdByLabel: actor.label,
    remindAt: new Date(Date.now() + FIRST_REMINDER_MS),
  }).onConflictDoNothing({ target: inboxItems.dedupeKey }).returning();
  if (created) {
    if (input.notify !== false) await notifyNew(db, [created]);
    return { item: created, created: true };
  }
  const [existing] = await db.select().from(inboxItems).where(eq(inboxItems.dedupeKey, v.dedupeKey));
  return { item: existing!, created: false };
}

/** The people who answer the inbox (Mission Control edit: Ben and other admins by default). */
export const inboxPeople = (db: Db) => usersWithAccess(db, 'missioncontrol', 'edit');

export async function notifyNew(db: Db, items: InboxItem[]) {
  items = items.filter(item => item.source !== OWNER_SOURCE && item.source !== REVIEW_SOURCE);
  if (!items.length) return;
  const people = await inboxPeople(db);
  if (!people.length) return;
  if (items.length === 1) {
    const it = items[0]!;
    await notify(db, {
      userIds: people, module: 'missioncontrol', kind: 'inbox_item', category: 'inbox',
      title: `${INBOX_TYPE_LABELS[it.type as InboxType] ?? 'Decision'}: ${it.title}`.slice(0, 300),
      body: it.body?.slice(0, 300) ?? undefined, url: `/inbox?item=${it.id}`, dedupeKey: `inbox:${it.id}`,
    });
    return;
  }
  await notify(db, {
    userIds: people, module: 'missioncontrol', kind: 'inbox_items', category: 'inbox',
    title: `${items.length} new questions in your inbox`, body: items.slice(0, 3).map((i) => i.title).join(' · ').slice(0, 300),
    url: '/inbox', dedupeKey: `inbox-batch:${items.map((i) => i.id).sort()[0]}:${items.length}`,
  });
}

// ---------- answering ----------

export interface AnswerResult {
  item: InboxItem;
  /** True when the item was already settled (nothing changed). */
  already: boolean;
}

/**
 * Settles an open item with Ben's answer. Runs the item's handler first (purchase approval → approve the order,
 * Mission Control → send the answer to Grok); if it fails the item stays open. A settled item is returned as is.
 */
export async function answerInboxItem(
  db: Db, id: string, input: { answer?: string; outcome?: string | null; questionVersion?: string }, actor: InboxActor, opts: { ownerInbox?: boolean; runHandler?: boolean; req?: Request; viaTool?: boolean } = {},
): Promise<AnswerResult> {
  const [item] = await db.select().from(inboxItems).where(eq(inboxItems.id, id));
  if (!item) throw notFound('That inbox item does not exist.');
  if (item.source === REVIEW_SOURCE) {
    if (!opts.ownerInbox || opts.viaTool || actor.kind !== 'person' || actor.id !== opts.req?.principal?.userId) throw notFound();
    return closeReview(db, id, await ownerSession(db, opts.req?.principal), input);
  }
  if (item.source === OWNER_SOURCE) {
    if (!opts.ownerInbox || actor.kind !== 'person' || actor.id !== opts.req?.principal?.userId) {
      throw notFound('That inbox item does not exist.');
    }
    return answerOwnerQuestion(db, id, input, opts.req);
  }
  if (item.status !== 'open') return { item, already: true };
  if (item.source === 'meeting-flow' && (actor.kind !== 'person' || input.answer !== 'Reviewed' || !opts.req?.principal?.isAdmin))
    throw forbidden('Review the meeting in ProTech OS as an administrator.');
  if (item.type === 'purchase_approval' || item.handler === 'purchasing.approve') {
    if (opts.viaTool || opts.runHandler === false)
      throw forbidden('The company owner must decide this purchase in ProTech OS.');
    await requireOwnerActor(db, { kind: actor.kind, userId: actor.id });
  }
  if (item.handler === 'proposals.estimate-review' && (opts.viaTool || opts.runHandler === false))
    throw forbidden('A proposal manager must answer the estimate review in ProTech OS.');
  if (isApprovalType(item.type) && actor.kind !== 'person') {
    throw forbidden(actor.kind === 'device' ? 'Open ProTech OS to answer approvals.' : 'Approvals are answered by a person, not a bot.');
  }
  const answer = (input.answer ?? '').trim();
  const status = outcomeFor(item.type, answer, input.outcome ?? null);
  if (!status) throw badRequest(item.type === 'payment_run' ? 'Choose Approve, Decline or Paid.' : 'Choose Approve or Decline.');
  if (status === 'answered' && !answer) throw badRequest('Type or pick an answer.');
  const finalAnswer = answer || (status === 'approved' ? 'Approve' : status === 'declined' ? 'Decline' : status === 'paid' ? 'Paid' : answer);

  if (item.handler && opts.runHandler !== false) {
    const fn = handlers.get(item.handler);
    if (!fn) throw conflict('This item cannot be answered yet: the part of ProTech OS that acts on it is not available.', 'no_handler');
    let result: Awaited<ReturnType<InboxHandler>>;
    try {
      result = await fn({ db, item, answer: finalAnswer, outcome: status, actor, req: opts.req, questionVersion: input.questionVersion });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (mirrorId(item)) console.error('Mission Control: answer save failed');
      else console.error('Inbox handler failed', item.handler, err instanceof Error ? err.message : err);
      throw new HttpError(502, 'Could not finish this answer. Nothing was saved; please try again.', 'handler_failed');
    }
    if (result && result.ok === false) throw new HttpError(502, result.error ?? 'Could not finish this answer. Nothing was saved; please try again.', 'handler_failed');
    // A genuine Mission Control reply commits both copies and its audit before
    // attempting transport. Never overwrite that saved answer on a late retry.
    if (mirrorId(item) && result?.ok) {
      const [saved] = await db.select().from(inboxItems).where(eq(inboxItems.id, id));
      if (!saved || saved.status === 'open') throw conflict('Check the original Mission Control answer before trying again.');
      return { item: saved, already: !!result.already };
    }
  }

  const [settled] = await db.update(inboxItems)
    .set({ status, answer: finalAnswer, answeredById: actor.id, answeredByLabel: actor.label, answeredAt: new Date(), remindAt: null, updatedAt: new Date() })
    .where(and(eq(inboxItems.id, id), eq(inboxItems.status, 'open')))
    .returning();
  if (!settled) {
    const [now] = await db.select().from(inboxItems).where(eq(inboxItems.id, id));
    return { item: now!, already: true };
  }
  await audit(db, opts.req ?? null, {
    module: 'missioncontrol', action: `inbox.${status}`, entity: 'inbox_item', entityId: id,
    after: { type: item.type, title: item.title, answer: finalAnswer, by: actor.label },
  });
  return { item: settled, already: false };
}

/** Settles the item with this dedupe key without running its handler (the answer already happened elsewhere). */
export async function settleInboxByKey(db: Db, dedupeKey: string, answer: string, actor: InboxActor = SYSTEM, status: InboxStatus = 'answered') {
  const [row] = await db.update(inboxItems)
    .set({ status, answer, answeredById: actor.id, answeredByLabel: actor.label, answeredAt: new Date(), remindAt: null, updatedAt: new Date() })
    .where(and(otherThanOwner(), eq(inboxItems.dedupeKey, dedupeKey), eq(inboxItems.status, 'open')))
    .returning();
  return row ?? null;
}

/** Marks open items as no longer needed (e.g. Grok withdrew the question). */
export async function expireInboxItems(db: Db, where: SQL, note: string) {
  return db.update(inboxItems)
    .set({ status: 'expired', answer: note, answeredByLabel: 'ProTech OS', answeredAt: new Date(), remindAt: null, updatedAt: new Date() })
    .where(and(otherThanOwner(), eq(inboxItems.status, 'open'), where))
    .returning({ id: inboxItems.id });
}

// ---------- reading ----------

type Row = InboxItem & { customerName: string | null; jobName: string | null; editedAt?: Date | null; delivery?: InboxItemView['delivery'] };

export function toView(r: Row): InboxItemView {
  const type = r.type as InboxType;
  const status = r.status as InboxStatus;
  const id = status === 'open' && mirrorId(r);
  return {
    id: r.id,
    type,
    typeLabel: INBOX_TYPE_LABELS[type] ?? 'Decision',
    status,
    statusLabel: INBOX_STATUS_LABELS[status] ?? status,
    title: r.title,
    body: r.body,
    options: r.options ?? [],
    evidenceUrl: r.evidenceUrl,
    customer: r.customerId && r.customerName ? { id: r.customerId, name: r.customerName } : null,
    job: r.coreProjectId && r.jobName ? { id: r.coreProjectId, name: r.jobName } : null,
    group: r.customerName ?? r.clientLabel ?? 'General',
    source: r.source,
    older: r.older,
    createdBy: r.createdByLabel,
    createdByKind: r.createdByKind,
    createdAt: r.createdAt.toISOString(),
    answer: r.answer,
    ...(r.source === OWNER_SOURCE ? restrictedView(r) : {}),
    ...(id ? { questionVersion: questionVersion(id, r.clientLabel ?? '', r.title, r.body ?? '', r.options, r.editedAt) } : {}),
    ...(r.delivery ? { delivery: r.delivery } : {}),
    answeredBy: r.answeredByLabel,
    answeredAt: r.answeredAt?.toISOString() ?? null,
    needsPerson: isApprovalType(type) || r.source === 'meeting-flow',
    ...(r.source === 'meeting-flow' && r.createdByKind === 'system' && typeof r.data.meetingId === 'string' ? {
      meeting: {
        lane: status === 'open' ? 'decision' as const : r.data.lane === 'waiting' ? 'waiting' as const : 'activity' as const,
        meetingId: r.data.meetingId,
        actions: Array.isArray(r.data.actions) ? r.data.actions.filter((x): x is string => typeof x === 'string') : [],
        review: Array.isArray(r.data.review) ? r.data.review.filter((x): x is string => typeof x === 'string') : undefined,
        path: typeof r.data.path === 'string' ? r.data.path : undefined,
      },
    } : {}),
  };
}

async function rows(db: Db, where: SQL | undefined, order: SQL[], limit: number, ownerId?: string): Promise<Row[]> {
  const result = await db
    .select({ item: inboxItems, privatePath: reviewPath(ownerId), customerName: customers.displayName, jobName: projects.name, editedAt: mcState.at })
    .from(inboxItems)
    .leftJoin(customers, eq(customers.id, inboxItems.customerId))
    .leftJoin(projects, eq(projects.id, inboxItems.coreProjectId))
    // Fetch wording and its revision in one snapshot, including concurrent feed edits.
    .leftJoin(mcState, and(eq(inboxItems.source, MC_SOURCE), eq(mcState.key, editKeySql(sql`${inboxItems.data}->>'questionId'`))))
    .where(where)
    .orderBy(...order)
    .limit(limit);
  const receipts = await inboxDeliveries(db, result.map(r => r.item));
  return result.map(r => ({ ...r.item, evidenceUrl: r.privatePath ?? r.item.evidenceUrl, customerName: r.customerName, jobName: r.jobName, editedAt: r.editedAt, delivery: receipts.get(r.item.id) }));
}

export interface ListOptions {
  /** Determined by the signed-in session. Never accepted from query input. */
  includeOwner?: string;
  lane?: 'waiting' | 'activity' | 'decision';
  status?: 'open' | 'settled' | 'all';
  type?: string;
  customerId?: string;
  coreProjectId?: string;
  limit?: number;
}

/** Open items oldest first (current before older), grouped by client; settled ones newest answer first. */
export async function listInbox(db: Db, opts: ListOptions = {}): Promise<InboxList> {
  const status = opts.lane ? (opts.lane === 'decision' ? 'open' : 'settled') : opts.status ?? 'open';
  const conds: SQL[] = [visibleTo(opts.includeOwner)!];
  if (status === 'open') conds.push(eq(inboxItems.status, 'open'));
  if (status === 'settled') conds.push(ne(inboxItems.status, 'open'));
  const waiting = sql`(${inboxItems.source} = 'meeting-flow' and coalesce(${inboxItems.data}->>'lane','') = 'waiting')`;
  if (opts.lane === 'waiting') conds.push(waiting);
  if (opts.lane === 'activity') conds.push(sql`not ${waiting} and ${inboxItems.answeredByLabel} is distinct from 'Meeting consolidation'`);
  if (opts.type) conds.push(eq(inboxItems.type, opts.type));
  if (opts.customerId) conds.push(eq(inboxItems.customerId, opts.customerId));
  if (opts.coreProjectId) conds.push(eq(inboxItems.coreProjectId, opts.coreProjectId));
  const order = status === 'open'
    ? [asc(inboxItems.older), asc(inboxItems.sortOrder), asc(inboxItems.createdAt)]
    : [sql`${inboxItems.answeredAt} desc nulls last`, desc(inboxItems.createdAt)];
  const items = (await rows(db, conds.length ? and(...conds) : undefined, order, Math.min(opts.limit ?? 200, 500), opts.includeOwner)).map(toView);
  const groups: InboxList['groups'] = [];
  for (const it of items) {
    let g = groups.find((x) => x.group === it.group);
    if (!g) groups.push((g = { group: it.group, items: [] }));
    g.items.push(it);
  }
  return { items, groups, open: await openCount(db, undefined, opts.includeOwner) };
}

export async function getInboxItem(db: Db, id: string, includeOwner?: string): Promise<InboxItemView | null> {
  const [r] = await rows(db, and(eq(inboxItems.id, id), visibleTo(includeOwner)), [asc(inboxItems.createdAt)], 1, includeOwner);
  return r ? toView(r) : null;
}

export async function openCount(db: Db, type?: string, includeOwner?: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(inboxItems)
    .where(and(eq(inboxItems.status, 'open'), type ? eq(inboxItems.type, type) : undefined,
      visibleTo(includeOwner)));
  return r?.n ?? 0;
}

// ---------- reminders (TOD-016) ----------

/** One reminder schedule for Ben instead of repeated bot pings: after 1 day, after 3 days, then weekly. */
export function nextReminder(sent: number, from = new Date()): Date {
  return new Date(from.getTime() + (sent === 0 ? 2 : 7) * 864e5);
}

/** Sends one summary notification for the items whose reminder is due, and moves each item's next reminder. */
export async function sendInboxReminders(db: Db, now = new Date()): Promise<{ due: number; notified: number }> {
  const due = await db.select().from(inboxItems)
    .where(and(otherThanOwner(), eq(inboxItems.status, 'open'), isNotNull(inboxItems.remindAt), lte(inboxItems.remindAt, now)))
    .orderBy(asc(inboxItems.createdAt)).limit(500);
  if (!due.length) return { due: 0, notified: 0 };
  const people = await inboxPeople(db);
  const total = await openCount(db);
  const notified = people.length ? await notify(db, {
    userIds: people, module: 'missioncontrol', kind: 'inbox_reminder', category: 'inbox',
    title: `${total} decision${total === 1 ? ' is' : 's are'} waiting for you`,
    body: due.slice(0, 3).map((i) => i.title).join(' · ').slice(0, 300),
    url: '/inbox', dedupeKey: `inbox-reminder:${now.toISOString().slice(0, 13)}`,
  }) : 0;
  for (const it of due) {
    await db.update(inboxItems).set({ remindAt: nextReminder(it.remindersSent, now), remindersSent: it.remindersSent + 1 }).where(eq(inboxItems.id, it.id));
  }
  return { due: due.length, notified };
}

/** Items with these ids (for the Mission Control bridge). */
export async function itemsByKeys(db: Db, keys: string[]) {
  if (!keys.length) return [];
  return db.select().from(inboxItems).where(and(otherThanOwner(), inArray(inboxItems.dedupeKey, keys)));
}
