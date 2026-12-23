// Change orders ↔ the inbox (TOD-025). "Send for approval" on a job posts a change_order_send item for Ben
// (requestChangeOrderApproval, server/lifecycle/approvals.ts); answering it approves the change order or sends it back
// (decideChangeOrder), exactly like the job page's buttons. Deciding on the job page settles the inbox item.
// Nothing is sent to the client from either place.
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { setChangeOrderApprovalHandler, type ChangeOrderApprovalHandler } from '../lifecycle/approvals';
import { decideChangeOrder } from '../lifecycle/change-orders';
import { postInboxItem, registerInboxHandler, settleInboxByKey, type InboxActor } from './store';

export const CHANGE_ORDER_HANDLER = 'lifecycle.change_order';
export const changeOrderKey = (coId: string) => `change-order:${coId}`;

const money = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

registerInboxHandler(CHANGE_ORDER_HANDLER, async ({ db, item, outcome, actor, answer }) => {
  if (actor.kind !== 'person' || !actor.id) return { ok: false, error: 'Approve change orders signed in as yourself.' };
  const note = /^(approve|decline)$/i.test(answer) ? null : answer.slice(0, 500);
  await decideChangeOrder(db, String(item.data.changeOrderId), outcome === 'approved' ? 'approve' : 'decline', actor.id, note);
});

export const inboxChangeOrderHandler: ChangeOrderApprovalHandler = async (db, r) => {
  const [job] = (await db.execute<{ customer_id: string | null }>(sql`select customer_id from core.projects where id = ${r.co.jobId}`)).rows;
  const field = r.co.field;
  const courtesy = field?.kind === 'courtesy';
  const { item } = await postInboxItem(db, {
    type: 'change_order_send', dedupeKey: changeOrderKey(r.co.id), customerId: job?.customer_id ?? null, coreProjectId: r.co.jobId,
    title: (field ? `${courtesy ? 'No-charge request' : field.discountCents ? 'Discount request' : 'Field exception'} for ${r.jobName}` :
      `Change order for ${r.jobName}: ${money(r.totalCents)}`).slice(0, 300),
    body: courtesy ? 'Review the work and cost on the job. Approval records a private courtesy only. No bill or client message.' :
      'Check the scope and price on the job. Approval lets the team share it for signature. Extra work stays on hold until signed.',
    evidenceUrl: `/projects/${r.co.jobId}?tab=change-orders`, source: 'lifecycle', createdBy: 'Change orders',
    onAnswer: CHANGE_ORDER_HANDLER, data: { changeOrderId: r.co.id },
  });
  return { channel: 'inbox', ref: item.id };
};

setChangeOrderApprovalHandler(inboxChangeOrderHandler);

/** The job page decided it: the inbox item is settled with the same outcome (its handler does not run again). */
export async function settleChangeOrderItem(db: Db, coId: string, decision: 'approve' | 'decline', actor: InboxActor) {
  return settleInboxByKey(db, changeOrderKey(coId), decision === 'approve' ? 'Approve' : 'Decline', actor, decision === 'approve' ? 'approved' : 'declined');
}
