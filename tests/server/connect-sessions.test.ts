import { randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { connectAudits, connectMembers, connectSessions, customers, projects, properties, users } from '@shared/schema';
import type { SessionCard } from '@shared/connect';
import { resetEnvCache } from '../../server/env';
import { ConnectProviderError, connectProviders, setConnectProviders, type ConnectProviders } from '../../server/connect/providers';
import { createUser, db, loggedIn, resetDb } from './helpers';

const owner = 'ben@example.test', manager = 'mike@example.test', other = 'other@example.test';
const invitation = 'https://us02web.zoom.us/j/81234567891?pwd=fixture';
type Agent = Awaited<ReturnType<typeof loggedIn>>;
beforeEach(async () => {
  for (const [key,value] of Object.entries({
    CONNECT_ENABLED:'true',CONNECT_TEST_PROVIDERS:'1',CONNECT_PRIVATE_ROUTING:'true',
    CONNECT_ALLOWED_EMAILS:[owner,manager,other].join(','),CONNECT_HOST_EMAILS:owner,
    DATA_ENCRYPTION_KEY:randomBytes(32).toString('base64'),CONNECT_RETENTION_DAYS:'30',OUTBOUND_ENABLED:'false',
  })) vi.stubEnv(key,value);
  resetEnvCache();
  await resetDb();
});
afterEach(() => { setConnectProviders(null); vi.unstubAllEnvs(); resetEnvCache(); });

async function setup(extra:Partial<ConnectProviders> = {}) {
  const adapter = connectProviders(db);
  const create = vi.fn(adapter.create), invite = vi.fn(adapter.invite), cancel = vi.fn(adapter.cancel), pause = vi.fn(adapter.pause!);
  setConnectProviders({...adapter,create,invite,cancel,pause,...extra});
  const benUser = await createUser({role:'admin',email:owner});
  const mikeUser = await createUser({role:'project_manager',email:manager});
  const [ben,mike] = await Promise.all([loggedIn(owner),loggedIn(manager)]);
  const [customer] = await db.insert(customers).values({displayName:'Willow'}).returning();
  const [site] = await db.insert(properties).values({customerId:customer.id,address1:'12 Willow Lane'}).returning();
  const [a,b] = await db.insert(projects).values(['A','B'].map(name=>({name,customerId:customer.id,propertyId:site.id}))).returning();
  const body = {requestId:randomUUID(),purpose:'Proposal review',scope:'screen',method:'fireflies',
    participantIds:[mikeUser.id],propertyId:site.id,sources:[]};
  const path = (id:string) => '/api/jobs/'+id+'/working-sessions';
  const base = path(a.id);
  const start = async (override:object = {}):Promise<SessionCard> => (await ben.post(base).send({...body,...override}).expect(201)).body;
  const send = (s:SessionCard,who:Agent,kind:string,extra:object={}) =>
    who.post(base+'/'+s.id).send({kind,expectedVersion:s.version,...extra});
  const act = async(s:SessionCard,who:Agent,kind:string,extra:object={}):Promise<SessionCard> =>
    (await send(s,who,kind,extra).expect(200)).body.session;
  async function ready(s:SessionCard) {
    for (const actor of [ben,mike]) {
      s = await act(s,actor,'join');
      s = await act(s,actor,'joined');
      s = await act(s,actor,'agree',{scope:s.scope,method:s.method});
    }
    expect(s.allAgreed).toBe(true);
    return s;
  }
  return {a,b,ben,mike,benUser,mikeUser,site,base,path,body,start,send,act,ready,create,cancel,pause,invite};
}

it('commits one encrypted room for concurrent clicks and only releases a participant URL on launch',async()=>{
  const {ben,mike,start,base,body,send,create,b,path} = await setup();
  const [first,second] = await Promise.all([start(),start()]);
  expect(first.id).toBe(second.id);
  expect(create).toHaveBeenCalledTimes(1);
  const s = await start();
  expect(s.call).toBe('ready');
  const [record] = await db.select().from(connectSessions);
  expect(record.sealedJoin).toBeTruthy();
  expect(JSON.stringify([record,s])).not.toContain('pwd=');
  expect(JSON.stringify(s)).not.toContain(record.roomId!);
  expect((await mike.get(base)).body.sessions).toHaveLength(1);
  expect((await mike.get(path(b.id))).body.sessions).toEqual([]);
  await mike.get(path(b.id)+'/'+s.id).expect(404);
  await ben.post(path(b.id)).send(body).expect(409);
  await mike.post(base).send(body).expect(403);
  const response = await send(s,mike,'join').expect(200);
  expect(response.headers['cache-control']).toContain('no-store');
  expect(response.body.url).toMatch(/^https:\/\/us02web.zoom.us\/j\/[0-9]+\?pwd=fixture$/);
  expect(response.body.session.call).toBe('launched');
  await send(s,mike,'joined').expect(409);
  expect(JSON.stringify(await db.select().from(connectAudits))).not.toMatch(/zoom\.us|pwd=|Willow|Proposal review/);
});

it('separates staff access from membership, denies expired joins, invalidates site corrections and removes revoked members',async()=>{
  const {ben,mike,mikeUser,base,site,start,send,act} = await setup();
  await createUser({role:'project_manager',email:other});
  const pm = await loggedIn(other);
  const s = await start();
  const path = base+'/'+s.id;
  expect((await pm.get(base)).body.sessions).toEqual([]);
  for (const suffix of ['','/recap','/repair','/views']) await pm.get(path+suffix).expect(404);
  await send(s,pm,'join').expect(404);
  await send(s,mike,'end').expect(403);
  await send(s,mike,'join').set('User-Agent','iPhone').expect(403);
  await act(s,ben,'revoke',{userId:mikeUser.id});
  await mike.get(path).expect(404);
  expect((await mike.get(base)).body.sessions).toEqual([]);
  await db.update(connectSessions).set({expiresAt:new Date(0)});
  const saved = (await ben.get(path).expect(200)).body;
  expect(saved.live).toBe(false);
  await send(saved,ben,'join').expect(409);
  await db.update(properties).set({address1:'17 Different St'}).where(eq(properties.id,site.id));
  await ben.get(path).expect(404);
});

it('rejects an unsupported room, reused occurrence, stale revision or unsupported voice-only capture',async()=>{
  const {ben,body,base,start,act,cancel} = await setup();
  for (const override of [{joinUrl:'https://example.test/j/123456789'},{joinUrl:'https://zoom.us/s/123456789'},
    {occurrenceId:'only'}]) await ben.post(base).send({...body,...override}).expect(400);
  for (const override of [{scope:'audio'},{propertyId:randomUUID()},{sources:[{kind:'layout',id:randomUUID(),version:1}]}])
    await ben.post(base).send({...body,...override}).expect(409);
  const existing = await start({joinUrl:invitation,occurrenceId:'fixture-event-1'});
  await ben.post(base).send({...body,requestId:randomUUID(),joinUrl:invitation}).expect(409);
  await ben.post(base).send({...body,requestId:randomUUID(),joinUrl:invitation.replace('891','892'),occurrenceId:'fixture-event-1'}).expect(409);
  expect((await act(existing,ben,'cancel')).call).toBe('cancelled');
  expect(cancel).not.toHaveBeenCalled();
});

it('decline blocks the recorder, allows joining unrecorded and does not create a recap',async()=>{
  const {ben,mike,start,act,send,invite} = await setup();
  let s = await start();
  await send(s,ben,'agree',{scope:'camera',method:'fireflies'}).expect(409);
  await send(s,ben,'invite',{rosterChecked:true}).expect(409);
  s = await act(s,mike,'decline');
  s = await act(s,mike,'join');
  s = await act(s,mike,'joined');
  await send(s,ben,'invite',{rosterChecked:true}).expect(409);
  await send(s,ben,'recording',{rosterChecked:true}).expect(409);
  expect(invite).not.toHaveBeenCalled();
  expect(await act(s,ben,'end')).toMatchObject({call:'ended',capture:'declined',recap:'none'});
});

it('never infers recording from an accepted bot request and stops on withdrawal',async()=>{
  const {ben,mike,start,act,send,ready,pause,invite} = await setup();
  let s = await ready(await start());
  await send(s,ben,'invite').expect(400);
  await send(s,mike,'invite',{rosterChecked:true}).expect(403);
  s = await act(s,ben,'invite',{rosterChecked:true});
  expect(s).toMatchObject({capture:'requested',recap:'none'});
  await send(s,ben,'invite',{rosterChecked:true}).expect(409);
  expect(invite).toHaveBeenCalledTimes(1);
  s = await act(s,ben,'recording',{rosterChecked:true});
  s = await act(s,mike,'withdraw');
  expect(pause).toHaveBeenCalledOnce();
  expect(s.capture).toBe('stop_required');
  await send(s,ben,'recording',{rosterChecked:true}).expect(409);
  s = await act(s,ben,'stopped');
  expect(s).toMatchObject({capture:'stopped',recap:'none',live:true});
  await send(s,ben,'invite',{rosterChecked:true}).expect(409);
  expect(await act(s,ben,'end')).toMatchObject({call:'ended',capture:'stopped',recap:'none'});
});

it('requires fresh consent when the recording policy changes and never uses a fallback automatically',async()=>{
  const {ben,act,ready,start,send,invite} = await setup();
  vi.stubEnv('CONNECT_AUDIO_VERIFIED','true'); resetEnvCache();
  const s = await ready(await start({scope:'audio'}));
  vi.stubEnv('CONNECT_AUDIO_VERIFIED','false'); resetEnvCache();
  await send(s,ben,'invite',{rosterChecked:true}).expect(409);
  await act(s,ben,'end');
  const alternate = await ready(await start({requestId:randomUUID(),scope:'camera',method:'zoom_computer'}));
  await send(alternate,ben,'invite',{rosterChecked:true}).expect(409);
  vi.stubEnv('CONNECT_RETENTION_DAYS','15'); resetEnvCache();
  await send(alternate,ben,'recording',{rosterChecked:true}).expect(409);
  expect(invite).not.toHaveBeenCalled();
});

it('rejects a roster change during preflight and never sends a delayed invitation',async()=>{
  let interrupt:()=>Promise<void>;
  let sent = false;
  const {ben,mike,base,act,ready,start} = await setup({
    invite:async(_owner,_url,preflight)=>{
      await interrupt();
      await preflight!();
      sent=true;
      return 'requested';
    },
  });
  const s = await ready(await start());
  interrupt = async()=>{
    const current = (await mike.get(base+'/'+s.id)).body;
    await act(current,mike,'unexpected_guest');
  };
  const result = await act(s,ben,'invite',{rosterChecked:true});
  expect(sent).toBe(false);
  expect(result.capture).toBe('stop_required');
  expect(result.allAgreed).toBe(false);
});

it('does not retry uncertain creates or invitations, and requires confirmation after an unverified end',async()=>{
  const create = vi.fn(async()=>{ throw new ConnectProviderError('No receipt.',true); });
  const invite = vi.fn(async()=>{ throw new ConnectProviderError('No receipt.',true); });
  const {ben,base,body,start,act,send,ready} = await setup({
    create,invite,reconcile:async()=>({roomId:'81234567891',joinUrl:invitation,occurrenceId:null}),
    end:async()=>{throw new Error('unavailable');},
  });
  const pending = await start();
  expect(pending.call).toBe('uncertain');
  await start();
  await ben.post(base).send({...body,requestId:randomUUID()}).expect(409);
  expect(create).toHaveBeenCalledOnce();
  let s = await ready(await act(pending,ben,'reconcile'));
  s = await act(s,ben,'invite',{rosterChecked:true});
  expect(s.capture).toBe('unknown');
  s = await act(s,ben,'check');
  await send(s,ben,'invite',{rosterChecked:true}).expect(409);
  expect(invite).toHaveBeenCalledOnce();
  s = await act(s,ben,'end');
  expect(s.call).toBe('ending');
  expect((await act(s,ben,'confirm_end')).call).toBe('ended');
});

it('respects disabled, removed employee and missing credential states while keeping shutdown and history available',async()=>{
  const {ben,mike,mikeUser,base,act,start,send,ready,body,cancel} = await setup();
  const first = await start({scope:'off'});
  expect((await act(first,ben,'cancel')).call).toBe('cancelled');
  expect(cancel).toHaveBeenCalledOnce();
  const s = await ready(await start({requestId:randomUUID()}));
  await db.update(users).set({isActive:false}).where(eq(users.id,mikeUser.id));
  expect([401,403,404]).toContain((await mike.get(base+'/'+s.id)).status);
  await send(s,ben,'invite',{rosterChecked:true}).expect(409);
  vi.stubEnv('CONNECT_ENABLED','false'); resetEnvCache();
  await ben.post(base).send({...body,requestId:randomUUID()}).expect(403);
  await send(s,ben,'join').expect(409);
  await send(s,ben,'invite',{rosterChecked:true}).expect(409);
  expect((await ben.get(base)).body.sessions).toHaveLength(2);
  expect((await act(s,ben,'end')).call).toBe('ended');
  vi.stubEnv('CONNECT_ENABLED','true'); vi.stubEnv('CONNECT_TEST_PROVIDERS',undefined); resetEnvCache();
  expect((await ben.get(base)).body.canCreate).toBe(false);
  await ben.post(base).send({...body,requestId:randomUUID()}).expect(409);
  expect(await db.select().from(connectMembers)).toHaveLength(4);
});
