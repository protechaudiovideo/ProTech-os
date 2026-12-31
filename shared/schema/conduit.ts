import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { Run } from '../conduit/engine';
import { users } from './core';
import { projects, projectsSchema } from './projects';

export const conduitPlans = projectsSchema.table('conduit_plans', {
  projectId: varchar('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  runs: jsonb('runs').$type<Run[]>().notNull(),
  jobId: uuid('job_id'),
  calculationKey: text('calculation_key').notNull(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  queuedAt: timestamp('queued_at', { withTimezone: true }),
}, t => [
  check('conduit_plans_version_check', sql`${t.version} > 0`),
  check('conduit_plans_runs_check', sql`jsonb_typeof(${t.runs}) = 'array' AND jsonb_array_length(${t.runs}) <= 50`),
  index('conduit_review_idx').on(t.queuedAt, t.projectId).where(sql`${t.queuedAt} is not null`),
]);
