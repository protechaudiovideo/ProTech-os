// Intake module (Phase 3): the "elevate." site-walkthrough questionnaire, saved on the server
// instead of one browser (D-04, audit A-INT-02), filled in by staff or by the client through a
// private link (D-15). Credential-type answers are encrypted at rest (audit A-INT-01).
import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { customers, projects } from './core';

export const intake = pgSchema('intake');

export const intakes = intake.table(
  'intakes',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    name: text('name').notNull(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    /** The job this intake is for, when started from a job ("Start site intake", LIF-010). */
    coreProjectId: uuid('core_project_id').references(() => projects.id, { onDelete: 'set null' }),
    /** Stable site evidence. Optional on earlier, unconfirmed or customer-only forms. */
    siteJobId: uuid('site_job_id'),
    propertyId: uuid('property_id'),
    propertyKey: text('property_key'),
    propertyConfirmedAt: timestamp('property_confirmed_at', { withTimezone: true }),
    propertyConfirmedBy: uuid('property_confirmed_by'),
    /** Question id → { value?, values?, other?, notes? } for every non-sensitive question. */
    answers: jsonb('answers').notNull().default({}),
    /** The sensitive questions' answers as one AES-256-GCM encrypted JSON blob (iv.tag.data, base64url). */
    sealed: text('sealed'),
    /** Question ids are frozen; a change of the config bumps this (audit A-INT-11). */
    schemaVersion: integer('schema_version').notNull().default(1),
    /** Bumped on every save, so a stale tab can tell its copy is old (audit A-INT-07). */
    version: integer('version').notNull().default(1),
    createdById: uuid('created_by_id'),
    updatedById: uuid('updated_by_id'),
    updatedByClient: timestamp('updated_by_client_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('intakes_customer_idx').on(t.customerId), index('intakes_job_site_idx').on(t.coreProjectId, t.propertyId)],
);

/** The private link a client uses to fill in their intake (D-15). One active link per intake. */
export const intakeLinks = intake.table(
  'intake_links',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    intakeId: uuid('intake_id').notNull().references(() => intakes.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    createdById: uuid('created_by_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (t) => [index('intake_links_intake_idx').on(t.intakeId)],
);

export type Intake = typeof intakes.$inferSelect;
