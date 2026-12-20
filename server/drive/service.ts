// Files (docs/features/files.md): listing, folders, uploads, rename, move, trash and search. The routes and the bot
// tools call these; every function checks the person's rights itself (server/drive/places.ts).
import type { Response } from 'express';
import { sql } from 'drizzle-orm';
import {
  cleanName, DRIVE_MAX_BYTES, DRIVE_SERVER_UPLOAD_BYTES, TRASH_DAYS,
  type DriveFileEntry, type DriveFolderEntry, type DriveListing, type DriveLocation, type DriveSearchHit, type DriveTrashEntry, type DriveUploadPlan,
} from '@shared/drive';
import type { DriveItem } from '@shared/schema';
import type { Db } from '../db';
import { getStorage, storedSize, type FileStorage } from '../platform/files';
import { randomToken, sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../lib/http';
import type { Principal } from '../access/permissions';
import {
  breadcrumbs, canAdd, canChange, canManage, canSee, folderInfo, folderInfos, isSessionAdmin, locationOf, placeAllows, placeName, resolvePlace,
  seesCustomers, seesDrive, whereText, type FolderInfo, type Place, type Space,
} from './places';
import { linkedForCustomer, linkedForJob } from './linked';

type Row = Record<string, unknown>;
const time = (v: unknown) => v instanceof Date ? v : new Date(String(v));
const iso = (v: unknown) => time(v).toISOString();
const COMPANY: Space = { kind: 'company' };
const DAY = 86_400_000;
/** How long the browser has to send a big file once the server has handed it a token. */
const UPLOAD_WINDOW_MS = 30 * 60 * 1000;

function toItem(r: Row): DriveItem {
  return {
    id: String(r.id), folderId: (r.folder_id as string | null) ?? null, name: String(r.name), contentType: String(r.content_type), size: Number(r.size),
    sha256: (r.sha256 as string | null) ?? null, storageKey: String(r.storage_key), status: String(r.status) as DriveItem['status'],
    uploadedById: (r.uploaded_by_id as string | null) ?? null, uploadedByName: (r.uploaded_by_name as string | null) ?? null,
    createdAt: time(r.created_at), updatedAt: time(r.updated_at),
    deletedAt: r.deleted_at ? time(r.deleted_at) : null, deletedById: (r.deleted_by_id as string | null) ?? null,
  };
}

/** The place a file sits in (the top level, or its folder). */
async function itemPlace(db: Db, item: DriveItem, infos?: Map<string, FolderInfo>): Promise<Place | null> {
  if (!item.folderId) return { kind: 'root' };
  const info = infos ? infos.get(item.folderId) : await folderInfo(db, item.folderId);
  return info ? { kind: 'folder', info } : null;
}

const spaceOf = (place: Place): Space => (place.kind === 'folder' ? place.info.space : COMPANY);
const adminsOnlyOf = (place: Place) => place.kind === 'folder' && place.info.adminsOnly;
const trashedOf = (place: Place) => place.kind === 'folder' && place.info.trashed;

export function fileUrl(id: string) {
  return `/api/drive/files/${id}/content`;
}

function fileEntry(p: Principal, item: DriveItem, place: Place): DriveFileEntry {
  return {
    id: item.id, name: item.name, contentType: item.contentType, size: item.size, updatedAt: item.updatedAt.toISOString(),
    uploadedByName: item.uploadedByName, canEdit: canChange(p, spaceOf(place), adminsOnlyOf(place), item.uploadedById), url: fileUrl(item.id),
  };
}

// ---------- Listing ----------

export async function listPlace(db: Db, p: Principal, place: Place): Promise<DriveListing> {
  const folders: DriveFolderEntry[] = [];
  let files: DriveFileEntry[] = [];
  let linked: DriveListing['linked'] = [];
  const folderId = place.kind === 'folder' ? place.info.folder.id : null;

  if (place.kind === 'customers') {
    const customers = (await db.execute(sql`select id, display_name, updated_at from core.customers
      where merged_into_id is null and removed_at is null order by lower(display_name), id limit 5000`)).rows as Row[];
    folders.push(...customers.map((c): DriveFolderEntry => ({ at: `customer:${c.id}`, id: null, name: String(c.display_name), kind: 'customer', adminsOnly: false, updatedAt: null, canEdit: false })));
    const loose = (await db.execute(sql`select id, name from core.projects where customer_id is null order by lower(name), id limit 500`)).rows as Row[];
    folders.push(...loose.map((j): DriveFolderEntry => ({ at: `job:${j.id}`, id: null, name: String(j.name), kind: 'job', adminsOnly: false, updatedAt: null, canEdit: false })));
  } else {
    if (place.kind === 'root' && seesCustomers(p)) {
      folders.push({ at: 'customers', id: null, name: 'Customers', kind: 'customers', adminsOnly: false, updatedAt: null, canEdit: false });
    }
    if (place.kind === 'folder' && place.info.folder.kind === 'customer' && place.info.space.kind === 'customer') {
      const jobs = (await db.execute(sql`select id, name, updated_at from core.projects where customer_id = ${place.info.space.customerId}
        order by (status = 'active') desc, lower(name), id limit 200`)).rows as Row[];
      folders.push(...jobs.map((j): DriveFolderEntry => ({ at: `job:${j.id}`, id: null, name: String(j.name), kind: 'job', adminsOnly: false, updatedAt: null, canEdit: false })));
    }
    const sub = (await db.execute(folderId
      ? sql`select * from core.drive_folders where parent_id = ${folderId} and deleted_at is null order by lower(name), id`
      : sql`select * from core.drive_folders where parent_id is null and kind = 'folder' and deleted_at is null order by lower(name), id`)).rows as Row[];
    const space = spaceOf(place);
    const parentAdminsOnly = adminsOnlyOf(place);
    for (const f of sub) {
      const adminsOnly = parentAdminsOnly || !!f.admins_only;
      if (!canSee(p, space, adminsOnly)) continue;
      folders.push({
        at: `folder:${f.id}`, id: String(f.id), name: String(f.name), kind: 'folder', adminsOnly: !!f.admins_only, updatedAt: iso(f.updated_at),
        canEdit: canChange(p, space, adminsOnly, (f.created_by_id as string | null) ?? null),
      });
    }
    const items = (await db.execute(folderId
      ? sql`select * from core.drive_items where folder_id = ${folderId} and status = 'ready' and deleted_at is null order by lower(name), id`
      : sql`select * from core.drive_items where folder_id is null and status = 'ready' and deleted_at is null order by lower(name), id`)).rows as Row[];
    files = items.map((r) => fileEntry(p, toItem(r), place));
    if (place.kind === 'folder' && place.info.chain.length === 1) {
      const s = place.info.space;
      if (s.kind === 'customer') linked = await linkedForCustomer(db, p, s.customerId);
      if (s.kind === 'job') linked = await linkedForJob(db, p, s.jobId);
    }
  }
  return {
    at: place.kind === 'folder' ? locationOf(place.info.folder) : place.kind,
    name: placeName(place), kind: place.kind === 'folder' ? place.info.folder.kind : place.kind, folderId,
    adminsOnly: adminsOnlyOf(place), breadcrumbs: breadcrumbs(place, p), canUpload: placeAllows(p, place, 'add'),
    canSetAdminsOnly: isSessionAdmin(p) && spaceOf(place).kind === 'company',
    folders, files, linked,
  };
}

// ---------- Folders ----------

export async function createFolder(db: Db, p: Principal, place: Place, input: { name: string; adminsOnly?: boolean }) {
  if (place.kind === 'customers') throw badRequest('Customer folders are made automatically.');
  if (!placeAllows(p, place, 'add')) throw forbidden('You cannot add folders here.');
  const name = cleanName(input.name);
  if (!name) throw badRequest('Give the folder a name.');
  if (input.adminsOnly && !(isSessionAdmin(p) && spaceOf(place).kind === 'company')) throw forbidden('Only admins can make an admins-only folder.');
  const parentId = place.kind === 'folder' ? place.info.folder.id : null;
  const [row] = (await db.execute(sql`insert into core.drive_folders (kind, parent_id, name, admins_only, created_by_id)
    values ('folder', ${parentId}, ${name}, ${!!input.adminsOnly}, ${p.userId}) returning *`)).rows as Row[];
  return { id: String(row!.id), name, at: `folder:${row!.id}` as DriveLocation };
}

/** A folder people made, checked for the right to see it (404) and, for 'change', to change it (403). */
async function folderFor(db: Db, p: Principal, id: string, need: 'see' | 'change', opts: { trashed?: boolean } = {}) {
  const info = await folderInfo(db, id);
  if (!info || info.folder.kind !== 'folder' || !canSee(p, info.space, info.adminsOnly)) throw notFound();
  if (opts.trashed === true && !info.folder.deletedAt) throw notFound();
  if (opts.trashed === false && info.trashed) throw notFound();
  if (need === 'change' && !canChange(p, info.space, info.adminsOnly, info.folder.createdById)) throw forbidden('You cannot change this folder.');
  return info;
}

export async function updateFolder(db: Db, p: Principal, id: string, input: { name?: string; adminsOnly?: boolean }) {
  const info = await folderFor(db, p, id, 'change', { trashed: false });
  const name = input.name === undefined ? info.folder.name : cleanName(input.name);
  if (!name) throw badRequest('Give the folder a name.');
  let adminsOnly = info.folder.adminsOnly;
  if (input.adminsOnly !== undefined && input.adminsOnly !== adminsOnly) {
    if (!isSessionAdmin(p) || info.space.kind !== 'company') throw forbidden('Only admins can change who sees a company folder.');
    adminsOnly = input.adminsOnly;
  }
  await db.execute(sql`update core.drive_folders set name = ${name}, admins_only = ${adminsOnly}, updated_at = now() where id = ${id}`);
  return { before: { name: info.folder.name, adminsOnly: info.folder.adminsOnly }, after: { name, adminsOnly } };
}

export async function moveFolder(db: Db, p: Principal, id: string, to: Place) {
  const info = await folderFor(db, p, id, 'change', { trashed: false });
  if (to.kind === 'customers') throw badRequest('Pick a customer’s folder.');
  if (!placeAllows(p, to, 'add')) throw forbidden('You cannot add to that folder.');
  if (to.kind === 'folder' && to.info.chain.some((f) => f.id === id)) throw badRequest('A folder cannot go inside itself.');
  if (info.folder.adminsOnly && spaceOf(to).kind !== 'company') throw badRequest('Admins-only folders stay with the company folders.');
  const parentId = to.kind === 'folder' ? to.info.folder.id : null;
  await db.execute(sql`update core.drive_folders set parent_id = ${parentId}, updated_at = now() where id = ${id}`);
  return { from: info.folder.parentId, to: parentId };
}

export async function trashFolder(db: Db, p: Principal, id: string) {
  await folderFor(db, p, id, 'change', { trashed: false });
  await db.execute(sql`update core.drive_folders set deleted_at = now(), deleted_by_id = ${p.userId} where id = ${id}`);
}

export async function restoreFolder(db: Db, p: Principal, id: string) {
  const info = await folderFor(db, p, id, 'change', { trashed: true });
  // Inside a folder that is itself in the trash: it comes back where that folder stood.
  const parentId = restoreTarget(info.chain.slice(1));
  await db.execute(sql`update core.drive_folders set deleted_at = null, deleted_by_id = null, parent_id = ${parentId === undefined ? info.folder.parentId : parentId}, updated_at = now() where id = ${id}`);
}

/** undefined: the parent chain is fine; otherwise the folder to put it in (null = top level). */
function restoreTarget(parents: FolderInfo['chain']): string | null | undefined {
  let top = -1;
  parents.forEach((f, i) => { if (f.deletedAt) top = i; });
  if (top < 0) return undefined;
  return parents[top + 1]?.id ?? null;
}

export async function deleteFolderForever(db: Db, p: Principal, id: string) {
  if (!canManage(p)) throw forbidden('Only Files managers can delete for good.');
  const info = await folderFor(db, p, id, 'see', { trashed: true });
  await purgeFolders(db, [info.folder.id]);
}

// ---------- Files ----------

async function itemFor(db: Db, p: Principal, id: string, need: 'see' | 'change', opts: { trashed?: boolean } = { trashed: false }) {
  const [r] = (await db.execute(sql`select * from core.drive_items where id = ${id} and status = 'ready'`)).rows as Row[];
  if (!r) throw notFound();
  const item = toItem(r);
  const place = await itemPlace(db, item);
  if (!place || !canSee(p, spaceOf(place), adminsOnlyOf(place))) throw notFound();
  if (opts.trashed === false && (item.deletedAt || trashedOf(place))) throw notFound();
  if (opts.trashed === true && !item.deletedAt) throw notFound();
  if (need === 'change' && !canChange(p, spaceOf(place), adminsOnlyOf(place), item.uploadedById)) throw forbidden('You cannot change this file.');
  return { item, place };
}

export function driveArea(place: Place) {
  if (adminsOnlyOf(place)) return 'admins-only';
  const space = spaceOf(place);
  return space.kind === 'company' ? 'company' : space.kind === 'job' ? `job:${space.jobId}` : `customer:${space.customerId}`;
}

/** Only ready files and regular folders. Share the same ancestry checks as opening and editing them. */
export async function inspectEntry(db: Db, p: Principal, type: 'file' | 'folder', id: string) {
  if (type === 'folder') {
    const info = await folderFor(db, p, id, 'see', { trashed: false });
    const place: Place = { kind: 'folder', info };
    const crumbs = breadcrumbs(place, p);
    return {
      type, id: info.folder.id, name: info.folder.name, at: locationOf(info.folder),
      parentAt: crumbs.at(-2)!.at, area: driveArea(place), path: crumbs.map(c => c.label).join(' › '),
      updatedAt: info.folder.updatedAt.toISOString(), canEdit: canChange(p, info.space, info.adminsOnly, info.folder.createdById),
    };
  }
  const { item, place } = await itemFor(db, p, id, 'see');
  const crumbs = breadcrumbs(place, p);
  return {
    type, id: item.id, name: item.name, parentAt: crumbs.at(-1)!.at, area: driveArea(place),
    path: [...crumbs.map(c => c.label), item.name].join(' › '), contentType: item.contentType, size: item.size,
    updatedAt: item.updatedAt.toISOString(), canEdit: canChange(p, spaceOf(place), adminsOnlyOf(place), item.uploadedById),
  };
}

export async function fileForDownload(db: Db, p: Principal, id: string) {
  return (await itemFor(db, p, id, 'see')).item;
}

export async function renameFile(db: Db, p: Principal, id: string, name: string) {
  const { item } = await itemFor(db, p, id, 'change');
  const clean = cleanName(name);
  if (!clean) throw badRequest('Give the file a name.');
  await db.execute(sql`update core.drive_items set name = ${clean}, updated_at = now() where id = ${id}`);
  return { before: item.name, after: clean };
}

export async function moveFile(db: Db, p: Principal, id: string, to: Place) {
  const { item } = await itemFor(db, p, id, 'change');
  if (to.kind === 'customers') throw badRequest('Pick a customer’s folder.');
  if (!placeAllows(p, to, 'add')) throw forbidden('You cannot add to that folder.');
  const folderId = to.kind === 'folder' ? to.info.folder.id : null;
  await db.execute(sql`update core.drive_items set folder_id = ${folderId}, updated_at = now() where id = ${id}`);
  return { from: item.folderId, to: folderId };
}

export async function trashFile(db: Db, p: Principal, id: string) {
  await itemFor(db, p, id, 'change');
  await db.execute(sql`update core.drive_items set deleted_at = now(), deleted_by_id = ${p.userId} where id = ${id}`);
}

export async function restoreFile(db: Db, p: Principal, id: string) {
  const { item, place } = await itemFor(db, p, id, 'change', { trashed: true });
  const target = place.kind === 'folder' ? restoreTarget(place.info.chain) : undefined;
  await db.execute(sql`update core.drive_items set deleted_at = null, deleted_by_id = null, folder_id = ${target === undefined ? item.folderId : target}, updated_at = now() where id = ${id}`);
}

// Agent restores never skip a missing or trashed parent. Resolve the actual location again
// in the same transaction and reject changes rather than silently moving to a different folder.
export async function inspectTrash(db: Db, p: Principal, type: 'file' | 'folder', id: string) {
  if (type === 'folder') {
    const info = await folderFor(db, p, id, 'change', { trashed: true });
    if (info.chain.slice(1).some(f => f.deletedAt)) throw conflict('Restore the parent folder first.');
    const crumbs = breadcrumbs({ kind: 'folder', info }, p);
    return { type, id, name: info.folder.name, parentAt: crumbs.at(-2)!.at,
      where: crumbs.slice(1, -1).map(c => c.label).join(' › ') || 'Files', deletedAt: info.folder.deletedAt!.toISOString() };
  }
  const { item, place } = await itemFor(db, p, id, 'change', { trashed: true });
  if (trashedOf(place)) throw conflict('Restore the parent folder first.');
  return { type, id, name: item.name, parentAt: breadcrumbs(place, p).at(-1)!.at, where: whereText(place, p),
    deletedAt: item.deletedAt!.toISOString() };
}

export async function uploadStatus(db: Db, p: Principal, id: string) {
  const [r] = (await db.execute(sql`select * from core.drive_items where id = ${id} and uploaded_by_id = ${p.userId}
    and deleted_at is null and (status = 'ready' or (status = 'uploading' and created_at > now() - interval '1 day'))`)).rows as Row[];
  if (!r) throw notFound('Upload not found.');
  const item = toItem(r);
  const place = await itemPlace(db, item);
  if (!place || trashedOf(place) || !placeAllows(p, place, 'see')) throw notFound('Upload not found.');
  return { id, status: item.status, name: item.name, size: item.size, contentType: item.contentType,
    parentAt: breadcrumbs(place, p).at(-1)!.at, updatedAt: item.updatedAt.toISOString(),
    ...(item.status === 'uploading' && item.size <= DRIVE_SERVER_UPLOAD_BYTES && placeAllows(p, place, 'add')
      ? { uploadPath: `/api/drive/uploads/${id}/content` } : {}) };
}

export async function deleteFileForever(db: Db, p: Principal, id: string) {
  if (!canManage(p)) throw forbidden('Only Files managers can delete for good.');
  const { item } = await itemFor(db, p, id, 'see', { trashed: true });
  await getStorage().delete(item.storageKey).catch(() => undefined);
  await db.execute(sql`delete from core.drive_items where id = ${id}`);
}

// ---------- Uploads ----------

function storageKeyFor(name: string) {
  const safe = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(-100) || 'file';
  return `drive/${new Date().toISOString().slice(0, 7)}/${randomToken(16)}/${safe}`;
}

/**
 * Step 1 of an upload: checks the person may add files here, records the file as 'uploading' and says how to send
 * the bytes: through the server (up to 4 MB, Vercel's request limit), or straight to private Vercel Blob with a
 * token for this one file, its size and 30 minutes.
 */
export async function planUpload(db: Db, p: Principal, place: Place, input: { name: string; size: number; contentType: string }, requestId?: string): Promise<DriveUploadPlan> {
  if (place.kind === 'customers') throw badRequest('Open a customer’s folder first.');
  if (!placeAllows(p, place, 'add')) throw forbidden('You cannot add files here.');
  const name = cleanName(input.name);
  if (!name) throw badRequest('The file needs a name.');
  if (input.size < 1) throw badRequest('The file is empty.', 'empty');
  if (input.size > DRIVE_MAX_BYTES) throw new HttpError(413, 'Files can be up to 2 GB.', 'too_large');
  const contentType = /^[\w.+-]+\/[\w.+-]+$/.test(input.contentType) ? input.contentType.toLowerCase() : 'application/octet-stream';
  const storage = getStorage();
  const direct = input.size > DRIVE_SERVER_UPLOAD_BYTES && !!storage.grantUpload;
  if (input.size > DRIVE_SERVER_UPLOAD_BYTES && !direct && storage.kind === 'blob') throw new HttpError(413, 'Files over 4 MB need direct uploads.', 'too_large');
  const key = storageKeyFor(name);
  const folderId = place.kind === 'folder' ? place.info.folder.id : null;
  const [row] = (await db.execute(sql`insert into core.drive_items (id, folder_id, name, content_type, size, storage_key, status, uploaded_by_id, uploaded_by_name)
    values (coalesce(${requestId ?? null}::uuid,gen_random_uuid()), ${folderId}, ${name}, ${contentType}, ${input.size}, ${key}, 'uploading', ${p.userId}, ${p.name}) on conflict (id) do nothing returning id`)).rows as Row[];
  if (!row) throw conflict('Upload ID already used. Check drive_upload_status before retrying.');
  const id = String(row.id);
  if (direct) {
    const clientToken = await storage.grantUpload!(key, { maxBytes: input.size, validForMs: UPLOAD_WINDOW_MS });
    return { id, mode: 'direct', pathname: key, clientToken, completeUrl: `/api/drive/uploads/${id}/complete` };
  }
  return { id, mode: 'server', url: `/api/drive/uploads/${id}/content` };
}

async function pendingUpload(db: Db, p: Principal, id: string) {
  const [r] = (await db.execute(sql`select * from core.drive_items where id = ${id} and status = 'uploading' and uploaded_by_id = ${p.userId}
    and created_at > now() - interval '1 day'`)).rows as Row[];
  if (!r) throw notFound('That upload is not waiting any more. Please try again.');
  const item = toItem(r);
  // Still allowed to add there (the folder may have gone to the trash meanwhile).
  const place = await itemPlace(db, item);
  if (!place || trashedOf(place) || !placeAllows(p, place, 'add')) throw forbidden('You cannot add files there any more.');
  return item;
}

/** Step 2, small files: the bytes come through the server. */
export async function receiveUpload(db: Db, p: Principal, id: string, data: Buffer) {
  const item = await pendingUpload(db, p, id);
  if (!data.length) throw badRequest('The file is empty.', 'empty');
  const storage = getStorage();
  if (storage.kind === 'blob' && data.length > DRIVE_SERVER_UPLOAD_BYTES) throw new HttpError(413, 'Request too large.', 'too_large');
  if (data.length !== item.size) throw badRequest('The file that arrived is not the size that was announced. Please try again.');
  await storage.put(item.storageKey, data, item.contentType);
  await db.execute(sql`update core.drive_items set status = 'ready', sha256 = ${sha256(data)}, updated_at = now() where id = ${id}`);
  return { ...item, status: 'ready' as const };
}

/** Step 2, big files: the browser has sent them to Blob; the server checks the object is there before listing it. */
export async function completeUpload(db: Db, p: Principal, id: string) {
  const item = await pendingUpload(db, p, id);
  const storage = getStorage();
  const size = await storedSize(storage, item.storageKey);
  if (size === null) throw badRequest('The file has not arrived yet. Please try again.', 'not_received');
  if (size > DRIVE_MAX_BYTES || size > item.size) {
    await storage.delete(item.storageKey).catch(() => undefined);
    await db.execute(sql`delete from core.drive_items where id = ${id}`);
    throw new HttpError(413, 'The file is bigger than was announced.', 'too_large');
  }
  await db.execute(sql`update core.drive_items set status = 'ready', size = ${size}, updated_at = now() where id = ${id}`);
  return { ...item, size, status: 'ready' as const };
}

export async function cancelUpload(db: Db, p: Principal, id: string) {
  const [r] = (await db.execute(sql`select * from core.drive_items where id = ${id} and status = 'uploading' and uploaded_by_id = ${p.userId}`)).rows as Row[];
  if (!r) return;
  await getStorage().delete(String(r.storage_key)).catch(() => undefined);
  await db.execute(sql`delete from core.drive_items where id = ${id}`);
}

// ---------- Downloads ----------

/**
 * Sends a stored file after the caller has checked access: small files through the server; bigger ones (Blob
 * only) as a redirect to a signed URL that expires in 5 minutes. Never a permanent public URL.
 */
export async function sendStored(res: Response, storage: FileStorage, f: { storageKey: string; name: string; contentType: string; size: number | null }, download: boolean) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (storage.signedReadUrl) {
    const size = f.size ?? (await storedSize(storage, f.storageKey));
    if (size === null) throw notFound('The file is missing from storage.');
    if (size > DRIVE_SERVER_UPLOAD_BYTES) return void res.redirect(302, await storage.signedReadUrl(f.storageKey, 5 * 60 * 1000));
  }
  const data = await storage.get(f.storageKey);
  if (!data) throw notFound('The file is missing from storage.');
  const inline = !download && /^(image\/(png|jpe?g|gif|webp|avif|bmp)|application\/pdf|video\/(mp4|webm|quicktime)|audio\/[\w.+-]+)$/i.test(f.contentType);
  res.setHeader('Content-Type', f.contentType);
  res.setHeader('Content-Length', String(data.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${f.name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.end(data);
}

// ---------- Search ----------

const like = (q: string) => `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Files and folders whose name contains the words, in every place this person may see. */
export async function searchDrive(db: Db, p: Principal, q: string, limit = 50): Promise<DriveSearchHit[]> {
  const text = q.trim();
  if (text.length < 2 || !seesDrive(p)) return [];
  const pattern = like(text);
  const hits: DriveSearchHit[] = [];
  const items = ((await db.execute(sql`select * from core.drive_items where status = 'ready' and deleted_at is null and lower(name) like ${pattern}
    order by updated_at desc, id limit 300`)).rows as Row[]).map(toItem);
  const folders = (await db.execute(sql`select id from core.drive_folders where kind = 'folder' and deleted_at is null and lower(name) like ${pattern}
    order by updated_at desc, id limit 200`)).rows as Row[];
  const infos = await folderInfos(db, [...items.map((i) => i.folderId).filter((x): x is string => !!x), ...folders.map((f) => String(f.id))]);
  if (seesCustomers(p)) {
    const customers = (await db.execute(sql`select id, display_name from core.customers where merged_into_id is null and removed_at is null
      and lower(display_name) like ${pattern} order by lower(display_name), id limit 10`)).rows as Row[];
    hits.push(...customers.map((c): DriveSearchHit => ({ type: 'folder', id: null, name: String(c.display_name), at: `customer:${c.id}`, where: 'Customers', contentType: null, size: null, url: null })));
    const jobs = (await db.execute(sql`select j.id, j.name, c.display_name from core.projects j left join core.customers c on c.id = j.customer_id
      where lower(j.name) like ${pattern} order by lower(j.name), j.id limit 10`)).rows as Row[];
    hits.push(...jobs.map((j): DriveSearchHit => ({ type: 'folder', id: null, name: String(j.name), at: `job:${j.id}`, where: ['Customers', j.display_name].filter(Boolean).join(' › '), contentType: null, size: null, url: null })));
  }
  for (const f of folders) {
    const info = infos.get(String(f.id));
    if (!info || info.trashed || !canSee(p, info.space, info.adminsOnly)) continue;
    const place: Place = { kind: 'folder', info };
    const parent = breadcrumbs(place, p).slice(1, -1).map((c) => c.label).join(' › ') || 'Files';
    hits.push({ type: 'folder', id: info.folder.id, name: info.folder.name, at: `folder:${info.folder.id}`, where: parent, contentType: null, size: null, url: null });
  }
  for (const item of items) {
    const place = await itemPlace(db, item, infos);
    if (!place || trashedOf(place) || !canSee(p, spaceOf(place), adminsOnlyOf(place))) continue;
    const at: DriveLocation = place.kind === 'folder' ? locationOf(place.info.folder) : 'root';
    hits.push({ type: 'file', id: item.id, name: item.name, at, where: whereText(place, p), contentType: item.contentType, size: item.size, url: fileUrl(item.id) });
  }
  return hits.slice(0, limit);
}

// ---------- Trash ----------

export async function listTrash(db: Db, p: Principal): Promise<DriveTrashEntry[]> {
  if (!seesDrive(p)) return [];
  const items = ((await db.execute(sql`select * from core.drive_items where status = 'ready' and deleted_at is not null order by deleted_at desc limit 500`)).rows as Row[]).map(toItem);
  const folders = (await db.execute(sql`select id from core.drive_folders where kind = 'folder' and deleted_at is not null order by deleted_at desc limit 500`)).rows as Row[];
  const infos = await folderInfos(db, [...items.map((i) => i.folderId).filter((x): x is string => !!x), ...folders.map((f) => String(f.id))]);
  const userIds = new Set<string>();
  const out: Array<DriveTrashEntry & { by: string | null }> = [];
  const purgeOn = (d: Date) => new Date(d.getTime() + TRASH_DAYS * DAY).toISOString();
  for (const f of folders) {
    const info = infos.get(String(f.id));
    if (!info || !info.folder.deletedAt || !canChange(p, info.space, info.adminsOnly, info.folder.createdById)) continue;
    const parent = breadcrumbs({ kind: 'folder', info }, p).slice(1, -1).map((c) => c.label).join(' › ') || 'Files';
    out.push({ type: 'folder', id: info.folder.id, name: info.folder.name, contentType: null, size: null, deletedAt: info.folder.deletedAt.toISOString(), deletedByName: null, where: parent, purgeOn: purgeOn(info.folder.deletedAt), by: info.folder.deletedById });
    if (info.folder.deletedById) userIds.add(info.folder.deletedById);
  }
  for (const item of items) {
    const place = await itemPlace(db, item, infos);
    if (!place || !canChange(p, spaceOf(place), adminsOnlyOf(place), item.uploadedById)) continue;
    out.push({ type: 'file', id: item.id, name: item.name, contentType: item.contentType, size: item.size, deletedAt: item.deletedAt!.toISOString(), deletedByName: null, where: whereText(place, p), purgeOn: purgeOn(item.deletedAt!), by: item.deletedById });
    if (item.deletedById) userIds.add(item.deletedById);
  }
  const names = new Map<string, string>();
  if (userIds.size) {
    for (const u of (await db.execute(sql`select id, name from core.users where id in (${sql.join([...userIds].map((i) => sql`${i}::uuid`), sql`, `)})`)).rows as Row[]) names.set(String(u.id), String(u.name));
  }
  return out
    .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
    .map(({ by, ...e }) => ({ ...e, deletedByName: by ? names.get(by) ?? null : null }));
}

/** Deletes folders, everything inside them and their stored files. */
async function purgeFolders(db: Db, ids: string[]) {
  if (!ids.length) return 0;
  const list = sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
  const keys = (await db.execute(sql`
    with recursive tree as (
      select id from core.drive_folders where id in (${list})
      union all
      select f.id from core.drive_folders f join tree t on f.parent_id = t.id
    )
    select storage_key from core.drive_items where folder_id in (select id from tree)`)).rows as Row[];
  for (const k of keys) await getStorage().delete(String(k.storage_key)).catch(() => undefined);
  await db.execute(sql`delete from core.drive_folders where id in (${list})`);
  return keys.length;
}

/**
 * Empties the trash: everything trashed before `before` (30 days ago for the daily job; now for "Empty trash"), and
 * uploads that never finished within a day.
 */
export async function emptyTrash(db: Db, before: Date) {
  const items = (await db.execute(sql`select id, storage_key from core.drive_items
    where (deleted_at is not null and deleted_at < ${before.toISOString()}::timestamptz)
       or (status = 'uploading' and created_at < now() - interval '1 day')`)).rows as Row[];
  for (const r of items) await getStorage().delete(String(r.storage_key)).catch(() => undefined);
  if (items.length) await db.execute(sql`delete from core.drive_items where id in (${sql.join(items.map((r) => sql`${String(r.id)}::uuid`), sql`, `)})`);
  const folders = (await db.execute(sql`select id from core.drive_folders where deleted_at is not null and deleted_at < ${before.toISOString()}::timestamptz`)).rows as Row[];
  const inside = await purgeFolders(db, folders.map((f) => String(f.id)));
  return { files: items.length + inside, folders: folders.length };
}

export { resolvePlace };
