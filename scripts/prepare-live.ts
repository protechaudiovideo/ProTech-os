import type { Pool } from 'pg';

// Only this first snapshot is eligible. Never retire a credential in Preview, main or a later release.
export function verifySnapshot(scope: string | undefined, url: string) {
  const target = new URL(url);
  if (scope !== 'production' || !/^ep-super-voice-am1ozw57(-pooler)?\.c-5\.[a-z0-9-]+\.aws\.neon\.tech$/.test(target.hostname)
    || target.pathname !== '/neondb') throw new Error('Unexpected launch database. No changes made.');
}

export async function retireSnapshotCredentials(pool: Pool) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(79835542)');
    await client.query('create table if not exists drizzle.live_snapshot (id int primary key, prepared_at timestamptz default now(), files_verified_at timestamptz)');
    const initial = await client.query('insert into drizzle.live_snapshot (id) values (1) on conflict do nothing returning id');
    if (initial.rowCount) {
      const counts: number[] = [];
      for (const stmt of [
        'update core.sessions set expires_at = now() where expires_at > now()',
        'update core.oauth_states set expires_at = now() where expires_at > now()',
        'update core.account_links set used_at = now() where used_at is null and expires_at > now()',
        'update core.api_tokens set revoked_at = now() where revoked_at is null and (expires_at is null or expires_at > now())',
      ]) counts.push((await client.query(stmt)).rowCount ?? 0);
      console.log('Retired copied sessions, OAuth states, account links and API tokens', counts);
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}
