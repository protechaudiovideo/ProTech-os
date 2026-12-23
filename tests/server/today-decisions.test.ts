import { randomUUID } from 'node:crypto';
import { sql, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiTokens, auditLog, customers, timelineEvents } from '@shared/schema';
import { conversationPrompt, dayAfter, nextConversation } from '@shared/today-decisions';
import { easternDate } from '@shared/today';
import { sha256 } from '../../server/lib/crypto';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);
afterEach(()=>vi.unstubAllEnvs());

async function token(userId:string, scopes: string[]) {
  const secret = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  await db.insert(apiTokens).values({ name: 'Fixture', tokenHash: sha256(secret), tokenPrefix: secret.slice(0, 12), userId, scopes });
  return 'Bearer ' + secret;
}
const call = (auth: string, name: string, args: object) => request(app).post('/api/agent/tools/' + name).set('Authorization', auth).send(args);
const path = '/api/today/conversations';
const quote = { quoteId: 'q_one', revision:'1', version:0 };

async function presentation() {
  const owner = await createUser({email:'owner@example.org',role:'admin'});
  const [customer] = await db.insert(customers).values({displayName:'Example'}).returning();
  const d = new Date().toISOString();
  await db.execute(sql`insert into proposals.tenants(id,name,company,created_at,updated_at) values('protech','Example','{}',${d},${d})`);
  await db.execute(sql`insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at,customer_id)
    values('c1','protech','Cedar Hill',1,${d},${d},${customer!.id})`);
  await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
    values('o1','protech','c1','Cedar Hill theater','proposal',1,${d},${d})`);
  await db.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
    values('q_one','protech','o1','p1',1,'presented','2035-12-01','{}',1,${d},${d})`);
  return {owner, customerId:customer!.id, user:await loggedIn(owner.email)};
}

it('holds follow-up drafts for owner review, honors a reply and makes the day-seven decision on day seven', async()=>{
  const {user,customerId} = await presentation();
  const today=easternDate();
  const missed = (await user.post(path).send({...quote,action:'missed'}).expect(200)).body;
  expect(missed).toMatchObject({version:1,silentSince:today,nextOn:dayAfter(today,2)});
  const [row]=(await user.get(path).expect(200)).body;
  expect(conversationPrompt(row,today)).toBeNull();
  expect(conversationPrompt(row,dayAfter(today,2))?.draft).toContain('missed');
  expect(nextConversation('contacted',dayAfter(today,6),undefined,today).nextOn).toBe(dayAfter(today,7));
  expect(conversationPrompt(row,dayAfter(today,7))?.label).toBe('Decide whether to close');
  await db.insert(timelineEvents).values({customerId,kind:'text',occurredAt:new Date(Date.now()+1000),title:'Private message'});
  const [contact]=(await user.get(path).expect(200)).body;
  expect(contact.newActivity).toBe(true);
  expect(JSON.stringify(contact)).not.toContain('Private message');
  expect(conversationPrompt(contact,dayAfter(today,2))?.draft).toBeUndefined();
  await user.post(path).send({...quote,version:1,action:'contacted'}).expect(409);
  await user.post(path).send({...quote,version:1,action:'replied'}).expect(200);
  const [closed]=(await user.get(path).expect(200)).body;
  expect(conversationPrompt(closed,dayAfter(today,10))).toBeNull();
  expect((await db.execute(sql`select id from core.client_sends`)).rows).toEqual([]);
});

it('serializes a session and a bot decision on the exact revision, invalidates stale conversations and ignores prior imports', async()=>{
  const {owner,user}=await presentation();
  const bot=await token(owner.id,['crm:write','proposals:write','core:read']);
  const args={...quote,action:'booked',date:dayAfter(easternDate(),3)};
  const recorded=await Promise.all([user.post(path).send(args),call(bot,'proposals_record_conversation',args)]);
  expect(recorded.map(r=>r.status).sort()).toEqual([200,409]);
  expect((await db.select().from(auditLog).where(eq(auditLog.action,'sales.conversation')))).toHaveLength(1);
  const read=await call(bot,'proposals_conversations',{}).expect(200);
  expect(read.body.result).toMatchObject([{...quote,action:'booked',version:1,nextOn:args.date,prompt:null}]);
  await call(bot,'proposals_record_conversation',{...quote,version:1,action:'stop'}).expect(400);
  await db.execute(sql`update proposals.quotes set rev=2`);
  await user.post(path).send({...args,version:1}).expect(409);
  expect((await user.get(path)).body).toMatchObject([{version:0,revision:'2',action:null}]);
  await user.post(path).send({...quote,revision:'2',action:'stop'}).expect(200);
  await db.execute(sql`update proposals.quotes set source='dtools'`);
  expect((await user.get(path)).body).toEqual([]);
  await db.execute(sql`update proposals.quotes set source='native',status='accepted'`);
  expect((await user.get(path)).body).toEqual([]);
});

it('requires both scopes and the actual owner on direct, Today and tool calls', async()=>{
  const {owner}=await presentation();
  const narrow=await token(owner.id,['proposals:write','core:read']);
  await call(narrow,'core_today',{cards:['proposal-calls']}).expect(403);
  await call(narrow,'proposals_conversations',{}).expect(403);
  await request(app).get(path).set('Authorization',narrow).expect(403);
  const second=await createUser({email:'second@example.org',role:'admin'});
  const agent=await token(second.id,['proposals:write','crm:write','core:read']);
  await call(agent,'proposals_conversations',{}).expect(403);
  vi.stubEnv('PROTECH_OWNER_USER_ID',owner.id);
  await call(agent,'proposals_record_conversation',{...quote,action:'reviewed'}).expect(403);
  expect(JSON.stringify((await call(agent,'core_today',{cards:['proposal-calls']})).body)).not.toContain('Cedar Hill');
  const ownerBot=await token(owner.id,['proposals:read','crm:read','core:read']);
  expect((await call(ownerBot,'core_today',{cards:['proposal-calls']}).expect(200)).body.result.cards[0].count).toBe(1);
  await call(ownerBot,'proposals_record_conversation',{...quote,action:'reviewed'}).expect(403);
});

it('allows only the PM to attest to an example and never treats an example as an approved procedure',async()=>{
  const pm=await createUser({email:'pm@example.org',role:'project_manager'});
  const tech=await createUser({email:'tech@example.org',role:'technician'});
  const manager=await loggedIn(pm.email);
  const p='/api/today/quality';
  const start={topic:'rack',version:0,example:'Port labels',checkFor:'Read both ends',rework:'Label is missing'};
  const first=(await manager.get(p).expect(200)).body;
  expect(first).toMatchObject({entries:[],next:'rack',published:false});
  await manager.post(p).send({...start,approved:true}).expect(400);
  await manager.post(p).send(start).expect(200);
  await manager.post(p).send(start).expect(409);
  const bot=await token(pm.id,['projects:write','core:read']);
  const thirdParty=await token(tech.id,['projects:read','core:read']);
  await request(app).post(p).set('Authorization',bot).send({...start,version:1}).expect(403);
  await call(thirdParty,'projects_quality_examples',{}).expect(403);
  await call(thirdParty,'core_today',{cards:['quality-examples']}).expect(403);
  const response=await call(bot,'projects_quality_examples',{}).expect(200);
  expect(response.body.result).toMatchObject({next:null,published:false,entries:[{...start,version:1}]});
  expect(JSON.stringify((await db.select().from(auditLog).where(eq(auditLog.action,'quality.example_saved'))))).not.toContain(start.example);
});
