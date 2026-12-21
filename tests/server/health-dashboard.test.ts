import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditLog, integrationSettings } from '@shared/schema';
import { crons } from '../../vercel.json';
import { resetEnvCache } from '../../server/env';
import { mayDeliver } from '../../server/platform/delivery-controls';
import { invitationSender } from '../../server/platform/email';
import { agent, createUser, db, loggedIn, resetDb } from './helpers';

const host = '/api/admin/health';
const email = 'owner-health@example.com';
beforeEach(async () => {
  await resetDb();
  await createUser({role:'admin',email});
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('RESEND_API_KEY','private-sample');
  vi.stubEnv('INVITE_EMAIL_ENABLED','true');
  vi.stubEnv('OUTBOUND_ENABLED','false');
  resetEnvCache();
});
afterEach(()=>{vi.unstubAllEnvs();resetEnvCache();});

it('loads all four tabs without network delivery, leaking credentials or changing controls',async()=>{
  const user=await loggedIn(email);
  const {body,headers}=await user.get(host).expect(200);
  expect(headers['cache-control']).toContain('no-store');
  expect(body.environment).toBe('Demo');
  expect(body.jobs.map((j:{name:string})=>'/api/jobs/'+j.name).sort()).toEqual(crons.map(c=>c.path).sort());
  expect(body.jobs).toContainEqual(expect.objectContaining({
    name:'service-reconcile',schedule:'*/10 * * * *',enabled:false,active:false,nextRunAt:null,
  }));
  expect(body.jobs.every((j:{enabled:boolean})=>!j.enabled)).toBe(true);
  expect(body.connections.length).toBeGreaterThan(20);
  expect(body.foundation.every((f:{value:number})=>Number.isInteger(f.value))).toBe(true);
  expect(body.delivery).toHaveLength(8);
  expect(JSON.stringify(body)).not.toContain('private-sample');
  expect(JSON.stringify(body)).not.toContain(email);
  await user.get(host+'/connections/database/check').expect(200);
  await user.post(host+'/delivery/sign').send({enabled:true}).expect(409);
  expect(await db.select().from(integrationSettings)).toHaveLength(0);
  expect(invitationSender()).not.toBeNull();
});

it('scopes pilot approval to one destination, channel and deployment and supports immediate pause',async()=>{
  const user=await loggedIn(email);
  vi.stubEnv('OUTBOUND_ENABLED','true');
  resetEnvCache();
  const url=host+'/delivery/sign';
  await user.post(url).send({enabled:true}).expect(409);
  vi.stubEnv('DELIVERY_SIGN_PILOT',email);
  expect(await mayDeliver(db,'sign',email)).toBe(false);
  await user.post(url).send({enabled:'false'}).expect(400);
  await user.post(url).send({enabled:true}).expect(200);
  expect(await mayDeliver(db,'sign',email)).toBe(true);
  expect(await mayDeliver(db,'sign','other@example.com')).toBe(false);
  expect(await mayDeliver(db,'portal',email)).toBe(false);
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('LIVE_DATABASE_URL',process.env.DATABASE_URL);
  resetEnvCache();
  expect(await mayDeliver(db,'sign',email)).toBe(false);
  vi.stubEnv('VERCEL_ENV','preview');
  resetEnvCache();
  await user.post(url).send({enabled:false}).expect(200);
  expect(await mayDeliver(db,'sign',email)).toBe(false);
  expect((await db.select().from(auditLog)).filter(a=>a.action==='delivery.switch')).toHaveLength(2);
});
it('keeps review data and activation controls private',async()=>{
  await agent().get(host).expect(401);
  const pm='manager-health@example.com';
  await createUser({role:'project_manager',email:pm});
  const user=await loggedIn(pm);
  await user.get(host).expect(403);
  await user.get(host+'/connections/database/check').expect(403);
  await user.post(host+'/delivery/sms').send({enabled:true}).expect(403);
  const admin=await loggedIn(email);
  await admin.post(host+'/delivery/invites').send({enabled:true}).expect(404);
  await admin.raw.post(host+'/delivery/sign').set('Origin','https://cross.example.com').send({enabled:true}).expect(403);
});

it('compares private file metadata across pages without exposing names or accepting incomplete lists',async()=>{
  const {matchReferences,referencedKeys}=await import('../../server/platform/storage-review');
  const user=agent();
  await user.post(host+'/storage/review').send({}).expect(401);
  const keys=await db.transaction(tx=>referencedKeys(tx),{accessMode:'read only'});
  keys.add('projects/private-A');
  keys.add('protrack/private-B');
  const output=await matchReferences(keys, async cursor=>cursor
    ? {blobs:[{pathname:'projects/private-A'}],hasMore:false}
    : {blobs:[{pathname:'unused'}],hasMore:true,cursor:'page2'});
  expect(output.groups).toContainEqual({name:'Package Track',count:1});
  expect(JSON.stringify(output)).not.toContain('private');
  await expect(matchReferences(keys,async()=>({blobs:[],hasMore:true}))).rejects.toThrow('Incomplete');
});

it('limits the legacy comparison to signed-in demo admins and reviewed sources', async () => {
  const path = host + '/source-review/';
  const admin = await loggedIn(email);
  await agent().post(path + 'projects').send({}).expect(401);
  await createUser({role:'project_manager',email:'viewer@example.test'});
  await (await loggedIn('viewer@example.test')).post(path + 'projects').send({}).expect(403);
  await admin.post(path + 'other').send({}).expect(404);
  vi.stubEnv('SRC_PROJECTS_DATABASE_URL', '');
  expect((await admin.post(path + 'projects').send({}).expect(200)).body).toEqual({status:'not-configured',tables:[]});
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('LIVE_DATABASE_URL', process.env.DATABASE_URL);
  resetEnvCache();
  await admin.post(path + 'projects').send({}).expect(404);
});

it('keeps legacy package access on demo and limits live matching to an admin and a fresh window', async () => {
  const path = host + '/package-snapshot/';
  const admin = await loggedIn(email);
  const reference = { salt: 'ab'.repeat(32), end: new Date().toISOString() };
  await agent().post(path + 'os').send(reference).expect(401);
  await createUser({ role:'project_manager', email:'packages@example.test' });
  await (await loggedIn('packages@example.test')).post(path + 'legacy').send({}).expect(403);
  vi.stubEnv('SRC_PROTRACK_DATABASE_URL','');
  await admin.post(path + 'legacy').send({}).expect(503);
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('LIVE_DATABASE_URL', process.env.DATABASE_URL);
  resetEnvCache();
  await admin.post(host + '/package-parity').send({}).expect(404);
  await admin.post(path + 'legacy').send({}).expect(404);
  await admin.post(path + 'other').send({}).expect(404);
  await admin.post(path + 'os').send({ ...reference, rows: [] }).expect(400);
  await admin.post(path + 'os').send({}).expect(400);
  await admin.post(path + 'os').send({ ...reference, end: '2000-01-01T00:00:00.000Z' }).expect(503);
  const {body,headers} = await admin.post(path + 'os').send(reference).expect(200);
  expect(headers['cache-control']).toContain('no-store');
  expect(body).toEqual({ ...reference, rows: [] });
});

it('isolates the read-only Inventory comparison and only returns aggregate digests', async () => {
  const path = host + '/inventory-parity/';
  const admin = await loggedIn(email);
  await agent().post(path + 'os').send({}).expect(401);
  await createUser({role:'project_manager',email:'stock@example.test'});
  await (await loggedIn('stock@example.test')).post(path + 'os').send({}).expect(403);
  await admin.post(path + 'other').send({}).expect(404);
  vi.stubEnv('SRC_INVENTORY_DATABASE_URL','');
  await admin.post(path + 'legacy').send({}).expect(503);
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('LIVE_DATABASE_URL', process.env.DATABASE_URL);
  resetEnvCache();
  await admin.post(path + 'legacy').send({}).expect(404);
  const {body,headers} = await admin.post(path + 'os').send({}).expect(200);
  expect(headers['cache-control']).toContain('no-store');
  expect(body.source).toBe('os');
  expect(body.groups).toHaveLength(13);
  for (const group of body.groups) {
    expect(Object.keys(group).sort()).toEqual(['digest','key','label','rows']);
    expect(group.digest).toMatch(/^[a-f0-9]{64}$/);
  }
});
