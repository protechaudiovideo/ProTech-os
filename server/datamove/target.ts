// Writing into ProTech OS: rows go in through jsonb_populate_recordset, so Postgres converts each
// value to the target column's type (timestamps stay exactly as the source wrote them), and are
// upserted on the key the source row had. Only datamove's own bookkeeping is ever deleted.
import { sql, type SQL } from 'drizzle-orm';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '../db';
import { keyCols, keyText } from './keys';
import { ident, qualified } from './source';
import type { CopyStep, Row } from './types';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Conn = Db | Tx;

export interface TargetInfo {
  schema: string;
  table: string;
  /** "schema"."table" */
  name: string;
  /** The key column, or for a composite key its columns joined by ", " (used in messages). */
  key: string;
  /** SQL type of the key column, e.g. "integer" (set by resolveKeyType). */
  keyType: string;
  /** The key column(s); more than one for a composite key. */
  keys: string[];
  /** SQL type of each key column (set by resolveKeyType). */
  keyTypes: string[];
  columns: string[];
}

export function targetInfo(step: CopyStep): TargetInfo {
  const cfg = getTableConfig(step.target as PgTable);
  const schema = cfg.schema ?? 'public';
  const keys = keyCols(step.targetKey ?? (Array.isArray(step.source.key) ? step.source.key : 'id'));
  return {
    schema, table: cfg.name, name: qualified(schema, cfg.name), key: keys.join(', '), keyType: 'text', keys, keyTypes: keys.map(() => 'text'),
    columns: cfg.columns.map((c) => c.name),
  };
}

export async function resolveKeyType(conn: Conn, t: TargetInfo): Promise<TargetInfo> {
  const keyTypes: string[] = [];
  for (const k of t.keys) {
    const res = await conn.execute<{ t: string }>(
      sql`select format_type(atttypid, atttypmod) as t from pg_attribute where attrelid = ${t.name}::regclass and attname = ${k} and not attisdropped`,
    );
    if (!res.rows[0]) throw new Error(`ProTech OS table ${t.schema}.${t.table} has no column ${k}.`);
    keyTypes.push(res.rows[0].t);
  }
  return { ...t, keyType: keyTypes[0]!, keyTypes };
}

/** A target row's key in text form (see keys.ts). */
export const targetKeyText = (t: TargetInfo, row: Row) => keyText(row, t.keys);

/** SQL: the key's text form for a target row (alias.col), matching keyText(). */
export function targetKeyTextSql(t: TargetInfo, alias?: string): SQL {
  const col = (k: string) => `${alias ? `${alias}.` : ''}${ident(k)}`;
  if (t.keys.length === 1) return sql.raw(`${col(t.keys[0]!)}::text`);
  return sql.raw(`'[' || ${t.keys.map((k) => `to_json(${col(k)}::text)::text`).join(` || ',' || `)} || ']'`);
}

/** SQL: ORDER BY the key column(s). */
export const targetKeyOrder = (t: TargetInfo) => sql.raw(t.keys.map(ident).join(', '));

/** SQL: the target row's key is one of these (text forms), using the key's index. */
export function targetKeyIn(t: TargetInfo, texts: string[]): SQL {
  if (t.keys.length === 1) return sql`${sql.raw(ident(t.key))} = any(${keyArray(t, texts)})`;
  const values = texts.map((x) => JSON.parse(x) as string[]);
  const arrays = t.keys.map((_, i) => sql`${sql.param(values.map((v) => String(v[i])))}::text[]::${sql.raw(t.keyTypes[i]!)}[]`);
  return sql`(${targetKeyOrder(t)}) in (select * from unnest(${sql.join(arrays, sql`, `)}))`;
}

/** keys (any type) as a typed array parameter, so the key index is used. */
export const keyArray = (t: TargetInfo, keys: unknown[]) => sql`${sql.param(keys.map(String))}::text[]::${sql.raw(t.keyType)}[]`;

/** JSON-safe value for jsonb_populate_recordset (Buffers become bytea hex, bigints text). */
function jsonValue(v: unknown): unknown {
  if (v === undefined) return null;
  if (Buffer.isBuffer(v)) return `\\x${v.toString('hex')}`;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  return v;
}

export function toJson(rows: Row[]): string {
  return JSON.stringify(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, jsonValue(v)]))));
}

/** Rows as the target table would store them (to_jsonb of the populated record). */
export function populated(t: TargetInfo, rows: Row[]): SQL {
  return sql`select to_jsonb(r) as j from jsonb_populate_recordset(null::${sql.raw(t.name)}, ${toJson(rows)}::jsonb) r`;
}

export async function upsert(conn: Conn, t: TargetInfo, rows: Row[], columns: string[]): Promise<void> {
  if (!rows.length) return;
  const cols = columns.map(ident).join(', ');
  const updates = columns.filter((c) => !t.keys.includes(c)).map((c) => `${ident(c)} = excluded.${ident(c)}`);
  const onConflict = updates.length ? `do update set ${updates.join(', ')}` : 'do nothing';
  await conn.execute(sql`insert into ${sql.raw(t.name)} (${sql.raw(cols)})
    select ${sql.raw(cols)} from jsonb_populate_recordset(null::${sql.raw(t.name)}, ${toJson(rows)}::jsonb)
    on conflict (${targetKeyOrder(t)}) ${sql.raw(onConflict)}`);
}

/** Which of these keys (text forms) already exist in the target table. */
export async function existingKeys(conn: Conn, t: TargetInfo, keys: string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const res = await conn.execute<{ k: string }>(sql`select ${targetKeyTextSql(t)} as k from ${sql.raw(t.name)} where ${targetKeyIn(t, keys)}`);
  return new Set(res.rows.map((r) => r.k));
}

/** Keeps the table's id sequence ahead of the copied ids, so new ProTech OS rows never collide. */
export async function bumpSequence(conn: Conn, t: TargetInfo): Promise<void> {
  if (t.keys.length > 1) return; // a composite key has no id sequence
  const res = await conn.execute<{ seq: string | null }>(sql`select pg_get_serial_sequence(${`${t.name}`}, ${t.key}) as seq`);
  const seq = res.rows[0]?.seq;
  if (!seq) return;
  await conn.execute(sql`select setval(${seq}::regclass, greatest(
    coalesce((select max(${sql.raw(ident(t.key))}) from ${sql.raw(t.name)}), 1),
    (select last_value from ${sql.raw(seq)})
  ))`);
}

/** bumpSequence for the key and any other serial columns the step names. */
export async function bumpSequences(conn: Conn, t: TargetInfo, serialColumns: string[] = []): Promise<void> {
  // A composite key has no sequence of its own; other serial columns still do.
  for (const key of [...(t.keys.length === 1 ? [t.key] : []), ...serialColumns]) await bumpSequence(conn, { ...t, key, keys: [key] });
}

/**
 * Gives a seeded target row (see CopyStep.seeded) the source row's key, so the upsert replaces it. Returns
 * true when a row was adopted. Throws the Postgres error if the seeded row is already referenced.
 */
export async function adoptSeeded(
  conn: Conn,
  t: TargetInfo,
  seeded: { match: string[]; where: string },
  copy: { app: string; step: string },
  row: Row,
  batchKeys: unknown[],
): Promise<boolean> {
  const k = ident(t.key);
  const same = seeded.match.map((c) => ` and x.${ident(c)} is not distinct from r.${ident(c)}`).join('');
  const res = await conn.execute(sql`update ${sql.raw(t.name)} as s set ${sql.raw(k)} = r.${sql.raw(k)}
    from jsonb_populate_record(null::${sql.raw(t.name)}, ${toJson([row]).slice(1, -1)}::jsonb) r
    where s.${sql.raw(k)} = (
      select x.${sql.raw(k)} from ${sql.raw(t.name)} x
      where (${sql.raw(seeded.where)})${sql.raw(same)}
        and x.${sql.raw(k)} <> all(${keyArray(t, batchKeys)})
        and not exists (select 1 from datamove.copied_rows c where c.app = ${copy.app} and c.step = ${copy.step} and c.target_key = x.${sql.raw(k)}::text)
      order by x.${sql.raw(k)} limit 1)
    and not exists (select 1 from ${sql.raw(t.name)} y where y.${sql.raw(k)} = r.${sql.raw(k)})`);
  return (res.rowCount ?? 0) > 0;
}

/** The Postgres error behind a Drizzle error. */
export function pgError(err: unknown): { code?: string; message: string; detail?: string } {
  const e = err as { cause?: unknown; code?: string; message?: string; detail?: string };
  const inner = (e?.cause && typeof e.cause === 'object' ? e.cause : e) as { code?: string; message?: string; detail?: string };
  return { code: inner?.code ?? e?.code, message: inner?.message ?? e?.message ?? String(err), detail: inner?.detail };
}
