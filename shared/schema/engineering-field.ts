import { date, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { core, projects, users } from './core';
import type { FieldGuide, FieldOutcome } from '../engineering-field';

export const engineeringField = core.table('engineering_field', {
  id: uuid('id').primaryKey().defaultRandom(),
  jobId: uuid('job_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  requestId: uuid('request_id').notNull(),
  parentId: uuid('parent_id'),
  question: text('question').notNull(),
  modelNames: text('model_names').array().notNull().default([]),
  photoIds: uuid('photo_ids').array().notNull().default([]),
  guides: jsonb('guides').$type<FieldGuide[]>().notNull().default([]),
  answer: text('answer'),
  error: text('error'),
  outcome: text('outcome').$type<FieldOutcome>(),
  fix: text('fix'),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  reportDate: date('report_date'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
