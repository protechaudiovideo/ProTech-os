import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';

/**
 * Database access for the Proposals module (ported from Fieldline).
 *
 * Fieldline's services keep their prepared-statement style: `await db.prepare(sql).get(...params)`, with
 * `?` positional or `@name` named placeholders translated to `$n`. In ProTech OS the tables live in the
 * `proposals` schema of the shared database, so the translation also qualifies every Fieldline table name
 * (FROM/JOIN/INTO/UPDATE <table> → proposals.<table>). This works through Neon's pooled connections, where a
 * session-level search_path would not stick. Inside `tx()`, every query in the same async context runs on the
 * transaction's connection (AsyncLocalStorage), and write transactions are serialized with a
 * transaction-scoped advisory lock, the same single-writer model Fieldline was designed around.
 */

export interface RunResult {
  changes: number;
}
export interface Statement {
  get<T = any>(...params: unknown[]): Promise<T | undefined>;
  all<T = any>(...params: unknown[]): Promise<T[]>;
  run(...params: unknown[]): Promise<RunResult>;
}
interface Queryable {
  query(sql: string, params: unknown[]): Promise<{ rows: any[]; rowCount: number }>;
}
export interface DB {
  kind: 'pg';
  prepare(sql: string): Statement;
  exec(sql: string): Promise<void>;
  /** Internal: run fn in a transaction. Use the exported tx() helper. */
  transaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export const SCHEMA = 'proposals';
/** Every Fieldline table. A query naming a table that is not listed fails loudly (no such table in public). */
export const TABLES = [
  'tenants', 'clients', 'library_items', 'opportunities', 'quotes', 'templates', 'projects', 'tasks',
  'change_orders', 'activity', 'products', 'catalog_imports', 'assets', 'asset_blobs', 'idempotency', 'transcripts',
  'publications', 'publication_events', 'payment_requests', 'qbo_connections', 'qbo_oauth_states',
  // ProTech OS additions (plan 5.9, migration 0028).
  'signature_requests', 'job_handoffs', 'change_order_links',
] as const;

const WRITE_LOCK_KEY = 724_001;
const translated = new Map<string, { text: string; names: string[] | null }>();
const TABLE_RE = new RegExp(`\\b(FROM|JOIN|INTO|UPDATE)(\\s+)(${TABLES.join('|')})\\b(?!\\s*\\.)`, 'gi');

/** Qualifies table names in one stretch of SQL outside quotes. */
function qualify(chunk: string): string {
  return chunk.replace(TABLE_RE, (_m, kw: string, ws: string, t: string) => `${kw}${ws}${SCHEMA}.${t.toLowerCase()}`);
}

/** Translates `?` / `@name` placeholders to `$n` and qualifies table names, skipping quoted strings. */
export function translateSql(sql: string): { text: string; names: string[] | null } {
  const hit = translated.get(sql);
  if (hit) return hit;
  let out = '';
  let plain = '';
  let n = 0;
  const names: string[] = [];
  let usesNamed = false;
  const flush = () => {
    out += qualify(plain);
    plain = '';
  };
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" || ch === '"') {
      const q = ch;
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === q) {
          if (sql[j + 1] === q) j += 2;
          else break;
        } else j++;
      }
      flush();
      out += sql.slice(i, j + 1);
      i = j;
      continue;
    }
    if (ch === '?') {
      plain += `$${++n}`;
      continue;
    }
    if (ch === '@' && /[A-Za-z_]/.test(sql[i + 1] ?? '')) {
      let j = i + 1;
      while (j < sql.length && /[A-Za-z0-9_]/.test(sql[j])) j++;
      const name = sql.slice(i + 1, j);
      usesNamed = true;
      let idx = names.indexOf(name);
      if (idx === -1) {
        names.push(name);
        idx = names.length - 1;
      }
      plain += `$${idx + 1}`;
      i = j - 1;
      continue;
    }
    plain += ch;
  }
  flush();
  const result = { text: out, names: usesNamed ? names : null };
  translated.set(sql, result);
  return result;
}

function normalizeParam(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

function bindParams(t: { names: string[] | null }, params: unknown[]): unknown[] {
  if (t.names) {
    const obj = (params[0] ?? {}) as Record<string, unknown>;
    return t.names.map((k) => normalizeParam(obj[k]));
  }
  return params.map(normalizeParam);
}

/**
 * BIGINT and NUMERIC come back as numbers (all Fieldline values are safe integers). Set per query, not with
 * pg's global parser, so the rest of ProTech OS keeps its own parsing.
 */
const TYPES = {
  getTypeParser(oid: number, format?: 'text' | 'binary') {
    if (oid === 20 || oid === 1700) return (v: string) => Number(v);
    return pg.types.getTypeParser(oid, format as 'text');
  },
} as unknown as pg.CustomTypesConfig;

function queryable(client: pg.Pool | pg.PoolClient): Queryable {
  return {
    async query(text, params) {
      const r = await client.query({ text, values: params, types: TYPES });
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
  };
}

/** Wraps a pg pool (ProTech OS's shared pool) as Fieldline's DB. */
export function createDb(pool: pg.Pool): DB {
  const base = queryable(pool);
  const als = new AsyncLocalStorage<{ client: pg.PoolClient; q: Queryable }>();
  const current = () => als.getStore()?.q ?? base;
  const exec = async (sql: string, params: unknown[]) => {
    const t = translateSql(sql);
    return current().query(t.text, bindParams(t, params));
  };
  return {
    kind: 'pg',
    prepare(sql: string): Statement {
      return {
        async get(...params) {
          return (await exec(sql, params)).rows[0];
        },
        async all(...params) {
          return (await exec(sql, params)).rows;
        },
        async run(...params) {
          return { changes: (await exec(sql, params)).rowCount ?? 0 };
        },
      };
    },
    async exec(sql: string) {
      await current().query(translateSql(sql).text, []);
    },
    async transaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
      const active = als.getStore();
      if (active) return fn(active.client); // join the enclosing transaction
      const client = await pool.connect();
      const q = queryable(client);
      try {
        await client.query('BEGIN');
        await client.query(`SELECT pg_advisory_xact_lock(${WRITE_LOCK_KEY})`);
        const out = await als.run({ q, client }, () => fn(client));
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw e;
      } finally {
        client.release();
      }
    },
    close: async () => undefined, // the pool belongs to ProTech OS
  };
}

/** Runs fn atomically (serialized with other write transactions). */
export function tx<T>(db: DB, fn: () => Promise<T>): Promise<T> {
  return db.transaction(fn);
}

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (value === null || value === undefined || value === '') return fallback;
  return JSON.parse(value) as T;
}
