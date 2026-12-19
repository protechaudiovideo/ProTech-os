import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { companycamProjects, companycamRuns, files, photos } from '@shared/schema';
import { auditOriginals, originalAuditStatus, startOriginalAudit, tickOriginalAudit } from '../../server/datamove/companycam/original-audit';
import { setCompanyCamFetch, tuning } from '../../server/datamove/companycam/client';
import { demoData, FAKE_TOKEN, FakeCompanyCam, imageBytes } from '../../server/datamove/companycam/fake';
import { savePhoto } from '../../server/photos/api';
import { getStorage } from '../../server/platform/files';
import { resetEnvCache } from '../../server/env';
import { db, resetDb } from './helpers';

const project = 'private-project';
const oldRate = tuning.perMinute;
let cc: FakeCompanyCam;
beforeEach(async () => {
  await resetDb();
  vi.stubEnv('COMPANYCAM_ACCESS_TOKEN', FAKE_TOKEN);
  vi.stubEnv('COMPANYCAM_API_BASE', 'https://other.invalid');
  resetEnvCache();
  tuning.perMinute = 0;
  cc = new FakeCompanyCam({ ...demoData(), projects: [{ id: project, name: 'Private project', archived: true }], photos: [] });
  setCompanyCamFetch(cc.fetch);
  await db.insert(companycamProjects).values({ ccId: project, archived: true, decision: 'needs_review' });
});
afterEach(() => {
  setCompanyCamFetch(null);
  tuning.perMinute = oldRate;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function add(id: string, projectId = project) {
  cc.data.photos.push({ id, project_id: project });
  const data = imageBytes(id, 'original');
  await savePhoto(db, { source: 'companycam', sourceRef: 'companycam:photo:' + id,
    jobId: null, customerId: null, takenAt: new Date(), extra: { companycam: { projectId } },
    original: { data, contentType: 'image/jpeg' } });
  return data.length;
}

it('resumes an archived, unassigned project under a single lease, checks global IDs and never writes Photos', async () => {
  let bytes = 0;
  for (let n = 1; n <= 21; n++) bytes += await add('private-' + n);
  cc.data.photos.push({ id: 'removed', project_id: project, status: 'deleted' });
  const before = await db.select().from(photos).orderBy(photos.id);
  const put = vi.spyOn(getStorage(), 'put');
  const remove = vi.spyOn(getStorage(), 'delete');
  expect((await tickOriginalAudit(db)).status).toBe('idle');
  await startOriginalAudit(db);
  await Promise.all([tickOriginalAudit(db), tickOriginalAudit(db)]);
  const first = await originalAuditStatus(db);
  expect(first).toMatchObject({ status: 'running', verified: 20, checked: 20, storedPhotos: 21 });
  expect(JSON.stringify(first)).not.toContain('private-');
  expect(await startOriginalAudit(db)).toEqual(first);
  expect((await tickOriginalAudit(db)).verified).toBe(21);
  const last = await tickOriginalAudit(db);
  expect(last).toMatchObject({ status: 'verified', checked: 21, sourcePhotos: 21, failed: 0, verified: 21, bytes });
  expect(await tickOriginalAudit(db)).toEqual(last);
  expect(cc.calls.filter(c => c.includes('static.companycam.com'))).toHaveLength(21);
  expect(cc.calls.every(c => c.startsWith('GET ') && !c.includes('other.invalid'))).toBe(true);
  expect(cc.calls.some(c => c.includes('/v2/photos?'))).toBe(true);
  expect(put).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(await db.select().from(photos).orderBy(photos.id)).toEqual(before);
  expect(await db.select().from(companycamRuns)).toHaveLength(0);
});

it('fails on same-size corruption in either copy, a missing row and a wrong project', async () => {
  await add('damaged');
  await add('source-changed');
  await add('misfiled', 'elsewhere');
  cc.data.photos.push({ id: 'missing', project_id: project });
  const storage = getStorage();
  const original = storage.get.bind(storage);
  vi.spyOn(storage, 'get').mockImplementation(async key => {
    const bytes = await original(key);
    return bytes?.equals(imageBytes('damaged', 'original')) ? Buffer.alloc(bytes.length) : bytes;
  });
  setCompanyCamFetch(async (url, init) => url.endsWith('/source-changed/original.jpg')
    ? new Response(new Uint8Array(imageBytes('source-changed', 'original').length)) : cc.fetch(url, init));
  const first = await auditOriginals(db);
  expect(first).toMatchObject({ failed: 4, verified: 0, checked: 4, complete: false });
  expect(await auditOriginals(db, first.next)).toMatchObject({ complete: false, error: 'global_mismatch' });
});

it('detects global-only records and altered local pointers after an otherwise successful batch', async () => {
  await add('a');
  const first = await auditOriginals(db);
  expect(first.verified).toBe(1);
  cc.data.photos.push({ id: 'invisible', project_id: 'unlisted' });
  expect((await auditOriginals(db, first.next)).error).toBe('global_mismatch');
  await db.update(files).set({ sha256: 'unexpected' });
  expect((await auditOriginals(db, first.next)).error).toBe('inventory_changed');
});

it('rejects an unrecognized project and never sends a token or downloads from a substituted host', async () => {
  await add('private-photo');
  cc.data.projects.push({ id: 'extra', name: 'Private name' });
  expect((await auditOriginals(db)).error).toBe('project_mismatch');
  cc.data.projects.pop();
  const urls: string[] = [];
  setCompanyCamFetch(async (url, init) => {
    urls.push(url);
    const res = await cc.fetch(url, init);
    if (!url.includes('/photos?')) return res;
    const data = await res.json();
    data[0].uris = [{ type: 'original', uri: 'https://other.invalid/private-image?a=b' }];
    return Response.json(data);
  });
  await startOriginalAudit(db);
  for (let n = 0; n < 3; n++) await tickOriginalAudit(db);
  const status = await originalAuditStatus(db);
  expect(status).toMatchObject({ status: 'failed', error: 'source_unavailable', verified: 0 });
  expect(JSON.stringify(status)).not.toMatch(/other.invalid|private-|token/);
  expect(urls.every(url => url.startsWith('https://api.companycam.com/v2/'))).toBe(true);
});

it('uses the full recovery roster, including status-only archives beyond a short first page', async () => {
  await add('a');
  cc.data.projects[0] = { id: project, name: 'Archive', status: 'archived' };
  cc.data.projects.push({ id: 'extra', name: 'Other archive', status: 'archived' });
  setCompanyCamFetch(async (url, init) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/projects')) u.searchParams.set('per_page', '1');
    return cc.fetch(u.toString(), init);
  });
  expect((await auditOriginals(db)).error).toBe('project_mismatch');
  await db.insert(companycamProjects).values({ ccId: 'extra', archived: true, decision: 'unassigned' });
  const first = await auditOriginals(db);
  expect(first.verified).toBe(1);
  const second = await auditOriginals(db, first.next);
  expect((await auditOriginals(db, second.next)).complete).toBe(true);
  expect(cc.calls.some(c => c.includes('status=active'))).toBe(false);
});
