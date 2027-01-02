import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { ChatAction, Post, PostInput, Room, SearchInput } from '@shared/messages';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { alertPost, alertReaction } from './alerts';
import { chatAudit, requireRoom, roomAccess } from './rooms';

type Action = Exclude<ChatAction, { action: 'create' | 'manage' | 'room' | 'prefs' | 'read' }>;
const missing = () => notFound('Message unavailable.');
const pageSize = 50;

// A calendar day follows the company timezone, including when the clocks change.
function boundary(value: string, end: boolean) {
  if (z.iso.date().safeParse(value).success && !value.startsWith('0000')) {
    return sql`((${value}::date + ${end ? 1 : 0}::int)::timestamp at time zone 'America/New_York')`;
  }
  if (z.iso.datetime({ offset: true }).safeParse(value).success && Number.isFinite(Date.parse(value)) && !value.startsWith('0000')) {
    return sql`${new Date(value).toISOString()}::timestamptz`;
  }
  throw badRequest('Choose a valid search date.');
}

function searchFilter(p: Principal, filter: SearchInput['filter']): SQL {
  const me = p.userId;
  switch (filter) {
    case 'mentions': return sql`m.author_id <> ${me} and (m.everyone or ${me} = any(m.mentions))`;
    case 'saved': return sql`exists(select 1 from core.chat_saved s where s.post_id=m.id and s.user_id=${me})`;
    case 'threads': return sql`m.parent_id is null and exists(
      select 1 from core.chat_posts reply where reply.parent_id=m.id and not reply.deleted
        and (m.author_id=${me} or reply.author_id=${me} or ${me}=any(reply.mentions) or ${me}=any(m.mentions)))`;
    case 'pins': return sql`m.pinned`;
    case 'photos': return sql`exists(select 1 from core.chat_files f where f.post_id=m.id and f.ready and f.type like 'image/%')`;
    case 'files': return sql`exists(select 1 from core.chat_files f where f.post_id=m.id and f.ready)`;
    case 'unread': return sql`not r.archived and m.author_id <> ${me} and m.seq > coalesce((
      select last_read from core.chat_members cm where cm.room_id=m.room_id and cm.user_id=${me}),0)`;
    default: return sql`true`;
  }
}

/** Limit before hydrating attachments and per-person state. Every branch, including
 * deep links, is subject to the same conversation predicate in this DB snapshot. */
export async function searchPosts(db: Db, p: Principal, q: SearchInput): Promise<Post[]> {
  const staff = p.via === 'session';
  if (p.via === 'device' || (!staff && q.filter && q.filter !== 'pins')) throw forbidden();
  const term = q.q?.trim();
  if (term && (term.length > 200 || term.includes('\0'))) throw badRequest('Use up to 200 characters.');
  const listing = !q.roomId || !!(q.filter || term || q.authorId || q.from || q.to);
  if ((q.parentId || q.around) && listing) throw badRequest('Open the conversation to view this message.');
  if (q.after !== undefined && (listing || q.before || q.around)) throw badRequest('Use one conversation cursor.');
  const allowed = sql`${roomAccess(p)} and exists (
    select 1 from core.users viewer where viewer.id=${p.userId} and viewer.is_active
      and (viewer.auth_method is null or viewer.invite_accepted_at is not null))`;
  const conditions: SQL[] = [allowed];
  if (q.roomId) conditions.push(sql`r.id=${q.roomId}`);
  if (listing) conditions.push(sql`not m.deleted`);
  if (q.after !== undefined) conditions.push(sql`m.seq > ${q.after}`);
  if (q.before) conditions.push(sql`m.seq < ${q.before}`);
  if (q.around) conditions.push(sql`m.seq <= (
    select t.seq from core.chat_posts t where t.id=${q.around} and t.room_id=${q.roomId}
      ${q.parentId ? sql`and (t.parent_id=${q.parentId} or t.id=${q.parentId})` : sql``})`);
  if (q.authorId) conditions.push(sql`m.author_id=${q.authorId}`);
  if (term) conditions.push(sql`strpos(lower(m.body),lower(${term}))>0`);
  if (q.from) conditions.push(sql`m.created_at >= ${boundary(q.from, false)}`);
  if (q.to) conditions.push(sql`m.created_at < ${boundary(q.to, true)}`);
  if (q.filter) conditions.push(searchFilter(p, q.filter));
  if (q.parentId) conditions.push(sql`m.parent_id=${q.parentId}`);

  const page = await db.execute<Omit<Post, 'seq'> & { seq: string }>(sql`
    with page as (
      (select m.* from core.chat_posts m join core.chat_rooms r on r.id=m.room_id
        where ${sql.join(conditions, sql` and `)} order by m.seq ${q.after === undefined ? sql`desc` : sql`asc`} limit ${pageSize})
      ${q.parentId ? sql`union all
        select m.* from core.chat_posts m join core.chat_rooms r on r.id=m.room_id
          where m.id=${q.parentId} and m.parent_id is null and r.id=${q.roomId} and ${allowed}` : sql``}
    )
    select m.id,m.seq,m.room_id as "roomId",m.author_id as "authorId",u.name as author,
      m.body as text,m.created_at as "createdAt",m.edited,m.deleted,m.pinned,m.parent_id as "parentId",
      (select count(*)::int from core.chat_posts t where t.parent_id=m.id and not t.deleted) as replies,
      m.everyone,
      ${staff ? sql`m.mentions,
      exists(select 1 from core.chat_saved s where s.post_id=m.id and s.user_id=${p.userId}) as saved,
      coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'name',f.name,'type',f.type,'size',f.size) order by f.created_at,f.id)
        from core.chat_files f where f.room_id=m.room_id and f.post_id=m.id and f.ready and not m.deleted),'[]') as files,
      coalesce((select jsonb_object_agg(rx.emoji,rx.people) from (
        select emoji,array_agg(user_id order by user_id) as people from core.chat_reactions where post_id=m.id group by emoji
      ) rx),'{}') as reactions,
      array(select cm.user_id from core.chat_members cm
        join core.users reader on reader.id=cm.user_id and reader.is_active and (reader.auth_method is null or reader.invite_accepted_at is not null)
        join core.roles reader_role on reader_role.id=reader.role_id
        join core.chat_rooms rc on rc.id=cm.room_id
        left join core.chat_prefs prefs on prefs.user_id=cm.user_id
        where m.author_id=${p.userId} and not m.deleted and cm.room_id=m.room_id
          and cm.last_read>=m.seq and cm.user_id<>m.author_id
          -- Match receiptSettings. Scope the choice to the reader's current role,
          -- even if an existing staff member became an administrator mid-session.
          and case when reader_role.is_admin then
            coalesce((prefs.prefs->> (case when rc.kind='direct' then 'adminReceipts' else 'adminChannelReceipts' end))::boolean,false)
          else
            coalesce((prefs.prefs->> (case when rc.kind='direct' then 'receipts' else 'channelReceipts' end))::boolean,true)
          end
        order by cm.user_id) as "readBy"`
      : sql`'{}'::uuid[] as mentions,false as saved,'[]'::jsonb as files,'{}'::jsonb as reactions,'{}'::uuid[] as "readBy"`}
    from page m join core.users u on u.id=m.author_id order by m.seq desc`);
  const posts = page.rows.map(row => ({
    ...row, seq: Number(row.seq), createdAt: new Date(row.createdAt).toISOString(),
  }));
  return listing ? posts : posts.reverse();
}

async function visibleRoom(db: Db, p: Principal, id: string) {
  const [row] = (await db.execute<{ room_id: string }>(sql`
    select m.room_id from core.chat_posts m join core.chat_rooms r on r.id=m.room_id
    where m.id=${id} and ${roomAccess(p)}`)).rows;
  if (!row) throw missing();
  return row.room_id;
}

function mentionsEveryone(text: string) {
  return /(^|\s)@everyone\b/i.test(text);
}

async function presentMentions(db: Db, room: Room, text: string, ids: string[]) {
  if (!ids.length) return [];
  const { rows } = await db.execute<{ id: string; name: string }>(sql`select id, name from core.users
    where id=any(${sql.param(ids.filter(id => room.members.includes(id)))}::uuid[])`);
  // Use the same trailing boundary as the client. Editing @Ryan into @Ryanne
  // must not accidentally retain a notification for Ryan.
  return rows.filter(({ name }) => {
    const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('@' + literal + '(?![\\p{L}\\p{N}_])', 'u').test(text);
  }).map(row => row.id);
}

async function send(db: Db, p: Principal, input: PostInput, expectedName?: string) {
  const { parentId, forwardId } = input;
  const roomId = input.roomId.toLowerCase();
  const requestId = input.requestId.toLowerCase();
  let body = input.text.trim();
  const files = input.fileIds ?? [];
  const mentions = [...new Set(input.mentions ?? [])].sort();
  const everyone = !!input.everyone;
  if (p.via === 'token' && (!expectedName || files.length || mentions.length || everyone || parentId || forwardId)) throw forbidden();
  const digest = sha256(JSON.stringify([roomId, body, parentId, forwardId, files, mentions, everyone, p.via]));
  if (files.length > 12 || body.length > 8000 || body.includes('\0')) throw badRequest('Use up to 8,000 characters and 12 attachments.');
  if (!body && !files.length && !forwardId) throw badRequest('Write a message or attach a file.');
  if (forwardId && (files.length || mentions.length || everyone)) throw badRequest('Forward one message at a time.');

  // Lock both rooms in deterministic order so concurrent cross-forwards cannot deadlock.
  const source = forwardId ? await visibleRoom(db, p, forwardId) : undefined;
  if (source && source !== roomId && source < roomId) await requireRoom(db, p, source, true);
  const room = await requireRoom(db, p, roomId, true);
  if (source && source !== roomId && source > roomId) await requireRoom(db, p, source, true);
  if (expectedName !== undefined && room.name !== expectedName) throw conflict('The channel changed. Confirm its name again.');

  const [prior] = (await db.execute<{ id: string; request_digest: string }>(sql`
    select id,request_digest from core.chat_posts where author_id=${p.userId} and room_id=${roomId}
      and request_id=${requestId}`)).rows;
  if (prior) {
    if (prior.request_digest !== digest) throw conflict('Use a new request ID for a different message.');
    return { id: prior.id, fresh: false };
  }
  if (!room.canPost) throw forbidden('You cannot post in this conversation.');
  if (!forwardId && (everyone || mentionsEveryone(body)) && !(p.via === 'session' && (p.isAdmin || p.roleKey === 'project_manager'))) {
    throw forbidden('Only managers can notify everyone.');
  }
  if (everyone && !mentionsEveryone(body)) throw badRequest('Add @everyone to the message.');
  if ((await presentMentions(db, room, body, mentions)).length !== mentions.length) {
    throw badRequest('Mention a current participant by name.');
  }
  if (parentId) {
    const root = await db.execute(sql`select 1 from core.chat_posts where id=${parentId}
      and room_id=${roomId} and parent_id is null and not deleted`);
    if (!root.rowCount) throw missing();
  }
  if (forwardId) {
    const [original] = (await db.execute<{ name: string; body: string }>(sql`
      select u.name,m.body from core.chat_posts m join core.users u on u.id=m.author_id
      where m.id=${forwardId} and m.room_id=${source} and not m.deleted`)).rows;
    if (!original) throw missing();
    if (body !== original.body) throw conflict('The message changed. Review it again before forwarding.');
    body = ('Forwarded from ' + original.name + '\n' + original.body).trim();
    if (body.length > 8000) throw badRequest('This message is too long to forward. Copy the relevant part instead.');
  }
  const [saved] = (await db.execute<{ id: string }>(sql`
    insert into core.chat_posts(room_id,author_id,body,parent_id,request_id,request_digest,mentions,everyone,created_at)
    values (${roomId},${p.userId},${body},${parentId ?? null},${requestId},${digest},${sql.param(mentions)}::uuid[],${everyone},clock_timestamp())
    on conflict(author_id,request_id) do nothing returning id`)).rows;
  if (!saved) throw conflict('Use a new request ID for a different message.');
  if (files.length) {
    const linked = await db.execute(sql`update core.chat_files set post_id=${saved.id}
      where id=any(${sql.param(files)}::uuid[]) and room_id=${roomId} and owner_id=${p.userId}
        and ready and post_id is null and created_at >= now() - interval '7 days'`);
    if (linked.rowCount !== files.length) throw conflict('One or more attachments are unavailable. Reattach and retry.');
  }
  if (forwardId) {
    // The recipient gets a separate access-controlled reference. Never share an
    // original URL or grant access to the source conversation.
    await db.execute(sql`insert into core.chat_files(room_id,owner_id,post_id,name,type,size,key,ready)
      select ${roomId},${p.userId},${saved.id},name,type,size,key,true from core.chat_files
      where room_id=${source} and post_id=${forwardId} and ready`);
  }
  await chatAudit(db, p, forwardId ? 'forward' : 'send', saved.id);
  return { id: saved.id, fresh: true };
}

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
function validEmoji(value: string) {
  return value.length <= 32 && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(value)
    && [...graphemes.segment(value)].length === 1;
}

async function mutate(db: Db, p: Principal, input: Exclude<Action, { action: 'send' }>) {
  const { id, action } = input;
  const room = await requireRoom(db, p, await visibleRoom(db, p, id), true);
  const [post] = (await db.execute<{ author_id: string; mentions: string[]; everyone: boolean }>(sql`
    select author_id,mentions,everyone from core.chat_posts where id=${id} and room_id=${room.id} and not deleted`)).rows;
  if (!post) throw missing();
  if (room.archived && action !== 'save') throw forbidden('This conversation is archived.');
  const mine = post.author_id === p.userId;
  let addedReaction = false;
  switch (input.action) {
    case 'edit': {
      if (!mine || !room.canPost) throw forbidden();
      const body = input.text.trim();
      if (!body || body.length > 8000 || body.includes('\0')) throw badRequest('Use 1 to 8,000 characters.');
      if (mentionsEveryone(body) && !(p.isAdmin || p.roleKey === 'project_manager')) throw forbidden();
      // An edit can remove a mention, never retrospectively notify more people.
      const kept = await presentMentions(db, room, body, post.mentions);
      await db.execute(sql`update core.chat_posts set body=${body},edited=true,
        mentions=${sql.param(kept)}::uuid[],everyone=${post.everyone && mentionsEveryone(body)} where id=${id}`);
      break;
    }
    case 'delete':
      if (!mine && !(room.canManage && !room.private && room.kind === 'channel')) throw forbidden();
      await db.execute(sql`update core.chat_posts set deleted=true,body='',pinned=false,mentions='{}',everyone=false
        where id=${id}`);
      await db.execute(sql`delete from core.chat_saved where post_id=${id}`);
      await db.execute(sql`delete from core.chat_reactions where post_id=${id}`);
      break;
    case 'pin':
      if (!room.canPost) throw forbidden();
      await db.execute(sql`update core.chat_posts set pinned=not pinned where id=${id}`);
      break;
    case 'save': {
      const removed = await db.execute(sql`delete from core.chat_saved where post_id=${id} and user_id=${p.userId}`);
      if (!removed.rowCount) await db.execute(sql`insert into core.chat_saved(post_id,user_id) values(${id},${p.userId})`);
      break;
    }
    case 'react': {
      if (!validEmoji(input.emoji)) throw badRequest('Choose a single emoji.');
      const removed = await db.execute(sql`delete from core.chat_reactions where post_id=${id} and user_id=${p.userId} and emoji=${input.emoji}`);
      if (!removed.rowCount) {
        await db.execute(sql`insert into core.chat_reactions(post_id,user_id,emoji) values(${id},${p.userId},${input.emoji})`);
        addedReaction = !mine;
      }
      break;
    }
  }
  await chatAudit(db, p, action, id);
  return { id, addedReaction };
}

export async function postAction(db: Db, p: Principal, a: Action, expectedName?: string): Promise<{ id: string }> {
  if (a.action === 'send') {
    const { id, fresh } = await db.transaction(tx => send(tx, p, a.post, expectedName));
    if (fresh) await alertPost(db, id);
    return { id };
  }
  if (p.via !== 'session') throw forbidden();
  const { id, addedReaction } = await db.transaction(tx => mutate(tx, p, a));
  if (addedReaction) await alertReaction(db, id, p.userId);
  return { id };
}
