// Phase 6 data move (docs/phase-6-plan.md, docs/datamove.md): the bookkeeping for copying each
// Replit app's production data into ProTech OS. Runs, per-step progress (so a copy resumes where it
// stopped), check results, unmatched people/customers, and which target rows came from the copy.
// Nothing here holds copied data itself; that goes into each module's own tables.
import { integer, jsonb, pgSchema, primaryKey, serial, text, timestamp, uniqueIndex, uuid, index } from 'drizzle-orm/pg-core';
import { users } from './core';

export const datamove = pgSchema('datamove');

/** One copy of one app. status: queued → running → done | failed (a failed run can be resumed). */
export const datamoveRuns = datamove.table(
  'runs',
  {
    id: serial('id').primaryKey(),
    app: text('app').notNull(),
    /** 'rehearsal' (preview / local) or 'final' (production, only with ALLOW_PRODUCTION_DATAMOVE=true). */
    kind: text('kind').notNull(),
    status: text('status').notNull().default('queued'),
    /** VERCEL_ENV when the run was started ('preview', 'production') or 'local'. */
    environment: text('environment').notNull(),
    startedById: uuid('started_by_id').references(() => users.id, { onDelete: 'set null' }),
    error: text('error'),
    ticks: integer('ticks').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('runs_app_idx').on(t.app, t.id)],
);

/** Progress of one copier step in one run. `cursor` is the last source key copied (keyset pagination). */
export const datamoveSteps = datamove.table(
  'steps',
  {
    runId: integer('run_id').notNull().references(() => datamoveRuns.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    position: integer('position').notNull(),
    /** pending → running → done | failed */
    status: text('status').notNull().default('pending'),
    cursor: text('cursor'),
    rowsRead: integer('rows_read').notNull().default(0),
    rowsWritten: integer('rows_written').notNull().default(0),
    /** Target rows that ProTech OS had seeded itself and the copy replaced (steps with replaceSeeded). */
    rowsReplaced: integer('rows_replaced').notNull().default(0),
    rowsSkipped: integer('rows_skipped').notNull().default(0),
    /** Skipped rows by reason, e.g. { "owner has no ProTech OS user": 2 }. */
    skipped: jsonb('skipped').$type<Record<string, number>>().notNull().default({}),
    /** Up to 50 skipped source keys per reason, for the checks. */
    skippedKeys: jsonb('skipped_keys').$type<Record<string, string[]>>().notNull().default({}),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.key] })],
);

/** A check result. step is null for run-wide checks (source tables, unmatched lists). */
export const datamoveChecks = datamove.table(
  'checks',
  {
    id: serial('id').primaryKey(),
    runId: integer('run_id').notNull().references(() => datamoveRuns.id, { onDelete: 'cascade' }),
    step: text('step'),
    /** 'tables' | 'columns' | 'count' | 'money' | 'sample' | 'conflicts' | 'unmatched' */
    kind: text('kind').notNull(),
    /** 'pass' | 'warn' | 'fail' */
    status: text('status').notNull(),
    message: text('message').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('checks_run_idx').on(t.runId)],
);

/** People (by email) and customers the copy could not match, with how many source rows need them. */
export const datamoveUnmatched = datamove.table(
  'unmatched',
  {
    id: serial('id').primaryKey(),
    runId: integer('run_id').notNull().references(() => datamoveRuns.id, { onDelete: 'cascade' }),
    /** 'person' | 'customer' */
    kind: text('kind').notNull(),
    /** Lowercased email for people; a stable source reference for customers. */
    key: text('key').notNull(),
    label: text('label').notNull(),
    rows: integer('rows').notNull().default(0),
    /** { what: { "KGEAR projects": 2 }, examples: ["projects #3"], candidates?: [...], reason?: "..." } */
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [uniqueIndex('unmatched_run_kind_key_idx').on(t.runId, t.kind, t.key)],
);

/**
 * Target rows the copy wrote. A rerun may update these; a target row that is not listed here was made
 * in ProTech OS itself and is never overwritten (unless the step says ProTech OS seeded it from the
 * same app data, like Origin's catalog).
 */
export const datamoveCopiedRows = datamove.table(
  'copied_rows',
  {
    app: text('app').notNull(),
    step: text('step').notNull(),
    targetKey: text('target_key').notNull(),
    sourceKey: text('source_key').notNull(),
    firstRunId: integer('first_run_id').notNull(),
    lastRunId: integer('last_run_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.app, t.step, t.targetKey] })],
);

/** The worker lease: one row, so only one worker copies at a time (cron and the CLI alike). */
export const datamoveLease = datamove.table('lease', {
  name: text('name').primaryKey(),
  holder: text('holder').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export type DatamoveRun = typeof datamoveRuns.$inferSelect;
export type DatamoveStep = typeof datamoveSteps.$inferSelect;
export type DatamoveCheck = typeof datamoveChecks.$inferSelect;
export type DatamoveUnmatched = typeof datamoveUnmatched.$inferSelect;
