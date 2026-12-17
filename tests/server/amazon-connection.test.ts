import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { amazonBusinessConnection, auditLog, oauthStates } from '@shared/schema';
import { packages } from '@shared/schema/protrack';
import { resetEnvCache } from '../../server/env';
import { unseal } from '../../server/lib/seal';
import { trackingHealth } from '../../server/protrack/monitoring';
import { agent, createUser, db, loggedIn, resetDb } from './helpers';

const email = 'buyer-admin@example.com';
const origin = 'https://os.example.com';
const start = '/api/admin/health/amazon/start';
const callback = '/api/admin/health/amazon/callback';
const check = '/api/admin/health/parcel-check/amazon-business';
const result = '/admin/health?amazon=';
const tokenUrl = 'https://api.amazon.com/auth/o2/token';
const reportBase = 'https://na.business-api.amazon.com/reports/2025-06-09/';
const code = 'private-code';
const refresh = 'private-refresh';
const orderId = '112-1234567-1234567';
const trackingId = 'TBA123456789012';
const network = vi.fn<typeof fetch>();

beforeEach(async () => {
  network.mockReset();
  vi.stubGlobal('fetch', network);
  vi.stubEnv('APP_URL', origin);
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  vi.stubEnv('AMAZON_BUSINESS_CLIENT_ID', 'buyer-client');
  vi.stubEnv('AMAZON_BUSINESS_CLIENT_SECRET', 'private-secret');
  vi.stubEnv('AMAZON_BUSINESS_APP_ID', 'buyer-app');
  vi.stubEnv('AMAZON_BUSINESS_REFRESH_TOKEN', undefined);
  resetEnvCache();
  await resetDb();
  await createUser({ role: 'admin', email });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});

function expectRedacted(text: string) {
  for (const value of ['private-', orderId, trackingId]) expect(text).not.toContain(value);
}

async function begin(admin: ReturnType<typeof agent>) {
  const res = await admin.post(start).send({}).expect(200);
  expectRedacted(res.text);
  expect(res.headers['cache-control']).toContain('no-store');
  const url = new URL(res.body.url);
  expect(url.origin + url.pathname).toBe('https://www.amazon.com/b2b/abws/oauth');
  expect(url.searchParams.get('applicationId')).toBe('buyer-app');
  expect(url.searchParams.get('redirect_uri')).toBe(origin + callback);
  const state = url.searchParams.get('state');
  expect(state).toBeTruthy();
  return state!;
}

const grants = () => db.select().from(amazonBusinessConnection);

function queueExchange(refreshToken = refresh) {
  network.mockResolvedValueOnce(Response.json({
    access_token: 'private-initial', refresh_token: refreshToken, token_type: 'bearer', expires_in: 3600,
  }));
}

function queueReports(denyItems = false) {
  const metadata = { orderMetadata: { orderId }, shipmentMetadata: { shipmentId: 'private-shipment' } };
  network.mockResolvedValueOnce(Response.json({ access_token: 'private-access', expires_in: 3600 }));
  network.mockResolvedValueOnce(Response.json({ shipmentsReport: [{ ...metadata, shipmentStatus: 'SHIPPED' }] }));
  network.mockResolvedValueOnce(denyItems ? new Response('private-provider-error', { status: 403 }) : Response.json({
    shipmentLineItemsReport: [{
      ...metadata, productDetails: { title: 'private-title' }, packages: [{ packageId: 'box', trackingId }],
    }],
  }));
}

function tokenForm(index: number) {
  const [url, init] = network.mock.calls[index]!;
  expect(String(url)).toBe(tokenUrl);
  expect(init?.method).toBe('POST');
  return Object.fromEntries(new URLSearchParams(String(init?.body)));
}

it('exchanges the code once, verifies both buyer reports, and saves a sealed grant', async () => {
  const admin = await loggedIn(email);
  const state = await begin(admin);
  expect(network).not.toHaveBeenCalled();
  queueExchange();
  queueReports();
  await admin.get(callback).query({ state, code }).expect(302).expect('Location', result + 'connected')
    .expect('Referrer-Policy', 'no-referrer');
  await admin.get(callback).query({ state, code }).expect(302).expect('Location', result + 'expired');
  expect(network).toHaveBeenCalledTimes(4);
  expect(tokenForm(0)).toMatchObject({
    grant_type: 'authorization_code', code, redirect_uri: origin + callback,
    client_id: 'buyer-client', client_secret: 'private-secret',
  });
  expect(tokenForm(1)).toMatchObject({ grant_type: 'refresh_token', refresh_token: refresh });
  expect(network.mock.calls.slice(2).map(([input, init]) => {
    const url = new URL(String(input));
    expect(init?.method).toBe('GET');
    return url.origin + url.pathname;
  })).toEqual([reportBase + 'shipmentReports', reportBase + 'shipmentLineItemReports']);
  const rows = await grants();
  expect(rows).toHaveLength(1);
  expectRedacted(JSON.stringify(rows));
  expect(unseal(rows[0]!.tokenSealed, null)).toMatchObject({ refreshToken: refresh });
  const events = (await db.select().from(auditLog)).filter(e => e.action === 'amazon.reports_connected');
  expect(events).toHaveLength(1);
  expect(events[0]!.actorUserId).toBe(rows[0]!.connectedById);
  expectRedacted(JSON.stringify(events));
});

it('limits access to admins and binds state to the admin session that started consent', async () => {
  await createUser({ role: 'technician', email: 'tech@example.com' });
  await createUser({ role: 'admin', email: 'other@example.com' });
  const tech = await loggedIn('tech@example.com');
  const admin = await loggedIn(email);
  for (const path of [start, check]) {
    await agent().post(path).send({}).expect(401);
    await tech.post(path).send({}).expect(403);
  }
  await admin.post(start).set('Origin', 'https://cross.example.com').send({}).expect(403);
  const state = await begin(admin);
  await agent().get(callback).query({ state, code }).expect(401);
  await tech.get(callback).query({ state, code }).expect(403);
  for (const other of [await loggedIn('other@example.com'), await loggedIn(email)]) {
    await other.get(callback).query({ state: await begin(admin), code }).expect(302).expect('Location', result + 'expired');
  }
  expect(network).not.toHaveBeenCalled();
  expect(await grants()).toHaveLength(0);
});

it('consumes cancelled state and refuses expired or unknown state without contacting Amazon', async () => {
  const admin = await loggedIn(email);
  const state = await begin(admin);
  await admin.get(callback).query({ state, error: 'access_denied', error_description: 'private-reason' })
    .expect(302).expect('Location', result + 'denied');
  await admin.get(callback).query({ state, code }).expect(302).expect('Location', result + 'expired');
  const expired = await begin(admin);
  await db.update(oauthStates).set({ expiresAt: new Date(Date.now() - 60_000) });
  for (const invalid of [expired, randomBytes(32).toString('base64url')]) {
    await admin.get(callback).query({ state: invalid, code }).expect(302).expect('Location', result + 'expired');
  }
  expect(network).not.toHaveBeenCalled();
  expect(await grants()).toHaveLength(0);
});

it('rejects an incomplete grant and keeps the working grant if replacement lacks line item access', async () => {
  const admin = await loggedIn(email);
  network.mockResolvedValueOnce(Response.json({ access_token: 'private-access' }));
  await admin.get(callback).query({ state: await begin(admin), code }).expect(302).expect('Location', result + 'failed');
  expect(network).toHaveBeenCalledTimes(1);
  expect(await grants()).toHaveLength(0);

  queueExchange();
  queueReports();
  await admin.get(callback).query({ state: await begin(admin), code }).expect(302).expect('Location', result + 'connected');
  const existing = await grants();
  network.mockClear();
  queueExchange('private-replacement');
  queueReports(true);
  await admin.get(callback).query({ state: await begin(admin), code }).expect(302).expect('Location', result + 'failed');
  expect(network).toHaveBeenCalledTimes(4);
  expect(tokenForm(1).refresh_token).toBe('private-replacement');
  expect(await grants()).toEqual(existing);
});

it('checks stored access without importing packages or returning report data or provider errors', async () => {
  const admin = await loggedIn(email);
  queueExchange();
  queueReports();
  await admin.get(callback).query({ state: await begin(admin), code }).expect(302).expect('Location', result + 'connected');
  for (const denyItems of [false, true]) {
    network.mockClear();
    queueReports(denyItems);
    const res = await admin.post(check).send({}).expect(200);
    expect(res.body).toEqual({ ok: !denyItems, detail: expect.any(String) });
    expectRedacted(res.text);
    expect(tokenForm(0).refresh_token).toBe(refresh);
    expect(network).toHaveBeenCalledTimes(3);
    expect((await trackingHealth(db)).get('amazon-business')).toMatchObject({
      last: expect.any(Date), problem: denyItems ? 'access' : null,
    });
    expect(await db.select().from(packages)).toHaveLength(0);
  }
  expectRedacted((await admin.get('/api/admin/health').expect(200)).text);
});

it('blocks incomplete consent setup while retaining server-provisioned report access', async () => {
  const admin = await loggedIn(email);
  vi.stubEnv('APP_URL', 'http://os.example.com');
  resetEnvCache();
  await admin.post(start).send({}).expect(400);
  vi.stubEnv('APP_URL', origin);
  vi.stubEnv('AMAZON_BUSINESS_APP_ID', undefined);
  resetEnvCache();
  await admin.post(start).send({}).expect(400);
  expect((await admin.post(check).send({}).expect(200)).body.ok).toBe(false);
  expect(network).not.toHaveBeenCalled();
  vi.stubEnv('AMAZON_BUSINESS_REFRESH_TOKEN', 'private-fallback');
  queueReports();
  const res = await admin.post(check).send({}).expect(200);
  expect(res.body.ok).toBe(true);
  expectRedacted(res.text);
  expect(tokenForm(0).refresh_token).toBe('private-fallback');
  expect(await grants()).toHaveLength(0);
});

it('imports split shipments once for the company mailbox and keeps processing Gmail during an outage', async () => {
  const { users } = await import('@shared/schema/protrack');
  const { BUSINESS_MAILBOX } = await import('../../server/purchasing/ledger-mail');
  const gmail = await import('../../server/protrack/gmail');
  const { runEmailScan } = await import('../../server/protrack/scan');
  const inbox = vi.spyOn(gmail, 'scanEmailsForPackages').mockImplementation(async () => ({
    packages: [], receipts: [], newTokens: null, cancelledOrders: new Set<string>(),
  }));
  try {
    const admin = await loggedIn(email);
    queueExchange();
    queueReports();
    await admin.get(callback).query({ state: await begin(admin), code }).expect('Location', result + 'connected');
    network.mockClear();
    const [company, other] = await db.insert(users).values([{gmailEmail: BUSINESS_MAILBOX}, {gmailEmail: email}]).returning();
    await runEmailScan(other!);
    expect(network).not.toHaveBeenCalled();
    const metadata = { orderMetadata: { orderId }, shipmentMetadata: { shipmentId: 'shipment-A' } };
    for (let i=0; i<2; i++) {
      network.mockResolvedValueOnce(Response.json({ access_token: 'private-access' }));
      network.mockResolvedValueOnce(Response.json({ shipmentsReport: [{
        ...metadata, shipmentStatus:'SHIPPED', deliveryInfo: {status:'DELIVERED'},
      }] }));
      network.mockResolvedValueOnce(Response.json({ shipmentLineItemsReport: [{
        ...metadata, productDetails: {title: 'Example'}, packages: [
          {packageId:'one',trackingId}, {packageId:'two', trackingId:'TBA123456789013'},
        ],
      }] }));
      await runEmailScan(company!);
    }
    const boxes = await db.select().from(packages);
    expect(boxes.map(p=>p.trackingNumber).sort()).toEqual([trackingId,'TBA123456789013']);
    expect(boxes.every(p=>p.status !== 'delivered' && !p.actualDelivery)).toBe(true);
    expect(network).toHaveBeenCalledTimes(6);

    network.mockResolvedValueOnce(new Response('expired',{status:401}));
    inbox.mockResolvedValueOnce({ receipts:[], cancelledOrders:new Set(), newTokens:null, packages:[{
      trackingNumber:'TBA123456789014', carrier:'amazon', itemName:'Example',
      emailSubject:'Shipped', emailDate:new Date(Date.now()-48*3600000), status:'shipped',
    }] });
    await runEmailScan(company!);
    expect((await db.select().from(packages)).map(p=>p.trackingNumber)).toContain('TBA123456789014');
    expect((await trackingHealth(db)).get('amazon-business')?.problem).toBe('access');
  } finally {
    inbox.mockRestore();
  }
});
