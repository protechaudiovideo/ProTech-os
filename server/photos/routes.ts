// /api/photos (docs/features/photos.md). Every route checks Photos and Customers access on the server; images are
// served only through here (no public file URLs). Uploads arrive already resized by the browser.
import { cancelVideo, clearMarkup, finishedUpload, videoRef } from './transfers';
import { editMetadata, metadata, restorePhoto, trashPhotos } from './actions';
import { moveBody, movePhotos, parseFolderKey } from './move';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { Router, raw, type Request } from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { customers, files, photos, projects } from '@shared/schema';
import { isVideoType, markupChangesPhoto, markupSchema, uploadMetaSchema, PHOTO_TYPES, VIDEO_PART_BYTES, type VideoType } from '@shared/photos';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { osmAddress } from '../lib/osm-address';
import { photoAddress, streetFields } from './address';
import { createProjectClient, projectClient, projectMatches, projectSearch } from './project-client';
import { checkImports, importCheck, importSite, importTarget } from './import-site';
import { audit } from '../core/audit';
import { badRequest, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { getStorage, MAX_UPLOAD_BYTES, saveFile } from '../platform/files';
import { assembleVideo, removeVideoParts, storeVideoPart, videoParts } from './video';
import { imageSize, mediaExtension, removeFiles, savePhoto, type PhotoBlob } from './api';
import {
  assertSee, assertTake, canDeletePhotos, canTakePhotos, countPhotos, facets, fileFor, sourceOriginal, filterConditions, listPhotos, loadEditable, loadVisible,
  photoProject, photoProjects, photoTotals, photoWithNames, pickerJobs, type PhotoFilters,
} from './service';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const filtersQuery = z.object({
  jobId: z.string().uuid().optional(), customerId: z.string().uuid().optional(), noJob: z.enum(['1', 'true']).optional(),
  noCustomer: z.enum(['1', 'true']).optional(), tag: z.string().trim().max(80).optional(), takenById: z.string().uuid().optional(), from: day.optional(), to: day.optional(),
  folderOnly: z.enum(['1', 'true']).optional(),
  originalProjectId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).optional(),
  q: z.string().trim().max(100).optional(), deleted: z.enum(['1', 'true']).optional(),
});
const toFilters = (q: z.infer<typeof filtersQuery>): PhotoFilters => ({
  jobId: q.jobId, customerId: q.customerId, noJob: !!q.noJob, noCustomer: !!q.noCustomer, tag: q.tag?.toLowerCase() || undefined, takenById: q.takenById,
  from: q.from, to: q.to, q: q.q || undefined, deleted: !!q.deleted, folderOnly: !!q.folderOnly, originalProjectId: q.originalProjectId,
});

const IMAGE_TYPES = new Set<string>(PHOTO_TYPES);

/** Splits a framed body (shared/photos.ts frameHeader): the JSON details, then each part's bytes. */
function readFrame(req: Request) {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (buf.length < 4) throw badRequest('The upload is empty.', 'empty');
  const len = buf.readUInt32BE(0);
  if (len > 64_000 || 4 + len > buf.length) throw badRequest('The upload is malformed.', 'bad_frame');
  let meta: unknown;
  try { meta = JSON.parse(buf.subarray(4, 4 + len).toString('utf8')); } catch { throw badRequest('The upload is malformed.', 'bad_frame'); }
  return { meta, rest: buf.subarray(4 + len) };
}

function splitParts(rest: Buffer, parts: Array<{ name: string; type: string; size: number }>) {
  const total = parts.reduce((s, p) => s + p.size, 0);
  if (total !== rest.length) throw badRequest('The upload was cut off. Try again.', 'bad_frame');
  const out: Record<string, { data: Buffer; contentType: string }> = {};
  let at = 0;
  for (const p of parts) {
    const type = p.type.split(';')[0]!.trim().toLowerCase();
    if (out[p.name]) throw badRequest('The upload contains a duplicate copy.', 'bad_frame');
    if (!IMAGE_TYPES.has(type) && !(p.name === 'original' && isVideoType(type))) {
      throw badRequest('Invalid media type for this copy.', 'bad_type');
    }
    out[p.name] = { data: rest.subarray(at, at + p.size), contentType: type };
    at += p.size;
  }
  return out;
}

// Check the recorder container and video track markers, without decoding or transcoding.
function looksLikeClip(data: Buffer, type: VideoType) {
  if (type === 'video/mp4') {
    if (data.toString('latin1', 4, 8) !== 'ftyp' || !data.includes('moov') || !data.includes('mdat')) return false;
    // A recording can have both sound and video handlers, in either order.
    for (let at = data.indexOf('hdlr'); at >= 0; at = data.indexOf('hdlr', at + 4)) {
      if (data.toString('latin1', at + 12, at + 16) === 'vide') return true;
    }
    return false;
  }
  // Look for a video track and codec ID before the first WebM media cluster.
  const cluster = data.indexOf(Buffer.from('1f43b675', 'hex'));
  if (cluster < 4 || data.readUInt32BE(0) !== 0x1a45dfa3 || !data.subarray(0, 128).includes('webm')) return false;
  const header = data.subarray(0, cluster);
  return header.includes(Buffer.from('838101', 'hex')) && header.includes('V_');
}

function isJpeg(part: PhotoBlob | undefined) {
  return part?.contentType === 'image/jpeg' && part.data[0] === 0xff && part.data[1] === 0xd8 && !!imageSize(part.data);
}

const byName = (req: Request) => {
  const p = currentPrincipal(req);
  return p.via === 'token' && p.tokenName ? `${p.name} (${p.tokenName})` : p.name;
};

export function photosRoutes(db: Db) {
  const r = Router();
  const frame = raw({ type: () => true, limit: MAX_UPLOAD_BYTES });

  // PHO-050: the timeline and the Photos page (filters, search, newest first).
  // @mcp photos_list
  r.get('/', async (req, res) => {
    const parsed = filtersQuery.extend({ limit: z.coerce.number().int().min(1).max(200).default(60), offset: z.coerce.number().int().min(0).default(0), order: z.enum(['newest', 'oldest']).default('newest') }).safeParse(req.query);
    if (!parsed.success) throw badRequest('Invalid photo filters.', 'invalid_query');
    const q = parsed.data;
    const p = currentPrincipal(req);
    const out = await listPhotos(db, p, toFilters(q), { limit: q.limit, offset: q.offset, order: q.order });
    res.json({ ...out, limit: q.limit, offset: q.offset, permissions: { take: canTakePhotos(p), delete: canDeletePhotos(p) } });
  });

  // @mcp photos_facets
  r.get('/facets', async (req, res) => {
    const parsed = filtersQuery.pick({ customerId: true, jobId: true, noJob: true, noCustomer: true, folderOnly: true, originalProjectId: true }).safeParse(req.query);
    if (!parsed.success) throw badRequest('Invalid photo filters.', 'invalid_query');
    const q = parsed.data;
    res.json(await facets(db, currentPrincipal(req), { ...q, noJob: !!q.noJob, noCustomer: !!q.noCustomer, folderOnly: !!q.folderOnly }));
  });

  // PHO-100..102: the Photos home, organised by project (a job, a customer's photos with no job, or unassigned),
  // each with its cover, name, address, photo count and last photo; searched and sorted on the server, a page at a time.
  // @mcp photos_folders
  r.get('/projects', async (req, res) => {
    const q = z.object({
      q: z.string().trim().max(100).optional(), sort: z.enum(['recent', 'name', 'count']).default('recent'), scope: z.enum(['all', 'worked', 'consultations', 'company', 'clients']).default('all'),
      limit: z.coerce.number().int().min(1).max(200).default(40), offset: z.coerce.number().int().min(0).default(0),
    }).parse(req.query);
    const p = currentPrincipal(req);
    const [list, totals] = await Promise.all([
      photoProjects(db, p, { q: q.q || undefined, sort: q.sort, scope: q.scope, limit: q.limit, offset: q.offset }),
      photoTotals(db, p),
    ]);
    res.json({ ...list, totals, limit: q.limit, offset: q.offset, permissions: { take: canTakePhotos(p), delete: canDeletePhotos(p) } });
  });

  // One project's header: `job-<id>`, `customer-<id>` (that customer's photos with no job) or `none` (unassigned).
  // @mcp photos_folder
  r.get('/projects/:key', async (req, res) => {
    const { kind, id } = parseFolderKey(req.params.key);
    res.json(await photoProject(db, currentPrincipal(req), kind, id));
  });

  // @mcp photos_count
  r.get('/count', async (req, res) => {
    const q = z.object({ jobId: z.string().uuid().optional(), customerId: z.string().uuid().optional() }).parse(req.query);
    assertSee(currentPrincipal(req));
    res.json({ count: await countPhotos(db, q) });
  });

  // @mcp skip Only the signed-in browser may submit a device location. Agents use photos_project_matches with a known address.
  r.post('/project-address', async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    assertTake(p);
    const { lat, lng } = parseBody(z.strictObject({
      lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
    }), req);
    if (!lat && !lng) throw badRequest('Choose a valid site location.');
    const address = await osmAddress(db, Number(lat.toFixed(4)), Number(lng.toFixed(4)));
    res.set('Cache-Control', 'private, no-store').json(streetFields(address));
  });

  // @mcp photos_project_matches
  r.post('/project-matches', async (req, res) => {
    res.set('Cache-Control', 'private, no-store').json(await projectMatches(db, currentPrincipal(req), parseBody(projectSearch, req)));
  });

  // @mcp photos_project_client
  r.post('/project-client', async (req, res) => {
    res.status(201).set('Cache-Control', 'private, no-store').json(await createProjectClient(db, req, parseBody(projectClient, req)));
  });

  // @mcp photos_import_site
  r.get('/import-site', async (req, res) => {
    const target = importTarget.safeParse(req.query);
    if (!target.success) throw badRequest('Invalid photo destination.', 'invalid_query');
    res.set('Cache-Control', 'private, no-store').json(await importSite(db, currentPrincipal(req), target.data));
  });

  // @mcp photos_import_check
  r.post('/import-check', async (req, res) => {
    res.set('Cache-Control', 'private, no-store').json(await checkImports(db, currentPrincipal(req), parseBody(importCheck, req)));
  });

  // PHO-021: the job picker of "Take photos" (recent jobs on top).
  // @mcp photos_jobs
  r.get('/jobs', async (req, res) => {
    const q = z.object({ q: z.string().trim().max(100).optional(), customerId: z.string().uuid().optional() }).parse(req.query);
    res.json({ jobs: await pickerJobs(db, currentPrincipal(req), q.q || undefined, q.customerId) });
  });

  // PHO-018: the phone asks which parts survived a lost connection, then
  // sends only the missing ones. A lost final response can also be retried.
  // @mcp photos_upload_status
  r.get('/video/:clientId', async (req, res) => {
    const p = currentPrincipal(req);
    assertTake(p);
    const clientId = uuidParam.parse(req.params.clientId);
    res.setHeader('Cache-Control', 'private, no-store');
    const done = await finishedUpload(db, p.userId, clientId, true);
    if (done) return void res.json({ photo: await photoWithNames(db, p, done) });
    const parts = await videoParts(db, p.userId, clientId);
    res.json({ received: parts.map(part => Number(part.filename)) });
  });
  // @mcp photos_upload_status
  r.put('/video/:clientId/:index', raw({ type: 'application/octet-stream', limit: VIDEO_PART_BYTES }), async (req, res) => {
    const p = currentPrincipal(req);
    assertTake(p);
    const clientId = uuidParam.parse(req.params.clientId);
    await storeVideoPart(db, p.userId, clientId, Number(req.params.index), req.body);
    res.status(204).end();
  });
  // @mcp photos_cancel_video_upload
  r.delete('/video/:clientId', async (req, res) => {
    const p = currentPrincipal(req);
    assertTake(p);
    await cancelVideo(db, req, uuidParam.parse(req.params.clientId));
    res.status(204).end();
  });

  // PHO-010..015: one photo with all its copies, made in the browser. Idempotent per clientId, so a retry after the
  // signal drops never stores a photo twice.
  // @mcp photos_upload_status
  r.post('/upload', frame, async (req, res) => {
    const p = currentPrincipal(req);
    assertTake(p);
    const { meta: rawMeta, rest } = readFrame(req);
    const parsed = uploadMetaSchema.safeParse(rawMeta);
    if (!parsed.success) throw badRequest('The photo details are not valid.', 'invalid_body');
    const meta = parsed.data;
    const parts = splitParts(rest, meta.parts);
    let staged: Array<typeof files.$inferSelect> = [];
    if (meta.video) {
      if (parts.original || !meta.durationMs || !isJpeg(parts.display) || !isJpeg(parts.thumbnail) || parts.annotated || meta.markup) {
        throw badRequest('The video details are invalid.', 'bad_video');
      }
      const done = await finishedUpload(db, p.userId, meta.clientId, true);
      if (done) return void res.json({ created: false, photo: await photoWithNames(db, p, done) });
      staged = await videoParts(db, p.userId, meta.clientId);
      parts.original = { contentType: meta.video.type, data: await assembleVideo(db, staged, meta.video.size) };
    }
    if (!parts.original) throw badRequest('The photo is missing.', 'empty');
    const type = parts.original.contentType;
    if (isVideoType(type)) {
      if (!meta.durationMs || !looksLikeClip(parts.original.data, type) || !isJpeg(parts.display) || !isJpeg(parts.thumbnail)) {
        throw badRequest('The video or its preview is missing or invalid.', 'bad_video');
      }
      if (meta.markup || parts.annotated) throw badRequest('Videos cannot be marked up.', 'invalid_body');
    } else {
      if (meta.durationMs !== undefined) throw badRequest('Only videos have a duration.', 'invalid_body');
      if (meta.markup || parts.annotated) {
        if (!meta.markup || !markupChangesPhoto(meta.markup) || !isJpeg(parts.annotated)) {
          throw badRequest('Include both the drawing and its JPEG preview.', 'invalid_markup');
        }
      }
    }
    let customerId = meta.customerId;
    if (meta.jobId) {
      const [job] = await db.select({ customerId: projects.customerId }).from(projects).where(eq(projects.id, meta.jobId));
      if (!job) throw notFound('That job was not found.');
      customerId = job.customerId;
    } else {
      if (!customerId) throw badRequest('Choose a job or a customer for the photo.', 'no_target');
      const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId));
      if (!c) throw notFound('That customer was not found.');
    }
    const now = Date.now();
    let takenAt = meta.takenAt ? new Date(meta.takenAt) : new Date(now);
    if (takenAt.getTime() > now + 86_400_000 || takenAt.getFullYear() < 1990) takenAt = new Date(now);
    const out = await savePhoto(db, {
      jobId: meta.jobId, customerId, takenAt, takenByUserId: p.userId, takenByName: byName(req),
      caption: meta.caption ?? null, tags: meta.tags ?? [], lat: meta.lat ?? null, lng: meta.lng ?? null,
      source: 'app', sourceRef: meta.video ? videoRef(p.userId, meta.clientId) : `app:upload:${meta.clientId}`,
      original: parts.original, display: parts.display, thumbnail: parts.thumbnail, annotated: parts.annotated, markup: meta.markup,
      extra: {
        ...(meta.filename && { filename: meta.filename }),
        ...(isVideoType(type) && { videoType: type, durationMs: meta.durationMs }),
      },
    });
    if (staged.length) await removeVideoParts(db, staged);
    if (out.created) await audit(db, req, { module: 'photos', action: 'photo.uploaded', entity: 'photo', entityId: out.photoId, after: { jobId: meta.jobId, customerId, size: rest.length + (meta.video?.size ?? 0) } });
    const [row] = await db.select().from(photos).where(eq(photos.id, out.photoId));
    res.status(out.created ? 201 : 200).json({ created: out.created, photo: await photoWithNames(db, p, row!) });
  });

  // PHO-061: download several as one zip, streamed (originals, plus the marked-up copy where there is one).
  // @mcp photos_export
  r.get('/zip', async (req, res) => {
    const p = currentPrincipal(req);
    assertSee(p);
    const q = z.object({ ids: z.string().max(40_000).optional(), jobId: z.string().uuid().optional(), customerId: z.string().uuid().optional() }).parse(req.query);
    const ids = q.ids ? q.ids.split(',').map((s) => s.trim()).filter(Boolean) : [];
    if (ids.some((i) => !uuidParam.safeParse(i).success)) throw badRequest('Bad photo id.');
    if (!ids.length && !q.jobId && !q.customerId) throw badRequest('Choose photos to download.');
    const rows = await db.select({ photo: photos, jobName: projects.name, customerName: customers.displayName }).from(photos)
      .leftJoin(projects, eq(projects.id, photos.jobId)).leftJoin(customers, eq(customers.id, photos.customerId))
      .where(and(...filterConditions({ ids: ids.length ? ids : undefined, jobId: q.jobId, customerId: q.customerId })))
      .orderBy(photos.takenAt).limit(501);
    if (!rows.length) throw notFound('No photos to download.');
    if (rows.length > 500) throw badRequest('Download at most 500 photos at a time.', 'too_many');
    const keys = new Map((await db.select({ id: files.id, key: files.storageKey, type: files.contentType, module: files.module, entity: files.entity, entityId: files.entityId }).from(files)
      .where(inArray(files.id, rows.flatMap((x) => [x.photo.originalFileId, x.photo.annotatedFileId, sourceOriginal(x.photo)]).filter((x): x is string => !!x)))).map((f) => [f.id, f]));
    // archiver 8 exports ZipArchive and ships no types (as Sign uses it).
    // @ts-expect-error no type declarations for archiver 8
    const { ZipArchive } = (await import('archiver')) as { ZipArchive: new (o: object) => import('node:stream').Transform & { append(data: Buffer | string, o: { name: string; date?: Date }): void; finalize(): Promise<void> } };
    const label = rows[0]!.jobName && rows.every((x) => x.photo.jobId === rows[0]!.photo.jobId) ? rows[0]!.jobName : rows[0]!.customerName && rows.every((x) => x.photo.customerId === rows[0]!.photo.customerId) ? rows[0]!.customerName : 'ProTech photos';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName(label!)}.zip"; filename*=UTF-8''${encodeURIComponent(`${label} photos.zip`)}`);
    const archive = new ZipArchive({ zlib: { level: 0 } }); // JPEGs do not compress; store them
    archive.on('error', () => res.destroy());
    archive.pipe(res);
    const stopped = new AbortController();
    res.once('close', () => stopped.abort());
    const used = new Set<string>();
    const csv = [['file', 'taken', 'by', 'caption', 'tags', 'job', 'customer', 'latitude', 'longitude'].join(',')];
    for (const { photo: ph, jobName, customerName } of rows) {
      if (res.destroyed) break;
      const folder = safeName(jobName ?? customerName ?? 'Photos');
      const when = localStamp(ph.takenAt);
      const base = uniqueName(used, `${folder}/${when}${ph.caption ? ` ${safeName(ph.caption).slice(0, 60)}` : ''}`);
      const masterId = sourceOriginal(ph);
      const master = masterId && keys.get(masterId);
      const originalId = master && master.module === 'photos' && master.entity === 'photo' &&
        master.entityId === ph.id && master.key.startsWith('photos/') && master.type === 'image/jpeg'
        ? master.id : ph.originalFileId;
      for (const [fileId, suffix] of [[originalId, ''], [ph.annotatedFileId, ' (marked up)']] as const) {
        const f = fileId ? keys.get(fileId) : undefined;
        if (!f) continue;
        const data = await getStorage().get(f.key);
        if (!data) continue;
        if (res.destroyed) return;
        const name = `${base}${suffix}.${mediaExtension(f.type)}`;
        // Wait for each entry before reading another original. Buffering several
        // long videos while a phone downloads slowly could exhaust the function.
        const consumed = once(archive, 'entry', { signal: stopped.signal });
        archive.append(data, { name, date: ph.takenAt });
        try { await consumed; } catch { res.destroy(); return; }
        if (!suffix) csv.push([name, ph.takenAt.toISOString(), ph.takenByName ?? '', ph.caption ?? '', ph.tags.join(' '), jobName ?? '', customerName ?? '', ph.lat ?? '', ph.lng ?? ''].map(csvCell).join(','));
      }
    }
    archive.append(csv.join('\r\n') + '\r\n', { name: 'photos.csv' });
    await audit(db, req, { module: 'photos', action: 'photo.downloaded', after: { count: rows.length, jobId: q.jobId, customerId: q.customerId } });
    await archive.finalize();
  });

  // PHO-062: resolve the actual Photos folder on the server. Older clients
  // still send an explicit job or customer, including jobs without photos.
  // @mcp photos_move
  r.post('/move', async (req, res) => {
    const p = currentPrincipal(req);
    assertTake(p);
    const moved = await movePhotos(db, p, req, parseBody(moveBody, req));
    res.json({ moved });
  });

  // Triggered only from the Info sheet. Take the pin from an authorized photo,
  // never arbitrary coordinates supplied by the browser. Do not geocode the grid.
  // @mcp skip Reverse geocoding requires a signed-in session. photos_get can read an existing address.
  r.post('/:id/street-address', async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    const row = await loadVisible(db, p, uuidParam.parse(req.params.id));
    const { lat, lng } = row;
    if (row.deletedAt || lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng) ||
        Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
      return res.json({ streetAddress: null });
    }
    const saved = await photoWithNames(db, p, row);
    if (saved.streetAddress) return res.json({ streetAddress: saved.streetAddress, approximate: false });
    const address = await osmAddress(db, Number(lat.toFixed(4)), Number(lng.toFixed(4)));
    const streetAddress = photoAddress(streetFields(address));
    res.json({ streetAddress, approximate: true });
  });

  // @mcp photos_get
  r.get('/:id', async (req, res) => {
    const p = currentPrincipal(req);
    const row = await loadVisible(db, p, uuidParam.parse(req.params.id));
    res.json(await photoWithNames(db, p, row));
  });

  // PHO-030: caption and tags, edited inline.
  // @mcp photos_edit_metadata photos_add_caption
  r.patch('/:id', async (req, res) => {
    const p = currentPrincipal(req);
    const row = await editMetadata(db, req, uuidParam.parse(req.params.id), parseBody(z.object(metadata), req));
    res.json(await photoWithNames(db, p, row));
  });

  // PHO-031..035: save the drawing (vector JSON) and its flattened render; the original is never changed.
  // @mcp photos_markup_target
  r.put('/:id/markup', frame, async (req, res) => {
    const p = currentPrincipal(req);
    const row = await loadEditable(db, p, uuidParam.parse(req.params.id));
    if (isVideoType(row.extra?.videoType)) throw badRequest('Videos cannot be marked up.', 'invalid_body');
    const { meta, rest } = readFrame(req);
    const parsed = z.object({ markup: markupSchema, parts: z.array(z.object({ name: z.literal('annotated'), type: z.string().max(60), size: z.number().int().min(1) })).length(1) }).safeParse(meta);
    if (!parsed.success) throw badRequest('The drawing is not valid.', 'invalid_body');
    if (!markupChangesPhoto(parsed.data.markup)) throw badRequest('Nothing was drawn, cropped or turned.', 'empty_markup');
    const { annotated } = splitParts(rest, parsed.data.parts);
    const file = await saveFile(db, { module: 'photos', filename: `${row.id}-annotated.jpg`, contentType: annotated!.contentType, data: annotated!.data, entity: 'photo', entityId: row.id, uploadedById: p.userId });
    const [updated] = await db.update(photos).set({ markup: parsed.data.markup, annotatedFileId: file.id, markupUpdatedAt: new Date(), markupById: p.userId, updatedAt: new Date(), updatedById: p.userId })
      .where(eq(photos.id, row.id)).returning();
    await removeFiles(db, [row.annotatedFileId]);
    await audit(db, req, { module: 'photos', action: 'photo.marked_up', entity: 'photo', entityId: row.id, after: { shapes: parsed.data.markup.shapes.length, rotate: parsed.data.markup.rotate ?? 0, cropped: !!parsed.data.markup.crop } });
    res.json(await photoWithNames(db, p, updated!));
  });

  // @mcp photos_clear_markup
  r.delete('/:id/markup', async (req, res) => {
    const p = currentPrincipal(req);
    const updated = await clearMarkup(db, req, uuidParam.parse(req.params.id));
    res.json(await photoWithNames(db, p, updated));
  });

  // PHO-044: soft delete and restore, admins only.
  // @mcp photos_trash
  r.post('/delete', async (req, res) => {
    const p = currentPrincipal(req);
    if (!canDeletePhotos(p)) throw forbidden('Only admins delete photos.');
    const body = parseBody(z.object({ ids: z.array(uuidParam).min(1).max(500) }), req);
    const ids = [...new Set(body.ids.map((id) => id.toLowerCase()))];
    res.json(await trashPhotos(db, req, ids));
  });

  // @mcp photos_trash
  r.delete('/:id', async (req, res) => {
    const p = currentPrincipal(req);
    if (!canDeletePhotos(p)) throw forbidden('Only admins delete photos.');
    const row = await loadVisible(db, p, uuidParam.parse(req.params.id));
    if (!row.deletedAt) await db.update(photos).set({ deletedAt: new Date(), deletedById: p.userId, updatedAt: new Date() }).where(eq(photos.id, row.id));
    await audit(db, req, { module: 'photos', action: 'photo.deleted', entity: 'photo', entityId: row.id });
    res.json({ ok: true });
  });

  // @mcp photos_restore
  r.post('/:id/restore', async (req, res) => {
    const p = currentPrincipal(req);
    const updated = await restorePhoto(db, req, uuidParam.parse(req.params.id));
    res.json(await photoWithNames(db, p, updated));
  });

  // The image files, through the server with the same checks (no public URLs). Copies never change in place (a new
  // markup is a new file and a new ?v=), so the browser may keep them.
  // @mcp photos_get
  r.get('/:id/image/:variant', async (req, res) => {
    const p = currentPrincipal(req);
    const variant = z.enum(['thumb', 'display', 'original', 'annotated', 'companycam']).parse(req.params.variant);
    const row = await loadVisible(db, p, uuidParam.parse(req.params.id));
    const fileId = variant === 'companycam' ? sourceOriginal(row) : fileFor(row, variant);
    if (!fileId) throw notFound('This photo has no such copy.');
    const [f] = await db.select().from(files).where(eq(files.id, fileId));
    const storage = getStorage();
    if (variant === 'companycam' && (!f || f.module !== 'photos' || f.entity !== 'photo' ||
      f.entityId !== row.id || !f.storageKey.startsWith('photos/') || f.contentType !== 'image/jpeg'))
      throw notFound('This photo has no such copy.');
    if (f && isVideoType(f.contentType) && f.size > VIDEO_PART_BYTES && storage.signedReadUrl && req.query.download !== '1') {
      // Blob handles seeking directly after the normal access check. Never cache
      // a redirect past the lifetime of the short-lived private URL.
      res.setHeader('Cache-Control', 'private, no-store');
      return void res.redirect(302, await storage.signedReadUrl(f.storageKey, 10 * 60_000));
    }
    const data = f ? await storage.get(f.storageKey) : null;
    if (!f || !data) throw notFound('The photo is missing from storage.');
    res.setHeader('Content-Type', f.contentType);
    res.setHeader('Cache-Control', 'private, max-age=604800');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const video = isVideoType(f.contentType);
    if (req.query.download === '1') {
      const base = safeName(row.caption || (video ? 'video' : 'photo'));
      res.setHeader('Content-Disposition', `attachment; filename="${base}-${variant}.${mediaExtension(f.contentType)}"`);
    }
    // Safari probes video playback with a short byte range, then requests more as needed.
    if (video) {
      res.setHeader('Accept-Ranges', 'bytes');
      const ranges = req.range(data.length);
      if (ranges === -1) {
        res.status(416).set('Content-Range', `bytes */${data.length}`).end();
        return;
      }
      if (Array.isArray(ranges) && ranges.type === 'bytes' && ranges.length === 1) {
        const { start, end } = ranges[0]!;
        res.status(206).set('Content-Range', `bytes ${start}-${end}/${data.length}`);
        res.setHeader('Content-Length', end - start + 1);
        res.end(data.subarray(start, end + 1));
        return;
      }
    }
    res.setHeader('Content-Length', data.length);
    if (video && data.length > VIDEO_PART_BYTES) {
      // Explicit download keeps its original filename and streams past the response cap.
      Readable.from((function* () {
        for (let i = 0; i < data.length; i += 256 * 1024) yield data.subarray(i, i + 256 * 1024);
      })()).pipe(res);
    } else res.end(data);
  });

  return r;
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim() || 'photo';
const csvCell = (v: unknown) => { const s = String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

function localStamp(d: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}.${parts.minute}`;
}

function uniqueName(used: Set<string>, base: string) {
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i})`;
  used.add(name.toLowerCase());
  return name;
}

