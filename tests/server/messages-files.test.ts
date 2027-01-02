import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { agent, createUser, db, loggedIn, resetDb } from './helpers';
import { MAX_MESSAGE_BYTES } from '@shared/message-files';
import { getStorage, MAX_UPLOAD_BYTES, setStorage, type FileStorage } from '../../server/platform/files';

const api = '/api/messages/files';
let roomId: string, ownerId: string, readerId: string;
let owner: ReturnType<typeof agent>, reader: typeof owner, outsideAdmin: typeof owner;
const plan = (size: number, type = 'image/png', name = 'rack.png') => ({ roomId, size, name, type });

beforeEach(async () => {
  await resetDb();
  ownerId = (await createUser({ email: 'owner@files.test', role: 'technician' })).id;
  readerId = (await createUser({ email: 'reader@files.test', role: 'technician' })).id;
  await createUser({ email: 'outsider@files.test', role: 'admin' });
  owner = await loggedIn('owner@files.test');
  reader = await loggedIn('reader@files.test');
  outsideAdmin = await loggedIn('outsider@files.test');
  roomId = (await db.execute<{ id: string }>(sql`
    insert into core.chat_rooms(kind,private) values('group',true) returning id
  `)).rows[0].id;
  await db.execute(sql`insert into core.chat_members(room_id,user_id) values(${roomId},${ownerId}),(${roomId},${readerId})`);
});
afterEach(() => setStorage(undefined));

async function publish(id: string) {
  const post = { roomId, requestId: randomUUID(), text: '', fileIds: [id] };
  const sent = await owner.post('/api/messages/action').send({ action: 'send', post }).expect(200);
  return sent.body.id as string;
}

describe('Private conversation uploads', () => {
  it('guards drafts, previews and originals against other users, even admins, and rechecks membership', async () => {
    const bytes = await sharp({ create: { width: 1200, height: 600, channels: 3, background: 'white' } }).png().toBuffer();
    const input = plan(bytes.length);
    await agent().post(api).send(input).expect(401);
    await outsideAdmin.post(api).send(input).expect(404);
    await owner.post(api).set('X-Message-User',readerId).send(input).expect(409);
    await owner.get(api + '/bad-id').expect(404);
    const { body: { id } } = await owner.post(api).send(input).expect(201);
    const path = api + '/' + id;
    await reader.put(path).type('application/octet-stream').send(bytes).expect(404);
    await owner.put(path).type('application/octet-stream').send(bytes.subarray(0,10)).expect(400);
    await owner.put(path).type('application/octet-stream').send(bytes).expect(200);
    await reader.get(path).expect(404);
    const originalId = await publish(id);
    await owner.delete(path).expect(204); // A late cancellation cannot discard a published file.
    await outsideAdmin.get(path).expect(404);
    await outsideAdmin.get('/api/files/' + id).expect(404);
    const preview = await reader.get(path + '?preview=1').expect(200);
    expect(preview.headers['cache-control']).toContain('no-store');
    expect(await sharp(preview.body).metadata()).toMatchObject({ width: 900, height: 450, format: 'jpeg' });
    const original = await reader.get(path + '?download=1').expect(200);
    expect(original.headers['content-disposition']).toContain('attachment');
    expect(original.body.equals(bytes)).toBe(true);
    const target = (await outsideAdmin.post('/api/messages/action').send({
      action: 'create', kind: 'direct', members: [readerId],
    }).expect(200)).body.id;
    const forward = { action:'send', post:{ roomId:target, requestId:randomUUID(), text:'', forwardId:originalId } };
    await outsideAdmin.post('/api/messages/action').send(forward).expect(404);
    await reader.post('/api/messages/action').send(forward).expect(200);
    const copy = (await outsideAdmin.post('/api/messages/search').send({ roomId:target }).expect(200)).body[0].files[0];
    expect(copy.id).not.toBe(id);
    const copyPath = api + '/' + copy.id;
    await owner.get(copyPath).expect(404);
    await outsideAdmin.get(copyPath + '?preview=1').expect(200);
    await outsideAdmin.get(path + '?preview=1').expect(404);
    await db.execute(sql`delete from core.chat_members where room_id=${roomId} and user_id=${readerId}`);
    await reader.get(path + '?preview=1').expect(404);
    await reader.get(path + '?download=1').expect(404);
    await owner.post('/api/messages/action').send({ action:'delete', id:originalId }).expect(200);
    await outsideAdmin.get(copyPath + '?download=1').expect(200);
    await owner.get(path).expect(404);
    const audit = await db.execute(sql`select * from core.audit_log where module='messages'`);
    expect(audit.rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit.rows)).not.toContain(input.name);
  });

  it('handles mobile audio probes and refuses invalid content, expired drafts and archived conversations', async () => {
    await owner.post(api).send(plan(0)).expect(400);
    await owner.post(api).send(plan(MAX_MESSAGE_BYTES + 1)).expect(400);
    await owner.post(api).send(plan(64,'text/html','test.html')).expect(400);
    const voice = plan(64,'audio/mp4','update.m4a');
    const { body: {id} } = await owner.post(api).send(voice).expect(201);
    await owner.put(api + '/' + id).type('application/octet-stream').send(Buffer.alloc(64)).expect(200);
    await publish(id);
    await reader.get(api + '/' + id).set('Range','bytes=0-1').expect(206).expect('Content-Range','bytes 0-1/64').expect('Content-Length','2');
    await reader.get(api + '/' + id).set('Range','bytes=70-72').expect(416);
    const pending = (await owner.post(api).send(voice).expect(201)).body.id;
    await db.execute(sql`update core.chat_files set created_at=now()-interval '8 days'`);
    await owner.put(api + '/' + pending).type('application/octet-stream').send(Buffer.alloc(64)).expect(404);
    const newer = (await owner.post(api).send(voice).expect(201)).body.id;
    expect((await db.execute(sql`select id from core.chat_files where id=${pending}`)).rowCount).toBe(0);
    await reader.get(api + '/' + id).expect(200);
    await db.execute(sql`update core.chat_rooms set archived=true`);
    await owner.put(api + '/' + newer).type('application/octet-stream').send(Buffer.alloc(64)).expect(403);
    await owner.post(api).send(voice).expect(403);
  });

  it('limits the direct upload grant, checks arrival and size, guards completion, and streams large originals', async () => {
    const local = getStorage();
    const size = MAX_UPLOAD_BYTES + 123;
    const blob: FileStorage = { ...local, kind: 'blob', grantUpload: async (key, options) => {
      expect(key).toMatch(/^messages\//);
      expect(options.maxBytes).toBe(size);
      expect(options.validForMs).toBeLessThanOrEqual(30*60_000);
      return 'private-upload';
    } };
    setStorage(blob);
    const { body } = await owner.post(api).send(plan(size)).expect(201);
    expect(body).toMatchObject({ mode:'direct', clientToken:'private-upload' });
    const path = api + '/' + body.id;
    await owner.post(path + '/complete').expect(400);
    await blob.put(body.pathname,Buffer.alloc(5),'image/png');
    await owner.post(path + '/complete').expect(400);
    await blob.delete(body.pathname);
    const bytes = Buffer.alloc(size, 42);
    await blob.put(body.pathname,bytes,'image/png');
    await reader.post(path + '/complete').expect(404);
    await owner.post(path + '/complete').expect(200);
    await owner.post(path + '/complete').expect(200);
    await publish(body.id);
    const original = await reader.get(path + '?download=1').expect(200);
    expect(original.body.equals(bytes)).toBe(true);
    const discard = (await owner.post(api).send(plan(size)).expect(201)).body;
    await blob.put(discard.pathname,bytes,'image/png');
    await owner.delete(api + '/' + discard.id).expect(204);
    expect(await blob.get(discard.pathname)).toBeNull();
  });
});
