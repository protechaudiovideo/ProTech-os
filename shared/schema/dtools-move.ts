// D-Tools move-out (decision D-43, docs/features/dtools-move.md): the bookkeeping for moving everything useful
// out of D-Tools Cloud into ProTech OS (customers, catalog, jobs and their equipment, opportunities, quotes) so
// D-Tools can be dropped. D-Tools is only read. Runs continue across several short calls (a cursor per step);
// every imported record is keyed by its D-Tools id, so running again updates instead of duplicating; nothing is
// ever deleted. The imported data itself goes into each module's own tables.
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, serial, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './core';
import { datamove } from './datamove';

export const DTOOLS_MOVE_STEPS = ['customers', 'products', 'projects', 'equipment', 'opportunities', 'quotes'] as const;
export type DToolsMoveStep = (typeof DTOOLS_MOVE_STEPS)[number];

export interface DToolsMoveCount {
  read: number;
  created: number;
  updated: number;
  skipped: number;
  needsReview: number;
}
export type DToolsMoveCounts = Partial<Record<DToolsMoveStep, DToolsMoveCount>>;

/** Where a step stopped: the next list page, or the last D-Tools id done (keyset over records already here). */
export interface DToolsMoveCursor {
  page?: number;
  afterId?: string;
}

/** What a dry run found: totals in D-Tools, what is already here, field names, and evidence for unclear units. */
export interface DToolsDryRunReport {
  totals: Partial<Record<DToolsMoveStep | 'changeOrders', number | null>>;
  alreadyHere: Partial<Record<DToolsMoveStep, number>>;
  fields: Record<string, string[]>;
  /** Fields D-Tools sent that the import does not know (kept in the raw copy). */
  unknownFields: Record<string, string[]>;
  notes: string[];
  errors: string[];
}

/** One move-out run. mode: dry_run (reads and reports, writes nothing) | import. status: running → done | failed. */
export const dtoolsMoveRuns = datamove.table(
  'dtools_runs',
  {
    id: serial('id').primaryKey(),
    mode: text('mode').notNull(),
    status: text('status').notNull().default('running'),
    /** The step being worked on (null when finished). */
    step: text('step'),
    cursor: jsonb('cursor').$type<DToolsMoveCursor>().notNull().default({}),
    counts: jsonb('counts').$type<DToolsMoveCounts>().notNull().default({}),
    report: jsonb('report').$type<DToolsDryRunReport>(),
    error: text('error'),
    ticks: integer('ticks').notNull().default(0),
    startedById: uuid('started_by_id').references(() => users.id, { onDelete: 'set null' }),
    startedByName: text('started_by_name'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('dtools_runs_started_idx').on(t.startedAt)],
);

/**
 * One D-Tools record brought over (kind + D-Tools id is unique): where it went, whether it needs Ben, and the raw
 * D-Tools copy (fields the import does not use yet are kept here).
 *   kind: customer | product | project | equipment | opportunity | quote
 *   status: created | updated | skipped | needs_review
 */
export const dtoolsMoveRecords = datamove.table(
  'dtools_records',
  {
    id: serial('id').primaryKey(),
    kind: text('kind').notNull(),
    dtoolsId: text('dtools_id').notNull(),
    label: text('label').notNull().default(''),
    /** The ProTech OS record (uuid or Proposals id) it became. */
    localId: text('local_id'),
    /** Proposals rev / D-Tools modified date seen at import, to tell later edits in ProTech OS apart. */
    localRev: text('local_rev'),
    dtoolsModifiedAt: timestamp('dtools_modified_at', { withTimezone: true }),
    status: text('status').notNull(),
    /** Plain words for Ben, e.g. "No customer in ProTech OS matches Smith Residence". */
    note: text('note'),
    /** What needs a person: { reason, noProductLines?: [{ name, quantity }], totals?: {...} } */
    review: jsonb('review').$type<Record<string, unknown>>(),
    raw: jsonb('raw').$type<Record<string, unknown>>(),
    firstRunId: integer('first_run_id'),
    lastRunId: integer('last_run_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('dtools_records_kind_id_idx').on(t.kind, t.dtoolsId),
    index('dtools_records_review_idx').on(t.status).where(sql`status = 'needs_review'`),
  ],
);

/**
 * The cut over (one row, id 'dtools'): when on, the D-Tools hourly sync and the Projects auto-import are off and
 * the move-out cannot run. Undo turns them back to what they were. Who and when is kept for both.
 */
export const dtoolsCutover = datamove.table('dtools_cutover', {
  id: text('id').primaryKey(),
  active: boolean('active').notNull().default(false),
  cutAt: timestamp('cut_at', { withTimezone: true }),
  cutById: uuid('cut_by_id').references(() => users.id, { onDelete: 'set null' }),
  cutByName: text('cut_by_name'),
  undoneAt: timestamp('undone_at', { withTimezone: true }),
  undoneById: uuid('undone_by_id').references(() => users.id, { onDelete: 'set null' }),
  undoneByName: text('undone_by_name'),
  /** The settings before the cut over, restored by undo: { projectsAutoImport: boolean } */
  previous: jsonb('previous').$type<{ projectsAutoImport?: boolean }>().notNull().default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type DToolsMoveRun = typeof dtoolsMoveRuns.$inferSelect;
export type DToolsMoveRecord = typeof dtoolsMoveRecords.$inferSelect;
export type DToolsCutover = typeof dtoolsCutover.$inferSelect;
