import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SITE_IDS } from '@shared/balances/types';
import type { Principal } from '../../server/access/permissions';
import { emailGuard } from '../../server/balances/email-guard';
import type { Db } from '../../server/db';
import { resetEnvCache } from '../../server/env';
import { errorHandler } from '../../server/lib/http';

const admin: Principal = {
  name: 'Admin', email: 'admin@example.test', userId: 'user', roleId: 'role', roleName: 'Admin',
  via: 'session', isAdmin: true, access: { balances: 'manage' },
};

function fixture(principal: Principal | null = admin) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (principal) req.principal = principal;
    next();
  });
  app.use('/api/balances', emailGuard({} as Db));
  // The fallback represents the legacy router. Never start a real vendor interaction.
  app.use((_req, res) => res.sendStatus(204));
  app.use(errorHandler);
  return request(app);
}

beforeEach(() => {
  vi.stubEnv('BALANCES_TEST_PORTALS_URL', '');
  resetEnvCache();
});
afterEach(() => { vi.unstubAllEnvs(); resetEnvCache(); });

it.each(SITE_IDS)('blocks legacy sign-in, validation and checkout on %s before reaching a driver', async site => {
  const app = fixture();
  const login = await app.post('/api/balances/credentials/' + site + '/test').send({}).expect(400);
  expect(login.body.code).toBe('email_only');
  for (const dryRun of [true, false]) {
    const result = await app.post('/api/balances/sites/' + site + '/pay').send({ dryRun, cvv: 'private-value' }).expect(409);
    expect(result.body.code).toBe('email_only');
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.text).not.toContain('private-value');
  }
});

it('preserves permissions, ordinary ledger requests and local portal fixtures', async () => {
  const pay = '/api/balances/sites/origin/pay';
  const login = '/api/balances/credentials/origin/test';
  await fixture(null).post(pay).expect(401);
  for (const p of [{ ...admin, isAdmin: false, access: { balances: 'view' } }, { ...admin, via: 'token', scopes: ['*'] }] as Principal[]) {
    await fixture(p).post(pay).expect(403);
    await fixture(p).post(login).expect(403);
  }
  await fixture().post('/api/balances/sites/unknown/pay').expect(404);
  await fixture().post('/api/balances/sites/origin/run').expect(204);
  vi.stubEnv('BALANCES_TEST_PORTALS_URL', 'http://127.0.0.1:5000');
  await fixture().post(pay).expect(204);
  vi.stubEnv('NODE_ENV', 'production');
  resetEnvCache();
  await fixture().post(pay).expect(409);
});
