import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, createUser, loggedIn, resetDb } from './helpers';
import { resetEnvCache } from '../../server/env';

const manifest = vi.hoisted(() => ({ approvedDigest: '' }));
vi.mock('../../server/money/dtools-manifest', () => manifest);
const url = '/api/money/dtools-archive';
const tool = '/api/agent/tools/';
const entry = { kind: 'invoice', key: 'INV-1', data: { accountName: 'Private residence', amountCents: 100 } };
function body(rows: unknown[], dryRun = false) {
  const snapshot = JSON.stringify(rows);
  manifest.approvedDigest = createHash('sha256').update(snapshot).digest('hex');
  return { snapshot, dryRun };
}
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await resetDb();
  await createUser({ email: 'admin@example.com', role: 'admin' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

it('blocks non-admin submissions and restricts access to historical records and calibration', async () => {
  await createUser({ email: 'field@example.com', role: 'technician' });
  const user = await loggedIn('field@example.com');
  await user.get(url + '?kind=invoice').expect(403);
  await user
    .post(url + '/reconcile')
    .send(body([entry]))
    .expect(403);
  for (const name of ['balances_dtools_archive', 'balances_dtools_verify', 'proposals_blind_result']) {
    await user
      .post(tool + name)
      .send({ kind: 'invoice' })
      .expect(403);
  }
});

it('validates the exact snapshot, checks encrypted records on retry, and keeps reads and writes separate', async () => {
  const user = await loggedIn('admin@example.com');
  const submit = (b: object) => user.post(url + '/reconcile').send(b);
  const snapshot = body([entry]);
  await submit({ ...snapshot, snapshot: snapshot.snapshot + ' ' }).expect(400);
  await submit({ ...snapshot, dryRun: true }).expect(200);
  expect((await user.get(url + '?kind=invoice').expect(200)).body.total).toBe(0);
  const receipts = await Promise.all([submit(snapshot).expect(200), submit(snapshot).expect(200)]);
  expect(receipts.map((r) => r.body.inserted).sort()).toEqual([0, 1]);
  expect(receipts.every((r) => r.body.verified === 1)).toBe(true);
  const sealed = (await db.execute(sql`select sealed from core.dtools_archive`)).rows;
  expect(sealed).toHaveLength(1);
  expect(JSON.stringify(sealed)).not.toContain('Private residence');
  expect((await user.get('/api/money/invoices').expect(200)).body.invoices).toHaveLength(0);
  expect((await user.get('/api/money/payments').expect(200)).body.totals.count).toBe(0);
  const tools = (await user.get('/api/agent/tools').expect(200)).body;
  expect(JSON.stringify(tools)).toContain('balances_dtools_archive');
  expect(
    (
      await user
        .post(tool + 'balances_dtools_archive')
        .send({ kind: 'invoice', search: 'Residence' })
        .expect(200)
    ).body.result.rows,
  ).toEqual([entry]);
  await user
    .post(tool + 'balances_dtools_archive')
    .send({ kind: 'invoice', send: true })
    .expect(400);
  await user
    .post(tool + 'proposals_blind_result')
    .send({ digest: 'a'.repeat(64) })
    .expect(200);
  await submit(body([entry, entry])).expect(409);
  await submit(body([entry, { ...entry, key: 'INV-2' }])).expect(409);
  expect((await user.get(url + '?kind=invoice').expect(200)).body.total).toBe(1);
});
