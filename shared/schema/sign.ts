// Sign module (Phase 3): ProTech's own e-signature service, ported from the ProTech Sign app.
// Files are write-once in private storage and referenced by key with their SHA-256; the audit trail
// is a per-document hash chain (features SGN-028..033).
import { sql } from 'drizzle-orm';
import { bigserial, boolean, index, integer, jsonb, pgSchema, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { customers } from './core';

export const sign = pgSchema('sign');
const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const ts = (name: string) => timestamp(name, { withTimezone: true });

export const SIGN_STATUSES = ['Draft', 'Sent', 'Viewed', 'Partially Signed', 'Completed', 'Declined', 'Expired', 'Voided'] as const;
export const ACTIVE_STATUSES = ['Sent', 'Viewed', 'Partially Signed'] as const;

export const signDocuments = sign.table(
  'documents',
  {
    id: id(),
    title: text('title').notNull(),
    status: text('status').notNull().default('Draft'),
    originalKey: text('original_key').notNull(),
    originalHash: text('original_hash').notNull(),
    originalName: text('original_name'),
    preparedKey: text('prepared_key').notNull(),
    preparedHash: text('prepared_hash').notNull(),
    finalKey: text('final_key'),
    finalHash: text('final_hash'),
    certificateKey: text('certificate_key'),
    /** A-SGN-04: the certificate is hash-checked like every other PDF. */
    certificateHash: text('certificate_hash'),
    pageCount: integer('page_count').notNull(),
    sequential: boolean('sequential').notNull().default(false),
    message: text('message').notNull().default(''),
    expirationDays: integer('expiration_days').notNull().default(30),
    expiresAt: ts('expires_at'),
    sentAt: ts('sent_at'),
    completedAt: ts('completed_at'),
    lastReminderAt: ts('last_reminder_at'),
    version: integer('version').notNull().default(1),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    /** A-SGN-08: deleted drafts stay as tombstones so the "Draft deleted" audit event survives. */
    deletedAt: ts('deleted_at'),
    createdById: uuid('created_by_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('sign_documents_status_idx').on(t.status), index('sign_documents_updated_idx').on(t.updatedAt)],
);

export const signRecipients = sign.table(
  'recipients',
  {
    id: uuid('id').primaryKey(),
    documentId: uuid('document_id').notNull().references(() => signDocuments.id, { onDelete: 'cascade' }),
    name: text('name').notNull().default(''),
    email: text('email').notNull(),
    role: text('role').notNull().default('Client'),
    signingOrder: integer('signing_order').notNull().default(1),
    requireCode: boolean('require_code').notNull().default(false),
    status: text('status').notNull().default('Pending'),
    viewedAt: ts('viewed_at'),
    signedAt: ts('signed_at'),
    tokenHash: text('token_hash'),
    codeHash: text('code_hash'),
    codeExpires: ts('code_expires'),
    codeAttempts: integer('code_attempts').notNull().default(0),
  },
  (t) => [index('sign_recipients_document_idx').on(t.documentId), uniqueIndex('sign_recipients_token_idx').on(t.tokenHash)],
);

export const signFields = sign.table(
  'fields',
  {
    id: uuid('id').primaryKey(),
    documentId: uuid('document_id').notNull().references(() => signDocuments.id, { onDelete: 'cascade' }),
    recipientId: uuid('recipient_id').notNull().references(() => signRecipients.id, { onDelete: 'cascade' }),
    /** { type, page, x, y, width, height (fractions of the page), required, label } */
    data: jsonb('data').notNull(),
    /** Typed text, "true"/"false", a date, a name, or for signatures/initials the storage key of the PNG. */
    value: text('value'),
    /** A-SGN-05: signature images are hash-checked, and how each was made is kept. */
    valueHash: text('value_hash'),
    valueMethod: text('value_method'), // 'drawn' | 'typed'
  },
  (t) => [index('sign_fields_document_idx').on(t.documentId)],
);

export const signAudit = sign.table(
  'audit',
  {
    id: uuid('id').primaryKey(),
    sequence: bigserial('sequence', { mode: 'number' }).notNull(),
    documentId: uuid('document_id').notNull(),
    documentTitle: text('document_title').notNull(),
    action: text('action').notNull(),
    actor: text('actor').notNull(),
    detail: text('detail').notNull().default(''),
    ip: text('ip').notNull().default(''),
    userAgent: text('user_agent').notNull().default(''),
    version: integer('version').notNull(),
    createdAt: ts('created_at').notNull(),
    previousHash: text('previous_hash').notNull(),
    eventHash: text('event_hash').notNull(),
  },
  (t) => [index('sign_audit_document_idx').on(t.documentId, t.sequence)],
);

export const signTemplates = sign.table('templates', {
  id: id(),
  name: text('name').notNull(),
  category: text('category').notNull().default(''),
  data: jsonb('data').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const signContacts = sign.table('contacts', {
  id: id(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  role: text('role').notNull().default('Client'),
  company: text('company').notNull().default(''),
});

export const signSettings = sign.table('settings', {
  id: integer('id').primaryKey().default(1),
  data: jsonb('data').notNull(),
});

export const signUploads = sign.table('uploads', {
  id: id(),
  storageKey: text('storage_key').notNull().unique(),
  ownerId: uuid('owner_id').notNull(),
  name: text('name').notNull(),
  size: integer('size').notNull(),
  contentType: text('content_type').notNull(),
  consumed: boolean('consumed').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const signEmailJobs = sign.table(
  'email_jobs',
  {
    id: id(),
    documentId: uuid('document_id').notNull(),
    kind: text('kind').notNull(), // invitation | verification | completed | voided | declined
    recipient: text('recipient').notNull(),
    /** Encrypted message (links are bearer secrets); cleared once sent or cancelled. */
    payload: text('payload'),
    status: text('status').notNull().default('Queued'),
    attempts: integer('attempts').notNull().default(0),
    nextAttempt: ts('next_attempt').notNull().defaultNow(),
    /** A-SGN-10: a short lease instead of a transaction held open around the provider call. */
    leaseUntil: ts('lease_until'),
    providerId: text('provider_id'),
    lastError: text('last_error'),
    /** A-SGN-11: delivery-status polling stops after a while. */
    polledAt: ts('polled_at'),
    pollCount: integer('poll_count').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('sign_email_jobs_status_idx').on(t.status, t.nextAttempt), index('sign_email_jobs_document_idx').on(t.documentId)],
);

export const signEmailAttempts = sign.table('email_attempts', {
  id: id(),
  jobId: uuid('job_id').notNull().references(() => signEmailJobs.id, { onDelete: 'cascade' }),
  attempt: integer('attempt').notNull(),
  httpStatus: integer('http_status'),
  outcome: text('outcome').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});
