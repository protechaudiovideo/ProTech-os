import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revision } from '../../server/platform/mcp-refresh';
import { agent, app, createUser, loggedIn, resetDb } from './helpers';
import { botTokens } from './projects/bot-tools';

const path = '/api/page-failures';
const report = { kind: 'asset', module: 'layout', version: 'changed' };
beforeEach(resetDb);
afterEach(() => { vi.restoreAllMocks(); });

it('accepts only bounded, fixed-category diagnostics from an authorized browser', async () => {
  const staff = await loggedIn((await createUser({ email: 'field@example.test', role: 'technician' })).email);
  const token = await (await botTokens()).mint(['core:read']);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await agent().post(path).send(report).expect(401);
  await request(app).post(path).set('Authorization', 'Bearer ' + token).send(report).expect(403);
  await staff.post(path).set('Origin', 'https://other.example').send(report).expect(403);
  await staff.post(path).send({ ...report, module: 'balances' }).expect(403);
  for (const invalid of [
    { message: 'private text' }, { path: '/layout/123' }, { stack: 'trace' }, { module: '/layout' },
    { kind: 'private' }, { version: '123' }, { userId: 'spoof' },
  ]) await staff.post(path).send({ ...report, ...invalid }).expect(400);
  await staff.post(path).send({ ...report, message: 'a'.repeat(600) }).expect(413);
  expect(warn).not.toHaveBeenCalled();
  await staff.post(path).set('Referer', 'https://example.test/private').send(report).expect(204);
  expect(warn.mock.calls).toEqual([['page_failure', { ...report, revision }]]);
});

it('bounds logging across pages per user without blocking other accounts', async () => {
  const first = await loggedIn((await createUser({ email: 'one@example.test', role: 'admin' })).email);
  const other = await loggedIn((await createUser({ email: 'two@example.test', role: 'technician' })).email);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (let i = 0; i < 6; i++) await first.post(path).send(report).expect(204);
  const shell = { kind: 'render', module: 'shell', version: 'unknown' };
  await first.post(path).send(shell).expect(429);
  await other.post(path).send(shell).expect(204);
  expect(warn).toHaveBeenCalledTimes(7);
});
