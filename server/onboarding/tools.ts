// Self-service only. Do not trigger the HTTP router's first-use seed on read-only MCP calls.
// The same limited projection applies to managers. No queues, HR details or actions on a trainee's behalf.
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { onbHelpRequests } from '@shared/schema';
import { notFound } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { myApps } from './apps';
import { getProcedure, procedureTopic } from './procedures';
import { libraryItem, libraryItems, safeText } from './content';
import { summarize, taskViewsFor } from './tasks';

const self = { module: 'onboarding', access: 'read', strictInput: true } as const;
const trainingKinds = new Set(['lesson', 'guide', 'scenario', 'simulation', 'practical', 'quiz']);
const libraryKinds = new Set(['lesson', 'scenario', 'quiz']);
registerTool({
  ...self, name: 'onboarding_my_training',
  description: 'Check your own assigned training progress, overdue steps, blockers and next task. Optional taskId for one step. Totals cover training only. No paperwork, reviews, assessments or readiness approval.',
  input: { taskId: z.string().uuid().optional() },
  async handler({ taskId }, { principal, db }) {
    const tasks = (await taskViewsFor(db, principal.userId)).filter(t => trainingKinds.has(t.kind) && safeText(t.title));
    const steps = tasks.map(({ id, title, phase, kind, required, status, done, actionable, waitingOn, dueDate, overdue, estimatedMinutes }) =>
      ({ id, title, phase, kind, required, status, done, actionable, waitingOn, dueDate, overdue, estimatedMinutes }));
    if (taskId) {
      const step = steps.find(s => s.id === taskId);
      if (!step) throw notFound('Training step not found.');
      return { step };
    }
    return { summary: summarize(tasks), steps };
  },
});

registerTool({
  ...self, name: 'onboarding_my_tools',
  description: 'Look up your own assigned app access status and first-day requirements, optionally by app name. Excludes setup links, credentials and internal notes. Does not provision access.',
  input: { q: z.string().trim().min(1).max(100).optional() },
  async handler({ q }, { principal, db }) {
    const apps = await myApps(db, principal.userId);
    return apps.filter(a => safeText(a.name) && (!q || a.name.toLowerCase().includes(q.toLowerCase())))
      .map(({ id, name, state, verifiedAt, blocksFirstDay }) => ({ id, name, state, verifiedAt, blocksFirstDay }));
  },
});

registerTool({
  ...self, name: 'onboarding_my_help',
  description: 'Check your own nonprivate onboarding help status by requestId or list recent requests. No request text, messages, private accommodations or staff queue. Use nextOffset for further results.',
  input: { requestId: z.string().uuid().optional(), offset: z.number().int().min(0).max(2147483647).optional() },
  async handler({ requestId, offset = 0 }, { principal, db }) {
    const h = onbHelpRequests;
    const rows = await db.select({ id: h.id, category: h.category, urgency: h.urgency, status: h.status, createdAt: h.createdAt, updatedAt: h.updatedAt })
      .from(h).where(and(eq(h.userId, principal.userId), eq(h.isPrivate, false),
        inArray(h.category, ['App access', 'Lesson or quiz', 'Equipment or tools', 'Field question', 'Schedule', 'Other']),
        requestId ? eq(h.id, requestId) : undefined))
      .orderBy(desc(h.createdAt), desc(h.id)).limit(51).offset(requestId ? 0 : offset);
    if (requestId && !rows.length) throw notFound('Help request not found.');
    return { requests: rows.slice(0, 50), nextOffset: rows.length > 50 ? offset + 50 : null };
  },
});

registerTool({
  ...self, name: 'onboarding_library_search',
  description: 'Find technician training only by title, topic or summary. Owner approval applies to that training version only. Use onboarding_procedure_get for Field Procedures. Follow nextOffset for more.',
  input: { q: z.string().trim().max(80).optional(), offset: z.number().int().min(0).max(2147483647).optional() },
  async handler({ q, offset = 0 }, { db }) {
    const items = (await libraryItems(db, q)).filter(i => libraryKinds.has(i.kind) && safeText([i.title, i.topic, i.summary].join(' ')));
    return { purpose: 'training', items: items.slice(offset, offset + 30), nextOffset: items.length > offset + 30 ? offset + 30 : null };
  },
});

registerTool({
  ...self, name: 'onboarding_library_get',
  description: 'Read technician training by itemId. Even approved training cannot replace an approved field procedure. Use onboarding_procedure_get for current instructions. Quizzes and scenarios return summaries only. No answer keys, grading material or private links.',
  input: { itemId: z.string().uuid() },
  async handler({ itemId }, { db }) {
    const entry = await libraryItem(db, itemId);
    const { kind, topic, title, summary, estimatedMinutes, ownerApproved, version } = entry;
    const blocks = kind === 'lesson' ? entry.blocks.flatMap<string>(b => {
      if (b.type === 'text' || b.type === 'callout') return [b.md];
      if (b.type === 'checklist') return b.items.map(i => i.text);
      if (b.type === 'steps') return b.items.map(i => i.title + '\n' + i.md);
      return [];
    }) : [];
    if (!libraryKinds.has(kind) || !safeText([title, topic, summary, ...blocks].join(' '))) throw notFound('Training library entry not found.');
    return { purpose: 'training', itemId, kind, topic, title, summary, estimatedMinutes, ownerApproved, version, blocks,
      reviewedAt: entry.reviewedAt, ownerApprovedAt: entry.ownerApprovedAt, legacyUnverified: entry.legacyUnverified };
  },
});

registerTool({
  ...self, name: 'onboarding_procedure_get',
  description: 'Read Field Procedures from the current Notion crew guides. Only an approved procedure includes steps. Stop on missing, stale or unapproved and ask the owner. Never substitute training, cached instructions or draft pages. Read-only. This grants no authority to act.',
  input: { topic: procedureTopic.describe('Use kickoff for Start a job, equipment for Prepare equipment or daily_report for Finish the day.') },
  async handler({ topic }, { db }) { return getProcedure(db, topic); },
});
