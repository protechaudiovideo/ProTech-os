import request from 'supertest';
import { sql, eq } from 'drizzle-orm';
import { getDb } from '../../server/db';
import { createApp } from '../../server/app';
import { ensureBuiltInRoles } from '../../server/core/seed';
import { hashPassword } from '../../server/auth/password';
import { totp } from '../../server/auth/totp';
import { roles, users } from '@shared/schema';

export const db = getDb();
export const app = createApp(db);
export const ORIGIN = 'http://127.0.0.1';
export const TEST_PASSWORD = 'Correct horse battery 1!';
const recoveryCodes = new Map<string, string[]>();

/** Empties every core table and re-seeds the built-in roles. One truncate for all tables: one per table took
 *  about four times as long, and it runs before most of the 1,700 server tests. */
export async function resetDb() {
  recoveryCodes.clear();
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
      passwordHash: await hashPassword(opts.password ?? TEST_PASSWORD), passwordChangedAt: new Date(), isActive: opts.active ?? true,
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

/** Return the session cookie after enrollment. Repeat logins use one-time recovery codes to avoid TOTP replay. */
export async function completeMfa(a: ReturnType<typeof agent>) {
  const state = await a.get('/api/auth/state?enroll=1').expect(200);
  const { challenge } = state.body;
  if (!challenge || state.body.user) throw new Error('Expected a pending MFA challenge before sign-in');
  const email = challenge.email.toLowerCase();
  const code = challenge.mode === 'enroll'
    ? totp(challenge.secret, Math.floor(Date.now() / 30_000))
    : recoveryCodes.get(email)?.pop();
  if (!code) throw new Error(`No recovery code for ${email}`);
  const res = await a.post('/api/auth/mfa').send({ code }).expect(200);
  if (res.body.recoveryCodes) recoveryCodes.set(email, [...res.body.recoveryCodes]);
  const cookie = res.get('Set-Cookie')?.find(value => /^pt_session=[^;]+;/.test(value));
  if (!cookie) throw new Error('No session cookie after MFA');
  return cookie;
}

export async function loggedIn(email: string, password = TEST_PASSWORD) {
  const a = agent();
  const res = await a.post('/api/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  await completeMfa(a);
  return a;
}
