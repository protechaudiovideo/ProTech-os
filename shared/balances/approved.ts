import type { PaymentRun } from '../schema/purchasing';
import type { SiteView } from './types';
import { PAYMENT_MAX_AGE_MS, paymentPlanMismatch, summarizePaymentRun } from './plan';
import { CONFIRM_OVER_CENTS } from './sop';

type Proposal = Pick<PaymentRun, 'status' | 'runDate' | 'throughDate' | 'lines' | 'warnings' | 'overStop'> & { createdAt: Date | string };
type Snapshot = Pick<SiteView, 'id' | 'status' | 'data' | 'fetchedAt'>;

/** Most recent 16th in the business time zone. A proposal for a future cycle can only be previewed. */
export function currentPaymentCycle(now = Date.now()): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const cycle = new Date(today.slice(0, 7) + '-16T12:00:00Z');
  if (today.slice(-2) < '16') cycle.setUTCMonth(cycle.getUTCMonth() - 1);
  return cycle.toISOString().slice(0, 10);
}

export function checkRunSnapshot(run: Proposal, site: Snapshot, now = Date.now()): string | null {
  if (run.status !== 'approved') return 'Approve the current proposal before checkout.';
  if (run.runDate !== currentPaymentCycle(now)) return 'Choose the current payment cycle and prepare a new proposal.';
  const end = new Date(run.runDate + 'T12:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1, 15);
  if (end.toISOString().slice(0, 10) !== run.throughDate) return 'The due date window changed. Prepare a new proposal.';
  const age = now - new Date(run.createdAt).getTime();
  if (!Number.isFinite(age) || age < 0 || age > PAYMENT_MAX_AGE_MS) return 'This proposal expired. Refresh balances and prepare a new proposal.';
  const plans = summarizePaymentRun(run.lines, run.warnings);
  if (run.overStop || plans.reduce((t, plan) => t + plan.totalCents, 0) > CONFIRM_OVER_CENTS) return 'This run exceeds the $25,000 limit. Review it manually.';
  const plan = plans.find((p) => p.siteId === site.id);
  if (!plan || plan.held) return plan?.warnings[0] || 'This vendor is on hold.';
  return paymentPlanMismatch(run.lines, site, run.throughDate, now);
}
