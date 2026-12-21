// Money (plan 5.7, closeout in 5.3; docs/features/money-service.md). Registers the job-summary counts, the stages it
// works out for the lifecycle ("Final invoice", "Service"), its scheduled jobs and exports the seams the lead wires.
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { invoiceMilestones } from '@shared/schema';
import { planTier } from '@shared/service';
import type { Db } from '../db';
import { registerJobCount } from '../spine/summary';
import { registerStageAuto } from '../lifecycle/stages';
import { activePlan } from '../service/plans';
import { jobRef } from '../lifecycle/store';
import { getCloseout } from './closeout';
import { finalMilestone } from './milestones';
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
  if (fm.paidAt) return { done: true, detail: `${fm.label} paid` };
  if (fm.invoicedAt) return { done: true, detail: `${fm.label} invoiced${fm.invoiceNumber ? ` (${fm.invoiceNumber})` : ''}` };
  return { done: false, blockers: [fm.triggeredAt ? `${fm.label} is due: run the pre-send check on the Invoices tab.` : 'Trigger the final invoice on the Closeout tab.'] };
});

// "Service" (lifecycle): done once the closeout's plan step is done (enrolled or declined), or the client has a plan.
registerStageAuto('service', async (db, jobId) => {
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
