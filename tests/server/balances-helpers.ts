// Shared setup for the Account Balances server tests: the fake portals on a local port and the test-only settings
// that point the readers at them (BALANCES_TEST_PORTALS_URL only works when NODE_ENV=test).
import express from 'express';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { vi } from 'vitest';
import { resetEnvCache } from '../../server/env';
import { FAKE_LOGIN, fakePortalsRouter } from '../fake-portals';

export const TEST_KEY = Buffer.alloc(32, 7).toString('base64'); // test-only key

export async function startFakePortals(): Promise<{ server: Server; base: string }> {
  const app = express();
  app.use('/fake', fakePortalsRouter());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}/fake` };
}

export function balanceEnv(base: string, extra: Record<string, string> = {}) {
  const values: Record<string, string> = {
    BALANCES_TEST_PORTALS_URL: base,
    // Human-like pauses and timeouts shrunk 20×; BALANCES_REAL_TIMING=1 runs them at full length (to time a run).
    BALANCES_TEST_TIME_SCALE: process.env.BALANCES_REAL_TIMING === '1' ? '1' : '0.05',
    SNAPAV_USERNAME: FAKE_LOGIN.username, SNAPAV_PASSWORD: FAKE_LOGIN.password,
    SNAPONE_USERNAME: FAKE_LOGIN.username, SNAPONE_PASSWORD: FAKE_LOGIN.password,
    ORIGIN_USERNAME: FAKE_LOGIN.username, ORIGIN_PASSWORD: FAKE_LOGIN.password,
    DATA_ENCRYPTION_KEY: TEST_KEY,
    OUTBOUND_ENABLED: 'false',
    BALANCES_PAYMENTS_ENABLED: 'false',
    ...extra,
  };
  for (const [k, v] of Object.entries(values)) vi.stubEnv(k, v);
  resetEnvCache();
}
