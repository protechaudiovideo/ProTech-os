// The payment-run rule from Notion "SnapAV (ADI) Dealer Ordering: How We Do It" (decision D-33):
// every open invoice due through the 15th of the following month is paid, and if the total is over $25,000 the
// run stops and Ben confirms. The Replit app pre-ticked only past-due invoices and had no ceiling.

export const CONFIRM_OVER_CENTS = 25_000_00;

/** yyyy-mm-dd of the 15th of the month after `today` (a local calendar date). */
export function payThroughDate(today: Date = new Date()): string {
  const y = today.getFullYear();
  const m = today.getMonth(); // 0-based; the following month is m + 1
  const next = new Date(y, m + 1, 15);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-15`;
}

/** SOP pre-selection: open invoices with a balance, due on or before the 15th of next month. Invoices without a due
 *  date are left for Ben to tick. */
export function sopPreselect<T extends { dueDate: string | null; balanceCents: number | null }>(invoices: T[], today: Date = new Date()): T[] {
  const through = payThroughDate(today);
  return invoices.filter((i) => !!i.dueDate && i.dueDate <= through && (i.balanceCents ?? 0) > 0);
}

export function needsBenConfirmation(totalCents: number): boolean {
  return totalCents > CONFIRM_OVER_CENTS;
}
