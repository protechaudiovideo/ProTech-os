// A person's steps as they see them, worked out on the server: what they can do now, what waits on someone else and
// why, prerequisites, overdue. And the trainee's own actions: autosave, lessons, policies, outside paperwork, practical
// submissions. Every action re-checks on the server that the step is theirs and open.
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  onbAcknowledgments, onbAppAccess, onbContentVersions, onbDocumentVersions, onbDocuments, onbPeople, onbSettings, onbSubmissions, onbTasks,
} from '@shared/schema';
import { ONB_PHASES, type OnbTaskView, type OnbWaiting } from '@shared/onboarding';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/http';
import { onbAudit, safeHttpUrl, todayNY, type Actor, type Conn, type OnbNotice } from './common';

export type TaskRow = typeof onbTasks.$inferSelect;

export function isDone(status: string) {
  return status === 'completed' || status === 'not_applicable';
}

export async function guideUrl(db: Conn) {
  const [s] = await db.select({ data: onbSettings.data }).from(onbSettings).where(eq(onbSettings.key, 'default'));
  return s?.data.guide?.url ?? null;
}

export async function taskViewsFor(db: Conn, userId: string): Promise<OnbTaskView[]> {
  const tasks = await db.select().from(onbTasks).where(and(eq(onbTasks.userId, userId), isNull(onbTasks.supersededAt))).orderBy(onbTasks.phase, onbTasks.sortOrder);
  if (!tasks.length) return [];
  const access = await db.select({ appId: onbAppAccess.appId, state: onbAppAccess.state }).from(onbAppAccess).where(eq(onbAppAccess.userId, userId));
  const accessMap = new Map(access.map((a) => [a.appId, a.state]));
  const docIds = tasks.map((t) => t.documentId).filter(Boolean) as string[];
  const docVersions = docIds.length
    ? await db.select({ documentId: onbDocumentVersions.documentId, placeholder: onbDocumentVersions.placeholder }).from(onbDocumentVersions)
      .where(and(inArray(onbDocumentVersions.documentId, docIds), eq(onbDocumentVersions.status, 'published')))
    : [];
  const docMap = new Map(docVersions.map((d) => [d.documentId, d]));
  const guide = await guideUrl(db);
  const title = (t: TaskRow) => t.itemKey === 'app-companycam' && t.title === 'Set up CompanyCam' ? 'Check Photos access' : t.title;
  const byKey = new Map(tasks.map((t) => [t.itemKey, t]));
  const today = todayNY();

  return tasks.map((t) => {
    let status = t.status;
    let waitingOn: OnbWaiting = null;
    let waitingReason: string | null = null;
    const accessState = t.appId ? (accessMap.get(t.appId) ?? null) : null;

    if (t.kind === 'app_access' && accessState) {
      // Outside-tool steps follow the access state; "I can log in" is not verification.
      if (accessState === 'verified' || accessState === 'not_required') status = 'completed';
      else if (accessState === 'user_reports_access') {
        status = 'pending_verification';
        waitingOn = 'manager';
        waitingReason = 'You said you can log in. Your manager still checks it.';
      } else if (accessState === 'requested' || accessState === 'invitation_sent') {
        status = 'in_progress';
        if (accessState === 'requested') {
          waitingOn = 'manager';
          waitingReason = t.itemKey === 'app-companycam' ? 'Waiting for your manager to check Photos access.'
            : 'Access requested. Waiting for your manager to send the invitation.';
        }
      } else if (accessState === 'blocked') {
        waitingOn = 'manager';
        waitingReason = 'Access is blocked. Your manager has been told.';
      }
    }

    const done = isDone(status);
    if (!done && !waitingOn) {
      const unmet = t.prerequisiteKeys.filter((k) => {
        const p = byKey.get(k);
        return p && !isDone(p.status);
      });
      if (unmet.length) {
        waitingOn = 'prerequisite';
        waitingReason = `Finish first: ${unmet.map((k) => title(byKey.get(k)!)).join(', ')}`;
      } else if (['lesson', 'quiz', 'scenario', 'simulation', 'practical', 'guide'].includes(t.kind) && !t.contentVersionId) {
        waitingOn = 'owner_content';
        waitingReason = 'This hasn\'t been published yet.';
      } else if (t.kind === 'guide' && !guide) {
        waitingOn = 'admin_config';
        waitingReason = 'The training guide link isn\'t set up yet. Keep going with other steps.';
      } else if (t.kind === 'acknowledgment') {
        const dv = t.documentId ? docMap.get(t.documentId) : undefined;
        if (!dv || dv.placeholder) {
          waitingOn = 'owner_content';
          waitingReason = 'The owner hasn\'t supplied this policy yet.';
        }
      } else if (t.actor === 'manager') {
        waitingOn = 'manager';
        waitingReason = 'Your manager completes this with you.';
      } else if (t.actor === 'mentor' || (t.kind === 'practical' && status === 'submitted')) {
        waitingOn = 'mentor';
        waitingReason = status === 'submitted' ? 'Sent. Waiting for your mentor to observe and sign off.' : 'Your mentor observes this and signs it off.';
      } else if (t.kind === 'external_doc' && status === 'pending_verification') {
        waitingOn = 'manager';
        waitingReason = 'Waiting for your manager to confirm it in QuickBooks.';
      }
    }

    return {
      id: t.id, itemKey: t.itemKey, phase: t.phase, kind: t.kind as OnbTaskView['kind'], title: title(t), description: t.description, required: t.required,
      status: status as OnbTaskView['status'], done, actionable: !done && waitingOn === null, waitingOn, waitingReason, dueDate: t.dueDate,
      overdue: !done && !!t.dueDate && t.dueDate < today && waitingOn === null, estimatedMinutes: t.estimatedMinutes, helperLabel: t.helperLabel,
      appId: t.appId, accessState, notApplicableReason: t.notApplicableReason, completedAt: t.completedAt?.toISOString() ?? null,
    };
  });
}

function weekAhead() {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  return todayNY(d);
}

export function summarize(views: OnbTaskView[]) {
  const required = views.filter((v) => v.required);
  const done = required.filter((v) => v.done).length;
  const phases = (Object.keys(ONB_PHASES) as (keyof typeof ONB_PHASES)[]).map((p) => {
    const vs = views.filter((v) => v.phase === p && v.required);
    return { phase: p, ...ONB_PHASES[p], total: vs.length, done: vs.filter((v) => v.done).length };
  }).filter((x) => x.total > 0);
  return {
    requiredTotal: required.length,
    requiredDone: done,
    pendingVerification: required.filter((v) => v.status === 'pending_verification' || v.status === 'submitted').length,
    percent: required.length ? Math.round((done / required.length) * 100) : 0,
    phases,
    nextId: (views.find((v) => v.actionable && v.required) ?? views.find((v) => v.actionable))?.id ?? null,
    // Work that waits on someone else, kept apart from what the person can do now. Future check-ins show within a week.
    waitingIds: views.filter((v) => !v.done && ['manager', 'mentor', 'owner_content', 'admin_config'].includes(v.waitingOn ?? '')
      && !(v.kind === 'checkin' && (!v.dueDate || v.dueDate > weekAhead()))).map((v) => v.id),
    overdue: views.filter((v) => v.overdue).length,
  };
}

/** A step that belongs to the actor; with requireActionable, also open and unblocked right now. */
export async function loadOwnTask(db: Conn, actor: Actor, taskId: string, opts: { requireActionable?: boolean } = {}) {
  const [t] = await db.select().from(onbTasks).where(eq(onbTasks.id, taskId)).limit(1);
  if (!t || t.userId !== actor.userId) throw notFound('Step not found.');
  if (opts.requireActionable) {
    if (t.supersededAt) throw conflict('This step was replaced by a newer version.');
    const v = (await taskViewsFor(db, actor.userId)).find((x) => x.id === t.id);
    if (!v) throw notFound('Step not found.');
    if (v.done) throw conflict('This step is already done.');
    if (!v.actionable && v.waitingOn !== 'mentor') throw conflict(v.waitingReason ?? 'This step isn\'t open yet.');
  }
  return t;
}

/** Autosave of non-authoritative progress (checklist ticks). A stale version from another device is refused. */
export async function saveProgress(db: Db, actor: Actor, taskId: string, data: Record<string, unknown>, expectedVersion?: number) {
  const t = await loadOwnTask(db, actor, taskId);
  if (isDone(t.status)) return { version: t.version };
  if (JSON.stringify(data).length > 20_000) throw badRequest('Too much to save.');
  const res = await db.update(onbTasks).set({
    progressData: data, status: t.status === 'not_started' ? 'in_progress' : t.status, startedAt: t.startedAt ?? new Date(),
    version: sql`${onbTasks.version} + 1`, updatedAt: new Date(),
  }).where(and(eq(onbTasks.id, t.id), expectedVersion !== undefined ? eq(onbTasks.version, expectedVersion) : sql`true`)).returning({ version: onbTasks.version });
  if (!res.length) throw conflict('This was changed on another device. Reload to carry on.', 'stale');
  return { version: res[0]!.version };
}

/** A lesson is done when every checklist item is ticked (checked on the server). */
export async function completeLesson(db: Db, actor: Actor, taskId: string) {
  const t = await loadOwnTask(db, actor, taskId, { requireActionable: true });
  if (t.kind !== 'lesson') throw badRequest('Not a lesson.');
  const [cv] = await db.select().from(onbContentVersions).where(eq(onbContentVersions.id, t.contentVersionId!));
  const required = (cv?.blocks ?? []).flatMap((b) => (b.type === 'checklist' ? b.items.map((i) => i.id) : []));
  const ticked = new Set(((t.progressData?.checked as string[] | undefined) ?? []).filter((x) => typeof x === 'string'));
  if (required.some((id) => !ticked.has(id))) throw badRequest('Tick every item in the checklist first.');
  await db.transaction(async (tx) => {
    const r = await tx.update(onbTasks).set({ status: 'completed', completedAt: new Date(), completionMethod: 'lesson_reviewed', updatedAt: new Date(), version: sql`${onbTasks.version} + 1` })
      .where(and(eq(onbTasks.id, t.id), sql`${onbTasks.status} not in ('completed','not_applicable')`)).returning({ id: onbTasks.id });
    if (r.length) await onbAudit(tx, actor, 'task.completed', { type: 'task', id: t.id, subjectUserId: actor.userId }, { data: { kind: 'lesson', contentVersionId: t.contentVersionId } });
  });
}

/** In-app acknowledgment of published policy text (not a legal e-signature). Placeholders can't be acknowledged. */
export async function acknowledgeDocument(db: Db, actor: Actor, taskId: string) {
  const t = await loadOwnTask(db, actor, taskId, { requireActionable: true });
  if (t.kind !== 'acknowledgment' || !t.documentId) throw badRequest('Not a policy step.');
  const [dv] = await db.select().from(onbDocumentVersions).where(and(eq(onbDocumentVersions.documentId, t.documentId), eq(onbDocumentVersions.status, 'published')));
  if (!dv || dv.placeholder) throw conflict('The owner hasn\'t supplied this policy yet.');
  const [doc] = await db.select().from(onbDocuments).where(eq(onbDocuments.id, t.documentId));
  if (doc?.requiresFormalSignature) throw conflict('This one needs a formal signature outside ProTech OS.');
  await db.transaction(async (tx) => {
    await tx.insert(onbAcknowledgments).values({ documentVersionId: dv.id, userId: actor.userId, method: 'in_app_acknowledgment' }).onConflictDoNothing();
    await tx.update(onbTasks).set({ status: 'completed', completedAt: new Date(), completionMethod: `acknowledged:v${dv.version}`, updatedAt: new Date() }).where(eq(onbTasks.id, t.id));
    await onbAudit(tx, actor, 'document.acknowledged', { type: 'document_version', id: dv.id, subjectUserId: actor.userId }, { data: { version: dv.version } });
  });
}

async function managerOf(db: Conn, userId: string) {
  const [p] = await db.select({ manager: onbPeople.managerId, mentor: onbPeople.mentorId }).from(onbPeople).where(eq(onbPeople.userId, userId));
  return { manager: p?.manager ?? null, mentor: p?.mentor ?? null };
}

/** Outside paperwork (QuickBooks Workforce): the trainee says it's done; a manager confirms. */
export async function reportExternalDocDone(db: Db, actor: Actor, taskId: string): Promise<OnbNotice[]> {
  const t = await loadOwnTask(db, actor, taskId, { requireActionable: true });
  if (t.kind !== 'external_doc') throw badRequest('Not an outside paperwork step.');
  await db.transaction(async (tx) => {
    await tx.update(onbTasks).set({ status: 'pending_verification', updatedAt: new Date() }).where(eq(onbTasks.id, t.id));
    await onbAudit(tx, actor, 'external_doc.self_reported', { type: 'task', id: t.id, subjectUserId: actor.userId });
  });
  const { manager } = await managerOf(db, actor.userId);
  return [{ userIds: [manager], title: `${actor.name} finished "${t.title}"`, body: 'Confirm it and the step is done.', url: `/onboarding/people/${actor.userId}`, topic: 'signoff', dedupeKey: `onb-extdoc:${t.id}` }];
}

/** Practical: the trainee sends what they did. This never completes the step; a mentor's observed pass does. */
export async function submitPractical(db: Db, actor: Actor, taskId: string, body: string, evidenceUrl: string | null, idempotencyKey: string): Promise<OnbNotice[]> {
  const t = await loadOwnTask(db, actor, taskId);
  if (t.kind !== 'practical') throw badRequest('Not a practical.');
  if (isDone(t.status)) throw conflict('Already signed off.');
  if (t.supersededAt) throw conflict('This step was replaced by a newer version.');
  if (body.trim().length < 20) throw badRequest('Describe what you did in a sentence or two.');
  if (evidenceUrl && !safeHttpUrl(evidenceUrl)) throw badRequest('The link must start with https://');
  let subId: string | null = null;
  await db.transaction(async (tx) => {
    const ins = await tx.insert(onbSubmissions).values({ taskId: t.id, userId: actor.userId, body: body.trim(), evidenceUrl: safeHttpUrl(evidenceUrl), idempotencyKey })
      .onConflictDoNothing().returning({ id: onbSubmissions.id });
    if (!ins.length) return; // a retry of the same send
    subId = ins[0]!.id;
    await tx.update(onbTasks).set({ status: 'submitted', updatedAt: new Date() }).where(eq(onbTasks.id, t.id));
    await onbAudit(tx, actor, 'practical.submitted', { type: 'submission', id: subId, subjectUserId: actor.userId });
  });
  if (!subId) return [];
  const { manager, mentor } = await managerOf(db, actor.userId);
  return [{ userIds: [mentor ?? manager], title: `${actor.name} sent "${t.title}" for sign-off`, url: `/onboarding/people/${actor.userId}`, topic: 'signoff', dedupeKey: `onb-practical-sub:${subId}` }];
}
