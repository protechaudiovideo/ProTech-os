import type { Express } from 'express4';
import type { Day } from '@shared/projects/daily-checklist';
import type { Principal } from '../access/permissions';
import { badRequest, conflict, notFound } from '../lib/http';
import { routeOperation } from './mcp-route-adapter';

// A daily update changes only one existing task or step. Never accept a replacement
// roster or new comments from the caller, or return author, link or attachment data.
export async function readDays(app: Express, principal: Principal, id: string) {
  const result = await routeOperation(app, 'GET', '/api/projects/:id/daily-checklist')(principal, { id }, {}) as {
    days: Day[]; workRelease?: 'pending_deposit' | 'released';
  };
  return { days: result.days, workRelease: result.workRelease };
}

export function daySummary(day: Day) {
  return {
    date: day.date, revision: day.revision, critical: day.critical, intent: day.intent,
    crew: day.crew.map(t => ({
      name: t.name, summary: t.summary,
      tasks: t.tasks.map(task => ({
        id: task.id, text: task.text, done: task.done, warning: task.warning, commentCount: task.comments.length,
        steps: task.steps.map(s => ({ id: s.id, text: s.text, done: s.done, commentCount: s.comments.length })),
      })),
    })),
  };
}

export async function setDailyTask(app: Express, principal: Principal, id: string,
  input: { date: string; revision: number; rowId: string; done: boolean }) {
  const day = (await readDays(app, principal, id)).days.find(d => d.date === input.date);
  if (!day) throw notFound('No checklist for that day.');
  if (day.revision !== input.revision) throw conflict('The day changed. Read it again.');
  const crew = structuredClone(day.crew);
  const matches = crew.flatMap(t => t.tasks.flatMap(task => [task, ...task.steps])).filter(s => s.id === input.rowId);
  if (matches.length !== 1) throw badRequest('Choose one current task or step ID.');
  const row = matches[0]!;
  if (row.done === input.done) return { ...input, changed: false };
  row.done = input.done;
  const saved = await routeOperation(app, 'PUT', '/api/projects/:id/daily-checklist')(principal, { id }, {
    date: day.date, revision: input.revision, intent: day.intent, critical: day.critical, crew,
  }) as Day;
  return { ...input, revision: saved.revision, changed: true };
}
