// People (managers see everyone, mentors their mentees): who is on which path, how far along, readiness, and what waits
// on a manager or mentor (the Reviews list). Assigning a path happens here: Admin → Users has no hook for module code
// after an invite, so everyone with Onboarding access who has no path yet is listed with "Assign path".
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  onbAuditEvents, onbEnrollments, onbPeople, onbTasks, onbTemplates, rolePermissions, roles, userPermissionOverrides, users,
} from '@shared/schema';
import { TRACKS } from '@shared/onboarding';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { accessWaiting, appsForManager } from './apps';
import { assertCanSee, assertManage, canManage, onbAudit, todayNY, type Actor, type OnbNotice } from './common';
import { enrollUser } from './enrollment';
import { equipmentFor } from './help';
import { computeEligibility } from './readiness';
import { isDone, summarize, taskViewsFor } from './tasks';

/** Active users and their effective Onboarding level (override, else role, admins manage). */
async function usersWithLevel(db: Db) {
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email, roleName: roles.name, isAdmin: roles.isAdmin, roleLevel: rolePermissions.level, override: userPermissionOverrides.level })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .leftJoin(rolePermissions, and(eq(rolePermissions.roleId, roles.id), eq(rolePermissions.module, 'onboarding')))
    .leftJoin(userPermissionOverrides, and(eq(userPermissionOverrides.userId, users.id), eq(userPermissionOverrides.module, 'onboarding')))
    .where(eq(users.isActive, true))
    .orderBy(asc(users.name));
  return rows.map((r) => ({ id: r.id, name: r.name, email: r.email, roleName: r.roleName, level: r.isAdmin ? 'manage' : (r.override ?? r.roleLevel ?? 'none') }));
}

export async function listPeople(db: Db, actor: Actor) {
  const everyone = await usersWithLevel(db);
  const profiles = await db.select().from(onbPeople);
  const pMap = new Map(profiles.map((p) => [p.userId, p]));
  const enrolled = await db.select({ userId: onbEnrollments.userId, name: onbTemplates.name }).from(onbEnrollments).innerJoin(onbTemplates, eq(onbTemplates.id, onbEnrollments.templateId));
  const paths = new Map<string, string[]>();
  for (const e of enrolled) paths.set(e.userId, [...(paths.get(e.userId) ?? []), e.name]);
  const names = new Map(everyone.map((u) => [u.id, u.name]));

  const visible = everyone.filter((u) => {
    if (canManage(actor)) return true;
    const p = pMap.get(u.id);
    return !!p && (p.mentorId === actor.userId || p.managerId === actor.userId);
  });
  const out = [];
  for (const u of visible) {
    const p = pMap.get(u.id);
    const userPaths = paths.get(u.id) ?? [];
    if (!userPaths.length && u.level === 'none') continue;
    let progress = null;
    if (userPaths.length) {
      const views = await taskViewsFor(db, u.id);
      const s = summarize(views);
      const e = await computeEligibility(db, u.id, views);
      progress = { percent: s.percent, requiredDone: s.requiredDone, requiredTotal: s.requiredTotal, overdue: s.overdue, readiness: e.current };
    }
    out.push({
      userId: u.id, name: u.name, roleName: u.roleName, level: u.level, paths: userPaths, progress,
      employmentType: p?.employmentType ?? null, startDate: p?.startDate ?? null, track: p?.learningTrack ?? null,
      managerName: p?.managerId ? names.get(p.managerId) ?? null : null, mentorName: p?.mentorId ? names.get(p.mentorId) ?? null : null,
    });
  }
  return out;
}

export async function personDetail(db: Db, actor: Actor, userId: string) {
  await assertCanSee(db, actor, userId, 'training');
  const [u] = await db.select({ id: users.id, name: users.name, email: users.email, isActive: users.isActive, roleName: roles.name })
    .from(users).innerJoin(roles, eq(roles.id, users.roleId)).where(eq(users.id, userId));
  if (!u) throw notFound('Person not found.');
  const [p] = await db.select().from(onbPeople).where(eq(onbPeople.userId, userId));
  const lookup = [p?.managerId, p?.mentorId].filter((x): x is string => !!x);
  const people = lookup.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, lookup)) : [];
  const nameOf = (id: string | null | undefined) => people.find((x) => x.id === id)?.name ?? null;
  const enrolled = await db.select({ id: onbEnrollments.id, name: onbTemplates.name, assignedByName: onbEnrollments.assignedByName, createdAt: onbEnrollments.createdAt })
    .from(onbEnrollments).innerJoin(onbTemplates, eq(onbTemplates.id, onbEnrollments.templateId)).where(eq(onbEnrollments.userId, userId)).orderBy(onbEnrollments.createdAt);
  const tasks = await taskViewsFor(db, userId);
  const manage = canManage(actor);
  const history = manage
    ? await db.select().from(onbAuditEvents).where(eq(onbAuditEvents.subjectUserId, userId)).orderBy(desc(onbAuditEvents.createdAt)).limit(40)
    : [];
  return {
    user: { id: u.id, name: u.name, email: manage ? u.email : null, roleName: u.roleName, isActive: u.isActive },
    profile: p ? { employmentType: p.employmentType, jobRole: p.jobRole, learningTrack: p.learningTrack, startDate: p.startDate, managerId: p.managerId, mentorId: p.mentorId, managerName: nameOf(p.managerId), mentorName: nameOf(p.mentorId) } : null,
    paths: enrolled.map((e) => ({ id: e.id, name: e.name, assignedByName: e.assignedByName, createdAt: e.createdAt.toISOString() })),
    tasks,
    summary: summarize(tasks),
    readiness: await computeEligibility(db, userId, tasks),
    apps: manage ? await appsForManager(db, userId) : [],
    equipment: manage ? await equipmentFor(db, userId) : [],
    history: history.map((h) => ({ id: h.id, action: h.action, actorName: h.actorName, reason: h.reason, createdAt: h.createdAt.toISOString() })),
    canManage: manage && userId !== actor.userId,
    canOverride: actor.isAdmin && userId !== actor.userId,
  };
}

export const assignSchema = z.object({
  userId: z.string().uuid(),
  templateId: z.string().uuid(),
  employmentType: z.enum(['employee', 'contractor']),
  learningTrack: z.enum(Object.keys(TRACKS) as [keyof typeof TRACKS, ...(keyof typeof TRACKS)[]]),
  jobRole: z.string().trim().min(2).max(80).default('Technician'),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a start date.').nullable(),
  managerId: z.string().uuid().nullable(),
  mentorId: z.string().uuid().nullable(),
});

/** Set up (or update) the person's profile and put them on a path. */
export async function assignPath(db: Db, actor: Actor, input: z.infer<typeof assignSchema>): Promise<{ steps: number; created: boolean; notices: OnbNotice[] }> {
  assertManage(actor, 'Only people who manage onboarding assign paths.');
  const [u] = await db.select({ id: users.id, isActive: users.isActive }).from(users).where(eq(users.id, input.userId));
  if (!u || !u.isActive) throw notFound('Person not found.');
  for (const other of [input.managerId, input.mentorId]) {
    if (!other) continue;
    if (other === input.userId) throw badRequest('Someone can\'t be their own manager or mentor.');
    const [o] = await db.select({ isActive: users.isActive }).from(users).where(eq(users.id, other));
    if (!o?.isActive) throw badRequest('Pick an active teammate as manager or mentor.');
  }
  const [tpl] = await db.select({ name: onbTemplates.name }).from(onbTemplates).where(eq(onbTemplates.id, input.templateId));
  if (!tpl) throw notFound('Path not found.');
  if (input.employmentType === 'contractor' && tpl.name !== 'Contractor' && tpl.name !== 'Annual refresher') {
    throw badRequest('Contractors get the Contractor path (no employee paperwork).');
  }
  const result = await db.transaction(async (tx) => {
    await tx.insert(onbPeople).values({
      userId: input.userId, employmentType: input.employmentType, learningTrack: input.learningTrack, jobRole: input.jobRole, startDate: input.startDate,
      managerId: input.managerId, mentorId: input.mentorId,
    }).onConflictDoUpdate({
      target: onbPeople.userId,
      set: { employmentType: input.employmentType, learningTrack: input.learningTrack, jobRole: input.jobRole, startDate: input.startDate, managerId: input.managerId, mentorId: input.mentorId, updatedAt: new Date() },
    });
    const r = await enrollUser(tx, { userId: input.userId, templateId: input.templateId, assignedBy: actor });
    await onbAudit(tx, actor, r.created ? 'path.assigned' : 'profile.updated', { type: 'enrollment', id: r.enrollmentId, subjectUserId: input.userId },
      { data: { path: tpl.name, employmentType: input.employmentType, startDate: input.startDate } });
    return r;
  });
  if (!result.created) throw conflict(`They are already on the ${tpl.name} path.`, 'already_enrolled');
  return {
    steps: result.steps ?? 0, created: true,
    notices: [
      { userIds: [input.userId], title: `Your ${tpl.name} training path is ready`, body: 'Open Onboarding to see your first step.', url: '/onboarding', topic: 'training', dedupeKey: `onb-assigned:${result.enrollmentId}` },
      { userIds: [input.mentorId].filter((x) => x !== actor.userId), title: 'You\'re a mentor for a new teammate', url: `/onboarding/people/${input.userId}`, topic: 'training', dedupeKey: `onb-mentor:${result.enrollmentId}` },
    ],
  };
}

export const profileSchema = assignSchema.pick({ employmentType: true, learningTrack: true, jobRole: true, startDate: true, managerId: true, mentorId: true });

export async function updateProfile(db: Db, actor: Actor, userId: string, input: z.infer<typeof profileSchema>) {
  assertManage(actor);
  const [p] = await db.select().from(onbPeople).where(eq(onbPeople.userId, userId));
  if (!p) throw notFound('Assign a path first.');
  if (input.managerId === userId || input.mentorId === userId) throw badRequest('Someone can\'t be their own manager or mentor.');
  await db.update(onbPeople).set({ ...input, updatedAt: new Date() }).where(eq(onbPeople.userId, userId));
  await onbAudit(db, actor, 'profile.updated', { type: 'person', id: userId, subjectUserId: userId }, { data: input });
}

/** Steps a manager completes: check-ins, and confirming outside paperwork the trainee reported done. */
export async function managerCompleteTask(db: Db, actor: Actor, taskId: string, note: string | null): Promise<OnbNotice[]> {
  assertManage(actor);
  const [t] = await db.select().from(onbTasks).where(eq(onbTasks.id, taskId));
  if (!t || t.supersededAt) throw notFound('Step not found.');
  if (t.userId === actor.userId) throw forbidden('Someone else confirms your own steps.');
  if (isDone(t.status)) throw conflict('Already done.');
  const ok = (t.kind === 'checkin') || (t.kind === 'external_doc' && t.status === 'pending_verification');
  if (!ok) throw conflict(t.kind === 'external_doc' ? 'They haven\'t reported it done yet.' : 'This step is completed by the trainee.');
  await db.transaction(async (tx) => {
    await tx.update(onbTasks).set({ status: 'completed', completedAt: new Date(), completionMethod: t.kind === 'checkin' ? 'checkin_held' : 'manager_confirmed', completedByName: actor.name, updatedAt: new Date() }).where(eq(onbTasks.id, taskId));
    await onbAudit(tx, actor, t.kind === 'checkin' ? 'checkin.recorded' : 'external_doc.confirmed', { type: 'task', id: taskId, subjectUserId: t.userId }, { reason: note });
  });
  return [{ userIds: [t.userId], title: `"${t.title}" is done`, url: '/onboarding', topic: 'signoff', dedupeKey: `onb-mgr-done:${taskId}` }];
}

export async function markNotApplicable(db: Db, actor: Actor, taskId: string, reason: string) {
  assertManage(actor);
  const [t] = await db.select().from(onbTasks).where(eq(onbTasks.id, taskId));
  if (!t || t.supersededAt) throw notFound('Step not found.');
  if (t.userId === actor.userId) throw forbidden('Someone else changes your own steps.');
  if (reason.trim().length < 5) throw badRequest('Say why it doesn\'t apply.');
  if (isDone(t.status)) throw conflict('Already done.');
  await db.update(onbTasks).set({ status: 'not_applicable', notApplicableReason: reason.trim(), completedByName: actor.name, updatedAt: new Date() }).where(eq(onbTasks.id, taskId));
  await onbAudit(db, actor, 'task.not_applicable', { type: 'task', id: taskId, subjectUserId: t.userId }, { reason });
}

/** Reopen a done step (e.g. a skill to redo). Any readiness approval that needed it lapses, and stays on record. */
export async function reopenTask(db: Db, actor: Actor, taskId: string, reason: string): Promise<OnbNotice[]> {
  assertManage(actor);
  const [t] = await db.select().from(onbTasks).where(eq(onbTasks.id, taskId));
  if (!t || t.supersededAt) throw notFound('Step not found.');
  if (!isDone(t.status)) throw conflict('This step is still open.');
  if (reason.trim().length < 5) throw badRequest('Say why it is reopened.');
  if (t.kind === 'app_access') throw conflict('Change the tool\'s access state instead.');
  await db.update(onbTasks).set({ status: 'in_progress', completedAt: null, completionMethod: null, completedByName: null, notApplicableReason: null, updatedAt: new Date() }).where(eq(onbTasks.id, taskId));
  await onbAudit(db, actor, 'task.reopened', { type: 'task', id: taskId, subjectUserId: t.userId }, { reason });
  return [{ userIds: [t.userId], title: `"${t.title}" was reopened`, body: reason, url: `/onboarding/step/${taskId}`, topic: 'signoff', dedupeKey: `onb-reopen:${taskId}:${Date.now()}` }];
}

/** What waits on the actor: practicals to sign off (mentors and managers), paperwork, tool access and check-ins (managers). */
export async function reviewsQueue(db: Db, actor: Actor) {
  const mine = canManage(actor) ? null : (await db.select({ id: onbPeople.userId }).from(onbPeople).where(or(eq(onbPeople.mentorId, actor.userId), eq(onbPeople.managerId, actor.userId)))).map((r) => r.id);
  const scope = (col: typeof onbTasks.userId) => (mine === null ? sql`true` : mine.length ? inArray(col, mine) : sql`false`);
  const base = db.select({ id: onbTasks.id, kind: onbTasks.kind, title: onbTasks.title, status: onbTasks.status, dueDate: onbTasks.dueDate, userId: onbTasks.userId, person: users.name, updatedAt: onbTasks.updatedAt })
    .from(onbTasks).innerJoin(users, eq(users.id, onbTasks.userId));
  const practicals = await base.where(and(isNull(onbTasks.supersededAt), eq(users.isActive, true), eq(onbTasks.kind, 'practical'), eq(onbTasks.status, 'submitted'), scope(onbTasks.userId), sql`${onbTasks.userId} <> ${actor.userId}`)).orderBy(onbTasks.updatedAt);
  if (!canManage(actor)) return { practicals, paperwork: [], checkins: [], access: [] };
  const weekAhead = new Date(); weekAhead.setDate(weekAhead.getDate() + 7);
  const paperwork = await db.select({ id: onbTasks.id, kind: onbTasks.kind, title: onbTasks.title, status: onbTasks.status, dueDate: onbTasks.dueDate, userId: onbTasks.userId, person: users.name, updatedAt: onbTasks.updatedAt })
    .from(onbTasks).innerJoin(users, eq(users.id, onbTasks.userId))
    .where(and(isNull(onbTasks.supersededAt), eq(users.isActive, true), eq(onbTasks.kind, 'external_doc'), eq(onbTasks.status, 'pending_verification'), sql`${onbTasks.userId} <> ${actor.userId}`));
  const checkins = await db.select({ id: onbTasks.id, kind: onbTasks.kind, title: onbTasks.title, status: onbTasks.status, dueDate: onbTasks.dueDate, userId: onbTasks.userId, person: users.name, updatedAt: onbTasks.updatedAt })
    .from(onbTasks).innerJoin(users, eq(users.id, onbTasks.userId))
    .where(and(isNull(onbTasks.supersededAt), eq(users.isActive, true), eq(onbTasks.kind, 'checkin'), sql`${onbTasks.status} not in ('completed','not_applicable')`,
      sql`${onbTasks.dueDate} <= ${todayNY(weekAhead)}`, sql`${onbTasks.userId} <> ${actor.userId}`)).orderBy(onbTasks.dueDate);
  const access = (await accessWaiting(db)).filter((a) => a.userId !== actor.userId);
  return { practicals, paperwork, checkins, access };
}

export async function unassignedCount(db: Db) {
  const all = await usersWithLevel(db);
  const enrolled = new Set((await db.select({ u: onbEnrollments.userId }).from(onbEnrollments)).map((r) => r.u));
  return all.filter((u) => u.level === 'view' && !enrolled.has(u.id)).length;
}

export async function teammates(db: Db) {
  return db.select({ id: users.id, name: users.name }).from(users).where(eq(users.isActive, true)).orderBy(asc(users.name));
}
