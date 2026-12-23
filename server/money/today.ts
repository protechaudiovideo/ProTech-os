// Today-page cards from money and service (plan 5.2; MNY-080). The lead registers these with the Today page at
// merge. Each returns plain rows; the caller decides who sees them:
//   invoicesDueCard   → only people who see business finances (seesFinances: admins, Account Balances users)
//   openTicketsCard   → Service "view"
//   plansRenewingCard → Service "manage" (prices only with seesMoney)
//   openClocksCard    → admins and Timeclock managers
// Open clocks (> 12 hours) also notify the worker and the admins (alertOpenClocks, hourly job).
import { and, isNull, sql } from 'drizzle-orm';
import { invoiceMilestones, invoiceSchedules } from '@shared/schema';
import { daysOverdue, milestoneStatus } from '@shared/money';
import { planTier, PRIORITY_LABELS, type TicketPriority } from '@shared/service';
import type { Db } from '../db';
import { notify } from '../platform/notifications';
import { adminIds } from '../lifecycle/approvals';
import { addDays, localDate } from '../lifecycle/store';
import { plansRenewing } from '../service/plans';
import { openTickets } from '../service/tickets';
import { dueDateFor, dueFacts } from './milestones';

type Row = Record<string, unknown>;

/** Milestones due within `days` or overdue, not paid. Amounts included: finance viewers only. */
export async function invoicesDueCard(db: Db, days = 7, today = localDate()) {
  return (await billingQueue(db, days, today)).due;
}

/** Use the same signed terms and room review for all installments on a job in this read. */
export async function billingQueue(db: Db, days = 7, today = localDate()) {
  const rows = await db.select().from(invoiceMilestones).where(and(isNull(invoiceMilestones.archivedAt), isNull(invoiceMilestones.paidAt)));
  const out = [];
  const review = [];
  const cache = new Map<string, Awaited<ReturnType<typeof dueFacts>>>();
  const byJob = new Map((await db.select().from(invoiceSchedules)).map(s => [s.jobId, s]));
  const flagged = new Set<string>();
  for (const m of rows.sort((a, b) => a.seq - b.seq)) {
    const facts = cache.get(m.jobId) ?? await dueFacts(db, m.jobId, byJob.get(m.jobId) ?? null);
    cache.set(m.jobId, facts);
    const { date: due, source, review: needsReview } = dueDateFor(m, facts);
    if (!due && needsReview && !flagged.has(m.jobId)) {
      const [j] = (await db.execute(sql`select name from core.projects where id = ${m.jobId}`)).rows as Row[];
      review.push({ id: m.id, jobId: m.jobId, title: String(j?.name ?? 'Job') + ' · ' + m.label, source, url: '/projects/' + m.jobId + '?tab=invoices' });
      flagged.add(m.jobId);
    }
    if (!due || due > addDays(today, days)) continue;
    const [j] = (await db.execute(sql`select p.name, c.display_name from core.projects p left join core.customers c on c.id = p.customer_id where p.id = ${m.jobId}`)).rows as Row[];
    out.push({
      milestoneId: m.id, jobId: m.jobId, jobName: String(j?.name ?? ''), customerName: (j?.display_name as string | null) ?? null, label: m.label,
      dueDate: due, status: milestoneStatus({ ...m, dueDate: due }, today), daysOverdue: m.invoicedAt ? daysOverdue(due, today) : 0, amountCents: m.amountCents,
      invoiced: !!m.invoicedAt, approvalStatus: m.approvalStatus, url: `/projects/${m.jobId}?tab=invoices`,
    });
  }
  return { due: out.sort((a, b) => a.dueDate.localeCompare(b.dueDate)), review };
}

export async function openTicketsCard(db: Db) {
  const rows = await openTickets(db);
  const names = new Map<string, string>();
  for (const r of (await db.execute(sql`select id, display_name from core.customers where id in (select customer_id from core.service_tickets where status in ('new', 'scheduled', 'in_progress', 'waiting'))`)).rows as Row[]) names.set(String(r.id), String(r.display_name));
  return rows.map((t) => ({
    id: t.id, number: t.number, title: t.title, priority: t.priority, priorityLabel: PRIORITY_LABELS[t.priority as TicketPriority] ?? t.priority, status: t.status,
    customerName: t.customerId ? names.get(t.customerId) ?? null : null, openedAt: t.createdAt, url: `/service/tickets/${t.id}`,
  }));
}

export async function plansRenewingCard(db: Db, days = 30) {
  const plans = await plansRenewing(db, days);
  const out = [];
  for (const p of plans) {
    const [c] = (await db.execute(sql`select display_name from core.customers where id = ${p.customerId}`)).rows as Row[];
    out.push({ id: p.id, customerName: String(c?.display_name ?? ''), tier: planTier(p.tier)?.name ?? p.tier, billingPeriod: p.billingPeriod, renewalDate: p.renewalDate, renewalApproval: p.renewalApproval, priceCents: p.priceCents, url: '/service/plans' });
  }
  return out;
}

/** Time entries still open after `hours` (default 12). */
export async function openClocksCard(db: Db, hours = 12, now = new Date()) {
  // Drizzle stores these zone-less timestamps as UTC. A raw Date parameter would
  // compare the host's local wall time to UTC and move the 12-hour reminder.
  const cutoff = new Date(now.getTime() - hours * 3600_000).toISOString();
  const rows = (await db.execute(sql`select te.id, te.user_id, te.clock_in_time, te.location_type, u.core_user_id,
      coalesce(nullif(u.display_name, ''), u.first_name || ' ' || u.last_name) as worker, p.name as project_name
    from timeclock.time_entries te join timeclock.users u on u.id = te.user_id left join timeclock.projects p on p.id = te.project_id
    where te.clock_out_time is null and te.clock_in_time < ${cutoff} order by te.clock_in_time`)).rows as Row[];
  return rows.map((r) => {
    const since = new Date(`${String(r.clock_in_time).replace(' ', 'T')}${/Z|[+-]\d\d:?\d\d$/.test(String(r.clock_in_time)) ? '' : 'Z'}`);
    const at = r.clock_in_time instanceof Date ? r.clock_in_time : since;
    return {
      entryId: String(r.id), worker: String(r.worker), coreUserId: r.core_user_id ? String(r.core_user_id) : null, locationType: String(r.location_type),
      projectName: r.project_name ? String(r.project_name) : null, clockedInAt: at.toISOString(), hoursOpen: Math.floor((now.getTime() - at.getTime()) / 3600_000),
      url: '/timeclock/admin/reports',
    };
  });
}

/** Notifies the worker (if they sign in to ProTech OS) and the admins once per open entry. Returns notifications made. */
export async function alertOpenClocks(db: Db, now = new Date()): Promise<number> {
  const open = await openClocksCard(db, 12, now);
  if (!open.length) return 0;
  const admins = await adminIds(db);
  let n = 0;
  for (const o of open) {
    const where = o.projectName ? ` (${o.projectName})` : '';
    n += await notify(db, {
      userIds: [...new Set([...admins, ...(o.coreUserId ? [o.coreUserId] : [])])], module: 'timeclock', kind: 'open_clock',
      title: `${o.worker} has been clocked in for ${o.hoursOpen} hours`,
      body: `Clocked in ${new Date(o.clockedInAt).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' })}${where}. Clock out, or fix the time with a time change.`,
      url: o.coreUserId ? '/timeclock' : '/timeclock/admin/reports', dedupeKey: `open-clock:${o.entryId}`,
    });
  }
  return n;
}

