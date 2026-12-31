// The approvals inbox and notification preferences (platform review plan 5.2, docs/features/today-inbox.md).
//  - inbox_items: one row per decision, approval or action item for Ben. Bots post through MCP (inbox_post), modules
//    through postInboxItem(). The dedupe key is unique, so the same item is never asked twice; settled items never
//    re-open. Mission Control's questions are mirrored here (source 'missioncontrol').
//  - notification_preferences: per-person choices for the one notification feed (in the app / phone push) per category.
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { core, customers, projects, users } from './core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const inboxItems = core.table(
  'inbox_items',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    /** decision | purchase_approval | change_order_send | client_message_send | payment_run | action_item (shared/inbox.ts) */
    type: text('type').notNull(),
    /** open | answered | approved | declined | paid | expired */
    status: text('status').notNull().default('open'),
    /** The same key is stored once: a repeat returns the existing item (never re-asked). */
    dedupeKey: text('dedupe_key').notNull().unique(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    coreProjectId: uuid('core_project_id').references(() => projects.id, { onDelete: 'set null' }),
    /** Group label when there is no customer (e.g. Mission Control's "client" text, or "General"). */
    clientLabel: text('client_label'),
    title: text('title').notNull(),
    body: text('body'),
    /** The one-tap answers offered (e.g. ["Yes", "Monday instead"]). Approvals use Approve / Decline. */
    options: jsonb('options').$type<string[]>().notNull().default([]),
    /** The "why" link: where the evidence is (a ProTech OS path or an https link). */
    evidenceUrl: text('evidence_url'),
    /** Where it came from: missioncontrol | fireflies | purchasing | lifecycle | person | bot | ... */
    source: text('source').notNull().default('person'),
    /** Handler key (registerInboxHandler) run when the item is answered. */
    handler: text('handler'),
    /** Small data for the handler (e.g. { orderId }). Never secrets. */
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    /** Mission Control's "older" list: still open, shown below the current questions. */
    older: boolean('older').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdById: uuid('created_by_id'),
    /** person | bot | system */
    createdByKind: text('created_by_kind').notNull().default('system'),
    createdByLabel: text('created_by_label'),
    answer: text('answer'),
    answeredById: uuid('answered_by_id'),
    answeredByLabel: text('answered_by_label'),
    answeredAt: ts('answered_at'),
    /** Reminder schedule: the next reminder is due then (null = no more reminders). */
    remindAt: ts('remind_at'),
    remindersSent: integer('reminders_sent').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('inbox_items_status_idx').on(t.status, t.createdAt),
    index('inbox_items_customer_idx').on(t.customerId),
    index('inbox_items_job_idx').on(t.coreProjectId),
  ],
);

export const notificationPreferences = core.table(
  'notification_preferences',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** Legacy category, event:<app>:<kind> override, or app:<app> mute. */
    category: text('category').notNull(),
    /** Show in the app's notification feed. */
    inApp: boolean('in_app').notNull().default(true),
    /** Push to this person's phones; null = the category's default. */
    push: boolean('push'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.category] })],
);

export type InboxItem = typeof inboxItems.$inferSelect;
export type NotificationPreference = typeof notificationPreferences.$inferSelect;
