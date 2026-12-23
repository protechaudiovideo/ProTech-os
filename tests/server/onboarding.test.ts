// Onboarding (Launchpad brought into ProTech OS, D-49; docs/features/onboarding.md, ONB-xxx). The business rules ported
// from Launchpad's Vitest suite (tests/learning, readiness-content, access, authz, firewall-help @ 49edc44), against a
// real Postgres, plus the ProTech OS side: module access levels, Assign path, notifications through ProTech OS only.
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  notifications, onbAppAccess, onbAppAccessEvents, onbApps, onbAuditEvents, onbContentItems, onbContentVersions, onbDocuments, onbEnrollments,
  onbPracticalAssessments, onbQuestions, onbQuizAttempts, onbReadinessDecisions, onbSubmissions, onbTasks, onbTemplates, userPermissionOverrides,
} from '@shared/schema';
import type { Actor } from '../../server/onboarding/common';
import { ensureOnboardingSeed, resetSeedMemo } from '../../server/onboarding/seed';
import { enrollUser } from '../../server/onboarding/enrollment';
import { questionsForTrainee, submitQuiz, submitSimulation } from '../../server/onboarding/quiz';
import { acknowledgeDocument, completeLesson, saveProgress, submitPractical, taskViewsFor } from '../../server/onboarding/tasks';
import { approveReadiness, computeEligibility, recordPractical } from '../../server/onboarding/readiness';
import { managerAccessAction, technicianAccessAction } from '../../server/onboarding/apps';
import { assignPath, listPeople, personDetail, reopenTask, reviewsQueue } from '../../server/onboarding/people';
import { publishPolicy, publishRevision, stepForTrainee, libraryItems, markReviewed } from '../../server/onboarding/content';
import { createHelpRequest, helpDetail, issueEquipment, listHelp } from '../../server/onboarding/help';
import { sendNotices } from '../../server/onboarding/common';
import { createUser, db, loggedIn, resetDb } from './helpers';

let n = 0;
async function person(role: 'admin' | 'project_manager' | 'technician' | 'virtual_assistant', level?: 'view' | 'edit' | 'manage') {
  n++;
  const u = await createUser({ email: `${role}${n}@onb.test`, name: `${role.replace('_', ' ')} ${n}`, role });
  if (level) await db.insert(userPermissionOverrides).values({ userId: u.id, module: 'onboarding', level });
  const eff = role === 'admin' ? 'manage' : (level ?? ({ project_manager: 'manage', technician: 'view', virtual_assistant: 'none' } as const)[role]);
  const actor: Actor = { userId: u.id, name: u.name, level: eff, isAdmin: role === 'admin' };
  return { ...u, actor };
}

async function templateId(key: string) {
  const [t] = await db.select().from(onbTemplates).where(eq(onbTemplates.key, key));
  return t!.id;
}

async function onPath(user: { id: string }, opts: { key?: string; manager?: string | null; mentor?: string | null; employmentType?: 'employee' | 'contractor'; by: Actor }) {
  const key = opts.key ?? 'junior-technician';
  return assignPath(db, opts.by, {
    userId: user.id, templateId: await templateId(key), employmentType: opts.employmentType ?? 'employee', learningTrack: key === 'contractor' ? 'contractor' : 'junior',
    jobRole: 'Technician', startDate: '2026-12-01', managerId: opts.manager ?? null, mentorId: opts.mentor ?? null,
  });
}

const tasksOf = (userId: string) => db.select().from(onbTasks).where(and(eq(onbTasks.userId, userId), isNull(onbTasks.supersededAt)));

beforeAll(async () => {
  await resetDb();
  resetSeedMemo();
  await ensureOnboardingSeed(db);
});

describe('seed (ONB-001)', () => {
  it('seeds the 43 content items, guide links, outside tools, policies, paths and Dale, and running it again changes nothing', async () => {
    const count = async () => (await db.execute<{ c: number; a: number; d: number; t: number }>(sql`select
      (select count(*)::int from onboarding.content_items) c, (select count(*)::int from onboarding.apps) a,
      (select count(*)::int from onboarding.documents) d, (select count(*)::int from onboarding.templates) t`)).rows[0]!;
    const before = await count();
    expect(before).toEqual({ c: 43, a: 19, d: 6, t: 5 });
    resetSeedMemo();
    await ensureOnboardingSeed(db);
    expect(await count()).toEqual(before);
    // Apps that are now ProTech OS modules have no setup step.
    const keys = (await db.select({ k: onbApps.key }).from(onbApps)).map((r) => r.k);
    for (const k of ['protech-projects', 'protech-time-track', 'protech-inventory', 'protrack']) expect(keys).not.toContain(k);
    const team = await db.execute<{ name: string; kind: string }>(sql`select name, kind from onboarding.team_directory where name like 'Dale%'`);
    expect(team.rows[0]).toMatchObject({ kind: 'ai_assistant' });
  });

  it('an edit made in the app survives a re-seed', async () => {
    const [item] = await db.select().from(onbContentItems).where(eq(onbContentItems.key, 'welcome-protech'));
    await db.update(onbContentVersions).set({ title: 'Welcome (edited)' }).where(eq(onbContentVersions.contentItemId, item!.id));
    await db.execute(sql`update onboarding.settings set seed_version = 0`);
    resetSeedMemo();
    await ensureOnboardingSeed(db);
    const [v] = await db.select().from(onbContentVersions).where(eq(onbContentVersions.contentItemId, item!.id));
    expect(v!.title).toBe('Welcome (edited)');
  });
});

describe('assigning a path (ONB-070)', () => {
  it('a manager assigns a path; contractors never get employee paperwork; a second assignment is refused', async () => {
    const pm = await person('project_manager');
    const tech = await person('technician');
    const r = await onPath(tech, { by: pm.actor, manager: pm.id });
    expect(r.steps).toBeGreaterThan(50);
    await expect(onPath(tech, { by: pm.actor })).rejects.toThrow(/already/);
    const contractor = await person('technician');
    await expect(onPath(contractor, { by: pm.actor, employmentType: 'contractor' })).rejects.toThrow(/Contractor path/);
    await onPath(contractor, { by: pm.actor, key: 'contractor', employmentType: 'contractor' });
    const ct = await tasksOf(contractor.id);
    expect(ct.some((t) => t.kind === 'external_doc')).toBe(false);
    const docs = await db.select().from(onbDocuments).where(inArray(onbDocuments.id, ct.map((t) => t.documentId).filter((x): x is string => !!x)));
    expect(docs.every((d) => d.appliesTo !== 'employee')).toBe(true);
    // No step for apps that became modules.
    expect(ct.some((t) => t.itemKey === 'app-protech-projects')).toBe(false);
  });

  it('technicians and mentors cannot assign; the new person is told in ProTech OS', async () => {
    const tech = await person('technician');
    const other = await person('technician');
    await expect(onPath(other, { by: tech.actor })).rejects.toThrow(/manage/);
    const pm = await person('project_manager');
    const r = await onPath(other, { by: pm.actor });
    await sendNotices(db, r.notices);
    const ns = await db.select().from(notifications).where(eq(notifications.userId, other.id));
    expect(ns.some((x) => x.module === 'onboarding' && /path is ready/.test(x.title))).toBe(true);
  });
});

describe('learning and assessment (ONB-010..ONB-025)', () => {
  let mentor: Awaited<ReturnType<typeof person>>, tech: Awaited<ReturnType<typeof person>>;
  let tasks: (typeof onbTasks.$inferSelect)[];
  beforeAll(async () => {
    const pm = await person('project_manager');
    mentor = await person('technician', 'edit');
    tech = await person('technician');
    await onPath(tech, { by: pm.actor, manager: pm.id, mentor: mentor.id });
    // Clear prerequisites so each assessment can be exercised directly.
    await db.update(onbTasks).set({ prerequisiteKeys: [] }).where(eq(onbTasks.userId, tech.id));
    tasks = await tasksOf(tech.id);
  });
  const byKind = (k: string) => tasks.find((t) => t.kind === k && t.contentVersionId)!;

  it('never sends answer keys to the trainee', async () => {
    const qs = await questionsForTrainee(db, byKind('quiz').contentVersionId!);
    expect(qs.length).toBeGreaterThan(0);
    for (const x of qs) expect(Object.keys(x)).not.toContain('correctOptionIds');
    const s = await stepForTrainee(db, tech.actor, byKind('simulation').id);
    for (const st of s.content!.steps) expect(Object.keys(st)).not.toContain('answerKey');
    const json = JSON.stringify(await stepForTrainee(db, tech.actor, byKind('quiz').id));
    expect(json).not.toMatch(/correctOptionIds|explanation/);
  });

  it('grades on the server; tampering cannot award progress; retries are idempotent', async () => {
    const q = byKind('quiz');
    const keys = await db.select().from(onbQuestions).where(eq(onbQuestions.contentVersionId, q.contentVersionId!));
    const wrong = Object.fromEntries(keys.map((k) => [k.id, ['zzz']]));
    const bogus = { ...wrong, '00000000-0000-0000-0000-000000000000': ['a'], isComplete: ['true'], score: ['100'] } as Record<string, string[]>;
    const r1 = await submitQuiz(db, tech.actor, q.id, bogus, 'attempt-1');
    expect(r1.passed).toBe(false);
    expect((await db.select().from(onbTasks).where(eq(onbTasks.id, q.id)))[0]!.status).not.toBe('completed');
    const right = Object.fromEntries(keys.map((k) => [k.id, k.correctOptionIds]));
    const r2 = await submitQuiz(db, tech.actor, q.id, right, 'attempt-2');
    expect(r2).toMatchObject({ passed: true, scorePercent: 100 });
    expect((await submitQuiz(db, tech.actor, q.id, right, 'attempt-2')).passed).toBe(true); // network retry
    const attempts = await db.select().from(onbQuizAttempts).where(eq(onbQuizAttempts.taskId, q.id));
    expect(attempts).toHaveLength(2);
    expect(attempts.every((a) => a.contentVersionId === q.contentVersionId)).toBe(true);
  });

  it('a missed critical question fails even when the score clears the pass mark', async () => {
    const quizzes = (await tasksOf(tech.id)).filter((t) => t.kind === 'quiz' && t.contentVersionId && t.status !== 'completed');
    for (const q of quizzes) {
      const keys = await db.select().from(onbQuestions).where(eq(onbQuestions.contentVersionId, q.contentVersionId!)).orderBy(onbQuestions.sortOrder);
      const crit = keys.find((k) => k.critical);
      if (!crit || keys.length < 6) continue;
      const r = await submitQuiz(db, tech.actor, q.id, Object.fromEntries(keys.map((k) => [k.id, k.id === crit.id ? ['nope'] : k.correctOptionIds])), `crit-${q.id}`);
      expect(r.scorePercent).toBeGreaterThanOrEqual(80);
      expect(r).toMatchObject({ criticalMissed: true, passed: false });
      return;
    }
    throw new Error('no quiz with a critical question and 6+ questions in the seed');
  });

  it('a lesson needs every checklist item; autosave refuses a stale version from another device', async () => {
    let found: { t: (typeof tasks)[number]; ids: string[] } | null = null;
    for (const t of tasks.filter((x) => x.kind === 'lesson' && x.contentVersionId)) {
      const [cv] = await db.select().from(onbContentVersions).where(eq(onbContentVersions.id, t.contentVersionId!));
      const ids = cv!.blocks.flatMap((b) => (b.type === 'checklist' ? b.items.map((i) => i.id) : []));
      if (ids.length) { found = { t, ids }; break; }
    }
    const { t, ids } = found!;
    await expect(completeLesson(db, tech.actor, t.id)).rejects.toThrow(/checklist/);
    const r = await saveProgress(db, tech.actor, t.id, { checked: ids }, t.version);
    await expect(saveProgress(db, tech.actor, t.id, { checked: [] }, t.version)).rejects.toThrow(/another device/);
    expect(r.version).toBe(t.version + 1);
    await completeLesson(db, tech.actor, t.id);
    expect((await db.select().from(onbTasks).where(eq(onbTasks.id, t.id)))[0]!.status).toBe('completed');
  });

  it('prerequisites are enforced on the server', async () => {
    const fresh = await tasksOf(tech.id);
    const quiz = fresh.find((t) => t.kind === 'quiz' && t.contentVersionId && t.status !== 'completed')!;
    const lesson = fresh.find((t) => t.kind === 'lesson' && t.status !== 'completed')!;
    await db.update(onbTasks).set({ prerequisiteKeys: [lesson.itemKey] }).where(eq(onbTasks.id, quiz.id));
    await expect(submitQuiz(db, tech.actor, quiz.id, {}, 'prereq-1')).rejects.toThrow(/Finish first/);
    await db.update(onbTasks).set({ prerequisiteKeys: [] }).where(eq(onbTasks.id, quiz.id));
  });

  it('practicals: nobody signs off their own, self-attestation never completes, an observed pass does', async () => {
    const p = tasks.find((t) => t.kind === 'practical' && t.contentVersionId)!;
    const [cv] = await db.select().from(onbContentVersions).where(eq(onbContentVersions.id, p.contentVersionId!));
    const allMet = Object.fromEntries(cv!.rubric.map((r) => [r.id, 'met' as const]));
    await submitPractical(db, tech.actor, p.id, 'I located the scope and matched the project with my mentor.', null, 'sub-1');
    await submitPractical(db, tech.actor, p.id, 'I located the scope and matched the project with my mentor.', null, 'sub-1'); // offline retry
    expect(await db.select().from(onbSubmissions).where(eq(onbSubmissions.taskId, p.id))).toHaveLength(1);
    expect((await reviewsQueue(db, mentor.actor)).practicals.map((x) => x.id)).toContain(p.id);
    await expect(recordPractical(db, tech.actor, p.id, { method: 'observed', result: 'pass', rubric: allMet, comments: '', assessedOn: '2026-12-10' })).rejects.toThrow();
    // The database backs this up even if the code were bypassed.
    await expect(db.insert(onbPracticalAssessments).values({ taskId: p.id, traineeId: tech.id, assessorId: tech.id, assessorName: 'x', method: 'observed', result: 'pass', rubricResults: {}, assessedOn: '2026-12-10' })).rejects.toThrow();
    // A mentor of someone else can't sign this one off.
    const otherMentor = await person('technician', 'edit');
    await expect(recordPractical(db, otherMentor.actor, p.id, { method: 'observed', result: 'pass', rubric: allMet, comments: '', assessedOn: '2026-12-10' })).rejects.toThrow(/not found/i);
    await recordPractical(db, mentor.actor, p.id, { method: 'self_attestation', result: 'pass', rubric: allMet, comments: '', assessedOn: '2026-12-10' });
    expect((await db.select().from(onbTasks).where(eq(onbTasks.id, p.id)))[0]!.status).not.toBe('completed');
    const crit = cv!.rubric.find((r) => r.critical);
    if (crit) await expect(recordPractical(db, mentor.actor, p.id, { method: 'observed', result: 'pass', rubric: { ...allMet, [crit.id]: 'not_met' }, comments: '', assessedOn: '2026-12-10' })).rejects.toThrow(/critical/);
    await recordPractical(db, mentor.actor, p.id, { method: 'observed', result: 'pass', rubric: allMet, comments: 'Solid work', assessedOn: '2026-12-10' });
    expect((await db.select().from(onbTasks).where(eq(onbTasks.id, p.id)))[0]!.status).toBe('completed');
  });

  it('a missing guide link is an honest blocked state, and the guide check needs the reading confirmed', async () => {
    const g = tasks.find((t) => t.kind === 'guide')!;
    await db.execute(sql`update onboarding.settings set data = jsonb_set(data, '{guide,url}', 'null'::jsonb)`);
    const v = (await taskViewsFor(db, tech.id)).find((x) => x.id === g.id)!;
    expect(v).toMatchObject({ waitingOn: 'admin_config', done: false });
    await expect(submitQuiz(db, tech.actor, g.id, {}, 'guide-1', { guideAcknowledged: true })).rejects.toThrow(/guide link/);
    await db.execute(sql`update onboarding.settings set data = jsonb_set(data, '{guide,url}', '"https://guide.example.com/"'::jsonb)`);
    await expect(submitQuiz(db, tech.actor, g.id, {}, 'guide-2')).rejects.toThrow(/Confirm/);
  });

  it('the practice day writes only to onboarding records and imports nothing that reaches a live system', async () => {
    const sim = byKind('simulation');
    const [cv] = await db.select().from(onbContentVersions).where(eq(onbContentVersions.id, sim.contentVersionId!));
    const answers = Object.fromEntries(cv!.steps.filter((x) => x.answerKey).map((x) => [x.id, x.answerKey!.correctOptionIds[0]!]));
    const notes = Object.fromEntries(cv!.steps.filter((x) => x.freeText).map((x) => [x.id, 'x'.repeat(x.freeText!.minLength + 5)]));
    const before = await db.execute<{ n: number }>(sql`select (select count(*)::int from core.notifications) + (select count(*)::int from onboarding.app_access_events) as n`);
    expect((await submitSimulation(db, tech.actor, sim.id, answers, notes)).passed).toBe(true);
    const after = await db.execute<{ n: number }>(sql`select (select count(*)::int from core.notifications) + (select count(*)::int from onboarding.app_access_events) as n`);
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
    const src = readFileSync('server/onboarding/quiz.ts', 'utf8');
    expect(src).not.toMatch(/integrations|notify|fetch\(|slack|resend/i);
    const wrong = Object.fromEntries(Object.keys(answers).map((k) => [k, 'zzz']));
    const second = await person('technician');
    const pm = await person('project_manager');
    await onPath(second, { by: pm.actor });
    const [t2] = (await tasksOf(second.id)).filter((t) => t.kind === 'simulation');
    await db.update(onbTasks).set({ prerequisiteKeys: [] }).where(eq(onbTasks.id, t2!.id));
    expect((await submitSimulation(db, second.actor, t2!.id, wrong, notes)).passed).toBe(false);
  });
});

describe('outside tools (ONB-030)', () => {
  let pm: Awaited<ReturnType<typeof person>>, tech: Awaited<ReturnType<typeof person>>;
  const accessFor = async (userId: string, key: string) => {
    const [r] = await db.select({ a: onbAppAccess }).from(onbAppAccess).innerJoin(onbApps, eq(onbApps.id, onbAppAccess.appId)).where(and(eq(onbAppAccess.userId, userId), eq(onbApps.key, key)));
    return r!.a;
  };
  beforeAll(async () => {
    pm = await person('project_manager');
    tech = await person('technician');
    await onPath(tech, { by: pm.actor, manager: pm.id });
  });

  it('request → invitation sent → "I can log in" stays pending → manager verification completes the step', async () => {
    let a = await accessFor(tech.id, 'slack');
    await technicianAccessAction(db, tech.actor, a.id, 'request');
    a = await accessFor(tech.id, 'slack');
    expect(a.state).toBe('requested');
    expect((await taskViewsFor(db, tech.id)).find((x) => x.appId === a.appId)!.waitingOn).toBe('manager');
    await managerAccessAction(db, pm.actor, a.id, { to: 'invitation_sent', note: 'Invited from Slack admin' });
    const events = await db.select().from(onbAppAccessEvents).where(eq(onbAppAccessEvents.accessId, a.id));
    expect(events.at(-1)!.method).toBe('manager_recorded_invite');
    await technicianAccessAction(db, tech.actor, a.id, 'report_access');
    let v = (await taskViewsFor(db, tech.id)).find((x) => x.appId === a.appId)!;
    expect(v).toMatchObject({ status: 'pending_verification', done: false });
    await expect(managerAccessAction(db, pm.actor, a.id, { to: 'verified' })).rejects.toThrow(/how you checked/);
    await expect(managerAccessAction(db, pm.actor, a.id, { to: 'verified', method: 'manager_confirmation' })).rejects.toThrow(/permission level/);
    await managerAccessAction(db, pm.actor, a.id, { to: 'verified', method: 'manager_confirmation', grantedRole: 'Full member' });
    a = await accessFor(tech.id, 'slack');
    expect(a).toMatchObject({ verifiedByName: pm.name, grantedRole: 'Full member' });
    v = (await taskViewsFor(db, tech.id)).find((x) => x.appId === a.appId)!;
    expect(v.done).toBe(true);
  });

  it('technicians cannot verify themselves or jump states; stale manager edits are refused', async () => {
    const a = await accessFor(tech.id, 'companycam');
    await technicianAccessAction(db, tech.actor, a.id, 'request');
    await expect(technicianAccessAction(db, tech.actor, a.id, 'request')).rejects.toThrow();
    await expect(managerAccessAction(db, tech.actor, a.id, { to: 'verified', method: 'manager_confirmation', grantedRole: 'admin' })).rejects.toThrow(/manage/);
    const g = await accessFor(tech.id, 'google-workspace');
    await managerAccessAction(db, pm.actor, g.id, { to: 'invitation_sent', expectedVersion: g.version });
    await expect(managerAccessAction(db, pm.actor, g.id, { to: 'verified', method: 'access_check', grantedRole: 'User', expectedVersion: g.version })).rejects.toThrow(/just changed/);
  });
});

describe('readiness (ONB-080)', () => {
  let admin: Awaited<ReturnType<typeof person>>, pm: Awaited<ReturnType<typeof person>>, tech: Awaited<ReturnType<typeof person>>;
  async function completeAll(userId: string, phases: string[]) {
    await db.update(onbTasks).set({ status: 'completed', completedAt: new Date() }).where(and(eq(onbTasks.userId, userId), inArray(onbTasks.phase, phases), sql`kind <> 'app_access'`));
    await db.update(onbAppAccess).set({ state: 'verified' }).where(eq(onbAppAccess.userId, userId));
  }
  beforeAll(async () => {
    admin = await person('admin');
    pm = await person('project_manager');
    tech = await person('technician');
    await onPath(tech, { by: pm.actor, manager: pm.id });
  });

  it('blocks approval until requirements are met; a manager cannot override; nobody approves themself', async () => {
    const e = await computeEligibility(db, tech.id);
    expect(e).toMatchObject({ supervisedEligible: false, current: 'not_ready' });
    await expect(approveReadiness(db, pm.actor, tech.id, { level: 'supervised_field_work', scope: 'Prewire with lead on site' })).rejects.toThrow(/Not ready/);
    await expect(approveReadiness(db, pm.actor, tech.id, { level: 'supervised_field_work', scope: 'Prewire with lead on site', override: true, overrideReason: 'We are short staffed this week' })).rejects.toThrow(/admin/);
    await expect(approveReadiness(db, tech.actor, tech.id, { level: 'supervised_field_work', scope: 'self approval attempt' })).rejects.toThrow();
    await expect(approveReadiness(db, pm.actor, pm.id, { level: 'supervised_field_work', scope: 'approving myself here' })).rejects.toThrow(/your own/);
  });

  it('waiting for verification does not count; finishing every lesson is not readiness', async () => {
    await completeAll(tech.id, ['A', 'B', 'C', 'D']);
    const [acc] = await db.select().from(onbAppAccess).where(eq(onbAppAccess.userId, tech.id));
    await db.update(onbAppAccess).set({ state: 'user_reports_access' }).where(eq(onbAppAccess.id, acc!.id));
    let e = await computeEligibility(db, tech.id);
    expect(e.contentComplete).toBe(true);
    expect(e.supervisedEligible).toBe(false);
    expect(e.supervisedBlockers.some((b) => b.kind === 'pending')).toBe(true);
    await db.update(onbAppAccess).set({ state: 'verified' }).where(eq(onbAppAccess.id, acc!.id));
    e = await computeEligibility(db, tech.id);
    expect(e.supervisedEligible).toBe(true);
    expect(e.independentEligible).toBe(false); // practicals and the supervised approval are still outstanding
  });

  it('approves with scope; reopening a step lapses the approval and keeps the record', async () => {
    await approveReadiness(db, pm.actor, tech.id, { level: 'supervised_field_work', scope: 'Prewire and TV mounting with lead on site', restrictions: 'No ladder work above 8ft' });
    let e = await computeEligibility(db, tech.id);
    expect(e.current).toBe('supervised_field_work');
    const [lesson] = (await tasksOf(tech.id)).filter((t) => t.kind === 'lesson' && t.required && t.phase === 'B');
    await reopenTask(db, pm.actor, lesson!.id, 'Policy updated; please redo');
    e = await computeEligibility(db, tech.id);
    expect(e.current).toBe('approval_lapsed');
    expect(e.decisions).toHaveLength(1);
  });

  it('an admin override needs a specific reason and is audited', async () => {
    await expect(approveReadiness(db, admin.actor, tech.id, { level: 'independent_tasks', scope: 'Service calls for existing clients', override: true, overrideReason: 'short' })).rejects.toThrow(/reason/);
    await approveReadiness(db, admin.actor, tech.id, { level: 'independent_tasks', scope: 'Service calls for existing clients', override: true, overrideReason: 'Prior employer experience verified by owner in person' });
    const [d] = await db.select().from(onbReadinessDecisions).where(and(eq(onbReadinessDecisions.userId, tech.id), eq(onbReadinessDecisions.level, 'independent_tasks')));
    expect(d!.isOverride).toBe(true);
    expect(await db.select().from(onbAuditEvents).where(and(eq(onbAuditEvents.subjectUserId, tech.id), eq(onbAuditEvents.action, 'readiness.override_approved')))).toHaveLength(1);
    // The database refuses a decision by the person it is about.
    await expect(db.insert(onbReadinessDecisions).values({ userId: tech.id, level: 'supervised_field_work', scope: 'x', eligibilitySnapshot: {}, decidedById: tech.id, decidedByName: 'x' })).rejects.toThrow();
  });
});

describe('content and policies (ONB-090)', () => {
  it('publishing a revision keeps old evidence and only reassigns when asked; financial terms need confirmation', async () => {
    const admin = await person('admin');
    const a = await person('technician');
    const b = await person('technician');
    for (const t of [a, b]) await onPath(t, { by: admin.actor });
    const [lessonA] = (await tasksOf(a.id)).filter((t) => t.kind === 'lesson' && t.contentVersionId && t.itemKey === 'professional-conduct');
    await db.update(onbTasks).set({ status: 'completed', completedAt: new Date(), completionMethod: 'lesson_reviewed' }).where(eq(onbTasks.id, lessonA!.id));
    const itemId = lessonA!.contentItemId!;
    const oldVersion = lessonA!.contentVersionId!;
    const [cv] = await db.select().from(onbContentVersions).where(eq(onbContentVersions.id, oldVersion));
    const base = { title: `${cv!.title} (rev)`, summary: cv!.summary, whyItMatters: cv!.whyItMatters, estimatedMinutes: cv!.estimatedMinutes, blocks: cv!.blocks, changeNote: 'wording', reassign: false, confirmSensitive: false, versionId: oldVersion };

    const tech = await person('technician');
    await expect(publishRevision(db, tech.actor, itemId, base)).rejects.toThrow(/manage/);
    await expect(publishRevision(db, admin.actor, itemId, { ...base, summary: 'Dealer cost and margin for this rack' })).rejects.toThrow(/financial/);

    const first = await publishRevision(db, admin.actor, itemId, base);
    let [t] = await db.select().from(onbTasks).where(eq(onbTasks.id, lessonA!.id));
    expect(t!.contentVersionId).toBe(oldVersion);
    expect(t!.supersededAt).toBeNull();

    await expect(publishRevision(db, admin.actor, itemId, base)).rejects.toThrow(/version changed/);
    const r = await publishRevision(db, admin.actor, itemId, { ...base, versionId: first.versionId, reassign: true });
    expect(r.reassigned).toBeGreaterThanOrEqual(2);
    [t] = await db.select().from(onbTasks).where(eq(onbTasks.id, lessonA!.id));
    expect(t!.supersededAt).not.toBeNull();
    expect(t!.status).toBe('completed');
    const [live] = await db.select().from(onbTasks).where(and(eq(onbTasks.enrollmentId, lessonA!.enrollmentId), eq(onbTasks.itemKey, lessonA!.itemKey), isNull(onbTasks.supersededAt)));
    expect(live).toMatchObject({ contentVersionId: r.versionId, status: 'not_started' });
    const [old] = await db.select().from(onbContentVersions).where(eq(onbContentVersions.id, oldVersion));
    expect(old!.status).toBe('retired');
  });

  it('a placeholder policy cannot be acknowledged until its text is published', async () => {
    const admin = await person('admin');
    const tech = await person('technician');
    await onPath(tech, { by: admin.actor });
    await db.update(onbTasks).set({ prerequisiteKeys: [] }).where(eq(onbTasks.userId, tech.id));
    const ack = (await tasksOf(tech.id)).find((t) => t.itemKey === 'ack-handbook')!;
    expect((await taskViewsFor(db, tech.id)).find((v) => v.id === ack.id)!.waitingOn).toBe('owner_content');
    await expect(acknowledgeDocument(db, tech.actor, ack.id)).rejects.toThrow(/supplied/);
    await expect(publishPolicy(db, admin.actor, ack.documentId!, 'too short')).rejects.toThrow(/approved policy text/);
    await publishPolicy(db, admin.actor, ack.documentId!, 'The ProTech team handbook. Be on time, protect the home, ask when unsure, and keep client details private.');
    await acknowledgeDocument(db, tech.actor, ack.id);
    expect((await db.select().from(onbTasks).where(eq(onbTasks.id, ack.id)))[0]!.status).toBe('completed');
  });

  it('the library shows only published content and keeps manager review separate from owner approval', async () => {
    const admin = await person('admin');
    const items = await libraryItems(db);
    expect(items.length).toBeGreaterThan(20);
    const one = items.find((i) => !i.ownerApproved)!;
    const [published] = await db.select().from(onbContentVersions).where(and(eq(onbContentVersions.contentItemId, one.itemId), eq(onbContentVersions.status, 'published')));
    await markReviewed(db, admin.actor, one.itemId, published!.id);
    expect((await libraryItems(db)).find((i) => i.itemId === one.itemId)).toMatchObject({ reviewedAt: expect.any(String), ownerApproved: false });
    const [first] = await db.select().from(onbContentItems).where(eq(onbContentItems.key, 'meet-the-team'));
    await db.update(onbContentVersions).set({ status: 'retired' }).where(eq(onbContentVersions.contentItemId, first!.id));
    expect((await libraryItems(db)).some((i) => i.itemId === first!.id)).toBe(false);
  });
});

describe('help and equipment (ONB-050, ONB-060)', () => {
  it('saves the request first, dedupes a double tap, keeps private requests to the manager, refuses codes', async () => {
    const pm = await person('project_manager');
    const pm2 = await person('project_manager');
    const tech = await person('technician');
    await onPath(tech, { by: pm.actor, manager: pm.id });
    const input = { category: 'App access' as const, description: 'CompanyCam says my invite expired', urgency: 'normal' as const, relatedTaskId: null, idempotencyKey: 'help-key-1' };
    const r1 = await createHelpRequest(db, tech.actor, input);
    const r2 = await createHelpRequest(db, tech.actor, input);
    expect(r2).toMatchObject({ id: r1.id, duplicate: true });
    await sendNotices(db, r1.notices);
    expect((await db.select().from(notifications).where(eq(notifications.userId, pm.id))).filter((x) => x.url?.includes(r1.id))).toHaveLength(1);
    const priv = await createHelpRequest(db, tech.actor, { ...input, category: 'Private / accommodation', description: 'I need a schedule accommodation', idempotencyKey: 'help-key-2' });
    expect((await listHelp(db, pm2.actor, 'queue')).map((h) => h.id)).not.toContain(priv.id);
    expect((await listHelp(db, pm.actor, 'queue')).map((h) => h.id)).toContain(priv.id);
    await expect(createHelpRequest(db, tech.actor, { ...input, description: 'the alarm code is 4821 for the client', idempotencyKey: 'help-key-3' })).rejects.toThrow(/codes/);
    const other = await person('technician');
    await expect(helpDetail(db, other.actor, r1.id)).rejects.toThrow(/not found/i);
  });

  it('equipment receipts refuse access codes and only managers issue them', async () => {
    const pm = await person('project_manager');
    const tech = await person('technician');
    await expect(issueEquipment(db, tech.actor, { userId: tech.id, itemType: 'tool', description: 'Drill', condition: 'good' })).rejects.toThrow(/manage/);
    await expect(issueEquipment(db, pm.actor, { userId: tech.id, itemType: 'key', description: 'Gate key, code 4821', condition: 'good' })).rejects.toThrow(/codes/);
    await issueEquipment(db, pm.actor, { userId: tech.id, itemType: 'tool', description: 'DeWalt drill kit', condition: 'good' });
  });
});

describe('who sees what (ONB-075)', () => {
  it('technicians see only their own training; mentors their mentees; managers everyone; VA has no access', async () => {
    const pm = await person('project_manager');
    const mentor = await person('technician', 'edit');
    const mentee = await person('technician');
    const stranger = await person('technician');
    await onPath(mentee, { by: pm.actor, manager: pm.id, mentor: mentor.id });
    await onPath(stranger, { by: pm.actor, manager: pm.id });
    expect((await listPeople(db, mentor.actor)).map((p) => p.userId)).toEqual([mentee.id]);
    await expect(personDetail(db, mentor.actor, stranger.id)).rejects.toThrow(/not found/i);
    await expect(personDetail(db, mentee.actor, stranger.id)).rejects.toThrow(/not found/i);
    const all = (await listPeople(db, pm.actor)).map((p) => p.userId);
    expect(all).toEqual(expect.arrayContaining([mentee.id, stranger.id]));
    const [own] = (await tasksOf(stranger.id));
    await expect(saveProgress(db, mentee.actor, own!.id, { checked: [] })).rejects.toThrow(/not found/i);

    // Over HTTP: the module level is checked on every route.
    const techAgent = await loggedIn(mentee.email);
    expect((await techAgent.get('/api/onboarding/me')).status).toBe(200);
    expect((await techAgent.get('/api/onboarding/people')).status).toBe(403);
    expect((await techAgent.get('/api/onboarding/audit')).status).toBe(403);
    expect((await techAgent.post(`/api/onboarding/people/${mentee.id}/readiness`).send({ level: 'independent_tasks', scope: 'everything everywhere' })).status).toBe(403);
    const mentorAgent = await loggedIn(mentor.email);
    expect((await mentorAgent.get('/api/onboarding/people')).status).toBe(200);
    expect((await mentorAgent.post('/api/onboarding/people/assign').send({})).status).toBe(403);
    const va = await person('virtual_assistant');
    const vaAgent = await loggedIn(va.email);
    expect((await vaAgent.get('/api/onboarding/me')).status).toBe(403);
    const pmAgent = await loggedIn(pm.email);
    const me = await pmAgent.get('/api/onboarding/me');
    expect(me.status).toBe(200);
    expect(me.body.queue).not.toBeNull();
  });

  it('the onboarding audit trail is append-only at the database level', async () => {
    const [a] = await db.select().from(onbAuditEvents).limit(1);
    const why = (p: Promise<unknown>) => p.then(() => 'allowed', (e: { message?: string; cause?: { message?: string } }) => `${e.message} ${e.cause?.message ?? ''}`);
    expect(await why(db.update(onbAuditEvents).set({ action: 'tampered' }).where(eq(onbAuditEvents.id, a!.id)))).toMatch(/append-only/);
    expect(await why(db.delete(onbAuditEvents).where(eq(onbAuditEvents.id, a!.id)))).toMatch(/append-only/);
    expect(await why(db.execute(sql`truncate onboarding.audit_events`))).toMatch(/append-only/);
  });

  it('enrollment is idempotent per person and path', async () => {
    const pm = await person('project_manager');
    const tech = await person('technician');
    await onPath(tech, { by: pm.actor });
    const again = await enrollUser(db, { userId: tech.id, templateId: await templateId('junior-technician'), assignedBy: { userId: pm.id, name: pm.name } });
    expect(again.created).toBe(false);
    expect(await db.select().from(onbEnrollments).where(eq(onbEnrollments.userId, tech.id))).toHaveLength(1);
  });
});
