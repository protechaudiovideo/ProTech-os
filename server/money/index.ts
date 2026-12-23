// Money (plan 5.7, closeout in 5.3; docs/features/money-service.md). Registers the job-summary counts, the stages it
// works out for the lifecycle ("Final invoice", "Service"), its scheduled jobs and exports the seams the lead wires.
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { invoiceMilestones } from '@shared/schema';
import { planTier } from '@shared/service';
import type { Db } from '../db';
import { registerJobCount } from '../spine/summary';
import { registerStageAuto } from '../lifecycle/stages';
import { handoverAtProperty, registeredSiteMatch, supportAtProperty } from '../service/sites';
import { activePlan } from '../service/plans';
import { jobRef } from '../lifecycle/store';
import { getCloseout } from './closeout';
import { finalMilestone, milestoneEvidence } from './milestones';
import './jobs';
import './automation';
import './today-cards';
import './tools';

const count = async (db: Db, q: SQL) => Number(((await db.execute(q)).rows[0] as { n?: number } | undefined)?.n ?? 0);

registerJobCount('invoiceMilestones', (db, job) => count(db, sql`select count(*)::int as n from core.invoice_milestones where job_id = ${job.id} and archived_at is null`));

// "Final invoice" (lifecycle): done once the final milestone is invoiced (or paid).
registerStageAuto('final_invoice', async (db, jobId) => {
  const ms = await db.select().from(invoiceMilestones).where(and(eq(invoiceMilestones.jobId, jobId), isNull(invoiceMilestones.archivedAt)));
  const fm = finalMilestone(ms);
  if (!fm) return null;
  if (fm.paidAt) return { done: true, detail: 'Final installment complete' };
  if (fm.invoicedAt) return { done: true, detail: 'Final installment sent' };
  const due = await milestoneEvidence(db, fm);
  return { done: false, blockers: [due.trigger === 'substantial_completion' && due.date
    ? 'The office can review the final installment.' : 'Confirm the installation, training and client handover in Closeout.'] };
});

// New handovers have direct evidence. Keep the older plan-based indicator only
// for legacy closeouts without a handover record.
registerStageAuto('service', async (db, jobId) => {
  const [handover] = (await db.execute(sql`select case when ${handoverAtProperty} then h.handover_on end handover_on,
    case when ${supportAtProperty} then h.support_on end support_on,h.support_owner,s.id site_id
    from core.job_handovers h join core.projects j on h.job_id=j.id left join core.job_closeout c on c.job_id=j.id
    left join core.service_sites s on s.id::text=c.register_synced->>'siteId' and ${registeredSiteMatch}
    where h.job_id=${jobId}`)).rows;
  if (handover) {
    const blockers:string[]=[];
    if (!handover.handover_on) blockers.push('Record the usable client handover.');
    if (!handover.site_id) blockers.push('Confirm the property and update the service register.');
    if (!handover.support_on || !handover.support_owner) blockers.push('Confirm who accepted responsibility for support.');
    return blockers.length ? {done:false,blockers} : {done:true,detail:'Support handoff confirmed'};
  }
  const c = await getCloseout(db, jobId);
  if (c.planDecision?.decision === 'declined') return { done: true, detail: `Service plan declined (${c.planDecision.byName})` };
  const job = await jobRef(db, jobId);
  const plan = await activePlan(db, job?.customerId ?? null, null, jobId);
  if (plan) return { done: true, detail: `${planTier(plan.tier)?.name ?? plan.tier} plan` };
  return { done: false, blockers: ['Enroll the client in a service plan, or record that they declined, on the Closeout tab.'] };
});

export { moneyRoutes } from './routes';
export { createMilestoneSchedule } from './milestones';
export { requestInvoiceApproval, setInvoiceApprovalHandler, decideInvoiceApproval, recordPayment } from './approvals';
export { invoicesDueCard, openTicketsCard, plansRenewingCard, openClocksCard, alertOpenClocks } from './today';
export { publicPayRoutes } from './pay-routes';
export { stripeWebhookRoutes, handleStripeEvent } from './webhooks';
export { issueInvoice, invoicePayUrl, issueChangeOrderInvoice } from './invoices-api';
export { runInvoiceAutomation } from './automation';
export { onInvoiceIssued, onPaymentRecorded, onPaymentChanged } from './events';
