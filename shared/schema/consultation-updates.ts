import { sql } from 'drizzle-orm';
import { date, index, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { VisitChange } from '../visits';
import { core, leadCallOutcomes, properties } from './core';
import { calendarBookings } from './integrations';

export const consultationUpdates = core.table(
  'consultation_updates',
  {
    id: uuid('id').primaryKey(),
    bookingId: uuid('booking_id').notNull().references(() => leadCallOutcomes.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    action: text('action').$type<VisitChange>().notNull(),
    propertyId: uuid('property_id').references(() => properties.id, { onDelete: 'set null' }),
    visitOn: date('visit_on'),
    calendarBookingId: uuid('calendar_booking_id').references(() => calendarBookings.id, { onDelete: 'set null' }),
    consultationId: uuid('consultation_id'), // proposals.consultations FK in SQL
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  t => [
    index('consultation_updates_booking_idx').on(t.bookingId, t.createdAt.desc()),
    index('consultation_updates_calendar_idx').on(t.calendarBookingId).where(sql`${t.calendarBookingId} is not null`),
  ],
);
