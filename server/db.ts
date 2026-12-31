import type pg from 'pg';
import { ActivityPool } from './activity/capture';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '@shared/schema';
import { env } from './env';
import { pickDatabaseUrl } from './platform/rehearsal-db';

export type Db = NodePgDatabase<typeof schema>;

let pool: pg.Pool | undefined;
let db: Db | undefined;

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new ActivityPool({
      // Vercel environments require their own explicitly scoped endpoint.
      connectionString: pickDatabaseUrl({ ...process.env, DATABASE_URL: env().DATABASE_URL }),
      // Serverless functions keep few connections; Neon pools on its side.
      max: Number(process.env.PG_POOL_MAX ?? 5),
      idleTimeoutMillis: 10_000,
    });
  }
  return pool;
}

export function getDb(): Db {
  if (!db) db = drizzle(getPool(), { schema });
  return db;
}

export async function closeDb() {
  await pool?.end();
  pool = undefined;
  db = undefined;
}
