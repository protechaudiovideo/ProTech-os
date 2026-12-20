import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { apiTokens } from '@shared/schema';
import { revision, newStreamId } from '../../server/platform/mcp-refresh';
import { app, db, loggedIn, resetDb } from './helpers';
import { botTokens } from './projects/bot-tools';

const events = (token: string) => request(app).get('/mcp')
  .set('Authorization', 'Bearer ' + token).set('Accept', 'text/event-stream').buffer(true);
const rpc = (token: string, method: string, params = {}) => request(app).post('/mcp')
  .set('Authorization', 'Bearer ' + token).set('Accept', 'application/json, text/event-stream')
  .send({ jsonrpc: '2.0', id: 1, method, params });
const eventId = (text: string) => text.match(/^id: (.+)$/m)![1];

beforeEach(resetDb);

it('advertises change events and uses a distinct cursor per connection and the live revision on both transports', async () => {
  const { mint } = await botTokens();
  const token = await mint(['core:read']);
  const init = () => rpc(token, 'initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' },
  }).expect(200);
  const first = await init();
  expect(first.body.result.capabilities.tools.listChanged).toBe(true);
  const id = first.headers['mcp-session-id'];
  expect(id).toMatch(new RegExp('^' + revision + '\\.'));
  expect((await init()).headers['mcp-session-id']).not.toBe(id);
  const stream = await events(token).set('Mcp-Session-Id', id).expect(200);
  expect(stream.headers['content-type']).toMatch(/^text\/event-stream/);
  expect(stream.headers['cache-control']).toContain('no-store');
  expect(stream.text).toContain('retry: 60000');
  expect(eventId(stream.text)).toMatch(new RegExp('^' + revision + '\\.'));
  expect(stream.text).not.toContain('list_changed');
  expect((await request(app).head('/api/health')).headers['x-protech-revision']).toBe(revision);
  const mirror = await request(app).get('/api/agent/tools').set('Authorization', 'Bearer ' + token).expect(200);
  expect(mirror.headers['x-protech-revision']).toBe(revision);
  expect(mirror.headers['cache-control']).toContain('no-store');
  const who = await rpc(token, 'tools/call', { name: 'core_whoami', arguments: {} }).expect(200);
  expect(JSON.parse(who.body.result.content[0].text).revision).toBe(revision);
});

it('catches up after a release, suppresses duplicates, and keeps narrow tokens restricted after rediscovery', async () => {
  const { mint } = await botTokens();
  const token = await mint(['operations:read']);
  const old = newStreamId('a'.repeat(24));
  const first = await events(token).set('Mcp-Session-Id', old).expect(200);
  const message = JSON.parse(first.text.match(/^data: (.+)$/m)![1]);
  expect(message).toEqual({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
  const next = await events(token).set('Mcp-Session-Id', old).set('Last-Event-ID', eventId(first.text)).expect(200);
  expect(next.text).not.toContain('list_changed');
  const rollback = await events(token).set('Mcp-Session-Id', newStreamId()).set('Last-Event-ID', old).expect(200);
  expect(rollback.text).toContain('list_changed');
  const list = await rpc(token, 'tools/list').set('Mcp-Session-Id', old).expect(200);
  expect(list.body.result.tools.map((t: {name: string}) => t.name).sort())
    .toEqual(['inventory_stock_status', 'projects_readiness_status', 'protrack_delivery_status']);
});

it('requires a current token on every reconnect, including when a cursor is supplied', async () => {
  const { mint, bot } = await botTokens();
  const token = await mint(['core:read']);
  await request(app).get('/mcp').set('Accept', 'text/event-stream').expect(401);
  await (await loggedIn(bot.email)).get('/mcp').set('Accept', 'text/event-stream').expect(401);
  await request(app).get('/mcp').set('Authorization', 'Bearer ' + token).expect(405);
  const first = await events(token).expect(200);
  const [record] = await db.select({ lastUsedAt: apiTokens.lastUsedAt }).from(apiTokens).where(eq(apiTokens.userId, bot.id));
  expect(record.lastUsedAt).toBeNull();
  await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.userId, bot.id));
  await events(token).set('Last-Event-ID', eventId(first.text)).expect(401);
});
