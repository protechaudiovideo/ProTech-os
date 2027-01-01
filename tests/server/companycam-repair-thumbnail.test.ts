import { randomUUID } from 'node:crypto';
import request from 'supertest';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiTokens, auditLog, companycamPhotos, companycamProjects, files, photos } from '@shared/schema';
import { sha256 } from '../../server/lib/crypto';
import { savePhoto } from '../../server/photos/api';
import { getStorage } from '../../server/platform/files';
import { app, createUser, db, resetDb } from './helpers';

const path = '/api/agent/tools/companycam_repair_thumbnail';
const warning = 'thumbnail: private connection error';
const digest = 'b'.repeat(64);
let auth: string, args: { photoId: string; sourceId: string; projectId: string; originalSha256: string; thumbnailSha256: string; thumbnailBase64: string };
let adminId: string;
async function token(userId: string, scopes = ['crm:write', 'photos:write']) {
  const t = 'ptos_' + (randomUUID() + randomUUID()).replaceAll('-', '');
  await db.insert(apiTokens).values({ name: 'Test', tokenHash: sha256(t), tokenPrefix: t.slice(0, 12), userId, scopes });
  return 'Bearer ' + t;
}
const call = (patch = {}, bearer = auth) => request(app).post(path).set('Authorization', bearer).send({ ...args, ...patch });

beforeEach(async () => {
  await resetDb();
  adminId = (await createUser({ email: 'admin@example.com', role: 'admin' })).id;
  auth = await token(adminId);
  const original = await sharp({ create: { width: 480, height: 320, channels: 3, background: 'red' } }).jpeg().toBuffer();
  const thumb = await sharp(original).resize(120).jpeg().toBuffer();
  const { photoId } = await savePhoto(db, { source: 'companycam', sourceRef: 'companycam:photo:42',
    jobId: null, customerId: null, takenAt: new Date(), original: { data: original, contentType: 'image/jpeg' },
    extra: { companycam: { photoId: '42', projectId: '12', notCopied: [warning] }, caption: 'original text' } });
  await db.insert(companycamProjects).values({ ccId: '12' });
  await db.insert(companycamPhotos).values({ ccId: '42', ccProjectId: '12', status: 'copied', photoId, lastError: warning, bytes: original.length });
  args = { photoId, sourceId: '42', projectId: '12', originalSha256: sha256(original),
    thumbnailSha256: sha256(thumb), thumbnailBase64: thumb.toString('base64') };
});
afterEach(() => vi.restoreAllMocks());

it('only accepts a valid thumbnail bound to the exact original and sole warning from an authorized admin', async () => {
  const actor = (await createUser({ email: 'tech@example.com', role: 'technician' })).id;
  for (const bearer of [await token(actor), await token(adminId, ['crm:write', 'photos:read']), await token(adminId, ['crm:read', 'photos:write'])]) {
    await call({}, bearer).expect(403);
  }
  const bad = Buffer.from('not an image');
  await call({ thumbnailSha256: digest }).expect(400);
  await call({ thumbnailSha256: sha256(bad), thumbnailBase64: bad.toString('base64') }).expect(400);
  for (const patch of [{ photoId: randomUUID() }, { sourceId: '99' }, { projectId: '99' }, { originalSha256: digest }]) {
    await call(patch).expect(409);
  }
  await db.update(companycamPhotos).set({ lastError: 'comments: failure' });
  await call().expect(409);
  expect(await db.select().from(files)).toHaveLength(1);
});

it('stores one verified source thumbnail, preserves the deleted state and old warning, and retries without duplication', async () => {
  await db.update(photos).set({ deletedAt: new Date(), deletedById: adminId });
  const [before] = await db.select().from(photos);
  const [original] = await db.select().from(files);
  expect((await call().expect(200)).body.result).toMatchObject({ attached: true, thumbnailSha256: args.thumbnailSha256 });
  expect((await call().expect(200)).body.result).toMatchObject({ attached: false, thumbnailSha256: args.thumbnailSha256 });
  const [after] = await db.select().from(photos);
  expect(after).toMatchObject({ deletedAt: before!.deletedAt, deletedById: adminId, originalFileId: before!.originalFileId,
    extra: { caption: 'original text', companycam: { thumbnailRecovery: { previousWarning: warning, digest: args.thumbnailSha256 } } } });
  expect(after!.extra.companycam).not.toHaveProperty('notCopied');
  const [thumb] = await db.select().from(files).where(eq(files.id, after!.thumbFileId!));
  expect(await getStorage().get(thumb!.storageKey)).toEqual(Buffer.from(args.thumbnailBase64, 'base64'));
  expect(await db.select().from(files)).toHaveLength(2);
  expect(await db.select().from(companycamPhotos)).toMatchObject([{ lastError: null, bytes: original!.size + thumb!.size }]);
  const log = await db.select().from(auditLog).where(eq(auditLog.action, 'companycam.thumbnail_repaired'));
  expect(log).toHaveLength(1);
  expect(JSON.stringify(log)).not.toContain(args.thumbnailBase64);
  expect(JSON.stringify(log)).not.toContain(warning);
});

it('does not attach anything if the original or new private copy cannot be verified', async () => {
  const storage = getStorage();
  const get = vi.spyOn(storage, 'get');
  get.mockResolvedValueOnce(null);
  await call().expect(409);
  const [original] = await db.select().from(files);
  const remove = vi.spyOn(storage, 'delete');
  get.mockResolvedValueOnce(await storage.get(original!.storageKey)).mockResolvedValueOnce(null);
  await call().expect(409);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(remove).not.toHaveBeenCalledWith(original!.storageKey);
  expect(await db.select().from(files)).toEqual([original]);
  expect(await db.select().from(photos)).toMatchObject([{ thumbFileId: null }]);
  expect(await db.select().from(companycamPhotos)).toMatchObject([{ lastError: warning }]);
});
