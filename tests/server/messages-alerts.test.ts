import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { notificationPreferences, notifications, pushSubscriptions, users } from '@shared/schema';
import { dismissMessageAlerts } from '../../client/src/messages/dismiss';
import { loadPrincipal } from '../../server/access/permissions';
import { postAction } from '../../server/messages/posts';
import { resetEnvCache } from '../../server/env';
import { alertPost, alertReaction, quietHours, readReactionAlerts } from '../../server/messages/alerts';
import { setPushSender } from '../../server/platform/notifications';
import { createUser, db, loggedIn, resetDb } from './helpers';

const sent: {endpoint: string; payload: string}[] = [];
beforeEach(() => {
  vi.stubEnv('VAPID_PUBLIC_KEY', 'fake-public');
  vi.stubEnv('VAPID_PRIVATE_KEY', 'fake-private');
  resetEnvCache();
  sent.length = 0;
  setPushSender(async ({endpoint}, payload) => {
    sent.push({endpoint, payload});
    return {};
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetEnvCache(); });

async function fixture() {
  await resetDb();
  const sam = await createUser({role:'technician',email:'sam@chat.test'});
  const abe = await createUser({role:'technician',email:'abe@chat.test'});
  const admin = await createUser({role:'admin',email:'admin@chat.test'});
  await db.insert(pushSubscriptions).values([sam, abe, admin].map(u => ({
    userId: u.id, endpoint: 'https://push.example/' + u.name, auth: 'fake', p256dh: 'fake',
  })));
  const room = (await db.execute<{id:string}>(sql`
    insert into core.chat_rooms(kind, name, private, direct_key)
      values ('direct','Secret project',true,'test') returning id`)).rows[0].id;
  await db.execute(sql`insert into core.chat_members(room_id,user_id) values (${room},${sam.id}),(${room},${abe.id})`);
  const post = (await db.execute<{id:string;seq:number}>(sql`
    insert into core.chat_posts(room_id,author_id,body,request_id) values (${room},${sam.id},'Sensitive text','one')
      returning id,seq::float8`)).rows[0];
  return {sam, abe, admin, room, post};
}

it('delivers only to an entitled recipient with a generic lock-screen payload and no duplicate inbox entry', async () => {
  const { room, post, abe } = await fixture();
  await alertPost(db,post.id);
  expect(sent).toHaveLength(1);
  expect(sent[0].endpoint).toEqual('https://push.example/abe');
  expect(JSON.parse(sent[0].payload)).toEqual({
    id:`message:${room}:${post.seq}`, title:'ProTech OS', body:'You have a new message.',
    url:`/messages?room=${room}&post=${post.id}`,
  });
  expect(await db.select().from(notifications)).toHaveLength(0);
  await db.execute(sql`delete from core.chat_members where user_id=${abe.id}`);
  await alertPost(db,post.id);
  expect(sent).toHaveLength(1);
});

it('suppresses muted, active, opted-out, read and suspended recipients and expires old presence', async () => {
  const { room, post, abe } = await fixture();
  await db.execute(sql`update core.chat_members set notify='mute'`);
  await alertPost(db,post.id);
  await db.execute(sql`update core.chat_members set notify='default'`);
  await db.execute(sql`insert into core.chat_prefs(user_id,active_room,seen_at)
    values (${abe.id},${room},now())`);
  await alertPost(db,post.id);
  await db.execute(sql`update core.chat_prefs set prefs='{"notifyDM":false}',seen_at=now()-interval '2 minutes'`);
  await alertPost(db,post.id);
  expect(sent).toHaveLength(0);
  await db.execute(sql`update core.chat_prefs set prefs='{}'`);
  await alertPost(db,post.id);
  expect(sent).toHaveLength(1);
  await db.execute(sql`update core.chat_members set last_read=${post.seq}`);
  await alertPost(db,post.id);
  await db.execute(sql`update core.chat_members set last_read=0`);
  await db.insert(notificationPreferences).values({userId:abe.id,category:'other',push:false});
  await alertPost(db,post.id);
  await db.delete(notificationPreferences);
  await db.update(users).set({isActive:false}).where(eq(users.id,abe.id));
  await alertPost(db,post.id);
  expect(sent).toHaveLength(1);
});

it('sends channel alerts only for followed conversations, mentions, announcements and participating threads', async () => {
  const { abe, admin, room, post } = await fixture();
  await db.execute(sql`update core.chat_rooms set kind='channel', private=false, direct_key=null`);
  await alertPost(db,post.id);
  expect(sent).toHaveLength(0);
  await db.execute(sql`update core.chat_posts set mentions=array[${admin.id}::uuid]`);
  await alertPost(db,post.id);
  expect(sent.map(s=>s.endpoint)).toEqual(['https://push.example/admin']);
  await db.execute(sql`update core.chat_members set notify='all' where user_id=${abe.id}`);
  await db.execute(sql`insert into core.chat_prefs(user_id,prefs) values (${admin.id},'{"notifyMentions":false}')`);
  await alertPost(db,post.id);
  expect(sent.slice(1).map(s=>s.endpoint)).toEqual(['https://push.example/abe']);
  await db.execute(sql`update core.chat_rooms set announcement=true`);
  await alertPost(db,post.id);
  expect(sent).toHaveLength(4);
  await db.execute(sql`update core.chat_rooms set announcement=false`);
  const reply = (await db.execute<{id:string}>(sql`
    insert into core.chat_posts(room_id,author_id,parent_id,request_id)
      values (${room},${abe.id},${post.id},'reply') returning id`)).rows[0];
  await alertPost(db,reply.id);
  expect(sent.slice(4).map(s=>s.endpoint)).toEqual(['https://push.example/sam']);
  await db.execute(sql`update core.chat_posts set deleted=true`);
  await alertPost(db,reply.id);
  expect(sent).toHaveLength(5);
});

it('keeps opt-in reaction notifications local and hides them after removal', async () => {
  const { sam, abe, room, post } = await fixture();
  await db.execute(sql`insert into core.chat_reactions(post_id,user_id,emoji) values (${post.id},${abe.id},'👍')`);
  await alertReaction(db,post.id,abe.id);
  expect(await db.select().from(notifications)).toHaveLength(0);
  await db.execute(sql`insert into core.chat_prefs(user_id,prefs) values (${sam.id},'{"notifyReactions":true}')`);
  await alertReaction(db,post.id,abe.id);
  const agent = await loggedIn(sam.email);
  const feed = async () => (await agent.get('/api/notifications').expect(200)).body;
  expect(await feed()).toMatchObject({unread:1,items:[{module:'messages',kind:'reaction'}]});
  expect(sent).toHaveLength(0);
  await readReactionAlerts(db,sam.id,room,post.seq);
  expect(await feed()).toMatchObject({unread:0});
  await db.execute(sql`delete from core.chat_members where user_id=${sam.id}`);
  expect(await feed()).toMatchObject({unread:0,items:[]});
});

it('uses Eastern time for daylight and winter hours across midnight, ending exactly on time', () => {
  const prefs = {quietStart:'22:00',quietEnd:'07:00'};
  expect(quietHours(prefs,new Date('2026-02-20T03:00:00Z'))).toBe(true);
  expect(quietHours(prefs,new Date('2026-02-20T02:59:00Z'))).toBe(false);
  expect(quietHours(prefs,new Date('2026-07-20T04:00:00Z'))).toBe(true);
  expect(quietHours(prefs,new Date('2026-07-20T11:00:00Z'))).toBe(false);
  expect(quietHours({quietStart:'12:00',quietEnd:'13:00'},new Date('2026-07-20T16:30:00Z'))).toBe(true);
});

it('dismisses only this room’s phone notifications through the confirmed read position', async () => {
  const items = ['message:a:8','message:a:10','message:b:2','other'].map(tag => ({tag,close:vi.fn()}));
  vi.stubGlobal('navigator',{serviceWorker:{getRegistration:async()=>({getNotifications:async()=>items})}});
  await dismissMessageAlerts('a',8);
  expect(items.map(item=>item.close.mock.calls.length)).toEqual([1,0,0,0]);
});

it('dispatches once across safe retries and respects the deployment push switch', async () => {
  const { sam, abe, room } = await fixture();
  const p = await loadPrincipal(db,sam.id);
  const input = {roomId:room, requestId:'client-retry-1', text:'New message'};
  const result = await postAction(db,p!,{action:'send',post:input});
  expect(await postAction(db,p!,{action:'send',post:input})).toEqual(result);
  expect(sent).toHaveLength(1);
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('DELIVERY_PUSH_PILOT',abe.id);
  resetEnvCache();
  await postAction(db,p!,{action:'send',post:{...input,requestId:'client-retry-2'}});
  expect(sent).toHaveLength(1);
});
