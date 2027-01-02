import { randomUUID } from 'node:crypto';
import { and, asc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { isSensitiveBug, type FeedbackBug } from '@shared/feedback';
import { feedbackBugs as bugs, roles, staffFeedback as notes, users } from '@shared/schema';
import { currentPrincipal } from '../access/middleware';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { seal, unseal } from '../lib/seal';
import { audit } from './audit';
import { isDevelopmentOwner, requireWorker, workerId } from './feedback-development';

export const bugContext = z.strictObject({
  clientId: uuidParam.transform(id => id.toLowerCase()),
  page: z.string().max(300).regex(/^\/(?!\/)[^?#\\\s\x00-\x1f]*$/, 'Use only the page path.'),
  revision: z.string().max(80).regex(/^[\w.-]*$/).optional(),
  width: z.number().int().positive().max(32768),
  height: z.number().int().positive().max(32768),
  sensitive: z.boolean(),
});
const report = bugContext.extend({
  app: z.string().trim().min(1).max(80).regex(/^[^\r\n\0?#/\\]+$/),
  message: z.string().trim().min(1).max(2000).refine(text => !text.includes('\0')),
  screenshot: z.string().max(2_796_227).optional(),
});
type Report = z.infer<typeof report>;

async function encodeImage(data: string) {
  const prefix = 'data:image/jpeg;base64,';
  const bytes = Buffer.from(data.slice(prefix.length), 'base64');
  const invalid = () => badRequest('Use a JPEG screenshot up to 2 MB and 4096 pixels per side, or remove it.');
  if (!data.startsWith(prefix) || bytes.length > 2_097_152 || bytes.toString('base64') !== data.slice(prefix.length)
    || bytes[0] !== 255 || bytes[1] !== 216) throw invalid();
  let clean;
  try {
    const sharp = (await import('sharp')).default;
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 4096 * 4096 });
    const meta = await image.metadata();
    if (meta.format !== 'jpeg' || meta.width > 4096 || meta.height > 4096) throw invalid();
    // Fully decode and strip private metadata and unexpected trailing payloads.
    clean = await image.rotate().resize(2400, 2400, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 86 }).toBuffer();
    if (clean.length > 2_400_000) throw invalid();
  } catch { throw invalid(); }
  return seal(clean.toString('base64'));
}

async function boundToken(db: Db) {
  const admins = await db.select({ userId: users.id, email: users.email, isAdmin: roles.isAdmin }).from(users)
    .innerJoin(roles, eq(users.roleId, roles.id)).where(and(eq(roles.isAdmin, true), eq(users.isActive, true)));
  const owners = admins.filter(isDevelopmentOwner);
  return owners.length === 1 ? workerId(db, owners[0]!.userId, true) : null;
}

export async function submitBug(db: Db, req: Request, input: Report) {
  const author = currentPrincipal(req);
  const retryKey = sha256(author.userId + ':' + input.clientId);
  const fingerprint = sha256(JSON.stringify(report.parse(input)));
  const held = author.via !== 'session' || input.sensitive || isSensitiveBug(input.page, input.message);
  if (input.screenshot) await rateLimit(db, 'feedback-image:' + author.userId, 30, 60_000);
  const sealedImage = input.screenshot ? await encodeImage(input.screenshot) : null;
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${retryKey}, 150))`);
    const [existing] = await tx.select({ id: notes.id, createdAt: notes.createdAt, fingerprint: bugs.fingerprint })
      .from(bugs).innerJoin(notes, eq(notes.id, bugs.feedbackId)).where(eq(bugs.retryKey, retryKey));
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw conflict('Use a new report ID for a different bug.');
      return { id: existing.id, createdAt: existing.createdAt };
    }
    await rateLimit(tx, 'feedback-bug:' + author.userId, 15, 60_000);
    const token = held ? null : await boundToken(tx);
    const status = held ? 'held' : token ? 'queued' : 'blocked';
    const { app, message, page, revision, width, height } = input;
    const [note] = await tx.insert(notes).values({ app, message, authorId: author.userId, authorName: author.name })
      .returning({ id: notes.id, createdAt: notes.createdAt });
    await tx.insert(bugs).values({
      feedbackId: note!.id, retryKey, fingerprint, page, revision, width, height, sealedImage, workerTokenId: token, status,
    });
    await audit(tx, req, { module: 'core', action: 'feedback.bug_submitted', entity: 'staff_feedback', entityId: note!.id,
      after: { status, hasScreenshot: !!sealedImage } });
    return note!;
  });
}

// Never select the image bytes for lists or conversations. Only an owner session
// can see the private assessment. Other admins retain text-only feedback access.
export async function bugMetadata(db: Db, ids: string[], viewerId?: string, ownerId?: string) {
  const result = new Map<string, FeedbackBug>();
  if (!ids.length) return result;
  const rows = await db.select({
    id: bugs.feedbackId, authorId: notes.authorId, page: bugs.page, revision: bugs.revision, width: bugs.width,
    height: bugs.height, hasScreenshot: sql<boolean>`${bugs.sealedImage} is not null`, status: bugs.status,
    ...(ownerId && { assessment: bugs.assessment }),
  }).from(bugs).innerJoin(notes, eq(notes.id, bugs.feedbackId)).where(inArray(bugs.feedbackId, ids));
  for (const { id, authorId, ...bug } of rows) {
    result.set(id, { ...bug, canView: bug.hasScreenshot && (!!ownerId || !!viewerId && viewerId === authorId),
      canAssess: !!ownerId && ['held', 'blocked'].includes(bug.status) });
  }
  return result;
}

function readImage(value: string) {
  try {
    const image = unseal<string | null>(value, null);
    if (image) return image;
  } catch { /* Never pass decryption errors to logs. */ }
  throw conflict('The private screenshot could not be opened.');
}

const stale = (token: string) => and(inArray(bugs.status, ['queued', 'assessing']),
  or(sql`${bugs.workerTokenId} <> ${token}`, sql`${bugs.leaseUntil} <= clock_timestamp()`));

export async function assessmentPending(db: Db, token: string) {
  const [row] = await db.select({ id: bugs.feedbackId }).from(bugs)
    .where(or(eq(bugs.status, 'queued'), stale(token))).limit(1);
  return !!row;
}

const leaseUntil = sql`clock_timestamp() + interval '10 minutes'`;
const progress = z.strictObject({
  id: uuidParam, lease: uuidParam, status: z.enum(['heartbeat', 'assessed', 'blocked']),
  summary: z.string().trim().min(1).max(4000).refine(text => !text.includes('\0')).optional(),
  threadId: uuidParam.optional(),
});

async function claimAssessment(db: Db, req: Request) {
  return db.transaction(async tx => {
    const { ownerId, tokenId } = await requireWorker(tx, req, true);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${ownerId}, 150))`);
    const expired = await tx.update(bugs).set({ status: 'blocked', lease: null, leaseUntil: null })
      .where(stale(tokenId)).returning({ id: bugs.feedbackId });
    for (const { id } of expired) await audit(tx, req, {
      module: 'core', action: 'feedback.assessment_expired', entity: 'staff_feedback', entityId: id,
    });
    const [active] = await tx.select({ id: bugs.feedbackId }).from(bugs).where(eq(bugs.status, 'assessing')).limit(1);
    if (active) return { job: null };
    const [bug] = await tx.select({
      id: bugs.feedbackId, app: notes.app, message: notes.message, page: bugs.page, revision: bugs.revision,
      width: bugs.width, height: bugs.height, sealedImage: bugs.sealedImage,
    }).from(bugs).innerJoin(notes, eq(notes.id, bugs.feedbackId))
      .where(and(eq(bugs.status, 'queued'), eq(bugs.workerTokenId, tokenId)))
      .orderBy(asc(bugs.createdAt), asc(bugs.feedbackId)).limit(1).for('update');
    if (!bug) return { job: null };
    const { sealedImage, ...context } = bug;
    let image = null;
    if (sealedImage) {
      try { image = readImage(sealedImage); }
      catch {
        // A rotated key or unreadable image cannot hold up all subsequent reports.
        await tx.update(bugs).set({ status: 'blocked', assessment: 'The private screenshot could not be opened.' })
          .where(eq(bugs.feedbackId, bug.id));
        await audit(tx, req, { module: 'core', action: 'feedback.assessment_blocked', entity: 'staff_feedback', entityId: bug.id });
        return { job: null };
      }
    }
    const lease = randomUUID();
    await tx.update(bugs).set({ status: 'assessing', lease, leaseUntil }).where(eq(bugs.feedbackId, bug.id));
    await audit(tx, req, { module: 'core', action: 'feedback.assessing', entity: 'staff_feedback', entityId: bug.id });
    return { job: { ...context, kind: 'assessment', lease, image } };
  });
}

export function bugRoutes(db: Db) {
  const r = Router();
  // @mcp feedback_submit
  r.post('/feedback/bugs', async (req, res) => {
    if (currentPrincipal(req).via !== 'session') throw forbidden();
    res.status(201).set('Cache-Control', 'private, no-store').json(await submitBug(db, req, parseBody(report, req)));
  });

  // @mcp skip Private screenshots are visible to the submitting staff member and owner in signed-in sessions only.
  r.get('/feedback/:id/screenshot', async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    const { id } = parseBodyId(req);
    const [image] = await db.select({ value: bugs.sealedImage }).from(bugs).innerJoin(notes, eq(notes.id, bugs.feedbackId))
      .where(and(eq(bugs.feedbackId, id), isDevelopmentOwner(p) ? undefined : eq(notes.authorId, p.userId)));
    if (!image?.value) throw notFound('Screenshot not found.');
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin' }).type('image/jpeg').send(Buffer.from(readImage(image.value), 'base64'));
  });

  // @mcp skip Only the signed-in owner may release a held report to read-only assessment.
  r.post('/feedback/:id/assess', async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session' || !isDevelopmentOwner(p)) throw forbidden();
    const { id } = parseBodyId(req);
    parseBody(z.strictObject({}), req);
    await db.transaction(async tx => {
      const token = await workerId(tx, p.userId, true);
      if (!token) throw conflict('Connect the owner Codex worker before requesting an assessment.');
      const [saved] = await tx.update(bugs).set({ status: 'queued', workerTokenId: token, assessment: null })
        .where(and(eq(bugs.feedbackId, id), inArray(bugs.status, ['held', 'blocked']))).returning({ id: bugs.feedbackId });
      if (!saved) throw conflict('This bug is no longer waiting for assessment approval.');
      await audit(tx, req, { module: 'core', action: 'feedback.assessment_approved', entity: 'staff_feedback', entityId: id });
    });
    res.json({ id, status: 'queued' });
  });

  // @mcp skip The pinned owner worker needs a private stream for images. No screenshots through MCP.
  r.post('/feedback/bugs/claim', async (req, res) => {
    parseBody(z.strictObject({ workerId: uuidParam }), req);
    res.set('Cache-Control', 'private, no-store').json({ result: await claimAssessment(db, req) });
  });

  // @mcp skip The pinned owner worker can return only an assessment on its separate active lease.
  r.post('/feedback/bugs/report', async (req, res) => {
    const { id, lease, status, summary, threadId } = parseBody(progress, req);
    if (status === 'assessed' && (!summary || !threadId)) throw badRequest('A complete assessment is required.');
    await db.transaction(async tx => {
      const { tokenId } = await requireWorker(tx, req, true);
      const [saved] = await tx.update(bugs).set(status === 'heartbeat' ? { leaseUntil } :
        { status, lease: null, leaseUntil: null, assessment: summary ?? null })
        .where(and(eq(bugs.feedbackId, id), eq(bugs.status, 'assessing'), eq(bugs.workerTokenId, tokenId),
          eq(bugs.lease, lease), gt(bugs.leaseUntil, sql`clock_timestamp()`))).returning({ id: bugs.feedbackId });
      if (!saved) throw conflict('This assessment claim expired.');
      if (status !== 'heartbeat') await audit(tx, req, {
        module: 'core', action: 'feedback.assessment_' + status, entity: 'staff_feedback', entityId: id,
      });
    });
    res.json({ result: { ok: true } });
  });
  return r;
}

function parseBodyId(req: Request) {
  const result = uuidParam.safeParse(req.params.id);
  if (!result.success) throw badRequest('Invalid feedback ID.');
  return { id: result.data };
}
