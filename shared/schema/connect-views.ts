// Session-private overlays. No shared Layout, proposal or attachment records.
import { sql } from 'drizzle-orm';
import { index, integer, jsonb, primaryKey, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { ViewContent, ViewKey, ViewPage, ViewPoint, ViewSource, ViewStroke, Viewport } from '../connect-views';
import { connectSessions } from './connect';
import { core, users } from './core';

const sessionId = () => uuid('session_id').notNull().references(() => connectSessions.id, { onDelete: 'cascade' });
const created = (name: string) => timestamp(name, { withTimezone: true }).notNull().default(sql`clock_timestamp()`);

export const connectPresence = core.table('connect_presence', {
  sessionId: sessionId(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  viewport: jsonb('viewport').$type<Viewport>().notNull(),
  pointer: jsonb('pointer').$type<ViewPoint>(),
  followingId: uuid('following_id'),
  showId: uuid('show_id'),
  showView: jsonb('show_view').$type<Viewport>(),
  shownAt: timestamp('shown_at', { withTimezone: true }),
  seenAt: created('seen_at'),
}, t => [primaryKey({ columns: [t.sessionId, t.userId] })]);

const pageFields = () => ({
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  sessionId: sessionId(),
  pageKey: jsonb('page_key').$type<ViewKey>().notNull(),
  userId: uuid('user_id').notNull().references(() => users.id),
  requestId: uuid('request_id').notNull(),
  createdAt: created('created_at'),
});
export const connectStrokes = core.table('connect_strokes', {
  ...pageFields(),
  points: jsonb('points').$type<ViewPoint[]>().notNull(),
  undoneAt: timestamp('undone_at', { withTimezone: true }),
}, t => [
  unique().on(t.sessionId, t.userId, t.requestId),
  index('connect_strokes_page').on(t.sessionId, t.pageKey, t.createdAt),
]);

export interface ReviewPage { page: ViewPage; content: ViewContent; source: ViewSource }
export const connectReviewCopies = core.table('connect_review_copies', {
  ...pageFields(),
  version: integer('version').notNull(),
  sourcePage: jsonb('source_page').$type<ReviewPage>().notNull(),
  strokes: jsonb('strokes').$type<ViewStroke[]>().notNull(),
}, t => [
  unique().on(t.sessionId, t.userId, t.requestId),
  index('connect_review_copies_page').on(t.sessionId, t.pageKey, t.createdAt),
]);
