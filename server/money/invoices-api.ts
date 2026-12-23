// The invoicing contract other modules call (the client portal's change orders, automations). See
// docs/features/payments.md "Interfaces". Implementation: server/money/invoices.ts.
import type { Db } from '../db';
import type { InvoiceKind } from './events';
import { issue, loadInvoice, payUrlFor } from './invoices';
import { requireInvoiceIdentity, type InvoiceTarget } from './identity';
import { getPaymentSettings } from './payment-settings';

/** Issues (creates and numbers) a ProTech OS invoice; returns the client's pay link. Idempotent per (source key). */
export async function issueInvoice(db: Db, input: { sourceKey: string; kind: InvoiceKind; jobId: string | null; customerId: string | null; label: string; amountCents: number; dueDate?: string | null; milestoneId?: string | null; changeOrderId?: string | null; autoSend?: boolean }): Promise<{ invoiceId: string; number: string; payUrl: string }> {
  const { invoice } = await issue(db, input);
  return { invoiceId: invoice.id, number: invoice.number, payUrl: payUrlFor(invoice.payToken) };
}

/** The client's pay link for an existing invoice (public, unguessable token). */
export async function invoicePayUrl(db: Db, invoiceId: string, target?: InvoiceTarget): Promise<string> {
  const invoice = await loadInvoice(db, invoiceId);
  await requireInvoiceIdentity(db, invoice, target);
  return payUrlFor(invoice.payToken);
}

/**
 * An accepted change order's invoice (PAY-045): the share set in Payments → Settings ("Change orders invoiced on
 * acceptance", default 100% = in full), one invoice per change order. The client portal calls this (or issueInvoice
 * directly with its own amount) when a change order is accepted.
 */
export async function issueChangeOrderInvoice(db: Db, input: { changeOrderId: string; jobId: string | null; customerId: string | null; label: string; totalCents: number; autoSend?: boolean }) {
  const s = await getPaymentSettings(db);
  const amountCents = s.changeOrderPercent >= 100 ? input.totalCents : Math.round((input.totalCents * s.changeOrderPercent) / 100);
  return issueInvoice(db, {
    sourceKey: `change-order:${input.changeOrderId}`, kind: 'change_order', jobId: input.jobId, customerId: input.customerId,
    label: s.changeOrderPercent >= 100 ? input.label : `${input.label} (${s.changeOrderPercent}% on acceptance)`, amountCents, changeOrderId: input.changeOrderId, autoSend: input.autoSend,
  });
}
