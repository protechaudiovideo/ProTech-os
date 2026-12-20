import { bigint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { core } from './core';

// The migration references proposals.quotes, a Fieldline table outside Drizzle.
// A null date identifies a quote tracked from creation with no presentation yet.
export const engineeringPresentations = core.table('engineering_presentations', {
  quoteId: text('quote_id').primaryKey(),
  presentedAt: timestamp('presented_at', { withTimezone: true }),
  quoteRev: bigint('quote_rev', { mode: 'number' }),
  recordedBy: uuid('recorded_by'),
});
