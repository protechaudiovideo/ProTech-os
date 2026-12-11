// The Phase 6 rehearsal database (docs/phase-6-plan.md). Neon's integration gives Production and Preview one shared
// DATABASE_URL, so a preview is pointed at the rehearsal branch with its own Preview-only setting,
// REHEARSAL_DATABASE_URL, instead of editing the integration's entries. Production never reads it.
//
// The rehearsal branch was made "schema only": the tables exist, the migration history does not, so the normal
// migration run would try to create everything again. prepareRehearsalDatabase() handles that one case: when the
// app's tables exist, the history is empty and EVERY table is empty, it clears that empty structure so the
// migrations build it exactly as the code expects. If any table holds a row it refuses and changes nothing.
import type pg from 'pg';

/** The app's own Postgres schemas (the same list the test setup resets). */
export const APP_SCHEMAS = [
  'core', 'intake', 'sign', 'proposals', 'projects', 'inventory', 'kgear', 'origin', 'rackbuilder', 'timeclock',
  'autosms', 'missioncontrol', 'protrack', 'datamove', 'balances',
];

type Env = Record<string, string | undefined>;

/** True when this process should use the rehearsal database: a Vercel preview with REHEARSAL_DATABASE_URL set. */
export function usesRehearsalDatabase(e: Env = process.env): boolean {
  return e.VERCEL_ENV === 'preview' && Boolean(e.REHEARSAL_DATABASE_URL?.trim());
}

/** The database this process uses: the rehearsal branch on a preview that has one, otherwise DATABASE_URL. */
export function pickDatabaseUrl(e: Env = process.env): string | undefined {
  return usesRehearsalDatabase(e) ? e.REHEARSAL_DATABASE_URL!.trim() : e.DATABASE_URL;
}

export type RehearsalPrep =
  | { action: 'none'; reason: string }
  | { action: 'cleared'; schemas: string[]; tables: number }
  | { action: 'refused'; reason: string };

/**
 * Before migrating the rehearsal database: if it has the app's schemas but no migration history and no rows in any
 * table (a schema-only branch), drop that empty structure so the migrations recreate it. Otherwise do nothing.
 */
export async function prepareRehearsalDatabase(pool: Pick<pg.Pool, 'query'>): Promise<RehearsalPrep> {
  const q = async <T extends pg.QueryResultRow>(text: string, params?: unknown[]) => (await pool.query<T>(text, params)).rows;
  const present = (await q<{ s: string }>('select nspname as s from pg_namespace where nspname = any($1)', [APP_SCHEMAS])).map((r) => r.s);
  if (!present.length) return { action: 'none', reason: 'empty database: migrations create everything' };

  const [hist] = await q<{ t: string | null }>(`select to_regclass('drizzle.__drizzle_migrations')::text as t`);
  if (hist?.t) {
    const [{ n }] = await q<{ n: number }>('select count(*)::int as n from drizzle.__drizzle_migrations');
    if (n > 0) return { action: 'none', reason: `migration history present (${n})` };
  }

  const tables = await q<{ s: string; t: string }>(
    `select schemaname as s, tablename as t from pg_tables where schemaname = any($1) order by 1, 2`, [present]);
  for (const { s, t } of tables) {
    const [{ has }] = await q<{ has: boolean }>(`select exists(select 1 from "${s.replace(/"/g, '""')}"."${t.replace(/"/g, '""')}") as has`);
    if (has) return { action: 'refused', reason: `${s}.${t} has rows: not a schema-only copy, nothing was changed` };
  }

  const drop = [...present, ...(hist?.t ? ['drizzle'] : [])].map((s) => `drop schema if exists "${s}" cascade`).join('; ');
  await pool.query(drop);
  return { action: 'cleared', schemas: present, tables: tables.length };
}
