// Change-order approval requests (plan 5.5 "Send goes to Ben", LIF-044).
//
// When a change order is sent for approval it is locked as "Ready for Ben" and requestChangeOrderApproval()
// is called. The approvals inbox (plan 5.2) is built in parallel; until the lead wires it in, the default
// handler notifies admins (core notifications, which push to phones where push is set up) with a link to the
// job's Change orders tab, where admins approve or send it back.
//
// To wire the inbox: setChangeOrderApprovalHandler(async (db, co) => inboxPost(db, { type: 'change_order_send',
// dedupeKey: `change-order:${co.id}`, ... })). The inbox's answer should call decideChangeOrder() in
// server/lifecycle/change-orders.ts (approve | decline), which is what the job page's buttons use.
// Nothing here sends anything to the client.
import { and, eq, sql } from 'drizzle-orm';
import { roles, users, type ChangeOrder } from '@shared/schema';
import type { Db } from '../db';
import { notify } from '../platform/notifications';
import { totalsFor } from './change-orders';

export interface ApprovalRequest { co: ChangeOrder; jobName: string; customerName: string | null; totalCents: number; lines: number }
export type ChangeOrderApprovalHandler = (db: Db, req: ApprovalRequest) => Promise<{ channel: string; ref?: string }>;

export async function adminIds(db: Db): Promise<string[]> {
  const rows = await db.select({ id: users.id }).from(users).innerJoin(roles, eq(users.roleId, roles.id)).where(and(eq(roles.isAdmin, true), eq(users.isActive, true)));
  return rows.map((r) => r.id);
}

const money = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const notifyAdminsHandler: ChangeOrderApprovalHandler = async (db, r) => {
  await notify(db, {
    userIds: await adminIds(db), module: 'crm', kind: 'change_order_ready',
    title: `Change order ${r.co.seq} ready for you: ${r.jobName}`,
    body: `${r.customerName ? `${r.customerName} · ` : ''}${r.lines} line${r.lines === 1 ? '' : 's'}, ${money(r.totalCents)}. Approve it or send it back on the job.`,
    url: `/projects/${r.co.jobId}?tab=change-orders`, dedupeKey: `change-order-ready:${r.co.id}`,
  });
  return { channel: 'notification' };
};

let handler: ChangeOrderApprovalHandler = notifyAdminsHandler;

/** The inbox agent / lead wires the approvals inbox here. Pass null to go back to notifications. */
export function setChangeOrderApprovalHandler(h: ChangeOrderApprovalHandler | null) {
  handler = h ?? notifyAdminsHandler;
}

/** Called when a change order is locked as "Ready for Ben" (status `ready`). */
export async function requestChangeOrderApproval(db: Db, co: ChangeOrder) {
  const [job] = (await db.execute(sql`select p.name, c.display_name from core.projects p left join core.customers c on c.id = p.customer_id where p.id = ${co.jobId}`)).rows as Array<Record<string, unknown>>;
  const t = await totalsFor(db, co);
  return handler(db, { co, jobName: String(job?.name ?? 'Job'), customerName: (job?.display_name as string | null) ?? null, totalCents: t.totalCents, lines: t.items.length });
}
