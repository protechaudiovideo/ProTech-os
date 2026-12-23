import { bigint, boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { core } from './core';
import type { EngineeringReview, ProductLesson, ReviewResult } from '../engineering';

const time = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();

// The migration references proposals.quotes, a Fieldline table managed outside Drizzle.
export const engineeringReviews = core.table('engineering_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: text('tenant_id').notNull(),
  quoteId: text('quote_id').notNull(),
  visibility: text('visibility').notNull(),
  authorId: uuid('author_id').notNull(),
  fingerprint: text('fingerprint').notNull(),
  designBasis: jsonb('design_basis').$type<{ intent: string; equipment: Record<string, string> }>(),
  revision: uuid('revision').notNull().defaultRandom(),
  quoteRev: bigint('quote_rev', { mode: 'number' }).notNull(),
  notes: text('notes').notNull().default(''),
  answers: jsonb('answers').$type<Record<string, string>>().notNull().default({}),
  result: jsonb('result').$type<ReviewResult>().notNull(),
  status: text('status').$type<EngineeringReview['status']>().notNull(),
  checkedAt: time('checked_at'),
  nextCheck: time('next_check'),
  forceResearch: boolean('force_research').notNull().default(false),
  automaticRun: boolean('automatic_run').notNull().default(false),
  allowanceStatus: text('allowance_status').$type<'pending' | 'declined' | 'approved'>(),
  allowanceMonth: text('allowance_month'),
  allowanceRequestedAt: timestamp('allowance_requested_at', { withTimezone: true }),
  allowanceEnvironment: text('allowance_environment'),
});
export const engineeringSettings = core.table('engineering_settings', {
  environment: text('environment').primaryKey(),
  sealedKey: text('sealed_key'),
  approverId: uuid('approver_id'),
  enabled: boolean('enabled').notNull().default(false),
  auto: boolean('auto').notNull().default(false),
  monthlyLimit: integer('monthly_limit').notNull().default(0),
});
export const engineeringRuns = core.table('engineering_runs', {
  id: uuid('id').primaryKey(),
  environment: text('environment').notNull(),
  model: text('model').notNull(),
  startedAt: time('started_at'),
  outcome: text('outcome').notNull().default('started'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  searches: integer('searches'),
  quoteId: text('quote_id'),
  costMicros: bigint('cost_micros', { mode: 'number' }),
  cachedTokens: integer('cached_tokens'),
  reused: integer('reused').notNull().default(0),
  extra: boolean('extra').notNull().default(false),
  incomplete: boolean('incomplete').notNull().default(true),
});
export const engineeringLessons = core.table('engineering_lessons', {
  id: uuid('id').primaryKey().defaultRandom(),
  reviewId: uuid('review_id')
    .notNull()
    .references(() => engineeringReviews.id, { onDelete: 'cascade' }),
  productId: text('product_id').notNull(),
  identity: text('identity').notNull(),
  lesson: jsonb('lesson').$type<ProductLesson>().notNull(),
});
