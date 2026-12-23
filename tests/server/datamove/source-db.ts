// Scratch source databases for the data-move tests: a private dm_src_<app> per suite on the test Postgres server,
// loaded from the committed fixtures (the app's real schema from pg_dump, plus fictional rows).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const FIXTURES = path.resolve(import.meta.dirname, 'fixtures');

// Several test runs can use different destination databases on the same server.
// Only recreate fixtures from this run, including the Time Clock resets.
const namespace = randomUUID().replaceAll('-', '').slice(0, 16);

function sourceName(app: string): string {
  if (!/^[a-zA-Z0-9_-]{1,35}$/.test(app)) throw new Error('Invalid source fixture name');
  return `t_${namespace}_dm_src_${app}`;
}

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
  const name = sourceName(app);
  const admin = new pg.Client({ connectionString: serverUrl('postgres') });
  await admin.connect();
  try {
    await admin.query(`drop database if exists "${name}" with (force)`);
    await admin.query(`create database "${name}" encoding 'UTF8' lc_collate 'C' lc_ctype 'C' template template0`);
  } finally {
    await admin.end();
  }
  const url = serverUrl(name);
  await onSource(url, async c => {
    for (const f of files) await c.query(fixtureSql(f));
  });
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
  try {
    await admin.query(`drop database if exists "${sourceName(app)}" with (force)`);
  } finally {
    await admin.end();
  }
}
