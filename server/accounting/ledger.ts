// The seam between the accounting sync and ProTech OS's payments ledger (ACC-050..ACC-053, ACC-070).
//
// Payments entered directly in QuickBooks (a check the bookkeeper enters) and invoices voided there are recorded in
// ProTech OS through the ledger, with provider 'quickbooks' so they are never sent back. The backfill reads the
// existing issued invoices and payments from it.
//
// The payments engine (P1, server/money) owns the ledger. At merge the lead wires it with:
//   setAccountingLedger({
//     recordPayment: (db, p) => <record a payment on invoice p.invoiceId, provider 'quickbooks', providerRef p.providerRef,
//                               emitting onPaymentRecorded as usual>, returning { paymentId },
//     voidInvoice: (db, invoiceId, reason) => <void the ProTech OS invoice without calling queueInvoiceVoid>,
//     listIssuedInvoices: (db) => <every issued invoice as an IssuedInvoice>,
//     listPayments: (db) => <every payment as a RecordedPayment>,
//   })
// Until then the default works on today's milestone invoices (core.invoice_milestones): a QuickBooks payment marks the
// milestone paid (source QuickBooks), a void is logged for Ben, and the backfill lists invoiced and paid milestones.
import { and, eq, isNotNull, isNull, ne } from 'drizzle-orm';
import { invoiceMilestones, projects } from '@shared/schema';
import type { Db } from '../db';
import { recordPayment as recordMilestonePayment } from '../money/approvals';
import type { InvoiceKind, IssuedInvoice, PaymentMethod, RecordedPayment } from '../money/events';
import { localDate } from '../lifecycle/store';

export interface InboundPayment {
  /** The ProTech OS invoice the QuickBooks payment was applied to. */
  invoiceId: string;
  amountCents: number;
  receivedAt: string;
  method: PaymentMethod;
  /** "qbo:<QuickBooks payment id>" */
  providerRef: string;
  provider: 'quickbooks';
  note: string;
  /** The invoice as it was sent (milestone, job, customer), from the sync's own record. */
  invoice: Partial<IssuedInvoice> | null;
}

export interface AccountingLedger {
  recordPayment(db: Db, p: InboundPayment): Promise<{ paymentId: string | null; detail?: string }>;
  voidInvoice(db: Db, invoiceId: string, reason: string, invoice: Partial<IssuedInvoice> | null): Promise<{ detail?: string }>;
  listIssuedInvoices(db: Db): Promise<IssuedInvoice[]>;
  listPayments(db: Db): Promise<RecordedPayment[]>;
}

const kindFromTrigger = (t: string): InvoiceKind => (t === 'acceptance' ? 'deposit' : t === 'substantial_completion' ? 'final' : 'progress');

/** Works on core.invoice_milestones (the milestone invoices that exist today). */
export const milestoneLedger: AccountingLedger = {
  async recordPayment(db, p) {
    const milestoneId = p.invoice?.milestoneId ?? null;
    const [m] = milestoneId ? await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.id, milestoneId)) : [];
    if (!m) return { paymentId: null, detail: 'Not recorded in ProTech OS: the payments ledger is not wired for this invoice yet. Record it on the job by hand.' };
    if (m.paidAt) return { paymentId: null, detail: `${m.label} was already marked paid in ProTech OS.` };
    await recordMilestonePayment(db, m, { paidOn: p.receivedAt.slice(0, 10), amountCents: p.amountCents, ref: `QuickBooks payment ${p.providerRef.replace(/^qbo:/, '')}`, source: 'qbo', actorUserId: null });
    return { paymentId: null, detail: `${m.label} marked paid in ProTech OS.` };
  },
  async voidInvoice() {
    return { detail: 'Voided in QuickBooks. Void or correct it in ProTech OS by hand (the payments ledger is not wired yet).' };
  },
  async listIssuedInvoices(db) {
    const rows = await db.select({ m: invoiceMilestones, customerId: projects.customerId }).from(invoiceMilestones)
      .innerJoin(projects, eq(projects.id, invoiceMilestones.jobId))
      .where(and(isNull(invoiceMilestones.archivedAt), isNotNull(invoiceMilestones.invoiceNumber)));
    return rows.map(({ m, customerId }) => ({
      invoiceId: m.id, number: m.invoiceNumber!, kind: kindFromTrigger(m.trigger), jobId: m.jobId, customerId,
      amountCents: m.amountCents, dueDate: m.dueDateManual ?? null, issuedAt: (m.invoicedAt ?? m.createdAt).toISOString(), milestoneId: m.id, changeOrderId: null,
    }));
  },
  async listPayments(db) {
    // Payments matched from QuickBooks are already there; only those recorded in ProTech OS are sent.
    const rows = await db.select({ m: invoiceMilestones, customerId: projects.customerId }).from(invoiceMilestones)
      .innerJoin(projects, eq(projects.id, invoiceMilestones.jobId))
      .where(and(isNull(invoiceMilestones.archivedAt), isNotNull(invoiceMilestones.invoiceNumber), isNotNull(invoiceMilestones.paidAt), ne(invoiceMilestones.paidSource, 'qbo')));
    return rows.map(({ m, customerId }) => ({
      paymentId: `milestone:${m.id}`, invoiceId: m.id, jobId: m.jobId, customerId, amountCents: m.paidCents ?? m.amountCents, feeCents: null,
      method: 'other' as const, status: 'succeeded' as const, provider: 'manual' as const, providerRef: m.paymentRef, receivedAt: `${localDate(m.paidAt!)}T17:00:00.000Z`,
    }));
  },
};

let ledger: AccountingLedger = milestoneLedger;
/** The lead wires the payments ledger here at merge (see the top of this file). Null goes back to the default. */
export function setAccountingLedger(l: AccountingLedger | null) {
  ledger = l ?? milestoneLedger;
}
export const accountingLedger = () => ledger;
