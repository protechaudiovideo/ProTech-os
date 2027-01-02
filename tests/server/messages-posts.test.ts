import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import type { PostInput } from '@shared/messages';
import { loadPrincipal, type Principal } from '../../server/access/permissions';
import { postAction, searchPosts } from '../../server/messages/posts';
import { chatHome, defaultPrefs, roomAction } from '../../server/messages/rooms';
import { createUser, db, resetDb } from './helpers';

beforeEach(resetDb);

async function person(name: string, role = 'technician') {
  const user = await createUser({ name, email: name.toLowerCase() + '@example.test', role });
  return (await loadPrincipal(db, user.id))!;
}

async function setup() {
  const owner = await person('Boss', 'admin');
  const sender = await person('Field');
  const reader = await person('Office');
  const { id: roomId } = await roomAction(db, owner, {
    action: 'create', name: 'Installations', kind: 'channel', private: false, members: [],
  });
  const { id: direct } = await roomAction(db, sender, {
    action: 'create', name: '', kind: 'direct', private: true, members: [reader.userId],
  });
  return { owner, sender, reader, roomId, direct };
}

function send(p: Principal, roomId: string, text: string, extra: Partial<PostInput> = {}) {
  return postAction(db, p, { action: 'send', post: { roomId, text, requestId: randomUUID(), ...extra } });
}

it('serializes retries, handles personal state and hides edits and deletions from search and audits', async () => {
  const { owner, sender, reader, roomId } = await setup();
  const requestId = randomUUID();
  const message = 'Check 99%_ @Office';
  const input = { requestId, mentions: [reader.userId] };
  const [a, b] = await Promise.all([send(sender, roomId, message, input), send(sender, roomId, message, input)]);
  expect(a).toEqual(b);
  await expect(send(sender, roomId, 'Different', { requestId })).rejects.toMatchObject({ status: 409 });
  await expect(send(sender, roomId, '@everyone', { everyone: true })).rejects.toMatchObject({ status: 403 });
  await expect(send(sender, roomId, 'Hello', { mentions: [reader.userId] })).rejects.toMatchObject({ status: 400 });
  await expect(send(sender, roomId, '@OfficeX', { mentions: [reader.userId] })).rejects.toMatchObject({ status: 400 });
  expect(await searchPosts(db, reader, { filter: 'mentions' })).toMatchObject([{ id: a.id, text: message }]);
  expect(await searchPosts(db, reader, { q: '99%_' })).toHaveLength(1);
  expect(await searchPosts(db, reader, { q: '% %' })).toHaveLength(0);
  const [{ seq }] = await searchPosts(db, reader, { filter: 'unread' });
  await roomAction(db, reader, { action: 'read', roomId, seq });
  expect(await searchPosts(db, reader, { filter: 'unread' })).toHaveLength(0);
  const emoji = '👍🏻';
  await postAction(db, reader, { action: 'save', id: a.id });
  await postAction(db, reader, { action: 'pin', id: a.id });
  await postAction(db, reader, { action: 'react', emoji, id: a.id });
  await expect(postAction(db, reader, { action: 'react', emoji: 'wrong', id: a.id })).rejects.toMatchObject({ status: 400 });
  expect(await searchPosts(db, sender, { filter: 'saved' })).toHaveLength(0);
  expect(await searchPosts(db, sender, { filter: 'pins' })).toMatchObject([{ id: a.id, readBy: [reader.userId], reactions: { [emoji]: [reader.userId] } }]);
  await roomAction(db, reader, { action: 'prefs', prefs: { ...defaultPrefs, channelReceipts: false } });
  expect(await searchPosts(db, sender, { filter: 'pins' })).toMatchObject([{ readBy: [] }]);
  await postAction(db, reader, { action: 'react', emoji, id: a.id });
  expect(await searchPosts(db, reader, { filter: 'saved' })).toMatchObject([{ id: a.id, readBy: [], reactions: {} }]);
  await expect(postAction(db, reader, { action: 'edit', id: a.id, text: 'invalid' })).rejects.toMatchObject({ status: 403 });
  await postAction(db, sender, { action: 'edit', id: a.id, text: 'Another message' });
  expect(await searchPosts(db, reader, { filter: 'mentions' })).toHaveLength(0);
  expect(await send(sender, roomId, message, input)).toEqual(a);
  expect(await searchPosts(db, reader, { roomId })).toMatchObject([{ text: 'Another message', edited: true }]);
  await postAction(db, owner, { action: 'delete', id: a.id });
  expect(await searchPosts(db, reader, { roomId })).toMatchObject([{ text: '', deleted: true, saved: false, pinned: false }]);
  expect(await searchPosts(db, reader, { q: 'another' })).toHaveLength(0);
  expect(await send(sender, roomId, message, input)).toEqual(a);
  const log = await db.execute(sql`select * from core.audit_log where entity_id=${a.id}`);
  expect(log.rows.length).toBeGreaterThan(0);
  expect(JSON.stringify(log.rows)).not.toContain(message);
});

it('enforces private membership for reads, replies, mentions, deep links, writes and forwarding', async () => {
  const { owner, sender, reader, roomId, direct } = await setup();
  const { id } = await send(sender, direct, 'Private');
  const child = await send(reader, direct, 'Got it', { parentId: id });
  expect(await searchPosts(db, reader, { roomId: direct, parentId: id })).toMatchObject([{ id }, { id: child.id }]);
  expect(await searchPosts(db, reader, { filter: 'threads' })).toMatchObject([{ id }]);
  await expect(send(sender, roomId, 'reply', { parentId: id })).rejects.toMatchObject({ status: 404 });
  await expect(send(sender, direct, 'nested', { parentId: child.id })).rejects.toMatchObject({ status: 404 });
  await expect(send(sender, direct, '@Boss', { mentions: [owner.userId] })).rejects.toMatchObject({ status: 400 });
  expect(await searchPosts(db, owner, { q: 'Private' })).toHaveLength(0);
  expect(await searchPosts(db, owner, { roomId: direct, around: id })).toHaveLength(0);
  await expect(postAction(db, owner, { action: 'delete', id })).rejects.toMatchObject({ status: 404 });
  await expect(send(owner, roomId, '', { forwardId: id })).rejects.toMatchObject({ status: 404 });
  await expect(postAction(db, reader, { action: 'delete', id })).rejects.toMatchObject({ status: 403 });
  await expect(send(reader, roomId, 'Old text', { forwardId: id })).rejects.toMatchObject({ status: 409 });
  await send(reader, roomId, 'Private', { forwardId: id });
  expect(await searchPosts(db, owner, { roomId })).toMatchObject([{ text: 'Forwarded from Field\nPrivate', mentions: [] }]);
  await db.execute(sql`delete from core.chat_members where user_id=${sender.userId} and room_id=${direct}`);
  expect(await searchPosts(db, sender, { roomId: direct, parentId: id })).toHaveLength(0);
  await expect(postAction(db, sender, { action: 'save', id })).rejects.toMatchObject({ status: 404 });
});

it('pages the first unread, deep links, history, and inclusive calendar dates without crossing rooms', async () => {
  const { sender, reader, roomId, direct } = await setup();
  await db.execute(sql`insert into core.chat_posts(room_id,author_id,request_id,body,created_at)
    select ${roomId},${sender.userId},i::text,'Post '||i,
    '2027-01-02 04:59:00+00'::timestamptz + (i-1) * interval '1 minute'
    from generate_series(1,105) i`);
  const first = await searchPosts(db, reader, { roomId, after: 0 });
  expect(first).toHaveLength(50);
  expect(first[0].text).toBe('Post 1');
  const next = await searchPosts(db, reader, { roomId, after: first[49].seq });
  expect(next[0].text).toBe('Post 51');
  const prior = await searchPosts(db, reader, { roomId, before: next[0].seq });
  expect(prior.map(post => post.id)).toEqual(first.map(post => post.id));
  expect((await searchPosts(db, reader, { roomId, around: next[25].id })).at(-1)?.text).toBe('Post 76');
  expect(await searchPosts(db, reader, { roomId: direct, around: next[25].id })).toHaveLength(0);
  expect(await searchPosts(db, reader, { from: '2027-01-01', to: '2027-01-01' })).toMatchObject([{ text: 'Post 1' }]);
  expect(await searchPosts(db, reader, { from: '2027-01-02', authorId: reader.userId })).toHaveLength(0);
  const latest = await searchPosts(db, reader, { q: 'post', from: '2027-01-02', authorId: sender.userId });
  expect(latest[0].text).toBe('Post 105');
  await expect(searchPosts(db, reader, { from: '2027-02-30' })).rejects.toMatchObject({ status: 400 });
});

it('atomically claims only fresh ready uploads belonging to this room and sender, with separate forward IDs', async () => {
  const { sender, reader, owner, roomId, direct } = await setup();
  const fileId = randomUUID();
  await db.execute(sql`insert into core.chat_files(id,room_id,owner_id,name,type,size,key)
    values (${fileId},${direct},${sender.userId},'rack.jpg','image/jpeg',128,'internal/key')`);
  const input = { fileIds: [fileId], requestId: randomUUID() };
  await expect(send(sender, direct, '', input)).rejects.toMatchObject({ status: 409 });
  await db.execute(sql`update core.chat_files set ready=true,created_at=now()-interval '8 days' where id=${fileId}`);
  await expect(send(sender, direct, '', input)).rejects.toMatchObject({ status: 409 });
  await db.execute(sql`update core.chat_files set created_at=now() where id=${fileId}`);
  await expect(send(reader, direct, '', input)).rejects.toMatchObject({ status: 409 });
  await expect(send(sender, roomId, '', input)).rejects.toMatchObject({ status: 409 });
  expect(await searchPosts(db, sender, {})).toHaveLength(0);
  const { id } = await send(sender, direct, '', input);
  expect(await send(sender, direct, '', input)).toEqual({ id });
  await expect(send(sender, direct, '', { fileIds: [fileId] })).rejects.toMatchObject({ status: 409 });
  expect(await searchPosts(db, owner, { filter: 'files' })).toHaveLength(0);
  expect(await searchPosts(db, reader, { filter: 'photos' })).toMatchObject([{ id, files: [{ id: fileId }] }]);
  const copy = await send(reader, roomId, '', { forwardId: id });
  await postAction(db, sender, { action: 'delete', id });
  await expect(send(sender, roomId, '', { forwardId: id })).rejects.toMatchObject({ status: 404 });
  const found = await searchPosts(db, owner, { filter: 'files' });
  expect(found).toMatchObject([{ id: copy.id, files: [{ name: 'rack.jpg' }] }]);
  expect(found[0].files[0].id).not.toBe(fileId);
  expect(JSON.stringify(found)).not.toContain('internal/key');
  expect((await searchPosts(db, reader, { roomId: direct }))[0].files).toEqual([]);
});

it('enforces announcements, archived and revoked access server-side and keeps personal state private', async () => {
  const { owner, sender, reader, roomId } = await setup();
  await roomAction(db, owner, { action: 'manage', roomId, announcement: true });
  await expect(send(sender, roomId, 'Another update')).rejects.toMatchObject({ status: 403 });
  const { id } = await send(owner, roomId, '@everyone Update', { everyone: true });
  expect(await searchPosts(db, reader, { filter: 'mentions' })).toMatchObject([{ id }]);
  await expect(postAction(db, sender, { action: 'pin', id })).rejects.toMatchObject({ status: 403 });
  await roomAction(db, owner, { action: 'manage', roomId, archived: true });
  expect(await searchPosts(db, reader, { filter:'unread' })).toEqual([]);
  expect(await searchPosts(db, reader, { q:'Update' })).toMatchObject([{ id }]);
  await expect(send(owner, roomId, 'New update')).rejects.toMatchObject({ status: 403 });
  await expect(postAction(db, owner, { action: 'delete', id })).rejects.toMatchObject({ status: 403 });
  await postAction(db, reader, { action: 'save', id });
  expect(await searchPosts(db, reader, { filter: 'saved' })).toMatchObject([{ id }]);
  expect(await searchPosts(db, owner, { filter: 'saved' })).toEqual([]);
  await db.execute(sql`update core.users set is_active=false where id=${reader.userId}`);
  expect(await searchPosts(db, reader, { roomId })).toEqual([]);
  await expect(postAction(db, reader, { action: 'save', id })).rejects.toMatchObject({ status: 404 });
  await expect(searchPosts(db, { ...owner, via: 'device' }, { roomId })).rejects.toMatchObject({ status: 403 });
});

it('keeps receipt sharing directional across roles and conversation types', async () => {
  const { owner, sender, reader, roomId } = await setup();
  const { id: direct } = await roomAction(db, owner, {
    action: 'create', kind: 'direct', name: '', members: [reader.userId], private: true,
  });
  for (const id of [roomId, direct]) {
    await send(owner, id, 'For the crew');
    await send(reader, id, 'For the admin');
    const [, { seq }] = await searchPosts(db, reader, { roomId: id });
    for (const who of [reader, owner]) await roomAction(db, who, { action:'read', roomId:id, seq });
    expect(await searchPosts(db, owner, { roomId:id })).toMatchObject([{ readBy:[reader.userId] }, { readBy:[] }]);
    expect(await searchPosts(db, reader, { roomId:id })).toMatchObject([{ readBy:[] }, { readBy:[] }]);
  }
  // Other participants never receive the list, including via search.
  expect(await searchPosts(db, sender, { q:'For the crew' })).toMatchObject([{ readBy:[] }]);

  await roomAction(db, owner, { action:'prefs', prefs:{ ...defaultPrefs, receipts:true, channelReceipts:false } });
  await roomAction(db, reader, { action:'prefs', prefs:{ ...defaultPrefs, receipts:false, channelReceipts:true } });
  expect(await searchPosts(db, reader, { roomId:direct })).toMatchObject([{}, { readBy:[owner.userId] }]);
  expect(await searchPosts(db, reader, { roomId })).toMatchObject([{}, { readBy:[] }]);
  expect(await searchPosts(db, owner, { roomId:direct })).toMatchObject([{ readBy:[] }, {}]);
  expect(await searchPosts(db, owner, { roomId })).toMatchObject([{ readBy:[reader.userId] }, {}]);

  await roomAction(db, owner, { action:'prefs', prefs:{ ...defaultPrefs, receipts:false, channelReceipts:true } });
  expect(await searchPosts(db, reader, { roomId:direct })).toMatchObject([{}, { readBy:[] }]);
  expect(await searchPosts(db, reader, { roomId })).toMatchObject([{}, { readBy:[owner.userId] }]);
});

it('does not treat old staff settings as consent after promotion to admin', async () => {
  const { owner, sender, reader, roomId, direct } = await setup();
  await roomAction(db, reader, { action:'prefs', prefs:{ ...defaultPrefs, notifyDM:false, receipts:true, channelReceipts:true } });
  for (const id of [roomId, direct]) {
    await send(sender, id, 'Camera check');
    const [{ seq }] = await searchPosts(db, reader, { roomId: id });
    await roomAction(db, reader, { action:'read', roomId:id, seq });
  }
  expect(await searchPosts(db, sender, { q:'Camera check' })).toMatchObject([{ readBy:[reader.userId] }, { readBy:[reader.userId] }]);
  await db.execute(sql`update core.users set role_id=${owner.roleId} where id=${reader.userId}`);
  const promoted = (await loadPrincipal(db,reader.userId))!;
  expect((await chatHome(db, promoted)).prefs).toMatchObject({ notifyDM:false, receipts:false, channelReceipts:false });
  expect(await searchPosts(db, sender, { q:'Camera check' })).toMatchObject([{ readBy:[] }, { readBy:[] }]);
});
