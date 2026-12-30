import { and, asc, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import { atLeast } from '@shared/modules';
import { isVideoType } from '@shared/photos';
import {
  noteFilter, noteInput, type ProjectNote, type ProjectNoteDestination, type ProjectNoteInput, type ProjectNotePage,
} from '@shared/projects/project-notes';
import { auditLog, customers, photos, projectNotePhotos as links, projectNotes as notes, projects as crmProjects } from '@shared/schema';
import { projects } from '@shared/schema/projects';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { canSeePhotos, photoView } from '../photos/service';
import { claimNoteVoice } from './note-voice';

function access(p: Principal, level: 'edit' | 'view') {
  if (p.via === 'device' || !atLeast(p.access.projects ?? 'none', level) || !hasScope(p, 'projects', level)) {
    throw forbidden();
  }
}

export const mayLinkNotePhotos = (p: Principal) => canSeePhotos(p) && hasScope(p, 'crm', 'view');

export async function noteDestinations(db: Db, p: Principal, photoId: string): Promise<{ data: ProjectNoteDestination[] }> {
  access(p, 'view');
  if (!mayLinkNotePhotos(p)) throw forbidden();
  // Clients can have several sites and jobs. Only exact job links are eligible.
  const data = await db.select({ projectId: projects.id, projectName: projects.name })
    .from(photos).innerJoin(projects, eq(projects.coreProjectId, photos.jobId))
    .where(and(eq(photos.id, photoId), isNull(photos.deletedAt), sql`${photos.extra}->>'videoType' is null`))
    .orderBy(asc(projects.name), asc(projects.id));
  return { data };
}

const fields = { id: notes.id, createdAt: notes.createdAt, author: notes.author, body: notes.body, voiceId: notes.voiceId };

// A link is never an access grant. Recheck both sides of the original job
// association on every page, and use the same projection as the Photos app.
async function withPhotos(
  db: Db, p: Principal, projectId: string, rows: Array<Pick<typeof notes.$inferSelect, keyof typeof fields>>,
): Promise<ProjectNote[]> {
  const data: ProjectNote[] = rows.map(row => ({ ...row, projectId, createdAt: row.createdAt.toISOString(), photos: [] }));
  if (!rows.length || !mayLinkNotePhotos(p)) return data;
  const byId = new Map(data.map(note => [note.id, note]));
  const jobs = alias(crmProjects, 'crm_job');
  const items = await db.select({ noteId: links.noteId, photo: photos, jobName: jobs.name, customerName: customers.displayName })
    .from(links)
    .innerJoin(photos, and(eq(photos.id, links.photoId), eq(photos.jobId, links.jobId)))
    .innerJoin(projects, and(eq(projects.id, projectId), eq(projects.coreProjectId, links.jobId)))
    .innerJoin(jobs, eq(jobs.id, links.jobId))
    .leftJoin(customers, eq(customers.id, photos.customerId))
    .where(and(inArray(links.noteId, [...byId.keys()]), isNull(photos.deletedAt)))
    .orderBy(asc(links.position));
  for (const row of items) {
    byId.get(row.noteId)!.photos.push(photoView(p, row.photo, row.jobName, row.customerName));
  }
  return data;
}

export async function listProjectNotes(db: Db, p: Principal, filter: z.infer<typeof noteFilter>): Promise<ProjectNotePage> {
  access(p, 'view');
  const { projectId, limit = 30, offset = 0 } = filter;
  const [summary] = await db.select({ total: count(notes.id) }).from(projects)
    .leftJoin(notes, eq(notes.projectId, projects.id)).where(eq(projects.id, projectId)).groupBy(projects.id);
  if (!summary) throw notFound('Project not found.');
  const rows = await db.select(fields).from(notes).where(eq(notes.projectId, projectId))
    .orderBy(desc(notes.createdAt), desc(notes.id)).limit(limit).offset(offset);
  return { data: await withPhotos(db, p, projectId, rows), total: summary.total };
}

export async function createProjectNote(db: Db, p: Principal, input: ProjectNoteInput): Promise<ProjectNote> {
  access(p, 'edit');
  // MCP validates individual fields. Repeat the complete object validation
  // here so a blank post cannot be submitted through any entry point.
  const parsed = noteInput.safeParse(input);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? 'Check the note.');
  const { projectId, requestId, body, photoIds, voiceId } = parsed.data;
  if (photoIds.length && !mayLinkNotePhotos(p)) throw forbidden();
  if (voiceId && p.via !== 'session') throw forbidden();
  const requestHash = sha256(JSON.stringify(parsed.data));
  return db.transaction(async tx => {
    // Serialize only duplicate submissions. A simultaneous retry must return
    // the original post before attempting to claim the one-use audio again.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${p.userId + ':' + requestId}, 0))`);
    const [saved] = await tx.select({ ...fields, requestHash: notes.requestHash, projectId: notes.projectId })
      .from(notes).where(and(eq(notes.authorId, p.userId), eq(notes.requestId, requestId)));
    if (saved) {
      const { requestHash: hash, projectId: savedProject, ...row } = saved;
      if (hash !== requestHash || projectId !== savedProject) throw conflict('This request already saved another note.');
      return (await withPhotos(tx, p, projectId, [row]))[0]!;
    }

    const [project] = await tx.select({ jobId: projects.coreProjectId }).from(projects)
      .where(eq(projects.id, projectId)).for('share');
    if (!project) throw notFound('Project not found.');
    const jobId = project.jobId;
    if (photoIds.length) {
      if (!jobId) throw badRequest('Link this project to a job before adding photos.');
      const selected = await tx.select({ extra: photos.extra }).from(photos)
        .where(and(inArray(photos.id, photoIds), eq(photos.jobId, jobId), isNull(photos.deletedAt))).for('share');
      if (selected.length !== photoIds.length || selected.some(row => isVideoType(row.extra.videoType))) {
        throw badRequest('Choose available photos from this project.');
      }
    }
    if (voiceId) await claimNoteVoice(tx, p, projectId, voiceId);
    const [note] = await tx.insert(notes).values({
      projectId, body, requestId, requestHash, authorId: p.userId, author: p.name, voiceId,
    }).returning(fields);
    if (jobId && photoIds.length) {
      await tx.insert(links).values(photoIds.map((photoId, position) => ({ noteId: note!.id, photoId, jobId, position })));
    }
    await tx.insert(auditLog).values({
      actorKind: p.via === 'token' ? 'bot' : 'user', actorLabel: p.name, actorUserId: p.userId,
      module: 'projects', action: 'project_note.create', entity: 'project_note', entityId: note!.id,
      after: { projectId, photoCount: photoIds.length, voice: !!voiceId },
    });
    return (await withPhotos(tx, p, projectId, [note!]))[0]!;
  });
}
