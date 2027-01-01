import { boolean, date, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { purchasing } from './purchasing';
import type { Courier, CustodyState } from '../fulfillment';

const id = () => uuid('id').primaryKey().defaultRandom();
const ts = (name: string) => timestamp(name, { withTimezone: true });
const times = () => ({
  revision: uuid('revision').notNull().defaultRandom(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const requirements = purchasing.table('room_requirements', {
  id: id(),
  projectId: text('project_id').notNull(),
  itemId: text('item_id').notNull(),
  room: text('room').notNull(),
  phase: text('phase').notNull(),
  visitId: uuid('visit_id'),
  quantity: integer('quantity').notNull(),
  benchRequired: boolean('bench_required').notNull().default(false),
  leadDays: integer('lead_days').notNull().default(0),
  shippingDays: integer('shipping_days').notNull().default(0),
  testDays: integer('test_days').notNull().default(0),
  stagingDays: integer('staging_days').notNull().default(0),
  returnDays: integer('return_days'),
  eta: date('eta'),
  courier: jsonb('courier').$type<Courier>(),
  basis: text('basis').notNull(),
  ...times(),
  archivedAt: ts('archived_at'),
});

export const custody = purchasing.table('custody', {
  id: id(),
  requirementId: uuid('requirement_id')
    .notNull()
    .references(() => requirements.id),
  inventoryId: text('inventory_id'),
  stockDeducted: boolean('stock_deducted').notNull().default(false),
  orderLineId: uuid('order_line_id'),
  replacesId: uuid('replaces_id'),
  quantity: integer('quantity').notNull(),
  state: text('state').notNull().$type<CustodyState>(),
  serial: text('serial'),
  reference: text('reference'),
  holder: text('holder'),
  bin: text('bin'),
  van: text('van'),
  keepBox: boolean('keep_box').notNull().default(false),
  cleanupDone: boolean('cleanup_done').notNull().default(false),
  benchPassed: boolean('bench_passed'),
  creditPending: boolean('credit_pending').notNull().default(false),
  ...times(),
});

export const custodyEvents = purchasing.table('custody_events', {
  id: uuid('id').primaryKey(),
  itemId: text('item_id').notNull(),
  requirementId: uuid('requirement_id')
    .notNull()
    .references(() => requirements.id),
  custodyId: uuid('custody_id').references(() => custody.id),
  action: text('action').notNull(),
  actorId: uuid('actor_id').notNull(),
  actorName: text('actor_name').notNull(),
  source: text('source').notNull(),
  inputHash: text('input_hash').notNull(),
  proof: text('proof'),
  snapshot: jsonb('snapshot').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export type Requirement = typeof requirements.$inferSelect;
export type Lot = typeof custody.$inferSelect;
