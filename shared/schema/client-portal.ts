// Client portal (docs/features/client-portal.md, CLP-xxx): sending proposals and change orders to the client, the
// client's pages, and one portal link per job. Kept in the `core` schema next to core.projects (the job):
//  - client_portal_settings: one row ('default'): email and text switches (default off), the send-from address,
//    the reminder rule (off by default) and the default messages in Ben's words.
//  - client_portals: one link per job (a hash to look it up; the link itself sealed so "Copy link" always works).
//  - client_documents: one row per proposal (quote) or change order put in front of the client: when it was sent,
//    first opened, how often viewed, accepted / declined, signed, and the deposit / change-order invoice.
//  - client_sends: every email, text or copied link (sent, held with the reason, failed), reminders included.
//  - client_portal_invoices / client_portal_payments: the job's invoices and payments as the money events reported
//    them (server/money/events.ts), so the portal can list them with pay buttons.
import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { core, customers, projects } from './core';
import { changeOrders } from './lifecycle';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const clientPortalSettings = core.table('client_portal_settings', {
  /** Always 'default'. */
  id: text('id').primaryKey(),
  /** Email to clients (also needs OUTBOUND_ENABLED=true, RESEND_API_KEY and a send-from address). */
  emailEnabled: boolean('email_enabled').notNull().default(false),
  /** Texts to clients through Auto SMS (also needs Auto SMS's own switch and send mode, and OUTBOUND_ENABLED). */
  smsEnabled: boolean('sms_enabled').notNull().default(false),
  fromEmail: text('from_email').notNull().default(''),
  fromName: text('from_name').notNull().default('ProTech Audio & Video'),
  replyTo: text('reply_to').notNull().default(''),
  /** Remind after N days when not opened or not accepted; null = off (the default). */
  remindAfterDays: integer('remind_after_days'),
  /** At most this many reminders per document. */
  remindMax: integer('remind_max').notNull().default(2),
  proposalMessage: text('proposal_message').notNull().default(''),
  changeOrderMessage: text('change_order_message').notNull().default(''),
  updatedById: uuid('updated_by_id'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
export type ClientPortalSettings = typeof clientPortalSettings.$inferSelect;

export const clientPortals = core.table(
  'client_portals',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    jobId: uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    tokenHash: text('token_hash').notNull().unique(),
    /** The link token, sealed with DATA_ENCRYPTION_KEY (or "plain:<token>" where no key is set, development only). */
    tokenSealed: text('token_sealed').notNull(),
    createdById: uuid('created_by_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    revokedAt: ts('revoked_at'),
    lastViewedAt: ts('last_viewed_at'),
    viewCount: integer('view_count').notNull().default(0),
  },
  (t) => [uniqueIndex('client_portals_one_active_idx').on(t.jobId).where(sql`revoked_at is null`)],
);
export type ClientPortal = typeof clientPortals.$inferSelect;

export const CLIENT_DOC_KINDS = ['proposal', 'change_order'] as const;
export type ClientDocKind = (typeof CLIENT_DOC_KINDS)[number];

export const clientDocuments = core.table(
  'client_documents',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    kind: text('kind').notNull(),
    /** Proposals: the quote id (one row per version); change orders: the lifecycle change order id as text. */
    refId: text('ref_id').notNull(),
    changeOrderId: uuid('change_order_id').references(() => changeOrders.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    firstSentAt: ts('first_sent_at'),
    lastSentAt: ts('last_sent_at'),
    sentById: uuid('sent_by_id'),
    firstViewedAt: ts('first_viewed_at'),
    lastViewedAt: ts('last_viewed_at'),
    viewCount: integer('view_count').notNull().default(0),
    remindersSent: integer('reminders_sent').notNull().default(0),
    lastReminderAt: ts('last_reminder_at'),
    /** Change orders: the Sign document the client is signing (proposals use proposals.signature_requests). */
    signDocumentId: uuid('sign_document_id'),
    signedAt: ts('signed_at'),
    signerName: text('signer_name'),
    acceptedAt: ts('accepted_at'),
    /** Change orders: totals as the client saw them when accepting (cents). */
    signingTotalCents: bigint('signing_total_cents', { mode: 'number' }),
    acceptedTotalCents: bigint('accepted_total_cents', { mode: 'number' }),
    declinedAt: ts('declined_at'),
    declineReason: text('decline_reason'),
    /** The invoice issued for the deposit (proposal) or the change order (server/money/invoices-api.ts). */
    invoiceId: text('invoice_id'),
    paidAt: ts('paid_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('client_documents_ref_idx').on(t.kind, t.refId), index('client_documents_job_idx').on(t.jobId)],
);
export type ClientDocument = typeof clientDocuments.$inferSelect;

export const clientSends = core.table(
  'client_sends',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    documentId: uuid('document_id').notNull().references(() => clientDocuments.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    /** email | sms | link (a person copied the link) */
    channel: text('channel').notNull(),
    recipient: text('recipient'),
    subject: text('subject'),
    body: text('body'),
    /** sending | sent | held | queued (waiting in Auto SMS) | uncertain | failed | skipped | copied */
    status: text('status').notNull(),
    /** release | thanks. Legacy attempts and internal review rows have no intent. */
    intent: text('intent'),
    retryOf: uuid('retry_of'),
    checkedAt: ts('checked_at'),
    detail: text('detail'),
    providerId: text('provider_id'),
    reminder: boolean('reminder').notNull().default(false),
    sentById: uuid('sent_by_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('client_sends_document_idx').on(t.documentId, t.createdAt),
    uniqueIndex('client_sends_pending_idx').on(t.documentId, t.channel, t.recipient, t.intent)
      .where(sql`intent is not null and status in ('sending', 'queued', 'uncertain')`)],
);
export type ClientSend = typeof clientSends.$inferSelect;

export const clientPortalInvoices = core.table(
  'client_portal_invoices',
  {
    invoiceId: text('invoice_id').primaryKey(),
    number: text('number').notNull(),
    kind: text('kind').notNull(),
    jobId: uuid('job_id'),
    customerId: uuid('customer_id'),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    paidCents: bigint('paid_cents', { mode: 'number' }).notNull().default(0),
    dueDate: text('due_date'),
    issuedAt: ts('issued_at').notNull(),
    milestoneId: text('milestone_id'),
    changeOrderId: text('change_order_id'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('client_portal_invoices_job_idx').on(t.jobId)],
);

export const clientPortalPayments = core.table(
  'client_portal_payments',
  {
    paymentId: text('payment_id').primaryKey(),
    invoiceId: text('invoice_id'),
    jobId: uuid('job_id'),
    customerId: uuid('customer_id'),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    method: text('method').notNull(),
    status: text('status').notNull(),
    receivedAt: ts('received_at').notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('client_portal_payments_job_idx').on(t.jobId)],
);
