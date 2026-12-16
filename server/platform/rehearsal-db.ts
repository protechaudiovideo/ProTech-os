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
  'autosms', 'missioncontrol', 'protrack', 'datamove', 'balances', 'purchasing', 'onboarding',
];

type Env = Record<string, string | undefined>;

/** True when this process should use the rehearsal database: a Vercel preview with REHEARSAL_DATABASE_URL set. */
export function usesRehearsalDatabase(e: Env = process.env): boolean {
  return e.VERCEL_ENV === 'preview' && Boolean(e.REHEARSAL_DATABASE_URL?.trim());
}

/** The database this process uses: the rehearsal branch on a preview that has one, never fall back to the integration database on Preview. */
export function pickDatabaseUrl(e: Env = process.env): string | undefined {
  if (e.VERCEL_ENV === 'preview') {
    if (!usesRehearsalDatabase(e)) throw new Error('Preview requires its own REHEARSAL_DATABASE_URL');
    return e.REHEARSAL_DATABASE_URL!.trim();
  }
  if (e.VERCEL_ENV === 'production') {
    if (!e.LIVE_DATABASE_URL?.trim()) throw new Error('Production requires its own LIVE_DATABASE_URL');
    return e.LIVE_DATABASE_URL.trim();
  }
  return e.DATABASE_URL;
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

export interface AccountSource {
  query<R extends pg.QueryResultRow = Record<string, unknown>>(text: string, params?: unknown[]): Promise<R[]>;
}

/**
 * The rehearsal database starts with no ProTech OS accounts. So nobody has to set up an admin and re-invite the team,
 * a rehearsal preview build brings across the accounts that exist on the main database: roles (matched by key;
 * custom roles copied), their module levels, users (same ids, emails, names, password hashes and Google links) and
 * per-user overrides. Main is only read. Runs only while the rehearsal database has no users; never in production.
 */
export async function copyAccountsFromMain(main: AccountSource, pool: Pick<pg.Pool, 'connect'>): Promise<{ users: number; roles: number } | null> {
  const rehearsal = await pool.connect(); // one connection: the copy is one transaction
  try {
    return await copyAccounts(main, rehearsal);
  } finally {
    rehearsal.release();
  }
}

async function copyAccounts(main: AccountSource, rehearsal: pg.PoolClient): Promise<{ users: number; roles: number } | null> {
  // The first build brings every account across; later builds bring only accounts made on main since (an invite),
  // so people the copies could not match can be matched. Accounts already here are never changed.
  const here = (await rehearsal.query<{ id: string; email: string }>('select id::text, lower(email) as email from core.users')).rows;
  const first = here.length === 0;
  const ids = new Set(here.map((u) => u.id));
  const emails = new Set(here.map((u) => u.email));
  const mainRoles = await main.query<{ id: string; key: string; name: string; is_admin: boolean; is_built_in: boolean }>(
    'select id::text, key, name, is_admin, is_built_in from core.roles');
  const perms = await main.query<{ role_id: string; module: string; level: string }>('select role_id::text, module, level::text from core.role_permissions');
  const all = await main.query<{ id: string; email: string; name: string; password_hash: string | null; google_sub: string | null; role_id: string; is_active: boolean; created_at: string }>(
    // Never copy method-restricted accounts or pending invitations into a different environment.
    // Reading the optional column through JSON also supports older production schemas.
    `select id::text, email, name, password_hash, google_sub, role_id::text, is_active, created_at::text
       from core.users u where to_jsonb(u)->>'auth_method' is null`);
  const users = all.filter((u) => !ids.has(u.id) && !emails.has(u.email.toLowerCase()));
  if (!users.length) return first ? { users: 0, roles: 0 } : null;
  const copiedIds = new Set(users.map((u) => u.id));
  const overrides = (await main.query<{ user_id: string; module: string; level: string }>('select user_id::text, module, level::text from core.user_permission_overrides'))
    .filter((o) => copiedIds.has(o.user_id));

  const roleId = new Map<string, string>();
  const newRoles = new Set<string>();
  await rehearsal.query('begin');
  try {
    for (const r of mainRoles) {
      const existing = (await rehearsal.query<{ id: string }>('select id::text from core.roles where key = $1', [r.key])).rows[0];
      if (existing) { roleId.set(r.id, existing.id); continue; }
      await rehearsal.query('insert into core.roles (id, key, name, is_admin, is_built_in) values ($1, $2, $3, $4, $5)', [r.id, r.key, r.name, r.is_admin, r.is_built_in]);
      roleId.set(r.id, r.id);
      newRoles.add(r.id);
    }
    // Module levels as they are on main (an admin may have changed the built-in ones): all of them the first
    // time; later only for roles added now, so changes made on the rehearsal preview stay.
    for (const p of perms) {
      const target = roleId.get(p.role_id);
      if (!target || (!first && !newRoles.has(p.role_id))) continue;
      await rehearsal.query(`insert into core.role_permissions (role_id, module, level) values ($1, $2, $3::core.access_level)
        on conflict (role_id, module) do update set level = excluded.level`, [target, p.module, p.level]);
    }
    for (const u of users) {
      await rehearsal.query(`insert into core.users (id, email, name, password_hash, google_sub, role_id, is_active, created_at)
        values ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)`, [u.id, u.email, u.name, u.password_hash, u.google_sub, roleId.get(u.role_id), u.is_active, u.created_at]);
    }
    for (const o of overrides) {
      await rehearsal.query('insert into core.user_permission_overrides (user_id, module, level) values ($1, $2, $3::core.access_level)', [o.user_id, o.module, o.level]);
    }
    await rehearsal.query('commit');
  } catch (err) {
    await rehearsal.query('rollback');
    throw err;
  }
  return { users: users.length, roles: newRoles.size };
}
