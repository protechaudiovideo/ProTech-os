// The workbook and agents share one projection. Never serialize a source document,
// a payment fingerprint, message ID, free-text PO, account or parsing diagnostic.
import type { SiteId } from '@shared/balances/types';
import type { Db } from '../db';
import type { PartnerEntry } from './partner-ledger';
import { matchOrders } from './partner-orders';
import { ledgerDocuments } from './partner-sync';

export const MAIL_KINDS = ['order', 'invoice', 'statement', 'payment', 'credit', 'rma', 'review'] as const;
export type LedgerRow = {
  date: string;
  kind: typeof MAIL_KINDS[number];
  reference: string;
  related: string[];
  amountCents: number | null;
  dueDate: string | null;
  status: string;
  rmaNumber: string | null;
};

function identifier(value?: string | null) {
  return value && /^(?:(?:SO|INV|IN|CM|SCN|CS|RMA|RA)[ -]?)?\d{1,12}$/i.test(value) ? value : null;
}

function references(values: (string | null)[]) {
  return [...new Set(values.map(identifier).filter((id): id is string => !!id))].sort();
}

function project(entry: PartnerEntry): LedgerRow {
  const row: LedgerRow = {
    date: entry.date, kind: entry.kind, reference: 'Review email', related: [],
    amountCents: null, dueDate: null, status: 'Needs review', rmaNumber: identifier(entry.rmaNumber),
  };
  switch (entry.kind) {
    case 'review': return row;
    case 'statement':
      return { ...row, reference: 'Statement', amountCents: entry.cents, status: 'Statement balance' };
    case 'invoice': {
      const i = entry.invoice;
      return { ...row, reference: identifier(i.invoiceNumber) ?? 'Invoice', related: references([i.reference]),
        amountCents: i.amountCents, dueDate: i.dueDate, status: i.balanceCents === 0 ? 'Zero at issue' : 'Issued' };
    }
    case 'credit':
      return { ...row, reference: identifier(entry.key) ?? 'Credit memo', amountCents: entry.cents,
        related: references(entry.invoiceNumbers), status: 'Issued' };
    case 'payment':
      return { ...row, reference: 'Payment receipt', amountCents: entry.cents,
        related: references(entry.invoiceNumbers), status: 'Receipt' };
    case 'rma':
      return { ...row, reference: identifier(entry.key) ?? row.rmaNumber ?? 'Return authorization',
        related: references(entry.invoiceNumbers), status: 'Authorized' };
  }
}

/** Evidence history, not a list of debits to sum. A statement snapshots earlier activity.
 * The balance calculator independently decides what changes the current amount due. */
export async function ledgerRows(db: Db, site: SiteId): Promise<LedgerRow[]> {
  const docs = await ledgerDocuments(db, site);
  const entries = docs.flatMap(doc => doc.entries).sort((a, b) =>
    a.date.localeCompare(b.date) || a.messageId.localeCompare(b.messageId));
  const account = entries.findLast(e => e.kind === 'statement')?.account;
  const rows = new Map<string, LedgerRow>();
  const seen = new Map<string, PartnerEntry>();
  for (const entry of entries) {
    if (account && entry.account && entry.account !== account) continue;
    const id = entry.kind + ':' + entry.key;
    const previous = seen.get(id);
    const row = project(entry);
    if (!previous) {
      seen.set(id, entry);
      rows.set(id, row);
      continue;
    }
    const saved = rows.get(id)!;
    // A return may generate several updates. Keep its earliest date and all invoice links.
    if ((entry.kind !== 'rma' && entry.date !== previous.date) || entry.cents !== previous.cents ||
        row.amountCents !== saved.amountCents || row.dueDate !== saved.dueDate ||
        (saved.rmaNumber && row.rmaNumber && saved.rmaNumber !== row.rmaNumber)) {
      saved.amountCents = null;
      saved.status = 'Needs review';
    }
    saved.related = references([...saved.related, ...row.related]);
    saved.rmaNumber ??= row.rmaNumber;
  }
  // An RMA number can also be a purchase order on a billed replacement.
  // Show those links but only a credit memo can establish that a credit was issued.
  const returns = new Map<string, LedgerRow>();
  for (const row of rows.values()) {
    if (row.kind === 'rma' && row.rmaNumber) returns.set(row.rmaNumber, row);
  }
  for (const row of rows.values()) {
    if (!row.rmaNumber || (row.kind !== 'credit' && row.kind !== 'invoice') || row.status === 'Needs review') continue;
    const authorization = returns.get(row.rmaNumber);
    if (!authorization) continue;
    authorization.related = references([...authorization.related, row.reference]);
    if (row.kind === 'credit' && authorization.status === 'Authorized') authorization.status = 'Credit issued';
  }
  for (const order of matchOrders(docs.flatMap(d => d.orders), [...seen.values()])) {
    rows.set('order:' + order.orderNumber, {
      kind: 'order', reference: identifier(order.orderNumber) ?? 'Order', related: references(order.invoiceNumbers),
      date: order.date, amountCents: order.totalCents, dueDate: null, rmaNumber: null,
      status: order.needsReview ? 'Needs review' : order.invoiceNumbers.length ? 'Invoiced' : 'Awaiting invoice',
    });
  }
  return [...rows.values()].sort((a, b) => b.date.localeCompare(a.date) ||
    a.kind.localeCompare(b.kind) || a.reference.localeCompare(b.reference));
}
