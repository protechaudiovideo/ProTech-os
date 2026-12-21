import { beforeEach, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db, resetDb } from './helpers';
import { os } from '../../server/proposals/os/context';
import { currentVersions } from '../../server/proposals/consultations/calculator-revisions';
import { claimEstimate, ESTIMATE_VERSION, latestEstimate } from '../../server/proposals/consultations/estimate-store';
import { normalizePlaudPayload } from '../../server/proposals/consultations/intake';
import { checkNetwork } from '../../server/proposals/consultations/recheck';
import { ensureOriginCatalog } from '../../server/origin/catalog';
import { originSpeakerSpecs } from '@shared/schema';

beforeEach(resetDb);
it('detects live Origin catalog changes without editing a saved design or billing for a replay', async () => {
  await os();
  await ensureOriginCatalog(db);
  const versions = await currentVersions(db);
  const report = { version: ESTIMATE_VERSION, calculators: versions, items: [] };
  await db.execute(
    sql`insert into proposals.estimate_runs (tenant_id,kind,source_id,request_id,status,report) values ('protech','studio','saved',${randomUUID()},'completed',${JSON.stringify(report)}::jsonb)`,
  );
  expect(await claimEstimate(db, 'studio', 'saved', randomUUID())).toBeUndefined();
  await db.delete(originSpeakerSpecs);
  const saved = await latestEstimate(db, 'studio', 'saved', false);
  expect(saved?.calculatorUpdates).toEqual(['Origin']);
  expect(saved?.report).toEqual(report);
  expect(saved?.upgradeAvailable).toBe(true);
  expect(await claimEstimate(db, 'studio', 'saved', randomUUID())).toBeTruthy();
  expect(await claimEstimate(db, 'studio', 'saved', randomUUID())).toBeUndefined();
});
it('preserves exported transcript timing and refuses partial pages before filing', () => {
  const payload = {
    file_id: 'f_01',
    segments: [{ segment_uid: 'abc', start_time: 102390, end_time: 120130, content: 'Test recording' }],
  };
  const file = { id: 'f_' + '1'.repeat(32), start_at: '2026-12-17T20:00:45' };
  expect(normalizePlaudPayload(file).recordedAt?.toISOString()).toBe('2026-12-17T20:00:45.000Z');
  expect(normalizePlaudPayload({ ...file, start_at: file.start_at + '-05:00' }).recordedAt?.toISOString()).toBe(
    '2026-12-18T01:00:45.000Z',
  );
  expect(normalizePlaudPayload(payload).segments[0]).toMatchObject({ start: 102.39, end: 120.13 });
  expect(() => normalizePlaudPayload({ ...payload, next_cursor: 'page2' })).toThrow('Incomplete transcript');
  expect(() => normalizePlaudPayload({ ...payload, content_fingerprint: 'a', offset: 20, total: 21 })).toThrow(
    'Incomplete transcript',
  );
});
it('checks a saved design without assuming an unrecognized load uses zero power', () => {
  const items = ['USW-16-POE', 'UA-New-Hub'].map((sku) => ({ sku, room: 'Rack', name: sku, quantity: 1 }));
  expect(checkNetwork(items).issues.join(' ')).toContain('UA-New-Hub');
  expect(checkNetwork([{ ...items[1], quantity: 501 }]).issues.join(' ')).toContain('split');
});
