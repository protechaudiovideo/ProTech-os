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
import { bigint, date, index, integer, jsonb, numeric, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { core, projects } from './core';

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
    milestoneId: uuid('milestone_id').notNull().references(() => invoiceMilestones.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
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
  (t) => [uniqueIndex('invoice_reminders_one_idx').on(t.milestoneId, t.level), index('invoice_reminders_status_idx').on(t.status)],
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

