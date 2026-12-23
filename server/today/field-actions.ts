import { runsJobs } from '@shared/lifecycle';
import { TODAY_ROLES, type TodayCard, type TodayCardItem } from '@shared/today';
import { canSeeKickoff, canSeeOwnDecisions, kickoffOwnedQueue, kickoffQueue } from '../lifecycle/kickoff';
import { fieldReader } from '../lifecycle/visit-checks';
import { visitQueue } from '../lifecycle/visits';
import { listOpenPunch, readsHandover } from '../money/handover';
import { projectAccess, warehouseToday } from '../purchasing/fulfillment';
import { connected } from '../purchasing/fulfillment-data';
import { registerTodayProvider, type TodayContext } from './registry';

interface Task {
  id: string;
  job: string;
  action: string;
  due: string | null;
  href: string;
  owner?: string | null;
  urgent?: boolean;
  reviewReply?: boolean;
}

// A reminder is a projection of a live source. Resolve it there once. Empty
// cards are quiet on a phone. Answer an explicit agent read with a real count.
function actions({ principal, today }: TodayContext, title: string, tasks: Task[]): Omit<TodayCard, 'id'> | null {
  if (!tasks.length && principal.via !== 'token') return null;
  const order = (t: Task) => (t.urgent || t.reviewReply || (t.due && t.due < today) ? 0 : t.due === today ? 1 : 2);
  tasks.sort(
    (a, b) =>
      order(a) - order(b) ||
      (a.due ?? '').localeCompare(b.due ?? '') ||
      a.job.localeCompare(b.job) ||
      a.id.localeCompare(b.id),
  );
  const items = tasks.map((task): TodayCardItem => ({
    id: task.id,
    title: task.job,
    href: task.href,
    subtitle: [task.action, task.owner].filter(Boolean).join(' · '),
    badge:
      task.due && task.due < today ? 'Overdue' : task.reviewReply ? 'Reply' : task.urgent ? 'Blocked' : task.due === today ? 'Today' : task.due,
    tone: order(task) === 0 ? 'attention' : 'default',
  }));
  return {
    title,
    count: items.length,
    items,
    empty: 'Nothing due right now.',
    tone: items.some((i) => i.tone === 'attention') ? 'attention' : 'default',
  };
}

registerTodayProvider({
  id: 'kickoff-decisions',
  roles: TODAY_ROLES,
  module: 'projects',
  order: 16,
  async load(ctx) {
    const { db, principal: p } = ctx;
    if (!canSeeKickoff(p) && !canSeeOwnDecisions(p)) return null;
    const rows = canSeeKickoff(p)
      ? await kickoffQueue(db, p.userId, p.isAdmin, ctx.today)
      : await kickoffOwnedQueue(db, p.userId, undefined, ctx.today);
    return actions(
      ctx,
      'Kickoff and open questions',
      rows.map(r => ({
        id: r.issueId ?? r.jobId,
        job: r.jobName,
        action: r.reviewReply ? 'Review reply · ' + r.action : r.waitingOn ? r.action + ' · Waiting on ' + r.waitingOn : r.action,
        reviewReply: r.reviewReply,
        owner: r.owner,
        due: r.dueDate,
        href: r.href,
      })),
    );
  },
});

registerTodayProvider({
  id: 'room-checks',
  roles: TODAY_ROLES,
  module: 'projects',
  order: 18,
  async load(ctx) {
    const { db, principal: p, today } = ctx;
    if (!fieldReader(p)) return null;
    const rows = await visitQueue(db, p.userId, p.isAdmin);
    return actions(
      ctx,
      'Room checks and returns',
      rows
        .filter((r) => !r.dueDate || r.dueDate <= today)
        .map((r) => ({
          id: r.issueId,
          job: r.jobName,
          action: r.action,
          owner: r.owner,
          due: r.dueDate,
          href: r.href,
        })),
    );
  },
});

registerTodayProvider({
  id: 'warehouse-work',
  roles: TODAY_ROLES,
  module: 'inventory',
  order: 21,
  async load(ctx) {
    const { db, principal: p } = ctx;
    if (!projectAccess(p) || !(await connected(db))) return null;
    const rows = await warehouseToday(db);
    return actions(
      ctx,
      'Warehouse and staging',
      rows.map((r, i) => ({
        id: r.itemId + '-' + i,
        job: r.project,
        action: [r.room, r.item, r.action].filter(Boolean).join(' · '),
        due: r.due,
        href: r.href,
      })),
    );
  },
});

registerTodayProvider({
  id: 'punch-work',
  roles: TODAY_ROLES,
  module: 'projects',
  order: 24,
  async load(ctx) {
    const { db, principal: p, today } = ctx;
    if (!readsHandover(p)) return null;
    const rows = await listOpenPunch(db, runsJobs(p) ? undefined : p.userId);
    return actions(
      ctx,
      'Handover and punch work',
      rows
        .filter((r) => r.blocking || r.dueDate <= today)
        .map((r) => ({
          id: r.id,
          job: r.jobName,
          action: r.action,
          owner: r.owner,
          due: r.dueDate,
          urgent: r.blocking,
          href: r.href,
        })),
    );
  },
});
