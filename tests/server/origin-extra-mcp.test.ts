import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, originSavedConfigs } from '@shared/schema';
import { ensureOriginCatalog } from '../../server/origin/catalog';
import { saveFile } from '../../server/platform/files';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  await ensureOriginCatalog(db);
});

const call = (token: string, name: string, args: object) => request(app).post('/api/agent/tools/origin_' + name)
  .set('Authorization', 'Bearer ' + token).send(args);

it('preserves ownership and sharing boundaries, deduplicates saves and copies, rejects stale changes and reads PDF text', async () => {
  const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
  const pm = await createUser({ email: 'pm@example.com', role: 'project_manager' });
  const session = await loggedIn(admin.email);
  const token = async (userId: string, scope: string) => (await session.post('/api/admin/tokens')
    .send({ userId, name: 'Origin design', scopes: [scope] }).expect(201)).body.token as string;
  const rw = await token(pm.id, 'origin:write');
  const ro = await token(pm.id, 'origin:read');
  const other = await token(admin.id, 'origin:write');
  const speakers = (await call(ro, 'catalog', { kind: 'speaker', q: 'D65' }).expect(200)).body.result.items;
  const speakerId = speakers.find((s: { name: string }) => s.name === 'D65').id;
  const config = { zones: [{ name: 'Office', speakerGroups: [{ speakerId, impedanceMode: 'lowZ', quantity: 2 }] }] };
  const input = { requestId: randomUUID(), name: 'Theater', config };
  await call(ro, 'save_config', input).expect(403);
  await call(rw, 'save_config', { ...input, shareToken: 'private' }).expect(400);
  const saved = (await call(rw, 'save_config', input).expect(200)).body.result;
  expect((await call(rw, 'save_config', input).expect(200)).body.result).toMatchObject({ id: saved.id, replayed: true });
  await call(rw, 'save_config', { ...input, name: 'New' }).expect(409);
  const configId = saved.id;
  const edit = { configId, expectedVersion: saved.version, name: 'Cinema' };
  await call(other, 'configs', { configId }).expect(404);
  await call(other, 'update_config', edit).expect(404);
  expect((await call(ro, 'configs', { configId }).expect(200)).body.result.config).toEqual(config);
  await call(rw, 'update_config', edit).expect(200);
  await call(rw, 'update_config', edit).expect(409);
  await db.update(originSavedConfigs).set({ shareToken: 'private' }).where(eq(originSavedConfigs.id, configId));
  const read = await call(ro, 'configs', { configId }).expect(200);
  expect(read.text).not.toContain('private');
  const duplicate = { configId, expectedVersion: read.body.result.version, requestId: randomUUID() };
  await call(rw, 'update_config', { ...edit, expectedVersion: duplicate.expectedVersion }).expect(409);
  await call(other, 'duplicate_config', duplicate).expect(404);
  const copy = (await call(rw, 'duplicate_config', duplicate).expect(200)).body.result;
  expect(copy).toMatchObject({ name: 'Cinema (Copy)', shared: false, coreProjectId: null });
  expect((await call(rw, 'duplicate_config', duplicate).expect(200)).body.result).toMatchObject({ id: copy.id, replayed: true });
  expect((await call(ro, 'configs', { q: 'Cinema' }).expect(200)).body.result.items).toHaveLength(2);
  const logs = await db.select().from(auditLog).where(eq(auditLog.module, 'origin'));
  expect(logs.filter(l => l.entity === 'config').map(l => l.action).sort()).toEqual(['config.created', 'config.duplicated', 'config.updated']);
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Fixture speaker specifications');
  const file = await saveFile(db, { module: 'origin', entity: 'datasheet', filename: 'D65.pdf', contentType: 'application/pdf', data: Buffer.from(await pdf.save()) });
  const list = await call(ro, 'datasheets', { q: 'D65' }).expect(200);
  expect(list.body.result.items[0].id).toBe(file.id);
  expect(list.text).not.toContain(file.storageKey);
  expect((await call(ro, 'read_datasheet', { fileId: file.id }).expect(200)).body.result.text).toContain('Fixture speaker specifications');
  await call(ro, 'read_datasheet', { fileId: randomUUID() }).expect(404);
});
