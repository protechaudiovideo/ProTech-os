import { bigint, boolean, jsonb, text, timestamp, uuid, varchar, primaryKey } from 'drizzle-orm/pg-core';
import type { TestStep, TestEquipment, TestEvent, TestOrder, TestUnit, BenchTask } from '../engineering-tests';
import { core } from './core';
const time = (name: string) => timestamp(name, { withTimezone: true });
export const engineeringTests = core.table('engineering_tests', {
  id: uuid('id').primaryKey().defaultRandom(),
  quoteId: text('quote_id').notNull(),
  quoteRev: bigint('quote_rev', { mode: 'number' }).notNull(),
  testKey: text('test_key').notNull(),
  basis: text('basis').notNull(),
  findingId: text('finding_id'),
  critical: boolean('critical').notNull(),
  title: text('title').notNull(),
  steps: jsonb('steps').$type<TestStep[]>().notNull(),
  equipment: jsonb('equipment').$type<TestEquipment[]>().notNull(),
  alternatives: jsonb('alternatives').$type<string[]>().notNull().default([]),
  assignee: uuid('assignee'),
  activeAt: time('active_at'),
  outcome: text('outcome').$type<BenchTask['outcome']>(),
  resolutionBasis: text('resolution_basis'),
  orders: jsonb('orders').$type<TestOrder[]>().notNull().default([]),
  units: jsonb('units').$type<TestUnit[]>().notNull().default([]),
  history: jsonb('history').$type<TestEvent[]>().notNull().default([]),
  revision: uuid('revision').notNull().defaultRandom(),
  createdAt: time('created_at').notNull().defaultNow(),
  updatedAt: time('updated_at').notNull().defaultNow(),
});
export const engineeringMaterialLinks = core.table(
  'engineering_material_links',
  {
    quoteId: text('quote_id').notNull(),
    lineId: text('line_id').notNull(),
    itemId: varchar('item_id').notNull().unique(),
  },
  (t) => [primaryKey({ columns: [t.quoteId, t.lineId] })],
);
