import { boolean, index, jsonb, primaryKey, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { core, customers, leads, projects, users } from './core';
import { smsEvents } from './autosms';
import { serviceTickets } from './service';
import type { InquiryChannel, InquiryFacts, InquiryState } from '../inquiries';

const stamp = (key: string) => timestamp(key, { withTimezone: true });

export const salesInquiries = core.table(
  'sales_inquiries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channel: text('channel').$type<InquiryChannel>().notNull(),
    origin: text('origin').$type<'staff' | 'gmail' | 'justcall'>().notNull(),
    sourceId: text('source_id').notNull(),
    sourceKey: text('source_key').notNull().unique(),
    receivedAt: stamp('received_at').notNull(),
    facts: jsonb('facts').$type<InquiryFacts>().notNull(),
    state: text('state').$type<InquiryState>().notNull(),
    reason: text('reason').notNull(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'set null' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    ticketId: uuid('ticket_id').references(() => serviceTickets.id, { onDelete: 'set null' }),
    resolvedBy: uuid('resolved_by').references(() => users.id, { onDelete: 'set null' }),
    resolvedAt: stamp('resolved_at'),
    createdAt: stamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('sales_inquiries_state_idx').on(t.state, t.receivedAt, t.id),
    index('sales_inquiries_lead_idx').on(t.leadId, t.receivedAt),
    index('sales_inquiries_project_idx').on(t.projectId, t.receivedAt),
    index('sales_inquiries_source_idx').on(t.origin, t.sourceId),
    index('sales_inquiries_customer_idx').on(t.customerId, t.receivedAt),
  ],
);
export type InquiryRow = typeof salesInquiries.$inferSelect;

export const inquiryFeeds = core.table(
  'inquiry_feeds',
  {
    environment: text('environment').notNull(),
    channel: text('channel').$type<InquiryChannel>().notNull(),
    enabled: boolean('enabled').notNull().default(false),
    configuredBy: uuid('configured_by').references(() => users.id, { onDelete: 'set null' }),
    configuredAt: stamp('configured_at').notNull().defaultNow(),
    label: text('label'),
    labelId: text('label_id'),
    checkedThrough: stamp('checked_through'),
    lastSuccessAt: stamp('last_success_at'),
    lastReceivedAt: stamp('last_received_at'),
    lastFailureAt: stamp('last_failure_at'),
    failure: text('failure'),
  },
  (t) => [primaryKey({ columns: [t.environment, t.channel] })],
);
export type InquiryFeed = typeof inquiryFeeds.$inferSelect;

export const inquiryVisitLinks = core.table(
  'inquiry_visit_links',
  {
    environment: text('environment').notNull(),
    eventId: varchar('event_id')
      .notNull()
      .references(() => smsEvents.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    inquiryId: uuid('inquiry_id').references(() => salesInquiries.id, { onDelete: 'cascade' }),
    observedAt: stamp('observed_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('inquiry_visit_customer_idx').on(t.environment, t.customerId, t.eventId),
    uniqueIndex('inquiry_visit_inquiry_idx').on(t.environment, t.inquiryId, t.eventId),
    index('inquiry_visit_event_idx').on(t.eventId),
  ],
);
