import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiTokens, auditLog } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { verifiedGrokTarget } from '../../server/platform/grok-probe';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const path = '/api/admin/grok-probe';
const host = 'os.protechaudiovideo.com';
const origin = 'https://' + host;
const receiver = 'https://api2.cursor.sh/test';
const name = 'ProTech OS connection check';
const email = 'probe-admin@example.test';
const net = vi.fn();
const production = () => {
  vi.stubEnv('VERCEL_ENV', 'production');
  resetEnvCache();
};
beforeEach(async () => {
  await resetDb();
  await createUser({ role:'admin', email });
  await createUser({ role:'technician', email:'tester@example.test' });
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('APP_URL', origin);
  vi.stubEnv('LIVE_DATABASE_URL', process.env.TEST_DATABASE_URL);
  vi.stubEnv('GROK_PROBE_URL', receiver);
  vi.stubEnv('GROK_PROBE_KEY', 'probe-test-only');
  vi.stubEnv('GROK_WEBHOOK_URL', 'https://queue.invalid/');
  vi.stubEnv('GROK_WEBHOOK_KEY', 'unrelated-key');
  vi.stubEnv('OUTBOUND_ENABLED','false');
  net.mockReset().mockResolvedValue(new Response(null, { status: 202 }));
  vi.stubGlobal('fetch', net);
  resetEnvCache();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function setup() {
  const admin = await loggedIn(email);
  const bot = await createUser({ role:'project_manager', email:'probe@example.test' });
  async function issue(tokenName = name, scopes = ['bridge:read']) {
    const { body } = await admin.post('/api/admin/tokens')
      .send({ name: tokenName, userId:bot.id, scopes }).expect(201);
    return body.token as string;
  }
  const send = (data = {}) => admin.post(path).set('Host', host).set('Origin', origin).send(data);
  const read = () => admin.get(path).set('Host', host);
  return { admin, issue, read, send, bot };
}
const mcp = (credential: string, nonce: string) => request(app).post('/mcp').set('Host', host)
  .set('Authorization', 'Bearer ' + credential).set('Accept','application/json, text/event-stream')
  .send({ jsonrpc:'2.0', id:1, method:'tools/call', params:{ name:'core_connection_check', arguments:{ nonce } } });

it('requires an admin on production, a safe dedicated endpoint and a single restricted credential', async () => {
  const { admin, read, issue, send, bot } = await setup();
  const other = await loggedIn('tester@example.test');
  await other.get(path).expect(403);
  await send().expect(403);
  expect((await read().expect(200)).body.live).toBe(false);
  production();
  await admin.post(path).send({}).expect(403);
  await send({ text:'Arbitrary command' }).expect(400);
  await send().expect(409);
  await issue('Different name',['core:read']);
  await send().expect(409);
  await admin.post('/api/admin/tokens').send({name, userId:bot.id,scopes:['bridge:read','core:read']}).expect(400);
  await issue(name, ['bridge:read']);
  await issue();
  await send().expect(409);
  for (const bad of ['', 'http://receiver.invalid/', 'https://receiver.invalid/?key=1', 'https://a:b@receiver.invalid/']) {
    vi.stubEnv('GROK_PROBE_URL',bad);
    expect((await read().expect(200)).body.configured).toBe(false);
    await send().expect(409);
  }
  expect(net).not.toHaveBeenCalled();
});

it('isolates delivery, distinguishes acceptance from actual MCP proof and consumes one nonce exactly once', async () => {
  const { admin, read, issue, send } = await setup();
  const credential = await issue();
  const wrong = await issue('Other bot',['core:read']);
  production();
  const list = await request(app).post('/mcp').set('Host', host)
    .set('Authorization','Bearer '+credential).set('Accept','application/json, text/event-stream')
    .send({ jsonrpc:'2.0', id:2, method:'tools/list', params:{} }).expect(200);
  expect(list.body.result.tools.map((tool:{name:string})=>tool.name).sort()).toEqual(['core_connection_check','core_release_notes']);
  await request(app).get('/api/agent/tools').set('Authorization','Bearer '+credential).expect(403);
  const results = await Promise.all([send(),send()]);
  expect(results.map(r=>r.status).sort()).toEqual([200,429]);
  expect(net).toHaveBeenCalledTimes(1);
  const [url, options] = net.mock.calls[0]!;
  expect(url).toBe(receiver);
  expect(options).toMatchObject({method:'POST',redirect:'error',headers:{Authorization:'Bearer probe-test-only'}});
  const payload = JSON.parse(options.body);
  const { nonce } = payload;
  expect(payload).toEqual({type:'os_connection_check',nonce:expect.stringMatching(/^[\w-]{43}$/)});
  const before = await read().expect(200);
  expect(before.headers['cache-control']).toContain('no-store');
  expect(before.body).toMatchObject({acceptedAt:expect.any(String),confirmedAt:null,failedAt:null});
  expect(await verifiedGrokTarget(db)).toBeNull();
  await request(app).post('/api/agent/tools/core_connection_check').set('Host',host)
    .set('Authorization', 'Bearer ' + credential).send({nonce}).expect(403);
  await request(app).post(path).set('Host',host).set('Authorization','Bearer '+credential).send({}).expect(403);
  await mcp(wrong,nonce);
  await mcp(credential,'z'.repeat(43));
  expect((await read()).body.confirmedAt).toBeNull();
  const proof = await mcp(credential,nonce).expect(200);
  expect(JSON.parse(proof.body.result.content[0].text)).toEqual({confirmed:true});
  expect((await mcp(credential,nonce)).body.result.isError).toBe(true);
  expect((await verifiedGrokTarget(db))?.url).toBe(receiver);
  const after = await read().expect(200);
  expect(after.body.confirmedAt).toBeTruthy();
  const log = await db.select().from(auditLog).where(eq(auditLog.entity,'grok_connection_probe'));
  expect(log).toHaveLength(3);
  expect(log.every(row=>row.entityId === sha256(nonce))).toBe(true);
  for(const sensitive of [nonce,credential,receiver,'probe-test-only','unrelated-key']) {
    expect(JSON.stringify([before.body,after.body,proof.body,log])).not.toContain(sensitive);
  }
  const sha='a'.repeat(40);
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA',sha);
  const action=(step:string,evidence?:string)=>admin.post('/api/admin/releases').set('Host',host).set('Origin',origin)
    .send({key:'orders-returns-01',sha,action:{step,evidence}});
  await action('verified','Checked deployment').expect(200);
  await action('documented','https://app.notion.com/p/'+'a'.repeat(32)).expect(200);
  await action('dispatching').expect(200);
  expect(net).toHaveBeenCalledTimes(2);
  expect(net.mock.calls[1]![0]).toBe(receiver);
  expect(JSON.parse(net.mock.calls[1]![1].body)).toEqual({type:'os_release',id:'orders-returns-01'});
  await action('dispatching').expect(409);
  vi.stubEnv('GROK_PROBE_KEY','replacement');
  expect(await verifiedGrokTarget(db)).toBeNull();
  expect((await read()).body.confirmedAt).toBeNull();
});

it('does not retry a timeout, rejects an expired nonce and ignores replaced credentials', async () => {
  const { read, send, issue } = await setup();
  const first = await issue();
  production();
  net.mockRejectedValueOnce(new Error('network timeout probe-test-only'));
  const sent = await send().expect(200);
  expect(sent.body).toMatchObject({failedAt:expect.any(String),acceptedAt:null,confirmedAt:null});
  expect(net).toHaveBeenCalledTimes(1);
  const { nonce } = JSON.parse(net.mock.calls[0]![1].body);
  await db.update(auditLog).set({ at:sql`now() - interval '11 minutes'` }).where(eq(auditLog.entityId,sha256(nonce)));
  expect((await mcp(first,nonce)).body.result.isError).toBe(true);
  await send().expect(200);
  const next = JSON.parse(net.mock.calls[1]![1].body).nonce;
  expect(next).not.toBe(nonce);
  await db.update(apiTokens).set({revokedAt:new Date()}).where(eq(apiTokens.name,name));
  const second = await issue();
  expect((await mcp(second,next)).body.result.isError).toBe(true);
  expect((await read()).body.confirmedAt).toBeNull();
  expect(await verifiedGrokTarget(db)).toBeNull();
});

it('lets only the signed-in owner explicitly grant and withdraw scheduling on a dedicated bridge', async () => {
  const admin = await loggedIn(email);
  const [owner] = (await admin.get('/api/admin/users').expect(200)).body.filter((u:{email:string})=>u.email===email);
  const create = async (scopes:string[]) => (await admin.post('/api/admin/tokens')
    .send({ name, userId: owner.id, scopes }).expect(201)).body;
  const { token, id } = await create(['bridge:read']);
  const endpoint = '/api/admin/tokens/' + id + '/scheduling';
  const list = async () => (await request(app).post('/mcp').set('Authorization','Bearer '+token)
    .set('Accept','application/json, text/event-stream')
    .send({ jsonrpc:'2.0', id:2, method:'tools/list', params:{} }).expect(200)).body.result.tools
    .map((tool:{name:string})=>tool.name).sort();
  const basic = ['core_connection_check', 'core_release_notes'];
  expect(await list()).toEqual(basic);
  await createUser({ role:'admin', email:'other-admin@example.test' });
  const other = await loggedIn('other-admin@example.test');
  await other.post(endpoint).send({enabled:true}).expect(409);
  const unrelated = await create(['core:read']);
  await admin.post('/api/admin/tokens/'+unrelated.id+'/scheduling').send({enabled:true}).expect(409);
  await request(app).post(endpoint).set('Authorization','Bearer '+token).send({enabled:true}).expect(403);
  await admin.post(endpoint).send({enabled:true}).expect(200);
  expect(await list()).toEqual([...basic, 'timeclock_dispatch_options', 'timeclock_list_dispatch', 'timeclock_update_dispatch']);
  await request(app).get('/api/timeclock/admin/users').set('Authorization','Bearer '+token).expect(403);
  production();
  await admin.post(path).set('Host',host).set('Origin',origin).send({}).expect(200);
  const { nonce } = JSON.parse(net.mock.calls[0]![1].body);
  await mcp(token, nonce).expect(200);
  expect(await verifiedGrokTarget(db)).toBeTruthy();
  await admin.post(endpoint).set('Host',host).set('Origin',origin).send({enabled:false}).expect(200);
  expect(await list()).toEqual(basic);
});
