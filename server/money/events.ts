// Money events shared by payments (P1), the client portal (P2) and QuickBooks sync (P3).
// Listeners run after the caller's change is saved; a listener that throws is logged and never breaks the caller.
import type { Db } from '../db';

export type InvoiceKind = 'deposit' | 'progress' | 'final' | 'change_order' | 'service' | 'other';
export interface IssuedInvoice {
  invoiceId: string; number: string; kind: InvoiceKind; jobId: string | null; customerId: string | null;
  amountCents: number; dueDate: string | null; issuedAt: string; milestoneId?: string | null; changeOrderId?: string | null;
}
export type PaymentMethod = 'card' | 'ach' | 'check' | 'cash' | 'wire' | 'other';
export type PaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refunded' | 'partially_refunded' | 'disputed';
export interface RecordedPayment {
  paymentId: string; invoiceId: string | null; jobId: string | null; customerId: string | null;
  amountCents: number; feeCents: number | null; method: PaymentMethod; status: PaymentStatus;
  provider: 'stripe' | 'manual' | 'quickbooks'; providerRef: string | null; receivedAt: string;
}
type Listener<T> = (db: Db, event: T) => Promise<void> | void;
const listeners = { invoiceIssued: [] as Listener<IssuedInvoice>[], paymentRecorded: [] as Listener<RecordedPayment>[], paymentChanged: [] as Listener<RecordedPayment>[] };
export const onInvoiceIssued = (l: Listener<IssuedInvoice>) => { listeners.invoiceIssued.push(l); };
export const onPaymentRecorded = (l: Listener<RecordedPayment>) => { listeners.paymentRecorded.push(l); };
export const onPaymentChanged = (l: Listener<RecordedPayment>) => { listeners.paymentChanged.push(l); };
async function emit<T>(ls: Listener<T>[], db: Db, e: T) {
  for (const l of ls) { try { await l(db, e); } catch (err) { console.error('money event listener failed', err); } }
}
export const emitInvoiceIssued = (db: Db, e: IssuedInvoice) => emit(listeners.invoiceIssued, db, e);
export const emitPaymentRecorded = (db: Db, e: RecordedPayment) => emit(listeners.paymentRecorded, db, e);
export const emitPaymentChanged = (db: Db, e: RecordedPayment) => emit(listeners.paymentChanged, db, e);
