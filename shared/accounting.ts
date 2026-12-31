// QuickBooks Online accounting sync (docs/features/accounting.md, ACC-xxx): the settings Ben picks on Finance →
// Accounting and the words the page shows. Shared by the server (server/accounting) and the page.
import { z } from 'zod';

/** QuickBooks Products/Services that ProTech OS invoices use. */
export const ITEM_KEYS = ['equipment', 'labor', 'project', 'deposit', 'change_order', 'service', 'sales_tax'] as const;
export type ItemKey = (typeof ITEM_KEYS)[number];

export const ITEM_LABELS: Record<ItemKey, { label: string; defaultName: string; help: string }> = {
  equipment: { label: 'Equipment', defaultName: 'Equipment', help: 'Equipment share of progress and final invoices (by category).' },
  labor: { label: 'Labor', defaultName: 'Labor', help: 'Labor share of progress and final invoices (by category).' },
  project: { label: 'Project billing', defaultName: 'Project billing', help: 'Progress and final invoices when sent one line per milestone, or when the job has no proposal to split by.' },
  deposit: { label: 'Deposit', defaultName: 'Deposit', help: 'Deposit invoices.' },
  change_order: { label: 'Change order', defaultName: 'Change order', help: 'Change-order invoices.' },
  service: { label: 'Service', defaultName: 'Service', help: 'Service-call and service-plan invoices.' },
  sales_tax: { label: 'Sales tax', defaultName: 'Sales tax', help: 'Only when the accepted proposal charged sales tax.' },
};

const ref = z.object({ id: z.string().trim().min(1).max(40), name: z.string().trim().max(200) }).nullable();

export const accountingConfigSchema = z.object({
  /** Each job is a QuickBooks sub-customer ("job") under its customer, like D-Tools. */
  jobsAsSubCustomers: z.boolean().default(true),
  /** category: equipment / labor split from the accepted proposal; milestone: one line per invoice. */
  lineMode: z.enum(['category', 'milestone']).default('category'),
  items: z.object(Object.fromEntries(ITEM_KEYS.map((k) => [k, ref.optional()])) as Record<ItemKey, z.ZodOptional<typeof ref>>).default({}),
  /** Where payments are deposited. null = Undeposited Funds. */
  depositAccount: ref.optional(),
  /** Stripe fees recorded as an expense (default on). */
  feesEnabled: z.boolean().default(true),
  /** Expense account for Stripe fees. null = "Merchant fees" (found, or created). */
  feesAccount: ref.optional(),
  /** Where refunds are paid from. null = the deposit account. */
  refundAccount: ref.optional(),
});
export type AccountingConfig = z.infer<typeof accountingConfigSchema>;
export const defaultAccountingConfig = (): AccountingConfig => accountingConfigSchema.parse({});

/** A change to the settings: only the fields given (no defaults, so nothing else is reset). */
export const accountingConfigPatchSchema = z.object({
  jobsAsSubCustomers: z.boolean().optional(),
  lineMode: z.enum(['category', 'milestone']).optional(),
  items: z.object(Object.fromEntries(ITEM_KEYS.map((k) => [k, ref.optional()])) as Record<ItemKey, z.ZodOptional<typeof ref>>).optional(),
  depositAccount: ref.optional(),
  feesEnabled: z.boolean().optional(),
  feesAccount: ref.optional(),
  refundAccount: ref.optional(),
}).strict();

export const accountingSettingsSchema = z.object({
  sendEnabled: z.boolean().optional(),
  config: accountingConfigPatchSchema.optional(),
});

export const RECORD_KINDS = [
  'customer', 'job', 'invoice', 'invoice_update', 'invoice_void', 'payment', 'payment_void', 'fee', 'refund', 'inbound_payment', 'inbound_void', 'notice',
] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

export const RECORD_KIND_LABELS: Record<RecordKind, string> = {
  customer: 'Customer', job: 'Job (sub-customer)', invoice: 'Invoice', invoice_update: 'Invoice change', invoice_void: 'Invoice void',
  payment: 'Payment', payment_void: 'Payment void', fee: 'Stripe fee', refund: 'Refund', inbound_payment: 'Payment from QuickBooks',
  inbound_void: 'Void from QuickBooks', notice: 'Note',
};

/**
 * waiting: queued (sending off, or waiting for something it needs) · pending: ACH not cleared yet · review: Ben picks
 * the QuickBooks customer · sent: in QuickBooks (or, from QuickBooks, recorded in ProTech OS) · failed: will retry
 * (or stopped, press Retry) · skipped: nothing to do.
 */
export const RECORD_STATUSES = ['waiting', 'pending', 'review', 'sent', 'failed', 'skipped'] as const;
export type RecordStatus = (typeof RECORD_STATUSES)[number];
export const RECORD_STATUS_LABELS: Record<RecordStatus, string> = {
  waiting: 'Waiting to send', pending: 'Waiting for the bank', review: 'Needs your pick', sent: 'Sent', failed: 'Failed', skipped: 'Skipped',
};

export interface AccountingRecordView {
  jobId: string | null;
  customerId: string | null;
  id: string; kind: RecordKind; direction: 'out' | 'in'; summary: string; amountCents: number | null; status: RecordStatus;
  waitingFor: string | null; qboType: string | null; qboId: string | null; qboUrl: string | null; attempts: number;
  nextAttemptAt: string | null; lastError: string | null; detail: string | null; sentAt: string | null; createdAt: string; updatedAt: string;
  candidates: Array<{ qboId: string; name: string; email: string | null; phone: string | null; why: string }> | null;
}

/** QuickBooks web links for a record (production or sandbox company). */
export function qboWebUrl(type: string | null, id: string | null, sandbox: boolean): string | null {
  if (!type || !id) return null;
  const base = sandbox ? 'https://app.sandbox.qbo.intuit.com/app' : 'https://app.qbo.intuit.com/app';
  const path: Record<string, string> = {
    Invoice: 'invoice?txnId=', Payment: 'recvpayment?txnId=', Customer: 'customerdetail?nameId=', Purchase: 'expense?txnId=',
    JournalEntry: 'journal?txnId=', RefundReceipt: 'refundreceipt?txnId=', CreditMemo: 'creditmemo?txnId=',
  };
  return path[type] ? `${base}/${path[type]}${encodeURIComponent(id)}` : null;
}
