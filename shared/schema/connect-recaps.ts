import { sql } from 'drizzle-orm';
import { check, index, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { core, users } from './core';
import { connectSessions } from './connect';

// A detached or ambiguous source stays reserved here. It must never be
// processed as a client meeting, even after Connect has been switched off.
export const connectRecaps = core.table('connect_recaps', {
  meetingId: text('meeting_id').primaryKey(),
  sessionId: uuid('session_id').references(() => connectSessions.id),
  ownerEmail: text('owner_email'),
  status: text('status').$type<'pending' | 'review' | 'failed' | 'ready' | 'detached'>().notNull(),
  basis: text('basis').notNull(),
  confirmedById: uuid('confirmed_by_id').references(() => users.id),
  sealedRecap: text('sealed_recap'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  uniqueIndex('connect_one_ready_recap').on(t.sessionId).where(sql`${t.status} = 'ready'`),
  index('connect_recap_review').on(t.sessionId, t.status, t.updatedAt),
  check('connect_recap_status', sql`${t.status} IN ('pending','review','failed','ready','detached')`),
  check('connect_recap_content', sql`(${t.status} = 'ready') = (${t.sealedRecap} IS NOT NULL)
    AND (${t.status} <> 'ready' OR (${t.sessionId} IS NOT NULL AND ${t.ownerEmail} IS NOT NULL))`),
]);
export type ConnectRecap = typeof connectRecaps.$inferSelect;
