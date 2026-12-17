// Communications integrations (plan 5.12; docs/features/integrations.md, INTG-xxx). Kept in the `core` schema:
//  - integration_settings: one row per connection (justcall, fireflies, google_calendar, slack) with its on/off
//    switch (default off) and small settings such as Slack channels. Keys are never stored here; they are
//    environment settings (Vercel), like every other key in ProTech OS.
//  - integration_events: what each connection received or sent, newest first on the Integrations page; the
//    (integration, external_id) pair is unique, so a webhook that fires twice is handled once.
//  - meeting_notes: Fireflies meetings filed on a customer, with their action items (one row per meeting id).
//  - calendar_bookings: calendar events ProTech OS created or holds for Google Calendar (jobs, service,
//    consultations). Held until the Google Calendar switch and OUTBOUND_ENABLED are both on.
//  - google_calendar_connection: the one admin Google Calendar connection (D-44), Ben's own account, sealed tokens.
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { core, customers, projects, timelineEvents, users } from './core';

// 'plaud' (wave 4B, docs/features/consultations.md): the Plaud recorder card; its webhook secret is generated in the app.
export const INTEGRATION_KEYS = ['justcall', 'fireflies', 'google_calendar', 'slack', 'plaud'] as const;
export type IntegrationKey = (typeof INTEGRATION_KEYS)[number];

export const SLACK_KINDS = ['order_shipped', 'payment_received', 'change_order_waiting', 'package_exception'] as const;
export type SlackKind = (typeof SLACK_KINDS)[number];

export const integrationSettings = core.table('integration_settings', {
  key: text('key').primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  /** Small per-integration settings, e.g. { channels: { order_shipped: '#orders' } } for Slack. Never keys. */
  config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
  updatedById: uuid('updated_by_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const integrationEvents = core.table(
  'integration_events',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    integration: text('integration').notNull(),
    /** e.g. call, text, meeting, slot_check, event_created, order_shipped */
    kind: text('kind').notNull(),
    /** The provider's id (call id, meeting id): the same id is processed once. */
    externalId: text('external_id'),
    /** filed | review | ignored | held | sent | error */
    status: text('status').notNull(),
    /** One plain-language line for the Integrations page (no secrets, no message bodies). */
    summary: text('summary').notNull(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    data: jsonb('data'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('integration_events_external_idx').on(t.integration, t.externalId),
    index('integration_events_recent_idx').on(t.integration, t.createdAt),
  ],
);

export const meetingNotes = core.table('meeting_notes', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  source: text('source').notNull().default('fireflies'),
  meetingId: text('meeting_id').notNull().unique(),
  /** Null while the meeting waits on the CRM review list. */
  customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  durationMinutes: integer('duration_minutes'),
  summary: text('summary'),
  /** Plain strings, one per action item. */
  actionItems: jsonb('action_items').$type<string[]>().notNull().default([]),
  attendees: jsonb('attendees').$type<Array<{ name: string | null; email: string | null }>>().notNull().default([]),
  transcriptUrl: text('transcript_url'),
  /** filed (on a customer) | review (on the CRM review list) */
  status: text('status').notNull(),
  timelineEventId: uuid('timeline_event_id').references(() => timelineEvents.id, { onDelete: 'set null' }),
  /** When the action items were handed to the approvals inbox (onMeetingActionItems); null until then. */
  actionItemsHandedAt: timestamp('action_items_handed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const CALENDAR_EVENT_TYPES = ['project', 'service_call', 'consultation', 'meeting'] as const;
export type CalendarEventType = (typeof CALENDAR_EVENT_TYPES)[number];

export const calendarBookings = core.table(
  'calendar_bookings',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    eventType: text('event_type').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    location: text('location'),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    /** Google calendar the event belongs on (one of GOOGLE_CALENDAR_IDS). */
    calendarId: text('calendar_id'),
    googleEventId: text('google_event_id'),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    /** held (saved in ProTech OS only) | synced (on Google Calendar) | error | cancelled */
    status: text('status').notNull().default('held'),
    lastError: text('last_error'),
    createdById: uuid('created_by_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('calendar_bookings_time_idx').on(t.startsAt, t.endsAt)],
);

/** A calendar on the connected Google account, as calendarList returned it (cached for the picker). */
export interface GoogleCalendarListEntry {
  id: string;
  summary: string;
  primary: boolean;
  /** owner | writer | reader | freeBusyReader */
  accessRole: string | null;
}

/**
 * The one admin Google Calendar connection (D-44; docs/features/integrations.md INTG-045..INTG-054): Ben's own
 * Google account, connected with OAuth in Admin → Integrations. Every module that reads a calendar (Auto SMS,
 * Time Clock, Projects, the calendar check and bookings) goes through server/integrations/calendar. One row,
 * id 'default'. The tokens are sealed with DATA_ENCRYPTION_KEY and never leave the server.
 */
export const googleCalendarConnection = core.table('google_calendar_connection', {
  id: text('id').primaryKey(),
  /** The Google account that was connected (its primary calendar's id). */
  googleEmail: text('google_email').notNull(),
  /** { accessToken, refreshToken, accessExpiresAt } sealed with DATA_ENCRYPTION_KEY. */
  sealedTokens: text('sealed_tokens').notNull(),
  /** The scopes Google granted, space-separated. */
  scopes: text('scopes'),
  /** Calendars ProTech OS reads (ticked in the picker). */
  calendarIds: text('calendar_ids').array().notNull().default(sql`'{}'::text[]`),
  /** Where new bookings go, and the first calendar read; one of calendarIds. */
  defaultCalendarId: text('default_calendar_id'),
  /** The account's calendars as last listed by Google (for the picker and calendar names). */
  calendars: jsonb('calendars').$type<GoogleCalendarListEntry[]>().notNull().default([]),
  connectedById: uuid('connected_by_id').references(() => users.id, { onDelete: 'set null' }),
  connectedAt: timestamp('connected_at', { withTimezone: true }).notNull().defaultNow(),
  /** Last time a calendar was read successfully. */
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  lastError: text('last_error'),
  lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type GoogleCalendarConnection = typeof googleCalendarConnection.$inferSelect;
export type IntegrationEvent = typeof integrationEvents.$inferSelect;
export type MeetingNote = typeof meetingNotes.$inferSelect;
export type CalendarBooking = typeof calendarBookings.$inferSelect;

/** Single company reporting grant. The Login with Amazon client secret stays in the deployment. */
export const amazonBusinessConnection = core.table('amazon_business_connection', {
  id: text('id').primaryKey(),
  tokenSealed: text('token_sealed').notNull(),
  connectedById: uuid('connected_by_id').references(() => users.id, { onDelete: 'set null' }),
  connectedAt: timestamp('connected_at', { withTimezone: true }).notNull().defaultNow(),
});
