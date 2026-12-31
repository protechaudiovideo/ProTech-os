// "Need a hand?" and equipment receipts. A help request is saved first and only then is anyone notified (in ProTech OS;
// Launchpad's Slack notice is gone). Private requests go to the person's manager only. Passwords and codes are refused.
// Equipment is a receipt the technician confirms, never a stock count (Inventory owns stock) and never an access code.
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { onbEquipment, onbHelpComments, onbHelpRequests, onbPeople, onbTasks, users } from '@shared/schema';
import { EQUIPMENT_TYPES, HELP_CATEGORIES } from '@shared/onboarding';
import type { Db } from '../db';
import { badRequest, forbidden, notFound } from '../lib/http';
import { assertManage, canManage, looksSecret, onbAudit, todayNY, type Actor, type OnbNotice } from './common';

export const helpSchema = z.object({
  category: z.enum(HELP_CATEGORIES),
  description: z.string().trim().min(5, 'Describe what you need (a few words at least).').max(2000),
  urgency: z.enum(['low', 'normal', 'urgent']),
  relatedTaskId: z.string().uuid().nullable().optional(),
  idempotencyKey: z.string().min(8).max(100),
});

export async function createHelpRequest(db: Db, actor: Actor, input: z.infer<typeof helpSchema>): Promise<{ id: string; duplicate: boolean; notices: OnbNotice[] }> {
  if (looksSecret(input.description)) throw badRequest('Please don\'t include passwords, codes or a client\'s security details. Describe the problem instead.');
  let relatedTaskId = input.relatedTaskId ?? null;
  if (relatedTaskId) {
    const [t] = await db.select({ u: onbTasks.userId }).from(onbTasks).where(eq(onbTasks.id, relatedTaskId));
    if (!t || t.u !== actor.userId) relatedTaskId = null;
  }
  const [me] = await db.select({ manager: onbPeople.managerId, mentor: onbPeople.mentorId }).from(onbPeople).where(eq(onbPeople.userId, actor.userId));
  const isPrivate = input.category === 'Private / accommodation';
  const owner = isPrivate ? (me?.manager ?? null) : (me?.manager ?? me?.mentor ?? null);
  const ins = await db.insert(onbHelpRequests).values({
    userId: actor.userId, category: input.category, description: input.description, urgency: input.urgency, relatedTaskId, isPrivate, ownerId: owner,
    idempotencyKey: input.idempotencyKey,
  }).onConflictDoNothing().returning({ id: onbHelpRequests.id });
  if (!ins.length) {
    const [prior] = await db.select({ id: onbHelpRequests.id }).from(onbHelpRequests).where(and(eq(onbHelpRequests.userId, actor.userId), eq(onbHelpRequests.idempotencyKey, input.idempotencyKey)));
    return { id: prior!.id, duplicate: true, notices: [] };
  }
  const id = ins[0]!.id;
  await onbAudit(db, actor, 'help.created', { type: 'help_request', id, subjectUserId: actor.userId }, { data: { category: input.category, urgency: input.urgency } });
  return { id, duplicate: false, notices: [{ userIds: [owner], title: `${actor.name} needs a hand (${input.category})`, url: `/onboarding/help/${id}`, topic: 'help', dedupeKey: `onb-help:${id}` }] };
}

/** Requests a person may see: their own; a manager sees everyone's, but someone else's private one only if theirs or an admin. */
function canSeeRequest(actor: Actor, r: typeof onbHelpRequests.$inferSelect) {
  if (r.userId === actor.userId) return true;
  if (!canManage(actor)) return r.ownerId === actor.userId && !r.isPrivate;
  return !r.isPrivate || actor.isAdmin || r.ownerId === actor.userId;
}

async function scopedRequest(db: Db, actor: Actor, id: string) {
  const [r] = await db.select().from(onbHelpRequests).where(eq(onbHelpRequests.id, id));
  if (!r || !canSeeRequest(actor, r)) throw notFound('Request not found.');
  return r;
}

export async function listHelp(db: Db, actor: Actor, scope: 'mine' | 'queue') {
  const rows = await db.select({ r: onbHelpRequests, name: users.name }).from(onbHelpRequests).innerJoin(users, eq(users.id, onbHelpRequests.userId))
    .where(scope === 'mine' ? eq(onbHelpRequests.userId, actor.userId) : sql`true`)
    .orderBy(sql`case ${onbHelpRequests.status} when 'open' then 0 when 'in_progress' then 1 else 2 end`, desc(onbHelpRequests.createdAt)).limit(200);
  return rows.filter(({ r }) => canSeeRequest(actor, r)).map(({ r, name }) => ({
    id: r.id, category: r.category, description: r.description, urgency: r.urgency, isPrivate: r.isPrivate, status: r.status, resolution: r.resolution,
    createdAt: r.createdAt.toISOString(), requester: name, mine: r.userId === actor.userId,
  }));
}

export async function helpDetail(db: Db, actor: Actor, id: string) {
  const r = await scopedRequest(db, actor, id);
  const comments = await db.select().from(onbHelpComments).where(eq(onbHelpComments.helpRequestId, id)).orderBy(onbHelpComments.createdAt);
  const [req] = await db.select({ name: users.name }).from(users).where(eq(users.id, r.userId));
  const [owner] = r.ownerId ? await db.select({ name: users.name }).from(users).where(eq(users.id, r.ownerId)) : [];
  const [task] = r.relatedTaskId ? await db.select({ title: onbTasks.title }).from(onbTasks).where(eq(onbTasks.id, r.relatedTaskId)) : [];
  return {
    id: r.id, category: r.category, description: r.description, urgency: r.urgency, isPrivate: r.isPrivate, status: r.status, resolution: r.resolution,
    createdAt: r.createdAt.toISOString(), requester: req?.name ?? '', owner: owner?.name ?? null, taskTitle: task?.title ?? null, mine: r.userId === actor.userId,
    canManage: canManage(actor) && r.userId !== actor.userId,
    comments: comments.map((c) => ({ id: c.id, author: c.authorName, body: c.body, createdAt: c.createdAt.toISOString() })),
  };
}

export async function commentHelp(db: Db, actor: Actor, id: string, body: string): Promise<OnbNotice[]> {
  const r = await scopedRequest(db, actor, id);
  if (body.trim().length < 2) throw badRequest('Write a reply.');
  if (looksSecret(body)) throw badRequest('Don\'t share passwords or codes here.');
  await db.insert(onbHelpComments).values({ helpRequestId: id, authorId: actor.userId, authorName: actor.name, body: body.trim().slice(0, 2000) });
  const to = r.userId === actor.userId ? r.ownerId : r.userId;
  return [{ userIds: [to], title: `New reply on "${r.category}"`, url: `/onboarding/help/${id}`, topic: 'help', dedupeKey: `onb-help-c:${id}:${Date.now()}` }];
}

export async function updateHelp(db: Db, actor: Actor, id: string, input: { status: 'open' | 'in_progress' | 'resolved'; resolution?: string | null }): Promise<OnbNotice[]> {
  assertManage(actor);
  const r = await scopedRequest(db, actor, id);
  if (r.userId === actor.userId) throw forbidden('Someone else resolves your own request.');
  if (input.status === 'resolved' && !input.resolution?.trim()) throw badRequest('Add a short note on how it was resolved.');
  await db.transaction(async (tx) => {
    await tx.update(onbHelpRequests).set({ status: input.status, resolution: input.resolution?.trim() || r.resolution, ownerId: r.ownerId ?? actor.userId, updatedAt: new Date() }).where(eq(onbHelpRequests.id, id));
    await onbAudit(tx, actor, 'help.updated', { type: 'help_request', id, subjectUserId: r.userId }, { data: { status: input.status } });
  });
  return input.status === 'resolved' ? [{ userIds: [r.userId], title: 'Your help request was resolved', body: input.resolution ?? undefined, url: `/onboarding/help/${id}`, topic: 'help', dedupeKey: `onb-help-resolved:${id}` }] : [];
}

// ---------------------------------------------------------------- equipment

export const equipmentSchema = z.object({
  userId: z.string().uuid(),
  itemType: z.enum(Object.keys(EQUIPMENT_TYPES) as [keyof typeof EQUIPMENT_TYPES, ...(keyof typeof EQUIPMENT_TYPES)[]]),
  description: z.string().trim().min(2, 'Describe the item.').max(200),
  reference: z.string().trim().max(100).nullable().optional(),
  condition: z.string().trim().min(2).max(60).default('good'),
  assignedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export async function issueEquipment(db: Db, actor: Actor, input: z.infer<typeof equipmentSchema>): Promise<OnbNotice[]> {
  assertManage(actor);
  if (/\b(code|passcode|combo|combination)\b\s*[:=]?\s*\d{3,}/i.test(`${input.description} ${input.reference ?? ''}`)) throw badRequest('Don\'t store access codes here. Record the item only.');
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, input.userId));
  if (!u) throw notFound('Person not found.');
  const [e] = await db.insert(onbEquipment).values({
    userId: input.userId, itemType: input.itemType, description: input.description, reference: input.reference || null, condition: input.condition,
    assignedOn: input.assignedOn ?? todayNY(), assignedByName: actor.name,
  }).returning();
  await onbAudit(db, actor, 'equipment.issued', { type: 'equipment', id: e!.id, subjectUserId: input.userId }, { data: { itemType: input.itemType, description: input.description } });
  return [{ userIds: [input.userId], title: `Please confirm you received: ${input.description}`, url: '/onboarding/equipment', topic: 'equipment', dedupeKey: `onb-equip:${e!.id}` }];
}

export async function equipmentFor(db: Db, userId: string) {
  const rows = await db.select().from(onbEquipment).where(eq(onbEquipment.userId, userId)).orderBy(desc(onbEquipment.assignedOn), desc(onbEquipment.createdAt));
  return rows.map((e) => ({ ...e, acknowledgedAt: e.acknowledgedAt?.toISOString() ?? null, createdAt: e.createdAt.toISOString() }));
}

export async function acknowledgeEquipment(db: Db, actor: Actor, id: string) {
  const [e] = await db.select().from(onbEquipment).where(eq(onbEquipment.id, id));
  if (!e || e.userId !== actor.userId) throw notFound();
  if (e.acknowledgedAt) return;
  await db.update(onbEquipment).set({ acknowledgedAt: new Date() }).where(eq(onbEquipment.id, id));
  await onbAudit(db, actor, 'equipment.acknowledged', { type: 'equipment', id, subjectUserId: actor.userId });
}

export async function updateEquipmentReturn(db: Db, actor: Actor, id: string, status: 'returned' | 'lost' | 'damaged' | 'issued', note: string) {
  assertManage(actor);
  const [e] = await db.select().from(onbEquipment).where(eq(onbEquipment.id, id));
  if (!e) throw notFound();
  if (status !== 'returned' && status !== 'issued' && !note.trim()) throw badRequest('Add a note.');
  await db.update(onbEquipment).set({ returnStatus: status, returnedOn: status === 'returned' ? todayNY() : null, notes: note.trim() || e.notes }).where(eq(onbEquipment.id, id));
  await onbAudit(db, actor, 'equipment.status', { type: 'equipment', id, subjectUserId: e.userId }, { reason: note || null, data: { status } });
}
