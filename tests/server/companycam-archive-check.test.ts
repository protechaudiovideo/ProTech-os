import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiTokens, companycamPhotos, companycamProjects, companycamRuns, files, photos } from '@shared/schema';
import { sha256 } from '../../server/lib/crypto';
import { savePhoto } from '../../server/photos/api';
import { getStorage, saveFile } from '../../server/platform/files';
import { app, createUser, db, resetDb } from './helpers';

const original = { data: Buffer.from('exact private bytes'), contentType: 'image/jpeg' };
const annotation = { data: Buffer.from('marked-up bytes'), contentType: 'image/jpeg' };
const scopes = ['crm:read', 'photos:write'];
const path = '/api/agent/tools/companycam_archive_check';
let admin: string;
async function token(userId: string, permissions = scopes) {
  const t = 'ptos_' + (randomUUID() + randomUUID()).replaceAll('-', '');
  await db.insert(apiTokens).values({ name: 'Test', tokenHash: sha256(t), tokenPrefix: t.slice(0, 12), userId, scopes: permissions });
  return 'Bearer ' + t;
}
const call = (body: object, bearer = admin) => request(app).post(path).set('Authorization', bearer).send(body);
async function save(photoId: string, source: 'companycam' | 'app' = 'companycam') {
  const saved = await savePhoto(db, {
    jobId: null, customerId: null, takenAt: new Date(), source, original, annotated: annotation,
    sourceRef: source + ':photo:' + photoId,
    extra: { companycam: { photoId, projectId: '10', originalUrl: 'private-url', kinds: ['original', 'original_annotation'] },
      comments: [{ text: 'private-message' }] },
  });
  if (source === 'companycam') {
    await db.insert(companycamPhotos).values({ ccId: photoId, ccProjectId: '10', status: 'copied', photoId: saved.photoId,
      lastRunId: 1, lastError: 'thumbnail: private-error' });
  }
  return saved.photoId;
}

beforeEach(async () => {
  await resetDb();
  admin = await token((await createUser({ email: 'admin@example.com', role: 'admin' })).id);
  await db.insert(companycamProjects).values({ ccId: '10', name: 'private-name' });
  await db.insert(companycamRuns).values({ mode: 'import', status: 'done', options: { comments: false, concurrency: 1 } });
});
afterEach(() => vi.restoreAllMocks());

it('requires admin, CRM read and Photos trash access, and rejects invalid or ambiguous input', async () => {
  const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
  const other = await createUser({ email: 'other@example.com', role: 'admin' });
  for (const bearer of [await token(tech.id), await token(other.id, ['crm:read', 'photos:read']), await token(other.id, ['photos:write'])]) {
    await call({ mode: 'inventory' }, bearer).expect(403);
  }
  for (const args of [{ limit: 81 }, { sourceIds: [] }, { sourceIds: ['bad?'] }, { sha256s: ['bad'] }, { key: 'other' },
    { sourceIds: ['1'], sha256s: [sha256(original.data)] }]) await call({ mode: 'verify', ...args }).expect(400);
});

it('pages through imported and trashed photos, never reads bytes for inventory and checks exact source or digest matches', async () => {
  const trashed = await save('22');
  await save('33');
  const capture = await save('44', 'app');
  await db.update(photos).set({ deletedAt: new Date() }).where(eq(photos.id, trashed));
  const get = vi.spyOn(getStorage(), 'get');
  const first = (await call({ mode: 'inventory', limit: 1 }).expect(200)).body.result;
  expect(first.nextAfter).toBe(first.photos[0].photoId);
  const second = (await call({ mode: 'inventory', limit: 1, after: first.nextAfter }).expect(200)).body.result;
  expect(second.nextAfter).toBeNull();
  expect([...first.photos, ...second.photos].map(p => p.sourceId).sort()).toEqual(['22', '33']);
  const result = (await call({ mode: 'inventory', sourceIds: ['22', '45'] }).expect(200)).body.result;
  expect(result.photos).toMatchObject([{ photoId: trashed, projectId: '10', sourceId: '22', deleted: true, original: 'unchecked',
    annotation: 'unchecked', annotationSha256: sha256(annotation.data), annotationBytes: annotation.data.length, sha256: sha256(original.data), comments: 1, commentsChecked: false, warnings: ['no_thumbnail', 'thumbnail'] }]);
  expect(JSON.stringify(result)).not.toMatch(/private-|photos\//);
  const matches = (await call({ mode: 'inventory', sha256s: [sha256(original.data)] }).expect(200)).body.result.photos;
  expect(matches).toHaveLength(3);
  expect(matches).toContainEqual(expect.objectContaining({ photoId: capture, source: 'app', sourceId: null }));
  expect(get).not.toHaveBeenCalled();
});

it('reads genuine originals and annotations independently, reports damage without leaking errors or changing anything', async () => {
  await save('123');
  const storage = getStorage();
  const put = vi.spyOn(storage, 'put'), remove = vi.spyOn(storage, 'delete');
  const verify = async () => (await call({ mode: 'verify' }).expect(200)).body.result.photos[0];
  const before = await db.select().from(photos);
  expect(await verify()).toMatchObject({ original: 'verified', annotation: 'verified' });
  const get = vi.spyOn(storage, 'get');
  get.mockResolvedValueOnce(Buffer.alloc(original.data.length)).mockResolvedValueOnce(null);
  expect(await verify()).toMatchObject({ original: 'checksum_mismatch', annotation: 'missing' });
  get.mockRejectedValueOnce(new Error('private-error')).mockResolvedValueOnce(Buffer.alloc(1));
  expect(await verify()).toMatchObject({ original: 'unavailable', annotation: 'length_mismatch' });
  expect(await db.select().from(photos)).toEqual(before);
  await db.update(files).set({ module: 'sign' }).where(eq(files.id, before[0]!.originalFileId));
  await db.update(companycamPhotos).set({ ccProjectId: 'invalid' });
  get.mockClear();
  expect(await verify()).toMatchObject({ original: 'invalid_record', annotation: 'verified', warnings: expect.arrayContaining(['source_link']) });
  expect(get).toHaveBeenCalledTimes(1);
  expect(put).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});


it('recognizes a verified annotation alias and comments check on a scoped copy outside a historical run', async () => {
  await save('333');
  await db.update(companycamPhotos).set({ lastRunId: null, lastError: null });
  await db.update(photos).set({ annotatedFileId: null, extra: { companycam: { photoId: '333', projectId: '10',
    annotationIsOriginal: true, kinds: ['original', 'original_annotation'], commentsChecked: true } } });
  const result = (await call({ mode: 'inventory', sourceIds: ['333'] }).expect(200)).body.result;
  expect(result.photos).toMatchObject([{ sourceId: '333', commentsChecked: true, annotation: null, warnings: ['no_thumbnail'] }]);
});

const alternate = { data: Buffer.from('CompanyCam alternate bytes'), contentType: 'image/jpeg' };
async function saveAlternate() {
  const photoId = await save('native', 'app');
  const file = await saveFile(db, { ...alternate, filename: 'alternate.jpg', entity: 'photo', entityId: photoId, module: 'photos' });
  const companycam = { photoId: '222', projectId: '10', alternateOriginalFileId: file.id, nativeSha256: sha256(original.data), commentsChecked: true, tags: ['private-tag'],
    annotationIsOriginal: true, kinds: ['original', 'original_annotation'], comments: [{ text: 'private-comment' }] };
  await db.update(photos).set({ extra: { companycam }, tags: ['native', 'labels'] }).where(eq(photos.id, photoId));
  await db.insert(companycamPhotos).values({ ccId: '222', ccProjectId: '10', status: 'copied', photoId, bytes: file.size });
  const [native] = await db.select().from(photos).where(eq(photos.id, photoId));
  return { file, companycam, native: native! };
}

it('finds one native capture by the CompanyCam ID or either digest and keeps native markup independent', async () => {
  const { file, native } = await saveAlternate();
  for (const filter of [{}, { sourceIds: ['222'] }, { sha256s: [sha256(original.data)] },
    { sha256s: [file.sha256] }, { sha256s: [file.sha256, sha256(original.data)] }]) {
    const result = (await call({ mode: 'verify', ...filter }).expect(200)).body.result;
    expect(result.nextAfter).toBeNull();
    expect(result.photos).toMatchObject([{
      photoId: native.id, source: 'app', sourceId: '222', projectId: '10', storedAs: 'alternate', original: 'verified',
      sha256: file.sha256, bytes: alternate.data.length, nativeOriginal: 'verified', nativeSha256: sha256(original.data),
      nativeBytes: original.data.length, annotation: null, nativeAnnotation: 'verified', tags: 1, comments: 1, commentsChecked: true, warnings: [],
    }]);
    expect(result.photos[0]).not.toHaveProperty('annotationSha256');
    expect(JSON.stringify(result)).not.toMatch(/private-|photos\//);
    expect(JSON.stringify(result)).not.toContain(file.id);
  }
  expect(await db.select().from(photos)).toEqual([native]);
  const storage = getStorage();
  const read = storage.get.bind(storage);
  const get = vi.spyOn(storage, 'get').mockImplementation(key =>
    key === file.storageKey ? Promise.resolve(Buffer.alloc(file.size)) : read(key));
  const verify = async () => (await call({ mode: 'verify', sourceIds: ['222'] }).expect(200)).body.result.photos[0];
  expect(await verify()).toMatchObject({ original: 'checksum_mismatch', nativeOriginal: 'verified', nativeAnnotation: 'verified' });
  get.mockImplementation(key => key === file.storageKey ? read(key) : Promise.resolve(null));
  expect(await verify()).toMatchObject({ original: 'verified', nativeOriginal: 'missing', nativeAnnotation: 'missing' });
});

it('never substitutes the primary or marked-up file, or reads a foreign alternate when recovery pointers break', async () => {
  const { file, native, companycam } = await saveAlternate();
  const other = await save('other', 'app');
  const [foreign] = await db.select().from(photos).where(eq(photos.id, other));
  const get = vi.spyOn(getStorage(), 'get');
  for (const alternateOriginalFileId of ['invalid', native.originalFileId, native.annotatedFileId, foreign!.originalFileId]) {
    await db.update(photos).set({ extra: { companycam: { ...companycam, alternateOriginalFileId } } }).where(eq(photos.id, native.id));
    get.mockClear();
    const result = (await call({ mode: 'verify', sourceIds: ['222'] }).expect(200)).body.result;
    expect(result.photos).toMatchObject([{ original: 'invalid_record', sha256: null, nativeOriginal: 'verified', nativeAnnotation: 'verified' }]);
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).not.toHaveBeenCalledWith(file.storageKey);
  }
  await db.update(photos).set({ extra: { companycam: { ...companycam, nativeSha256: file.sha256 } } }).where(eq(photos.id, native.id));
  expect((await call({ mode: 'inventory', sourceIds: ['222'] }).expect(200)).body.result.photos[0].warnings).toContain('source_link');
  await db.update(photos).set({ extra: { companycam } }).where(eq(photos.id, native.id));
  await db.update(companycamPhotos).set({ photoId: other });
  expect((await call({ mode: 'inventory', sourceIds: ['222'] }).expect(200)).body.result.photos[0].warnings).toContain('source_link');
});
