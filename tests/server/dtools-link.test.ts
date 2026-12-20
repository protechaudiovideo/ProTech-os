import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { customers, products } from '@shared/schema';
import { db, resetDb, createUser, loggedIn } from './helpers';
import { dtools } from '../../server/integrations/dtools';
import { resetEnvCache } from '../../server/env';
import { linkDirectory } from '../../server/money/dtools-link';
import { sha256 } from '../../server/lib/crypto';
import { randomBytes } from 'node:crypto';

const digests = vi.hoisted(() => ({ clients: '', products: '' }));
vi.mock('../../server/money/dtools-manifest', () => ({ directoryDigests: digests, approvedDigest: '' }));
const args = { clients: ['client1'], products: ['sku1', 'sku2'] };
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await resetDb();
  digests.clients = sha256('client1');
  digests.products = sha256('sku1\nsku2');
  vi.spyOn(dtools, 'client').mockResolvedValue({ id: 'client1', number: 'C-1', name: 'Test Account' });
  vi.spyOn(dtools, 'products').mockResolvedValue({
    total: 2,
    items: [
      { id: 'sku1', name: 'Old speaker', brand: 'A', model: 'SP-5', unitPrice: 1 },
      { id: 'sku2', name: 'New speaker', brand: 'A', model: 'SP-7', laborItems: [{ time: 900 }] },
    ],
  });
  const [customer] = await db.insert(customers).values({ number: 'C-1', displayName: 'Test Account' }).returning();
  await db.execute(
    sql`insert into core.dtools_archive(kind,source_key,customer_id,sealed) values ('account','C-1',${customer.id},'fixture')`,
  );
  await db
    .insert(products)
    .values({ name: 'Original', brand: 'A', model: 'SP5', dtoolsId: 'old', unitPriceCents: 8000 });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetEnvCache();
});
it('restricts the manifest and preview, preserves local pricing and connects a source alias once', async () => {
  await expect(linkDirectory(db, { ...args, clients: ['unexpected'] })).rejects.toThrow(/Unknown/);
  const dry = await linkDirectory(db, args);
  expect(dry.plans.map((p) => p.action)).toEqual(['alias', 'create']);
  expect(dry.written).toBe(0);
  await expect(linkDirectory(db, { ...args, preview: '0'.repeat(64) })).rejects.toThrow(/Preview/);
  expect((await db.select().from(customers))[0].dtoolsId).toBeNull();
  const apply = () => linkDirectory(db, { ...args, preview: dry.preview });
  expect((await Promise.all([apply(), apply()])).map((r) => r.written).sort()).toEqual([0, 3]);
  expect((await linkDirectory(db, args)).verified).toBe(true);
  expect((await db.select().from(customers))[0].dtoolsId).toBe('client1');
  const all = await db.select().from(products);
  expect(all).toHaveLength(2);
  expect(all.find((p) => p.dtoolsId === 'old')?.unitPriceCents).toBe(8000);
  expect(all.find((p) => p.dtoolsId === 'sku2')?.laborHours).toBe(0.25);
});
it('rejects an unverified client and enforces access for discovery and submission', async () => {
  await createUser({ email: 'field@example.com', role: 'technician' });
  await (await loggedIn('field@example.com')).post('/api/agent/tools/balances_dtools_link').send(args).expect(403);
  await createUser({ email: 'admin@example.com', role: 'admin' });
  const admin = await loggedIn('admin@example.com');
  expect(JSON.stringify((await admin.get('/api/agent/tools').expect(200)).body)).toContain('balances_dtools_link');
  await admin
    .post('/api/agent/tools/balances_dtools_link')
    .send({ ...args, apply: true })
    .expect(400);
  await db.update(customers).set({ displayName: 'Someone Else' });
  await admin.post('/api/agent/tools/balances_dtools_link').send(args).expect(409);
});
