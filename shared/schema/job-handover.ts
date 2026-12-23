import { sql } from 'drizzle-orm';
import { boolean, date, index, integer, jsonb, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { core, projects, users } from './core';
import type { HandoverEvent } from '../job-handover';
import type { ProfitEvidence, ProfitInputs } from '../job-profit';

const jobKey = () => uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' });
const stamp = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();

export const jobHandovers = core.table('job_handovers', {
  jobId: jobKey().primaryKey(),
  revision: integer('revision').notNull().default(0),
  trainedOn: date('trained_on'),
  trainingSummary: text('training_summary'),
  programmedOn: date('programmed_on'),
  programmingSummary: text('programming_summary'),
  handoverOn: date('handover_on'),
  demonstration: text('demonstration'),
  acceptedBy: text('accepted_by'),
  punchCompleteOn: date('punch_complete_on'),
  supportOwner: text('support_owner'),
  supportOn: date('support_on'),
  debrief: text('debrief'),
  updatedAt: stamp('updated_at'),
});

export const jobPunchItems = core.table('job_punch_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  jobId: uuid('job_id').notNull().references(() => jobHandovers.jobId, { onDelete: 'cascade' }),
  action: text('action').notNull(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  dueDate: date('due_date').notNull(),
  blocking: boolean('blocking').notNull(),
  resolvedOn: date('resolved_on'),
  resolution: text('resolution'),
  resolvedBy: text('resolved_by'),
  createdAt: stamp('created_at'),
}, t => [
  index('job_punch_open_idx').on(t.ownerId, t.dueDate).where(sql`resolved_on is null`),
  index('job_punch_by_job_idx').on(t.jobId, t.dueDate),
]);

export const jobHandoverEvents = core.table('job_handover_events', {
  jobId: uuid('job_id').notNull().references(() => jobHandovers.jobId, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  operationId: uuid('operation_id').notNull(),
  fingerprint: text('fingerprint').notNull(),
  actorId: uuid('actor_id').notNull(),
  actorName: text('actor_name').notNull(),
  via: text('via').notNull(),
  event: text('event').$type<HandoverEvent['kind']>().notNull(),
  detail: jsonb('detail').$type<HandoverEvent & {
    site: { customerId: string | null; propertyId: string | null };
  }>().notNull(),
  recordedAt: stamp('recorded_at'),
}, t => [
  primaryKey({ columns: [t.jobId, t.revision] }),
  unique('job_handover_events_job_id_operation_id_key').on(t.jobId, t.operationId),
]);

export const jobProfitReviews = core.table('job_profit_reviews', {
  jobId: jobKey(),
  revision: integer('revision').notNull(),
  ownerId: uuid('owner_id').notNull(),
  inputs: jsonb('inputs').$type<ProfitInputs>().notNull(),
  evidence: jsonb('evidence').$type<ProfitEvidence>().notNull(),
  sourceRevision: text('source_revision').notNull(),
  finalized: boolean('finalized').notNull().default(false),
  reviewedAt: stamp('reviewed_at'),
}, t => [primaryKey({ columns: [t.jobId, t.revision] })]);
