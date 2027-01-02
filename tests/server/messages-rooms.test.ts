import { sql } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { loadPrincipal, type Principal } from '../../server/access/permissions';
import { chatHome, defaultPrefs, requireRoom, roomAction } from '../../server/messages/rooms';
import { createUser, db, resetDb } from './helpers';

beforeEach(resetDb);

async function staff(name: string, role = 'technician') {
  const user = await createUser({ name, role, email: name + '@example.test' });
  return (await loadPrincipal(db,user.id))!;
}
async function channel(p: Principal, name = 'team') {
  return (await roomAction(db,p,{action:'create',kind:'channel',members:[],name,private:false})).id;
}

it('enforces role, channel ownership and read-only access to archived announcements',async () => {
  const admin = await staff('Admin','admin'), manager = await staff('Manager','project_manager');
  const tech = await staff('Tech'), other = await staff('Other','project_manager');
  await expect(channel(tech)).rejects.toMatchObject({status:403});
  const roomId = await channel(manager);
  await expect(channel(admin,'#TEAM')).rejects.toMatchObject({status:409});
  const membership = await requireRoom(db,tech,roomId);
  expect(membership.members).toHaveLength(4);
  expect(membership.canPost).toBe(true);
  await expect(roomAction(db,other,{action:'manage',roomId,archived:true})).rejects.toMatchObject({status:403});
  await roomAction(db,manager,{action:'manage',roomId,announcement:true});
  expect((await requireRoom(db,tech,roomId)).canPost).toBe(false);
  expect((await requireRoom(db,manager,roomId)).canPost).toBe(true);
  await roomAction(db,admin,{action:'manage',roomId,archived:true});
  expect((await requireRoom(db,admin,roomId)).canPost).toBe(false);
  await expect(requireRoom(db,{...admin,via:'device'},roomId)).rejects.toMatchObject({status:404});
});

it('keeps private rosters and direct conversations private even from admins',async () => {
  const admin = await staff('Admin','admin'), a = await staff('A'), b = await staff('B'), c = await staff('C');
  const dm = (p:Principal, participant:Principal) => roomAction(db,p,{
    action:'create',kind:'direct',name:'spoof',private:false,members:[participant.userId],
  });
  const [one,two] = await Promise.all([dm(a,b),dm(b,a)]);
  expect(one.id).toBe(two.id);
  expect(await requireRoom(db,a,one.id)).toMatchObject({name:'B',private:true});
  expect(await requireRoom(db,b,one.id)).toMatchObject({name:'A',private:true});
  await expect(dm(a,a)).rejects.toMatchObject({status:400});
  const group = await roomAction(db,a,{action:'create',kind:'group',name:'',private:false,members:[b.userId,c.userId]});
  expect(await requireRoom(db,a,group.id)).toMatchObject({name:'B, C',private:true});
  expect((await chatHome(db,admin)).rooms).toEqual([]);
  for (const roomId of [one.id,group.id]) {
    await expect(requireRoom(db,admin,roomId)).rejects.toMatchObject({status:404});
    await expect(roomAction(db,admin,{action:'room',roomId,notify:'all'})).rejects.toMatchObject({status:404});
    await expect(roomAction(db,a,{action:'manage',roomId,members:[admin.userId]})).rejects.toMatchObject({status:403});
  }
  await db.execute(sql`update core.users set is_active=false where id=${b.userId}`);
  await expect(requireRoom(db,b,one.id)).rejects.toMatchObject({status:404});
  expect((await chatHome(db,a)).people.map(u=>u.id)).not.toContain(b.userId);
  expect((await requireRoom(db,a,one.id)).canPost).toBe(false);
  await expect(dm(c,b)).rejects.toMatchObject({status:400});
});

it('cannot rejoin after removal through stale settings and cannot grant wildcard token access',async () => {
  const admin = await staff('Admin','admin'), tech = await staff('Field');
  const {id} = await roomAction(db,admin,{action:'create',kind:'project',name:'Job',private:false,members:[tech.userId]});
  expect((await requireRoom(db,tech,id)).private).toBe(true);
  const general = await channel(admin);
  const bot = {...admin,via:'token' as const,scopes:['messages:read']};
  expect((await chatHome(db,bot)).rooms.map(r=>r.id)).toEqual([general]);
  expect((await requireRoom(db,bot,general)).canPost).toBe(false);
  await expect(requireRoom(db,{...bot,scopes:['*']},general)).rejects.toMatchObject({status:404});
  await expect(roomAction(db,bot,{action:'room',roomId:general,favorite:true})).rejects.toMatchObject({status:403});
  await roomAction(db,admin,{action:'manage',roomId:id,members:[]});
  await expect(roomAction(db,tech,{action:'room',roomId:id,favorite:true})).rejects.toMatchObject({status:404});
  expect((await chatHome(db,tech)).rooms.map(r=>r.id)).toEqual([general]);
});

it('syncs read position without regression and isolates preferences, mentions and presence',async () => {
  const admin = await staff('Admin','admin'), tech = await staff('Field');
  const roomId = await channel(admin);
  await roomAction(db,tech,{action:'prefs',prefs:{...defaultPrefs,quietStart:'22:00',quietEnd:'05:00',receipts:false}});
  await expect(roomAction(db,tech,{action:'prefs',prefs:{...defaultPrefs,quietStart:'25:00'}})).rejects.toMatchObject({status:400});
  await roomAction(db,tech,{action:'room',roomId,favorite:true,notify:'mute'});
  await db.execute(sql`insert into core.chat_posts(room_id,author_id,body,request_id,mentions)
    values (${roomId},${admin.userId},'Hey','one',array[${tech.userId}::uuid]),
      (${roomId},${admin.userId},'News','two','{}')`);
  const home = await chatHome(db,tech,roomId);
  expect(home.rooms[0]).toMatchObject({unread:2,mentions:1,favorite:true,notify:'mute',preview:'Admin: News'});
  expect(home.rooms[0].latest).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
  expect(home.prefs.receipts).toBe(false);
  expect((await chatHome(db,admin)).prefs).toEqual({...defaultPrefs,receipts:false,channelReceipts:false});
  expect((await chatHome(db,admin)).people.find(u=>u.id===tech.userId)?.online).toBe(true);
  for (const seq of [2,1]) await roomAction(db,tech,{action:'read',roomId,seq});
  await expect(roomAction(db,tech,{action:'read',roomId,seq:999})).rejects.toMatchObject({status:400});
  expect(await requireRoom(db,tech,roomId)).toMatchObject({lastRead:2,unread:0,mentions:0,favorite:true,notify:'mute'});
});

it('uses readable team and project titles without changing participant names or acronyms', async () => {
  const manager = await staff('Lead','project_manager'), tech = await staff('eBay');
  const roomId = await channel(manager,'#weekly-meeting');
  expect((await requireRoom(db,tech,roomId)).name).toBe('Weekly Meeting');
  await expect(channel(manager,'WEEKLY MEETING')).rejects.toMatchObject({status:409});
  await expect(channel(manager,'# #')).rejects.toMatchObject({status:400});
  await roomAction(db,manager,{action:'manage',roomId,name:'ProTech HDMI and iPad'});
  expect((await requireRoom(db,tech,roomId)).name).toBe('ProTech HDMI And iPad');
  const project = await roomAction(db,manager,{action:'create',kind:'project',name:'Smith-Jones rack #2',private:true,members:[tech.userId]});
  expect((await requireRoom(db,tech,project.id)).name).toBe('Smith-Jones Rack #2');
  const direct = await roomAction(db,manager,{action:'create',kind:'direct',name:'',private:true,members:[tech.userId]});
  expect((await requireRoom(db,manager,direct.id)).name).toBe('eBay');
});

it('reads older slugs without changing stored history and rejects colliding titles', async () => {
  const admin = await staff('Owner','admin');
  const {rows:[{id}]} = await db.execute<{id:string}>(sql`insert into core.chat_rooms(kind,name) values ('channel','team-news') returning id`);
  expect((await chatHome(db,admin)).rooms[0].name).toBe('Team News');
  await expect(channel(admin,'Team News')).rejects.toMatchObject({status:409});
  const other = await channel(admin,'Quick Notes');
  await expect(roomAction(db,admin,{action:'manage',roomId:other,name:'Team News'})).rejects.toMatchObject({status:409});
  await roomAction(db,admin,{action:'manage',roomId:id,archived:true});
  expect((await db.execute(sql`select name from core.chat_rooms where id=${id}`)).rows[0].name).toBe('team-news');
  await channel(admin,'Team News');
  await expect(roomAction(db,admin,{action:'manage',roomId:id,archived:false})).rejects.toMatchObject({status:409});
});

it('defaults to sharing receipts for staff only and respects each saved choice',async () => {
  const admin = await staff('Admin','admin'), tech = await staff('Field');
  expect((await chatHome(db,admin)).prefs).toMatchObject({receipts:false,channelReceipts:false});
  expect((await chatHome(db,tech)).prefs).toMatchObject({receipts:true,channelReceipts:true});
  // An older account or a promoted employee may have saved both flags already.
  await db.execute(sql`update core.chat_prefs set prefs='{"receipts":true,"channelReceipts":true,"notifyDM":false}'
    where user_id=${admin.userId}`);
  expect((await chatHome(db,admin)).prefs).toMatchObject({receipts:false,channelReceipts:false,notifyDM:false});
  await roomAction(db,admin,{action:'prefs',prefs:{...defaultPrefs,receipts:true,channelReceipts:false}});
  await roomAction(db,tech,{action:'prefs',prefs:{...defaultPrefs,receipts:false,channelReceipts:true}});
  expect((await chatHome(db,admin)).prefs).toMatchObject({receipts:true,channelReceipts:false});
  expect((await chatHome(db,tech)).prefs).toMatchObject({receipts:false,channelReceipts:true});
});
