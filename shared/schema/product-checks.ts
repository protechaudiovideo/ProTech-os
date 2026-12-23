import { bigint, date, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { ProductKind } from '../product-checks';
import { purchasing } from './purchasing';

export const productChecks = purchasing.table('product_checks', {
  id: uuid('id').primaryKey(),
  sequence: bigint('sequence', { mode: 'number' }).generatedAlwaysAsIdentity(),
  projectId: text('project_id').notNull(),
  itemId: text('item_id').notNull(),
  scope: text('scope').notNull(),
  kind: text('kind').$type<ProductKind>().notNull(),
  expected: text('expected'),
  observed: text('observed'),
  proof: text('proof').notNull(),
  dueOn: date('due_on').notNull(),
  actorId: uuid('actor_id').notNull(),
  inputHash: text('input_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  resolutionId: uuid('resolution_id').unique(),
  resolutionHash: text('resolution_hash'),
  resolution: text('resolution').$type<'verify' | 'dismiss'>(),
  confirmed: text('confirmed'),
  evidence: text('evidence'),
  resolvedBy: uuid('resolved_by'),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
});
export type ProductCheckRecord = typeof productChecks.$inferSelect;
