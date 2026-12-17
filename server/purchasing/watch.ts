// Things purchasing watches by itself (PUR-100..PUR-104): an install date that moved while orders were open
// (plan 5.4 step 8, the Emil job), the daily shortage refresh, and the payment-run proposal on the 16th. Plus the
// job summary's "orders" count and the Today summary the Today page (plan 5.2) reads through purchasingToday().
import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import { jobFlags, purchaseOrders, purchaseRequests, vendorEmails } from '@shared/schema';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { notify } from '../platform/notifications';
import { registerJob } from '../platform/jobs';
import { registerJobCount } from '../spine/summary';
import { getBusinessRules } from '../rules/store';
import { addDays, loadJobs, niceDate, todayLocal } from './context';
import { addEvent, OPEN_ORDER_STATUSES, orderTitle, purchasingRecipients } from './orders';
import { syncShortageRequests } from './shortage';
import { proposePaymentRun } from './payments';

type Row = Record<string, unknown>;

/**
 * Compares each job's install date with the one seen last time. When it moved and the job has open orders, every
 * open order is flagged ("install date moved: check delivery timing") and Ben and Mike are notified once.
 */
export async function checkInstallDateMoves(db: Db): Promise<{ moved: number; flaggedOrders: number }> {
  const rows = (await db.execute(sql`
    select p.id, to_char(p.project_date, 'YYYY-MM-DD') as install_date, p.core_project_id, f.project_id as has_flags, to_char(f.last_install_date, 'YYYY-MM-DD') as last_install_date
    from projects.projects p
    left join purchasing.job_flags f on f.project_id = p.id
    where exists (select 1 from purchasing.orders o where o.project_id = p.id)`)).rows as Row[];
  let moved = 0, flaggedOrders = 0;
  for (const r of rows) {
    const projectId = String(r.id);
    const current = (r.install_date as string | null) ?? null;
    const last = (r.last_install_date as string | null) ?? null;
    if (!r.has_flags) {
      await db.insert(jobFlags).values({ projectId, coreProjectId: (r.core_project_id as string | null) ?? null, lastInstallDate: current }).onConflictDoNothing();
      continue;
    }
    if (current === last) continue;
    await db.update(jobFlags).set({ lastInstallDate: current, previousInstallDate: last, installDateMovedAt: last ? new Date() : null, updatedAt: new Date() }).where(eq(jobFlags.projectId, projectId));
    if (!last) continue; // a date set for the first time is not a move
    moved++;
    const open = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.projectId, projectId), inArray(purchaseOrders.status, [...OPEN_ORDER_STATUSES])));
    const note = `Install date moved from ${niceDate(last)} to ${current ? niceDate(current) : 'no date'}: check delivery timing and the ship-to.`;
    for (const o of open) {
      await db.update(purchaseOrders).set({ dateMovedAt: new Date(), dateMovedNote: note, installDate: current, updatedAt: new Date() }).where(eq(purchaseOrders.id, o.id));
      await addEvent(db, o.id, 'install_date_moved', { name: 'Purchasing check', kind: 'system' }, note);
      flaggedOrders++;
    }
    if (open.length) {
      await notify(db, {
        userIds: await purchasingRecipients(db, { editors: true }), module: 'purchasing', kind: 'install_date_moved',
        title: `Install date moved for ${open[0]!.customerName ?? open[0]!.jobName ?? 'a job'}: ${open.length} open ${open.length === 1 ? 'order' : 'orders'}`,
        body: `${note} ${open.map((o) => orderTitle(o)).join('; ')}`.slice(0, 500), url: `/purchasing/orders?flag=date_moved`, dedupeKey: `purchasing:date-moved:${projectId}:${current ?? 'none'}`,
      });
    }
  }
  return { moved, flaggedOrders };
}

/** Clears a date-move flag once someone has looked. */
export async function clearDateMoved(db: Db, orderId: string, actorName: string) {
  const [row] = await db.update(purchaseOrders).set({ dateMovedAt: null, updatedAt: new Date() }).where(eq(purchaseOrders.id, orderId)).returning();
  if (row) await addEvent(db, orderId, 'date_move_checked', { name: actorName, kind: 'person' }, `${actorName} checked the order against the new install date.`);
  return row;
}

/** Shortage requests for every active job (daily, and when To order is opened). */
export async function refreshAllShortages(db: Db) {
  const rules = await getBusinessRules(db);
  let added = 0;
  for (const job of await loadJobs(db)) added += (await syncShortageRequests(db, job, rules)).added;
  return added;
}

registerJob({
  name: 'purchasing-daily',
  schedule: '37 10 * * *',
  leaseSeconds: 280,
  async run({ db }) {
    const moves = await checkInstallDateMoves(db);
    const added = await refreshAllShortages(db);
    return `install dates moved: ${moves.moved} (${moves.flaggedOrders} orders flagged); new shortage requests: ${added}`;
  },
});

registerJob({
  name: 'purchasing-payment-run',
  schedule: '13 12 16 * *',
  leaseSeconds: 120,
  async run({ db }) {
    const today = todayLocal();
    if (!today.endsWith('-16')) return 'The monthly payment proposal runs on the 16th in New York.';
    const run = await proposePaymentRun(db, { name: 'Payment run check', kind: 'system' }, today);
    return `Proposal for ${run.runDate}: ${run.status}, ${run.lines.length} lines, ${run.warnings.length} warnings${run.overStop ? ' (over the stop)' : ''}. No payment submitted.`;
  },
});

registerJobCount('orders', async (db, job) => {
  const [r] = (await db.execute(sql`select count(*)::int as n from purchasing.orders where core_project_id = ${job.id} and status <> 'cancelled'`)).rows as Row[];
  return Number(r?.n ?? 0);
});

/**
 * What the Today page shows for purchasing (plan 5.2). Ben: orders waiting for his yes, differences to look at,
 * orders GrokBot could not place, moved install dates. Mike: the same without approvals, plus what is due to
 * order this week and deliveries waiting to be checked in. No money in it.
 */
export async function purchasingToday(db: Db, p: Principal) {
  const today = todayLocal();
  const count = async (where: ReturnType<typeof sql>) => Number((((await db.execute(sql`select count(*)::int as n from purchasing.orders where ${where}`)).rows[0]) as Row | undefined)?.n ?? 0);
  const [needsApproval, mismatches, failed, dateMoved, unmatchedEmails] = await Promise.all([
    count(sql`status = 'needs_approval'`),
    count(sql`mismatch_status = 'open'`),
    count(sql`status = 'failed'`),
    count(sql`date_moved_at is not null and status in ('prepared','needs_approval','approved','claimed','placed','shipped','partial','failed')`),
    db.select({ n: sql<number>`count(*)::int` }).from(vendorEmails).where(eq(vendorEmails.status, 'unmatched')).then((r) => r[0]?.n ?? 0),
  ]);
  const dueSoon = await db.select({ n: sql<number>`count(*)::int` }).from(purchaseRequests)
    .where(and(eq(purchaseRequests.status, 'open'), lte(purchaseRequests.neededBy, addDays(today, 7)))).then((r) => r[0]?.n ?? 0);
  const flagged = await db.select({ n: sql<number>`count(*)::int` }).from(purchaseRequests).where(eq(purchaseRequests.status, 'flagged')).then((r) => r[0]?.n ?? 0);
  const deliveredWaiting = Number((((await db.execute(sql`select count(distinct o.id)::int as n from purchasing.orders o join purchasing.shipments s on s.order_id = o.id
    where s.status = 'delivered' and o.status in ('placed','shipped','partial')`)).rows[0]) as Row | undefined)?.n ?? 0);
  const cards = [
    ...(p.isAdmin ? [{ key: 'needs_approval', label: "Orders waiting for Ben's approval", count: needsApproval, href: '/purchasing/orders?status=needs_approval' }] : []),
    { key: 'mismatches', label: 'Orders that differ from what was approved', count: mismatches, href: '/purchasing/orders?flag=mismatch' },
    { key: 'failed', label: 'Orders GrokBot could not place', count: failed, href: '/purchasing/orders?status=failed' },
    { key: 'date_moved', label: 'Open orders whose install date moved', count: dateMoved, href: '/purchasing/orders?flag=date_moved' },
    { key: 'due_soon', label: 'Items to order this week', count: dueSoon, href: '/purchasing' },
    { key: 'flagged', label: 'Items technicians flagged as needed', count: flagged, href: '/purchasing' },
    { key: 'delivered', label: 'Deliveries to check in', count: deliveredWaiting, href: '/purchasing/orders?status=shipped' },
    { key: 'vendor_emails', label: 'Vendor emails to review', count: unmatchedEmails, href: '/purchasing/inbox' },
  ];
  return { cards: cards.filter((c) => c.count > 0), all: cards };
}

