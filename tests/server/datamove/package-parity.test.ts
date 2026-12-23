import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, resetDb } from '../helpers';
import { packageParity, parcelSnapshot } from '../../../server/datamove/package-parity';
import { createSourceDb, dropSourceDb, onSource } from './source-db';

const fixture = 'parcel_parity_' + process.pid;
let url: string;
beforeAll(async () => {
  url = await createSourceDb(fixture, ['protrack-schema.sql']);
  await onSource(url, c => c.query(`
    insert into public.users(id) values ('source');
    insert into public.packages(user_id, tracking_number, carrier, status, created_at) values
      ('source',' 1z999AA10123456784','ups','pending',now()),
      ('source','1Z999AA10123456784','ups','processed',now()),
      ('source','123456789012','fedex','delivered',now()),
      ('source','TBA123456789012','amazon','delivered',now()),
      ('source','112-1111111-2222222','amazon','delivered',now()),
      ('source','112-1111111-2222222 · abc123','amazon','delivered',now()),
      ('source','9500111899223197428490','usps','in_transit',now() - interval '15 days'),
      ('source','9500111899223197428491','usps','in_transit',now() + interval '1 day'),
      ('source','9500111899223197428492','usps','canceled',now()),
      ('source','TEST-001','other','delivered',now()),
      ('source',' ','other','pending',now())
  `));
}, 180_000);
beforeEach(async () => {
  await resetDb();
  vi.stubEnv('SRC_PROTRACK_DATABASE_URL', url);
});
afterEach(() => vi.unstubAllEnvs());
// PostgreSQL waits for a checkpoint on database drop, which can overlap other test workers.
afterAll(async () => { await dropSourceDb(fixture); }, 180_000);

it('compares distinct physical parcels, preserving delivered history and excluding OS returns', async () => {
  await db.execute(sql`
    insert into protrack.users(id) values ('target');
    insert into protrack.packages(user_id, tracking_number, carrier, status, is_return) values
      ('target','1Z999 AA10123456784','ups','in_transit',false),
      ('target','123456789012','fedex','delivered',true),
      ('target','TBA123456789012','amazon','picked_up',false),
      ('target','9500111899223197428499','usps','pending',false),
      ('target','112-1111111-2222222','amazon','pending',false);
  `);
  const expected = { status:'checked', source:3, matched:2, missing:1, deliveryGaps:1, osOnly:1 };
  expect(await packageParity(db)).toEqual(expected);
  expect(await packageParity(db)).toEqual(expected);
  expect((await db.execute(sql`select count(*)::int n from datamove.runs`)).rows[0].n).toBe(0);
  expect((await db.execute(sql`select count(*)::int n from protrack.packages`)).rows[0].n).toBe(5);
});

it('clearly distinguishes missing setup, source failure and a real empty OS', async () => {
  const empty = { source:0, matched:0, missing:0, deliveryGaps:0, osOnly:0 };
  expect(await packageParity(db)).toEqual({ ...empty, status:'checked', source:3, missing:3 });
  vi.stubEnv('SRC_PROTRACK_DATABASE_URL', ' ');
  expect(await packageParity(db)).toEqual({ ...empty, status:'not-configured' });
  await expect(parcelSnapshot(db, true)).rejects.toThrow('Source not configured');
  const bad = new URL(url);
  bad.pathname = '/nonexistent_parcel_source_' + process.pid;
  vi.stubEnv('SRC_PROTRACK_DATABASE_URL', bad.href);
  expect(await packageParity(db)).toEqual({ ...empty, status:'unavailable' });
  await expect(parcelSnapshot(db, true)).rejects.toThrow(/^Parcel snapshot unavailable$/);
});

it('compares two isolated environments using only a fresh shared reference', async () => {
  const first = await parcelSnapshot(db, true);
  const second = await parcelSnapshot(db, true, first);
  expect(first.salt).toMatch(/^[0-9a-f]{64}$/);
  expect(second.salt).not.toBe(first.salt);
  expect(first.rows).toHaveLength(3);
  for (const row of first.rows) {
    expect(row).toEqual({ fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/), delivered: true });
    expect(second.rows).not.toContainEqual(row);
  }
  vi.stubEnv('SRC_PROTRACK_DATABASE_URL', '');
  await db.execute(sql`insert into protrack.users(id) values ('target')`);
  await db.execute(sql`
    insert into protrack.packages(user_id, tracking_number, carrier, status, created_at) values
      ('target', '1Z999AA10123456784', 'ups', 'processed', ${first.end}::timestamp - interval '1 hour'),
      ('target', 'TBA123456789012', 'amazon', 'pending', ${first.end}::timestamp)
  `);
  const os = await parcelSnapshot(db, false, first);
  expect(os).toEqual({ salt: first.salt, end: first.end, rows: [expect.any(Object)] });
  expect(first.rows).toContainEqual(os.rows[0]);
});

it('rejects missing, malformed, stale and future references before any database access', async () => {
  const now = Date.now();
  const salt = 'a'.repeat(64);
  const end = new Date(now).toISOString();
  for (const ref of [undefined, { salt: 'a', end }, { salt: 'q'.repeat(64), end }, { salt, end: 'not a date' },
    { salt, end: new Date(now - 3_601_000).toISOString() }, { salt, end: new Date(now + 120_000).toISOString() }]) {
    await expect(parcelSnapshot(db, false, ref)).rejects.toThrow('Invalid or expired snapshot reference');
  }
  const drift = { salt, end: new Date(now + 30_000).toISOString() };
  expect(await parcelSnapshot(db, false, drift)).toEqual({ ...drift, rows: [] });
});

it('never presents a truncated result as a successful overlap check', async () => {
  await db.execute(sql`insert into protrack.users(id) values ('target')`);
  // The deletion guard holds one advisory lock per distinct tracking number until commit.
  // Use separate transactions so a stock PostgreSQL instance can load the full boundary case.
  const count = 25_001;
  for (let start = 1; start <= count; start += 1_000) {
    await db.execute(sql`
      insert into protrack.packages(user_id,tracking_number,carrier)
        select 'target', (123456780000+n)::text, 'fedex'
        from generate_series(${start}::int, ${Math.min(start + 999, count)}::int) n
    `);
  }
  expect((await db.execute(sql`select count(*)::int n from protrack.packages`)).rows[0].n).toBe(count);
  expect(await packageParity(db)).toEqual({ status:'over-limit', source:0, matched:0, missing:0, deliveryGaps:0, osOnly:0 });
  await expect(parcelSnapshot(db, false, await parcelSnapshot(db, true))).rejects.toThrow('Parcel snapshot over limit');
});
