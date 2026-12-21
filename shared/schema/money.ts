// Money (plan 5.7; docs/features/money-service.md, MNY-xxx). Kept in the `core` schema next to core.projects (the
// job):
//  - invoice_milestones: the job's payment schedule (50/40/10 or 30/30/30/10 from the business rules), one row per
//    milestone with its due point, amount, approval, invoice number/link (D-Tools or QuickBooks stays the invoice
//    author) and payment.
//  - invoice_reminders: overdue reminders prepared at 7, 14 and 30 days (sent only with the switch on and
//    OUTBOUND_ENABLED=true).
//  - qbo_connection / qbo_invoices: the read-only QuickBooks Online link (tokens sealed) and its invoice mirror.
//  - job_budgets: budgeted labor hours per job (manual, or from the accepted proposal).
//  - job_closeout: the closeout workflow's state per job.
//  - money_settings: small settings (reminder template and switch).
import { sql } from 'drizzle-orm';
import { bigint, boolean, date, index, integer, jsonb, numeric, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { core, customers, projects } from './core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const invoiceMilestones = core.table(
  'invoice_milestones',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    jobId: uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    /** 1, 2, 3… in schedule order. */
    seq: integer('seq').notNull(),
    label: text('label').notNull(),
    percent: numeric('percent', { precision: 6, scale: 3, mode: 'number' }).notNull(),
    /** acceptance | first_install_day | mid_project | substantial_completion | date (shared/money.ts) */
    trigger: text('trigger').notNull(),
    isServiceCompletion: boolean('is_service_completion').notNull().default(false),
    /** The schedule's split of the contract total (cents). */
    scheduledCents: bigint('scheduled_cents', { mode: 'number' }).notNull(),
    /** What will be invoiced (cents); equals scheduledCents unless changed by hand (the pre-send check flags it). */
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    /** Set by hand; otherwise worked out from the trigger (acceptance date, install start, closeout trigger). */
    dueDateManual: date('due_date_manual'),
    /** The final milestone's "substantial completion" date, set by the closeout's final-invoice trigger. */
    triggeredAt: date('triggered_at'),
    /** none | pending | approved | declined */
    approvalStatus: text('approval_status').notNull().default('none'),
    approvalRequestedAt: ts('approval_requested_at'),
    approvalRequestedById: uuid('approval_requested_by_id'),
    approvedAt: ts('approved_at'),
    approvedById: uuid('approved_by_id'),
    approvalNote: text('approval_note'),
    invoiceNumber: text('invoice_number'),
    invoiceUrl: text('invoice_url'),
    invoicedAt: ts('invoiced_at'),
    invoicedById: uuid('invoiced_by_id'),
    paidAt: ts('paid_at'),
    paidCents: bigint('paid_cents', { mode: 'number' }),
    /** manual | qbo */
    paidSource: text('paid_source'),
    paymentRef: text('payment_ref'),
    /** Hidden instead of deleted (a schedule rebuilt before anything was invoiced). */
    archivedAt: ts('archived_at'),
    createdById: uuid('created_by_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('invoice_milestones_job_idx').on(t.jobId),
    uniqueIndex('invoice_milestones_job_seq_idx').on(t.jobId, t.seq).where(sql`archived_at is null`),
    uniqueIndex('invoice_milestones_number_idx').on(t.invoiceNumber).where(sql`invoice_number is not null and archived_at is null`),
  ],
);
export type InvoiceMilestone = typeof invoiceMilestones.$inferSelect;

/** One per job: the schedule's source (which contract total and which terms). */
export const invoiceSchedules = core.table('invoice_schedules', {
  jobId: uuid('job_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  /** standard | wholeHome | proposal | custom */
  terms: text('terms').notNull(),
  termsName: text('terms_name').notNull(),
  totalCents: bigint('total_cents', { mode: 'number' }).notNull(),
  /** proposal (accepted proposal total) | dtools (D-Tools job price) | manual */
  totalSource: text('total_source').notNull(),
  /** The date the job was accepted: the deposit's due date. */
  acceptedOn: date('accepted_on'),
  /** Issue ProTech OS invoices by themselves when each milestone is reached (PAY-040). New schedules: on; older ones: off. */
  autoInvoice: boolean('auto_invoice').notNull().default(false),
  createdById: uuid('created_by_id'),
  updatedById: uuid('updated_by_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
export type InvoiceSchedule = typeof invoiceSchedules.$inferSelect;

export const invoiceReminders = core.table(
  'invoice_reminders',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    /** The milestone; null for a ProTech OS invoice that is not a milestone (change order, service, other). */
    milestoneId: uuid('milestone_id').references(() => invoiceMilestones.id, { onDelete: 'cascade' }),
    /** The ProTech OS invoice the reminder is about (PAY-043), when there is one. */
    invoiceId: uuid('invoice_id'),
    jobId: uuid('job_id').references(() => projects.id, { onDelete: 'cascade' }),
    /** 7 | 14 | 30 (days past due) */
    level: integer('level').notNull(),
    /** prepared | sent | held | skipped */
    status: text('status').notNull().default('prepared'),
    detail: text('detail'),
    recipient: text('recipient'),
    subject: text('subject'),
    body: text('body'),
    preparedAt: ts('prepared_at').notNull().defaultNow(),
    handledAt: ts('handled_at'),
  },
  (t) => [
    uniqueIndex('invoice_reminders_one_idx').on(t.milestoneId, t.level),
    uniqueIndex('invoice_reminders_invoice_idx').on(t.invoiceId, t.level).where(sql`milestone_id is null`),
    index('invoice_reminders_status_idx').on(t.status),
  ],
);
export type InvoiceReminder = typeof invoiceReminders.$inferSelect;

export const qboConnection = core.table('qbo_connection', {
  /** Always 'default': one QuickBooks company. */
  id: text('id').primaryKey(),
  realmId: text('realm_id'),
  /** { accessToken, refreshToken, accessExpiresAt } sealed with DATA_ENCRYPTION_KEY. */
  sealedTokens: text('sealed_tokens'),
  /** OAuth state while an admin is connecting. */
  pendingState: text('pending_state'),
  connectedAt: ts('connected_at'),
  connectedById: uuid('connected_by_id'),
  lastSyncAt: ts('last_sync_at'),
  lastSyncStatus: text('last_sync_status'),
  lastSyncDetail: text('last_sync_detail'),
  disconnectedAt: ts('disconnected_at'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const qboInvoices = core.table(
  'qbo_invoices',
  {
    qboId: text('qbo_id').primaryKey(),
    docNumber: text('doc_number'),
    customerName: text('customer_name'),
    totalCents: bigint('total_cents', { mode: 'number' }).notNull(),
    balanceCents: bigint('balance_cents', { mode: 'number' }).notNull(),
    txnDate: date('txn_date'),
    dueDate: date('due_date'),
    lastPaymentDate: date('last_payment_date'),
    qboUpdatedAt: ts('qbo_updated_at'),
    syncedAt: ts('synced_at').notNull().defaultNow(),
  },
  (t) => [index('qbo_invoices_doc_idx').on(t.docNumber)],
);

export const jobBudgets = core.table('job_budgets', {
  jobId: uuid('job_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  /** Budgeted labor hours set by hand (null = use the accepted proposal's labor hours). */
  budgetHours: numeric('budget_hours', { precision: 10, scale: 2, mode: 'number' }),
  note: text('note'),
  updatedById: uuid('updated_by_id'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export interface CloseoutMark { at: string; byId: string | null; byName: string; note?: string }
export const jobCloseout = core.table('job_closeout', {
  jobId: uuid('job_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  /** { decision: 'enrolled' | 'declined', planId?, ... } */
  planDecision: jsonb('plan_decision').$type<(CloseoutMark & { decision: 'enrolled' | 'declined'; planId?: string }) | null>(),
  guideMadeAt: jsonb('guide_made').$type<CloseoutMark | null>(),
  registerSynced: jsonb('register_synced').$type<(CloseoutMark & { siteId: string; added: number }) | null>(),
  finalInvoice: jsonb('final_invoice').$type<(CloseoutMark & { milestoneId: string | null }) | null>(),
  changeOrdersAck: jsonb('change_orders_ack').$type<CloseoutMark | null>(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
export type JobCloseout = typeof jobCloseout.$inferSelect;

export const moneySettings = core.table('money_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedById: uuid('updated_by_id'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});


// ---------- Invoices and payments issued by ProTech OS (docs/features/payments.md, PAY-xxx) ----------

/** INV-1001, INV-1002, … (PAY-001). */
export const invoiceNumberSeq = core.sequence('invoice_number_seq', { startWith: 1001, increment: 1 });

export interface InvoiceLine { label: string; amountCents: number; detail?: string | null }

export const invoices = core.table(
  'invoices',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    /** INV-1001 */
    number: text('number').notNull(),
    /** Idempotency: one invoice per source (milestone:<id>, change-order:<id>, …). */
    sourceKey: text('source_key').notNull(),
    /** deposit | progress | final | change_order | service | other (shared/payments.ts) */
    kind: text('kind').notNull(),
    /** draft | issued | sent | partially_paid | paid | void */
    status: text('status').notNull().default('issued'),
    jobId: uuid('job_id').references(() => projects.id, { onDelete: 'set null' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    milestoneId: uuid('milestone_id'),
    changeOrderId: text('change_order_id'),
    label: text('label').notNull(),
    lines: jsonb('lines').$type<InvoiceLine[]>().notNull().default([]),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    /** What the payments put toward it (cards without the card fee, less refunds). */
    paidCents: bigint('paid_cents', { mode: 'number' }).notNull().default(0),
    /** ACH payments still clearing. */
    pendingCents: bigint('pending_cents', { mode: 'number' }).notNull().default(0),
    dueDate: date('due_date'),
    /** The client's private pay link token (unguessable, 43 characters). */
    payToken: text('pay_token').notNull(),
    issuedAt: ts('issued_at').notNull().defaultNow(),
    sentAt: ts('sent_at'),
    /** email | marked (a person sent the link) */
    sentVia: text('sent_via'),
    /** none | awaiting_approval | approved | sent | held */
    sendState: text('send_state').notNull().default('none'),
    sendDetail: text('send_detail'),
    sendCount: integer('send_count').notNull().default(0),
    approvedAt: ts('approved_at'),
    approvedById: uuid('approved_by_id'),
    paidAt: ts('paid_at'),
    voidedAt: ts('voided_at'),
    voidReason: text('void_reason'),
    createdById: uuid('created_by_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('invoices_number_idx').on(t.number),
    uniqueIndex('invoices_source_idx').on(t.sourceKey),
    uniqueIndex('invoices_token_idx').on(t.payToken),
    index('invoices_job_idx').on(t.jobId),
    index('invoices_customer_idx').on(t.customerId),
    index('invoices_milestone_idx').on(t.milestoneId),
    index('invoices_status_idx').on(t.status),
  ],
);
export type Invoice = typeof invoices.$inferSelect;

/** The payments ledger (PAY-030): every payment, from Stripe or recorded by hand. */
export const payments = core.table(
  'payments',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    invoiceId: uuid('invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
    /** A milestone paid by hand without a ProTech OS invoice (MNY-024). */
    milestoneId: uuid('milestone_id'),
    jobId: uuid('job_id').references(() => projects.id, { onDelete: 'set null' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    /** card | ach | check | cash | wire | other */
    method: text('method').notNull(),
    /** pending | succeeded | failed | refunded | partially_refunded | disputed */
    status: text('status').notNull(),
    /** stripe | manual | quickbooks */
    provider: text('provider').notNull(),
    /** Stripe PaymentIntent id, or the check / wire reference. */
    providerRef: text('provider_ref'),
    chargeId: text('charge_id'),
    livemode: boolean('livemode').notNull().default(false),
    /** Everything charged, card fee included. */
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    /** The card processing fee charged to the client (0 for bank payments). */
    surchargeCents: bigint('surcharge_cents', { mode: 'number' }).notNull().default(0),
    /** What goes toward the invoice: amount less the card fee. */
    appliedCents: bigint('applied_cents', { mode: 'number' }).notNull(),
    /** Stripe's fee (from the balance transaction); null until known, 0 for payments by hand. */
    feeCents: bigint('fee_cents', { mode: 'number' }),
    refundedCents: bigint('refunded_cents', { mode: 'number' }).notNull().default(0),
    /** "Visa ending 4242", "Chase checking ending 6789", "Check 1043". Never full numbers. */
    methodDetail: text('method_detail'),
    /** Stripe's state in words while it is pending (processing, waiting for bank verification). */
    providerStatus: text('provider_status'),
    verifyUrl: text('verify_url'),
    failureReason: text('failure_reason'),
    note: text('note'),
    receivedAt: ts('received_at').notNull().defaultNow(),
    settledAt: ts('settled_at'),
    /** A payment recorded by hand that an admin took back (kept, not deleted). */
    voidedAt: ts('voided_at'),
    /** True once emitPaymentRecorded went out (later changes emit emitPaymentChanged). */
    announced: boolean('announced').notNull().default(false),
    receiptState: text('receipt_state'),
    receiptDetail: text('receipt_detail'),
    recordedById: uuid('recorded_by_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('payments_provider_ref_idx').on(t.provider, t.providerRef).where(sql`provider = 'stripe'`),
    index('payments_invoice_idx').on(t.invoiceId),
    index('payments_job_idx').on(t.jobId),
    index('payments_customer_idx').on(t.customerId),
    index('payments_received_idx').on(t.receivedAt),
  ],
);
export type Payment = typeof payments.$inferSelect;

export const paymentRefunds = core.table(
  'payment_refunds',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    paymentId: uuid('payment_id').notNull().references(() => payments.id, { onDelete: 'cascade' }),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    reason: text('reason'),
    /** pending | succeeded | failed */
    status: text('status').notNull(),
    stripeRefundId: text('stripe_refund_id'),
    idempotencyKey: text('idempotency_key'),
    createdById: uuid('created_by_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('payment_refunds_payment_idx').on(t.paymentId), uniqueIndex('payment_refunds_stripe_idx').on(t.stripeRefundId)],
);
export type PaymentRefund = typeof paymentRefunds.$inferSelect;

/** Stripe webhook events, once each (PAY-022). */
export const stripeEvents = core.table('stripe_events', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  livemode: boolean('livemode').notNull(),
  /** processed | ignored | error */
  status: text('status').notNull(),
  detail: text('detail'),
  receivedAt: ts('received_at').notNull().defaultNow(),
});
