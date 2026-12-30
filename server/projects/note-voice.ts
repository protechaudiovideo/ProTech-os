import { randomUUID } from 'node:crypto';
import { raw, Router } from 'express';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { noteFilter } from '@shared/projects/project-notes';
import { NOTE_VOICE_SECONDS, type NoteVoiceStatus } from '@shared/projects/note-voice';
import { files } from '@shared/schema';
import { currentPrincipal, requireModule } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { env } from '../env';
import { sha256 } from '../lib/crypto';
import { badRequest, forbidden, HttpError, notFound, uuidParam } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { getStorage } from '../platform/files';
import { registerTool } from '../platform/mcp';
import { resolveKey } from '../proposals/consultations/settings';
import { transcribePrivateDraft } from './field-report-ai';

// Deliberately outside the generic file API. Only this session route can play a
// recording. Unpublished audio is private to its author for at most one day.
const moduleKey = 'project-note-voice';
const wavType = 'audio/wav';
const maxBytes = 44 + (NOTE_VOICE_SECONDS + 6) * 32000; // 90s plus a little timer latency, below the upload limit.
const fresh = sql`created_at > now() - interval '24 hours'`;

async function voiceStatus(db: Db): Promise<NoteVoiceStatus> {
  const config = env();
  return {
    transcription: !!await resolveKey(db, 'deepgram'),
    recording: !config.VERCEL_ENV || !!config.BLOB_READ_WRITE_TOKEN,
    maxSeconds: NOTE_VOICE_SECONDS,
  };
}

registerTool({
  name: 'projects_note_voice_status', module: 'projects', access: 'read', strictInput: true, input: {},
  description: 'Projects editors can check recording storage and Deepgram transcription configuration and the maximum voice note duration. No provider call, microphone check, audio or credentials.',
  permitted: p => p.via !== 'device' && atLeast(p.access.projects ?? 'none', 'edit'),
  handler: async (_, { db }) => {
    try { return await voiceStatus(db); }
    catch { throw new Error('Unable to check voice settings.'); }
  },
});

function voiceId(value: unknown) {
  const id = uuidParam.safeParse(value);
  if (!id.success) throw notFound();
  return id.data;
}

// The field microphone emits little-endian 16 kHz mono PCM with a fixed
// 44-byte header. Reject other containers and metadata before private storage.
function checkClip(data: unknown): asserts data is Buffer {
  if (!Buffer.isBuffer(data) || data.length <= 44 || data.length > maxBytes || data.length % 2 ||
      data.toString('latin1', 0, 4) !== 'RIFF' || data.readUInt32LE(4) !== data.length - 8 ||
      data.toString('latin1', 8, 16) !== 'WAVEfmt ' || data.readUInt32LE(16) !== 16 ||
      data.readUInt16LE(20) !== 1 || data.readUInt16LE(22) !== 1 ||
      data.readUInt32LE(24) !== 16000 || data.readUInt32LE(28) !== 32000 ||
      data.readUInt16LE(32) !== 2 || data.readUInt16LE(34) !== 16 ||
      data.toString('latin1', 36, 40) !== 'data' || data.readUInt32LE(40) !== data.length - 44) {
    throw badRequest('Record a voice note of up to 90 seconds.');
  }
}

// Called after the idempotency check in the note creation transaction. Claim,
// discard and daily cleanup all compete for the same draft row.
export async function claimNoteVoice(tx: Pick<Db, 'execute'>, p: Principal, projectId: string, id: string) {
  if (p.via !== 'session' || !atLeast(p.access.projects ?? 'none', 'edit')) throw forbidden();
  const claimed = await tx.execute(sql`
    update core.files set entity = 'published'
    where id = ${voiceId(id)} and module = ${moduleKey} and entity = 'draft'
      and uploaded_by_id = ${p.userId} and entity_id = ${projectId} and ${fresh}
    returning id`);
  if (!claimed.rows.length) throw badRequest('This recording is unavailable. Remove it or record another.');
}

async function readAudio(db: Db, p: Principal, id: string, draftOnly: boolean) {
  const published = sql`f.entity = 'published' and exists (
    select 1 from projects.project_notes n where n.voice_id = f.id and n.project_id = f.entity_id
  )`;
  const { rows: [row] } = await db.execute<{ storage_key: string; sha256: string }>(sql`
    select f.storage_key, f.sha256 from core.files f
    where f.id = ${id} and f.module = ${moduleKey} and exists (
      select 1 from projects.projects p where p.id = f.entity_id
    ) and ((f.entity = 'draft' and f.uploaded_by_id = ${p.userId} and ${fresh})
      or (${draftOnly ? sql`false` : published}))`);
  if (!row) throw notFound();
  const data = await getStorage().get(row.storage_key);
  if (!data || sha256(data) !== row.sha256) throw notFound('Recording unavailable.');
  return data;
}

type Discard = { id: string; storage_key: string };

// Mark unavailable before touching Blob. A failed delete leaves the tracking
// row for the next scheduled run without letting anyone post a partial file.
async function removeAudio(db: Db, rows: Discard[]) {
  for (let start = 0; start < rows.length; start += 5) {
    const removed = await Promise.all(rows.slice(start, start + 5).map(async row => {
      try { await getStorage().delete(row.storage_key); return row.id; }
      catch { return null; }
    }));
    const ids = removed.filter(id => id !== null);
    if (ids.length) await db.delete(files).where(and(
      eq(files.module, moduleKey), eq(files.entity, 'discard'), inArray(files.id, ids),
    ));
  }
}

export async function purgeNoteVoice(db: Db, before: Date, limit = 200) {
  const { rows } = await db.execute<Discard>(sql`
    update core.files set entity = 'discard'
    where id in (
      select id from core.files where module = ${moduleKey} and (
        entity = 'discard' or (entity in ('draft', 'upload') and created_at < ${before.toISOString()})
      ) order by created_at limit ${limit} for update skip locked
    ) returning id, storage_key`);
  await removeAudio(db, rows);
}

export function noteVoiceRoutes(db: Db) {
  const r = Router();
  const edit = requireModule('projects', 'edit');
  r.use(requireModule('projects'), (req, res, next) => {
    if (currentPrincipal(req).via !== 'session') throw forbidden();
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  // @mcp projects_note_voice_status
  r.get('/status', edit, async (_req, res) => { res.json(await voiceStatus(db)); });

  // @mcp skip Private microphone audio can only be submitted by its recording user.
  r.post('/', edit, raw({ type: wavType, limit: maxBytes, inflate: false }), async (req, res) => {
    const p = currentPrincipal(req);
    const target = noteFilter.shape.projectId.safeParse(req.query.projectId);
    if (req.get('X-Voice-Consent') !== 'record') throw badRequest('Confirm voice recording.');
    if (!target.success) throw badRequest('Choose a project.');
    const projectId = target.data;
    checkClip(req.body);
    await rateLimit(db, 'note-voice:upload:' + p.userId, 12, 60000);
    const project = await db.execute(sql`select 1 from projects.projects where id = ${projectId}`);
    if (!project.rows.length) throw notFound();
    // Even installations with scheduled jobs paused can reap abandoned drafts.
    await purgeNoteVoice(db, new Date(Date.now() - 864e5), 4);
    // Stage metadata first so even an interrupted upload has a cleanup record.
    const id = randomUUID();
    const storageKey = moduleKey + '/' + randomUUID();
    await db.insert(files).values({
      id, storageKey, filename: 'voice.wav', contentType: wavType, size: req.body.length, sha256: sha256(req.body),
      module: moduleKey, entity: 'upload', entityId: projectId, uploadedById: p.userId,
    });
    try {
      await getStorage().put(storageKey, req.body, wavType);
    } catch {
      throw new HttpError(503, 'Could not save the recording. Retry the upload.');
    }
    await db.update(files).set({ entity: 'draft' }).where(eq(files.id, id));
    await audit(db, req, { module: 'projects', action: 'note.voice.recorded', entity: 'voice', entityId: id, after: { projectId } });
    res.status(201).json({ voiceId: id });
  });

  // @mcp skip Only a signed-in recorder can consent to transcription of their private draft.
  r.post('/:id/transcribe', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const id = voiceId(req.params.id);
    if (req.get('X-Voice-Consent') !== 'transcribe') throw badRequest('Confirm audio transcription.');
    await rateLimit(db, 'note-voice:audio:' + p.userId, 12, 60000);
    const bytes = await readAudio(db, p, id, true);
    await audit(db, req, { module: 'projects', action: 'note.voice.transcription_requested', entity: 'voice', entityId: id });
    res.json(await transcribePrivateDraft(db, { bytes, mimeType: wavType }));
  });

  // @mcp skip Staff playback only. Agents read the posted note text.
  r.get('/:id', async (req, res) => {
    const data = await readAudio(db, currentPrincipal(req), voiceId(req.params.id), false);
    res.set({ 'Content-Type': wavType, 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' });
    // iOS probes audio with a short range before fetching the rest.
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
    res.setHeader('Content-Length', data.length);
    res.end(data);
  });

  // @mcp skip Only the recorder can discard an unpublished microphone draft.
  r.delete('/:id', edit, async (req, res) => {
    const id = voiceId(req.params.id);
    const result = await db.execute<Discard>(sql`
      update core.files set entity = 'discard'
      where id = ${id} and module = ${moduleKey} and entity = 'draft' and uploaded_by_id = ${currentPrincipal(req).userId}
      returning id, storage_key`);
    if (!result.rows.length) throw notFound();
    await removeAudio(db, result.rows);
    await audit(db, req, { module: 'projects', action: 'note.voice.discarded', entity: 'voice', entityId: id });
    res.status(204).end();
  });

  return r;
}
