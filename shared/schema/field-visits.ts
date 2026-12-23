import { sql } from 'drizzle-orm';
import { bigserial, date, index, jsonb, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { VisitEvidence, VisitPhase, VisitPlan } from '../field-visits';
import { core, projects, properties, users } from './core';

const ts = (name: string) => timestamp(name, { withTimezone: true });
const person = (name: string) => uuid(name).references(() => users.id, { onDelete: 'set null' });

export const fieldVisits = core.table(
  'field_visits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    propertyId: uuid('property_id').references(() => properties.id, { onDelete: 'set null' }),
    roomKey: text('room_key').notNull(),
    room: text('room').notNull(),
    phase: text('phase').$type<VisitPhase>().notNull(),
    visitDate: date('visit_date').notNull(),
    crewUserIds: uuid('crew_user_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    managerId: person('manager_id'),
    plan: jsonb('plan').$type<VisitPlan>().notNull(),
    fingerprint: text('fingerprint').notNull(),
    revision: uuid('revision').notNull().defaultRandom(),
    scheduleRevision: uuid('schedule_revision').notNull().defaultRandom(),
    version: uuid('version').notNull().defaultRandom(),
    cancelledAt: ts('cancelled_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('field_visits_job').on(t.jobId, t.visitDate),
    index('field_visits_day')
      .on(t.visitDate)
      .where(sql`${t.cancelledAt} is null`),
  ],
);

export const fieldEvidence = core.table(
  'field_evidence',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sequence: bigserial('sequence', { mode: 'number' }).notNull(),
    visitId: uuid('visit_id')
      .notNull()
      .references(() => fieldVisits.id, { onDelete: 'cascade' }),
    revision: uuid('revision').notNull(),
    basis: text('basis').notNull(),
    checkId: text('check_id').notNull(),
    label: text('label').notNull(),
    outcome: text('outcome').$type<VisitEvidence['outcome']>().notNull(),
    note: text('note').notNull(),
    photos: uuid('photos')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    signer: text('signer'),
    ownerId: person('owner_id'),
    dueDate: date('due_date'),
    snapshot: jsonb('snapshot'),
    authorId: uuid('author_id').notNull(),
    author: text('author').notNull(),
    via: text('via').notNull(),
    requestId: uuid('request_id').notNull(),
    requestDigest: text('request_digest').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('field_evidence_replay').on(t.authorId, t.requestId),
    index('field_evidence_history').on(t.visitId, t.sequence),
  ],
);

export type FieldVisitRow = typeof fieldVisits.$inferSelect;
export type FieldEvidenceRow = typeof fieldEvidence.$inferSelect;
