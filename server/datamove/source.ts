// The Replit apps' production databases are only ever read (plan §1, §8). Three layers make sure:
// the connection is opened with default_transaction_read_only=on, every read runs inside
// BEGIN READ ONLY, and each read transaction checks that Postgres really is read-only before
// running anything (a connection pooler can drop start-up options).
import pg from 'pg';

/** Postgres type ids whose values stay text, so nothing shifts through a JavaScript Date. */
const RAW_TYPES = new Set([
  1082, // date
  1083, // time
  1114, // timestamp
  1184, // timestamptz
  1266, // timetz
  1186, // interval
]);

const rawTypes = {
  getTypeParser(oid: number, format?: string) {
    if (RAW_TYPES.has(oid)) return (v: string) => v;
    return pg.types.getTypeParser(oid, format as 'text');
  },
};

export interface SourceDb {
  /** Runs fn inside one READ ONLY transaction. */
  read<T>(fn: (q: <R extends pg.QueryResultRow = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<R[]>) => Promise<T>): Promise<T>;
  /** One query in its own READ ONLY transaction. */
  query<R extends pg.QueryResultRow = Record<string, unknown>>(text: string, params?: unknown[]): Promise<R[]>;
  /** Column names of a table, in order (empty when the table does not exist). */
  columns(table: string, schema?: string): Promise<string[]>;
  /** Base tables in these schemas. */
  tables(schemas: string[]): Promise<Array<{ schema: string; table: string }>>;
  close(): Promise<void>;
  /** The raw connection, for tests that prove writes are refused. */
  readonly client: pg.Client;
}

export function readOnlyOptions(url: string): string {
  let existing = '';
  try {
    existing = new URL(url).searchParams.get('options') ?? '';
  } catch {
    // Not a URL (e.g. key=value form): pg parses it; no options to keep.
  }
  return [existing, '-c default_transaction_read_only=on', '-c statement_timeout=120000'].filter(Boolean).join(' ');
}

export async function openSource(url: string): Promise<SourceDb> {
  const client = new pg.Client({ connectionString: url, options: readOnlyOptions(url), types: rawTypes, application_name: 'protech-os-datamove' });
  await client.connect();
  const [{ default_transaction_read_only: ro } = {} as Record<string, string>] = (await client.query('show default_transaction_read_only')).rows;
  if (ro !== 'on') {
    // A pooler that ignores start-up options: ask again at session level. BEGIN READ ONLY below still applies.
    await client.query('set default_transaction_read_only = on');
  }

  let busy: Promise<unknown> = Promise.resolve();
  async function read<T>(fn: Parameters<SourceDb['read']>[0]): Promise<T> {
    // One connection: transactions run one after another.
    const run = busy.then(async () => {
      await client.query('begin transaction isolation level repeatable read read only');
      try {
        const check = await client.query<{ transaction_read_only: string }>('show transaction_read_only');
        if (check.rows[0]?.transaction_read_only !== 'on') throw new Error('The source connection is not read-only; refusing to read.');
        const result = await fn(async (text, params) => (await client.query(text, params as unknown[])).rows);
        await client.query('commit');
        return result;
      } catch (err) {
        await client.query('rollback').catch(() => undefined);
        throw err;
      }
    });
    busy = run.catch(() => undefined);
    return run as Promise<T>;
  }

  return {
    client,
    read,
    query: (text, params) => read((q) => q(text, params)),
    async columns(table, schema = 'public') {
      const rows = await read<Array<{ column_name: string }>>((q) =>
        q<{ column_name: string }>(
          'select column_name from information_schema.columns where table_schema = $1 and table_name = $2 order by ordinal_position',
          [schema, table],
        ),
      );
      return rows.map((r) => r.column_name);
    },
    async tables(schemas) {
      return read<Array<{ schema: string; table: string }>>((q) =>
        q<{ schema: string; table: string }>(
          `select table_schema as schema, table_name as table from information_schema.tables
           where table_type = 'BASE TABLE' and table_schema = any($1) order by table_schema, table_name`,
          [schemas],
        ),
      );
    },
    close: () => client.end(),
  };
}

/** Quotes an identifier ("a""b"). */
export const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
export const qualified = (schema: string, table: string) => `${ident(schema)}.${ident(table)}`;
