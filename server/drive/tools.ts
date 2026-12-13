// GrokBot tools for Files (docs/features/files.md, FIL-060..061): read-only. A bot token needs `drive:read`, and
// `crm:read` as well for customers' and jobs' folders. Admins-only folders never show to bot tokens.
import { z } from 'zod';
import { registerTool } from '../platform/mcp';
import { listPlace, resolvePlace, searchDrive } from './service';

registerTool({
  name: 'drive_list', module: 'drive', access: 'read',
  description: 'List a place in Files (ProTech OS’s shared file area): its folders, files, and the documents other modules keep there (signed PDFs, job documents, change-order photos). Give a customerId or jobId for that customer’s or job’s folder, or `at` from an earlier answer ("root", "customers", "folder:<id>"). Nothing given = the top level.',
  input: {
    at: z.string().max(80).optional().describe('A place from an earlier answer: root, customers, folder:<id>, customer:<id> or job:<id>'),
    customerId: z.string().uuid().optional(),
    jobId: z.string().uuid().optional(),
  },
  async handler(args, { db, principal }) {
    const at = args.jobId ? `job:${args.jobId}` : args.customerId ? `customer:${args.customerId}` : (args.at ?? 'root');
    const l = await listPlace(db, principal, await resolvePlace(db, principal, at));
    return {
      at: l.at, name: l.name, path: l.breadcrumbs.map((c) => c.label).join(' › '),
      folders: l.folders.slice(0, 300).map((f) => ({ name: f.name, at: f.at })),
      files: l.files.map((f) => ({ id: f.id, name: f.name, contentType: f.contentType, size: f.size, updatedAt: f.updatedAt, addedBy: f.uploadedByName })),
      fromOtherModules: l.linked.map((d) => ({ name: d.name, from: d.source, note: d.note, updatedAt: d.updatedAt })),
      moreFolders: Math.max(0, l.folders.length - 300),
    };
  },
});

registerTool({
  name: 'drive_search', module: 'drive', access: 'read',
  description: 'Search Files by name (files, folders, and customer and job folders) across every place this token may see. At least two characters.',
  input: { query: z.string().min(2).max(100) },
  async handler({ query }, { db, principal }) {
    return (await searchDrive(db, principal, query, 50)).map((h) => ({ type: h.type, name: h.name, at: h.at, where: h.where, id: h.id, contentType: h.contentType, size: h.size }));
  },
});
