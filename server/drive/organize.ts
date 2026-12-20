// Agent operations only organize visible Files entries. Never change permissions, move a
// subtree or refile documents between customers, jobs or company areas.
import { cleanName, DRIVE_SERVER_UPLOAD_BYTES } from '@shared/drive';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { hasScope } from '../access/middleware';
import { audit } from '../core/audit';
import { badRequest, conflict, forbidden } from '../lib/http';
import { registerTool, type ToolContext } from '../platform/mcp';
import { breadcrumbs, isSessionAdmin, placeAllows, type Place } from './places';
import {
  createFolder, driveArea, inspectEntry, inspectTrash, listTrash, moveFile, planUpload, renameFile, resolvePlace,
  restoreFile, restoreFolder, trashFile, trashFolder, updateFolder, uploadStatus,
} from './service';

const type = z.enum(['file', 'folder']);
const id = z.string().uuid();
const location = z.string().min(1).max(80).describe('Exact location from drive_list or drive_inspect, such as root or folder:<uuid>.');
const name = z.string().min(1).max(200).refine(value => cleanName(value) === value && !['.', '..'].includes(value),
  'Use a plain name without path separators, control characters or extra spaces.');
const expected = {
  expectedName: z.string().min(1).max(300),
  expectedParentAt: location,
};

registerTool({
  name: 'drive_inspect', module: 'drive', access: 'read', strictInput: true,
  description: 'Inspect one ready Files file or user-created folder by UUID. Returns its name, parentAt, area and path without file contents or storage keys. Use drive_list for customer or job locations.',
  input: { type, id },
  async handler(args, { db, principal }) {
    return inspectEntry(db, principal, args.type, args.id);
  },
});

async function writablePlace(db: ToolContext['db'], p: ToolContext['principal'], at: string) {
  const place = await resolvePlace(db, p, at);
  if (place.kind === 'customers' || !placeAllows(p, place, 'add')) throw forbidden();
  const crumbs = breadcrumbs(place, p);
  if (crumbs.at(-1)!.at !== at) throw conflict('The location changed. List the folder again.');
  return place;
}

// Ignore invisible siblings when checking names. Never disclose the presence of an admins-only folder.
async function checkName(db: ToolContext['db'], p: ToolContext['principal'], place: Place,
  kind: 'file' | 'folder', value: string, except?: string) {
  const parent = place.kind === 'folder' ? place.info.folder.id : null;
  const result = await db.execute(kind === 'folder'
    ? sql`select id from core.drive_folders where parent_id is not distinct from ${parent}::uuid
        and kind='folder' and deleted_at is null and (not admins_only or ${isSessionAdmin(p)})
        and id is distinct from ${except ?? null}::uuid and lower(name)=lower(${value}) limit 1`
    : sql`select id from core.drive_items where folder_id is not distinct from ${parent}::uuid
        and status='ready' and deleted_at is null and id is distinct from ${except ?? null}::uuid
        and lower(name)=lower(${value}) limit 1`);
  if (result.rows.length) throw conflict('That name is already in use. List the folder again.');
}

registerTool({
  name: 'drive_create_folder', module: 'drive', access: 'write', strictInput: true,
  description: 'Create one regular folder in a visible Files location. Inherits visibility. Duplicate names are rejected, so list the parent on retry.',
  input: { at: location, name },
  async handler(args, { db, principal, req }) {
    return db.transaction(async tx => {
      const place = await writablePlace(tx, principal, args.at);
      if (place.kind === 'folder' && place.info.chain.length >= 65) throw badRequest('Choose a shallower folder.');
      await checkName(tx, principal, place, 'folder', args.name);
      const out = await createFolder(tx, principal, place, { name: args.name });
      await audit(tx, req, { module: 'drive', action: 'drive.folder_created', entity: 'drive_folder', entityId: out.id,
        after: { at: args.at, name: out.name, adminsOnly: false } });
      return inspectEntry(tx, principal, 'folder', out.id);
    }, { isolationLevel: 'serializable' });
  },
});

registerTool({
  name: 'drive_rename', module: 'drive', access: 'write', strictInput: true,
  description: 'Rename one Files file or user-created folder, preserving its location and permissions. Supply the current name and parentAt from drive_inspect. Keep the extension for files.',
  input: { type, id, ...expected, name },
  async handler(args, { db, principal, req }) {
    return db.transaction(async tx => {
      const current = await inspectEntry(tx, principal, args.type, args.id);
      if (!current.canEdit) throw forbidden();
      if (current.name !== args.expectedName || current.parentAt !== args.expectedParentAt) throw conflict('The entry changed. Inspect it again.');
      if (current.name === args.name) return current;
      const parent = await writablePlace(tx, principal, current.parentAt);
      await checkName(tx, principal, parent, args.type, args.name, args.id);
      if (args.type === 'folder') {
        const out = await updateFolder(tx, principal, args.id, { name: args.name });
        await audit(tx, req, { module: 'drive', action: 'drive.folder_updated', entity: 'drive_folder', entityId: args.id, ...out });
      } else {
        const extension = (value: string) => value.slice(value.lastIndexOf('.') > 0 ? value.lastIndexOf('.') : value.length).toLowerCase();
        if (extension(current.name) !== extension(args.name)) throw badRequest('Keep the existing file extension.');
        const out = await renameFile(tx, principal, args.id, args.name);
        await audit(tx, req, { module: 'drive', action: 'drive.file_renamed', entity: 'drive_item', entityId: args.id,
          before: { name: out.before }, after: { name: out.after } });
      }
      return inspectEntry(tx, principal, args.type, args.id);
    }, { isolationLevel: 'serializable' });
  },
});

registerTool({
  name: 'drive_move_file', module: 'drive', access: 'write', strictInput: true,
  description: 'Move one Files file within the same job, customer or company area. Use drive_inspect for its current name and parentAt, then drive_list for the destination at and path. Linked documents are excluded.',
  input: { id, ...expected, to: location, expectedDestinationPath: z.string().min(1).max(16_384) },
  async handler(args, { db, principal, req }) {
    return db.transaction(async tx => {
      const current = await inspectEntry(tx, principal, 'file', args.id);
      if (!current.canEdit) throw forbidden();
      if (current.name !== args.expectedName || current.parentAt !== args.expectedParentAt) throw conflict('The file changed. Inspect it again.');
      const to = await writablePlace(tx, principal, args.to);
      if (driveArea(to) !== current.area) throw forbidden('Keep the file in the same job, customer or company area.');
      if (breadcrumbs(to, principal).map(c => c.label).join(' › ') !== args.expectedDestinationPath) throw conflict('The destination changed. List it again.');
      if (current.parentAt === args.to) return current;
      await checkName(tx, principal, to, 'file', current.name);
      const out = await moveFile(tx, principal, args.id, to);
      await audit(tx, req, { module: 'drive', action: 'drive.file_moved', entity: 'drive_item', entityId: args.id,
        before: { folderId: out.from }, after: { folderId: out.to } });
      return inspectEntry(tx, principal, 'file', args.id);
    }, { isolationLevel: 'serializable' });
  },
});

// Avoid moving any subtree, including hidden descendants and pending uploads.
async function requireEmptyFolder(db: ToolContext['db'], folderId: string) {
  const result = await db.execute(sql`select 1 where exists (select 1 from core.drive_items where folder_id = ${folderId})
    or exists (select 1 from core.drive_folders where parent_id = ${folderId})`);
  if (result.rows.length) throw conflict('Only empty folders can be changed through this tool.');
}

registerTool({
  name: 'drive_trash_list', module: 'drive', access: 'read', strictInput: true,
  permitted: p => hasScope(p, 'drive', 'edit'),
  description: 'List restorable Files trash visible to the caller. Requires drive:write for restore eligibility. Searches the app’s latest 500 files and 500 folders. Use name, where and deletedAt with drive_restore. Folders must be empty for agent restore.',
  input: { offset: z.number().int().min(0).max(1000).optional(), limit: z.number().int().min(1).max(100).optional() },
  async handler({ offset = 0, limit = 50 }, { db, principal }) {
    const rows = await listTrash(db, principal);
    return { entries: rows.slice(offset, offset + limit), nextOffset: rows.length > offset + limit ? offset + limit : null };
  },
});

registerTool({
  name: 'drive_trash', module: 'drive', access: 'write', strictInput: true,
  description: 'Move one regular file or empty user folder to Files trash only when explicitly requested. Auto-purged after 30 days. Supply name, parentAt, path and updatedAt from drive_inspect. Check drive_trash_list before retrying.',
  input: { type, id, ...expected, expectedPath: z.string().min(1).max(16384), expectedUpdatedAt: z.iso.datetime() },
  async handler(args, { db, principal, req }) {
    return db.transaction(async tx => {
      const current = await inspectEntry(tx, principal, args.type, args.id);
      if (!current.canEdit) throw forbidden();
      if (current.name !== args.expectedName || current.parentAt !== args.expectedParentAt ||
        current.path !== args.expectedPath || current.updatedAt !== args.expectedUpdatedAt) throw conflict('The entry changed. Inspect it again.');
      if (args.type === 'folder') {
        await requireEmptyFolder(tx, args.id);
        await trashFolder(tx, principal, args.id);
      } else await trashFile(tx, principal, args.id);
      const result = await inspectTrash(tx, principal, args.type, args.id);
      await audit(tx, req, { module: 'drive', action: 'drive.' + args.type + '_trashed', entity: args.type === 'folder' ? 'drive_folder' : 'drive_item',
        entityId: args.id, after: { deletedAt: result.deletedAt, parentAt: current.parentAt } });
      return result;
    }, { isolationLevel: 'serializable' });
  },
});

registerTool({
  name: 'drive_restore', module: 'drive', access: 'write', strictInput: true,
  description: 'Restore one regular file or empty folder to its original parent. Use the exact name, where and deletedAt from drive_trash_list. Rejects duplicate names and trashed parents. Verify with drive_inspect.',
  input: { type, id, expectedName: expected.expectedName, expectedWhere: z.string().min(1).max(16384), expectedDeletedAt: z.iso.datetime() },
  async handler(args, { db, principal, req }) {
    return db.transaction(async tx => {
      const current = await inspectTrash(tx, principal, args.type, args.id);
      if (current.name !== args.expectedName || current.where !== args.expectedWhere || current.deletedAt !== args.expectedDeletedAt) {
        throw conflict('The entry changed. Check the trash again.');
      }
      const parent = await writablePlace(tx, principal, current.parentAt);
      await checkName(tx, principal, parent, args.type, current.name);
      if (args.type === 'folder') {
        await requireEmptyFolder(tx, args.id);
        await restoreFolder(tx, principal, args.id);
      } else await restoreFile(tx, principal, args.id);
      const result = await inspectEntry(tx, principal, args.type, args.id);
      if (result.parentAt !== current.parentAt) throw conflict('The original location changed.');
      await audit(tx, req, { module: 'drive', action: 'drive.' + args.type + '_restored', entity: args.type === 'folder' ? 'drive_folder' : 'drive_item',
        entityId: args.id, after: { parentAt: result.parentAt } });
      return result;
    }, { isolationLevel: 'serializable' });
  },
});

registerTool({
  name: 'drive_upload_start', module: 'drive', access: 'write', strictInput: true,
  description: 'Reserve one file up to 4 MiB using a new requestId UUID and the exact at and path from drive_list. PUT raw bytes as application/octet-stream to uploadPath on the same OS host with the same authorization. Never send bytes in MCP arguments. Check drive_upload_status by requestId before retrying.',
  input: { requestId: id, at: location, expectedPath: z.string().min(1).max(16384), name, size: z.number().int().min(1).max(DRIVE_SERVER_UPLOAD_BYTES),
    contentType: z.string().max(200).regex(/^[\w.+-]+\/[\w.+-]+$/) },
  async handler(args, { db, principal, req }) {
    return db.transaction(async tx => {
      const place = await writablePlace(tx, principal, args.at);
      if (breadcrumbs(place, principal).map(c => c.label).join(' › ') !== args.expectedPath) throw conflict('The folder changed. List it again.');
      await checkName(tx, principal, place, 'file', args.name);
      const out = await planUpload(tx, principal, place, args, args.requestId);
      if (out.mode !== 'server') throw conflict('Direct uploads require the signed-in app.');
      await audit(tx, req, { module: 'drive', action: 'drive.upload_started', entity: 'drive_item', entityId: out.id,
        after: { name: args.name, size: args.size, at: args.at } });
      return uploadStatus(tx, principal, out.id);
    }, { isolationLevel: 'serializable' });
  },
});

registerTool({
  name: 'drive_upload_status', module: 'drive', access: 'read', strictInput: true,
  description: 'Check your own Files upload by ID (requestId from drive_upload_start). Returns uploading or ready, current location, size and a relative authenticated PUT path only while a small upload is pending and writable.',
  input: { id },
  async handler({ id }, { db, principal }) { return uploadStatus(db, principal, id); },
});
