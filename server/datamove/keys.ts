// Step keys (docs/datamove.md): one column (usually "id") or several, for tables whose rows are identified
// only by a unique pair (Projects' package_item_links). The runner, checks and bookkeeping use a key's text
// form: the value itself for one column, a JSON array of the values (as text) for several. With one column
// every query is exactly what it was before composite keys existed.
import { ident } from './source';
import type { Row } from './types';

export type KeySpec = string | string[];

export const keyCols = (k: KeySpec): string[] => (Array.isArray(k) ? k : [k]);

/** The text form of a row's key: copied_rows, skipped keys and the step cursor hold this. */
export function keyText(row: Row, cols: string[]): string {
  return cols.length === 1 ? String(row[cols[0]!]) : JSON.stringify(cols.map((c) => String(row[c])));
}

/** Back from the text form to one text value per key column. */
export function keyValues(text: string, cols: string[]): string[] {
  if (cols.length === 1) return [text];
  const v = JSON.parse(text) as unknown;
  if (!Array.isArray(v) || v.length !== cols.length) throw new Error(`Bad key "${text}" for (${cols.join(', ')}).`);
  return v.map(String);
}

/** Source SQL: ORDER BY for keyset pagination. */
export const sourceOrder = (cols: string[]) => cols.map(ident).join(', ');

/** Source SQL: rows after the cursor (a row comparison for several columns), with its parameters from $1. */
export function sourceAfter(cols: string[], cursor: string): { sql: string; params: unknown[] } {
  if (cols.length === 1) return { sql: `${ident(cols[0]!)} > $1`, params: [cursor] };
  return { sql: `(${sourceOrder(cols)}) > (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, params: keyValues(cursor, cols) };
}

/** Source SQL: rows whose key is one of these (text forms), with its parameters from $1. */
export function sourceKeyIn(cols: string[], texts: string[]): { sql: string; params: unknown[] } {
  if (cols.length === 1) return { sql: `${ident(cols[0]!)}::text = any($1::text[])`, params: [texts] };
  const values = texts.map((t) => keyValues(t, cols));
  return {
    sql: `(${cols.map((c) => `${ident(c)}::text`).join(', ')}) in (select * from unnest(${cols.map((_, i) => `$${i + 1}::text[]`).join(', ')}))`,
    params: cols.map((_, i) => values.map((v) => v[i])),
  };
}
