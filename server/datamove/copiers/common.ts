// Small helpers shared by the Phase 6 copiers.
import type { SourceUser } from '../matching';
import type { Row, StepContext } from '../types';

/**
 * Source columns stored as `timestamp without time zone`. The apps wrote those in UTC (Replit runs Node and
 * Postgres in UTC), and ProTech OS stores timestamptz: the copy marks them as UTC ("+00") so the target's
 * session time zone can never shift them. Read from the source, so a column that is already timestamptz in
 * production is left as it is.
 */
export async function utcColumns(ctx: StepContext, table: string, schema = 'public'): Promise<Set<string>> {
  const rows = await ctx.source.query<{ column_name: string }>(
    `select column_name from information_schema.columns where table_schema = $1 and table_name = $2 and data_type = 'timestamp without time zone'`,
    [schema, table],
  );
  return new Set(rows.map((r) => r.column_name));
}

/** The row with its `timestamp without time zone` values marked as UTC (see utcColumns). */
export function asUtc(row: Row, cols: Set<string>): Row {
  if (!cols.size) return row;
  const out = { ...row };
  for (const c of cols) if (typeof out[c] === 'string') out[c] = `${out[c]}+00`;
  return out;
}

/**
 * A Replit object-storage path ("/objects/<rest>") as the ProTech OS storage key "<prefix>/<rest>". The file
 * import (export bundle, docs/phase-6-plan.md "Files") writes each Replit object to this same key.
 */
export function storageKey(path: string, prefix: string): string;
export function storageKey(path: string | null | undefined, prefix: string): string | null;
export function storageKey(path: string | null | undefined, prefix: string): string | null {
  if (path === null || path === undefined || path === '') return path ?? null;
  return `${prefix}/${path.replace(/^\/objects\//, '').replace(/^\/+/, '')}`;
}

/** ProTech OS user for an app user id, listing a miss as unmatched. */
export function personFor(ctx: StepContext, users: Map<string, SourceUser>, id: unknown, what: string, ref: string, app: string): string | null {
  if (id === null || id === undefined) return null;
  const u = users.get(String(id));
  return ctx.person(u?.email, { name: u?.name || u?.email || `${app} user ${id}`, what, ref });
}

/** Same, without listing (for deciding whether a parent row was copied). */
export function hasPerson(ctx: StepContext, users: Map<string, SourceUser>, id: unknown): boolean {
  if (id === null || id === undefined) return false;
  return !!ctx.lookupPerson(users.get(String(id))?.email);
}
