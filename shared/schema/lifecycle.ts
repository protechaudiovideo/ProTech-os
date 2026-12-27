// Job lifecycle (plan 5.3, 5.5, 5.6; docs/features/lifecycle.md, LIF-xxx). Kept in the `core` schema next to
// core.projects (the job):
//  - job_lifecycle: one row per job: install dates, crew, stage confirmations by a person, the kickoff
//    checklist and the van sundries checklist.
//  - job_logins: client logins and Wi-Fi for the job; the secret parts are one AES-256-GCM blob (seal.ts).
//  - change_orders / change_order_items: one rolling draft per job; "Send" locks it for Ben's approval.
//  - daily_reports: the 8-section daily report, one reviewed report per job and day, preserving pre-review history.
//  - lifecycle_purchase_requests: the default store behind server/lifecycle/purchasing-hooks.ts (until the
//    Purchasing module takes these over).
//  - client_comms: client messages prepared on the job's schedule (each kind off by default).
//  - lifecycle_settings: small settings (client messages, van sundries template).
import type { ReportReview } from '../daily-reports';
import type { ChangeReview, FieldChangeInput } from '../field-change';
import { sql } from 'drizzle-orm';
import { boolean, date, index, integer, jsonb, numeric, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { core, files, projects, users } from './core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export interface StageConfirmation { depositCustomerId?: string | null; intakeSiteKey?: string; kickoffVersion?: string; at: string; byId: string | null; byName: string; note?: string }
export interface ChecklistMark { at: string; byId: string | null; byName: string; note?: string }

export const jobLifecycle = core.table('job_lifecycle', {
  jobId: uuid('job_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  /** First and last install day (local dates, YYYY-MM-DD). */
  installStart: date('install_start'),
  /** The manager explicitly removed the start. A materials list must not put it back. */
  installDateCleared: boolean('install_date_cleared').notNull().default(false),
  installEnd: date('install_end'),
  /** People assigned to the job (technicians and the project manager): their "My day" shows it. */
  crewUserIds: uuid('crew_user_ids').array().notNull().default(sql`'{}'::uuid[]`),
  /** Stage key → who confirmed it by hand, and when. */
  stageConfirmations: jsonb('stage_confirmations').$type<Record<string, StageConfirmation>>().notNull().default({}),
  /** Kickoff item key → who ticked it. */
  kickoff: jsonb('kickoff').$type<Record<string, ChecklistMark>>().notNull().default({}),
  /** Van sundries item (text) → who ticked it, for this job. */
  sundries: jsonb('sundries').$type<Record<string, ChecklistMark>>().notNull().default({}),
  updatedById: uuid('updated_by_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const jobLogins = core.table(
  'job_logins',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    jobId: uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    /** Plain label, e.g. "Wi-Fi (main)", "UniFi controller". Never the secret. */
    label: text('label').notNull(),
    /** wifi | app | device | other */
    kind: text('kind').notNull().default('other'),
    /** Address or app name, not secret (e.g. https://unifi.ui.com). */
    url: text('url'),
    /** { username, password, notes } sealed with DATA_ENCRYPTION_KEY. */
    sealed: text('sealed').notNull(),
    createdById: uuid('created_by_id'),
    updatedById: uuid('updated_by_id'),
    /** Hidden instead of deleted. */
    archivedAt: ts('archived_at'),
    expiresAt: ts('expires_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('job_logins_job_idx').on(t.jobId)],
);

export const jobAccessRequests = core.table('job_access_requests', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  jobId: uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  customerId: uuid('customer_id').notNull(),
  propertyId: uuid('property_id'),
  kind: text('kind').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  createdById: uuid('created_by_id').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  submittedAt: ts('submitted_at'),
  loginId: uuid('login_id').unique().references(() => jobLogins.id, { onDelete: 'set null' }),
}, t => [index('job_access_requests_job_idx').on(t.jobId)]);

export const changeOrders = core.table(
  'change_orders',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    jobId: uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    /** 1, 2, 3… per job ("Change order 2"). */
    seq: integer('seq').notNull(),
    /** draft | ready (waiting for Ben) | approved (ready to send to the client) | sent (marked by a person) | declined */
    status: text('status').notNull().default('draft'),
    title: text('title'),
    readyAt: ts('ready_at'),
    readyById: uuid('ready_by_id'),
    decidedAt: ts('decided_at'),
    decidedById: uuid('decided_by_id'),
    decisionNote: text('decision_note'),
    sentAt: ts('sent_at'),
    sentById: uuid('sent_by_id'),
    /** Fixed-price field authorization. Internal details must never be serialized to the client portal. */
    field: jsonb('field').$type<FieldChangeInput>(),
    reviewedSite: jsonb('reviewed_site').$type<{ customerId:string; propertyId:string|null }>(),
    fieldCosts: jsonb('field_costs').$type<Array<{ productId: string; quantity: number; unitCostCents: number | null }>>(),
    /** Pre-policy rows have no unit. They are technician hours in the office and crew hours in the field. */
    laborUnit: text('labor_unit').$type<'elapsed_crew_hour' | 'technician_hour' | 'capped_technician_hour'>(),
    /** Rate locked at creation for new orders, at submission for legacy office work. */
    laborRateCents: integer('labor_rate_cents'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('change_orders_job_seq_idx').on(t.jobId, t.seq),
    // One rolling draft per job.
    uniqueIndex('change_orders_one_draft_idx').on(t.jobId).where(sql`status = 'draft'`),
  ],
);

export const changeOrderItems = core.table(
  'change_order_items',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    changeOrderId: uuid('change_order_id').notNull().references(() => changeOrders.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    /** equipment | labor | credit | note */
    kind: text('kind').notNull(),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 12, scale: 2, mode: 'number' }).notNull().default(1),
    /** Equipment price each (cents); null until someone prices it. */
    unitPriceCents: integer('unit_price_cents'),
    /** Hours are elapsed. Record the actual headcount and apply the order’s billing unit at pricing. */
    technicians: integer('technicians'),
    hours: numeric('hours', { precision: 8, scale: 2, mode: 'number' }),
    /** Credits: the amount (cents, positive) and the recorded promise behind it. */
    creditCents: integer('credit_cents'),
    review: jsonb('review').$type<ChangeReview>(),
    promiseNote: text('promise_note'),
    promisedBy: text('promised_by'),
    promisedOn: date('promised_on'),
    note: text('note'),
    photoFileId: uuid('photo_file_id').references(() => files.id, { onDelete: 'set null' }),
    /** field | daily_report | bot | purchasing | office */
    source: text('source').notNull(),
    sourceRef: text('source_ref'),
    /** Same key on the same job is stored once (bots, purchasing and reports can repeat). */
    dedupeKey: text('dedupe_key'),
    createdById: uuid('created_by_id'),
    createdByName: text('created_by_name'),
    removedAt: ts('removed_at'),
    removedById: uuid('removed_by_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('change_order_items_co_idx').on(t.changeOrderId),
    uniqueIndex('change_order_items_dedupe_idx').on(t.jobId, t.dedupeKey),
  ],
);

export interface ToOrderLine { issueId?: string; item: string; quantity: number; note?: string }
export interface ScopeChangeLine { issueId?: string; description: string; note?: string }
export interface DailyReportSections { done: string; left: string; wentWell: string; didntGoWell: string; notes: string; changeOrders: string }

export const dailyReports = core.table(
  'daily_reports',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    jobId: uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    reportDate: date('report_date').notNull(),
    authorId: uuid('author_id').notNull().references(() => users.id),
    authorName: text('author_name').notNull(),
    sections: jsonb('sections').$type<DailyReportSections>().notNull(),
    review: jsonb('review').$type<ReportReview>(),
    submissionKey: text('submission_key'),
    toOrder: jsonb('to_order').$type<ToOrderLine[]>().notNull().default([]),
    scopeChanges: jsonb('scope_changes').$type<ScopeChangeLine[]>().notNull().default([]),
    submittedAt: ts('submitted_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('daily_reports_one_idx').on(t.jobId, t.reportDate, t.authorId), index('daily_reports_date_idx').on(t.reportDate),
    uniqueIndex('daily_reports_lead_idx').on(t.jobId, t.reportDate).where(sql`${t.review} is not null`)],
);

export const lifecyclePurchaseRequests = core.table(
  'lifecycle_purchase_requests',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    jobId: uuid('job_id').references(() => projects.id, { onDelete: 'set null' }),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 12, scale: 2, mode: 'number' }).notNull().default(1),
    note: text('note'),
    /** requested (a project manager or admin asked) | needed (a technician flagged it; Mike or Ben converts) */
    status: text('status').notNull(),
    source: text('source').notNull(),
    sourceRef: text('source_ref'),
    dedupeKey: text('dedupe_key').unique(),
    requestedById: uuid('requested_by_id'),
    requestedByName: text('requested_by_name'),
    /** Set when Purchasing picked it up (the lead wires purchasing-hooks.ts to the Purchasing module). */
    handedOffAt: ts('handed_off_at'),
    externalRef: text('external_ref'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('lifecycle_purchase_requests_job_idx').on(t.jobId)],
);

export const clientComms = core.table(
  'client_comms',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    jobId: uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    /** accounts_wifi_email | confirm_24h | morning_eta | review_request | checkin_2mo */
    kind: text('kind').notNull(),
    /** sms | email */
    channel: text('channel').notNull(),
    dueAt: ts('due_at').notNull(),
    /** prepared | queued (Auto SMS approval) | held | sent | failed | skipped */
    status: text('status').notNull().default('prepared'),
    recipient: text('recipient'),
    subject: text('subject'),
    body: text('body').notNull(),
    detail: text('detail'),
    smsMessageId: text('sms_message_id'),
    audience: text('audience').notNull().default('client'),
    contactId: uuid('contact_id'),
    contextVersion: text('context_version'),
    reviewedVersion: text('reviewed_version'),
    reviewedById: uuid('reviewed_by_id'),
    reviewedAt: ts('reviewed_at'),
    providerId: text('provider_id'),
    deliveredAt: ts('delivered_at'),
    /** One of each kind per job. */
    dedupeKey: text('dedupe_key').notNull().unique(),
    actedById: uuid('acted_by_id'),
    actedAt: ts('acted_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('client_comms_due_idx').on(t.status, t.dueAt), index('client_comms_job_idx').on(t.jobId)],
);

export const lifecycleSettings = core.table('lifecycle_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedById: uuid('updated_by_id'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export type JobLifecycle = typeof jobLifecycle.$inferSelect;
export type JobLogin = typeof jobLogins.$inferSelect;
export type ChangeOrder = typeof changeOrders.$inferSelect;
export type ChangeOrderItem = typeof changeOrderItems.$inferSelect;
export type DailyReport = typeof dailyReports.$inferSelect;
export type ClientComm = typeof clientComms.$inferSelect;
