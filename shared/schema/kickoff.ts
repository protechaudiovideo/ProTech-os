import { bigint, index, jsonb, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { core, projects, users } from './core';
import type { KickoffEvent } from '../kickoff';

export const jobKickoffEvents = core.table('job_kickoff_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventNo: bigint('event_no', { mode: 'number' }).generatedAlwaysAsIdentity(),
  jobId: uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  operationId: uuid('operation_id').notNull(),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  actorName: text('actor_name').notNull(),
  version: text('version').notNull(),
  data: jsonb('data').$type<KickoffEvent>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique().on(table.jobId, table.operationId),
  index('job_kickoff_history').on(table.jobId, table.eventNo.desc()),
]);
