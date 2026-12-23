// The service desk (plan 5.8; docs/features/money-service.md, SVC-xxx). Kept in the `core` schema next to the
// customers it serves:
//  - service_sites: a client site (usually one per property) with its OvrC link and UniFi host.
//  - site_equipment: the site's equipment register, filled from the job's installed lines (serials, MACs,
//    warranty), plus anything added by hand. Removed equipment is hidden, never deleted.
//  - service_plans: plan enrollments (tier, billing period, start, renewal). Stripe billing is not switched on.
//  - service_tickets: calls, texts, emails and AI voice-line requests; coverage, billing and approval.
//  - service_work_logs: time logged on a ticket by hand, including Ben's free remote fixes.
import { sql } from 'drizzle-orm';
import { bigint, boolean, date, index, integer, serial, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { core, customers, projects, properties } from './core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const serviceSites = core.table(
  'service_sites',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    customerId: uuid('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
    propertyId: uuid('property_id').references(() => properties.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    address: text('address'),
    /** OvrC has no API: a deep link to the site in OvrC. */
    ovrcUrl: text('ovrc_url'),
    /** UniFi Site Manager host id (read-only device health). */
    unifiHostId: text('unifi_host_id'),
    notes: text('notes'),
    createdById: uuid('created_by_id'),
    archivedAt: ts('archived_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('service_sites_customer_idx').on(t.customerId)],
);
export type ServiceSite = typeof serviceSites.$inferSelect;

export const siteEquipment = core.table(
  'site_equipment',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    siteId: uuid('site_id').notNull().references(() => serviceSites.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id').references(() => projects.id, { onDelete: 'set null' }),
    /** The Projects line it came from (projects.items.id); one register row per confirmed unit and site. */
    sourceItemId: text('source_item_id'),
    sourceUnit: integer('source_unit').notNull().default(1),
    custodyId: uuid('custody_id'),
    custodyUnit: integer('custody_unit'),
    replacesId: uuid('replaces_id'),
    configurationRef: text('configuration_ref'),
    guideTopic: text('guide_topic'),
    manualUrl: text('manual_url'),
    sourceCurrent: boolean('source_current').notNull().default(true),
    fieldReviewed: boolean('field_reviewed').notNull().default(false),
    name: text('name').notNull(),
    brand: text('brand'),
    model: text('model'),
    location: text('location'),
    quantity: integer('quantity').notNull().default(1),
    serial: text('serial'),
    mac: text('mac'),
    ip: text('ip'),
    installedOn: date('installed_on'),
    warrantyUntil: date('warranty_until'),
    notes: text('notes'),
    removedAt: ts('removed_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('site_equipment_site_idx').on(t.siteId),
    uniqueIndex('site_equipment_source_idx').on(t.siteId, t.sourceItemId, t.sourceUnit).where(sql`${t.custodyId} is null`),
    uniqueIndex('site_equipment_custody_idx').on(t.custodyId, t.custodyUnit),
    uniqueIndex('site_equipment_replaces_idx').on(t.replacesId),
    index('site_equipment_job_idx').on(t.jobId),
  ],
);
export type SiteEquipment = typeof siteEquipment.$inferSelect;

export const servicePlans = core.table(
  'service_plans',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    customerId: uuid('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
    siteId: uuid('site_id').references(() => serviceSites.id, { onDelete: 'set null' }),
    /** The job whose closeout enrolled it. */
    jobId: uuid('job_id').references(() => projects.id, { onDelete: 'set null' }),
    /** essentials_plus | priority | proactive | signature */
    tier: text('tier').notNull(),
    /** annual (10% off, the default) | monthly */
    billingPeriod: text('billing_period').notNull().default('annual'),
    /** Price per billing period when enrolled (cents), kept even if list prices change. */
    priceCents: bigint('price_cents', { mode: 'number' }).notNull(),
    startDate: date('start_date').notNull(),
    renewalDate: date('renewal_date').notNull(),
    /** active | cancelled */
    status: text('status').notNull().default('active'),
    /** Stripe billing is prepared only: not_set_up until Ben turns Stripe on. */
    billingSetup: text('billing_setup').notNull().default('not_set_up'),
    /** none | pending | approved: the renewal's approval (approvals inbox). */
    renewalApproval: text('renewal_approval').notNull().default('none'),
    /** The renewal date the last reminder was prepared for. */
    renewalReminderFor: date('renewal_reminder_for'),
    note: text('note'),
    enrolledById: uuid('enrolled_by_id'),
    cancelledAt: ts('cancelled_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('service_plans_customer_idx').on(t.customerId), uniqueIndex('service_plans_per_site').on(t.siteId).where(sql`site_id is not null and status = 'active'`), uniqueIndex('service_plans_unassigned').on(t.customerId).where(sql`site_id is null and status = 'active'`)],
);
export type ServicePlan = typeof servicePlans.$inferSelect;

export const serviceTickets = core.table(
  'service_tickets',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    /** Shown as "Ticket 42". */
    number: serial('number').notNull(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    siteId: uuid('site_id').references(() => serviceSites.id, { onDelete: 'set null' }),
    jobId: uuid('job_id').references(() => projects.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description'),
    /** phone | text | email | voice_line | in_person | other */
    channel: text('channel').notNull().default('phone'),
    priority: text('priority').notNull().default('normal'),
    status: text('status').notNull().default('new'),
    /** covered | billable | warranty */
    coverage: text('coverage').notNull().default('billable'),
    contactName: text('contact_name'),
    contactPhone: text('contact_phone'),
    contactEmail: text('contact_email'),
    assignedUserId: uuid('assigned_user_id'),
    /** Friday service slots: the day it is booked for. */
    scheduledFor: date('scheduled_for'),
    /** A Timeclock project whose service-call time counts on this ticket. */
    timeclockProjectId: text('timeclock_project_id'),
    /** Link to the return / RMA in purchasing (or the vendor's RMA page). */
    rmaUrl: text('rma_url'),
    rmaNote: text('rma_note'),
    /** Bots: the call / message id; the same source makes one ticket. */
    sourceRef: text('source_ref'),
    /** person | bot */
    createdVia: text('created_via').notNull().default('person'),
    createdById: uuid('created_by_id'),
    createdByName: text('created_by_name'),
    resolution: text('resolution'),
    resolvedAt: ts('resolved_at'),
    closedAt: ts('closed_at'),
    // Billing (hours × rate → approval → invoice). Amounts are business finances (seesFinances).
    billingStatus: text('billing_status').notNull().default('none'),
    billingMinutes: integer('billing_minutes'),
    billingRateCents: integer('billing_rate_cents'),
    billingAmountCents: bigint('billing_amount_cents', { mode: 'number' }),
    billingPreparedAt: ts('billing_prepared_at'),
    billingApprovedAt: ts('billing_approved_at'),
    billingApprovedById: uuid('billing_approved_by_id'),
    invoiceNumber: text('invoice_number'),
    invoiceUrl: text('invoice_url'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('service_tickets_status_idx').on(t.status),
    index('service_tickets_customer_idx').on(t.customerId),
    uniqueIndex('service_tickets_source_idx').on(t.sourceRef).where(sql`source_ref is not null`),
  ],
);
export type ServiceTicket = typeof serviceTickets.$inferSelect;

export const serviceWorkLogs = core.table(
  'service_work_logs',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    ticketId: uuid('ticket_id').notNull().references(() => serviceTickets.id, { onDelete: 'cascade' }),
    userId: uuid('user_id'),
    userName: text('user_name').notNull(),
    /** remote_fix | phone | onsite | other */
    kind: text('kind').notNull().default('remote_fix'),
    minutes: integer('minutes').notNull(),
    /** Free work (Ben's 10–30 minute remote fixes): logged, never billed. */
    free: boolean('free').notNull().default(false),
    note: text('note'),
    workedOn: date('worked_on').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('service_work_logs_ticket_idx').on(t.ticketId)],
);
export type ServiceWorkLog = typeof serviceWorkLogs.$inferSelect;
