// Regression coverage for browser, bulk and GrokBot refreshes racing receiving updates.
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { packages } from '@shared/schema/protrack';
import { createUser, loggedIn, db, resetDb } from '../helpers';
import { resetProtrackApp } from '../../../server/protrack';
import { operateProtrack } from '../../../server/protrack/tools';
import { storage } from '../../../server/protrack/storage';
import { resetCarrierTokens } from '../../../server/protrack/tracking';

const fetchLocal = globalThis.fetch;
const root = '/api/protrack/packages';
const trackingNumber = '1Z999AA10123456784';

beforeEach(async () => {
  await resetDb();
  resetProtrackApp();
  resetCarrierTokens();
  vi.stubEnv('UPS_CLIENT_ID', '');
  vi.stubEnv('UPS_CLIENT_SECRET', '');
  vi.stubGlobal('fetch', async (input: Request | string | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === '127.0.0.1') return fetchLocal(input, init);
    if (url.origin !== 'https://onlinetools.ups.com') throw new Error('Unexpected external request');
    if (url.pathname.endsWith('/oauth/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
    // Another worker records delivery after the initial read but before the response.
    await db.update(packages).set({ status: 'delivered' }).where(eq(packages.trackingNumber, trackingNumber));
    return Response.json({ trackResponse: { shipment: [{ package: [{
      trackingNumber, currentStatus: { type: 'I', description: 'In transit' },
      activity: [{ status: { type: 'I', description: 'Old scan' }, date: '20261209', time: '101500' }],
    }] }] } });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each(['one', 'all', 'MCP'])('preserves a concurrent delivery and skips stale events on %s refresh', async mode => {
  await createUser({ email: 'tech@example.com', role: 'technician' });
  const tech = await loggedIn('tech@example.com');
  const { body: pkg } = await tech.post(root).send({ trackingNumber, carrier: 'ups', name: 'Test parcel' }).expect(201);
  vi.stubEnv('UPS_CLIENT_ID', 'client');
  vi.stubEnv('UPS_CLIENT_SECRET', 'secret');
  if (mode === 'one') {
    expect((await tech.post(root + '/' + pkg.id + '/refresh').send({}).expect(200)).body.status).toBe('delivered');
  } else if (mode === 'all') {
    expect((await tech.post(root + '/refresh-all').send({}).expect(200)).body.refreshed).toBe(0);
  } else {
    const result = await operateProtrack('refresh_tracking', { id: pkg.id }, pkg.userId);
    expect(result).toMatchObject({ status: 'delivered' });
  }
  expect((await storage.getPackage(pkg.id))?.status).toBe('delivered');
  expect((await storage.getTrackingEvents(pkg.id)).some(e => e.description === 'Old scan')).toBe(false);
});
