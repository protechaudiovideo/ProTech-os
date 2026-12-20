// Files tools follow the shared place and CRM scope checks. Only user-created folders and ready files may be organized.
import './organize';
import { z } from 'zod';
import { registerTool } from '../platform/mcp';
import { listPlace, resolvePlace, searchDrive } from './service';

registerTool({
  name: 'drive_list', module: 'drive', access: 'read',
  description: 'List a place in Files (ProTech OS’s shared file area): its folders, files, and the documents other modules keep there (signed PDFs, job documents, change-order photos). Give a customerId or jobId for that customer’s or job’s folder, or `at` from an earlier answer ("root", "customers", "folder:<id>"). Nothing given = the top level. Page through folders using folderOffset and files using fileOffset. Use drive_inspect with regular file and folder IDs.',
  input: {
    at: z.string().max(80).optional().describe('A place from an earlier answer: root, customers, folder:<id>, customer:<id> or job:<id>'),
    customerId: z.string().uuid().optional(),
    jobId: z.string().uuid().optional(),
    folderOffset: z.number().int().min(0).max(2_147_483_647).optional(),
    fileOffset: z.number().int().min(0).max(2_147_483_647).optional(),
    limit: z.number().int().min(1).max(300).optional().describe('Page size for each section. Defaults to the legacy 300 folders and all files.'),
  },
  async handler(args, { db, principal }) {
    const at = args.jobId ? `job:${args.jobId}` : args.customerId ? `customer:${args.customerId}` : (args.at ?? 'root');
    const l = await listPlace(db, principal, await resolvePlace(db, principal, at));
    const start = args.folderOffset ?? 0;
    const filesStart = args.fileOffset ?? 0;
    const end = start + (args.limit ?? 300);
    const filesEnd = filesStart + (args.limit ?? l.files.length);
    return {
      at: l.at, name: l.name, path: l.breadcrumbs.map((c) => c.label).join(' › '),
      folders: l.folders.slice(start, end).map((f) => ({ id: f.id, kind: f.kind, name: f.name, at: f.at, canEdit: f.canEdit })),
      files: l.files.slice(filesStart, filesEnd).map((f) => ({ id: f.id, canEdit: f.canEdit, name: f.name, contentType: f.contentType, size: f.size, updatedAt: f.updatedAt, addedBy: f.uploadedByName })),
      fromOtherModules: l.linked.map((d) => ({ id: d.id, readOnly: true, name: d.name, from: d.source, note: d.note, updatedAt: d.updatedAt })),
      moreFolders: Math.max(0, l.folders.length - end),
      nextFolderOffset: end < l.folders.length ? end : null,
      nextFileOffset: filesEnd < l.files.length ? filesEnd : null,
    };
  },
});

registerTool({
  name: 'drive_search', module: 'drive', access: 'read',
  description: 'Search Files by name (files, folders, and customer and job folders) across every place this token may see. At least two characters. Use offset to page through the app’s bounded search results. Use drive_list for a complete folder or drive_inspect for exact ready file and folder IDs.',
  input: {
    query: z.string().min(2).max(100),
    limit: z.number().int().min(1).max(100).optional(),
    offset: z.number().int().min(0).max(2_147_483_647).optional(),
  },
  async handler({ query, limit = 50, offset = 0 }, { db, principal }) {
    return (await searchDrive(db, principal, query, offset + limit)).slice(offset).map((h) => ({ type: h.type, name: h.name, at: h.at, where: h.where, id: h.id, contentType: h.contentType, size: h.size }));
  },
});
