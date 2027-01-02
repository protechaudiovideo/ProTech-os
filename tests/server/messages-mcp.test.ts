import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { expect, it } from 'vitest';
import { apiTokens, auditLog, users } from '@shared/schema';
import { loadPrincipal } from '../../server/access/permissions';
import { visibleTools } from '../../server/platform/mcp';
import { roomAction } from '../../server/messages/rooms';
import { app, createUser, db, loggedIn, resetDb, roleId } from './helpers';

const rpc = (token: string, method: string, params = {}) => request(app).post('/mcp')
  .set('Authorization', 'Bearer ' + token).set('Accept', 'application/json, text/event-stream')
  .send({ jsonrpc: '2.0', id: 1, method, params });
const list = async (token: string) => (await rpc(token, 'tools/list').expect(200)).body.result.tools
  .map((t: { name: string }) => t.name).sort();
const call = async (token: string, name: string, args = {}) => {
  const { body } = await rpc(token, 'tools/call', { name, arguments: args }).expect(200);
  expect(body.error).toBeUndefined();
  expect(body.result.isError, body.result.content[0].text).toBeFalsy();
  return JSON.parse(body.result.content[0].text);
};
const denied = async (token: string, name: string, args = {}) => {
  const { body } = await rpc(token, 'tools/call', { name, arguments: args });
  expect(body.result?.isError || !!body.error, name).toBe(true);
  expect(JSON.stringify(body)).not.toMatch(/PRIVATE|core\.chat|Failed query/i);
};

async function fixture() {
  await resetDb();
  const owner = await createUser({ role:'admin', email:'owner@messages.test' });
  const staff = await createUser({ role:'technician', email:'field@messages.test' });
  const admin = await loggedIn(owner.email);
  const issue = (scopes: string[], userId = owner.id) => admin.post('/api/admin/tokens')
    .send({ name:'Messages test', userId, scopes });
  const p = (await loadPrincipal(db, owner.id))!;
  const {id:roomId} = await roomAction(db, p, {
    action:'create', kind:'channel', private:false, members:[], name:'Public shop',
  });
  const { token:read } = (await issue(['messages:read']).expect(201)).body;
  const { token:write, id } = (await issue(['messages:write']).expect(201)).body;
  return { owner, staff, p, admin, issue, read, write, id, roomId };
}

it('requires a dedicated self-issued Messages scope, including for an admin, and rechecks the live role', async () => {
  const { owner, staff, p, admin, issue, read, write, id } = await fixture();
  const readers = ['messages_draft','messages_list','messages_read','messages_search'];
  expect(await list(read)).toEqual(readers);
  expect(await list(write)).toEqual([...readers, 'messages_send']);
  expect((await admin.get('/api/admin/tokens')).body.availableScopes)
    .toEqual(expect.arrayContaining(['messages:read', 'messages:write']));
  await issue(['messages:read'], staff.id).expect(400);
  await issue(['messages:read','messages:write']).expect(400);
  await issue(['messages:write','core:read']).expect(400);
  for (const scopes of [['*'], ['*:write'], ['core:read'], ['feedback:write'], ['messages:read', '*']]) {
    expect(visibleTools({...p, via:'token', scopes}).filter(t => t.module === 'messages')).toEqual([]);
  }
  expect(visibleTools(p).filter(t => t.module === 'messages')).toEqual([]);
  for (const route of ['/api/agent/tools', '/api/auth/me', '/api/messages', '/api/admin/tokens']) {
    await request(app).get(route).set('Authorization', 'Bearer '+write).expect(403);
  }
  await denied(read, 'messages_send');
  await db.update(apiTokens).set({scopes:['messages:write','*']}).where(eq(apiTokens.id,id));
  await rpc(write,'tools/list').expect(403);
  await db.update(users).set({roleId:await roleId('technician')}).where(eq(users.id,owner.id));
  expect(await list(read)).toEqual([]);
});

it('keeps private text, project rooms, files, and personal state out of discovery, search, reads and drafts', async () => {
  const { staff, p, read, write, roomId } = await fixture();
  for (const kind of ['channel','project','direct'] as const) {
    const { id } = await roomAction(db,p,{action:'create', kind, name:'PRIVATE', members:[staff.id], private:true});
    await db.execute(sql`insert into core.chat_posts(room_id,author_id,body,request_id)
      values (${id},${p.userId},'PRIVATE marker',${randomUUID()})`);
    await denied(read,'messages_read',{ roomId:id });
    await denied(write,'messages_draft',{ roomId:id, text:'Should not post' });
    await denied(write,'messages_search',{ roomId:id, q:'marker' });
  }
  const [{id}] = (await db.execute(sql`insert into core.chat_posts(room_id,author_id,body,request_id)
    values (${roomId},${staff.id},'Public marker',${randomUUID()}) returning id`)).rows;
  await db.execute(sql`insert into core.chat_files(room_id,owner_id,name,type,size,key,ready,post_id)
    values (${roomId},${staff.id},'PRIVATE attachment','image/jpeg',42,'PRIVATE KEY',true,${id})`);
  const channels = (await call(write,'messages_list')).channels;
  expect(channels).toEqual([expect.objectContaining({id:roomId,name:'Public Shop'})]);
  const matches = await call(read,'messages_search',{q:'marker'});
  expect(matches.messages).toEqual([expect.objectContaining({id, text:'Public marker'})]);
  const timeline = await call(write,'messages_read',{roomId, around:id});
  expect(timeline.messages).toEqual(matches.messages);
  expect(JSON.stringify([channels, timeline])).not.toMatch(/PRIVATE|members|readBy|saved|files|reactions|mentions|preview/);
  expect((await db.execute(sql`select * from core.chat_prefs`)).rows).toHaveLength(0);
  expect((await db.execute(sql`select * from core.chat_members where room_id=${roomId}`)).rows).toHaveLength(0);
});

it('lists active titles by default and provides archived history only on request in the directory', async () => {
  const { p, roomId, write } = await fixture();
  await roomAction(db,p,{action:'manage',roomId,archived:true});
  expect((await call(write,'messages_list')).channels).toEqual([]);
  expect((await call(write,'messages_list',{includeArchived:true})).channels).toEqual([
    expect.objectContaining({id:roomId, name:'Public Shop', archived:true, canPost:false}),
  ]);
  await denied(write,'messages_list',{includeArchived:'yes'});
});

it('previews without writing, checks exact approval, and makes identical retries safe with a content-free audit', async () => {
  const { read, write, issue, p, roomId } = await fixture();
  const draft = {roomId, text:'Arrange the pickup'};
  const preview = (token:string) => call(token,'messages_draft',draft);
  const sent = async () => (await db.execute(sql`select id, body from core.chat_posts`)).rows;
  expect(await preview(read)).toMatchObject({sent:false, sendInput:null});
  const {sendInput} = await preview(write);
  const confirmed = {...sendInput, confirmSend:true};
  await denied(write,'messages_send',sendInput);
  await denied(write,'messages_send',{...confirmed, text:'Unexpected'});
  await denied(write,'messages_send',{...confirmed, requestId:randomUUID()});
  await denied(write,'messages_send',{...confirmed, everyone:true});
  await denied(write,'messages_draft',{roomId, text:'@everyone'});
  const second = (await issue(['messages:write']).expect(201)).body.token;
  await denied(second,'messages_send',confirmed);
  await roomAction(db,p,{action:'manage',roomId,name:'New room name'});
  await denied(write,'messages_send',confirmed);
  expect(await sent()).toHaveLength(0);
  const updated = await preview(write);
  expect(updated.channel.name).toBe('New Room Name');
  const approved = {...updated.sendInput, confirmSend:true};
  const saved = await call(write,'messages_send',approved);
  expect(await call(write,'messages_send',approved)).toEqual(saved);
  expect(await sent()).toEqual([{id:saved.id, body:draft.text}]);
  const history = await db.select().from(auditLog).where(eq(auditLog.action,'tool.messages_send'));
  expect(history[0]).toMatchObject({actorKind:'bot', after:{roomId, requestId:approved.requestId, resultId:saved.id}});
  expect(JSON.stringify(history)).not.toContain(draft.text);
  await roomAction(db,p,{action:'manage',roomId,announcement:true});
  expect(await preview(write)).toMatchObject({sent:false, sendInput:null});
});
