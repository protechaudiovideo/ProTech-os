// The copier interface (docs/datamove.md). Each Replit app gets one Copier: its key, the Vercel
// setting that holds its production database address, and the ordered steps that copy its tables.
import type { PgTable } from 'drizzle-orm/pg-core';
import type { MatchInput } from '../crm/matching';
import type { SourceDb } from './source';

/** A source row: column name → value. Timestamps, dates and numerics arrive as the database's text. */
export type Row = Record<string, unknown>;

/** What a transform returns to leave a row out. The reason is counted and shown in the checks. */
export interface Skip {
  skip: string;
}
export const skip = (reason: string): Skip => ({ skip: reason });
export const isSkip = (v: unknown): v is Skip => !!v && typeof v === 'object' && 'skip' in v && Object.keys(v).length === 1;

export interface PersonInfo {
  /** Name shown on the unmatched list. */
  name?: string | null;
  /** What needs this person, counted per row: e.g. "KGEAR projects". */
  what: string;
  /** Where the row came from, e.g. "projects #3" (a few are kept as examples). */
  ref?: string;
}

export interface CustomerInfo {
  /** Stable key for the unmatched list (e.g. "clients #12"); one line per key. */
  key: string;
  label: string;
  what: string;
  ref?: string;
}

export interface StepContext {
  run: { id: number; app: string };
  /** The app's production database: read-only. */
  source: SourceDb;
  /** Shared between prepare() and transform() within one tick (filled again on every tick). */
  state: Record<string, unknown>;
  /** ProTech OS user id for an email (lowercased, trimmed), or null; a miss is listed as unmatched. */
  person(email: string | null | undefined, info: PersonInfo): string | null;
  /** The same lookup without listing a miss: for deciding whether a parent row was copied. */
  lookupPerson(email: string | null | undefined): string | null;
  /** ProTech OS customer id via the CRM matching (email, phone, name + address), or null (listed). */
  customer(input: MatchInput, info: CustomerInfo): Promise<string | null>;
}

export interface MoneyColumn {
  label: string;
  /** Source column (in source.columns). */
  source: string;
  /** Target column. Its sum must equal the source sum after `scale` (e.g. 100 for dollars → cents). */
  target: string;
  /** Multiply source values by this to get target units. Default 1. */
  scale?: number;
}

export interface CopyStep {
  key: string;
  label: string;
  source: {
    /** Defaults to "public". */
    schema?: string;
    table: string;
    /**
     * The primary key (or another unique, never-null column): batches are keyset-paginated on it. For a table
     * with no id column, the columns of its unique key, e.g. ['package_id', 'project_item_id']: batches are then
     * paginated on the tuple, and the target needs a unique index on exactly the target key columns.
     */
    key: string | string[];
    /** Columns the copy reads. A missing one fails the step; a source column not listed here or in
     *  `ignore` is reported as a warning ("not copied"), never silently dropped. */
    columns: string[];
    /** Known columns that are deliberately not copied, with why (e.g. password hashes). */
    ignore?: Record<string, string>;
    /** Columns copied when the source has them and not missed when it does not (a column the app's code
     *  lacks but production has, e.g. Sign's email attempt times). */
    optionalColumns?: string[];
    /** Planned exclusion (e.g. demo rows): SQL condition on the source table, and how it is shown. */
    where?: { sql: string; label: string };
    /**
     * Rows come from this SELECT instead of straight from `table` (e.g. the table's rows plus settings
     * derived from another table, as Timeclock's company settings). It must return `key` and `columns`;
     * batches, counts and samples read it like a table, and the columns check still checks `table`.
     */
    query?: string;
  };
  /** Target table (Drizzle). Rows are upserted on `targetKey`, which keeps the source key's value(s). */
  target: PgTable;
  /** Target column(s) holding the source key. Default "id", or the source key columns when there are several. */
  targetKey?: string | string[];
  /**
   * The target table may already hold rows that ProTech OS seeded from the same app data (Origin's
   * catalog): the copy may replace those. Without this, a target row that the copy did not write is
   * never touched and the source row is reported as a conflict.
   */
  replaceSeeded?: boolean;
  /**
   * ProTech OS seeded some of the same rows under its own keys (e.g. Rack Builder's starter devices, unique by
   * manufacturer + model). Before a batch is written, a target row that the copy did not write, looks seeded
   * (`where`, SQL on the target table's columns) and equals a copied row on every `match` column takes that
   * row's source key, and the copy then replaces it (counted as replaced). `match: []` adopts any seeded row (a
   * single-row settings table). A seeded row that ProTech OS rows already point at keeps its key; the source row
   * is then reported as rejected.
   */
  seeded?: { match: string[]; where: string };
  /** Other serial columns (besides the key) whose sequences must stay ahead of the copied values. */
  serialColumns?: string[];
  /** Money columns compared by sum. */
  money?: MoneyColumn[];
  /** Random source rows compared field by field after transform. Default 5. */
  sample?: number;
  /** Rows per batch. Default 500. */
  batchSize?: number;
  /** Runs once per tick before the first batch (e.g. read the source users for people matching). */
  prepare?(ctx: StepContext): Promise<void>;
  /** Source row → target row (keys are target column names), or skip(reason). */
  transform(row: Row, ctx: StepContext): Row | Skip | Promise<Row | Skip>;
}

export interface Copier {
  /** Module key, e.g. "kgear". */
  key: string;
  label: string;
  /** Vercel setting with the source database address, e.g. "SRC_KGEAR_DATABASE_URL". */
  envVar: string;
  steps: CopyStep[];
  /** Source tables that are deliberately not copied, with why. Any other unknown table is a warning. */
  ignoredTables?: Record<string, string>;
  /** Source schemas to look in for unknown tables. Default ["public"]. */
  schemas?: string[];
}

/** The listed columns of a row, unchanged (for tables that keep their column names). */
export function pick(row: Row, columns: string[]): Row {
  return Object.fromEntries(columns.map((c) => [c, row[c]]));
}
