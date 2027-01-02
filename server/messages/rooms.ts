import { sql } from 'drizzle-orm';
import type { ChatAction, ChatHome, ChatPerson, ChatPrefs, Room } from '@shared/messages';
import { receiptDefaults, receiptSettings, savedPreferences } from '@shared/message-receipts';
import { auditLog } from '@shared/schema';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { readReactionAlerts } from './alerts';

export const defaultPrefs: ChatPrefs = {
  quietStart: null, quietEnd: null, notifyDM: true, notifyMentions: true,
  notifyReplies: true, notifyReactions: false, ...receiptDefaults(false),
};

type RoomAction = Extract<ChatAction, { action: 'create'|'manage'|'room'|'prefs'|'read' }>;
const manager = (p: Principal) => p.via === 'session' && (p.isAdmin || p.roleKey === 'project_manager');

// Keep names, message contents and membership lists out of the shared audit log.
export async function chatAudit(db: Db, p: Principal, action: string, id: string) {
  await db.insert(auditLog).values({
    actorUserId: p.userId, actorLabel: p.via === 'token' ? p.tokenName : p.name,
    actorKind: p.via === 'token' ? 'bot' : 'user',
    module: 'messages', action: 'chat.' + action, entity: 'chat', entityId: id,
  });
}

// Mirror canSignIn. Pending invitations are neither recipients nor visible in the directory.
const active = sql`u.is_active and (u.auth_method is null or u.invite_accepted_at is not null)`;

/** Use with chat_rooms aliased r. Admin status never bypasses membership.
 * A public channel is open by definition. Member rows there only track
 * personal choices and do not need to be inserted when a user joins. */
export function roomAccess(p: Principal) {
  const enabled = sql`exists (select 1 from core.users u where u.id=${p.userId} and ${active})`;
  const publicChannel = sql`(r.kind='channel' and not r.private)`;
  if (p.via === 'token') {
    return p.isAdmin && p.scopes?.length === 1 && ['messages:read','messages:write'].includes(p.scopes[0])
      ? sql`(${enabled} and ${publicChannel})` : sql`false`;
  }
  if (p.via !== 'session') return sql`false`;
  return sql`(${enabled} and (${publicChannel} or exists (
    select 1 from core.chat_members cm where cm.room_id=r.id and cm.user_id=${p.userId}
  )))`;
}

type RoomData = Omit<Room,'canManage'|'canPost'|'latest'> & { owner: string|null; latest: string|null };

async function rooms(db: Db, p: Principal, id?: string): Promise<Room[]> {
  const { rows } = await db.execute<RoomData>(sql`
    with staff as (
      select u.id,u.name from core.users u where ${active}
    )
    select r.id, r.kind, r.private, r.archived, r.announcement, r.created_by as owner,
      case when r.kind='direct' or (r.kind='group' and r.name='')
        then coalesce(roster.others,'Former employee') else r.name end as name,
      roster.members, coalesce(me.favorite,false) as favorite, coalesce(me.notify,'default') as notify,
      coalesce(me.last_read,0)::float8 as "lastRead", counts.unread, counts.mentions,
      recent.created_at as latest, coalesce(recent.preview,'') as preview
    from core.chat_rooms r
    left join core.chat_members me on me.room_id=r.id and me.user_id=${p.userId} and ${p.via === 'session'}
    cross join lateral (
      select array_agg(u.id order by u.name,u.id) as members,
        string_agg(u.name,', ' order by u.name,u.id) filter(where u.id<>${p.userId}) as others
      from staff u where (r.kind='channel' and not r.private)
        or exists(select 1 from core.chat_members m where m.room_id=r.id and m.user_id=u.id)
    ) roster
    cross join lateral (
      select count(*)::int as unread,
        count(*) filter(where post.everyone or ${p.userId}=any(post.mentions))::int as mentions
      from core.chat_posts post
      where post.room_id=r.id and post.seq>coalesce(me.last_read,0)
        and not post.deleted and post.author_id<>${p.userId} and ${p.via === 'session'}
    ) counts
    left join lateral (
      select post.created_at, u.name || ': ' ||
        case when post.deleted then 'Message deleted'
             when post.body='' then 'Attachment' else left(post.body,140) end as preview
      from core.chat_posts post join core.users u on u.id=post.author_id
      -- A one-room range preserves both sort keys for chat_posts_room_seq.
      -- With equality, PostgreSQL can drop the first key and scan the global
      -- timeline backwards for every quiet room.
      where post.room_id between r.id and r.id
      order by post.room_id desc,post.seq desc limit 1
    ) recent on true
    where ${roomAccess(p)}
      ${id === undefined ? sql`` : sql`and r.id=${id}`}
    order by recent.created_at desc nulls last, lower(r.name),r.id`);
  return rows.map(({owner,latest,...room}) => ({
    ...room,
    name: room.kind === 'channel' || room.kind === 'project' ? channelTitle(room.name) : room.name,
    latest:latest ? new Date(latest).toISOString() : null,
    canManage: (room.kind === 'channel' || room.kind === 'project') && manager(p) && (p.isAdmin || p.userId === owner),
    canPost: !room.archived && (!room.announcement || manager(p)) &&
      (room.kind !== 'direct' || room.members.length === 2) &&
      (p.via === 'session' || p.scopes?.includes('messages:write') === true),
  }));
}

export async function requireRoom(db: Db, p: Principal, roomId: string, lock = false): Promise<Room> {
  // Authorize again in a fresh snapshot after waiting for a concurrent
  // membership edit. Otherwise a stale upsert could silently rejoin a room.
  if (lock) {
    const result = await db.execute(sql`select r.id from core.chat_rooms r where r.id=${roomId} and ${roomAccess(p)} for update`);
    if (!result.rowCount) throw notFound('Conversation unavailable.');
  }
  const [room] = await rooms(db,p,roomId);
  if (!room) throw notFound('Conversation unavailable.');
  return room;
}

export async function chatHome(db: Db, p: Principal, activeRoom?: string): Promise<ChatHome> {
  const list = await rooms(db,p);
  if (p.via !== 'session') {
    // An assistant has no presence, personal controls or employee directory.
    if (p.via !== 'token') throw forbidden();
    return { me:p.userId, manager:false, admin:false, people:[], rooms:list, prefs:defaultPrefs };
  }
  const viewing = list.find(room => room.id === activeRoom)?.id ?? null;
  // The client refreshes frequently. Record presence only on room changes
  // and once per 30 seconds, never on every poll.
  const {rows} = await db.execute<ChatPerson & {prefs:Partial<ChatPrefs>|null}>(sql`
    with pulse as (
      insert into core.chat_prefs(user_id,active_room,seen_at)
        select u.id,${viewing}::uuid,now() from core.users u where u.id=${p.userId} and ${active}
      on conflict (user_id) do update set seen_at=now(),active_room=excluded.active_room
        where chat_prefs.active_room is distinct from excluded.active_room
           or chat_prefs.seen_at is null or chat_prefs.seen_at < now()-interval '30 seconds'
    )
    select u.id,u.name,u.id=${p.userId} or coalesce(pref.seen_at>now()-interval '90 seconds',false) as online,
      case when u.id=${p.userId} then pref.prefs end as prefs
    from core.users u left join core.chat_prefs pref on pref.user_id=u.id
    where ${active} order by lower(u.name),u.id`);
  const self = rows.find(row => row.id === p.userId);
  if (!self) throw forbidden();
  return {
    me:p.userId, manager:manager(p), admin:p.isAdmin, rooms:list, prefs:{ ...defaultPrefs, ...receiptSettings(p.isAdmin,self.prefs) },
    people:rows.map(({id,name,online}) => ({id,name,online})),
  };
}

// Keep deliberate casing (ProTech, iPad, HDMI) and hyphenated names. Only
// lowercase slugs use hyphens as spaces. A suffix like "Rack #2" is meaningful.
function channelTitle(raw: string) {
  const value = raw.replace(/^[ #]+/, '').trim();
  const words = /^[\p{Ll}\d]+(?:-[\p{Ll}\d]+)+$/u.test(value) ? value.replaceAll('-', ' ') : value;
  return words.replace(/\S+/gu, word => /\p{Lu}/u.test(word) ? word : word.replace(/^\p{Ll}/u, first => first.toUpperCase()));
}

function roomName(raw: string, group = false) {
  const name = group ? raw.trim().replace(/^#+/,'').trim() : channelTitle(raw);
  if (!name && !group) throw badRequest('Enter a conversation name.');
  if (name.length > 80 || /[\0-\x1F\x7F]/.test(name)) throw badRequest('Use a single line of up to 80 characters.');
  return name;
}

// Older custom rooms can still have a slug in storage. Compare their displayed
// titles too. The unique index handles concurrent inserts of the same name.
async function checkPublicTitle(db: Db, name: string, except?: string) {
  const {rows} = await db.execute<{name:string}>(sql`select name from core.chat_rooms
    where kind='channel' and not private and not archived ${except ? sql`and id<>${except}` : sql``}`);
  if (rows.some(r => channelTitle(r.name).toLowerCase() === name.toLowerCase())) {
    throw conflict('A public channel with this name already exists.');
  }
}

async function participants(db: Db, p: Principal, ids: string[]) {
  const people = [...new Set([p.userId,...ids.map(id => id.toLowerCase())])].sort();
  const eligible = await db.execute(sql`select u.id from core.users u
    where ${active} and u.id=any(${sql.param(people)}::uuid[]) for share`);
  if (eligible.rows.length !== people.length) throw badRequest('Choose active employees.');
  return people;
}

async function replaceMembers(db: Db, roomId: string, ids: string[]) {
  // Preserve prior read positions, favorites and notification choices for retained members.
  await db.execute(sql`delete from core.chat_members where room_id=${roomId}
    and user_id<>all(${sql.param(ids)}::uuid[])`);
  await db.execute(sql`insert into core.chat_members(room_id,user_id)
    select ${roomId}::uuid, unnest(${sql.param(ids)}::uuid[])
    on conflict (room_id,user_id) do nothing`);
}

async function createRoom(db: Db, p: Principal, a: Extract<RoomAction,{action:'create'}>) {
  const {kind} = a;
  if ((kind === 'channel' || kind === 'project') && !manager(p)) throw forbidden();
  if (a.announcement && kind !== 'channel') throw badRequest('Only channels can be announcement channels.');
  const restricted = kind !== 'channel' || a.private;
  const name = kind === 'direct' ? '' : roomName(a.name,kind === 'group');
  if (!restricted) await checkPublicTitle(db,name);
  const members = restricted ? await participants(db,p,a.members) : [];
  if (kind === 'direct' && members.length !== 2) throw badRequest('Choose one employee.');
  if (kind === 'group' && members.length < 3) throw badRequest('Choose at least two other employees.');
  if (restricted && members.length < 2) throw badRequest('Choose at least one other employee.');
  const key = kind === 'direct' ? members.join(':') : null;
  const {rows} = await db.execute<{id:string}>(sql`insert into core.chat_rooms
      (kind,name,private,announcement,created_by,direct_key)
    values (${kind},${name},${restricted},${!!a.announcement},${p.userId},${key})
    on conflict (direct_key) do nothing returning id`);
  if (!rows.length) {
    // Either party may have opened this conversation simultaneously.
    const existing = await db.execute<{id:string}>(sql`select r.id from core.chat_rooms r
      where r.direct_key=${key} and r.kind='direct' and ${roomAccess(p)}`);
    if (!existing.rows[0]) throw notFound();
    return existing.rows[0];
  }
  const {id} = rows[0];
  if (restricted) await replaceMembers(db,id,members);
  await chatAudit(db,p,'create',id);
  return {id};
}

async function manageRoom(db: Db, p: Principal, room: Room, a: Extract<RoomAction,{action:'manage'}>) {
  if (!room.canManage) throw forbidden();
  if (a.announcement && room.kind !== 'channel') throw badRequest('Only channels can be announcement channels.');
  const name = a.name === undefined ? undefined : roomName(a.name);
  if (!room.private && !(a.archived ?? room.archived)) await checkPublicTitle(db,name ?? room.name,room.id);
  if (a.members) {
    if (!room.private) throw badRequest('Public channels include all employees.');
    const ids = await participants(db,p,a.members);
    const {rows} = await db.execute(sql`select 1 from core.chat_rooms r join core.users u on u.id=r.created_by
      where r.id=${room.id} and ${active} and u.id<>all(${sql.param(ids)}::uuid[])`);
    if (rows.length) throw badRequest('Keep the channel creator on the member list.');
    await replaceMembers(db,room.id,ids);
  }
  await db.execute(sql`update core.chat_rooms set
    name=coalesce(${name ?? null},name),
    archived=${a.archived ?? room.archived}, announcement=${a.announcement ?? room.announcement}
    where id=${room.id}`);
  await chatAudit(db,p,'manage',room.id);
}

export async function roomAction(db: Db, p: Principal, a: RoomAction): Promise<{id:string}> {
  if (p.via !== 'session') throw forbidden();
  return db.transaction(async tx => {
    if (a.action === 'create') return createRoom(tx,p,a);
    if (a.action === 'prefs') {
      const {quietStart,quietEnd} = a.prefs;
      const time = /^([01]\d|2[0-3]):[0-5]\d$/;
      if ((quietStart !== null || quietEnd !== null) &&
        (!time.test(quietStart ?? '') || !time.test(quietEnd ?? '') || quietStart === quietEnd)) {
        throw badRequest('Choose a start and end time for quiet hours.');
      }
      await tx.execute(sql`insert into core.chat_prefs(user_id,prefs) values (${p.userId},${JSON.stringify(savedPreferences(p.isAdmin,a.prefs))}::jsonb)
        on conflict (user_id) do update set prefs=excluded.prefs`);
      await chatAudit(tx,p,'prefs',p.userId);
      return {id:p.userId};
    }
    const room = await requireRoom(tx,p,a.roomId,true);
    if (a.action === 'manage') {
      await manageRoom(tx,p,room,a);
    } else if (a.action === 'room') {
      await tx.execute(sql`insert into core.chat_members(room_id,user_id,favorite,notify)
        values (${room.id},${p.userId},${a.favorite ?? room.favorite},${a.notify ?? room.notify})
        on conflict (room_id,user_id) do update set favorite=excluded.favorite, notify=excluded.notify`);
      await chatAudit(tx,p,'settings',room.id);
    } else {
      // Never advance beyond a message the reader could actually open, or
      // move backwards when an older device comes back online.
      const result = await tx.execute(sql`insert into core.chat_members(room_id,user_id,last_read)
        select room_id,${p.userId}::uuid,seq from core.chat_posts where room_id=${room.id} and seq=${a.seq}
        on conflict (room_id,user_id) do update set last_read=greatest(chat_members.last_read,excluded.last_read)
        returning last_read`);
      if (!result.rows.length) throw badRequest('Choose a message in this conversation.');
      await readReactionAlerts(tx,p.userId,room.id,a.seq);
    }
    return {id:room.id};
  }).catch((error:unknown) => {
    const cause = (error instanceof Error ? error.cause ?? error : error) as {code?:string; constraint?:string};
    if (cause?.code === '23505' && cause.constraint === 'chat_public_names') {
      throw conflict('A public channel with this name already exists.');
    }
    throw error;
  });
}
