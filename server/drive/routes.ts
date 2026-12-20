// Files REST, mounted at /api/drive (docs/features/files.md). Every route checks the person's rights on the server
// (server/drive/places.ts); downloads are checked on every request and never get a permanent public URL.
//   GET    /list?at=<location>                  a folder: subfolders, files, and "From <module>" documents
//   GET    /search?q=                           names across every place the person may see
//   GET    /trash                               what this person may restore; POST /trash/empty (admins)
//   POST   /folders {at, name, adminsOnly?}     new folder; PATCH /folders/:id {name?, adminsOnly?}
//   POST   /folders/:id/move {to} | /trash | /restore; DELETE /folders/:id (in the trash; Files manage)
//   POST   /uploads {at, name, size, contentType}  how to send the bytes (through the server, or straight to Blob)
//   PUT    /uploads/:id/content                 the bytes, small files;  POST /uploads/:id/complete  big files
//   DELETE /uploads/:id                         give up an upload
//   GET    /files/:id/content[?download=1]      the file; PATCH /files/:id {name}; POST /files/:id/move|trash|restore
//   DELETE /files/:id                           (in the trash; Files manage)
//   GET    /linked/:source/:id[?download=1]     a document another module keeps for the customer or job
import { Router, raw, type Request } from 'express';
import { z } from 'zod';
import { DRIVE_SERVER_UPLOAD_BYTES } from '@shared/drive';
import type { Db } from '../db';
import { forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import { getStorage } from '../platform/files';
import { ensureCustomerFolder, ensureJobFolder, folderInfo, isSessionAdmin, seesCustomers, seesDrive, canSee } from './places';
import { LINKED_SOURCES, loadLinked, type LinkedSource } from './linked';
import {
  cancelUpload, completeUpload, createFolder, deleteFileForever, deleteFolderForever, emptyTrash, fileForDownload, listPlace, listTrash, moveFile,
  moveFolder, planUpload, receiveUpload, renameFile, resolvePlace, restoreFile, restoreFolder, searchDrive, sendStored, trashFile, trashFolder,
  updateFolder,
} from './service';

const MODULE = 'drive';
/** Local and test storage have no request limit; on Vercel the server takes at most 4 MB (bigger files go to Blob). */
const LOCAL_UPLOAD_LIMIT = 256 * 1024 * 1024;
const smallBody = raw({ type: () => true, limit: DRIVE_SERVER_UPLOAD_BYTES + 1 });
const localBody = raw({ type: () => true, limit: LOCAL_UPLOAD_LIMIT });

const idOf = (req: Request) => uuidParam.parse(req.params.id);

export function driveRoutes(db: Db) {
  const r = Router();

  r.use((req, _res, next) => {
    if (!seesDrive(currentPrincipal(req))) return next(forbidden());
    next();
  });

  // @mcp drive_list drive_inspect
  r.get('/list', async (req, res) => {
    const p = currentPrincipal(req);
    const place = await resolvePlace(db, p, req.query.at);
    res.json(await listPlace(db, p, place));
  });

  // @mcp drive_search
  r.get('/search', async (req, res) => {
    const q = z.string().max(100).catch('').parse(req.query.q);
    res.json({ hits: await searchDrive(db, currentPrincipal(req), q) });
  });

  // @mcp drive_trash_list
  r.get('/trash', async (req, res) => {
    res.json({ entries: await listTrash(db, currentPrincipal(req)) });
  });

  r.post('/trash/empty', async (req, res) => {
    const p = currentPrincipal(req);
    // Admins only: it also empties folders other people cannot see.
    if (!isSessionAdmin(p)) throw forbidden('Only admins can empty the trash.');
    const out = await emptyTrash(db, new Date());
    await audit(db, req, { module: MODULE, action: 'drive.trash_emptied', after: out });
    res.json(out);
  });

  // ---------- Folders ----------

  // @mcp drive_create_folder
  r.post('/folders', async (req, res) => {
    const p = currentPrincipal(req);
    const body = parseBody(z.object({ at: z.string().max(80), name: z.string().max(300), adminsOnly: z.boolean().optional() }), req);
    const place = await resolvePlace(db, p, body.at);
    const out = await createFolder(db, p, place, body);
    await audit(db, req, { module: MODULE, action: 'drive.folder_created', entity: 'drive_folder', entityId: out.id, after: { name: out.name, at: body.at, adminsOnly: !!body.adminsOnly } });
    res.status(201).json(out);
  });

  // Visibility changes remain restricted to administrators using a signed-in session.
  // @mcp drive_rename
  r.patch('/folders/:id', async (req, res) => {
    const body = parseBody(z.object({ name: z.string().max(300).optional(), adminsOnly: z.boolean().optional() }), req);
    const out = await updateFolder(db, currentPrincipal(req), idOf(req), body);
    await audit(db, req, { module: MODULE, action: 'drive.folder_updated', entity: 'drive_folder', entityId: idOf(req), before: out.before, after: out.after });
    res.json({ ok: true });
  });

  r.post('/folders/:id/move', async (req, res) => {
    const p = currentPrincipal(req);
    const body = parseBody(z.object({ to: z.string().max(80) }), req);
    const out = await moveFolder(db, p, idOf(req), await resolvePlace(db, p, body.to));
    await audit(db, req, { module: MODULE, action: 'drive.folder_moved', entity: 'drive_folder', entityId: idOf(req), before: { parentId: out.from }, after: { parentId: out.to } });
    res.json({ ok: true });
  });

  // @mcp drive_trash
  r.post('/folders/:id/trash', async (req, res) => {
    await trashFolder(db, currentPrincipal(req), idOf(req));
    await audit(db, req, { module: MODULE, action: 'drive.folder_trashed', entity: 'drive_folder', entityId: idOf(req) });
    res.json({ ok: true });
  });

  // @mcp drive_restore
  r.post('/folders/:id/restore', async (req, res) => {
    await restoreFolder(db, currentPrincipal(req), idOf(req));
    await audit(db, req, { module: MODULE, action: 'drive.folder_restored', entity: 'drive_folder', entityId: idOf(req) });
    res.json({ ok: true });
  });

  r.delete('/folders/:id', async (req, res) => {
    await deleteFolderForever(db, currentPrincipal(req), idOf(req));
    await audit(db, req, { module: MODULE, action: 'drive.folder_deleted', entity: 'drive_folder', entityId: idOf(req) });
    res.json({ ok: true });
  });

  // ---------- Uploads ----------

  // @mcp drive_upload_start
  r.post('/uploads', async (req, res) => {
    const p = currentPrincipal(req);
    const body = parseBody(z.object({ at: z.string().max(80), name: z.string().min(1).max(300), size: z.number().int().min(0), contentType: z.string().max(200).catch('') }), req);
    const place = await resolvePlace(db, p, body.at);
    res.status(201).json(await planUpload(db, p, place, body));
  });

  // @mcp drive_upload_start drive_upload_status
  r.put('/uploads/:id/content', (req, res, next) => (getStorage().kind === 'local' ? localBody : smallBody)(req, res, next), async (req, res) => {
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const item = await receiveUpload(db, currentPrincipal(req), idOf(req), data);
    await audit(db, req, { module: MODULE, action: 'drive.file_uploaded', entity: 'drive_item', entityId: item.id, after: { name: item.name, size: item.size, folderId: item.folderId, via: 'server' } });
    res.json({ id: item.id });
  });

  r.post('/uploads/:id/complete', async (req, res) => {
    const item = await completeUpload(db, currentPrincipal(req), idOf(req));
    await audit(db, req, { module: MODULE, action: 'drive.file_uploaded', entity: 'drive_item', entityId: item.id, after: { name: item.name, size: item.size, folderId: item.folderId, via: 'blob' } });
    res.json({ id: item.id });
  });

  r.delete('/uploads/:id', async (req, res) => {
    await cancelUpload(db, currentPrincipal(req), idOf(req));
    res.json({ ok: true });
  });

  // ---------- Files ----------

  r.get('/files/:id/content', async (req, res) => {
    const item = await fileForDownload(db, currentPrincipal(req), idOf(req));
    await sendStored(res, getStorage(), item, req.query.download === '1');
  });

  // @mcp drive_rename
  r.patch('/files/:id', async (req, res) => {
    const body = parseBody(z.object({ name: z.string().max(300) }), req);
    const out = await renameFile(db, currentPrincipal(req), idOf(req), body.name);
    await audit(db, req, { module: MODULE, action: 'drive.file_renamed', entity: 'drive_item', entityId: idOf(req), before: { name: out.before }, after: { name: out.after } });
    res.json({ ok: true });
  });

  // @mcp drive_move_file
  r.post('/files/:id/move', async (req, res) => {
    const p = currentPrincipal(req);
    const body = parseBody(z.object({ to: z.string().max(80) }), req);
    const out = await moveFile(db, p, idOf(req), await resolvePlace(db, p, body.to));
    await audit(db, req, { module: MODULE, action: 'drive.file_moved', entity: 'drive_item', entityId: idOf(req), before: { folderId: out.from }, after: { folderId: out.to } });
    res.json({ ok: true });
  });

  // @mcp drive_trash
  r.post('/files/:id/trash', async (req, res) => {
    await trashFile(db, currentPrincipal(req), idOf(req));
    await audit(db, req, { module: MODULE, action: 'drive.file_trashed', entity: 'drive_item', entityId: idOf(req) });
    res.json({ ok: true });
  });

  // @mcp drive_restore
  r.post('/files/:id/restore', async (req, res) => {
    await restoreFile(db, currentPrincipal(req), idOf(req));
    await audit(db, req, { module: MODULE, action: 'drive.file_restored', entity: 'drive_item', entityId: idOf(req) });
    res.json({ ok: true });
  });

  r.delete('/files/:id', async (req, res) => {
    await deleteFileForever(db, currentPrincipal(req), idOf(req));
    await audit(db, req, { module: MODULE, action: 'drive.file_deleted', entity: 'drive_item', entityId: idOf(req) });
    res.json({ ok: true });
  });

  // ---------- Documents other modules keep ----------

  r.get('/linked/:source/:id', async (req, res) => {
    const p = currentPrincipal(req);
    const source = String(req.params.source) as LinkedSource;
    if (!(LINKED_SOURCES as readonly string[]).includes(source)) throw notFound();
    const id = source === 'projects' ? z.string().min(1).max(80).parse(req.params.id) : idOf(req);
    const doc = await loadLinked(db, p, source, id);
    // Shown in a customer's or job's folder: the person must also be able to open that folder.
    if (!doc || !seesCustomers(p) || (!doc.customerId && !doc.jobIds.length)) throw notFound();
    const folderId = doc.jobIds[0] ? await ensureJobFolder(db, doc.jobIds[0]) : await ensureCustomerFolder(db, doc.customerId!);
    const info = folderId ? await folderInfo(db, folderId) : null;
    if (!info || !canSee(p, info.space, info.adminsOnly)) throw notFound();
    await sendStored(res, getStorage(), { storageKey: doc.storageKey, name: doc.name, contentType: doc.contentType, size: doc.size }, req.query.download === '1');
  });

  return r;
}
