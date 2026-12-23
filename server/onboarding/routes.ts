// /api/onboarding (docs/features/onboarding.md). Every route needs Onboarding access (view = your own training,
// edit = mentor sign-offs, manage = everyone), checked here and again in the domain functions with the person's scope.
// Notifications go out after the change is saved, through ProTech OS (never Slack, email or text).
import { Router, type Request } from 'express';
import { desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { onbAuditEvents, onbEnrollments, onbPeople, onbSettings, onbTeam, onbTemplates, users } from '@shared/schema';
import type { OnbMeView } from '@shared/onboarding';
import type { Db } from '../db';
import { currentPrincipal, requireAdmin, requireModule } from '../access/middleware';
import { forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { accessWaiting, managerAccessAction, myApps, technicianAccessAction } from './apps';
import { actorOf, canManage, canMentor, sendNotices } from './common';
import { approveTraining, versionDecisionSchema, libraryItem, libraryItems, listContent, listPolicies, markReviewed, previewContent, publishPolicy, publishRevision, retireItem, revisionSchema, stepForTrainee } from './content';
import { decideProcedure, getProcedure, previewProcedure, procedureDecision, procedureTopic } from './procedures';
import { listTemplates } from './enrollment';
import {
  acknowledgeEquipment, commentHelp, createHelpRequest, equipmentFor, equipmentSchema, helpDetail, helpSchema, issueEquipment, listHelp, updateEquipmentReturn, updateHelp,
} from './help';
import {
  assignPath, assignSchema, listPeople, managerCompleteTask, markNotApplicable, personDetail, profileSchema, reopenTask, reviewsQueue, teammates, unassignedCount, updateProfile,
} from './people';
import { submitQuiz, submitSimulation } from './quiz';
import { approveReadiness, computeEligibility, practicalContext, recordPractical, revokeReadiness } from './readiness';
import { ensureOnboardingSeed } from './seed';
import { acknowledgeDocument, completeLesson, reportExternalDocDone, saveProgress, submitPractical, summarize, taskViewsFor } from './tasks';

const view = requireModule('onboarding', 'view');
const edit = requireModule('onboarding', 'edit');
const manage = requireModule('onboarding', 'manage');
const id = (req: Request, key = 'id') => uuidParam.parse(req.params[key]);

function reviewer(req: Request) {
  const p = currentPrincipal(req);
  if (p.via !== 'session') throw forbidden('A signed-in manager must review this version.');
  return actorOf(p);
}

function topic(req: Request) {
  const result = procedureTopic.safeParse(req.params.topic);
  if (!result.success) throw notFound('Unknown handbook procedure.');
  return result.data;
}

export function onboardingRoutes(db: Db) {
  const r = Router();
  r.use(view);
  // Keep live handbook reads independent of the training starter seed and its writes.
  // @mcp onboarding_procedure_get
  r.get('/procedures/:topic', async (req, res) => {
    res.set('Cache-Control', 'private, no-store').json(await getProcedure(db, topic(req)));
  });
  // @mcp skip A signed-in owner must read unpublished source text in the app. Bot reads return approved text only.
  r.get('/procedures/:topic/preview', manage, async (req, res) => {
    res.set('Cache-Control', 'private, no-store').json(await previewProcedure(db, actorOf(currentPrincipal(req)), topic(req)));
  });
  // @mcp skip Owner sign-off and withdrawal require the signed-in owner's decision on a specific Notion revision.
  r.post('/procedures/:topic/decision', manage, requireAdmin, async (req, res) => {
    res.json(await decideProcedure(db, actorOf(currentPrincipal(req)), topic(req), parseBody(procedureDecision, req)));
  });
  r.use(async (_req, _res, next) => {
    try { await ensureOnboardingSeed(db); next(); } catch (err) { next(err); }
  });

  // ONB-001: my training (home).
  // @mcp onboarding_my_training
  r.get('/me', async (req, res) => {
    const a = actorOf(currentPrincipal(req));
    const tasks = await taskViewsFor(db, a.userId);
    const [settings] = await db.select().from(onbSettings).where(eq(onbSettings.key, 'default'));
    const [profile] = await db.select().from(onbPeople).where(eq(onbPeople.userId, a.userId));
    const linked = [profile?.mentorId, profile?.managerId].filter((x): x is string => !!x);
    const names = linked.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, linked)) : [];
    const paths = (await db.select({ name: onbTemplates.name }).from(onbEnrollments).innerJoin(onbTemplates, eq(onbTemplates.id, onbEnrollments.templateId)).where(eq(onbEnrollments.userId, a.userId))).map((p) => p.name);
    let queue: OnbMeView['queue'] = null;
    if (canMentor(a)) {
      const q = await reviewsQueue(db, a);
      const help = canManage(a) ? (await listHelp(db, a, 'queue')).filter((h) => !h.mine && h.status !== 'resolved').length : 0;
      queue = { reviews: q.practicals.length + q.paperwork.length + q.checkins.length + q.access.length, help, unassigned: canManage(a) ? await unassignedCount(db) : 0 };
    }
    const out: OnbMeView = {
      name: a.name, level: a.level as OnbMeView['level'], isAdmin: a.isAdmin, hasPath: tasks.length > 0, paths, tasks, summary: summarize(tasks),
      readiness: await computeEligibility(db, a.userId, tasks),
      firstDayInstructions: settings?.data.firstDayInstructions ?? null, scheduleNote: settings?.data.scheduleNote ?? null,
      guide: { url: settings?.data.guide?.url ?? null, title: settings?.data.guide?.title ?? 'ProTech Academy', chapters: settings?.data.guide?.chapters ?? [] },
      mentorName: names.find((n) => n.id === profile?.mentorId)?.name ?? null, managerName: names.find((n) => n.id === profile?.managerId)?.name ?? null,
      queue,
    };
    res.json(out);
  });

  // ONB-010..: a step and what the trainee does on it.
  // @mcp onboarding_my_training
  r.get('/steps/:id', async (req, res) => {
    const a = actorOf(currentPrincipal(req));
    const taskId = id(req);
    const detail = await stepForTrainee(db, a, taskId);
    const viewRow = (await taskViewsFor(db, a.userId)).find((v) => v.id === taskId) ?? null;
    const [settings] = await db.select().from(onbSettings).where(eq(onbSettings.key, 'default'));
    res.json({ step: viewRow, ...detail, guide: { url: settings?.data.guide?.url ?? null, chapters: settings?.data.guide?.chapters ?? [] } });
  });
  r.post('/steps/:id/progress', async (req, res) => {
    const b = parseBody(z.object({ data: z.record(z.string(), z.unknown()), version: z.number().int().optional() }), req);
    res.json(await saveProgress(db, actorOf(currentPrincipal(req)), id(req), b.data, b.version));
  });
  r.post('/steps/:id/complete-lesson', async (req, res) => {
    await completeLesson(db, actorOf(currentPrincipal(req)), id(req));
    res.json({ ok: true });
  });
  r.post('/steps/:id/quiz', async (req, res) => {
    const b = parseBody(z.object({ answers: z.record(z.string(), z.array(z.string())), idempotencyKey: z.string().min(8).max(100), guideAcknowledged: z.boolean().optional() }), req);
    res.json(await submitQuiz(db, actorOf(currentPrincipal(req)), id(req), b.answers, b.idempotencyKey, { guideAcknowledged: b.guideAcknowledged }));
  });
  r.post('/steps/:id/simulation', async (req, res) => {
    const b = parseBody(z.object({ answers: z.record(z.string(), z.string()), notes: z.record(z.string(), z.string().max(4000)) }), req);
    res.json(await submitSimulation(db, actorOf(currentPrincipal(req)), id(req), b.answers, b.notes));
  });
  r.post('/steps/:id/acknowledge', async (req, res) => {
    await acknowledgeDocument(db, actorOf(currentPrincipal(req)), id(req));
    res.json({ ok: true });
  });
  r.post('/steps/:id/report-done', async (req, res) => {
    await sendNotices(db, await reportExternalDocDone(db, actorOf(currentPrincipal(req)), id(req)));
    res.json({ ok: true });
  });
  r.post('/steps/:id/practical', async (req, res) => {
    const b = parseBody(z.object({ body: z.string().max(4000), evidenceUrl: z.string().max(500).nullable().optional(), idempotencyKey: z.string().min(8).max(100) }), req);
    await sendNotices(db, await submitPractical(db, actorOf(currentPrincipal(req)), id(req), b.body, b.evidenceUrl ?? null, b.idempotencyKey));
    res.json({ ok: true });
  });

  // ONB-030: outside tools.
  // @mcp onboarding_my_tools
  r.get('/tools', async (req, res) => {
    const rows = await myApps(db, currentPrincipal(req).userId);
    res.json(rows.map((x) => ({ ...x, verifiedAt: x.verifiedAt?.toISOString() ?? null })));
  });
  r.post('/tools/:id', async (req, res) => {
    const b = parseBody(z.object({ action: z.enum(['request', 'report_access']), note: z.string().max(500).optional() }), req);
    await sendNotices(db, await technicianAccessAction(db, actorOf(currentPrincipal(req)), id(req), b.action, b.note));
    res.json({ ok: true });
  });

  // ONB-040: library and team.
  // @mcp onboarding_library_search
  r.get('/library', async (req, res) => {
    const q = z.object({ q: z.string().max(100).optional() }).parse(req.query);
    res.json(await libraryItems(db, q.q));
  });
  // @mcp onboarding_library_get
  r.get('/library/:id', async (req, res) => res.json(await libraryItem(db, id(req))));
  r.get('/team', async (_req, res) => {
    res.json(await db.select().from(onbTeam).where(eq(onbTeam.active, true)).orderBy(onbTeam.sortOrder));
  });

  // ONB-050: help.
  // @mcp onboarding_my_help onboarding_help_queue
  r.get('/help', async (req, res) => {
    const q = z.object({ scope: z.enum(['mine', 'queue']).default('mine') }).parse(req.query);
    res.json(await listHelp(db, actorOf(currentPrincipal(req)), q.scope));
  });
  r.post('/help', async (req, res) => {
    const out = await createHelpRequest(db, actorOf(currentPrincipal(req)), parseBody(helpSchema, req));
    await sendNotices(db, out.notices);
    res.status(out.duplicate ? 200 : 201).json({ id: out.id, duplicate: out.duplicate });
  });
  // @mcp onboarding_my_help
  r.get('/help/:id', async (req, res) => res.json(await helpDetail(db, actorOf(currentPrincipal(req)), id(req))));
  r.post('/help/:id/comments', async (req, res) => {
    const b = parseBody(z.object({ body: z.string().max(2000) }), req);
    await sendNotices(db, await commentHelp(db, actorOf(currentPrincipal(req)), id(req), b.body));
    res.json({ ok: true });
  });
  // @mcp onboarding_help_triage
  r.patch('/help/:id', manage, async (req, res) => {
    const b = parseBody(z.object({ status: z.enum(['open', 'in_progress', 'resolved']), resolution: z.string().max(1000).nullable().optional() }), req);
    await sendNotices(db, await updateHelp(db, actorOf(currentPrincipal(req)), id(req), b));
    res.json({ ok: true });
  });

  // ONB-060: equipment receipts.
  r.get('/equipment', async (req, res) => res.json(await equipmentFor(db, currentPrincipal(req).userId)));
  r.post('/equipment/:id/acknowledge', async (req, res) => {
    await acknowledgeEquipment(db, actorOf(currentPrincipal(req)), id(req));
    res.json({ ok: true });
  });
  r.post('/equipment', manage, async (req, res) => {
    await sendNotices(db, await issueEquipment(db, actorOf(currentPrincipal(req)), parseBody(equipmentSchema, req)));
    res.status(201).json({ ok: true });
  });
  r.patch('/equipment/:id', manage, async (req, res) => {
    const b = parseBody(z.object({ status: z.enum(['returned', 'lost', 'damaged', 'issued']), note: z.string().max(500).default('') }), req);
    await updateEquipmentReturn(db, actorOf(currentPrincipal(req)), id(req), b.status, b.note);
    res.json({ ok: true });
  });

  // ONB-070..: people, reviews, practicals (mentors and managers).
  // @mcp onboarding_people
  r.get('/people', edit, async (req, res) => res.json(await listPeople(db, actorOf(currentPrincipal(req)))));
  // @mcp onboarding_person_training
  r.get('/people/:id', edit, async (req, res) => res.json(await personDetail(db, actorOf(currentPrincipal(req)), id(req))));
  // @mcp onboarding_paths
  r.get('/paths', manage, async (_req, res) => res.json(await listTemplates(db)));
  r.get('/teammates', manage, async (_req, res) => res.json(await teammates(db)));
  // @mcp onboarding_assign_path
  r.post('/people/assign', manage, async (req, res) => {
    const out = await assignPath(db, actorOf(currentPrincipal(req)), parseBody(assignSchema, req));
    await sendNotices(db, out.notices);
    res.status(201).json({ steps: out.steps });
  });
  r.patch('/people/:id/profile', manage, async (req, res) => {
    await updateProfile(db, actorOf(currentPrincipal(req)), id(req), parseBody(profileSchema, req));
    res.json({ ok: true });
  });
  // @mcp onboarding_reviews
  r.get('/reviews', edit, async (req, res) => {
    const q = await reviewsQueue(db, actorOf(currentPrincipal(req)));
    const iso = <T extends { updatedAt: Date }>(rows: T[]) => rows.map((x) => ({ ...x, updatedAt: x.updatedAt.toISOString() }));
    res.json({ practicals: iso(q.practicals), paperwork: iso(q.paperwork), checkins: iso(q.checkins), access: iso(q.access) });
  });
  r.post('/tasks/:id/confirm', manage, async (req, res) => {
    const b = parseBody(z.object({ note: z.string().max(500).nullable().optional() }), req);
    await sendNotices(db, await managerCompleteTask(db, actorOf(currentPrincipal(req)), id(req), b.note ?? null));
    res.json({ ok: true });
  });
  // @mcp onboarding_task_change
  r.post('/tasks/:id/not-applicable', manage, async (req, res) => {
    const b = parseBody(z.object({ reason: z.string().max(500) }), req);
    await markNotApplicable(db, actorOf(currentPrincipal(req)), id(req), b.reason);
    res.json({ ok: true });
  });
  // @mcp onboarding_task_change
  r.post('/tasks/:id/reopen', manage, async (req, res) => {
    const b = parseBody(z.object({ reason: z.string().max(500) }), req);
    await sendNotices(db, await reopenTask(db, actorOf(currentPrincipal(req)), id(req), b.reason));
    res.json({ ok: true });
  });
  // @mcp onboarding_practical_status
  r.get('/practicals/:id', edit, async (req, res) => {
    const ctx = await practicalContext(db, actorOf(currentPrincipal(req)), id(req));
    const [trainee] = await db.select({ name: users.name }).from(users).where(eq(users.id, ctx.task.userId));
    res.json({
      task: { id: ctx.task.id, title: ctx.task.title, status: ctx.task.status, userId: ctx.task.userId, trainee: trainee?.name ?? '' },
      content: ctx.content ? { title: ctx.content.title, summary: ctx.content.summary, rubric: ctx.content.rubric, blocks: ctx.content.blocks } : null,
      submissions: ctx.submissions.map((s) => ({ id: s.id, body: s.body, evidenceUrl: s.evidenceUrl, status: s.status, createdAt: s.createdAt.toISOString(), reviewNote: s.reviewNote })),
      history: ctx.history.map((h) => ({ id: h.id, assessorName: h.assessorName, method: h.method, result: h.result, comments: h.comments, assessedOn: h.assessedOn })),
    });
  });
  r.post('/practicals/:id', edit, async (req, res) => {
    const b = parseBody(z.object({
      method: z.enum(['observed', 'self_attestation']), result: z.enum(['pass', 'needs_work', 'fail']),
      rubric: z.record(z.string(), z.enum(['met', 'not_met', 'na'])), comments: z.string().max(2000).default(''),
      evidenceUrl: z.string().url().max(500).nullable().optional(), assessedOn: z.string(),
    }), req);
    await sendNotices(db, await recordPractical(db, actorOf(currentPrincipal(req)), id(req), b));
    res.json({ ok: true });
  });
  r.post('/people/:id/readiness', manage, async (req, res) => {
    const b = parseBody(z.object({
      level: z.enum(['supervised_field_work', 'independent_tasks']), scope: z.string().max(1000), restrictions: z.string().max(1000).nullable().optional(),
      override: z.boolean().optional(), overrideReason: z.string().max(1000).nullable().optional(),
    }), req);
    await sendNotices(db, await approveReadiness(db, actorOf(currentPrincipal(req)), id(req), b));
    res.json({ ok: true });
  });
  r.post('/readiness/:id/revoke', manage, async (req, res) => {
    const b = parseBody(z.object({ reason: z.string().max(1000) }), req);
    await revokeReadiness(db, actorOf(currentPrincipal(req)), id(req), b.reason);
    res.json({ ok: true });
  });
  r.post('/access/:id', manage, async (req, res) => {
    const b = parseBody(z.object({
      to: z.enum(['not_requested', 'requested', 'invitation_sent', 'user_reports_access', 'verified', 'blocked', 'not_required', 'revoked']),
      method: z.string().max(40).optional(), note: z.string().max(500).optional(), grantedRole: z.string().max(120).optional(), expectedVersion: z.number().int().optional(),
    }), req);
    await sendNotices(db, await managerAccessAction(db, actorOf(currentPrincipal(req)), id(req), b));
    res.json({ ok: true });
  });
  // @mcp onboarding_access_queue
  r.get('/access-waiting', manage, async (_req, res) => res.json(await accessWaiting(db)));

  // ONB-090: content and policies (managers).
  // @mcp onboarding_content_status
  r.get('/content', manage, async (req, res) => res.json(await listContent(db, actorOf(currentPrincipal(req)))));
  // @mcp onboarding_content_status
  r.get('/content/:id', manage, async (req, res) => res.json(await previewContent(db, actorOf(currentPrincipal(req)), id(req))));
  // @mcp skip A manager must review the exact training text in the app.
  r.post('/content/:id/review', manage, async (req, res) => {
    await markReviewed(db, reviewer(req), id(req), parseBody(versionDecisionSchema, req).versionId);
    res.json({ ok: true });
  });
  // @mcp skip Only the signed-in owner may approve a reviewed version. Training status is available via onboarding_content_status.
  r.post('/content/:id/approve', manage, requireAdmin, async (req, res) => {
    await approveTraining(db, actorOf(currentPrincipal(req)), id(req), parseBody(versionDecisionSchema, req).versionId);
    res.json({ ok: true });
  });
  // @mcp skip Publication and reassignment stay with managers in the app. onboarding_revision_check validates text only.
  r.post('/content/:id/revision', manage, async (req, res) => {
    res.status(201).json(await publishRevision(db, actorOf(currentPrincipal(req)), id(req), parseBody(revisionSchema, req)));
  });
  r.post('/content/:id/retire', manage, async (req, res) => {
    await retireItem(db, actorOf(currentPrincipal(req)), id(req));
    res.json({ ok: true });
  });
  // @mcp onboarding_policies
  r.get('/policies', manage, async (_req, res) => res.json(await listPolicies(db)));
  r.post('/policies/:id', manage, async (req, res) => {
    const b = parseBody(z.object({ body: z.string().max(50_000) }), req);
    await publishPolicy(db, actorOf(currentPrincipal(req)), id(req), b.body);
    res.json({ ok: true });
  });

  // ONB-095: the append-only trail.
  // @mcp onboarding_publication_audit
  r.get('/audit', manage, async (_req, res) => {
    const rows = await db.select({ e: onbAuditEvents, subject: users.name }).from(onbAuditEvents).leftJoin(users, eq(users.id, onbAuditEvents.subjectUserId)).orderBy(desc(onbAuditEvents.createdAt)).limit(200);
    res.json(rows.map(({ e, subject }) => ({ id: e.id, action: e.action, actorName: e.actorName, subject, reason: e.reason, entityType: e.entityType, createdAt: e.createdAt.toISOString() })));
  });

  return r;
}
