import { desc } from 'drizzle-orm';
import { paymentRuns } from '@shared/schema';
import { checkRunSnapshot } from '@shared/balances/approved';
import { summarizePaymentRun } from '@shared/balances/plan';
import type { PayRequest, SiteData, SiteId } from '@shared/balances/types';
import type { Db } from '../db';
import { conflict } from '../lib/http';
import { getSite } from './store';

/** Called with the vendor lease held, including immediately before the driver can submit. */
export async function checkApprovedRun(db: Db, site: SiteId, req: PayRequest) {
  if (!req.dryRun && !req.externalPaymentChecked) throw conflict('Check for a payment already submitted elsewhere before paying.');
  const [run] = await db.select().from(paymentRuns).orderBy(desc(paymentRuns.createdAt), desc(paymentRuns.id)).limit(1);
  if (!run || run.id !== req.paymentRunId) throw conflict('The proposal was replaced. Review the latest payment run.');
  const s = await getSite(db, site);
  const data = s.data as SiteData | null;
  const reason = checkRunSnapshot(run, {
    id: site, status: s.lastStatus === 'ok' ? 'ok' : 'error', fetchedAt: s.fetchedAt?.toISOString() ?? null, data,
  });
  if (reason || !data || s.queuedAt || s.hold) throw conflict(reason || 'Check the account and refresh its balance first.');
  const plan = summarizePaymentRun(run.lines, run.warnings).find((p) => p.siteId === site)!;
  const selected = new Set(req.invoiceNumbers);
  if (req.invoiceNumbers.length !== plan.invoiceNumbers.length || plan.invoiceNumbers.some((n) => !selected.has(n)) ||
      req.expectedTotalCents !== plan.invoicesCents || req.expectedChargeCents !== plan.totalCents) {
    throw conflict('The invoices or amounts differ from the approved proposal.');
  }
  if (plan.suggestedCard) {
    const cards = data.paymentMethods.filter((card) => card.last4 === plan.suggestedCard);
    if (cards.length !== 1 || !req.walletRawValue || cards[0]!.rawValue !== req.walletRawValue || cards[0]!.label !== req.cardLabel) {
      throw conflict('Verify the saved card for this payment before continuing.');
    }
  } else if (req.walletRawValue || req.cardLabel || req.cvv) {
    throw conflict('This proposal is covered by credits. No card is required.');
  }
}
