import { calculateQuote } from '@shared/proposals/calc';
import { ACTIVE_STAGES, OPPORTUNITY_STAGES, type OpportunityStage } from '@shared/proposals/constants';
import { compareDateOnly } from '@shared/proposals/dates';
import type { Project, Quote, Task, Workspace } from '@shared/proposals/schemas';

/** Shared, reconciled metrics used by the dashboard and directory filters. */
export function quoteTotal(q: Quote): number {
  try {
    return calculateQuote(q).totalCents;
  } catch {
    return 0;
  }
}

export function isQuoteExpired(q: Quote, today: string): boolean {
  return q.status !== 'accepted' && !!q.expiresOn && compareDateOnly(q.expiresOn, today) < 0;
}

export function pipeline(ws: Workspace) {
  const active = ws.opportunities.filter((o) => (ACTIVE_STAGES as readonly string[]).includes(o.stage));
  const byStage = Object.fromEntries(
    OPPORTUNITY_STAGES.map((s) => {
      const list = ws.opportunities.filter((o) => o.stage === s);
      return [s, { count: list.length, budgetCents: list.reduce((a, o) => a + o.budgetCents, 0) }];
    }),
  ) as Record<OpportunityStage, { count: number; budgetCents: number }>;
  return { activeCount: active.length, activeBudgetCents: active.reduce((a, o) => a + o.budgetCents, 0), byStage };
}

export function presentedAwaiting(ws: Workspace) {
  const list = ws.quotes.filter((q) => q.status === 'presented');
  return { count: list.length, valueCents: list.reduce((a, q) => a + quoteTotal(q), 0), list };
}

export function bookedValue(ws: Workspace) {
  return ws.projects.reduce((a, p) => a + p.contractCents, 0);
}

export interface TaskRef {
  task: Task;
  project: Project;
  overdue: boolean;
}

/** Incomplete tasks on non-complete projects: dated tasks by due date (overdue first naturally), then undated. */
export function upcomingTasks(ws: Workspace): TaskRef[] {
  const refs: TaskRef[] = [];
  for (const p of ws.projects) {
    if (p.status === 'complete') continue;
    for (const t of p.tasks) if (!t.done) refs.push({ task: t, project: p, overdue: !!t.dueDate && compareDateOnly(t.dueDate, ws.today) < 0 });
  }
  return refs.sort((a, b) => {
    if (a.task.dueDate && b.task.dueDate) return compareDateOnly(a.task.dueDate, b.task.dueDate);
    if (a.task.dueDate) return -1;
    if (b.task.dueDate) return 1;
    return a.task.createdAt.localeCompare(b.task.createdAt);
  });
}

export function projectProgress(p: Project) {
  const total = p.tasks.length;
  const done = p.tasks.filter((t) => t.done).length;
  return { total, done, percent: total === 0 ? 0 : Math.round((done / total) * 100) };
}

export function nextTask(p: Project): Task | null {
  const open = p.tasks.filter((t) => !t.done);
  const dated = open.filter((t) => t.dueDate).sort((a, b) => compareDateOnly(a.dueDate, b.dueDate));
  return dated[0] ?? open[0] ?? null;
}
