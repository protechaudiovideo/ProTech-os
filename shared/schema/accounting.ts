// QuickBooks Online accounting sync (docs/features/accounting.md, ACC-xxx), in the `core` schema:
//  - accounting_settings: the "Send to QuickBooks" switch (default off), the mapping Ben picks, the inbound cursor and
//    the one-time token-problem alert.
//  - accounting_links: which QuickBooks record each ProTech OS customer, job, invoice, payment, fee and refund is.
//  - accounting_records: the queue and sync log, one row per thing to do (create, update, void, inbound payment...).
import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { AccountingConfig } from '../accounting';
import { core } from './core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const accountingSettings = core.table('accounting_settings', {
  /** Always 'default'. */
  id: text('id').primaryKey(),
  /** "Send to QuickBooks" (admin switch, default off). Writes also need OUTBOUND_ENABLED=true. */
  sendEnabled: boolean('send_enabled').notNull().default(false),
  config: jsonb('config').$type<Partial<AccountingConfig>>().notNull().default({}),
  /** Set when a token problem was found and Ben was told (once); cleared when QuickBooks is connected again. */
  tokenAlertAt: ts('token_alert_at'),
  tokenAlertDetail: text('token_alert_detail'),
  /** Changes in QuickBooks are read from here on (change data capture). */
  inboundCursor: ts('inbound_cursor'),
  lastRunAt: ts('last_run_at'),
  lastRunDetail: text('last_run_detail'),
  updatedById: uuid('updated_by_id'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const accountingLinks = core.table(
  'accounting_links',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    /** customer | job | invoice | payment | fee | refund */
    localType: text('local_type').notNull(),
    localId: text('local_id').notNull(),
    /** Customer | Invoice | Payment | Purchase | JournalEntry | RefundReceipt */
    qboType: text('qbo_type').notNull(),
    qboId: text('qbo_id').notNull(),
    syncToken: text('sync_token'),
    /** protech (ProTech OS created it) | matched (an existing QuickBooks record) | quickbooks (entered in QuickBooks) */
    origin: text('origin').notNull().default('protech'),
    /** active | voided */
    state: text('state').notNull().default('active'),
    /** What was last sent (customer ref, amount, lines' items) so later steps reuse it. */
    data: jsonb('data').$type<Record<string, unknown>>(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('accounting_links_local_idx').on(t.localType, t.localId), index('accounting_links_qbo_idx').on(t.qboType, t.qboId)],
);
export type AccountingLink = typeof accountingLinks.$inferSelect;

export const accountingRecords = core.table(
  'accounting_records',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    /** One row per thing to do, e.g. invoice:<id>, payment:<id>, refund:<id>:<cents>, inbound-payment:<qboId>:<invoiceId>. */
    dedupeKey: text('dedupe_key').notNull(),
    /** shared/accounting.ts RECORD_KINDS */
    kind: text('kind').notNull(),
    /** out (to QuickBooks) | in (from QuickBooks into ProTech OS) */
    direction: text('direction').notNull().default('out'),
    invoiceId: text('invoice_id'),
    paymentId: text('payment_id'),
    customerId: uuid('customer_id'),
    jobId: uuid('job_id'),
    summary: text('summary').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }),
    /** The money event (or what the step needs) as it was when queued. */
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    /** shared/accounting.ts RECORD_STATUSES */
    status: text('status').notNull().default('waiting'),
    /** Plain words: why it is waiting (sending off, ACH not cleared, invoice not sent yet...). */
    waitingFor: text('waiting_for'),
    qboType: text('qbo_type'),
    qboId: text('qbo_id'),
    /** Intuit requestid: kept across retries after a network problem, renewed after QuickBooks said no. */
    requestId: text('request_id').notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: ts('next_attempt_at'),
    /** What happened, in plain words (e.g. "Deposit marked paid in ProTech OS", "Linked to the existing QuickBooks customer"). */
    detail: text('detail'),
    lastError: text('last_error'),
    lastErrorAt: ts('last_error_at'),
    /** Customer review list: the QuickBooks customers it could be. */
    candidates: jsonb('candidates').$type<Array<{ qboId: string; name: string; email: string | null; phone: string | null; why: string }>>(),
    sentAt: ts('sent_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('accounting_records_dedupe_idx').on(t.dedupeKey),
    index('accounting_records_status_idx').on(t.status),
    index('accounting_records_invoice_idx').on(t.invoiceId),
    index('accounting_records_payment_idx').on(t.paymentId),
  ],
);
export type AccountingRecord = typeof accountingRecords.$inferSelect;
