import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { companycamConnection, companycamProjects, companycamRuns, files, photos } from '@shared/schema';
import { photoArchiveReceipt, auditOriginals, originalAuditStatus, startOriginalAudit, tickOriginalAudit } from '../../server/datamove/companycam/original-audit';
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
  expect(cc.calls.some(c => c.includes('after='))).toBe(true);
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
  expect(status).toMatchObject({ diagnostic: 'original_unrecognized_image_host' });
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

it('keeps four workers busy when one original lags without exceeding four concurrent downloads', async () => {
  for (let i = 0; i < 7; i++) await add('photo-' + i);
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  let active = 0, peak = 0, starts = 0, overlapped = false;
  const fallback = setTimeout(release, 2000);
  setCompanyCamFetch(async (url, init) => {
    if (new URL(url).hostname !== 'static.companycam.com') return cc.fetch(url, init);
    peak = Math.max(peak, ++active);
    try {
      if (++starts === 1) await slow;
      else if (starts === 5) {
        overlapped = active > 1;
        release();
      }
      return await cc.fetch(url, init);
    } finally { active--; }
  });
  try {
    expect((await auditOriginals(db)).verified).toBe(7);
    expect(peak).toBe(4);
    expect(overlapped).toBe(true);
  } finally { clearTimeout(fallback); release(); }
});

it.each(['api', 'image'])('honors %s Retry-After across ticks without advancing the page', async kind => {
  await add('cooldown');
  let now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  let calls = 0, limited = false;
  setCompanyCamFetch(async (url, init) => {
    calls++;
    if (!limited && (kind === 'api' || url.endsWith('original.jpg'))) {
      limited = true;
      return new Response(null, { status: 429, headers: { 'Retry-After': '90' } });
    }
    return cc.fetch(url, init);
  });
  await startOriginalAudit(db);
  const delayed = await tickOriginalAudit(db);
  expect(delayed).toMatchObject({ status: 'running', error: 'source_unavailable', checked: 0 });
  const attempts = calls;
  now += 89_000;
  expect(await tickOriginalAudit(db)).toEqual(delayed);
  expect(calls).toBe(attempts);
  now += 2000;
  expect(await tickOriginalAudit(db)).toMatchObject({ verified: 1, checked: 1, error: null });
  expect((await tickOriginalAudit(db)).status).toBe('verified');
});

it('retains the last complete page through an outage and resumes without skipping interrupted originals', async () => {
  for (let i = 0; i < 22; i++) await add('photo-' + String(i).padStart(2, '0'));
  await startOriginalAudit(db);
  const first = await tickOriginalAudit(db);
  expect(first.verified).toBe(20);
  cc.brokenOriginals.set('photo-21', 403);
  for (let attempt = 0; attempt < 3; attempt++) await tickOriginalAudit(db);
  expect(await originalAuditStatus(db)).toMatchObject({ status: 'failed', verified: 20, checked: 20 });
  cc.brokenOriginals.clear();
  expect(await startOriginalAudit(db)).toMatchObject({ status: 'running', startedAt: first.startedAt, verified: 20 });
  expect(await tickOriginalAudit(db)).toMatchObject({ checked: 22, verified: 22, failed: 0 });
  expect((await tickOriginalAudit(db)).status).toBe('verified');
  expect(cc.calls.filter(c => c.endsWith('/photo-00/original.jpg'))).toHaveLength(1);
  expect(cc.calls.filter(c => c.endsWith('/photo-21/original.jpg'))).toHaveLength(4);
});

it('shows the archive receipt only after verification and disconnection, until a new transfer', async () => {
  vi.stubEnv('COMPANYCAM_ACCESS_TOKEN', undefined);
  resetEnvCache();
  expect(await photoArchiveReceipt(db)).toBeNull();
  vi.stubEnv('COMPANYCAM_ACCESS_TOKEN', FAKE_TOKEN);
  resetEnvCache();
  await add('one');
  await startOriginalAudit(db);
  await tickOriginalAudit(db);
  const last = await tickOriginalAudit(db);
  expect(last.status).toBe('verified');
  expect(await photoArchiveReceipt(db)).toBeNull();
  vi.stubEnv('COMPANYCAM_ACCESS_TOKEN', undefined);
  resetEnvCache();
  await db.insert(companycamConnection).values({ id: 'companycam', sealedToken: 'unreadable' });
  expect(await photoArchiveReceipt(db)).toBeNull();
  await db.update(companycamConnection).set({ sealedToken: null });
  expect(await photoArchiveReceipt(db)).toEqual({ verified: 1, projects: 1, checkedAt: last.updatedAt });
  await db.insert(companycamRuns).values({ mode: 'import' });
  expect(await photoArchiveReceipt(db)).toBeNull();
  await db.update(companycamRuns).set({ status: 'done', updatedAt: new Date(Date.now() + 1000) });
  expect(await photoArchiveReceipt(db)).toBeNull();
});
