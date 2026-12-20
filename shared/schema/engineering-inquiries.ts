import { boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { core } from './core';
import { engineeringReviews } from './engineering';
import type { InquiryDraft, InquiryEvent, InquiryState } from '../engineering-inquiries';

export const engineeringInquiries = core.table('engineering_inquiries', {
  id: uuid('id').primaryKey().defaultRandom(),
  environment: text('environment').notNull(),
  reviewId: uuid('review_id')
    .notNull()
    .references(() => engineeringReviews.id, { onDelete: 'cascade' }),
  findingId: text('finding_id').notNull(),
  version: integer('version').notNull().default(1),
  draft: jsonb('draft').$type<InquiryDraft>().notNull(),
  events: jsonb('events').$type<InquiryEvent[]>().notNull().default([]),
  state: text('state').$type<InquiryState>().notNull(),
  dueAt: timestamp('due_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  pollAt: timestamp('poll_at', { withTimezone: true }),
  pollError: boolean('poll_error').notNull().default(false),
});
