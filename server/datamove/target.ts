// Writing into ProTech OS: rows go in through jsonb_populate_recordset, so Postgres converts each
// value to the target column's type (timestamps stay exactly as the source wrote them), and are
// upserted on the key the source row had. Only datamove's own bookkeeping is ever deleted.
import { sql, type SQL } from 'drizzle-orm';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '../db';
import { ident, qualified } from './source';
import type { CopyStep, Row } from './types';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Conn = Db | Tx;

export interface TargetInfo {
  schema: string;
  table: string;
  /** "schema"."table" */
  name: string;
  key: string;
  /** SQL type of the key column, e.g. "integer" (set by resolveKeyType). */
  keyType: string;
  columns: string[];
}

export function targetInfo(step: CopyStep): TargetInfo {
  const cfg = getTableConfig(step.target as PgTable);
  const schema = cfg.schema ?? 'public';
  return { schema, table: cfg.name, name: qualified(schema, cfg.name), key: step.targetKey ?? 'id', keyType: 'text', columns: cfg.columns.map((c) => c.name) };
}

export async function resolveKeyType(conn: Conn, t: TargetInfo): Promise<TargetInfo> {
  const res = await conn.execute<{ t: string }>(
    sql`select format_type(atttypid, atttypmod) as t from pg_attribute where attrelid = ${t.name}::regclass and attname = ${t.key} and not attisdropped`,
  );
  if (!res.rows[0]) throw new Error(`ProTech OS table ${t.schema}.${t.table} has no column ${t.key}.`);
  return { ...t, keyType: res.rows[0].t };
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
  const updates = columns.filter((c) => c !== t.key).map((c) => `${ident(c)} = excluded.${ident(c)}`);
  const onConflict = updates.length ? `do update set ${updates.join(', ')}` : 'do nothing';
  await conn.execute(sql`insert into ${sql.raw(t.name)} (${sql.raw(cols)})
    select ${sql.raw(cols)} from jsonb_populate_recordset(null::${sql.raw(t.name)}, ${toJson(rows)}::jsonb)
    on conflict (${sql.raw(ident(t.key))}) ${sql.raw(onConflict)}`);
}

/** Which of these keys already exist in the target table. */
export async function existingKeys(conn: Conn, t: TargetInfo, keys: unknown[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const res = await conn.execute<{ k: string }>(
    sql`select ${sql.raw(ident(t.key))}::text as k from ${sql.raw(t.name)} where ${sql.raw(ident(t.key))} = any(${keyArray(t, keys)})`,
  );
  return new Set(res.rows.map((r) => r.k));
}

/** Keeps the table's id sequence ahead of the copied ids, so new ProTech OS rows never collide. */
export async function bumpSequence(conn: Conn, t: TargetInfo): Promise<void> {
  const res = await conn.execute<{ seq: string | null }>(sql`select pg_get_serial_sequence(${`${t.name}`}, ${t.key}) as seq`);
  const seq = res.rows[0]?.seq;
  if (!seq) return;
  await conn.execute(sql`select setval(${seq}::regclass, greatest(
    coalesce((select max(${sql.raw(ident(t.key))}) from ${sql.raw(t.name)}), 1),
    (select last_value from ${sql.raw(seq)})
  ))`);
}

/** The Postgres error behind a Drizzle error. */
export function pgError(err: unknown): { code?: string; message: string; detail?: string } {
  const e = err as { cause?: unknown; code?: string; message?: string; detail?: string };
  const inner = (e?.cause && typeof e.cause === 'object' ? e.cause : e) as { code?: string; message?: string; detail?: string };
  return { code: inner?.code ?? e?.code, message: inner?.message ?? e?.message ?? String(err), detail: inner?.detail };
}
