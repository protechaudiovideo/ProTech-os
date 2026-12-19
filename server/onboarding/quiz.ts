// Quizzes, scenario sets, the ProTech Academy guide check and the practice day ("Training Residence"), graded on the
// server. The phone only ever sends the options picked; answer keys and explanations come back after submitting.
// The practice day writes only to onboarding records: it imports nothing that reaches a live system.
import { and, desc, eq, sql } from 'drizzle-orm';
import { onbContentVersions, onbQuestions, onbQuizAttempts, onbQuizResponses, onbTasks } from '@shared/schema';
import type { Db } from '../db';
import { badRequest, conflict } from '../lib/http';
import { onbAudit, type Actor, type Conn } from './common';
import { loadOwnTask } from './tasks';
import { photoGuidance } from './photo-guidance';

/** What the person taking the quiz may see: never the answer key or the explanation. */
export async function questionsForTrainee(db: Conn, contentVersionId: string) {
  return db
    .select({
      id: onbQuestions.id, kind: onbQuestions.kind, scenario: onbQuestions.scenario, prompt: onbQuestions.prompt, options: onbQuestions.options,
      critical: onbQuestions.critical, multi: sql<boolean>`jsonb_array_length(${onbQuestions.correctOptionIds}) > 1`,
    })
    .from(onbQuestions)
    .where(eq(onbQuestions.contentVersionId, contentVersionId))
    .orderBy(onbQuestions.sortOrder);
}

export type Feedback = { questionId: string; correct: boolean; correctOptionIds: string[]; explanation: string; critical: boolean };
export type GradeResult = { scorePercent: number; passed: boolean; criticalMissed: boolean; feedback: Feedback[]; passMark: number };

/** Exact match per question; a missed critical question fails the quiz whatever the score. */
export function grade(qs: { id: string; correctOptionIds: string[]; explanation: string; critical: boolean }[], answers: Record<string, string[]>, passMark: number): GradeResult {
  const feedback = qs.map((q) => {
    const given = [...new Set(answers[q.id] ?? [])].sort();
    const want = [...q.correctOptionIds].sort();
    const correct = given.length === want.length && given.every((g, i) => g === want[i]);
    return { questionId: q.id, correct, correctOptionIds: q.correctOptionIds, explanation: q.explanation, critical: q.critical };
  });
  const right = feedback.filter((f) => f.correct).length;
  const scorePercent = qs.length ? Math.round((right / qs.length) * 100) : 0;
  const criticalMissed = feedback.some((f) => f.critical && !f.correct);
  return { scorePercent, passed: qs.length > 0 && scorePercent >= passMark && !criticalMissed, criticalMissed, feedback, passMark };
}

async function priorResult(db: Conn, userId: string, key: string): Promise<GradeResult | null> {
  const [a] = await db.select().from(onbQuizAttempts).where(and(eq(onbQuizAttempts.userId, userId), eq(onbQuizAttempts.idempotencyKey, key)));
  if (!a) return null;
  const [cv] = await db.select().from(onbContentVersions).where(eq(onbContentVersions.id, a.contentVersionId));
  const qs = await db.select().from(onbQuestions).where(eq(onbQuestions.contentVersionId, a.contentVersionId)).orderBy(onbQuestions.sortOrder);
  const resp = await db.select().from(onbQuizResponses).where(eq(onbQuizResponses.attemptId, a.id));
  return grade(qs, Object.fromEntries(resp.map((r) => [r.questionId, r.selectedOptionIds])), cv!.passMark);
}

/**
 * Grade a quiz, scenario set or guide check. Idempotent per (person, key): a retried send returns the stored result.
 * Answers for questions that aren't in this version are ignored.
 */
export async function submitQuiz(db: Db, actor: Actor, taskId: string, answers: Record<string, string[]>, idempotencyKey: string, extra?: { guideAcknowledged?: boolean }) {
  if (!idempotencyKey || idempotencyKey.length > 100) throw badRequest('Missing submission key.');
  let t: Awaited<ReturnType<typeof loadOwnTask>>;
  try {
    t = await loadOwnTask(db, actor, taskId, { requireActionable: true });
  } catch (err) {
    const prior = await priorResult(db, actor.userId, idempotencyKey);
    if (prior) return prior;
    throw err;
  }
  if (!['quiz', 'scenario', 'guide'].includes(t.kind)) throw badRequest('This step has no quiz.');
  if (t.kind === 'guide' && !extra?.guideAcknowledged) throw badRequest('Confirm you\'ve read the assigned ProTech Academy sections first.');
  if (!t.contentVersionId) throw conflict('This quiz isn\'t published yet.');
  const [cv] = await db.select().from(onbContentVersions).where(eq(onbContentVersions.id, t.contentVersionId));
  const qs = await db.select().from(onbQuestions).where(eq(onbQuestions.contentVersionId, cv!.id)).orderBy(onbQuestions.sortOrder);
  const valid = new Set(qs.map((q) => q.id));
  const clean: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(answers ?? {})) if (valid.has(k) && Array.isArray(v)) clean[k] = v.filter((x) => typeof x === 'string').slice(0, 10);
  const result = grade(qs, clean, cv!.passMark);

  return db.transaction(async (tx) => {
    const ins = await tx.insert(onbQuizAttempts).values({
      taskId: t.id, userId: actor.userId, contentVersionId: cv!.id, scorePercent: result.scorePercent, passed: result.passed,
      criticalMissed: result.criticalMissed, idempotencyKey,
    }).onConflictDoNothing().returning({ id: onbQuizAttempts.id });
    if (!ins.length) return (await priorResult(tx, actor.userId, idempotencyKey))!;
    await tx.insert(onbQuizResponses).values(result.feedback.map((f) => ({ attemptId: ins[0]!.id, questionId: f.questionId, selectedOptionIds: clean[f.questionId] ?? [], correct: f.correct })));
    if (result.passed) {
      await tx.update(onbTasks).set({ status: 'completed', completedAt: new Date(), completionMethod: t.kind === 'guide' ? 'acknowledgment_and_check' : `quiz:${result.scorePercent}%`, updatedAt: new Date() }).where(eq(onbTasks.id, t.id));
    } else {
      await tx.update(onbTasks).set({ status: 'in_progress', startedAt: t.startedAt ?? new Date(), updatedAt: new Date() }).where(eq(onbTasks.id, t.id));
    }
    await onbAudit(tx, actor, result.passed ? 'quiz.passed' : 'quiz.attempted', { type: 'quiz_attempt', id: ins[0]!.id, subjectUserId: actor.userId }, { data: { score: result.scorePercent, contentVersionId: cv!.id } });
    return result;
  });
}

export async function attemptsFor(db: Conn, userId: string, taskId: string) {
  return db.select({ id: onbQuizAttempts.id, score: onbQuizAttempts.scorePercent, passed: onbQuizAttempts.passed, at: onbQuizAttempts.submittedAt })
    .from(onbQuizAttempts).where(and(eq(onbQuizAttempts.userId, userId), eq(onbQuizAttempts.taskId, taskId))).orderBy(desc(onbQuizAttempts.submittedAt));
}

/** The practice day on fictional training data. Decision steps are graded here; written steps need enough words. */
export async function submitSimulation(db: Db, actor: Actor, taskId: string, answers: Record<string, string>, notes: Record<string, string>) {
  const t = await loadOwnTask(db, actor, taskId, { requireActionable: true });
  if (t.kind !== 'simulation' || !t.contentVersionId) throw badRequest('Not a practice day.');
  const [cv] = await db.select().from(onbContentVersions).where(eq(onbContentVersions.id, t.contentVersionId));
  const feedback: { stepId: string; correct: boolean | null; explanation: string | null; problem?: string }[] = [];
  let decisions = 0;
  let right = 0;
  for (const s of photoGuidance(cv!).steps) {
    if (s.answerKey) {
      decisions++;
      const ok = s.answerKey.correctOptionIds.includes(answers?.[s.id] ?? '');
      if (ok) right++;
      feedback.push({ stepId: s.id, correct: ok, explanation: s.answerKey.explanation });
    } else if (s.freeText) {
      const text = String(notes?.[s.id] ?? '').trim();
      const ok = text.length >= s.freeText.minLength;
      feedback.push({ stepId: s.id, correct: ok, explanation: null, problem: ok ? undefined : `Write at least ${s.freeText.minLength} characters.` });
    }
  }
  const textOk = feedback.every((f) => f.problem === undefined);
  const scorePercent = decisions ? Math.round((right / decisions) * 100) : 100;
  const passed = textOk && scorePercent >= cv!.passMark;
  await db.transaction(async (tx) => {
    await tx.update(onbTasks).set({
      progressData: { ...(t.progressData ?? {}), answers, notes, lastScore: scorePercent },
      status: passed ? 'completed' : 'in_progress', completedAt: passed ? new Date() : null, completionMethod: passed ? `simulation:${scorePercent}%` : null,
      startedAt: t.startedAt ?? new Date(), updatedAt: new Date(),
    }).where(eq(onbTasks.id, t.id));
    await onbAudit(tx, actor, passed ? 'simulation.passed' : 'simulation.attempted', { type: 'task', id: t.id, subjectUserId: actor.userId }, { data: { score: scorePercent } });
  });
  return { passed, scorePercent, passMark: cv!.passMark, feedback };
}
