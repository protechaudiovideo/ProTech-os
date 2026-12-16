// Auto SMS module (Phase 4): the Replit "Auto SMS" app's tables (protech-auto-sms `shared/schema.ts`), with the
// same table and column names so Phase 6 can copy rows across. Changes for ProTech OS:
//  - the ClickSend username / API key / from number and the Slack webhook URL are not stored here any more:
//    the ClickSend keys are Vercel settings (audit A-SMS-04) and Slack is replaced by ProTech OS notifications (D-16)
//  - events.calendar_id records which Google calendar an event came from (A-SMS-08: a calendar that failed to load
//    must not have its events deleted)
//  - messages.status gains "sending" (claimed before the send, A-SMS-11), "held" (would have gone out but ProTech OS
//    texting is off or the ClickSend keys are not set) and "missed" (the send window passed, A-SMS-13)
//  - inbound_messages.message_id stores ClickSend's id so a retried webhook is handled once (A-SMS-06)
//  - indexes on the columns the app looks up by (A-SMS-25)
import { sql } from 'drizzle-orm';
import { boolean, index, integer, pgSchema, text, timestamp, varchar } from 'drizzle-orm/pg-core';

export const autosms = pgSchema('autosms');

export const EVENT_TYPES = ['consultation', 'meeting', 'project', 'service_call', 'unknown'] as const;
export const EVENT_STATUSES = [
  'pending', 'ready', 'scheduled', 'sent', 'confirmed', 'reschedule_requested', 'missing_phone', 'unknown_type', 'opted_out', 'skipped', 'error',
] as const;
export const MESSAGE_STATUSES = ['queued', 'sent', 'delivered', 'failed', 'dry_run', 'sending', 'held', 'missed'] as const;
export const REPLY_TYPES = ['yes', 'no', 'stop', 'unknown'] as const;
export const SEND_MODES = ['auto', 'manual_approval', 'dry_run'] as const;

export const smsEventType = autosms.enum('event_type', EVENT_TYPES);
export const smsEventStatus = autosms.enum('event_status', EVENT_STATUSES);
export const smsMessageStatus = autosms.enum('message_status', MESSAGE_STATUSES);
export const smsMessageDirection = autosms.enum('message_direction', ['outbound', 'inbound']);
export const smsReplyType = autosms.enum('reply_type', REPLY_TYPES);
export const smsSendMode = autosms.enum('send_mode', SEND_MODES);

const id = () => varchar('id').primaryKey().default(sql`gen_random_uuid()`);
const ts = (name: string) => timestamp(name, { withTimezone: true });

export const smsSettings = autosms.table('settings', {
  id: id(),
  companyName: text('company_name').notNull().default('ProTech Audio & Video'),
  senderName: text('sender_name').notNull().default('Ben'),
  defaultTimezone: text('default_timezone').notNull().default('America/New_York'),
  globalSendEnabled: boolean('global_send_enabled').notNull().default(false),
  sendMode: smsSendMode('send_mode').notNull().default('dry_run'),
  quietHoursStart: integer('quiet_hours_start').notNull().default(21),
  quietHoursEnd: integer('quiet_hours_end').notNull().default(8),
  calendarSyncEnabled: boolean('calendar_sync_enabled').notNull().default(false),
  calendarIds: text('calendar_ids').array(),
  calendarFilters: text('calendar_filters').array(),
  calendarFilterMode: text('calendar_filter_mode').notNull().default('include'),
  syncWindowDays: integer('sync_window_days').notNull().default(14),
  jobIntervalMinutes: integer('job_interval_minutes').notNull().default(10),
  lastSyncAt: ts('last_sync_at'),
});

export const smsTemplates = autosms.table('templates', {
  id: id(),
  name: text('name').notNull(),
  eventType: smsEventType('event_type').notNull(),
  body: text('body').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  isReplyTemplate: boolean('is_reply_template').notNull().default(false),
  replyType: smsReplyType('reply_type'),
  priority: integer('priority').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const smsRules = autosms.table('scheduling_rules', {
  id: id(),
  eventType: smsEventType('event_type').notNull(),
  offsetHours: integer('offset_hours').notNull(),
  offsetMinutes: integer('offset_minutes').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  templateId: varchar('template_id').references(() => smsTemplates.id),
});

export const smsEvents = autosms.table(
  'events',
  {
    id: id(),
    calendarEventId: text('calendar_event_id'),
    calendarId: text('calendar_id'),
    rawTitle: text('raw_title').notNull(),
    rawDescription: text('raw_description'),
    rawLocation: text('raw_location'),
    firstName: text('first_name'),
    lastName: text('last_name'),
    fullName: text('full_name'),
    phone: text('phone'),
    phoneNormalized: text('phone_normalized'),
    eventType: smsEventType('event_type').notNull().default('unknown'),
    eventStart: ts('event_start').notNull(),
    eventEnd: ts('event_end'),
    status: smsEventStatus('status').notNull().default('pending'),
    templateOverrideId: varchar('template_override_id').references(() => smsTemplates.id),
    notes: text('notes'),
    address: text('address'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('events_calendar_event_id_idx').on(t.calendarEventId), index('events_event_start_idx').on(t.eventStart)],
);

export const smsMessages = autosms.table(
  'messages',
  {
    id: id(),
    eventId: varchar('event_id').references(() => smsEvents.id),
    templateId: varchar('template_id').references(() => smsTemplates.id),
    phone: text('phone').notNull(),
    direction: smsMessageDirection('direction').notNull(),
    body: text('body').notNull(),
    status: smsMessageStatus('status').notNull().default('queued'),
    providerMessageId: text('provider_message_id'),
    errorDetails: text('error_details'),
    sendOffset: text('send_offset'),
    dedupeKey: text('dedupe_key').unique(),
    scheduledAt: ts('scheduled_at'),
    sentAt: ts('sent_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('messages_phone_idx').on(t.phone), index('messages_event_id_idx').on(t.eventId)],
);

export const smsInboundMessages = autosms.table('inbound_messages', {
  id: id(),
  phone: text('phone').notNull(),
  body: text('body').notNull(),
  replyType: smsReplyType('reply_type'),
  matchedEventId: varchar('matched_event_id').references(() => smsEvents.id),
  matchedMessageId: varchar('matched_message_id').references(() => smsMessages.id),
  processed: boolean('processed').notNull().default(false),
  /** ClickSend's inbound message id, when it sends one: a retried webhook is handled once. */
  messageId: text('message_id').unique(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const smsOptOuts = autosms.table('opt_outs', {
  id: id(),
  phone: text('phone').notNull().unique(),
  reason: text('reason'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export type SmsSettings = typeof smsSettings.$inferSelect;
export type SmsTemplate = typeof smsTemplates.$inferSelect;
export type SmsRule = typeof smsRules.$inferSelect;
export type SmsEvent = typeof smsEvents.$inferSelect;
export type SmsMessage = typeof smsMessages.$inferSelect;
export type SmsInboundMessage = typeof smsInboundMessages.$inferSelect;
export type SmsOptOut = typeof smsOptOuts.$inferSelect;
export type SmsEventType = (typeof EVENT_TYPES)[number];
export type SmsEventStatus = (typeof EVENT_STATUSES)[number];
