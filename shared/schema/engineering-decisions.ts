import { bigint, index, jsonb, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { DraftCorrectionsState } from '../engineering-corrections';
import type { QuoteLine } from '../proposals/schemas';
import { core } from './core';

type Entry = DraftCorrectionsState['history'][number];
export const engineeringDecisions = core.table(
  'engineering_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    quoteId: text('quote_id').notNull(),
    quoteRev: bigint('quote_rev', { mode: 'number' }).notNull(),
    visibility: text('visibility').notNull(),
    actorId: uuid('actor_id'),
    action: text('action').$type<Entry['action']>().notNull(),
    token: text('token').notNull(),
    design: text('design').notNull(),
    summary: text('summary').notNull(),
    risk: jsonb('risk').$type<Omit<NonNullable<Entry['risk']>, 'current'>>(),
    preview: jsonb('preview').$type<NonNullable<Entry['preview']>>(),
    test: jsonb('test').$type<Omit<NonNullable<Entry['test']>, 'current'>>(),
    restore: jsonb('restore').$type<{ lines: QuoteLine[]; afterHash: string }>(),
    resultRev: bigint('result_rev', { mode: 'number' }),
    reverses: uuid('reverses'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique().on(t.quoteId, t.token),
    index('engineering_decisions_quote_history').on(t.quoteId, t.createdAt.desc()),
  ],
);
