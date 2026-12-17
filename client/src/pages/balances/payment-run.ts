import { useQuery } from '@tanstack/react-query';
import { checkRunSnapshot } from '@shared/balances/approved';
import { summarizePaymentRun, type VendorPlan } from '@shared/balances/plan';
import type { SiteView } from '@shared/balances/types';
import type { PaymentRun } from '@shared/schema/purchasing';

type Run = Pick<PaymentRun, 'id' | 'status' | 'lines' | 'throughDate' | 'warnings' | 'runDate' | 'overStop'> & { createdAt: string };

export interface ApprovedCheckout {
  id: string;
  plan: VendorPlan;
}

/** A URL identifies a proposal to verify. It cannot choose the card, amount or invoices. */
export function useRunReview(runId: string | null, site: SiteView | undefined, refreshing: boolean) {
  const query = useQuery<{ items: Run[] }>({
    queryKey: ['/api/purchasing/payment-runs'],
    enabled: runId !== null,
    refetchOnMount: 'always',
  });
  if (runId === null) return null;
  if (query.isError) return { reason: 'Could not verify approval. Reload the page before paying.' };
  if (query.isFetching || refreshing || !site) return { reason: 'Checking approval and account balances…' };
  const run = query.data?.items[0];
  if (!runId || !run || run.id !== runId || run.status !== 'approved') {
    return { reason: 'Only the latest approved payment run can be used. Review the current proposal in Purchasing.' };
  }
  const reason = checkRunSnapshot(run, site);
  if (reason) return { reason };
  const plan = summarizePaymentRun(run.lines, run.warnings).find((item) => item.siteId === site.id);
  if (!plan || plan.held || !plan.invoiceNumbers.length || plan.invoiceNumbers.some((n) => site.payBlocked.includes(n))) {
    return { reason: 'Check the payment history for this account before paying. Some invoices are missing or on hold.' };
  }
  if (plan.suggestedCard) {
    const cards = site.data?.paymentMethods.filter((card) => card.last4 === plan.suggestedCard);
    if (cards?.length !== 1 || !cards[0].rawValue) {
      return { reason: `Could not identify a single saved card ending in ${plan.suggestedCard}. Verify the card at ${site.name} and refresh balances.` };
    }
  }
  return { checkout: { id: run.id, plan }, reason: null };
}
