// Photos (docs/features/photos.md, PHO-xxx): savePhoto's contract with the CompanyCam importer, uploads from the
// app (idempotent per clientId), who may see and change what (technician scope), markup that never touches the
// original, soft delete and restore, the zip download, filters, moving photos and the bot tools.
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import sharp from 'sharp';
import { eq, sql } from 'drizzle-orm';
import { accountingLinks, customers, files, photos, invoices, invoiceMilestones, projects, properties, userPermissionOverrides } from '@shared/schema';
import { frameHeader, VIDEO_MAX_BYTES, VIDEO_PART_BYTES } from '@shared/photos';
import { purgeVideoParts } from '../../server/photos/video';
import { getStorage, setStorage } from '../../server/platform/files';
import { imageSize, photoExists, savePhoto } from '../../server/photos/api';
import { parseExif } from '../../client/src/pages/photos/exif';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

type Agent = Awaited<ReturnType<typeof loggedIn>>;

const jpeg = (w: number, h: number, color = { r: 200, g: 40, b: 40 }) => sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg({ quality: 80 }).toBuffer();

beforeEach(async () => {
  await resetDb();
});

async function setup() {
  const admin = await createUser({ email: 'ben@example.com', role: 'admin', name: 'Ben Admin' });
  const pm = await createUser({ email: 'mike@example.com', role: 'project_manager', name: 'Mike Manager' });
  const tech = await createUser({ email: 'jules@example.com', role: 'technician', name: 'Jules Tech' });
  const tech2 = await createUser({ email: 'alman@example.com', role: 'technician', name: 'Alman Tech' });
  const va = await createUser({ email: 'val@example.com', role: 'virtual_assistant', name: 'Val Assistant' });
  const [c] = await db.insert(customers).values({ displayName: 'Emil Smith' }).returning();
  const [c2] = await db.insert(customers).values({ displayName: 'Rosa Diaz' }).returning();
  const [j] = await db.insert(projects).values({ customerId: c!.id, name: 'Kitchen and theater', number: 'P-68', priceCents: 2_500_000 }).returning();
  const [j2] = await db.insert(projects).values({ customerId: c!.id, name: 'Patio speakers', number: 'P-69' }).returning();
  const [j3] = await db.insert(projects).values({ customerId: c2!.id, name: 'Office rack', number: 'P-70' }).returning();
  return {
    admin, pm, tech, tech2, va, customer: c!, customer2: c2!, job: j!, job2: j2!, job3: j3!,
    ben: await loggedIn('ben@example.com'), mike: await loggedIn('mike@example.com'), jules: await loggedIn('jules@example.com'),
    alman: await loggedIn('alman@example.com'), val: await loggedIn('val@example.com'),
  };
}

async function upload(a: Agent, meta: Record<string, unknown>, parts?: Array<{ name: string; data: Buffer; type?: string }>) {
  const ps = parts ?? [
    { name: 'original', data: await jpeg(1200, 900) },
    { name: 'display', data: await jpeg(800, 600) },
    { name: 'thumbnail', data: await jpeg(400, 300) },
  ];
  const body = Buffer.concat([
    Buffer.from(frameHeader({ clientId: randomUUID(), jobId: null, customerId: null, takenAt: null, ...meta, parts: ps.map((p) => ({ name: p.name, type: p.type ?? 'image/jpeg', size: p.data.length })) })),
    ...ps.map((p) => p.data),
  ]);
  return a.post('/api/photos/upload').set('Content-Type', 'application/octet-stream').send(body);
}

const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

describe('PHO-001..004 savePhoto (the importer contract)', () => {
  it('stores the files and the row once per (source, sourceRef), fills the job’s customer and reads the size', async () => {
    const s = await setup();
    const original = await jpeg(640, 480);
    const input = {
      jobId: s.job.id, customerId: null, takenAt: new Date('2025-06-01T14:30:00Z'), takenByName: 'Jules (CompanyCam)',
      caption: 'Rack before', tags: ['Rack', 'before', 'rack'], lat: 40.1, lng: -75.2, source: 'companycam' as const, sourceRef: 'companycam:photo:123',
      original: { data: original, contentType: 'image/jpeg' }, thumbnail: { data: await jpeg(200, 150), contentType: 'image/jpeg' }, extra: { comments: ['Nice'] },
    };
    expect(await photoExists(db, 'companycam', 'companycam:photo:123')).toBe(false);
    const first = await savePhoto(db, input);
    expect(first.created).toBe(true);
    const filesAfterFirst = (await db.select().from(files)).length;
    const second = await savePhoto(db, input);
    expect(second).toEqual({ photoId: first.photoId, created: false });
    expect((await db.select().from(files)).length).toBe(filesAfterFirst);
    expect(await photoExists(db, 'companycam', 'companycam:photo:123')).toBe(true);
    // Concurrent calls still store one photo.
    const [a, b] = await Promise.all([savePhoto(db, { ...input, sourceRef: 'companycam:photo:124' }), savePhoto(db, { ...input, sourceRef: 'companycam:photo:124' })]);
    expect(a.photoId).toBe(b.photoId);
    expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
    expect((await db.select().from(photos).where(eq(photos.sourceRef, 'companycam:photo:124')))).toHaveLength(1);

    const [row] = await db.select().from(photos).where(eq(photos.id, first.photoId));
    expect(row).toMatchObject({ customerId: s.customer.id, width: 640, height: 480, tags: ['rack', 'before'], caption: 'Rack before', source: 'companycam', takenByName: 'Jules (CompanyCam)' });
    expect(row!.displayFileId).toBeNull();
    expect(row!.thumbFileId).not.toBeNull();
    // A customer photo with no job.
    const loose = await savePhoto(db, { ...input, jobId: null, customerId: s.customer2.id, sourceRef: null });
    expect(loose.created).toBe(true);
    await expect(savePhoto(db, { ...input, jobId: randomUUID(), sourceRef: 'x' })).rejects.toThrow(/job/);
    expect(imageSize(Buffer.from('nope'))).toBeNull();
  });
});

describe('PHO-010..015 uploads from the app', () => {
  it('a technician uploads a photo with its copies; a retry with the same clientId does not store it twice', async () => {
    const s = await setup();
    const clientId = randomUUID();
    const meta = { clientId, jobId: s.job.id, takenAt: '2026-12-10T15:04:05.000Z', lat: 40.0, lng: -75.0, caption: 'Rough-in' };
    const first = await upload(s.jules, meta);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.photo).toMatchObject({ jobId: s.job.id, jobName: 'Kitchen and theater', customerId: s.customer.id, customerName: 'Emil Smith', takenByName: 'Jules Tech', caption: 'Rough-in', width: 1200, height: 900, canEdit: true, source: 'app' });
    expect(JSON.stringify(first.body)).not.toMatch(/price|cents/i);
    const again = await upload(s.jules, meta);
    expect(again.status).toBe(200);
    expect(again.body.photo.id).toBe(first.body.photo.id);
    expect((await db.select().from(photos))).toHaveLength(1);

    // The copies are served through the server, each with the right size.
    const id = first.body.photo.id;
    for (const [variant, width] of [['thumb', 400], ['display', 800], ['original', 1200]] as const) {
      const img = await s.mike.get(`/api/photos/${id}/image/${variant}`).buffer(true).parse(binary);
      expect(img.status).toBe(200);
      expect(img.headers['content-type']).toBe('image/jpeg');
      expect(imageSize(img.body as Buffer)!.width).toBe(width);
    }
    expect((await s.mike.get(`/api/photos/${id}/image/annotated`)).status).toBe(404);
    // Not signed in: nothing.
    expect((await request(app).get(`/api/photos/${id}/image/thumb`)).status).toBe(401);

    // A photo with no EXIF time is dated now; one needs a job or a customer; no documents.
    const now = await upload(s.jules, { customerId: s.customer2.id });
    expect(now.status).toBe(201);
    expect(Math.abs(new Date(now.body.photo.takenAt).getTime() - Date.now())).toBeLessThan(60_000);
    expect(now.body.photo.jobId).toBeNull();
    expect((await upload(s.jules, {})).status).toBe(400);
    expect((await upload(s.jules, { jobId: s.job.id }, [{ name: 'original', data: Buffer.from('%PDF-1.4'), type: 'application/pdf' }])).status).toBe(400);
    const cut = Buffer.concat([Buffer.from(frameHeader({ clientId: randomUUID(), jobId: s.job.id, customerId: null, takenAt: null, parts: [{ name: 'original', type: 'image/jpeg', size: 5000 }] })), Buffer.alloc(100)]);
    expect((await s.jules.post('/api/photos/upload').set('Content-Type', 'application/octet-stream').send(cut)).status).toBe(400);
  });
});

describe('In-app camera uploads', () => {
  const markup = { v: 2, shapes: [{ t: 'text', x: 0.2, y: 0.3, c: '#ffffff', w: 0.008, text: 'Speaker' }] };
  // Synthetic container markers exercise upload validation without requiring a camera or encoder.
  const clips = [
    { type: 'video/mp4', ext: 'mp4', data: Buffer.from('000000186674797069736f6d0000020069736f6d6d7034310000001c6d6f6f760000001468646c72000000000000000076696465000000096d64617400', 'hex') },
    { type: 'video/webm', ext: 'webm', data: Buffer.from('1a45dfa3874282847765626d18538067ff8381018685565f5650381f43b6758100', 'hex') },
  ];

  it('keeps the caption, original, editable text and rendered image together on upload and retry', async () => {
    const s = await setup();
    const meta = { clientId: randomUUID(), jobId: s.job.id, caption: 'Living room', markup };
    const original = { name: 'original', data: await jpeg(640, 480) };
    const annotated = { name: 'annotated', data: await jpeg(640, 480, { r: 255, g: 255, b: 255 }) };
    expect((await upload(s.jules, meta, [original])).status).toBe(400);
    expect((await upload(s.jules, { jobId: s.job.id }, [original, annotated])).status).toBe(400);
    expect((await upload(s.jules, { ...meta, markup: { v: 2, shapes: [] } }, [original, annotated])).status).toBe(400);
    const saved = await upload(s.jules, meta, [original, annotated]);
    expect(saved.status).toBe(201);
    const photo = saved.body.photo;
    expect(photo).toMatchObject({ caption: meta.caption, hasMarkup: true });
    expect((await s.jules.get(`/api/photos/${photo.id}`)).body.markup).toEqual(markup);
    expect((await s.jules.get(photo.urls.original).buffer(true).parse(binary)).body).toEqual(original.data);
    expect((await s.jules.get(photo.urls.annotated).buffer(true).parse(binary)).body).toEqual(annotated.data);
    expect((await upload(s.jules, meta, [original, annotated])).status).toBe(200);
    expect(await db.select().from(files)).toHaveLength(2);
  });

  it.each(clips)('serves private $type clips, JPEG posters and byte ranges and preserves download extensions', async ({ type, ext, data }) => {
    const s = await setup();
    const display = await jpeg(480, 360);
    const thumb = await jpeg(120, 90);
    const saved = await upload(s.jules, { jobId: s.job.id, durationMs: 1600, caption: 'Rack' }, [
      { name: 'original', data, type: type + ';codecs=test' }, { name: 'display', data: display }, { name: 'thumbnail', data: thumb },
    ]);
    expect(saved.status).toBe(201);
    const { id, urls } = saved.body.photo;
    expect((await s.jules.get(`/api/photos?jobId=${s.job.id}`)).body.photos[0]).toMatchObject({
      id, videoType: type, durationMs: 1600, width: 480, height: 360, hasMarkup: false,
    });
    expect((await s.jules.get(urls.thumb).buffer(true).parse(binary)).body).toEqual(thumb);
    expect((await s.jules.get(urls.display).buffer(true).parse(binary)).body).toEqual(display);
    expect((await request(app).get(urls.original).set('Range', 'bytes=0-1')).status).toBe(401);
    const probe = await s.jules.get(urls.original).set('Range', 'bytes=0-1').buffer(true).parse(binary);
    expect(probe.status).toBe(206);
    expect(probe.headers).toMatchObject({ 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes 0-1/${data.length}`, 'content-length': '2' });
    expect(probe.body).toEqual(data.subarray(0, 2));
    const beyond = await s.jules.get(urls.original).set('Range', `bytes=${data.length}-`);
    expect(beyond.status).toBe(416);
    expect(beyond.headers['content-range']).toBe(`bytes */${data.length}`);
    const file = await s.jules.get(urls.original).query({ download: 1 }).buffer(true).parse(binary);
    expect(file.headers['content-disposition']).toContain(`Rack-original.${ext}`);
    expect(file.body).toEqual(data);
    const zip = await JSZip.loadAsync((await s.jules.get(`/api/photos/zip?ids=${id}`).buffer(true).parse(binary)).body);
    expect(await zip.file(new RegExp(`[.]${ext}$`))[0]!.async('nodebuffer')).toEqual(data);

    const frame = frameHeader({ markup, parts: [{ name: 'annotated', type: 'image/jpeg', size: display.length }] });
    expect((await s.jules.put(`/api/photos/${id}/markup`).set('Content-Type', 'application/octet-stream').send(Buffer.concat([frame, display]))).status).toBe(400);
    expect((await s.jules.delete(`/api/photos/${id}/markup`)).status).toBe(400);
  });

  it('resumes a five-minute video above 4 MB, verifies ownership and saves a single complete clip', async () => {
    const s = await setup();
    const clientId = randomUUID();
    const url = `/api/photos/video/${clientId}`;
    const data = Buffer.concat([clips[0]!.data, Buffer.alloc(5 * 1024 * 1024, 7)]);
    const meta = { clientId, jobId: s.job.id, durationMs: 300_000, video: { type: 'video/mp4', size: data.length } };
    const posters = [{ name: 'display', data: await jpeg(640, 480) }, { name: 'thumbnail', data: await jpeg(200, 150) }];
    const send = (a: Agent, index: number, bytes: Buffer) => a.put(`${url}/${index}`).set('Content-Type', 'application/octet-stream').send(bytes);
    expect((await send(s.val, 0, data.subarray(0, 30))).status).toBe(403);
    expect((await send(s.jules, 0, data.subarray(0, VIDEO_PART_BYTES + 1))).status).toBe(413);
    expect((await send(s.jules, 22, data.subarray(0, 30))).status).toBe(400);
    expect((await send(s.jules, 0, data.subarray(0, VIDEO_PART_BYTES))).status).toBe(204);
    expect((await send(s.jules, 0, data.subarray(0, VIDEO_PART_BYTES))).status).toBe(204);
    expect((await send(s.jules, 0, Buffer.from('different'))).status).toBe(409);
    expect((await upload(s.jules, meta, posters)).status).toBe(400);
    expect((await s.alman.get(url)).body.received).toEqual([]);
    await s.alman.delete(url).expect(204);
    expect((await s.jules.get(url)).body.received).toEqual([0]);
    expect((await send(s.jules, 1, data.subarray(VIDEO_PART_BYTES))).status).toBe(204);
    expect((await upload(s.alman, meta, posters)).status).toBe(400);
    expect((await upload(s.jules, { ...meta, durationMs: 300_001 }, posters)).status).toBe(400);
    expect((await upload(s.jules, { ...meta, video: { ...meta.video, size: VIDEO_MAX_BYTES + 1 } }, posters)).status).toBe(400);
    expect((await upload(s.jules, { ...meta, video: { ...meta.video, size: data.length - 1 } }, posters)).status).toBe(400);
    expect(await db.select().from(files)).toHaveLength(2);
    const saved = await upload(s.jules, meta, posters);
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const { id, urls } = saved.body.photo;
    expect(saved.body.photo).toMatchObject({ videoType: 'video/mp4', durationMs: 300_000 });
    expect((await s.jules.get(url)).body.photo.id).toBe(id);
    expect((await upload(s.jules, meta, posters)).status).toBe(200);
    expect(await db.select().from(files)).toHaveLength(3);
    const probe = await s.jules.get(urls.original).set('Range', 'bytes=-20').buffer(true).parse(binary);
    expect(probe.status).toBe(206);
    expect(probe.body).toEqual(data.subarray(-20));
    const file = await s.jules.get(urls.original).query({ download: 1 }).buffer(true).parse(binary);
    expect(file.status).toBe(200);
    expect(data.equals(file.body)).toBe(true);
    const storage = getStorage();
    try {
      setStorage({ ...storage, signedReadUrl: async () => 'https://private.invalid/temporary-clip' });
      await request(app).get(urls.original).expect(401);
      const playback = await s.jules.get(urls.original).expect(302);
      expect(playback.headers.location).toBe('https://private.invalid/temporary-clip');
      expect(playback.headers['cache-control']).toContain('no-store');
    } finally { setStorage(storage); }
  });

  it('removes cancelled and abandoned video parts without touching stored photos or active uploads', async () => {
    const s = await setup();
    await upload(s.jules, { jobId: s.job.id });
    const send = async () => {
      const url = `/api/photos/video/${randomUUID()}`;
      await s.jules.put(url + '/0').set('Content-Type', 'application/octet-stream').send(clips[0]!.data).expect(204);
      return url;
    };
    const stale = await send();
    const [part] = await db.update(files).set({ createdAt: new Date(0) }).where(eq(files.module, 'photo-video-part')).returning();
    const active = await send();
    await purgeVideoParts(db, new Date(Date.now() - 864e5));
    expect(await getStorage().get(part!.storageKey)).toBeNull();
    expect((await s.jules.get(stale)).body.received).toEqual([]);
    expect((await s.jules.get(active)).body.received).toEqual([0]);
    await s.jules.delete(active).expect(204);
    expect(await db.select().from(files)).toHaveLength(3);
  });

  it('rejects missing or bogus clips, posters, duplicate parts and misplaced video bytes before writing files', async () => {
    const s = await setup();
    const meta = { jobId: s.job.id, durationMs: 1500 };
    const original = { name: 'original', ...clips[0]! };
    const display = { name: 'display', data: await jpeg(640, 480) };
    const thumbnail = { name: 'thumbnail', data: await jpeg(160, 120) };
    const parts = [original, display, thumbnail];
    expect((await upload(s.jules, { jobId: s.job.id }, parts)).status).toBe(400);
    expect((await upload(s.jules, { ...meta, markup }, parts)).status).toBe(400);
    expect((await upload(s.jules, meta, [original, display])).status).toBe(400);
    expect((await upload(s.jules, meta, [original, thumbnail, { ...display, data: Buffer.from('no poster') }])).status).toBe(400);
    expect((await upload(s.jules, meta, [{ ...original, data: display.data }, display, thumbnail])).status).toBe(400);
    expect((await upload(s.jules, meta, [{ ...original, type: 'video/webm' }, display, thumbnail])).status).toBe(400);
    expect((await upload(s.jules, meta, [...parts, thumbnail])).status).toBe(400);
    expect((await upload(s.jules, { jobId: s.job.id }, [{ ...display, name: 'original' }, { ...original, name: 'display' }])).status).toBe(400);
    expect(await db.select().from(files)).toHaveLength(0);
  });
});

describe('PHO-040..045 permissions', () => {
  it('technicians take and see photos and edit only their own; project managers edit all; only admins delete and restore', async () => {
    const s = await setup();
    const mine = (await upload(s.jules, { jobId: s.job.id, caption: 'Mine' })).body.photo;
    const theirs = (await upload(s.alman, { jobId: s.job.id, caption: 'Alman’s' })).body.photo;

    // Virtual assistants (Photos view) see but do not add.
    expect((await s.val.get(`/api/photos?jobId=${s.job.id}`)).body.total).toBe(2);
    expect((await upload(s.val, { jobId: s.job.id })).status).toBe(403);
    expect((await s.val.patch(`/api/photos/${mine.id}`).send({ caption: 'x' })).status).toBe(403);

    // Technicians: their own caption and tags, not someone else's.
    const list = (await s.jules.get(`/api/photos?jobId=${s.job.id}`)).body;
    expect(list.photos.find((p: { id: string }) => p.id === mine.id).canEdit).toBe(true);
    expect(list.photos.find((p: { id: string }) => p.id === theirs.id).canEdit).toBe(false);
    expect(list.permissions).toEqual({ take: true, delete: false });
    const edited = await s.jules.patch(`/api/photos/${mine.id}`).send({ caption: 'Mine, edited', tags: ['Rack', ' rack ', 'Before'] });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ caption: 'Mine, edited', tags: ['rack', 'before'] });
    expect((await s.jules.patch(`/api/photos/${theirs.id}`).send({ caption: 'nope' })).status).toBe(403);
    expect((await s.jules.delete(`/api/photos/${mine.id}`)).status).toBe(403);
    // Project managers edit everyone's, but do not delete.
    expect((await s.mike.patch(`/api/photos/${theirs.id}`).send({ caption: 'Checked by Mike' })).status).toBe(200);
    expect((await s.mike.delete(`/api/photos/${theirs.id}`)).status).toBe(403);

    // A technician whose Customers access is taken away cannot see jobs, so not their photos either.
    await db.insert(userPermissionOverrides).values({ userId: s.tech.id, module: 'crm', level: 'none' });
    const blocked = await loggedIn('jules@example.com');
    expect((await blocked.get(`/api/photos?jobId=${s.job.id}`)).status).toBe(403);
    expect((await blocked.get(`/api/photos/${mine.id}/image/thumb`)).status).toBe(403);
    expect((await upload(blocked, { jobId: s.job.id })).status).toBe(403);
    // Photos "none" hides them as well.
    await db.insert(userPermissionOverrides).values({ userId: s.tech2.id, module: 'photos', level: 'none' });
    expect((await (await loggedIn('alman@example.com')).get('/api/photos')).status).toBe(403);

    // Soft delete: gone for everyone else, admins see it under "deleted" and restore it.
    expect((await s.ben.delete(`/api/photos/${theirs.id}`)).status).toBe(200);
    expect((await s.mike.get(`/api/photos?jobId=${s.job.id}`)).body.total).toBe(1);
    expect((await s.mike.get(`/api/photos/${theirs.id}`)).status).toBe(404);
    expect((await s.mike.get(`/api/photos/${theirs.id}/image/thumb`)).status).toBe(404);
    expect((await s.mike.get('/api/photos?deleted=1')).status).toBe(403);
    const deleted = (await s.ben.get('/api/photos?deleted=1')).body;
    expect(deleted.photos.map((p: { id: string }) => p.id)).toEqual([theirs.id]);
    expect(deleted.photos[0].deletedAt).not.toBeNull();
    expect((await s.ben.patch(`/api/photos/${theirs.id}`).send({ caption: 'x' })).status).toBe(403);
    expect((await s.ben.post(`/api/photos/${theirs.id}/restore`)).status).toBe(200);
    expect((await s.mike.get(`/api/photos?jobId=${s.job.id}`)).body.total).toBe(2);
    expect((await s.jules.post(`/api/photos/${theirs.id}/restore`)).status).toBe(403);
    // The files stay (soft delete).
    expect((await db.select().from(files).where(eq(files.module, 'photos'))).length).toBeGreaterThanOrEqual(6);
  });
});

describe('PHO-031..035 markup', () => {
  it('saves the drawing and a flattened copy, keeps the original as it was, replaces and clears the drawing', async () => {
    const s = await setup();
    const original = await jpeg(1200, 900, { r: 10, g: 120, b: 10 });
    const photo = (await upload(s.jules, { jobId: s.job.id }, [{ name: 'original', data: original }])).body.photo;
    const markup = { v: 1, shapes: [
      { t: 'pen', c: '#ef4444', w: 0.008, pts: [0.1, 0.1, 0.2, 0.25, 0.3, 0.3] },
      { t: 'arrow', c: '#facc15', w: 0.008, x1: 0.5, y1: 0.5, x2: 0.7, y2: 0.6 },
      { t: 'text', c: '#ffffff', w: 0.008, x: 0.2, y: 0.8, text: 'Rack here' },
    ] };
    const save = async (a: Agent, m: unknown, data: Buffer) => a.put(`/api/photos/${photo.id}/markup`).set('Content-Type', 'application/octet-stream')
      .send(Buffer.concat([Buffer.from(frameHeader({ markup: m, parts: [{ name: 'annotated', type: 'image/jpeg', size: data.length }] })), data]));
    const render1 = await jpeg(1200, 900, { r: 250, g: 0, b: 0 });
    expect((await save(s.alman, markup, render1)).status).toBe(403); // not his photo
    const saved = await save(s.jules, markup, render1);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.hasMarkup).toBe(true);
    expect(saved.body.markup).toEqual(markup);
    expect(saved.body.urls.annotated).toMatch(/\/annotated\?v=/);
    const orig = await s.jules.get(`/api/photos/${photo.id}/image/original`).buffer(true).parse(binary);
    expect(Buffer.compare(orig.body as Buffer, original)).toBe(0);
    const ann = await s.jules.get(`/api/photos/${photo.id}/image/annotated`).buffer(true).parse(binary);
    expect(Buffer.compare(ann.body as Buffer, render1)).toBe(0);

    // Edited again: a new file, the old render removed; a bad drawing is refused.
    const render2 = await jpeg(1200, 900, { r: 0, g: 0, b: 250 });
    const again = await save(s.mike, { v: 1, shapes: [markup.shapes[0]] }, render2);
    expect(again.status).toBe(200);
    expect(again.body.urls.annotated).not.toBe(saved.body.urls.annotated);
    expect((await db.select().from(files).where(eq(files.entityId, photo.id)))).toHaveLength(2); // original + one render
    expect((await save(s.jules, { v: 1, shapes: [{ t: 'blob' }] }, render2)).status).toBe(400);

    const cleared = await s.jules.delete(`/api/photos/${photo.id}/markup`);
    expect(cleared.body).toMatchObject({ hasMarkup: false, markup: null });
    expect((await db.select().from(files).where(eq(files.entityId, photo.id)))).toHaveLength(1);
    const after = await s.jules.get(`/api/photos/${photo.id}/image/original`).buffer(true).parse(binary);
    expect(Buffer.compare(after.body as Buffer, original)).toBe(0);
  });
});

describe('PHO-036 crop and rotate', () => {
  it('keeps the turn and the crop with the shapes; an edit that changes nothing is refused', async () => {
    const s = await setup();
    const photo = (await upload(s.jules, { jobId: s.job.id }, [{ name: 'original', data: await jpeg(1200, 900) }])).body.photo;
    const save = async (m: unknown, data: Buffer) => s.jules.put(`/api/photos/${photo.id}/markup`).set('Content-Type', 'application/octet-stream')
      .send(Buffer.concat([Buffer.from(frameHeader({ markup: m, parts: [{ name: 'annotated', type: 'image/jpeg', size: data.length }] })), data]));
    const render = await jpeg(450, 600);
    const edit = { v: 2, shapes: [], rotate: 90, crop: { x: 0.1, y: 0, w: 0.5, h: 1 } };
    const saved = await save(edit, render);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ hasMarkup: true, markup: edit });
    expect((await save({ v: 2, shapes: [], rotate: 0, crop: { x: 0, y: 0, w: 1, h: 1 } }, render)).status).toBe(400);
    expect((await save({ v: 2, shapes: [], rotate: 45 }, render)).status).toBe(400);
    expect((await save({ v: 2, shapes: [], crop: { x: 0.8, y: 0, w: 0.5, h: 1 } }, render)).status).toBe(400);
  });
});

describe('PHO-100..105 projects (the Photos home)', () => {
  it('matches published D-Tools projects by client across folders, ignoring proposals and unpublished projects', async () => {
    const s = await setup();
    await db.update(customers).set({ dtoolsId: 'dt-emil' }).where(eq(customers.id, s.customer.id));
    await upload(s.mike, { jobId: s.job.id });
    await upload(s.mike, { customerId: s.customer.id });
    await upload(s.mike, { customerId: s.customer2.id });
    const ids = async (scope: string) => (await s.val.get('/api/photos/projects?scope=' + scope).expect(200))
      .body.projects.map((p: { customerId: string }) => p.customerId).sort();
    await db.execute(sql`insert into proposals.dt_history(kind, source_id, parent_id, payload, published) values
      ('opportunity', 'opp', 'dt-emil', 'test', true), ('quote','q','opp','test',true),
      ('project','p','dt-emil','test',false)`);
    expect(await ids('worked')).toEqual([]);
    await db.execute(sql`update proposals.dt_history set published = true where kind = 'project'`);
    expect(await ids('worked')).toEqual([s.customer.id, s.customer.id]);
    expect(await ids('consultations')).toEqual([s.customer2.id]);
    // A verified local client link can also connect a project without a CRM source ID.
    await db.execute(sql`insert into proposals.tenants(id,name,company,revision,created_at,updated_at)
      values ('protech','Test','{}',1,'','') on conflict do nothing`);
    await db.execute(sql`insert into proposals.clients(id,tenant_id,name,customer_id,rev,created_at,updated_at)
      values ('cl2','protech','Rosa',${s.customer2.id},1,'','')`);
    await db.execute(sql`insert into proposals.dt_history(kind,source_id,parent_id,local_id,payload,published) values
      ('client','dt-rosa',null,'cl2','test',true), ('project','p2','dt-rosa',null,'test',true)`);
    expect(await ids('consultations')).toEqual([]);
    expect(await ids('worked')).toHaveLength(3);
  });

  it('requires a non-void QuickBooks invoice link and keeps billing data private', async () => {
    const s = await setup();
    await upload(s.mike, { customerId: s.customer.id });
    const [bill] = await db.insert(invoices).values({ customerId: s.customer.id, kind: 'service', amountCents: 500,
      label: 'Service', sourceKey: 'service-1', number: 'INV-5555', payToken: randomUUID(), status: 'paid' }).returning();
    const [link] = await db.insert(accountingLinks).values({localType: 'invoice', localId: bill!.id,
      qboType: 'Invoice', qboId: '5555', state: 'voided'}).returning();
    const worked = async () => (await s.val.get('/api/photos/projects?scope=worked').expect(200)).body;
    expect((await worked()).total).toBe(0);
    await db.update(accountingLinks).set({state:'active'}).where(eq(accountingLinks.id, link!.id));
    const result = await worked();
    expect(result.total).toBe(1);
    expect(JSON.stringify(result)).not.toMatch(/INV-5555|invoice|cents|balance/i);
    await db.update(invoices).set({status:'void'}).where(eq(invoices.id, bill!.id));
    expect((await worked()).total).toBe(0);
  });

  it('groups photos by job, by customer with no job and unassigned, with cover, count, last photo, address, search and sort', async () => {
    const s = await setup();
    await db.insert(properties).values({ customerId: s.customer.id, address1: '12 Orchard Ln', city: 'Doylestown' });
    const a = (await upload(s.jules, { jobId: s.job.id, takenAt: '2026-12-01T15:00:00.000Z' })).body.photo;
    const b = (await upload(s.jules, { jobId: s.job.id, takenAt: '2026-12-03T15:00:00.000Z', tags: ['rack'] })).body.photo;
    await upload(s.mike, { jobId: s.job3.id, takenAt: '2026-11-20T15:00:00.000Z' });
    const c = (await upload(s.mike, { customerId: s.customer2.id, takenAt: '2026-12-05T15:00:00.000Z' })).body.photo;
    const gone = (await upload(s.mike, { jobId: s.job2.id, takenAt: '2026-12-09T15:00:00.000Z' })).body.photo;
    await s.ben.delete(`/api/photos/${gone.id}`); // deleted photos do not count, so Patio speakers has none
    // An orphan (its customer was removed).
    await db.update(photos).set({ customerId: null, jobId: null }).where(eq(photos.id, a.id));

    const list = await s.val.get('/api/photos/projects');
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.totals).toEqual({ photos: 4, noJob: 2 });
    const keys = list.body.projects.map((x: { key: string }) => x.key);
    expect(keys).toEqual([`customer-${s.customer2.id}`, `job-${s.job.id}`, 'none', `job-${s.job3.id}`]); // newest photo first
    const theater = list.body.projects[1];
    expect(theater).toMatchObject({ kind: 'job', name: 'Kitchen and theater', number: 'P-68', customerName: 'Emil Smith', address: '12 Orchard Ln, Doylestown', count: 1, coverId: b.id });
    expect(theater.cover).toMatch(new RegExp(`^/api/photos/${b.id}/image/thumb\\?v=`));
    expect(theater.lastAt).toBe('2026-12-03T15:00:00.000Z');
    expect(list.body.projects[0]).toMatchObject({ kind: 'customer', name: 'Rosa Diaz', count: 1, coverId: c.id, jobId: null });
    expect(list.body.projects[2]).toMatchObject({ kind: 'none', name: 'Unassigned', count: 1 });
    expect(JSON.stringify(list.body)).not.toMatch(/price|cents/i);

    const keysOf = (r: request.Response) => r.body.projects.map((x: { key: string }) => x.key);
    expect(keysOf(await s.val.get('/api/photos/projects?q=orchard'))).toEqual([`job-${s.job.id}`]);
    expect(keysOf(await s.val.get('/api/photos/projects?q=P-70'))).toEqual([`job-${s.job3.id}`]);
    // One client can have both direct and job folders. A local project is not evidence of work.
    await db.update(projects).set({ dtoolsId: 'dt-70' }).where(eq(projects.id, s.job3.id));
    const worked = await s.val.get('/api/photos/projects?scope=worked').expect(200);
    expect(keysOf(worked)).toEqual([`customer-${s.customer2.id}`, `job-${s.job3.id}`]);
    expect(worked.body.historyLimited).toBe(true); // no QuickBooks configuration
    expect(keysOf(await s.val.get('/api/photos/projects?scope=consultations'))).toEqual([`job-${s.job.id}`]);
    expect(keysOf(await s.val.get('/api/photos/projects?scope=worked&q=Rosa&limit=1&offset=1'))).toEqual([`job-${s.job3.id}`]);
    // A manually entered number is not a QuickBooks link.
    await db.insert(invoiceMilestones).values({ jobId: s.job2.id, seq: 1, label: 'Deposit', percent: 100,
      trigger: 'acceptance', scheduledCents: 500, amountCents: 500, invoicedAt: new Date(), invoiceNumber: 'DT-109' });
    expect(keysOf(await s.val.get('/api/photos/projects?scope=consultations'))).toEqual([`job-${s.job.id}`]);
    // A synced invoice on another job with no visible photos counts across the client.
    const [bill] = await db.insert(invoices).values({ jobId: s.job2.id, kind: 'deposit', amountCents: 500,
      label: 'Deposit', sourceKey: 'deposit-1', number: 'INV-4321', payToken: randomUUID() }).returning();
    expect((await s.val.get('/api/photos/projects?scope=worked')).body.total).toBe(2);
    await db.insert(accountingLinks).values({localType: 'invoice', localId: bill!.id, qboType: 'Invoice', qboId: '4321'});
    expect(keysOf(await s.val.get('/api/photos/projects?scope=consultations'))).toEqual([]);
    expect((await s.val.get('/api/photos/projects?scope=worked')).body.total).toBe(3);
    expect(keysOf(await s.val.get('/api/photos/projects?sort=name'))).toEqual([`job-${s.job.id}`, `job-${s.job3.id}`, `customer-${s.customer2.id}`, 'none']);
    const page = await s.val.get('/api/photos/projects?limit=2&offset=2');
    expect(page.body.total).toBe(4);
    expect(keysOf(page)).toEqual(['none', `job-${s.job3.id}`]);

    // One project's header, also for a job with no photos yet; the project's photos and its tags.
    expect((await s.val.get(`/api/photos/projects/job-${s.job.id}`)).body).toMatchObject({ name: 'Kitchen and theater', count: 1 });
    expect((await s.val.get(`/api/photos/projects/job-${s.job2.id}`)).body).toMatchObject({ name: 'Patio speakers', count: 0, cover: null });
    expect((await s.val.get(`/api/photos/projects/customer-${s.customer2.id}`)).body).toMatchObject({ name: 'Rosa Diaz', count: 1 });
    expect((await s.val.get('/api/photos/projects/none')).body).toMatchObject({ name: 'Unassigned', count: 1 });
    expect((await s.val.get(`/api/photos/projects/job-${randomUUID()}`)).status).toBe(404);
    expect((await s.val.get('/api/photos/projects/bogus')).status).toBe(404);
    const orphans = await s.val.get('/api/photos?noJob=1&noCustomer=1');
    expect(orphans.body.photos.map((x: { id: string }) => x.id)).toEqual([a.id]);
    const tags = await s.val.get(`/api/photos/facets?jobId=${s.job.id}`);
    expect(tags.body.tags).toEqual([{ tag: 'rack', count: 1 }]);

    // Signed out, or without Photos: refused.
    expect((await request(app).get('/api/photos/projects')).status).toBe(401);
  });
});

describe('Original projects under Unassigned', () => {
  it('groups by original ID, filters before pagination, and excludes moved, deleted, and unrelated photos', async () => {
    const s = await setup();
    const original = { data: await jpeg(32, 24), contentType: 'image/jpeg' };
    let seq = 0;
    const save = async (projectId: string, tag: string, projectName = 'Kitchen', source: 'companycam' | 'app' = 'companycam') => {
      const { photoId } = await savePhoto(db, {
        jobId: null, customerId: null, source, sourceRef: source + ':photo:' + randomUUID(),
        original, takenAt: new Date(1700000000000 + ++seq * 1000), tags: [tag],
        extra: { companycam: { projectId, projectName, originalUrl: 'https://private.example/signed', internal: 'internal-message' } },
      });
      return photoId;
    };
    const first = await save('123', 'rack');
    const second = await save('123', 'rack');
    await save('456', 'speaker');
    await save('789', 'blank', ' ');
    await save('link', 'other', 'https://private.example/signed');
    await save('123', 'unrelated', 'Kitchen', 'app');
    const deleted = await save('123', 'deleted');
    const assigned = await save('123', 'assigned');
    await db.update(photos).set({ customerId: s.customer.id }).where(eq(photos.id, assigned));
    await db.update(photos).set({ deletedAt: new Date() }).where(eq(photos.id, deleted));

    const facets = '/api/photos/facets?noJob=1&noCustomer=1';
    const list = await s.val.get(facets);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.originalProjects).toHaveLength(4);
    expect(list.body.originalProjects).toEqual(expect.arrayContaining([
      { id: '123', name: 'Kitchen', count: 2 }, { id: '456', name: 'Kitchen', count: 1 },
      { id: '789', name: 'Unnamed project', count: 1 }, { id: 'link', name: 'Unnamed project', count: 1 },
    ]));
    expect(JSON.stringify(list.body)).not.toMatch(/https|private|signed|internal-message/);
    expect((await s.val.get('/api/photos/facets?noJob=1')).body.originalProjects).toBeUndefined();
    const directory = await s.val.get('/api/photos/projects?q=Kitchen').expect(200);
    expect(directory.body.projects).toEqual(expect.arrayContaining([
      expect.objectContaining({key:'archive-123',name:'Kitchen',count:2}),
      expect.objectContaining({key:'archive-456',name:'Kitchen',count:1}),
    ]));
    expect((await s.val.get('/api/photos/projects/archive-123').expect(200)).body.count).toBe(2);
    expect((await s.val.get('/api/photos/projects/archive-link').expect(200)).body.name).toBe('Unnamed project');
    await s.val.get('/api/photos/projects/archive-invalid').expect(404);
    const selected = await s.val.get(facets + '&originalProjectId=123');
    expect(selected.body.tags).toEqual([{ tag: 'rack', count: 2 }]);
    expect(selected.body.originalProjects).toEqual(list.body.originalProjects);

    const url = '/api/photos?originalProjectId=123';
    const newest = await s.val.get(url + '&limit=1');
    expect(newest.body.total).toBe(2);
    expect(newest.body.photos).toMatchObject([{ id: second }]);
    expect((await s.val.get(url + '&offset=1&limit=1')).body.photos).toMatchObject([{ id: first }]);
    expect((await s.val.get(url + '&tag=speaker')).body.total).toBe(0);
    expect((await s.ben.get(url + '&deleted=1')).body.total).toBe(0);
    expect((await s.val.get('/api/photos?originalProjectId=bad%20id')).status).toBe(400);
    expect((await s.val.get(facets + '&originalProjectId=bad%20id')).status).toBe(400);
    expect((await request(app).get(facets)).status).toBe(401);
    await db.insert(userPermissionOverrides).values({ userId: s.tech.id, module: 'crm', level: 'none' });
    expect((await s.jules.get(facets)).status).toBe(403);
    expect((await s.jules.get(url)).status).toBe(403);

    // A stale selection must become empty, never fall back to other unassigned photos.
    await db.update(photos).set({ jobId: s.job.id, customerId: s.customer.id }).where(eq(photos.id, first));
    await db.update(photos).set({ jobId: s.job.id, customerId: s.customer.id }).where(eq(photos.id, second));
    expect((await s.val.get(url)).body.photos).toEqual([]);
    expect((await s.val.get(facets)).body.originalProjects.map((p: { id: string }) => p.id)).not.toContain('123');
  });
});

describe('PHO-050..062 timeline, filters, zip and move', () => {
  it('moves between Photos folders, preserves markup and rejects missing destinations or mixed permissions atomically', async () => {
    const s = await setup();
    const a = (await upload(s.jules, {jobId:s.job.id, caption:'Keep', tags:['rack']})).body.photo;
    const b = (await upload(s.mike, {jobId:s.job.id})).body.photo;
    await upload(s.mike, {customerId:s.customer2.id});
    await upload(s.mike, {jobId:s.job3.id});
    const orphan = (await upload(s.mike,{jobId:s.job.id})).body.photo;
    await db.update(photos).set({customerId:null, jobId:null}).where(eq(photos.id,orphan.id));
    await db.update(photos).set({markup:{shapes:[{id:'keep'}]}}).where(eq(photos.id,a.id));
    const read = async () => (await db.select().from(photos).where(eq(photos.id,a.id)))[0]!;
    const original = await read();
    const post = (ids:string[],folderKey:string) => s.jules.post('/api/photos/move').send({ids,folderKey});
    const customer = 'customer-'+s.customer2.id;
    await post([a.id,b.id],customer).expect(403);
    await post([a.id],'job-'+s.job2.id).expect(404); // no such Photos folder
    await post([a.id],'archive-missing').expect(404);
    expect(await read()).toEqual(original);
    await post([a.id],customer).expect(200);
    expect(await read()).toMatchObject({customerId:s.customer2.id,jobId:null});
    await post([a.id],'none').expect(200);
    expect(await read()).toMatchObject({customerId:null,jobId:null});
    await post([a.id],'job-'+s.job3.id).expect(200);
    expect(await read()).toMatchObject({customerId:s.customer2.id,jobId:s.job3.id, caption:original.caption,
      tags:original.tags, markup:original.markup, originalFileId:original.originalFileId, sourceRef:original.sourceRef});
  });

  it('filters by job, customer, tag, person, date and caption; streams a zip; moves photos between jobs', async () => {
    const s = await setup();
    const a = (await upload(s.jules, { jobId: s.job.id, takenAt: '2026-12-01T15:00:00.000Z', caption: 'Rack before drywall', tags: ['rack', 'before'] })).body.photo;
    const b = (await upload(s.alman, { jobId: s.job.id, takenAt: '2026-12-05T15:00:00.000Z', caption: 'Speaker cut-ins', tags: ['speakers'] })).body.photo;
    const c = (await upload(s.jules, { jobId: s.job2.id, takenAt: '2026-12-06T02:00:00.000Z', caption: 'Patio wiring' })).body.photo; // Dec 5 evening in Eastern time
    const d = (await upload(s.mike, { jobId: s.job3.id, takenAt: '2026-12-07T15:00:00.000Z' })).body.photo;
    const ids = (q: string) => s.mike.get(`/api/photos${q}`).then((r) => { expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body.photos.map((p: { id: string }) => p.id); });

    expect(await ids('')).toEqual([d.id, c.id, b.id, a.id]); // newest first
    expect(await ids(`?jobId=${s.job.id}`)).toEqual([b.id, a.id]);
    expect(await ids(`?customerId=${s.customer.id}`)).toEqual([c.id, b.id, a.id]);
    expect(await ids('?tag=Rack')).toEqual([a.id]);
    expect(await ids(`?takenById=${s.tech.id}`)).toEqual([c.id, a.id]);
    expect(await ids('?from=2026-12-05&to=2026-12-05')).toEqual([c.id, b.id]);
    expect(await ids('?q=drywall')).toEqual([a.id]);
    expect(await ids('?q=speakers')).toEqual([b.id]); // tags are searched too
    expect(await ids('?limit=2&offset=2')).toEqual([b.id, a.id]);

    const f = (await s.mike.get(`/api/photos/facets?customerId=${s.customer.id}`)).body;
    expect(f.jobs.map((j: { name: string }) => j.name).sort()).toEqual(['Kitchen and theater', 'Patio speakers']);
    expect(f.tags).toEqual(expect.arrayContaining([{ tag: 'rack', count: 1 }]));
    expect(f.people.map((x: { name: string }) => x.name).sort()).toEqual(['Alman Tech', 'Jules Tech']);
    expect((await s.mike.get(`/api/photos/count?jobId=${s.job.id}`)).body.count).toBe(2);

    // The zip: originals named by job and time, with a CSV of captions.
    const zipRes = await s.jules.get(`/api/photos/zip?ids=${a.id},${b.id}`).buffer(true).parse(binary);
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers['content-type']).toBe('application/zip');
    const zip = await JSZip.loadAsync(zipRes.body as Buffer);
    const names = Object.keys(zip.files).sort();
    expect(names).toEqual(['Kitchen and theater/2026-12-01 10.00 Rack before drywall.jpg', 'Kitchen and theater/2026-12-05 10.00 Speaker cut-ins.jpg', 'photos.csv']);
    expect(await zip.file('photos.csv')!.async('string')).toContain('Rack before drywall');
    const whole = await JSZip.loadAsync((await s.jules.get(`/api/photos/zip?jobId=${s.job.id}`).buffer(true).parse(binary)).body as Buffer);
    expect(Object.keys(whole.files)).toHaveLength(3);
    expect((await s.jules.get('/api/photos/zip?ids=nope')).status).toBe(400);

    // Move: a technician moves his own photo to another job (the customer follows); not someone else's.
    expect((await s.jules.post('/api/photos/move').send({ ids: [a.id], jobId: s.job3.id })).status).toBe(200);
    const [moved] = await db.select().from(photos).where(eq(photos.id, a.id));
    expect(moved).toMatchObject({ jobId: s.job3.id, customerId: s.customer2.id });
    expect((await s.jules.post('/api/photos/move').send({ ids: [b.id], jobId: s.job3.id })).status).toBe(403);
    expect((await s.mike.post('/api/photos/move').send({ ids: [b.id, d.id], jobId: null, customerId: s.customer.id })).status).toBe(200);
    expect(await ids(`?customerId=${s.customer.id}&noJob=1`)).toEqual([d.id, b.id]);
  });

  it('the job picker lists the person’s recent jobs first, and searches', async () => {
    const s = await setup();
    await upload(s.jules, { jobId: s.job3.id });
    const jobs = (await s.jules.get('/api/photos/jobs')).body.jobs;
    expect(jobs[0]).toMatchObject({ id: s.job3.id, recent: true, customerName: 'Rosa Diaz' });
    expect(jobs.filter((j: { id: string }) => j.id === s.job3.id)).toHaveLength(1);
    expect((await s.jules.get('/api/photos/jobs?q=patio')).body.jobs.map((j: { name: string }) => j.name)).toEqual(['Patio speakers']);
    expect((await s.val.get('/api/photos/jobs')).status).toBe(403);
    expect(JSON.stringify(jobs)).not.toMatch(/price/i);
  });
});

describe('PHO-070..071 bot tools', () => {
  it('photos_list reads a job’s photos and photos_add_caption writes a caption', async () => {
    const s = await setup();
    const photo = (await upload(s.jules, { jobId: s.job.id, caption: 'Panel' })).body.photo;
    const tokenRes = await s.ben.post('/api/admin/tokens').send({ name: 'GrokBot', userId: s.admin.id, scopes: ['photos:read', 'photos:write', 'crm:read'] });
    expect(tokenRes.status).toBe(201);
    const t = tokenRes.body.token as string;
    const call = (name: string, body: object) => request(app).post(`/api/agent/tools/${name}`).set('Authorization', `Bearer ${t}`).send(body);
    const listed = await call('photos_list', { jobId: s.job.id });
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(listed.body.result.photos[0]).toMatchObject({ id: photo.id, caption: 'Panel', takenBy: 'Jules Tech', job: 'Kitchen and theater' });
    const loose = await upload(s.jules, { customerId: s.customer.id });
    expect(loose.body.photo.customerId).toBe(s.customer.id);
    expect((await call('photos_count', { jobId: s.job.id })).body.result.count).toBe(1);
    expect((await call('photos_count', { customerId: s.customer.id })).body.result.count).toBe(2);
    const breakdown = await call('photos_facets', { customerId: s.customer.id });
    expect(breakdown.body.result.jobs).toMatchObject([{ id: s.job.id, count: 1 }]);
    await call('photos_facets', { customerId: s.customer.id, folderKey: `job-${s.job.id}` }).expect(400);
    const cap = await call('photos_add_caption', { photoId: photo.id, caption: 'Labelled by the bot', append: true });
    expect(cap.status, JSON.stringify(cap.body)).toBe(200);
    expect(cap.body.result.caption).toBe('Panel\nLabelled by the bot');
    // A read-only token cannot write.
    const ro = (await s.ben.post('/api/admin/tokens').send({ name: 'Reader', userId: s.admin.id, scopes: ['photos:read', 'crm:read'] })).body.token as string;
    expect((await request(app).post('/api/agent/tools/photos_add_caption').set('Authorization', `Bearer ${ro}`).send({ photoId: photo.id, caption: 'x' })).status).toBe(403);
    const audits = await db.execute(sql`select action from core.audit_log where module = 'photos'`);
    expect(audits.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['photo.uploaded', 'tool.photos_add_caption']));
  });
});

describe('PHO-011 EXIF time and GPS (read in the browser before resizing)', () => {
  it('reads DateTimeOriginal with its offset and the GPS position, and copes with photos without EXIF', async () => {
    const withExif = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .withExif({ IFD0: { Make: 'Test' }, IFD2: { DateTimeOriginal: '2026:12:01 09:30:00', OffsetTimeOriginal: '-05:00' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 2/1 30/1', GPSLongitudeRef: 'W', GPSLongitude: '75/1 18/1 0/1' } })
      .jpeg().toBuffer();
    const info = parseExif(new DataView(withExif.buffer, withExif.byteOffset, withExif.byteLength));
    expect(info.takenAt?.toISOString()).toBe('2026-12-01T14:30:00.000Z');
    expect(info.lat).toBeCloseTo(40.0417, 3);
    expect(info.lng).toBeCloseTo(-75.3, 3);
    const plain = await jpeg(10, 10);
    expect(parseExif(new DataView(plain.buffer, plain.byteOffset, plain.byteLength))).toEqual({ takenAt: null, lat: null, lng: null });
    expect(parseExif(new DataView(new ArrayBuffer(3)))).toEqual({ takenAt: null, lat: null, lng: null });
  });
});

describe('Photos iPhone site import', () => {
  const sitePath = '/api/photos/import-site';
  const checkPath = '/api/photos/import-check';

  it('keeps a billing-only suggestion on client folders and requires a single service site or explicit link for jobs', async () => {
    const s = await setup();
    const customerId = s.customer.id;
    const jobId = s.job.id;
    const site = async (query: object) => (await s.jules.get(sitePath).query(query).expect(200)).body;
    const folder = async (key: string) => (await s.jules.get('/api/photos/projects/' + key).expect(200)).body;
    const billing = { address: '5 Billing Way', isBilling: true };
    const [bill] = await db.insert(properties).values({ customerId, address1: billing.address, isBilling: true }).returning();
    expect(await site({ jobId })).toEqual({
      jobId, customerId, label: s.job.name, userId: s.tech.id, address: null, addresses: [billing], lat: null, lng: null,
    });
    expect(await site({ customerId })).toMatchObject({ address: billing.address, addresses: [billing] });
    expect((await folder('customer-' + customerId)).address).toBe(billing.address);
    expect((await folder('job-' + jobId)).address).toBeNull();
    await upload(s.jules, { jobId });
    expect((await folder('job-' + jobId)).address).toBeNull();
    const [home] = await db.insert(properties).values({
      customerId, address1: '1 Orchard Ln', city: 'Doylestown', state: 'PA', postalCode: '18901', notes: 'Private',
    }).returning();
    const address = '1 Orchard Ln, Doylestown, PA 18901';
    const service = { address, isBilling: false };
    expect((await site({ jobId })).address).toBe(address);
    expect(await site({ customerId })).toEqual({
      jobId: null, customerId, label: s.customer.displayName, userId: s.tech.id, address, addresses: [service, billing], lat: null, lng: null,
    });
    await db.insert(properties).values({ customerId, address1: '6 Second St' });
    const addresses = [service, { address: '6 Second St', isBilling: false }, billing];
    expect(await site({ customerId })).toMatchObject({ address: null, addresses });
    expect(await site({ jobId })).toMatchObject({ address: null, addresses });
    expect((await folder('job-' + jobId)).address).toBeNull();
    await db.update(projects).set({ propertyId: home!.id }).where(eq(projects.id, jobId));
    expect(await site({ jobId })).toMatchObject({ address, addresses });
    expect((await folder('job-' + jobId)).address).toBe(address);
    await db.update(projects).set({ propertyId: bill!.id }).where(eq(projects.id, jobId));
    expect(await site({ jobId })).toMatchObject({ address: billing.address, addresses });
    await db.update(customers).set({ removedAt: new Date() }).where(eq(customers.id, customerId));
    await s.jules.get(sitePath).query({ customerId }).expect(404);
    await s.jules.get(sitePath).query({ jobId }).expect(404);
  });

  it('deduplicates equivalent sites, skips invalid streets, and never guesses between billing addresses or units', async () => {
    const s = await setup();
    const customerId = s.customer.id;
    const site = async () => (await s.jules.get(sitePath).query({ customerId }).expect(200)).body;
    await db.insert(properties).values([{ customerId, address1: 'N/A' }, { customerId, address1: '40.123, -75.555' }]);
    expect(await site()).toMatchObject({ address: null, addresses: [] });
    await db.insert(properties).values([
      { customerId, address1: '5 Main Street', address2: 'Unit 2', isBilling: true },
      { customerId, address1: '6 Second St', isBilling: true },
    ]);
    const result = await site();
    expect(result.address).toBeNull();
    expect(result.addresses).toHaveLength(2);
    await db.insert(properties).values({ customerId, address1: '5 Main St', address2: 'Unit 2' });
    await db.insert(properties).values({ customerId, address1: '5 MAIN ST.', address2: 'Unit 2' });
    const address = '5 Main St, Unit 2';
    expect(await site()).toMatchObject({
      address, addresses: [{ address, isBilling: false }, { address: '6 Second St', isBilling: true }],
    });
    await db.insert(properties).values({ customerId, address1: '5 Main St', address2: 'Unit 3' });
    const units = await site();
    expect(units.address).toBeNull();
    expect(units.addresses).toHaveLength(3);
  });

  it('offers only the correct client’s choices when a job property is invalid or belongs to another client', async () => {
    const s = await setup();
    const customerId = s.customer.id;
    const jobId = s.job.id;
    await db.insert(properties).values({ customerId, address1: '1 Orchard Ln' });
    const sites = await db.insert(properties).values([
      { customerId, address1: 'Unknown' }, { customerId: s.customer2.id, address1: '99 Private Way' },
    ]).returning();
    for (const property of sites) {
      await db.update(projects).set({ propertyId: property.id }).where(eq(projects.id, jobId));
      expect((await s.jules.get(sitePath).query({ jobId }).expect(200)).body).toMatchObject({
        address: null, addresses: [{ address: '1 Orchard Ln', isBilling: false }],
      });
      expect((await s.jules.get('/api/photos/projects/job-' + jobId).expect(200)).body.address).toBeNull();
    }
    const foreign = sites.find((site) => site.customerId === s.customer2.id)!;
    await db.update(projects).set({ propertyId: foreign.id }).where(eq(projects.id, jobId));
    const { photo } = (await upload(s.jules, { jobId })).body;
    expect((await s.jules.get('/api/photos/projects/job-' + jobId).expect(200)).body.address).toBeNull();
    expect((await s.jules.get('/api/photos/' + photo.id).expect(200)).body.streetAddress).toBeNull();
  });

  it('requires upload permissions, one valid destination and 1–500 client UUIDs', async () => {
    const s = await setup();
    const jobId = s.job.id;
    const body = { jobId, clientIds: [randomUUID()] };
    await request(app).get(sitePath).query({ jobId }).expect(401);
    await s.val.get(sitePath).query({ jobId }).expect(403);
    await s.val.post(checkPath).send(body).expect(403);
    for (const query of [{}, { jobId: 'bad' }, { jobId, customerId: s.customer.id }, { jobId, userId: s.tech.id }]) {
      await s.jules.get(sitePath).query(query).expect(400);
      await s.jules.post(checkPath).send({ ...query, clientIds: body.clientIds }).expect(400);
    }
    for (const clientIds of [[], ['bad'], Array(501).fill(randomUUID())]) {
      await s.jules.post(checkPath).send({ jobId, clientIds }).expect(400);
    }
    await s.jules.post(checkPath).send({ ...body, jobId: randomUUID() }).expect(404);
    await db.insert(userPermissionOverrides).values({ userId: s.tech.id, module: 'crm', level: 'none' });
    const blocked = await loggedIn('jules@example.com');
    await blocked.get(sitePath).query({ jobId }).expect(403);
    await blocked.post(checkPath).send(body).expect(403);
  });

  it('only acknowledges active uploads made by the caller in the exact destination', async () => {
    const s = await setup();
    const jobId = s.job.id, customerId = s.customer.id;
    const clientId = randomUUID(), direct = randomUUID(), other = randomUUID();
    const saved = (await upload(s.jules, { jobId, clientId })).body.photo;
    expect(saved).toMatchObject({ jobId, customerId, takenById: s.tech.id, deletedAt: null });
    await upload(s.jules, { customerId, clientId: direct });
    await upload(s.alman, { jobId, clientId: other });
    const clientIds = [direct, clientId, other, randomUUID(), clientId];
    const check = async (target: object, agent = s.jules) =>
      (await agent.post(checkPath).send({ ...target, clientIds }).expect(200)).body;
    expect(await check({ jobId })).toEqual({ existing: [clientId] });
    expect(await check({ jobId }, s.alman)).toEqual({ existing: [other] });
    expect(await check({ jobId }, s.ben)).toEqual({ existing: [] });
    expect(await check({ customerId })).toEqual({ existing: [direct] });
    await s.jules.post('/api/photos/move').send({ ids: [saved.id], jobId: s.job2.id }).expect(200);
    expect(await check({ jobId })).toEqual({ existing: [] });
    expect(await check({ jobId: s.job2.id })).toEqual({ existing: [clientId] });
    await s.ben.delete('/api/photos/' + saved.id).expect(200);
    expect(await check({ jobId: s.job2.id })).toEqual({ existing: [] });
  });

  it('exposes the same restricted lookup and upload checks through the tool registry', async () => {
    const s = await setup();
    const jobId = s.job.id, clientId = randomUUID();
    await upload(s.jules, { jobId, clientId });
    await db.insert(properties).values({ customerId: s.customer.id, address1: '5 Billing Way', isBilling: true });
    for (const scope of ['photos:write', 'photos:read']) {
      const token = (await s.ben.post('/api/admin/tokens').send({
        name: 'Photo import ' + scope, userId: s.tech.id, scopes: [scope, 'crm:read'],
      }).expect(201)).body.token;
      const auth = 'Bearer ' + token;
      const tools = (await request(app).get('/api/agent/tools').set('Authorization', auth).expect(200)).body;
      const write = scope === 'photos:write';
      for (const name of ['photos_import_site', 'photos_import_check']) {
        expect(tools.some((t: { name: string }) => t.name === name)).toBe(write);
      }
      const call = (name: string, body: object) => request(app).post('/api/agent/tools/photos_import_' + name)
        .set('Authorization', auth).send(body);
      const site = await call('site', { jobId }).expect(write ? 200 : 403);
      const check = await call('check', { jobId, clientIds: [clientId] }).expect(write ? 200 : 403);
      if (write) {
        expect(site.body.result).toMatchObject({
          jobId, userId: s.tech.id, address: null, addresses: [{ address: '5 Billing Way', isBilling: true }],
        });
        expect(check.body.result).toEqual({ existing: [clientId] });
        await call('site', { jobId, customerId: s.customer.id }).expect(400);
        await call('check', { jobId, clientIds: [clientId], userId: s.tech2.id }).expect(400);
      }
    }
  });
});

describe('Photos folder tools', () => {
  it('restricts and audits client work confirmations across folders and preserves independent evidence', async () => {
    const s = await setup();
    await upload(s.mike, { jobId: s.job.id });
    await upload(s.mike, { customerId: s.customer.id });
    await upload(s.mike, { customerId: s.customer2.id });
    const token = async (userId: string, scope: string) => (await s.ben.post('/api/admin/tokens').send({
      name: scope, userId, scopes: [scope, 'crm:read'],
    }).expect(201)).body.token;
    const admin = await token(s.admin.id, 'photos:write');
    const reader = await token(s.admin.id, 'photos:read');
    const tech = await token(s.tech.id, 'photos:write');
    const call = (t: string, body: object) => request(app).post('/api/agent/tools/photos_confirm_work')
      .set('Authorization', 'Bearer ' + t).send(body);
    const confirm = { folderKey: 'job-' + s.job.id, customerId: s.customer.id, basis: 'confirmed' };
    const ids = async (scope: string) => (await s.val.get('/api/photos/projects?scope=' + scope)
      .expect(200)).body.projects.map((row: { customerId: string }) => row.customerId);
    for (const t of [admin, reader, tech]) {
      const tools = (await request(app).get('/api/agent/tools').set('Authorization', 'Bearer ' + t).expect(200)).body;
      expect(tools.some((tool: {name: string}) => tool.name === 'photos_confirm_work')).toBe(t === admin);
      if (t !== admin) await call(t, confirm).expect(403);
    }
    await call(admin, { ...confirm, customerId: s.customer2.id }).expect(409);
    await call(admin, { ...confirm, name: 'Emil' }).expect(400);
    expect(await ids('worked')).toEqual([]);
    for (const changed of [true, false]) expect((await call(admin, confirm).expect(200)).body.result.changed).toBe(changed);
    expect(await ids('worked')).toEqual([s.customer.id, s.customer.id]);
    expect(await ids('consultations')).toEqual([s.customer2.id]);
    expect((await db.execute(sql`select * from core.audit_log where action = 'photos.work_confirmation'`)).rows).toHaveLength(1);
    await call(admin, { ...confirm, basis: 'clear' }).expect(200);
    expect(await ids('worked')).toEqual([]);
    await call(admin, { ...confirm, basis: 'invoice_review' }).expect(200);
    expect(await ids('worked')).toHaveLength(2);
    await db.update(projects).set({ dtoolsId: 'dt-linked' }).where(eq(projects.id, s.job2.id));
    await call(admin, { ...confirm, basis: 'clear' }).expect(200);
    expect(await ids('worked')).toHaveLength(2);
  });

  it('discovers, pages and moves selected photos once with ownership, source and destination checks', async () => {
    const s = await setup();
    const a = (await upload(s.jules, { jobId: s.job.id, caption: 'Keep', tags: ['rack'] })).body.photo;
    const b = (await upload(s.mike, { jobId: s.job.id })).body.photo;
    await upload(s.mike, { jobId: s.job3.id });
    await db.update(photos).set({ markup: { shapes: [{ id: 'keep' }] }, extra: { companycam: { projectId: 'source', signedUrl: 'never-return' } } }).where(eq(photos.id, a.id));
    const read = async () => (await db.select().from(photos).where(eq(photos.id, a.id)))[0]!;
    const original = await read();
    const token = async (scope: string) => (await s.ben.post('/api/admin/tokens').send({
      name: scope, userId: s.tech.id, scopes: [scope, 'crm:read'],
    }).expect(201)).body.token;
    const rw = await token('photos:write'), ro = await token('photos:read');
    const auth = (t: string) => 'Bearer ' + t;
    const call = (name: string, args: object, t = rw) => request(app).post('/api/agent/tools/' + name).set('Authorization', auth(t)).send(args);
    const discover = async (t: string) => (await request(app).post('/mcp').set('Authorization', auth(t))
      .set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
      .expect(200)).body.result.tools.map((tool: {name: string}) => tool.name);
    expect(await discover(rw)).toEqual(expect.arrayContaining(['photos_folders', 'photos_folder', 'photos_list', 'photos_get', 'photos_move']));
    expect(await discover(ro)).not.toContain('photos_move');
    const lookup = async (q: string) => (await call('photos_folders', { q }).expect(200)).body.result.folders[0].key;
    const sourceKey = await lookup('Kitchen'), folderKey = await lookup('Office rack');
    expect((await call('photos_folder', { folderKey }).expect(200)).body.result.customerId).toBe(s.customer2.id);
    const page = async (offset: number) => (await call('photos_list', { folderKey: sourceKey, offset, limit: 1 }).expect(200)).body.result;
    const first = await page(0), last = await page(first.nextOffset);
    expect(last.nextOffset).toBeNull();
    expect([first.photos[0].id, last.photos[0].id].sort()).toEqual([a.id, b.id].sort());
    const move = { sourceKey, folderKey, ids: [a.id] };
    await call('photos_move', move, ro).expect(403);
    await call('photos_move', { ...move, ids: [a.id, b.id] }).expect(403);
    await call('photos_move', { ...move, folderKey: 'archive-missing' }).expect(404);
    await call('photos_move', { ...move, jobId: s.job3.id }).expect(400);
    expect(await read()).toEqual(original);
    for (const moved of [1, 0]) expect((await call('photos_move', move).expect(200)).body.result.moved).toBe(moved);
    expect((await call('photos_list', { folderKey, ids: [a.id] }).expect(200)).body.result.photos[0].id).toBe(a.id);
    const detail = (await call('photos_get', { photoId: a.id }).expect(200)).body.result;
    expect(detail.jobId).toBe(s.job3.id);
    expect(JSON.stringify(detail)).not.toContain('never-return');
    expect(await read()).toMatchObject({ markup: original.markup, originalFileId: original.originalFileId,
      annotatedFileId: original.annotatedFileId, sourceRef: original.sourceRef, extra: original.extra, tags: original.tags, caption: original.caption });
    const events = await db.execute(sql`select action from core.audit_log where module='photos' and actor_kind='bot'`);
    expect(events.rows.filter(e => e.action === 'photo.moved')).toHaveLength(1);
    expect(events.rows.some(e => e.action === 'tool.photos_move')).toBe(true);
  });
});

it('guards metadata, trash, restore and export using the scoped mirror', async () => {
  const s = await setup();
  const photoId = (await upload(s.jules, { jobId: s.job.id, caption: 'Before' })).body.photo.id;
  const token = async (userId: string, scope: string) => (await s.ben.post('/api/admin/tokens').send({
    name: 'Photos fixture ' + userId.slice(0, 6) + scope, userId, scopes: [scope, 'crm:read'],
  }).expect(201)).body.token;
  const admin = await token(s.admin.id, 'photos:write'), tech = await token(s.tech.id, 'photos:write');
  const reader = await token(s.admin.id, 'photos:read');
  const call = (name: string, args: object, t = tech) => request(app).post('/api/agent/tools/photos_' + name).set('Authorization', 'Bearer ' + t).send(args);
  const before = (await call('get', { photoId }).expect(200)).body.result;
  const patch = { photoId, expectedUpdatedAt: before.updatedAt, caption: null, tags: [' Rack ', 'rack'] };
  await call('edit_metadata', patch, reader).expect(403);
  const after = (await call('edit_metadata', patch).expect(200)).body.result;
  expect(after).toMatchObject({ caption: null, tags: ['rack'] });
  await call('edit_metadata', patch).expect(409);
  expect((await call('count', { jobId: s.job.id }).expect(200)).body.result.count).toBe(1);
  expect((await call('facets', { folderKey: 'job-' + s.job.id }).expect(200)).body.result.tags[0].tag).toBe('rack');
  expect((await call('export', { ids: [photoId] }).expect(200)).body.result.path).toBe('/api/photos/zip?ids=' + photoId);
  const selection = (updatedAt: string) => ({ selections: [{ id: photoId, updatedAt }] });
  await call('trash', selection(after.updatedAt)).expect(403);
  await call('trash', selection(before.updatedAt), admin).expect(409);
  await call('trash', selection(after.updatedAt), admin).expect(200);
  await call('list_trash', {}, reader).expect(403);
  await call('export', { ids: [photoId] }).expect(404);
  const { deletedAt } = (await call('list_trash', {}, admin).expect(200)).body.result.photos[0];
  await call('restore', { photoId, deletedAt }).expect(403);
  await call('restore', { photoId, deletedAt }, admin).expect(200);
  expect((await call('get', { photoId }).expect(200)).body.result).toMatchObject({ deletedAt: null, tags: ['rack'] });
});

it('keeps transfer state scoped to the uploader and protects originals', async () => {
  const s = await setup();
  const mint = async (id: string, scope: string) => (await s.ben.post('/api/admin/tokens').send({ name: 'Transfer fixture', userId: id, scopes: [scope] }).expect(201)).body.token;
  const owner = await mint(s.tech.id, 'photos:write'), other = await mint(s.tech2.id, 'photos:write'), read = await mint(s.tech.id, 'photos:read');
  const call = (tool: string, args: object, t = owner) => request(app).post('/api/agent/tools/photos_' + tool).set('Authorization', 'Bearer ' + t).send(args);
  const clientId = randomUUID(), state = { clientId, media: 'video' };
  await call('upload_status', state, read).expect(403);
  await s.jules.put('/api/photos/video/' + clientId + '/0').set('Content-Type', 'application/octet-stream').send(Buffer.from('test part')).expect(204);
  expect((await call('upload_status', state, other).expect(200)).body.result.received).toEqual([]);
  await call('cancel_video_upload', { clientId }, other).expect(200);
  expect((await call('upload_status', state).expect(200)).body.result.received).toEqual([0]);
  expect((await call('cancel_video_upload', { clientId }).expect(200)).body.result.remaining).toBe(0);
  const { id: photoId } = (await upload(s.jules, { clientId, jobId: s.job.id })).body.photo;
  expect((await call('upload_status', { clientId, media: 'photo' }).expect(200)).body.result).toMatchObject({ completed: true, photoId });
  await call('markup_target', { photoId }, other).expect(403);
  await db.update(photos).set({ markup: { shapes: [{ id: 'fixture' }] } }).where(eq(photos.id, photoId));
  const target = (await call('markup_target', { photoId }).expect(200)).body.result;
  const original = (await call('get', { photoId }).expect(200)).body.result.urls.original;
  await call('clear_markup', { photoId, expectedUpdatedAt: new Date(0).toISOString() }).expect(409);
  await call('clear_markup', { photoId, expectedUpdatedAt: target.updatedAt }, other).expect(403);
  await call('clear_markup', { photoId, expectedUpdatedAt: target.updatedAt }).expect(200);
  expect((await call('get', { photoId }).expect(200)).body.result).toMatchObject({ markup: null, urls: { original } });
});
