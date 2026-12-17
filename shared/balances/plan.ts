// Assisted vendor payments. The proposal and the final review must use the same invoice and credit rules.
import type { PaymentRunLine } from '../schema/purchasing';
import { CONFIRM_OVER_CENTS } from './sop';
import { PAYABLE_SITES, SITE_NAMES, type SiteId, type SiteView } from './types';

export const PAYMENT_MAX_AGE_MS = 4 * 60 * 60 * 1000;

/** A display hint for one vendor's net payment. The operator still checks and selects a saved card. */
export function suggestedCardLast4(totalCents: number): '0003' | '4640' | null {
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) return null;
  return totalCents >= 5_000_00 ? '0003' : '4640';
}

type Snapshot = Pick<SiteView, 'id' | 'status' | 'data' | 'fetchedAt'> &
  Partial<Pick<SiteView, 'payBlocked' | 'running' | 'paying' | 'queued' | 'hold'>>;
type VendorId = Exclude<SiteView['id'], 'snapone'>;
const vendors = PAYABLE_SITES.filter((id): id is VendorId => id !== 'snapone');

export interface VendorPlan {
  siteId: VendorId;
  vendor: string;
  invoiceNumbers: string[];
  invoicesCents: number;
  creditsCents: number;
  totalCents: number;
  suggestedCard: ReturnType<typeof suggestedCardLast4>;
  held: boolean;
  warnings: string[];
}

function sum(lines: readonly PaymentRunLine[]) {
  return lines.reduce((total, line) => total + line.amountCents, 0);
}

export function summarizePaymentRun(lines: readonly PaymentRunLine[], warnings: readonly string[] = []): VendorPlan[] {
  return vendors.map((siteId) => {
    const vendor = SITE_NAMES[siteId];
    const own = lines.filter((line) => line.siteId === siteId);
    const invoices = own.filter((line) => line.kind === 'invoice');
    const invoicesCents = sum(invoices);
    const creditsCents = Math.min(invoicesCents, sum(own.filter((line) => line.kind === 'credit')));
    const totalCents = invoicesCents - creditsCents;
    const issues = warnings.filter((warning) => warning.startsWith(vendor + ':'));
    const held = issues.length > 0 || own.some((line) => line.held);
    return {
      siteId, vendor, invoicesCents, creditsCents, totalCents, held, warnings: issues,
      invoiceNumbers: invoices.map((line) => line.reference),
      suggestedCard: held ? null : suggestedCardLast4(totalCents),
    };
  });
}

function validDate(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
}

function vendorLines(siteId: VendorId, site: Snapshot | undefined, throughDate: string, now = Date.now()) {
  const vendor = SITE_NAMES[siteId];
  const warnings: string[] = [];
  const invoices: PaymentRunLine[] = [];
  const credits: PaymentRunLine[] = [];
  const warn = (reason: string) => warnings.push(vendor + ': ' + reason);
  if (!site?.data) {
    warn('No balance available. Refresh Account Balances.');
    return { invoices, credits, warnings };
  }
  if (site.status !== 'ok' || site.hold) warn('The latest balance check did not succeed. Refresh Account Balances.');
  if (site.running || site.paying || site.queued) warn('A refresh or payment is pending. Wait for it to finish.');
  const age = now - Date.parse(site.fetchedAt ?? '');
  if (!Number.isFinite(age) || age < 0 || age > PAYMENT_MAX_AGE_MS) warn('Refresh Account Balances for a reading from the last four hours.');

  const data = site.data;
  if (!Array.isArray(data.invoices) || !Array.isArray(data.creditMemos) || data.balanceDueCents === null || !Number.isSafeInteger(data.balanceDueCents)) {
    warn('The balance, invoice list or credit list is incomplete.');
    return { invoices, credits, warnings };
  }

  const seen = new Set<string>();
  let openBalance = 0;
  for (const invoice of data.invoices) {
    const reference = typeof invoice?.invoiceNumber === 'string' ? invoice.invoiceNumber.trim() : '';
    const amountCents = invoice?.balanceCents;
    if (amountCents === 0) continue;
    if (!reference || seen.has(reference) || amountCents === null || !Number.isSafeInteger(amountCents) || amountCents < 0 || !validDate(invoice.dueDate)) {
      warn('An invoice is duplicated or missing a valid number, due date or balance. Check the portal.');
      continue;
    }
    seen.add(reference);
    openBalance += amountCents;
    if (invoice.dueDate > throughDate) continue;
    if (site.payBlocked?.includes(reference)) warn('Verify the previous payment for invoice ' + reference + ' before paying again.');
    invoices.push({ siteId, vendor, kind: 'invoice', reference, dueDate: invoice.dueDate, amountCents, held: false });
  }

  // Cap each vendor's credit at the value of its own eligible invoices. An unused credit stays with that vendor.
  let remaining = sum(invoices);
  let availableCredit = 0;
  seen.clear();
  for (const credit of data.creditMemos) {
    const reference = typeof credit?.memoNumber === 'string' ? credit.memoNumber.trim() : '';
    const available = credit?.remainingCents;
    if (available === 0) continue;
    if (!reference || seen.has(reference) || available === null || !Number.isSafeInteger(available) || available < 0) {
      warn('A credit memo is duplicated or incomplete. Check the portal.');
      continue;
    }
    seen.add(reference);
    availableCredit += available;
    if (!remaining) continue;
    const amountCents = Math.min(remaining, available);
    credits.push({ siteId, vendor, kind: 'credit', reference, dueDate: null, amountCents, held: false });
    remaining -= amountCents;
  }
  // Portals can report the gross or credited balance. Anything outside that range needs reconciliation.
  if (data.balanceDueCents > openBalance || data.balanceDueCents < openBalance - availableCredit) {
    warn('The balance does not match the open invoices and credits. Check the portal.');
  }
  if (warnings.length) for (const line of [...invoices, ...credits]) line.held = true;
  return { invoices, credits, warnings: [...new Set(warnings)] };
}

export function buildRunLines(sites: readonly Snapshot[], throughDate: string, stopCents = CONFIRM_OVER_CENTS, skipSites: readonly SiteId[] = []) {
  const plans = vendors.map((id) => skipSites.includes(id)
    ? { invoices: [], credits: [], warnings: [SITE_NAMES[id] + ': Excluded from this proposal. Verify the separate payment.'] }
    : vendorLines(id, sites.find((s) => s.id === id), throughDate));
  const credits = plans.flatMap((p) => p.credits);
  const invoices = plans.flatMap((p) => p.invoices);
  invoices.sort((a, b) => a.dueDate!.localeCompare(b.dueDate!) || a.vendor.localeCompare(b.vendor));
  const invoicesCents = sum(invoices);
  const creditsCents = sum(credits);
  const totalCents = invoicesCents - creditsCents;
  const overStop = totalCents > stopCents;
  const lines = [...credits, ...invoices];
  if (overStop) for (const line of lines) line.held = true;
  return { lines, creditsCents, invoicesCents, totalCents, overStop, warnings: plans.flatMap((p) => p.warnings) };
}

/** Compare exact invoice/credit allocations, not just the net charge. A mismatch requires a fresh proposal. */
export function paymentPlanMismatch(lines: readonly PaymentRunLine[], site: Snapshot, throughDate: string, now = Date.now()): string | null {
  if (site.id === 'snapone' || !validDate(throughDate)) return 'Invalid payment vendor or due date.';
  const approved = lines.filter((line) => line.siteId === site.id);
  if (!approved.some((line) => line.kind === 'invoice')) return 'No invoices were proposed for this vendor.';
  if (approved.some((line) => line.held)) return 'This payment is on hold. Review the proposal.';
  const { invoices, credits, warnings } = vendorLines(site.id, site, throughDate, now);
  if (warnings.length) return warnings[0]!;
  const key = (line: PaymentRunLine) => JSON.stringify([line.kind, line.reference, line.dueDate, line.amountCents]);
  const proposed = approved.map(key).sort();
  const current = [...credits, ...invoices].map(key).sort();
  if (current.length !== proposed.length || current.some((value, i) => value !== proposed[i])) {
    return 'Open invoices or credits changed. Make a new proposal.';
  }
  return null;
}
