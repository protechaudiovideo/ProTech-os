import { consultationReadiness } from './readiness';
import { proposalPerformance } from '../feedback/performance';
import { labor } from '../../money/agent-views';
import { fieldReconciliation } from '../../money/field-reconciliation';
import { estimateRoutes } from './estimate-routes';
import { anthropicEnabled } from '../anthropic-policy';
// Consultation routes (docs/features/consultations.md):
//   /api/proposals/os/consultations/...   signed in, Proposals edit (to see transcripts and to run drafting)
//   /api/admin/integrations/plaud/...     admins only: make the webhook address, paste or remove keys
//   /api/webhooks/plaud/<secret>          Ben's Zapier Zap (JSON or form fields)
//   /api/webhooks/plaud                   Plaud's developer webhooks, signed: X-Signature = HMAC-SHA256(raw body)
// Webhooks: no login; the secret (constant-time on hashes) or signature, 60 requests a minute per address, 2 MB,
// switched off = answered "ignored" and logged. Nothing here sends anything anywhere.
import express, { Router, type Request, type Response } from 'express';
import { createHmac, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { customers } from '@shared/schema';
import { NOTES_ONLY } from '@shared/consultations';
import { consultations } from '@shared/schema/consultations';
import type { Db } from '../../db';
import { currentPrincipal, hasScope, requireAdmin, requireModule } from '../../access/middleware';
import { audit } from '../../core/audit';
import { safeEqual } from '../../lib/crypto';
import { badRequest, clientIp, conflict, forbidden, HttpError, notFound, parseBody, uuidParam } from '../../lib/http';
import { AppError } from '../http/errors';
import { rateLimit } from '../../lib/rate-limit';
import { getStorage } from '../../platform/files';
import { getIntegrationSetting, recordEvent } from '../../integrations/settings';
import { fileRecording, httpsUrl, normalizePlaudPayload, segmentsFromText } from './intake';
import { processConsultation, requeue, setCustomer } from './process';
import { sampleDraft, OpenAIDraftError } from './openai-draft';
import { saveRulesSource, checkSalesKey, eligibleRecording, salesKey, generateWebhookSecret, pasteKey, removePastedKey, webhookSecretForSignature, webhookSecretMatches } from './settings';
import { consultationDetail, consultationForQuote, getConsultationRow, listConsultations } from './views';

export const AUDIO_TYPES = ['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/webm', 'audio/ogg', 'audio/flac', 'audio/x-flac'];
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;

const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: (e?: unknown) => void) => fn(req, res).catch(next);

async function detailOrThrow(db: Db, id: string) {
  const row = await getConsultationRow(db, id);
  if (!row) throw notFound('Consultation not found.');
  return row;
}

export function consultationRoutes(db: Db) {
  const r = Router();
  // Transcripts are client conversations: Proposals edit to see them or run drafting; technicians have no Proposals.
  r.use(requireModule('proposals', 'edit'));
  estimateRoutes(r,db);
  // @mcp proposals_estimate_performance money_field_reconciliation
  r.get('/performance', requireModule('proposals','manage'), wrap(async (req, res) => {
    const principal = currentPrincipal(req);
    if (!principal.isAdmin || !hasScope(principal, 'proposals', 'manage')) throw forbidden();
    res.set('Cache-Control','private, no-store');
    const learning = await proposalPerformance(db);
    const field = labor(principal) ? await fieldReconciliation(db, 50) : null;
    res.json({ learning, field });
  }));

  // @mcp consultations_list
  r.get('/', wrap(async (req, res) => {
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : null;
    const [items, automation] = await Promise.all([listConsultations(db, { status }), consultationReadiness(db)]);
    res.set('Cache-Control','no-store').json({items,automation});
  }));

  // @mcp consultations_for_quote
  r.get('/by-quote/:quoteId', wrap(async (req, res) => {
    const quoteId = z.string().min(1).max(100).regex(/^[A-Za-z0-9_\-:.]+$/).parse(req.params.quoteId);
    res.json({ consultation: await consultationForQuote(db, quoteId) });
  }));

  // @mcp consultations_get
  r.get('/:id', wrap(async (req, res) => {
    res.json(await consultationDetail(db, await detailOrThrow(db, uuidParam.parse(req.params.id))));
  }));

  // A pasted transcript or a link to a recording (manual path).
  r.post('/', wrap(async (req, res) => {
    const b = parseBody(z.object({
      title: z.string().trim().min(1).max(200),
      transcript: z.string().optional(),
      audioUrl: z.string().max(2000).optional(),
      recordedAt: z.string().max(40).optional(),
      customerId: z.string().uuid().optional(),
    }), req);
    const transcript = b.transcript?.trim() || null;
    const audioUrl = b.audioUrl?.trim() ? httpsUrl(b.audioUrl) : null;
    if (b.audioUrl?.trim() && !audioUrl) throw badRequest('The recording link must start with https://.');
    if (!transcript && !audioUrl) throw badRequest('Paste the transcript or give a link to the recording.');
    if (transcript && transcript.length < 40) throw badRequest('That transcript is too short to draft from.');
    if (b.customerId) {
      const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, b.customerId));
      if (!c) throw badRequest('That customer does not exist.');
    }
    const recordedAt = b.recordedAt ? new Date(b.recordedAt) : null;
    const filed = await fileRecording(db, {
      externalId: null, title: b.title, recordedAt: recordedAt && !Number.isNaN(recordedAt.getTime()) ? recordedAt : null, durationSeconds: null,
      transcript, segments: transcript ? segmentsFromText(transcript) : [], summary: null, audioUrl, event: null, notes: [],
    }, transcript ? 'paste' : 'upload', { createdById: currentPrincipal(req).via === 'session' ? currentPrincipal(req).userId : null });
    let row = filed.consultation;
    if (b.customerId) row = (await setCustomer(db, row.id, b.customerId)) ?? row;
    await audit(db, req, { module: 'proposals', action: 'consultation.created', entity: 'consultation', entityId: row.id, after: { title: row.title, source: row.source } });
    await processConsultation(db, row.id);
    res.status(201).json(await consultationDetail(db, await detailOrThrow(db, row.id)));
  }));

  // An uploaded recording (up to 4 MB here: Vercel's request limit; longer recordings come by link or from Plaud).
  r.post('/upload', express.raw({ type: AUDIO_TYPES, limit: MAX_AUDIO_BYTES }), wrap(async (req, res) => {
    const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (!AUDIO_TYPES.includes(type)) throw badRequest('Upload an audio file (mp3, m4a, wav, webm, ogg or flac).');
    const bytes = req.body as Buffer;
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw badRequest('The file is empty.');
    const title = z.string().trim().min(1).max(200).catch('Uploaded consultation').parse(req.query.title);
    const key = `consultations/${randomUUID()}`;
    await getStorage().put(key, bytes, type);
    const filed = await fileRecording(db, {
      externalId: null, title, recordedAt: null, durationSeconds: null, transcript: null, segments: [], summary: null, audioUrl: null, event: null, notes: [],
    }, 'upload', { createdById: currentPrincipal(req).userId });
    await db.update(consultations).set({ audioFileKey: key, audioContentType: type }).where(eq(consultations.id, filed.consultation.id));
    await audit(db, req, { module: 'proposals', action: 'consultation.uploaded', entity: 'consultation', entityId: filed.consultation.id, after: { title, bytes: bytes.length } });
    await processConsultation(db, filed.consultation.id);
    res.status(201).json(await consultationDetail(db, await detailOrThrow(db, filed.consultation.id)));
  }));

  r.post('/:id/customer', wrap(async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const { customerId } = parseBody(z.object({ customerId: z.string().uuid() }), req);
    const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId));
    if (!c) throw badRequest('That customer does not exist.');
    await detailOrThrow(db, id);
    const row = await setCustomer(db, id, customerId);
    if (!row) throw conflict('The consultation is being worked on right now. Try again in a minute.', 'busy');
    await audit(db, req, { module: 'proposals', action: 'consultation.customer', entity: 'consultation', entityId: id, after: { customerId } });
    await processConsultation(db, id);
    res.json(await consultationDetail(db, await detailOrThrow(db, id)));
  }));

  // Retry: carry on from where it stopped (a saved transcript or draft is reused).
  r.post('/:id/retry', wrap(async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const row = await detailOrThrow(db, id);
    if (row.statusReason === NOTES_ONLY && !row.draft && (row.transcript?.trim() || row.segments.length))
      throw badRequest('Use the estimator sandbox to test this recording or explicitly create a live draft.');
    if (!(await requeue(db, id))) throw conflict('The consultation is being worked on right now. Try again in a minute.', 'busy');
    await audit(db, req, { module: 'proposals', action: 'consultation.retry', entity: 'consultation', entityId: id });
    await processConsultation(db, id);
    res.json(await consultationDetail(db, await detailOrThrow(db, id)));
  }));

  // Redraft (a new version of the proposal), optionally with Ben's extra instructions.
  r.post('/:id/redraft', wrap(async (req, res) => {
    const pilot = !anthropicEnabled();
    if (pilot && !(await salesKey(db))) throw badRequest('Automatic drafting is disabled.', 'provider_disabled');
    const id = uuidParam.parse(req.params.id);
    const { notes } = parseBody(z.strictObject({ confirmLive: z.literal(true), notes: z.string().nullable().optional() }), req);
    const row = await detailOrThrow(db, id);
    if (pilot && !eligibleRecording(row)) throw badRequest('Use a sales consultation or a manually entered transcript.');
    if (!row.transcript?.trim() && !row.segments.length) throw badRequest('There is no transcript to draft from yet.');
    if (!(await requeue(db, id, { redraft: !pilot, requested: pilot, notes: notes ?? row.operatorNotes }))) throw conflict('The consultation is being worked on right now. Try again in a minute.', 'busy');
    await audit(db, req, { module: 'proposals', action: 'consultation.redraft', entity: 'consultation', entityId: id, after: { withNotes: Boolean(notes?.trim()) } });
    await processConsultation(db, id, undefined, pilot);
    res.json(await consultationDetail(db, await detailOrThrow(db, id)));
  }));

  r.use(translate);
  return r;
}

/** Bad ids and Proposals' own errors become plain 400/4xx answers instead of a 500. */
function translate(err: unknown, _req: Request, _res: Response, next: (e?: unknown) => void) {
  if (err instanceof z.ZodError) return next(badRequest(err.issues[0]?.message ?? 'Invalid request.', 'invalid'));
  if (err instanceof AppError) return next(new HttpError(err.status, err.message, err.code));
  next(err);
}

// ---------- Admin: the Plaud card's keys ----------

export function plaudAdminRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);

  /** Makes a new webhook address (the old one stops working). The secret is shown in this answer only. */
  r.post('/secret', wrap(async (req, res) => {
    const secret = await generateWebhookSecret(db, currentPrincipal(req).userId);
    await audit(db, req, { module: 'core', action: 'integration.plaud_webhook_secret', entity: 'integration', entityId: 'plaud' });
    res.json({ secret, zapierPath: `/api/webhooks/plaud/${secret}`, signedPath: '/api/webhooks/plaud' });
  }));

  r.post('/test-draft', wrap(async (req, res) => {
    await rateLimit(db, 'sales-sample:' + currentPrincipal(req).userId, 3, 60_000);
    try {
      const result = await checkSalesKey(db, key => sampleDraft(db, key));
      await audit(db, req, { module: 'core', action: 'integration.sales_sample', entity: 'integration', entityId: 'openai', after: { passed: result.passed } });
      res.json(result);
    } catch (err) {
      if (err instanceof OpenAIDraftError) throw badRequest(err.message);
      throw err;
    }
  }));

  r.put('/preferences', wrap(async (req, res) => {
    const user = currentPrincipal(req).userId;
    await rateLimit(db, 'sales-preferences:' + user, 5, 60_000);
    const source = parseBody(z.object({
      pageId: z.string().trim().regex(/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i),
      token: z.string().trim().min(16).max(512),
    }), req);
    await saveRulesSource(db, source, user);
    await audit(db, req, { module: 'core', action: 'integration.sales_rules_saved', entity: 'integration', entityId: 'plaud' });
    res.json({ ok: true });
  }));

  r.delete('/preferences', wrap(async (req, res) => {
    await saveRulesSource(db, null, currentPrincipal(req).userId);
    await audit(db, req, { module: 'core', action: 'integration.sales_rules_removed', entity: 'integration', entityId: 'plaud' });
    res.json({ ok: true });
  }));

  r.put('/keys/:which', wrap(async (req, res) => {
    const which = z.enum(['deepgram', 'claude', 'openai']).parse(req.params.which);
    const { key } = parseBody(z.object({ key: z.string().max(500) }), req);
    await pasteKey(db, which, key, currentPrincipal(req).userId);
    await audit(db, req, { module: 'core', action: 'integration.plaud_key_pasted', entity: 'integration', entityId: which });
    res.json({ ok: true });
  }));

  r.delete('/keys/:which', wrap(async (req, res) => {
    const which = z.enum(['deepgram', 'claude', 'openai']).parse(req.params.which);
    await removePastedKey(db, which, currentPrincipal(req).userId);
    await audit(db, req, { module: 'core', action: 'integration.plaud_key_removed', entity: 'integration', entityId: which });
    res.json({ ok: true });
  }));

  r.use(translate);
  return r;
}

// ---------- Webhooks ----------

type RawReq = Request & { rawBody?: Buffer };

/** Plaud signs the raw body with the webhook secret: X-Signature = hex HMAC-SHA256 (optionally "sha256=…"). */
export function plaudSignatureOk(raw: Buffer | undefined, header: string | undefined, secret: string): boolean {
  if (!raw || !header) return false;
  const expected = createHmac('sha256', secret).update(raw).digest('hex');
  return safeEqual(header.replace(/^sha256=/i, '').trim().toLowerCase(), expected);
}

async function receive(db: Db, req: Request, res: Response, source: 'zapier' | 'plaud') {
  const setting = await getIntegrationSetting(db, 'plaud');
  if (!setting.enabled) {
    await recordEvent(db, { integration: 'plaud', kind: 'webhook', status: 'ignored', summary: 'Received while switched off: not filed' });
    res.json({ ok: true, ignored: 'switched_off' });
    return;
  }
  const rec = normalizePlaudPayload(req.body);
  if (!rec.externalId && !rec.transcript && !rec.audioUrl) {
    await recordEvent(db, { integration: 'plaud', kind: rec.event ?? 'webhook', status: 'ignored', summary: 'Nothing to file (no recording id, transcript or recording link)' });
    res.json({ ok: true, ignored: 'empty' });
    return;
  }
  const filed = await fileRecording(db, rec, source);
  const what = filed.created ? 'filed' : filed.updated ? 'updated' : 'duplicate';
  await recordEvent(db, {
    integration: 'plaud', kind: rec.event ?? 'recording', status: filed.created || filed.updated ? 'filed' : 'ignored',
    summary: filed.created ? `Recording “${rec.title.slice(0, 120)}” received${rec.transcript ? ' with its transcript' : ''}`
      : filed.updated ? `Recording “${rec.title.slice(0, 120)}” updated (${rec.transcript ? 'transcript' : 'details'} added)`
        : `Recording “${rec.title.slice(0, 120)}” was already filed`,
  });
  if ((filed.created || filed.updated) && filed.consultation.status === 'received' && eligibleRecording(filed.consultation)) {
    // Defer only this newly queued recording. Do not start a general queue or import past calls.
    const draft = processConsultation(db, filed.consultation.id).catch(() => console.error('Sales draft could not run'));
    const context = (globalThis as unknown as Record<symbol, { get?: () => { waitUntil?: (promise: Promise<unknown>) => void } }>)
      [Symbol.for('@vercel/request-context')]?.get?.();
    if (context?.waitUntil) context.waitUntil(draft);
    else await draft;
  }
  res.status(filed.created ? 201 : 200).json({ ok: true, status: what, consultationId: filed.consultation.id });
}

export function plaudWebhookRoutes(db: Db) {
  const r = Router();
  r.use(
    express.json({ limit: '2mb', verify: (req, _res, buf) => { (req as RawReq).rawBody = Buffer.from(buf); } }),
    express.urlencoded({ extended: true, limit: '2mb', verify: (req, _res, buf) => { (req as RawReq).rawBody = Buffer.from(buf); } }),
  );
  r.use((req, _res, next) => {
    rateLimit(db, `webhook:plaud:${clientIp(req)}`, 60, 60_000).then(() => next(), next);
  });

  r.post('/:secret', wrap(async (req, res) => {
    const ok = await webhookSecretMatches(db, String(req.params.secret ?? ''));
    if (ok === null) throw notFound();
    if (!ok) throw forbidden();
    await receive(db, req, res, 'zapier');
  }));

  r.post('/', wrap(async (req, res) => {
    const secret = await webhookSecretForSignature(db);
    if (!secret) throw notFound();
    const sig = req.get('x-signature') ?? req.get('x-plaud-signature');
    if (!plaudSignatureOk((req as RawReq).rawBody, sig, secret)) throw forbidden();
    await receive(db, req, res, 'plaud');
  }));
  return r;
}
