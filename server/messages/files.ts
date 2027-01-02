// An attachment belongs to one chat post. Never register its storage key in core.files,
// where a module-level grant could otherwise expose a DM to nonparticipants.
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { Router, raw, type Request } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import { badRequest, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { getStorage, MAX_UPLOAD_BYTES, storedSize } from '../platform/files';
import { roomAccess, requireRoom } from './rooms';
import { MAX_MESSAGE_BYTES, MESSAGE_TYPES, type MessageUploadPlan } from '@shared/message-files';
import type { ChatFile } from '@shared/messages';

const uploadSchema = z.object({
  roomId: uuidParam, name: z.string().trim().min(1).max(255),
  type: z.string().max(120), size: z.number().int().positive().max(MAX_MESSAGE_BYTES),
});
type Draft = ChatFile & { room_id: string; key: string; ready: boolean };

async function checkWriter(db: Db, req: Request, room: string) {
  const access = await requireRoom(db, currentPrincipal(req), room);
  if (!access.canPost) throw forbidden('You cannot send files in this conversation.');
}

function fileId(req: Request) {
  const result = uuidParam.safeParse(req.params.id);
  if (!result.success) throw notFound();
  return result.data;
}

async function draftFile(db: Db, req: Request) {
  const [file] = (await db.execute<Draft>(sql`
    select id, room_id, name, type, size, key, ready from core.chat_files
    where id=${fileId(req)} and owner_id=${currentPrincipal(req).userId}
      and post_id is null and created_at >= now() - interval '7 days'
  `)).rows;
  if (!file) throw notFound();
  await checkWriter(db, req, file.room_id);
  return file;
}

// Abandoned drafts never appear in conversations. Collect them incrementally, even
// on installations without a scheduler. Forwarded posts can reuse a *posted* key.
async function collectDrafts(db: Db) {
  // Claim the rows before removing bytes. A concurrent sender may have started
  // a transaction while their draft was still in its seven-day window.
  const stale = (await db.execute<{ key: string }>(sql`
    delete from core.chat_files where post_id is null and id in (
      select id from core.chat_files where post_id is null
        and created_at < now() - interval '7 days' order by created_at limit 4 for update skip locked
    ) returning key
  `)).rows;
  await Promise.all(stale.map(row => getStorage().delete(row.key)));
}

async function markReady(db: Db, req: Request, file: Draft) {
  // The message writer claims this row in the same transaction as the new post.
  const saved = await db.execute(sql`update core.chat_files set ready=true
    where id=${file.id} and post_id is null and not ready returning id`);
  if (saved.rowCount) {
    await audit(db, req, { module: 'messages', action: 'messages.file_uploaded', entity: 'chat_file', entityId: file.id });
  } else {
    // The client can cancel after transmission while storage is still writing.
    // A deleted draft can never be linked, so discard the late write too.
    const row = await db.execute(sql`select 1 from core.chat_files where id=${file.id}`);
    if (!row.rowCount) {
      await getStorage().delete(file.key);
      throw notFound();
    }
    if (!(await draftFile(db, req)).ready) throw notFound();
  }
}

async function photoPreview(key: string, original: Buffer) {
  try {
    const sharp = (await import('sharp')).default;
    const image = sharp(original, { limitInputPixels: 64_000_000 });
    if (!['jpeg','png','gif','webp','heif'].includes((await image.metadata()).format ?? '')) return null;
    const preview = await image.rotate().resize({ width: 900, height: 900, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 }).toBuffer();
    // Two participants may open a photo together. Private storage rejects overwrites.
    await getStorage().put(key, preview, 'image/jpeg').catch(() => undefined);
    return preview;
  } catch {
    return null; // Keep the original available if the codec is unsupported.
  }
}

export function messageFileRoutes(db: Db) {
  const r = Router();
  r.use((req, res, next) => {
    if (currentPrincipal(req).via !== 'session') return next(forbidden());
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  // @mcp skip Private attachment uploads require an interactive staff session.
  r.post('/', async (req, res) => {
    const p = currentPrincipal(req);
    const { roomId, name, type, size } = parseBody(uploadSchema, req);
    let filename = name.replace(/[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_');
    const extension = Object.keys(MESSAGE_TYPES).find(ext => MESSAGE_TYPES[ext] === type);
    if (!extension) throw badRequest('Choose a photo, recording, PDF, document or spreadsheet.');
    // Prevent a disguised executable filename when downloading untrusted bytes.
    const suffix = filename.split('.').pop()?.toLowerCase() ?? '';
    if (!Object.hasOwn(MESSAGE_TYPES, suffix)) filename += '.' + extension;
    await checkWriter(db, req, roomId);
    await rateLimit(db, 'messages:files:' + p.userId, 80, 60_000);
    await collectDrafts(db).catch(() => undefined);
    const key = 'messages/' + randomUUID();
    const id = randomUUID();
    const storage = getStorage();
    const plan: MessageUploadPlan = size > MAX_UPLOAD_BYTES && storage.grantUpload
      ? { id, mode: 'direct', pathname: key, clientToken: await storage.grantUpload(key, { maxBytes: size, validForMs: 30 * 60_000 }) }
      : { id, mode: 'server' };
    await db.execute(sql`insert into core.chat_files(id,room_id,owner_id,name,type,size,key)
      values(${id},${roomId},${p.userId},${filename},${type},${size},${key})`);
    res.status(201).json(plan);
  });

  const small = raw({ type: 'application/octet-stream', limit: MAX_UPLOAD_BYTES, inflate: false });
  const local = raw({ type: 'application/octet-stream', limit: MAX_MESSAGE_BYTES, inflate: false });
  // @mcp skip Session-bound private bytes for the original uploader only.
  r.put('/:id', (req, res, next) => {
    const receive = getStorage().kind === 'local' ? local : small;
    receive(req, res, err => {
      // Cancel on a moving phone can close the socket mid-body. No response
      // can be sent and the unposted plan remains eligible for cleanup.
      if (err?.type === 'request.aborted' && req.destroyed) return;
      next(err);
    });
  }, async (req, res) => {
    const file = await draftFile(db, req);
    if (!Buffer.isBuffer(req.body) || req.body.length !== file.size) throw badRequest('The file did not arrive in full. Try again.');
    if (!file.ready) {
      await getStorage().put(file.key, req.body, file.type);
      await markReady(db, req, file);
    }
    res.json({ id: file.id });
  });

  // @mcp skip Only the signed-in uploader can confirm a private direct upload.
  r.post('/:id/complete', async (req, res) => {
    const file = await draftFile(db, req);
    if (!file.ready) {
      if (await storedSize(getStorage(), file.key) !== file.size) throw badRequest('The file did not arrive in full. Try again.');
      await markReady(db, req, file);
    }
    res.json({ id: file.id });
  });

  // @mcp skip Only the signed-in uploader can discard an unpublished attachment.
  r.delete('/:id', async (req, res) => {
    const [file] = (await db.execute<{ id: string; key: string }>(sql`
      delete from core.chat_files where id=${fileId(req)}
        and owner_id=${currentPrincipal(req).userId} and post_id is null returning id,key
    `)).rows;
    if (file) {
      await getStorage().delete(file.key);
      await audit(db, req, { module: 'messages', action: 'messages.file_discarded', entity: 'chat_file', entityId: file.id });
    }
    res.status(204).end();
  });

  // @mcp skip Only a signed-in conversation participant may open private media.
  r.get('/:id', async (req, res) => {
    const [file] = (await db.execute<ChatFile & { key: string }>(sql`
      select f.id, f.name, f.type, f.size, f.key from core.chat_files f
      join core.chat_posts m on m.id=f.post_id and m.room_id=f.room_id and not m.deleted
      join core.chat_rooms r on r.id=f.room_id
      where f.id=${fileId(req)} and f.ready and (${roomAccess(currentPrincipal(req))})
    `)).rows;
    if (!file) throw notFound();
    const storage = getStorage();
    const preview = req.query.preview === '1' && req.query.download !== '1' && file.type.startsWith('image/');
    const key = file.key + '.preview.jpg';
    let thumbnail = preview ? await storage.get(key) : null;
    let bytes = thumbnail ?? await storage.get(file.key);
    if (!bytes) throw notFound('The file is missing from storage.');
    if (preview && !thumbnail) thumbnail = await photoPreview(key, bytes);
    if (thumbnail) bytes = thumbnail;
    const type = thumbnail ? 'image/jpeg' : file.type;
    const inline = req.query.download !== '1' && /^(image|audio)\//.test(type);
    const name = file.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
    res.set({
      'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    });
    // iOS probes audio before playing. Check membership on every range request.
    const ranges = req.range(bytes.length);
    if (ranges === -1) {
      res.status(416).set('Content-Range', 'bytes */' + bytes.length).end();
      return;
    }
    if (Array.isArray(ranges) && ranges.type === 'bytes' && ranges.length === 1) {
      const { start, end } = ranges[0]!;
      res.status(206).set('Content-Range', `bytes ${start}-${end}/${bytes.length}`);
      bytes = bytes.subarray(start, end + 1);
    }
    res.setHeader('Content-Length', bytes.length);
    if (bytes.length <= MAX_UPLOAD_BYTES) return void res.end(bytes);
    // Stream large originals rather than exposing a reusable download URL.
    res.flushHeaders();
    Readable.from(chunks(bytes)).pipe(res);
  });
  return r;
}

function* chunks(data: Buffer) {
  const step = 64 * 1024;
  for (let i = 0; i < data.length; i += step) yield data.subarray(i, i + step);
}
