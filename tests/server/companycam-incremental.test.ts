import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiTokens, auditLog, companycamConnection, companycamPhotos, companycamProjects, companycamRuns, customers,
  files, integrationSettings, photos, projects, properties } from '@shared/schema';
import * as crypto from '../../server/lib/crypto';
import { setCompanyCamFetch } from '../../server/datamove/companycam/client';
import { getStorage } from '../../server/platform/files';
import { savePhoto } from '../../server/photos/api';
import { app, createUser, db, resetDb } from './helpers';

const tool = 'companycam_import_one';
const original = Buffer.from('ffd8ffc0001108000c001003011100021101031101ffd9', 'hex');
const sha256 = crypto.sha256;
const url = (size: number) => 'https://img.companycam.com/' + 'a'.repeat(43) + '/rs:fit:' + size + ':' + size + '/q:80/0123456789abcdef/sample.jpg';
const variants = ['original', 'web', 'thumbnail', 'original_annotation', 'web_annotation', 'thumbnail_annotation'];
const fixture = (customerId: string, jobId: string | null, markup = false) => {
  const project = { id: '2', company_id: '1', name: 'Test site', status: 'active', archived: false,
    photo_count: 1, updated_at: 1600000001, address: null };
  const p = { id: '3', project_id: '2', company_id: '1', creator_id: '4', creator_type: 'User', creator_name: 'Test',
    captured_at: 1590000000, created_at: 1600000000, updated_at: 1600000001, status: 'active', processing_status: 'processed',
    coordinates: { lat: 38, lon: -77 }, hash: 'f'.repeat(32), internal: false, photo_url: 'https://app.companycam.com/assets/Image/3',
    description: { id: '88', plain_text_content: 'Wall plate', html_content: '<p>Wall plate</p>' },
    uris: variants.map((type, i) => ({ type, uri: url([4032,400,250,markup ? 4031 : 4032,400,250][i]!) })) };
  const receipt = sha256(JSON.stringify([p.company_id, p.project_id, p.id, p.created_at, p.captured_at, p.updated_at,
    p.creator_id, p.hash, project.photo_count, sha256(original), ...p.uris.map(u => u.type + '=' + u.uri).sort()]));
  return { preview: false, sourceId: '3', projectId: '2', customerId, jobId, sha256: sha256(original), project, photo: p,
    tags: [{ id: '5', display_value: 'Room' }], comments: [{ id: '6', creator_name: 'Tech', content: 'Back box', created_at: 1600000001 }],
    native: null as { photoId: string; sha256: string } | null, filingProof: Array.from({ length: 101 }, (_, i) => sha256(String(i))),
    batchProof: [receipt, ...Array.from({ length: 100 }, (_, i) => sha256(String(i)))] };
};
type Fixture = ReturnType<typeof fixture>;
// Substitute only the batch digest for this fictional inventory. Asset bindings,
// media digests, authorization and the storage/DB operations all run normally.
function approve(f: Fixture, priorJobId?: string) {
  const receipt = f.batchProof[0]!;
  const allowed = f.batchProof.sort().join('\n');
  const filing = sha256(JSON.stringify([receipt, f.customerId, f.jobId, f.native?.photoId ?? null, f.native?.sha256 ?? null]));
  f.filingProof = [filing, ...Array.from({ length: 100 }, (_, i) => sha256(String(i)))].sort();
  const reviewedFilings = f.filingProof.join('\n');
  vi.spyOn(crypto, 'sha256').mockImplementation(v => {
    if (v === reviewedFilings) return '4057328a5ffdbf0dd4ee54a161140ae01abeb0274505901644ad84aa6bafbd72';
    if (v === allowed) return 'f0458e6a63e44a4c1bc1bae12bdf22b9201f77d8553cb4f0e922509dbeebea87';
    if (priorJobId && v === 'source:' + f.sourceId) return '9c53359c002b866cf83c16aae858419d2284d786f741e811c30d8c5105b1404b';
    if (priorJobId && v === JSON.stringify([f.sourceId, f.sha256, f.customerId, priorJobId, f.jobId])) {
      return '5f8588af850fa3db2f5e14a9deb805749711a97880b85b0873a98b9888ce22f4';
    }
    return sha256(v);
  });
}
const both = ['crm:write', 'photos:write'];
async function token(userId: string, scopes = both) {
  const t = 'ptos_' + (randomUUID() + randomUUID()).replaceAll('-', '');
  await db.insert(apiTokens).values({ name: 'Test', tokenHash: sha256(t), tokenPrefix: t.slice(0, 12), userId, scopes });
  return 'Bearer ' + t;
}
let owner: string, bearer: string, f: Fixture;
const call = (args: object, auth = bearer) => request(app).post('/api/agent/tools/' + tool).set('Authorization', auth).send(args);
const media = vi.fn(async (uri: string, init?: RequestInit) => {
  expect(init?.method).toBe('GET');
  expect(init?.redirect).toBe('error');
  expect(init?.headers).toBeUndefined();
  const data = uri === url(4032) ? original : Buffer.concat([original, Buffer.from(uri.length.toString())]);
  return new Response(new Uint8Array(data), { headers: { 'content-type': 'image/jpeg' } });
});
beforeEach(async () => {
  await resetDb();
  owner = (await createUser({ email: 'admin@example.com', role: 'admin' })).id;
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner);
  bearer = await token(owner);
  const [client] = await db.insert(customers).values({ displayName: 'Test client' }).returning();
  const [job] = await db.insert(projects).values({ name: 'New work', customerId: client!.id }).returning();
  f = fixture(client!.id, job!.id);
  await db.insert(integrationSettings).values({ key: 'companycam:original-audit:v1:local', config: { report: {
    status: 'verified', checked: 10, verified: 10, failed: 0, sourcePhotos: 10, storedPhotos: 10, projects: 2,
    startedAt: '2020-03-01T04:00:00.000Z', updatedAt: '2020-07-01T04:00:00.000Z',
  } } });
  media.mockClear();
  setCompanyCamFetch(media);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  setCompanyCamFetch(null);
});

it('requires an owner, both writes and a reviewed asset, with no arbitrary fetch, token or historical run', async () => {
  const admin = (await createUser({ email: 'other@example.com', role: 'admin' })).id;
  const tech = (await createUser({ email: 'tech@example.com', role: 'technician' })).id;
  for (const auth of [await token(owner, ['photos:write']), await token(owner, ['crm:write']), await token(tech)]) {
    const tools = (await request(app).get('/api/agent/tools').set('Authorization', auth).expect(200)).body;
    expect(tools.some((t: { name: string }) => t.name === tool)).toBe(false);
    await call(f, auth).expect(403);
  }
  await call(f).expect(403);
  approve(f);
  await call(f, await token(admin)).expect(403);
  await call({ ...f, token: 'invalid' }).expect(400);
  await call({ ...f, sha256: '1'.repeat(64) }).expect(403);
  await call({ ...f, projectId: '8' }).expect(400);
  for (const uri of [url(400) + '?secret=xx', 'https://example.org/', 'http://127.0.0.1/']) {
    const photo = structuredClone(f.photo);
    photo.uris[0]!.uri = uri;
    await call({ ...f, photo }).expect(400);
  }
  await db.insert(companycamConnection).values({ id: 'companycam', sealedToken: 'test' });
  await call(f).expect(409);
  expect(media).not.toHaveBeenCalled();
  expect(await db.select().from(companycamRuns)).toHaveLength(0);
});

it('previews then stores the exact original once, keeps original and upload dates, audits safely and reads files back', async () => {
  approve(f);
  expect((await call({ ...f, preview: true }).expect(200)).body.result).toMatchObject({ status: 'ready', newProject: true });
  expect(media).not.toHaveBeenCalled();
  expect(await db.select().from(companycamProjects)).toHaveLength(0);
  const results = await Promise.all([call(f).expect(200), call(f).expect(200)]);
  const rows = results.map(r => r.body.result);
  expect(rows.map(r => r.status).sort()).toEqual(['already_present', 'imported']);
  expect(rows.find(r => r.status === 'imported')).toMatchObject({ verified: true, sha256: sha256(original), bytes: original.length });
  expect(rows[0].id).toBe(rows[1].id);
  expect(await db.select().from(photos)).toMatchObject([{ sourceRef: 'companycam:photo:3', customerId: f.customerId, jobId: f.jobId,
    takenAt: new Date(1590000000000), caption: 'Wall plate', tags: ['room'], annotatedFileId: null,
    extra: { comments: [{ author: 'Tech', text: 'Back box' }], companycam: { photoId: '3', projectId: '2', commentsChecked: true,
      createdAt: 1600000000, updatedAt: 1600000001, annotationIsOriginal: true } } }]);
  expect(await db.select().from(files)).toHaveLength(3);
  expect(await db.select().from(companycamPhotos)).toMatchObject([{ ccId: '3', ccProjectId: '2', photoId: rows[0].id, status: 'copied' }]);
  expect(await db.select().from(companycamProjects)).toMatchObject([{ customerId: f.customerId, jobId: f.jobId,
    verifiedLocalCount: 1, verifiedCcCount: 1, verifyState: 'done', ccPhotoCount: 1 }]);
  const log = await db.select().from(auditLog);
  expect(log.some(e => e.action === 'companycam.incremental')).toBe(true);
  expect(JSON.stringify(log)).not.toMatch(/companycam\.com|Back box|Wall plate/);
  await db.update(photos).set({ deletedAt: new Date() });
  await call(f).expect(409);
  expect((await db.select().from(photos))[0]?.deletedAt).toBeTruthy();
});

it('declines cross-client jobs, conflicting folders and matching native photos, including trash', async () => {
  approve(f);
  const [other] = await db.insert(customers).values({ displayName: 'Other client' }).returning();
  await call({ ...f, customerId: other!.id }).expect(409);
  await db.insert(companycamProjects).values({ ccId: '2', customerId: other!.id, decision: 'resolved' });
  await call(f).expect(409);
  await db.update(companycamProjects).set({ customerId: f.customerId });
  const saved = await savePhoto(db, { source: 'app', customerId: f.customerId, jobId: null, takenAt: new Date(),
    original: { data: original, contentType: 'image/jpeg' } });
  for (const deleted of [false, true]) {
    if (deleted) await db.update(photos).set({ deletedAt: new Date() });
    expect((await call(f).expect(200)).body.result).toEqual({ status: 'hash_conflict', id: saved.photoId, deleted });
  }
  expect(await db.select().from(photos)).toHaveLength(1);
  expect(await db.select().from(companycamPhotos)).toHaveLength(0);
  expect(media).not.toHaveBeenCalled();
});

it('rejects changed original bytes, keeps distinct annotations and reports failed storage verification', async () => {
  f = fixture(f.customerId, null, true);
  approve(f);
  media.mockResolvedValueOnce(new Response(new Uint8Array([...original, 1]), { headers: { 'content-type': 'image/jpeg' } }));
  await call(f).expect(409);
  expect(await db.select().from(files)).toHaveLength(0);
  expect(await db.select().from(companycamProjects)).toHaveLength(0);
  vi.spyOn(getStorage(), 'get').mockResolvedValueOnce(null);
  const result = (await call(f).expect(200)).body.result;
  expect(result).toMatchObject({ status: 'imported', verified: false });
  expect(await db.select().from(files)).toHaveLength(4);
  const [photo] = await db.select().from(photos).where(eq(photos.id, result.id));
  expect(photo?.jobId).toBeNull();
  expect(photo?.annotatedFileId).toBeTruthy();
});

it('pins a separately verified image to one other same-site job, preserving earlier photos and folder decisions', async () => {
  const customerId = f.customerId;
  const [site] = await db.insert(properties).values({ address1: '1 Demo Lane', customerId }).returning();
  const [prior, other] = await db.insert(projects).values(['First job', 'Other job'].map(name => ({
    name, customerId, propertyId: site!.id,
  }))).returning();
  await db.insert(companycamProjects).values({ ccId: '2', customerId, jobId: prior!.id, decision: 'matched' });
  approve(f, prior!.id);
  await call(f).expect(409); // no common site yet
  await db.update(projects).set({ propertyId: site!.id }).where(eq(projects.id, f.jobId!));
  await call({ ...f, jobId: prior!.id }).expect(409);
  await call({ ...f, jobId: other!.id }).expect(409);
  await call({ ...f, jobId: null }).expect(409);
  expect(media).not.toHaveBeenCalled();
  const saved = await savePhoto(db, { source: 'companycam', sourceRef: 'companycam:photo:old',
    original: { data: Buffer.from('old'), contentType: 'image/jpeg' }, customerId, jobId: prior!.id, takenAt: new Date() });
  const old = (await db.select().from(photos))[0];
  expect((await call({ ...f, preview: true }).expect(200)).body.result).toMatchObject({ separate: true, folderJobId: prior!.id });
  const result = (await call(f).expect(200)).body.result;
  expect(result).toMatchObject({ verified: true, status: 'imported' });
  expect((await db.select().from(photos).where(eq(photos.id, saved.photoId)))[0]).toEqual(old);
  expect((await db.select().from(photos).where(eq(photos.id, result.id)))[0]?.jobId).toBe(f.jobId);
  expect((await db.select().from(companycamProjects))[0]).toMatchObject({ decision: 'matched', jobId: prior!.id });
  const [event] = await db.select().from(auditLog).where(eq(auditLog.action, 'companycam.incremental'));
  expect(event?.after).toMatchObject({ folderJobId: prior!.id, jobId: f.jobId, reason: expect.any(String) });
});

it('preserves a reviewed app photo and attaches only its exact private CompanyCam original once', async () => {
  const native = Buffer.concat([original, Buffer.from('app')]);
  const saved = await savePhoto(db, { source: 'app', sourceRef: 'app:upload:test', customerId: f.customerId, jobId: f.jobId,
    caption: 'Existing note', tags: ['keep'], extra: { filename: 'local.jpg' }, takenAt: new Date(f.photo.captured_at * 1000),
    original: { data: native, contentType: 'image/jpeg' }, thumbnail: { data: original, contentType: 'image/jpeg' } });
  const [prior] = await db.select().from(photos);
  f.native = { photoId: saved.photoId, sha256: sha256(native) };
  approve(f);
  await call({ ...f, native: null }).expect(409);
  await call({ ...f, native: { ...f.native, photoId: randomUUID() } }).expect(409);
  await call({ ...f, native: { ...f.native, sha256: sha256('other') } }).expect(409);
  await db.update(photos).set({ takenAt: new Date(f.photo.captured_at * 1000 + 1) });
  await call(f).expect(409);
  await db.update(photos).set({ takenAt: prior!.takenAt, deletedAt: new Date() });
  await call(f).expect(409);
  await db.update(photos).set({ deletedAt: null });
  expect((await call({ ...f, preview: true }).expect(200)).body.result).toMatchObject({ status: 'ready', alternate: true });
  expect(media).not.toHaveBeenCalled();
  const results = await Promise.all([call(f).expect(200), call(f).expect(200)]);
  const rows = results.map(r => r.body.result);
  expect(rows.map(r => r.status).sort()).toEqual(['already_present', 'imported']);
  expect(rows.find(r => r.status === 'imported')).toMatchObject({ alternate: true, id: saved.photoId, verified: true });
  const allFiles = await db.select().from(files);
  expect(allFiles).toHaveLength(3);
  const alt = allFiles.find(x => x.id !== prior!.originalFileId && x.id !== prior!.thumbFileId);
  expect(alt).toMatchObject({ entity: 'photo', entityId: saved.photoId, module: 'photos', sha256: f.sha256 });
  expect(await db.select().from(photos)).toMatchObject([{ ...prior, extra: { ...prior!.extra, companycam: {
    photoId: f.sourceId, projectId: f.projectId, alternateOriginalFileId: alt!.id, nativeSha256: f.native.sha256,
  } } }]);
  expect(await db.select().from(companycamPhotos)).toMatchObject([{ ccId: f.sourceId, photoId: saved.photoId, status: 'copied' }]);
  const checked = await request(app).post('/api/agent/tools/companycam_archive_check')
    .set('Authorization', await token(owner, ['crm:read', 'photos:write'])).send({ mode: 'verify', sourceIds: [f.sourceId] }).expect(200);
  expect(checked.body.result.photos).toMatchObject([{
    photoId: saved.photoId, source: 'app', sourceId: f.sourceId, storedAs: 'alternate', original: 'verified',
    sha256: f.sha256, nativeOriginal: 'verified', nativeSha256: f.native.sha256, annotation: null, nativeAnnotation: null,
    tags: 1, comments: 1, commentsChecked: true, warnings: [],
  }]);
  await db.update(files).set({ sha256: sha256('changed') }).where(eq(files.id, prior!.originalFileId));
  await call(f).expect(409);
});
