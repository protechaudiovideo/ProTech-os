// Parking tickets (docs/features/parking-tickets.md, PKT-xxx), in the `core` schema next to the jobs and users they
// point at. No card data anywhere: Penny (GrokBot) pays on the PPA site with a card kept in her own vault and reports
// back the confirmation number and a receipt.
//  - parking_tickets: one row per ticket (what was read, how sure, who took it, the decision, Penny's claim and report)
//  - parking_ticket_images: the photos (front, back…), each a core.files row plus a thumbnail made in the browser
//  - parking_ticket_events: the ticket's history in plain words
//  - parking_settings: one row ('default'): the auto-pay limit (null = off) and the vehicle list
import { sql } from 'drizzle-orm';
import { boolean, date, index, integer, jsonb, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { core, files, projects } from './core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const parkingTickets = core.table(
  'parking_tickets',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    /** The browser's id for the upload, so a retry never stores the ticket twice. */
    clientId: uuid('client_id').notNull(),
    /** new | needs_review | awaiting_approval | ready_to_pay | sent_to_penny | paid | failed | disputed | void */
    status: text('status').notNull().default('new'),

    // What was read from the photo (or typed by a person). Money in cents. Never invented: unreadable stays null.
    citationNumber: text('citation_number'),
    plate: text('plate'),
    plateState: text('plate_state'),
    issueDate: date('issue_date', { mode: 'string' }),
    issueTime: text('issue_time'),
    violationCode: text('violation_code'),
    violationText: text('violation_text'),
    location: text('location'),
    fineCents: integer('fine_cents'),
    penaltyCents: integer('penalty_cents'),
    amountDueCents: integer('amount_due_cents'),
    dueDate: date('due_date', { mode: 'string' }),
    agency: text('agency'),
    /** Claude's confidence per field (0..1). */
    confidence: jsonb('confidence').$type<Record<string, number>>().notNull().default({}),
    /** Per field: unreadable | low_confidence | edited | confirmed. */
    flags: jsonb('flags').$type<Record<string, string>>().notNull().default({}),
    /** A person changed a payment field (number, plate, state, amount, agency): never paid automatically. */
    personEdited: boolean('person_edited').notNull().default(false),
    /** Why it waits for a person (plain sentences), recomputed whenever it changes. */
    reviewReasons: text('review_reasons').array().notNull().default(sql`'{}'::text[]`),
    duplicateOfId: uuid('duplicate_of_id'),
    /** A person pressed "Looks right": the fields they left as read are accepted as they are. */
    reviewedAt: ts('reviewed_at'),
    reviewedByName: text('reviewed_by_name'),

    // Reading with Claude.
    /** pending | reading | read | needs_reading */
    readStatus: text('read_status').notNull().default('pending'),
    readError: text('read_error'),
    readStartedAt: ts('read_started_at'),
    readAt: ts('read_at'),
    readModel: text('read_model'),
    readAttempts: integer('read_attempts').notNull().default(0),
    /** Claude's answer as it came (no images). */
    readRaw: jsonb('read_raw').$type<Record<string, unknown> | null>(),
    readUsage: jsonb('read_usage').$type<Record<string, number> | null>(),

    vehicle: text('vehicle'),
    jobId: uuid('job_id').references(() => projects.id, { onDelete: 'set null' }),
    note: text('note'),
    takenById: uuid('taken_by_id'),
    takenByName: text('taken_by_name'),

    // Ben's decision.
    approvalRequestedAt: ts('approval_requested_at'),
    approvedAmountCents: integer('approved_amount_cents'),
    approvedById: uuid('approved_by_id'),
    approvedByName: text('approved_by_name'),
    approvedAt: ts('approved_at'),
    approvedAuto: boolean('approved_auto').notNull().default(false),
    /** Each time it becomes "ready to pay" (approval, auto approval, try again): one GrokBot push per value. */
    readyAt: ts('ready_at'),
    decisionNote: text('decision_note'),

    // Penny's claim (about 60 minutes) and report.
    claimedBy: text('claimed_by'),
    claimedByName: text('claimed_by_name'),
    claimedAt: ts('claimed_at'),
    claimExpiresAt: ts('claim_expires_at'),
    /** The amount the PPA site showed when it differed from the ticket (report_changed). */
    ppaAmountCents: integer('ppa_amount_cents'),
    ppaNote: text('ppa_note'),
    confirmationNumber: text('confirmation_number'),
    paidAmountCents: integer('paid_amount_cents'),
    paidAt: ts('paid_at'),
    paidByName: text('paid_by_name'),
    receiptText: text('receipt_text'),
    receiptUrl: text('receipt_url'),
    receiptFileId: uuid('receipt_file_id').references(() => files.id),
    /** The copy filed in Files › Parking tickets (core.drive_items). */
    receiptDriveItemId: uuid('receipt_drive_item_id'),
    failureReason: text('failure_reason'),

    updatedById: uuid('updated_by_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('parking_tickets_client_idx').on(t.clientId),
    index('parking_tickets_status_idx').on(t.status),
    index('parking_tickets_citation_idx').on(t.citationNumber),
    index('parking_tickets_taken_by_idx').on(t.takenById, t.createdAt),
    index('parking_tickets_due_idx').on(t.dueDate),
  ],
);

export const parkingTicketImages = core.table(
  'parking_ticket_images',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    ticketId: uuid('ticket_id').notNull().references(() => parkingTickets.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    fileId: uuid('file_id').notNull().references(() => files.id),
    thumbFileId: uuid('thumb_file_id').references(() => files.id),
    width: integer('width'),
    height: integer('height'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('parking_ticket_images_pos_idx').on(t.ticketId, t.position)],
);

export const parkingTicketEvents = core.table(
  'parking_ticket_events',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    ticketId: uuid('ticket_id').notNull().references(() => parkingTickets.id, { onDelete: 'cascade' }),
    /** captured | read | edited | review | approval | approved | auto_approved | disputed | void | claimed | changed | paid | failed | retry | released | reminder | pushed */
    kind: text('kind').notNull(),
    byName: text('by_name'),
    /** Plain words. Amounts appear here; only people who may see the ticket read it. */
    text: text('text').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('parking_ticket_events_ticket_idx').on(t.ticketId, t.createdAt)],
);

export const parkingSettings = core.table('parking_settings', {
  key: text('key').primaryKey(),
  autoPayLimitCents: integer('auto_pay_limit_cents'),
  vehicles: text('vehicles').array().notNull().default(sql`'{}'::text[]`),
  claimMinutes: integer('claim_minutes').notNull().default(60),
  updatedById: uuid('updated_by_id'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export type ParkingTicket = typeof parkingTickets.$inferSelect;
export type ParkingTicketImage = typeof parkingTicketImages.$inferSelect;
