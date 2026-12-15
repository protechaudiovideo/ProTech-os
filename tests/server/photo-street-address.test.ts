import express from 'express';
import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import type { Db } from '../../server/db';
import { errorHandler } from '../../server/lib/http';
import { rateLimit } from '../../server/lib/rate-limit';
import { photosRoutes } from '../../server/photos/routes';

vi.mock('../../server/platform/files', () => ({ MAX_UPLOAD_BYTES: 1024, getStorage: vi.fn(), saveFile: vi.fn() }));
vi.mock('../../server/photos/api', () => ({ removeFiles: vi.fn(), savePhoto: vi.fn() }));
vi.mock('../../server/lib/rate-limit', () => ({ rateLimit: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const id = 'aaaaaaaa-1111-4111-8111-111111111111';
function lookup(site: { address1: string } | null, lat: number | null = 40.123456, via: 'token' | 'session' = 'session') {
  const row = { id, takenAt: new Date(), lat, lng: -75.23456, jobId: 'job', source: 'companycam' };
  const query = {
    from: () => query, leftJoin: () => query,
    where: vi.fn().mockResolvedValueOnce([row]).mockResolvedValueOnce([{ site }]),
  };
  const app = express();
  app.use((req, _res, next) => {
    req.principal = { via, userId: 'a', email: 'a@example.test', name: 'A', isAdmin: false, roleId: 'r', roleName: 'Viewer',
      access: { photos: 'view', crm: 'view' } };
    next();
  });
  app.use('/api/photos', photosRoutes({ select: () => query } as unknown as Db));
  app.use(errorHandler);
  return request(app).post('/api/photos/' + id + '/street-address');
}

it('skips external calls for a saved address, missing coordinates or token requests', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected external request'));
  await lookup({ address1: '7 Hill St' }).expect(200, { streetAddress: '7 Hill St', approximate: false });
  await lookup(null, null).expect(200, { streetAddress: null });
  await lookup(null, 40, 'token').expect(403);
  expect(fetch).not.toHaveBeenCalled();
});

it('only sends rounded coordinates, formats the nearest street and reuses the result', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
    address: { house_number: '15', road: 'Maple Street', town: 'Example', 'ISO3166-2-lvl4': 'US-PA', postcode: '12345' },
  }));
  for (let i = 0; i < 2; i++) {
    await lookup(null).expect(200, { streetAddress: '15 Maple Street\nExample, PA 12345', approximate: true });
  }
  expect(rateLimit).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(1);
  const url = new URL(String(fetch.mock.calls[0]![0]));
  expect(Object.fromEntries(url.searchParams)).toEqual({
    lat: '40.1235', lon: '-75.2346', format: 'json', addressdetails: '1', zoom: '18',
  });
});

it('does not display a city as a street', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ address: { city: 'Example' } }));
  await lookup(null, 41).expect(200, { streetAddress: null, approximate: true });
});
