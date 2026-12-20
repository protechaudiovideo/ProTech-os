import { beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => { await resetDb(); });

async function fixture() {
  const owner = await createUser({ email: 'owner@files.test', role: 'admin' });
  const other = await createUser({ email: 'other@files.test', role: 'project_manager' });
  const admin = await loggedIn(owner.email);
  async function token(userId: string, scope = 'drive:write') {
    const r = await admin.post('/api/admin/tokens').send({ name: 'Files test', userId, scopes: [scope] }).expect(201);
    return r.body.token as string;
  }
  const writer = await token(owner.id);
  const read = await token(owner.id, 'drive:read');
  const second = await token(other.id);
  const call = (name: string, args: object, t = writer) => request(app).post('/api/agent/tools/drive_' + name)
    .set('Authorization', 'Bearer ' + t).send(args);
  return { admin, call, writer, read, second };
}

it('reserves a small authenticated upload, isolates the owner, verifies bytes and restores from trash', async () => {
  const { call, writer, read, second } = await fixture();
  const id = randomUUID();
  const bytes = Buffer.from('Private fixture contents');
  const args = { requestId: id, at: 'root', name: 'Fixture.txt', expectedPath: 'Files', size: bytes.length, contentType: 'text/plain' };
  await call('upload_start', args, read).expect(403);
  await call('upload_start', { ...args, size: 4194305 }).expect(400);
  await call('upload_start', { ...args, expectedPath: 'Other' }).expect(409);
  const start = (await call('upload_start', args).expect(200)).body.result;
  expect(start).toMatchObject({ id, status: 'uploading', uploadPath: '/api/drive/uploads/' + id + '/content' });
  expect(JSON.stringify(start)).not.toMatch(/storageKey|clientToken|signed|https:/i);
  await call('upload_start', args).expect(409);
  await call('upload_status', { id }, second).expect(404);
  expect((await call('upload_status', { id }, read)).body.result).not.toHaveProperty('uploadPath');
  await request(app).put(start.uploadPath).set('Authorization', 'Bearer ' + writer).set('Content-Type', 'application/octet-stream').send(bytes).expect(200);
  const result = (await call('upload_status', { id }).expect(200)).body.result;
  expect(result.status).toBe('ready');
  expect(result).not.toHaveProperty('uploadPath');
  const item = { type: 'file', id };
  const current = (await call('inspect', item).expect(200)).body.result;
  const trash = { ...item, expectedName: current.name, expectedParentAt: current.parentAt, expectedUpdatedAt: current.updatedAt, expectedPath: current.path };
  await call('trash', trash, read).expect(403);
  await call('trash', { ...trash, expectedPath: 'Other' }).expect(409);
  await call('trash', trash).expect(200);
  await call('trash', trash).expect(404);
  await call('inspect', item).expect(404);
  await call('upload_status', { id }).expect(404);
  const [trashed] = (await call('trash_list', {}).expect(200)).body.result.entries;
  const restore = { ...item, expectedName: trashed.name, expectedWhere: trashed.where, expectedDeletedAt: trashed.deletedAt };
  await call('restore', { ...restore, expectedWhere: 'Wrong' }).expect(409);
  await call('restore', restore).expect(200);
  await call('restore', restore).expect(404);
  expect((await call('inspect', item)).body.result.path).toBe(current.path);
  const audit = (await db.execute(sql`select action, after from core.audit_log where module = 'drive'`)).rows;
  expect(audit.map(r => r.action)).toEqual(expect.arrayContaining(['drive.upload_started', 'drive.file_uploaded', 'drive.file_trashed', 'drive.file_restored', 'tool.drive_restore']));
  expect(JSON.stringify(audit)).not.toContain(bytes.toString());
});

it('rejects hidden and nonempty folders and never restores over a duplicate', async () => {
  const { admin, call } = await fixture();
  const create = async (name: string) => (await call('create_folder', { at: 'root', name }).expect(200)).body.result;
  const folder = await create('Design');
  const hidden = (await admin.post('/api/drive/folders').send({ at: 'root', name: 'Hidden', adminsOnly: true }).expect(201)).body;
  const trash = { type: 'folder', id: folder.id, expectedName: folder.name, expectedParentAt: 'root', expectedUpdatedAt: folder.updatedAt, expectedPath: folder.path };
  await call('trash', { ...trash, id: hidden.id }).expect(404);
  const old = (await call('trash', trash).expect(200)).body.result;
  const restore = { type: 'folder', id: old.id, expectedName: old.name, expectedWhere: old.where, expectedDeletedAt: old.deletedAt };
  const replacement = await create('Design');
  await call('restore', restore).expect(409);
  await call('create_folder', { at: replacement.at, name: 'Subfolder' }).expect(200);
  await call('trash', { ...trash, id: replacement.id, expectedUpdatedAt: replacement.updatedAt }).expect(409);
});
