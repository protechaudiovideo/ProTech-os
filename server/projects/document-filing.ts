import type { Request as ProjectRequest } from 'express4';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { atLeast } from '@shared/modules';
import { projectDocuments as docs, projects, type ProjectDocument } from '@shared/schema/projects';
import { documentDisplayName, documentHint, isProjectLibrary, projectLibraries, type ProjectLibrary } from '@shared/projects/document-names';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { isProjectProposal } from './proposal-documents';
import { FIELD_HISTORY, isFieldHistory } from './field-history';
import { auditLog } from '@shared/schema';

export const libraryInput = z.object({ category: z.enum(projectLibraries), jobId: z.uuid().optional() }).strict();
export const renameInput = z.object({ expectedFileName: z.string().min(1).max(500), displayName: z.string().trim().min(1).max(240) }).strict();

export function projectActor(req: ProjectRequest) {
  return (req as ProjectRequest & { principal: Principal }).principal;
}
export function libraryAccess(p: Principal, category: ProjectLibrary) {
  const module = { 'Report Source': 'drive', 'Vendor Quote': 'purchasing', 'Rack Design': 'rackbuilder' }[category];
  return p.via !== 'device' && (category === 'Rack Design' || p.isAdmin) &&
    ['projects',module].every(m => atLeast(p.access[m] ?? 'none','view') && hasScope(p,m,'view'));
}
export function canReadDocument(p: Principal, doc: ProjectDocument) {
  if (isProjectLibrary(doc.category)) return libraryAccess(p,doc.category);
  return !isProjectProposal(doc.category,doc.fileName) || (p.isAdmin && p.via !== 'device');
}
export function crewDocument(d: ProjectDocument) {
  return !isProjectLibrary(d.category) && !isProjectProposal(d.category,d.fileName);
}

export async function listLibrary(db: Db, p: Principal, input: z.infer<typeof libraryInput>) {
  if (!libraryAccess(p,input.category)) throw forbidden();
  return db.select({ id: docs.id, projectId: docs.projectId, projectName: projects.name,
    jobId: projects.coreProjectId, fileName: docs.fileName, category: docs.category,
    mimeType: docs.mimeType, fileSize: docs.fileSize, createdAt: docs.createdAt })
    .from(docs).innerJoin(projects,eq(docs.projectId,projects.id))
    .where(and(eq(docs.category,input.category),input.jobId ? eq(projects.coreProjectId,input.jobId) : undefined))
    .orderBy(desc(docs.createdAt), docs.id);
}

// Check both names. An innocuous display label must never declassify a file.
export function checkFiling(p: Principal, category: string, original: string, requested?: string) {
  const name = documentDisplayName(original,category,requested);
  if (!name) throw badRequest('Use a descriptive name with the original file extension. Include the system and “quote” for vendor pricing.');
  const hints = [documentHint(original), documentHint(name)];
  if (hints.includes('Report Source')) throw badRequest('Save the reviewed visit text in Reports. Keep the original private.');
  if (hints.includes('Manual')) throw badRequest('Use Product manuals and link the manual to its equipment.');
  if (hints.includes('Vendor Quote') && category !== 'Vendor Quote') throw badRequest('File dealer pricing as a Vendor Quote in Purchasing.');
  if (hints.includes('Rack Design') && category !== 'Rack Design' && category !== 'Vendor Quote') throw badRequest('Choose Rack Design to file this in Rack Builder.');
  const proposal = [original,name].some(n => isProjectProposal(category,n));
  if (isProjectLibrary(category)) {
    if (!libraryAccess(p,category)) throw forbidden();
    if (category === 'Rack Design' && proposal) throw badRequest('Keep pricing and proposals out of rack designs.');
  } else if (proposal) {
    if (!p.isAdmin || p.via === 'device') throw forbidden('Only administrators can upload proposals.');
    category = 'Proposal';
  } else if (category === 'Other' && hints.includes('Floor Plan')) category = 'Floor Plan';
  return {category, fileName:name};
}

export async function renameDocument(db: Db, p: Principal, id: string, input: z.infer<typeof renameInput>) {
  return db.transaction(async tx => {
    const [doc] = await tx.select().from(docs).where(eq(docs.id,id)).for('update');
    if (!doc || !canReadDocument(p,doc)) throw notFound('Document not found');
    if (await isFieldHistory(tx, { projectId: doc.projectId }, true)) throw conflict(FIELD_HISTORY);
    if (!crewDocument(doc) && !['Vendor Quote','Rack Design'].includes(doc.category))
      throw forbidden('Preserve signed originals and archived report sources.');
    if (doc.fileName !== input.expectedFileName) throw conflict('The file name changed. Reload and try again.');
    const next = checkFiling(p,doc.category,doc.originalFileName ?? doc.fileName,input.displayName);
    if (next.category !== doc.category && next.category !== 'Floor Plan') throw badRequest('A rename cannot change who can see the document.');
    const [updated] = await tx.update(docs).set({...next,originalFileName:sql`coalesce(${docs.originalFileName}, ${docs.fileName})`})
      .where(eq(docs.id,id)).returning();
    await tx.insert(auditLog).values({actorUserId:p.userId,actorLabel:p.name,actorKind:p.via==='token'?'bot':'user',
      module:'projects',action:'projects.rename_project_document',entity:'project_document',entityId:id,
      before:{fileName:doc.fileName,category:doc.category},after:next});
    return updated;
  });
}
