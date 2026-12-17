import type { PartnerOrder } from '@shared/balances/types';
import { parseMoneyToCents } from '@shared/balances/money';
import type { PartnerMail } from './partner-mail';
import type { PartnerEntry } from './partner-ledger';
import { parseLooseDate } from './parse';
import { localDay } from './config';

export type OrderEvidence = Pick<PartnerOrder, 'date' | 'orderNumber' | 'totalCents'>;

// The HTML notification and branch-generated PDF often arrive for the same purchase.
// Never add either one to accounts payable. The invoice is the financial event.
export function parseOrders(mail: PartnerMail): OrderEvidence[] {
  if (!/^Snap One Partner Store Order Confirmation\b/i.test(mail.subject)) return [];
  const orders: OrderEvidence[] = [];
  for (const raw of [...mail.pdfs, mail.body]) {
    const text = raw.replace(/&nbsp;|\s+/gi, ' ').trim();
    const column = /Sales order confirmation\s+(\d{1,2}\/\d{1,2}\/\d{4})\s+SO-?(\d{6,10})\b/i.exec(text);
    const number = /\b(?:sales order|order number)(?: is)?\s*[:#]?\s*SO-?(\d{6,10})\b/i.exec(text);
    const id = number?.[1] ?? column?.[2];
    if (!id) continue;
    const date = parseLooseDate(column?.[1] ?? /Sales order date\s*:?\s*([\d/]+)/i.exec(text)?.[1]) ?? localDay(new Date(mail.date));
    const total = /\b(?:Invoice Total|Order Total|Total:|Total incl\.? tax)\s*:?\s*\$?\s*([\d,]+\.\d{2})\b/i.exec(text);
    orders.push({ orderNumber: 'SO-' + id, date, totalCents: total ? parseMoneyToCents(total[1]) : null });
  }
  return orders;
}

export function matchOrders(evidence: OrderEvidence[], entries: PartnerEntry[]): PartnerOrder[] {
  const orders = new Map<string, PartnerOrder>();
  const totals = new Map<string, Set<number>>();
  const billed = new Map<string, Set<number>>();
  for (const row of evidence) {
    const key = row.orderNumber;
    const prior = orders.get(key);
    if (!prior) {
      orders.set(key, { ...row, needsReview: false, invoiceNumbers: [] });
      totals.set(key, new Set());
      billed.set(key, new Set());
    } else if (prior.date > row.date) prior.date = row.date;
    if (row.totalCents !== null) totals.get(key)!.add(row.totalCents);
  }
  for (const doc of entries) {
    if (doc.kind !== 'invoice' || !doc.invoice.reference) continue;
    const order = orders.get(doc.invoice.reference);
    if (!order) continue;
    if (!order.invoiceNumbers.includes(doc.key)) order.invoiceNumbers.push(doc.key);
    if (doc.invoice.amountCents !== null) billed.get(order.orderNumber)!.add(doc.invoice.amountCents);
  }
  // A branch may send an amended confirmation. Only resolve competing totals when
  // exactly one invoice corroborates one of them. Never substitute the unpaid balance.
  for (const order of orders.values()) {
    const amounts = totals.get(order.orderNumber)!;
    const invoices = billed.get(order.orderNumber)!;
    const [amount] = amounts;
    const [final] = invoices;
    order.totalCents = amounts.size === 1 ? amount! :
      order.invoiceNumbers.length === 1 && invoices.size === 1 && amounts.has(final!) ? final! : null;
    order.needsReview = order.totalCents === null;
  }
  return [...orders.values()]
    .sort((a, b) => b.date.localeCompare(a.date) || b.orderNumber.localeCompare(a.orderNumber));
}
