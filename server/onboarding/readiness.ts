// Readiness (Launchpad decision 10) and practical sign-offs. Finishing the lessons is not readiness:
//  - supervised field work: every required step in phases A–D done (outside-tool access verified, not just "I can
//    log in"; a step waiting for verification does not count)
//  - independent tasks: every required step (with the observed practicals) plus an active supervised approval.
// An approval records its scope and restrictions; if a step is reopened later the approval lapses but stays on
// record. Only an admin overrides, with a specific reason, and it is audited. Nobody approves or assesses themself.
import { and, desc, eq } from 'drizzle-orm';
import { onbContentVersions, onbPracticalAssessments, onbReadinessDecisions, onbSubmissions, onbTasks } from '@shared/schema';
import type { OnbBlocker, OnbEligibility, OnbTaskView } from '@shared/onboarding';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { assertCanSee, assertManage, canMentor, onbAudit, type Actor, type Conn, type OnbNotice } from './common';
import { isDone, taskViewsFor } from './tasks';
import { photoGuidance } from './photo-guidance';

const blockerFor = (v: OnbTaskView): OnbBlocker => {
  const pending = v.status === 'pending_verification' || v.status === 'submitted';
  return { label: pending ? `${v.title} (waiting for sign-off)` : v.title, kind: pending ? 'pending' : v.kind === 'app_access' ? 'access' : 'task' };
};

export async function computeEligibility(db: Conn, userId: string, views?: OnbTaskView[]): Promise<OnbEligibility> {
  const all = views ?? await taskViewsFor(db, userId);
  const required = all.filter((v) => v.required);
  const learning = required.filter((v) => ['lesson', 'quiz', 'scenario', 'simulation', 'guide', 'acknowledgment'].includes(v.kind));
  const contentComplete = learning.length > 0 && learning.every((v) => v.done);
  const supervisedBlockers = required.filter((v) => ['A', 'B', 'C', 'D'].includes(v.phase) && v.kind !== 'checkin' && !v.done).map(blockerFor);
  const independentBlockers = required.filter((v) => v.kind !== 'checkin' && !v.done).map(blockerFor);
  const decisions = await db.select().from(onbReadinessDecisions)
    .where(and(eq(onbReadinessDecisions.userId, userId), eq(onbReadinessDecisions.status, 'active'))).orderBy(desc(onbReadinessDecisions.decidedAt));
  if (!decisions.some((d) => d.level === 'supervised_field_work' || d.level === 'independent_tasks')) {
    independentBlockers.push({ label: 'Approval for supervised field work', kind: 'decision' });
  }
  const supervisedEligible = all.length > 0 && supervisedBlockers.length === 0;
  const independentEligible = all.length > 0 && independentBlockers.length === 0;
  const valid = (level: 'supervised_field_work' | 'independent_tasks') =>
    decisions.some((d) => d.level === level && (d.isOverride || (level === 'supervised_field_work' ? supervisedEligible : independentEligible)));
  let current: OnbEligibility['current'] = contentComplete ? 'content_complete' : 'not_ready';
  if (valid('supervised_field_work')) current = 'supervised_field_work';
  if (valid('independent_tasks')) current = 'independent_tasks';
  if (decisions.length > 0 && current !== 'supervised_field_work' && current !== 'independent_tasks') current = 'approval_lapsed';
  return {
    contentComplete, supervisedEligible, independentEligible, supervisedBlockers, independentBlockers, current,
    decisions: decisions.map((d) => ({
      id: d.id, level: d.level, scope: d.scope, restrictions: d.restrictions, isOverride: d.isOverride, overrideReason: d.overrideReason,
      decidedByName: d.decidedByName, decidedAt: d.decidedAt.toISOString(),
    })),
  };
}

export async function approveReadiness(
  db: Db, actor: Actor, userId: string,
  input: { level: 'supervised_field_work' | 'independent_tasks'; scope: string; restrictions?: string | null; override?: boolean; overrideReason?: string | null },
): Promise<OnbNotice[]> {
  assertManage(actor, 'Only people who manage onboarding approve readiness.');
  if (userId === actor.userId) throw forbidden('You can\'t approve your own readiness.');
  if (input.scope.trim().length < 10) throw badRequest('Describe what they may do (the approved scope).');
  const elig = await computeEligibility(db, userId);
  const eligible = input.level === 'supervised_field_work' ? elig.supervisedEligible : elig.independentEligible;
  if (!eligible) {
    if (!input.override) throw conflict(`Not ready yet: ${(input.level === 'supervised_field_work' ? elig.supervisedBlockers : elig.independentBlockers).map((b) => b.label).join('; ')}`, 'not_eligible');
    if (!actor.isAdmin) throw forbidden('Only an admin can approve before every requirement is met.');
    if (!input.overrideReason || input.overrideReason.trim().length < 15) throw badRequest('An override needs a specific reason.');
  }
  let decisionId = '';
  await db.transaction(async (tx) => {
    const [d] = await tx.insert(onbReadinessDecisions).values({
      userId, level: input.level, scope: input.scope.trim(), restrictions: input.restrictions?.trim() || null, isOverride: !eligible,
      overrideReason: !eligible ? input.overrideReason!.trim() : null,
      eligibilitySnapshot: { supervisedBlockers: elig.supervisedBlockers, independentBlockers: elig.independentBlockers, contentComplete: elig.contentComplete },
      decidedById: actor.userId, decidedByName: actor.name,
    }).returning();
    decisionId = d!.id;
    await onbAudit(tx, actor, eligible ? 'readiness.approved' : 'readiness.override_approved', { type: 'readiness_decision', id: d!.id, subjectUserId: userId },
      { reason: input.overrideReason ?? null, data: { level: input.level, scope: input.scope } });
  });
  return [{
    userIds: [userId], title: input.level === 'supervised_field_work' ? 'You\'re approved for supervised field work' : 'You\'re cleared for independent work',
    body: `Scope: ${input.scope}${input.restrictions ? `\nRestrictions: ${input.restrictions}` : ''}`, url: '/onboarding', topic: 'readiness', dedupeKey: `onb-readiness:${decisionId}`,
  }];
}

export async function revokeReadiness(db: Db, actor: Actor, decisionId: string, reason: string) {
  assertManage(actor);
  const [d] = await db.select().from(onbReadinessDecisions).where(eq(onbReadinessDecisions.id, decisionId));
  if (!d) throw notFound();
  if (d.status !== 'active') throw conflict('Already withdrawn.');
  if (!reason.trim()) throw badRequest('Say why.');
  await db.transaction(async (tx) => {
    await tx.update(onbReadinessDecisions).set({ status: 'revoked', revokedAt: new Date(), revokedReason: reason.trim() }).where(eq(onbReadinessDecisions.id, decisionId));
    await onbAudit(tx, actor, 'readiness.revoked', { type: 'readiness_decision', id: decisionId, subjectUserId: d.userId }, { reason });
  });
}

// ---------------------------------------------------------------- practicals

export async function practicalContext(db: Conn, actor: Actor, taskId: string) {
  const [t] = await db.select().from(onbTasks).where(eq(onbTasks.id, taskId));
  if (!t || t.kind !== 'practical') throw notFound();
  if (t.userId === actor.userId) throw forbidden('You can\'t sign off your own practical.');
  if (!canMentor(actor)) throw forbidden('Only a mentor or a manager signs off practicals.');
  await assertCanSee(db, actor, t.userId, 'training');
  const [cv] = t.contentVersionId ? await db.select().from(onbContentVersions).where(eq(onbContentVersions.id, t.contentVersionId)) : [];
  const subs = await db.select().from(onbSubmissions).where(eq(onbSubmissions.taskId, t.id)).orderBy(desc(onbSubmissions.createdAt));
  const history = await db.select().from(onbPracticalAssessments).where(eq(onbPracticalAssessments.taskId, t.id)).orderBy(desc(onbPracticalAssessments.createdAt));
  return { task: t, content: cv && !isDone(t.status) ? photoGuidance(cv) : cv ?? null, submissions: subs, history };
}

/**
 * Record an observed practical. Only an observed pass with every critical rubric item met completes the step; a
 * self-attestation is kept as evidence only. The database also refuses an assessor who is the trainee.
 */
export async function recordPractical(
  db: Db, actor: Actor, taskId: string,
  input: { method: 'observed' | 'self_attestation'; result: 'pass' | 'needs_work' | 'fail'; rubric: Record<string, 'met' | 'not_met' | 'na'>; comments: string; evidenceUrl?: string | null; assessedOn: string },
): Promise<OnbNotice[]> {
  const ctx = await practicalContext(db, actor, taskId);
  if (!ctx.content) throw conflict('This practical\'s rubric isn\'t published.');
  if (ctx.task.supersededAt) throw conflict('This step was replaced by a newer version.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.assessedOn)) throw badRequest('Pick the date you observed it.');
  for (const r of ctx.content.rubric) if (!input.rubric[r.id]) throw badRequest(`Rate every rubric item ("${r.text}").`);
  const criticalMissed = ctx.content.rubric.some((r) => r.critical && input.rubric[r.id] !== 'met');
  if (input.result === 'pass' && criticalMissed) throw badRequest('A pass needs every critical item met.');
  if (input.result !== 'pass' && input.comments.trim().length < 10) throw badRequest('Add feedback so they know what to practise.');
  const completes = input.method === 'observed' && input.result === 'pass';
  let assessmentId = '';
  await db.transaction(async (tx) => {
    const [a] = await tx.insert(onbPracticalAssessments).values({
      taskId, traineeId: ctx.task.userId, assessorId: actor.userId, assessorName: actor.name, contentVersionId: ctx.content!.id, method: input.method,
      result: input.result, rubricResults: input.rubric, comments: input.comments.trim() || null, evidenceUrl: input.evidenceUrl ?? null, assessedOn: input.assessedOn,
    }).returning();
    assessmentId = a!.id;
    await tx.update(onbTasks).set(completes
      ? { status: 'completed', completedAt: new Date(), completionMethod: 'observed_practical', completedByName: actor.name, updatedAt: new Date() }
      : { status: 'in_progress', updatedAt: new Date() }).where(eq(onbTasks.id, taskId));
    const latest = ctx.submissions[0];
    if (latest && latest.status === 'submitted') {
      await tx.update(onbSubmissions).set({ status: completes ? 'accepted' : 'returned', reviewedByName: actor.name, reviewedAt: new Date(), reviewNote: input.comments.trim() || null }).where(eq(onbSubmissions.id, latest.id));
    }
    await onbAudit(tx, actor, 'practical.assessed', { type: 'practical_assessment', id: a!.id, subjectUserId: ctx.task.userId }, { data: { result: input.result, method: input.method } });
  });
  return [{
    userIds: [ctx.task.userId], title: completes ? `"${ctx.task.title}" signed off` : `Feedback on "${ctx.task.title}"`, body: input.comments.slice(0, 280),
    url: `/onboarding/step/${taskId}`, topic: 'signoff', dedupeKey: `onb-practical:${assessmentId}`,
  }];
}
