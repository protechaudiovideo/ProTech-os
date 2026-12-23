// Client-visible settlement and the finance read tool share a single statement
// snapshot. Payment events are notifications, never a second source of credit.
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { creditedCents } from '@shared/payments';
import { invoices, payments, type Invoice, type Payment } from '@shared/schema';
import type { Db } from '../db';
import { conflict, notFound } from '../lib/http';

export type Settlement = {
  state: 'open' | 'partial' | 'processing' | 'review' | 'paid' | 'void';
  paid: boolean;
  paidAt: string | null;
  paidCents: number;
  pendingCents: number;
  balanceCents: number;
};
type Receipt = Payment & { refundPending: boolean };
export type InvoiceLedger = { invoice: Invoice; payments: Receipt[]; settlement: Settlement };
const validId = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;

export function heldSettlement(state: 'review' | 'void' = 'review'): Settlement {
  return { state, paid: false, paidAt: null, paidCents: 0, pendingCents: 0, balanceCents: 0 };
}

function summarize(i: Invoice, rows: Receipt[]): Settlement {
  if (i.status === 'void' || i.voidedAt) return heldSettlement('void');
  if (i.status === 'draft' || i.amountCents <= 0 ||
    rows.some(p => p.jobId !== i.jobId || p.customerId !== i.customerId)) return heldSettlement();
  const active = rows.filter(p => !p.voidedAt);
  const paidCents = active.reduce((sum, p) => sum + creditedCents(p), 0);
  const pendingCents = active.reduce((sum, p) => sum + (p.status === 'pending' ? p.appliedCents : 0), 0);
  const balanceCents = Math.max(0, i.amountCents - paidCents);
  // The ledger reserves disputed credits. Neither confirm settlement nor ask
  // for a second payment while that credit or a refund is in question.
  const review = active.some(p => p.refundPending || p.status === 'disputed') ||
    i.paidCents !== paidCents || i.pendingCents !== pendingCents ||
    (i.status === 'paid') !== (balanceCents === 0) || paidCents > i.amountCents;
  const state = review ? 'review' : pendingCents ? 'processing' : balanceCents === 0 ? 'paid' : paidCents ? 'partial' : 'open';
  return { state, paid: state === 'paid', paidAt: state === 'paid' ? i.paidAt?.toISOString() ?? null : null,
    paidCents, pendingCents, balanceCents };
}

export async function invoiceLedgers(db: Db, ids: string[]): Promise<Map<string, InvoiceLedger>> {
  const keys = [...new Set(ids.filter(id => validId.test(id)))];
  if (!keys.length) return new Map();
  const rows = await db.select({ invoice: invoices, payment: payments,
    refundPending: sql<boolean>`exists (select 1 from core.payment_refunds r where r.payment_id=${payments.id} and r.status='pending')` })
    .from(invoices).leftJoin(payments, eq(payments.invoiceId, invoices.id)).where(inArray(invoices.id, keys))
    .orderBy(desc(payments.receivedAt));
  const grouped = new Map<string, { invoice: Invoice; payments: Receipt[] }>();
  for (const { invoice, payment, refundPending } of rows) {
    const group = grouped.get(invoice.id) ?? { invoice, payments: [] };
    if (payment) group.payments.push({ ...payment, refundPending });
    grouped.set(invoice.id, group);
  }
  return new Map([...grouped].map(([id, group]) => [id, { invoice: group.invoice, payments: group.payments,
    settlement: summarize(group.invoice, group.payments) }]));
}

export async function invoiceLedger(db: Db, id: string) {
  const entry = (await invoiceLedgers(db, [id])).get(id);
  if (!entry) throw notFound('No such invoice.');
  return entry;
}

export function requireOpenBalance(s: Pick<Settlement, 'state'> | { state: 'installment_paid' }) {
  if (s.state === 'paid' || s.state === 'installment_paid') throw conflict('This invoice is paid. Thank you!', 'paid');
  if (s.state === 'processing') throw conflict('Your payment is processing. Please wait before paying again.', 'processing');
  if (s.state === 'void') throw conflict('This invoice was cancelled.', 'void');
  if (s.state !== 'open' && s.state !== 'partial')
    throw conflict('Please contact ProTech to review this invoice before paying.', 'payment_review');
}
