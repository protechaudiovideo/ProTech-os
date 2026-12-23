import { jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { Caution, Part, Observation, ObservationReview } from '../engineering-observations';
import { core } from './core';

export const observations = core.table('engineering_observations', {
  id: uuid('id').primaryKey().defaultRandom(),
  incident: text('incident').notNull().unique(),
  revision: uuid('revision').notNull().defaultRandom(),
  status: text('status').$type<Observation['status']>().notNull().default('candidate'),
  issue: text('issue').$type<Caution>().notNull(),
  parts: jsonb('parts').$type<Part[]>().notNull(),
  evidence: text('evidence').notNull().default(''),
  reference: text('reference').notNull().default(''),
  review: jsonb('review').$type<ObservationReview>(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});
