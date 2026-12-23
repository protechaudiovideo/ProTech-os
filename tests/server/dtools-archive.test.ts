import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { app, db, createUser, loggedIn, resetDb } from './helpers';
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

it('limits archive searches to authorized billing fields and requires CRM with Balances for agents', async () => {
  const person = await createUser({ email: 'office@example.test', role: 'admin' });
  const user = await loggedIn(person.email);
  const secret = 'PRIVATE-HISTORY';
  const summary = { ...entry, data: { ...entry.data, invoiceNumber: 'INV-1', date: '2020-01-20', projectNumber: 42 } };
  const full = { ...summary, data: { ...summary.data, payer: { name: secret }, phone: secret, link: 'https://example.test/pay/' + secret,
    wageCents: 1, supplierCostCents: 2, methodDetail: secret, token: secret, status: 'https://example.test/pay/' + secret } };
  await user.post(url + '/reconcile').send(body([full])).expect(200);
  expect((await user.get(url + '?kind=invoice').expect(200)).body.rows).toEqual([full]);
  const name = tool + 'balances_dtools_archive';
  const auth = async (scopes: string[]) => {
    const res = await user.post('/api/admin/tokens').send({ name: 'Synthetic archive role', userId: person.id, scopes }).expect(201);
    return 'Bearer ' + res.body.token;
  };
  const limited = await auth(['balances:read']);
  await request(app).get(url + '?kind=invoice').set('Authorization', limited).expect(403);
  await request(app).post(name).set('Authorization', limited).send({ kind: 'invoice' }).expect(403);
  const granted = await auth(['balances:read', 'crm:read']);
  const get = (kind: string, search = '') => request(app).get(url).query({ kind, search }).set('Authorization', granted);
  await get('account').expect(403);
  expect((await get('invoice', 'residence').expect(200)).body.rows).toEqual([summary]);
  expect((await get('invoice', secret).expect(200)).body.total).toBe(0);
  const result = await request(app).post(name).set('Authorization', granted).send({ kind: 'invoice' }).expect(200);
  expect(result.body.result.rows).toEqual([summary]);
  expect((await user.post(name).send({ kind: 'invoice' }).expect(200)).body.result.rows).toEqual([summary]);
});
