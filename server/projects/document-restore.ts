import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { featureSettings, projectDocuments } from '@shared/schema/projects';
import { audit } from '../core/audit';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { getStorage, storageHas } from '../platform/files';
import { registerTool } from '../platform/mcp';
import { documentOriginals } from './document-originals';

const sourceName = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-[A-Za-z0-9._-]+\.(pdf|txt)$/;

export function registerDocumentRestore() {
  registerTool({
    name: 'projects_restore_project_document', module: 'projects', access: 'write',
    tokenOnly: true, strictInput: true,
    permitted: p => p.isAdmin && p.access.projects === 'manage' && !!p.scopes?.includes('projects:write'),
    description: 'Admin with Projects manage and explicit projects:write. Restore only a verified missing original from the reviewed five-document handoff. No new rows, replacements or notifications. Read the original bytes back before reporting success.',
    input: {
      id: z.uuid().describe('Existing project document ID'),
      projectId: z.uuid(),
      sourceName: z.string().max(537).regex(sourceName).describe('Exact original object basename including its UUID prefix, without a directory'),
      data: z.string().min(4).max(1024 * 1024).describe('Canonical base64 of the original PDF or plain text. Maximum 1 MiB encoded.'),
      confirm: z.string().max(80).describe('Exactly restore_project_document:<document ID>'),
    },
    async handler({ id, projectId, sourceName, data, confirm }, { db, req }) {
      if (confirm !== 'restore_project_document:' + id) throw forbidden('Confirm the exact document.');
      const bytes = Buffer.from(data, 'base64');
      if (!bytes.length || bytes.toString('base64') !== data) throw badRequest('Use canonical base64.');
      const key = 'project-documents/' + projectId + '/' + sourceName;
      const approved = documentOriginals.find(pin => pin.key === sha256(key) && pin.id === sha256(id));
      if (!approved || approved.content !== sha256(bytes)) throw forbidden('Original does not match the reviewed document.');
      const result = await db.transaction(async tx => {
        const [gate] = await tx.select().from(featureSettings).where(eq(featureSettings.id, 'project_documents')).for('share');
        if (!gate?.enabled) throw forbidden('Project documents must be enabled.');
        const [doc] = await tx.select().from(projectDocuments)
          .where(and(eq(projectDocuments.id, id), eq(projectDocuments.projectId, projectId))).for('update');
        if (!doc) throw notFound('Document not found in this project.');
        const mime = sourceName.endsWith('.pdf') ? 'application/pdf' : 'text/plain';
        if (doc.storageKey !== key || doc.fileSize !== bytes.length || doc.mimeType !== mime ||
            sourceName.slice(37) !== (doc.originalFileName ?? doc.fileName).replace(/[^a-zA-Z0-9._-]/g, '_')) {
          throw conflict('Document metadata differs from the original.');
        }
        const files = getStorage();
        const path = 'projects/' + doc.storageKey;
        // The adapter also enforces exclusive creation (Blob allowOverwrite:false, local wx).
        // Do not return provider errors containing the private filename or object key.
        const exists = await storageHas(files, path).catch(() => { throw conflict('Cannot verify file absence.'); });
        if (exists) throw conflict('A file is already stored. Nothing was replaced.');
        let verified = false;
        try {
          await files.put(path, bytes, mime);
          verified = (await files.get(path))?.equals(bytes) === true;
        } catch {
          // A provider timeout can still leave a committed object. Never retry or delete here.
        }
        await audit(tx, req, { module: 'projects', action: 'projects.restore_project_document',
          entity: 'project_document', entityId: id, after: { projectId, size: bytes.length, verified } });
        return { id, projectId, size: bytes.length, restored: verified };
      });
      if (!result.restored) throw conflict('Storage did not verify the original. Check the existing document before retrying.');
      return result;
    },
  });
}
