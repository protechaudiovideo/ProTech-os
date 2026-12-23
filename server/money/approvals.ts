// Invoice approval before sending, and recording invoices and payments (MNY-021..MNY-024).
//
// When a milestone passes the pre-send check, requestInvoiceApproval() is called. The approvals inbox (plan 5.2)
// is built in parallel; until the lead wires it in, the default handler notifies admins with a link to the job's
// Invoices tab, where an admin approves or sends it back (a temporary admin action on that tab).
//
// To wire the inbox at merge: setInvoiceApprovalHandler(async (db, r) => postInboxItem(db, { type: 'invoice_send',
// dedupeKey: `invoice:${r.milestone.id}`, ... })). The inbox's answer calls decideInvoiceApproval(db, id,
// 'approve' | 'decline', userId, note), which is what the Invoices tab's buttons use.
// Nothing here sends an invoice: D-Tools / QuickBooks stay the invoice author; a person records the number.
import { sql } from 'drizzle-orm';
import { inboxItems, type InvoiceMilestone } from '@shared/schema';
import { expireInboxItems } from '../inbox/store';
import type { Db } from '../db';
import { conflict } from '../lib/http';
import { notify } from '../platform/notifications';
import { notifySlack } from '../integrations/slack';
import { depositCustomerMatches } from '../projects/accepted-plan';
import { addTimeline } from '../crm/timeline';
import { adminIds } from '../lifecycle/approvals';
import { localDate, updateLifecycle } from '../lifecycle/store';
import { loadMilestone, requireEarned, updateMilestone } from './milestones';

type Row = Record<string, unknown>;
export interface InvoiceApprovalRequest { milestone: InvoiceMilestone; jobName: string; customerName: string | null; amountCents: number }
export type InvoiceApprovalHandler = (db: Db, req: InvoiceApprovalRequest) => Promise<{ channel: string; ref?: string }>;

const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function jobNames(db: Db, jobId: string) {
  const [j] = (await db.execute(sql`select p.name, c.display_name from core.projects p left join core.customers c on c.id = p.customer_id where p.id = ${jobId}`)).rows as Row[];
  return { jobName: String(j?.name ?? 'Job'), customerName: (j?.display_name as string | null) ?? null };
}

export const notifyAdminsInvoiceHandler: InvoiceApprovalHandler = async (db, r) => {
  await notify(db, {
    userIds: await adminIds(db), module: 'crm', kind: 'invoice_approval',
    title: `Invoice ready for you: ${r.customerName ? `${r.customerName} · ` : ''}${r.milestone.label}`,
    body: `${r.jobName}: ${r.milestone.label} (${Number(r.milestone.percent)}%), ${usd(r.amountCents)}. The pre-send check passed. Approve it or send it back on the job.`,
    url: `/projects/${r.milestone.jobId}?tab=invoices`, dedupeKey: `invoice-approval:${r.milestone.id}:${r.milestone.approvalRequestedAt?.getTime() ?? 0}`,
  });
  return { channel: 'notification' };
};

let invoiceHandler: InvoiceApprovalHandler = notifyAdminsInvoiceHandler;
/** The lead wires the approvals inbox here at merge. Pass null to go back to notifications. */
export function setInvoiceApprovalHandler(h: InvoiceApprovalHandler | null) {
  invoiceHandler = h ?? notifyAdminsInvoiceHandler;
}

// The original missing-information task is separate from an approval. Never
// answer the approval, close a partial payment, or touch another job's tasks.
async function closeDepositCheck(db: Db, m: InvoiceMilestone, reason: string) {
  if (m.trigger !== 'acceptance' || m.archivedAt) return;
  await expireInboxItems(db, sql`
    ${inboxItems.dedupeKey} = ${'automation:deposit-check:' + m.id}
    and ${inboxItems.type} = 'action_item' and ${inboxItems.source} = 'automations'
    and ${inboxItems.coreProjectId} = ${m.jobId} and ${inboxItems.data}->>'milestoneId' = ${m.id}
    and exists (select 1 from core.projects p where p.id = ${m.jobId}
      and p.customer_id is not distinct from ${inboxItems.customerId})`, reason);
}

/** Called when a milestone that passed the pre-send check is sent for approval (approval status `pending`). */
export async function requestInvoiceApproval(db: Db, milestone: InvoiceMilestone) {
  const names = await jobNames(db, milestone.jobId);
  const sent = await invoiceHandler(db, { milestone, ...names, amountCents: milestone.amountCents });
  if (milestone.approvalStatus === 'pending') {
    await closeDepositCheck(db, milestone, 'The deposit passed the checks and went to the owner for review.');
  }
  return sent;
}

type ApprovedListener = (db: Db, milestone: InvoiceMilestone, userId: string) => Promise<void>;
const approvedListeners: ApprovedListener[] = [];
/** Runs after Ben approves a milestone (payments: its ProTech OS invoice, if any, is then emailed with its pay link). */
export function onMilestoneApproved(fn: ApprovedListener) {
  approvedListeners.push(fn);
}

/** Ben's answer (the Invoices tab or the inbox). Approving a milestone that has a ProTech OS invoice sends that invoice. */
export async function decideInvoiceApproval(db: Db, id: string, decision: 'approve' | 'decline', userId: string, note: string | null) {
  const m = await loadMilestone(db, id);
  if (m.approvalStatus !== 'pending') throw conflict('This invoice is not waiting for approval.', 'not_pending');
  if (decision === 'approve') await requireEarned(db, m);
  const row = await updateMilestone(db, id, decision === 'approve'
    ? { approvalStatus: 'approved', approvedAt: new Date(), approvedById: userId, approvalNote: note }
    : { approvalStatus: 'declined', approvedAt: null, approvedById: userId, approvalNote: note });
  if (decision === 'approve') {
    for (const fn of approvedListeners) {
      try { await fn(db, row, userId); } catch (err) { console.error('invoice approval listener failed', err); }
    }
  }
  return loadMilestone(db, id);
}

/** Records a payment (by a person, or matched from QuickBooks) and posts "payment received" to Slack (gated). */
export async function recordPayment(db: Db, m: InvoiceMilestone, input: { paidOn?: string | null; amountCents?: number | null; ref?: string | null; source: 'manual' | 'qbo' | 'stripe'; actorUserId: string | null }) {
  if (m.paidAt) return m;
  const paidAt = input.paidOn ? new Date(`${input.paidOn}T17:00:00Z`) : new Date();
  const row = await updateMilestone(db, m.id, { paidAt, paidCents: input.amountCents ?? m.amountCents, paidSource: input.source, paymentRef: input.ref ?? null });
  const [j] = (await db.execute(sql`select p.name, p.customer_id, c.display_name, ${depositCustomerMatches(sql`p.id`)} as matches
    from core.projects p left join core.customers c on c.id = p.customer_id where p.id = ${m.jobId}`)).rows as Row[];
  // A delayed transfer can settle after reassignment. Keep the ledger evidence
  // but never attribute it to the new customer or release that customer's job.
  if (j?.matches === false) return row;
  if (row.paidAt && row.amountCents > 0 && (row.paidCents ?? 0) >= row.amountCents) {
    await closeDepositCheck(db, row, 'The deposit was paid in full.');
  }
  if (j?.customer_id) {
    await addTimeline(db, {
      customerId: String(j.customer_id), projectId: m.jobId, kind: 'note', module: 'money', sourceRef: `payment:${m.id}`,
      title: `Payment received: ${m.label}`, body: `${String(j.name)}${m.invoiceNumber ? `, invoice ${m.invoiceNumber}` : ''}${input.source === 'qbo' ? ' (from QuickBooks)' : input.source === 'stripe' ? ' (paid online)' : ''}`,
      actorUserId: input.actorUserId,
    });
  }
  // The deposit paid = "Deposit cleared" on the job (one flag for the stage bar and Purchasing's gate, PUR-004).
  if (m.trigger === 'acceptance') {
    await updateLifecycle(db, m.jobId, input.actorUserId, (life) => (life.stageConfirmations.deposit_cleared ? {} : {
      stageConfirmations: { ...life.stageConfirmations, deposit_cleared: { at: paidAt.toISOString(), byId: input.actorUserId, byName: 'Invoicing', depositCustomerId: j?.customer_id ? String(j.customer_id) : null, note: `${m.label} paid${m.invoiceNumber ? `, invoice ${m.invoiceNumber}` : ''}` } },
    }));
  }
  await notifySlack(db, 'payment_received', {
    customerName: (j?.display_name as string | null) ?? null, jobName: (j?.name as string | null) ?? null, amountCents: row.paidCents,
    invoiceNumber: m.invoiceNumber, url: `/projects/${m.jobId}?tab=invoices`, dedupeKey: `payment:${m.id}`,
    note: `${m.label} (${Number(m.percent)}%) paid ${localDate(paidAt)}`,
  });
  return row;
}
