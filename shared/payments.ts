// Payments and invoices issued by ProTech OS (docs/features/payments.md, PAY-xxx). Shared by the server (which
// enforces it) and the pages (which only show it). Who sees any of this: admins and Account Balances users only
// (`seesFinances`, MNY-002, D-39); the client sees one invoice through its private pay link.
import { z } from 'zod';

export const INVOICE_KINDS = ['deposit', 'progress', 'final', 'change_order', 'service', 'other'] as const;
export type InvoiceKindValue = (typeof INVOICE_KINDS)[number];
export const INVOICE_KIND_LABELS: Record<InvoiceKindValue, string> = {
  deposit: 'Deposit', progress: 'Progress payment', final: 'Final payment', change_order: 'Change order', service: 'Service', other: 'Invoice',
};

/** draft → issued → sent → partially_paid → paid; void at any point before it is paid. */
export const INVOICE_STATUSES = ['draft', 'issued', 'sent', 'partially_paid', 'paid', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  draft: 'Draft', issued: 'Issued', sent: 'Sent', partially_paid: 'Partially paid', paid: 'Paid', void: 'Void',
};

export const PAYMENT_METHODS = ['card', 'ach', 'check', 'cash', 'wire', 'other'] as const;
export type PaymentMethodValue = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethodValue, string> = {
  card: 'Card', ach: 'Bank (ACH)', check: 'Check', cash: 'Cash', wire: 'Wire', other: 'Other',
};
/** Payments a person records by hand (the rest come from Stripe). */
export const MANUAL_METHODS = ['check', 'cash', 'wire', 'ach', 'card', 'other'] as const;

export interface ReceiptEmailEvidence {
  phase: 'processing' | 'paid' | 'earlier';
  state: 'sending' | 'sent' | 'held' | 'uncertain' | 'recorded';
  startedAt: string | null;
  detail: string | null;
}

export const PAYMENT_STATUSES = ['pending', 'succeeded', 'failed', 'refunded', 'partially_refunded', 'disputed'] as const;
export type PaymentStatusValue = (typeof PAYMENT_STATUSES)[number];
export const PAYMENT_STATUS_LABELS: Record<PaymentStatusValue, string> = {
  pending: 'Processing', succeeded: 'Paid', failed: 'Failed', refunded: 'Refunded', partially_refunded: 'Partly refunded', disputed: 'Disputed',
};

/** Upper bound on the saved percentage. This limit does not establish eligibility. */
export const MAX_CARD_FEE_PERCENT = 3;
/** Stripe's smallest charge. */
export const MIN_PAYMENT_CENTS = 50;

export const paymentSettingsSchema = z.object({
  /** "Send invoices automatically": the invoice email with its pay link goes out by itself when a milestone is reached. */
  autoSendInvoices: z.boolean(),
  /** Email invoices (with the pay link) to clients. Also needs OUTBOUND_ENABLED=true and a send-from address. */
  emailInvoices: z.boolean(),
  /** Email receipts to clients after a payment. Also needs OUTBOUND_ENABLED=true and a send-from address. */
  emailReceipts: z.boolean(),
  /** Saved preference. Eligibility is determined separately for checkout. */
  cardFeeEnabled: z.boolean(),
  cardFeePercent: z.number().min(0).max(MAX_CARD_FEE_PERCENT),
  /** Share of an accepted change order invoiced on acceptance (100 = in full). */
  changeOrderPercent: z.number().min(1).max(100),
  /** Frozen on new schedules and on new standalone invoices. */
  terms: z.string().trim().max(2000),
  /** Stripe live mode (admin, signed in, confirmed, audited). Live keys are refused while this is off. */
  livePayments: z.boolean(),
});
export type PaymentSettings = z.infer<typeof paymentSettingsSchema>;
export const DEFAULT_PAYMENT_SETTINGS: PaymentSettings = {
  autoSendInvoices: false,
  emailInvoices: false,
  emailReceipts: false,
  cardFeeEnabled: false,
  cardFeePercent: 3,
  changeOrderPercent: 100,
  terms: 'Payment is due by the date shown. We prefer bank transfer (ACH). You can also pay by card. Thank you for your business.',
  livePayments: false,
};
/** What an admin may change with the ordinary settings save (live mode has its own confirmed switch). */
export const paymentSettingsInput = paymentSettingsSchema.omit({ livePayments: true })
  .partial({ cardFeeEnabled: true, cardFeePercent: true });

export type CardFeeReview = {
  status: 'off' | 'unverified' | 'simulation';
  customerPercent: number;
  simulatedPercent: number;
};

/** Rounding helper only. Public checkout must first establish the effective rate on the server. */
export function cardFeeCents(amountCents: number, s: Pick<PaymentSettings, 'cardFeeEnabled' | 'cardFeePercent'>): number {
  if (!s.cardFeeEnabled || s.cardFeePercent <= 0) return 0;
  return Math.round((amountCents * Math.min(s.cardFeePercent, MAX_CARD_FEE_PERCENT)) / 100);
}

/** What a payment puts toward its invoice: the amount without the card fee, less any refund (refunds come off it first). */
export function creditedCents(p: { status: string; appliedCents: number; refundedCents: number }): number {
  if (p.status === 'pending' || p.status === 'failed') return 0;
  return Math.max(0, p.appliedCents - p.refundedCents);
}

/** An invoice's status from its amount and what was paid (void and draft stay as they are). */
export function invoiceStatusFor(i: { status: InvoiceStatus; amountCents: number; sentAt: Date | string | null }, paidCents: number): InvoiceStatus {
  if (i.status === 'void' || i.status === 'draft') return i.status;
  if (paidCents >= i.amountCents && i.amountCents > 0) return 'paid';
  if (paidCents > 0) return 'partially_paid';
  return i.sentAt ? 'sent' : 'issued';
}

export const formatInvoiceNumber = (n: number) => `INV-${n}`;
