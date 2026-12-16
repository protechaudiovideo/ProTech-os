import request from 'supertest';
import { sql, eq } from 'drizzle-orm';
import { getDb } from '../../server/db';
import { createApp } from '../../server/app';
import { ensureBuiltInRoles } from '../../server/core/seed';
import { hashPassword } from '../../server/auth/password';
import { roles, users } from '@shared/schema';

export const db = getDb();
export const app = createApp(db);
export const ORIGIN = 'http://127.0.0.1';

/** Empties every core table and re-seeds the built-in roles. One truncate for all tables: one per table took
 *  about four times as long, and it runs before most of the 1,700 server tests. */
export async function resetDb() {
  await db.execute(sql`
    do $$ declare t text; begin
      select string_agg(quote_ident(schemaname) || '.' || quote_ident(tablename), ', ') into t
        from pg_tables where schemaname in ('core', 'intake', 'sign', 'proposals', 'projects', 'inventory', 'kgear', 'origin', 'rackbuilder', 'timeclock', 'autosms', 'missioncontrol', 'protrack', 'datamove', 'balances', 'purchasing', 'layout', 'onboarding');
      perform set_config('onboarding.allow_truncate', 'on', true);
      if t is not null then execute 'truncate table ' || t || ' restart identity cascade'; end if;
    end $$;`);
  await ensureBuiltInRoles(db);
}

export async function roleId(key: string) {
  const [r] = await db.select().from(roles).where(eq(roles.key, key));
  return r!.id;
}

export async function createUser(opts: { email: string; name?: string; role: string; password?: string; active?: boolean }) {
  const [u] = await db
    .insert(users)
    .values({
      email: opts.email, name: opts.name ?? opts.email.split('@')[0]!, roleId: await roleId(opts.role),
      passwordHash: await hashPassword(opts.password ?? 'correct horse battery'), isActive: opts.active ?? true,
    })
    .returning();
  return u!;
}

/** A supertest agent that keeps cookies and sends a same-origin Origin header. */
export function agent() {
  const a = request.agent(app);
  return {
    raw: a,
    get: (url: string) => a.get(url).set('Origin', ORIGIN).set('Host', '127.0.0.1'),
    post: (url: string) => a.post(url).set('Origin', ORIGIN).set('Host', '127.0.0.1'),
    patch: (url: string) => a.patch(url).set('Origin', ORIGIN).set('Host', '127.0.0.1'),
    put: (url: string) => a.put(url).set('Origin', ORIGIN).set('Host', '127.0.0.1'),
    delete: (url: string) => a.delete(url).set('Origin', ORIGIN).set('Host', '127.0.0.1'),
  };
}

export async function loggedIn(email: string, password = 'correct horse battery') {
  const a = agent();
  const res = await a.post('/api/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return a;
}
