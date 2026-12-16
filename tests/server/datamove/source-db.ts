// Scratch source databases for the data-move tests: a fresh dm_src_<app> on the test Postgres server,
// loaded from the committed fixtures (the app's real schema from pg_dump, plus fictional rows).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const FIXTURES = path.resolve(import.meta.dirname, 'fixtures');

function serverUrl(dbName: string): string {
  const url = new URL(process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/protech_os_test');
  url.pathname = `/${dbName}`;
  return url.toString();
}

/** pg_dump output minus psql meta-commands (\restrict ...), which only psql understands. */
export function fixtureSql(file: string): string {
  return readFileSync(path.join(FIXTURES, file), 'utf8')
    .split('\n')
    .filter((l) => !l.startsWith('\\'))
    .join('\n');
}

/** Drops and recreates dm_src_<app> (UTF8, like production), loads the fixture files, returns its URL. */
export async function createSourceDb(app: string, files: string[]): Promise<string> {
  const name = `dm_src_${app}`;
  const admin = new pg.Client({ connectionString: serverUrl('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists "${name}" with (force)`);
  await admin.query(`create database "${name}" encoding 'UTF8' lc_collate 'C' lc_ctype 'C' template template0`);
  await admin.end();
  const url = serverUrl(name);
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  for (const f of files) await c.query(fixtureSql(f));
  await c.end();
  return url;
}

/** A normal (writable) connection to a scratch source, for changing it between runs in tests. */
export async function onSource<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export async function dropSourceDb(app: string) {
  const admin = new pg.Client({ connectionString: serverUrl('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists "dm_src_${app}" with (force)`);
  await admin.end();
}
