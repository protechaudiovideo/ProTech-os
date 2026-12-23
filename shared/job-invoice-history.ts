/** A historical invoice is not payment evidence. Keep this separate from every
 * native total, balance, payment status and follow-up calculation. */
export type HistoricalInvoice = {
  number: string | null;
  date: string | null;
  amountCents: number | null;
  match: 'external' | 'possible_duplicate' | 'unmatched';
};
export type JobInvoiceHistory = {
  readOnly: true;
  needsReconciliation: boolean;
  warning: string;
  rows: HistoricalInvoice[];
};
export type ManualBillingReview = { revision: string; distinctCharge: true };
export type JobHistoryReview = JobInvoiceHistory & { revision: string };
