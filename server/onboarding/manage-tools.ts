// Mirror requireModule('onboarding', 'edit' / 'manage'): both require write scope,
// even on GET. Never promote an administrator's token to a signed-in admin.
import { and, eq, inArray, desc, sql } from 'drizzle-orm';
import { z } from 'zod';
import { onbAuditEvents, onbHelpRequests, onbPeople, onbTasks, users } from '@shared/schema';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { conflict, forbidden, notFound } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { accessWaiting } from './apps';
import { actorOf, canManage, canMentor, sendNotices } from './common';
import { checkRevision, listContent, listPolicies, previewContent, revisionCheckSchema, safeText } from './content';
import { listTemplates, resolveTemplate } from './enrollment';
import { updateHelp } from './help';
import { assignPath, assignSchema, listPeople, markNotApplicable, personDetail, reopenTask, reviewsQueue } from './people';
import { practicalContext } from './readiness';

const mentor = { module: 'onboarding', access: 'read', strictInput: true,
  permitted: (p: Principal) => canMentor(actorOf(p)) && hasScope(p, 'onboarding', 'edit') } as const;
const manager = { ...mentor, permitted: (p: Principal) => canManage(actorOf(p)) && hasScope(p, 'onboarding', 'manage') };
const id = z.string().uuid();
const offset = z.number().int().min(0).max(2147483647).optional();
const training = ['lesson', 'guide', 'quiz', 'scenario', 'simulation', 'practical'];
const reason = z.string().trim().min(5).max(500).refine(safeText, 'Use only a non-sensitive training reason.');

registerTool({
  ...mentor, name: 'onboarding_people',
  description: 'Find active trainees by name. Mentors see their own assignments and managers see all. Returns training progress and path names without HR profiles or contact details.',
  input: { q: z.string().trim().min(1).max(100).optional(), offset },
  async handler({ q, offset = 0 }, { principal, db }) {
    const rows = (await listPeople(db, actorOf(principal))).filter(r => !q || r.name.toLowerCase().includes(q.toLowerCase()));
    return { people: rows.slice(offset, offset + 50).map(({ userId, name, paths, progress }) => ({ userId, name, paths, progress })),
      nextOffset: rows.length > offset + 50 ? offset + 50 : null };
  },
});

registerTool({
  ...mentor, name: 'onboarding_person_training',
  description: 'Read a visible trainee’s training tasks and readiness status, without HR fields, sign-off evidence or private notes. Readiness status alone never authorizes field work.',
  input: { userId: id },
  async handler({ userId }, { db, principal }) {
    const detail = await personDetail(db, actorOf(principal), userId);
    const tasks = detail.tasks.filter(t => training.includes(t.kind) && safeText(t.title));
    const versions = tasks.length ? await db.select({ id: onbTasks.id, updatedAt: onbTasks.updatedAt }).from(onbTasks)
      .where(and(eq(onbTasks.userId, userId), inArray(onbTasks.id, tasks.map(t => t.id)))) : [];
    return { userId, name: detail.user.name, active: detail.user.isActive, paths: detail.paths.map(p => p.name), readiness: detail.readiness.current,
      tasks: tasks.map(({ id, title, kind, required, status, waitingOn, dueDate }) => ({ id, title, kind, required, status, waitingOn, dueDate,
        updatedAt: versions.find(v => v.id === id)?.updatedAt })) };
  },
});

registerTool({
  ...manager, name: 'onboarding_paths',
  description: 'List published training path IDs, names and version numbers for assignment to an existing trainee.',
  input: {},
  async handler(_, { db }) {
    return (await listTemplates(db)).map(({ id, name, version }) => ({ id, name, version }));
  },
});

registerTool({
  ...manager, access: 'write', name: 'onboarding_assign_path',
  description: 'Assign one published path to another active trainee with an existing profile. Requires explicit authorization to assign and notify the trainee and mentor in the app. Use onboarding_paths and onboarding_people first. Does not edit HR fields.',
  input: { userId: id, expectedName: z.string().min(1).max(200), templateId: id, expectedVersion: z.number().int().positive(), notifyTraineeAndMentor: z.literal(true) },
  async handler({ userId, templateId, expectedName, expectedVersion }, { db, principal }) {
    if (userId === principal.userId) throw forbidden();
    const result = await db.transaction(async tx => {
      const [profile] = await tx.select().from(onbPeople).where(eq(onbPeople.userId, userId)).for('update');
      const [person] = await tx.select({ name: users.name }).from(users).where(and(eq(users.id, userId), eq(users.isActive, true)));
      if (!profile || !person) throw notFound('Active trainee profile required.');
      const { template } = await resolveTemplate(tx, templateId);
      if (person.name !== expectedName || template.version !== expectedVersion) throw conflict('Check the trainee and training path again.');
      const input = assignSchema.parse({ ...profile, templateId });
      if (input.jobRole !== profile.jobRole) throw conflict('Review the existing trainee profile first.');
      return assignPath(tx, actorOf(principal), input);
    }, { isolationLevel: 'serializable' });
    await sendNotices(db, result.notices);
    return { userId, templateId, steps: result.steps };
  },
});

registerTool({
  ...mentor, name: 'onboarding_reviews',
  description: 'List practicals waiting on your review. Managers also see upcoming check-ins. No paperwork, evidence, private notes or approval actions.',
  input: {},
  async handler(_, { db, principal }) {
    const q = await reviewsQueue(db, actorOf(principal));
    return { practicals: q.practicals.filter(t => safeText(t.title)),
      checkins: q.checkins.map(({ id, userId, person, dueDate }) => ({ id, userId, person, dueDate })) };
  },
});

registerTool({
  ...mentor, name: 'onboarding_practical_status',
  description: 'Check a visible practical assignment and submission status by task ID. No evidence, scoring, answers or sign-off.',
  input: { taskId: id },
  async handler({ taskId }, { db, principal }) {
    const { task, submissions } = await practicalContext(db, actorOf(principal), taskId);
    if (task.supersededAt || !safeText(task.title)) throw notFound();
    return { taskId, title: task.title, userId: task.userId, status: task.status, submissions: submissions.map(({ status, createdAt }) => ({ status, createdAt })) };
  },
});

registerTool({
  ...manager, access: 'write', name: 'onboarding_task_change',
  description: 'Reopen another trainee’s completed learning step or exempt an optional one. Reopening can invalidate readiness and requires explicit authorization to notify the trainee. Use onboarding_person_training to verify status and updatedAt first. No sign-offs, practicals, policies or paperwork.',
  input: { taskId: id, userId: id, expectedUpdatedAt: z.iso.datetime(), expectedStatus: z.string().min(1).max(32), reason,
    action: z.enum(['reopen', 'exempt']), notifyTrainee: z.boolean() },
  async handler(args, { db, principal }) {
    const actor = actorOf(principal);
    if (actor.userId === args.userId) throw forbidden('Someone else changes your own steps.');
    if (args.notifyTrainee !== (args.action === 'reopen')) throw forbidden('Only reopening requires trainee notification.');
    const result = await db.transaction(async tx => {
      const [task] = await tx.select().from(onbTasks).where(eq(onbTasks.id, args.taskId)).for('update');
      if (!task || task.userId !== args.userId || task.supersededAt || !['lesson', 'guide', 'quiz', 'scenario', 'simulation'].includes(task.kind) || !safeText(task.title)) throw notFound();
      if (task.updatedAt.toISOString() !== args.expectedUpdatedAt || task.status !== args.expectedStatus) throw conflict('Read the current training status first.');
      if (args.action === 'exempt' && task.required) throw forbidden('Required training cannot be waived here.');
      const notices = args.action === 'reopen' ? await reopenTask(tx, actor, task.id, args.reason) : [];
      if (args.action === 'exempt') await markNotApplicable(tx, actor, task.id, args.reason);
      const [row] = await tx.select({ id: onbTasks.id, status: onbTasks.status, updatedAt: onbTasks.updatedAt }).from(onbTasks).where(eq(onbTasks.id, task.id));
      return { notices, row };
    });
    await sendNotices(db, result.notices);
    return result.row;
  },
});

registerTool({
  ...manager, name: 'onboarding_access_queue',
  description: 'List pending setup requests and self-reported app access for manager verification. No grants, verification changes, setup links or credentials.',
  input: {},
  async handler(_, { db }) { return (await accessWaiting(db)).filter(a => safeText(a.app)); },
});

registerTool({
  ...manager, name: 'onboarding_content_status',
  description: 'Inspect publication, manager review and owner approval of training only. Legacy flags alone are unverified. Supply itemId for revision history. Excludes answer keys, draft bodies and reviewer notes.',
  input: { itemId: id.optional() },
  async handler({ itemId }, { db, principal }) {
    const actor = actorOf(principal);
    const items = (await listContent(db, actor)).filter(i => safeText(i.title) && training.includes(i.kind));
    if (!itemId) return items.map(({ id, title, kind, published, version, ownerApproved, legacyUnverified, reviewedAt, ownerApprovedAt }) =>
      ({ id, title, kind, published, version, ownerApproved, legacyUnverified, reviewedAt, ownerApprovedAt }));
    const current = items.find(i => i.id === itemId);
    if (!current) throw notFound();
    const { history } = await previewContent(db, actor, itemId);
    return { itemId, title: current.title, published: current.published, ownerApproved: current.ownerApproved,
      legacyUnverified: current.legacyUnverified, reviewedAt: current.reviewedAt, ownerApprovedAt: current.ownerApprovedAt,
      versions: history.map(({ id, version, status, publishedAt, ownerApproved, legacyUnverified, reviewedAt, ownerApprovedAt }) =>
        ({ id, version, status, publishedAt, ownerApproved, legacyUnverified, reviewedAt, ownerApprovedAt })) };
  },
});

const operational = ['App access', 'Lesson or quiz', 'Equipment or tools', 'Field question'];
const h = onbHelpRequests;
registerTool({
  ...manager, name: 'onboarding_help_queue',
  description: 'Find nonprivate operational help requests by status for triage. No request contents, messages, accommodations or HR details.',
  input: { status: z.enum(['open', 'in_progress', 'resolved']).optional(), offset },
  async handler({ status, offset = 0 }, { db }) {
    const rows = await db.select({ id: h.id, userId: h.userId, category: h.category, status: h.status, urgency: h.urgency, updatedAt: h.updatedAt })
      .from(h).where(and(eq(h.isPrivate, false), inArray(h.category, operational), status ? eq(h.status, status) : undefined))
      .orderBy(desc(h.updatedAt), desc(h.id)).limit(51).offset(offset);
    return { requests: rows.slice(0, 50), nextOffset: rows.length > 50 ? offset + 50 : null };
  },
});

registerTool({
  ...manager, access: 'write', name: 'onboarding_help_triage',
  description: 'Move one other trainee’s open, nonprivate operational request to in progress. Requires updatedAt from onboarding_help_queue. No messages or resolution.',
  input: { requestId: id, userId: id, expectedUpdatedAt: z.iso.datetime() },
  async handler({ requestId, userId, expectedUpdatedAt }, { db, principal }) {
    return db.transaction(async tx => {
      const [row] = await tx.select().from(h).where(and(eq(h.id, requestId), eq(h.userId, userId),
        eq(h.isPrivate, false), inArray(h.category, operational))).for('update');
      if (!row) throw notFound();
      if (row.status !== 'open' || row.updatedAt.toISOString() !== expectedUpdatedAt) throw conflict('Review the queue again.');
      await updateHelp(tx, actorOf(principal), requestId, { status: 'in_progress' });
      return { requestId, status: 'in_progress' };
    });
  },
});

registerTool({
  ...manager, name: 'onboarding_policies',
  description: 'Check policy availability, applicable group, published version and placeholder status. Missing or placeholder content cannot be acknowledged. No personnel records, policy text, author names or publication actions.',
  input: { policyId: id.optional(), needsContentOnly: z.boolean().optional() },
  async handler({ policyId, needsContentOnly }, { db }) {
    const policies = (await listPolicies(db)).filter(p => (!policyId || p.id === policyId) && safeText(p.title));
    if (policyId && !policies.length) throw notFound('Policy not found.');
    return policies.filter(p => !needsContentOnly || p.placeholder).map(({ id, title, appliesTo, version, placeholder, publishedAt }) =>
      ({ id, title, appliesTo, version, placeholder, publishedAt }));
  },
});

const publicationActions = ['content.published', 'content.retired', 'content.reviewed', 'content.owner_approved', 'policy.published'] as const;
registerTool({
  ...manager, name: 'onboarding_publication_audit',
  description: 'Inspect policy publications and training publication, review or retirement events from the latest 200 onboarding audit entries. Filter by action or versionId. Personnel events, actors, reasons and private data are excluded.',
  input: { action: z.enum(publicationActions).optional(), versionId: id.optional() },
  async handler({ action, versionId }, { db }) {
    const a = onbAuditEvents;
    // Apply the same window as the app before filtering. Keep names, audit reasons, notes,
    // metadata and subject identifiers out of the selected fields.
    const rows = await db.select({ id: a.id, action: a.action, entityType: a.entityType, entityId: a.entityId,
      createdAt: a.createdAt, personal: sql<boolean>`${a.subjectUserId} is not null` })
      .from(a).orderBy(desc(a.createdAt), desc(a.id)).limit(200);
    return rows.filter(r => r.personal === false && publicationActions.some(key => key === r.action)
      && r.entityType === (r.action === 'policy.published' ? 'document_version' : 'content_version')
      && id.safeParse(r.entityId).success && (!action || action === r.action) && (!versionId || versionId === r.entityId))
      .map(r => ({ eventId: r.id, action: r.action, versionId: r.entityId, createdAt: r.createdAt }));
  },
});

registerTool({
  ...manager, name: 'onboarding_revision_check',
  description: 'Validate proposed training text, links and sensitive-term checks with the publication rules. Use itemId from onboarding_content_status. Returns a preflight summary only. Never saves, approves, publishes, retires, reassigns or sends.',
  input: { itemId: id, ...revisionCheckSchema.shape },
  async handler({ itemId, ...draft }, { db, principal }) {
    return checkRevision(db, actorOf(principal), itemId, draft);
  },
});
