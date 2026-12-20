// /api/parking-tickets (docs/features/parking-tickets.md). Every route checks the person's rights on the server:
// Parking tickets "edit" to take tickets and see your own, "manage" for everyone's (amounts, totals, CSV), a signed-in
// admin for Ben's decisions and the auto-pay limit. Photos and receipts are served only through here.
import { Router, raw, type Request } from 'express';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { files, parkingTicketImages } from '@shared/schema';
import { parkingSettingsSchema, ticketEditSchema, ticketUploadMetaSchema, TICKET_MAX_IMAGES, type ParkingListView } from '@shared/parking-tickets';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import { badRequest, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { getStorage, MAX_UPLOAD_BYTES } from '../platform/files';
import {
  actorOf, canCapture, canManage, confirmTicket, createTicket, decideTicket, editTicket, isSessionAdmin, listTickets, loadVisible, markPaidByHand,
  pickerJobs, readTicket, retryTicket, saveSettings, settingsView, exportTicketRows, ticketRows, ticketView, totalsOf, voidTicket, canEditTicket, type CapturedImage,
} from './service';
import { settleApprovalItems } from './inbox';

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** The framed body (shared/photos.ts frameHeader): 4-byte length, the JSON details, then each part's bytes. */
function readFrame(req: Request) {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (buf.length < 4) throw badRequest('The upload is empty.', 'empty');
  const len = buf.readUInt32BE(0);
  if (len > 64_000 || 4 + len > buf.length) throw badRequest('The upload is malformed.', 'bad_frame');
  let meta: unknown;
  try { meta = JSON.parse(buf.subarray(4, 4 + len).toString('utf8')); } catch { throw badRequest('The upload is malformed.', 'bad_frame'); }
  return { meta, rest: buf.subarray(4 + len) };
}

export function parkingRoutes(db: Db) {
  const r = Router();
  const frame = raw({ type: () => true, limit: MAX_UPLOAD_BYTES });

  // PKT-030: the list (your own, or everyone's for managers), with totals for managers.
  // @mcp parking_tickets_list
  r.get('/', async (req, res) => {
    const q = z.object({ status: z.string().max(30).optional(), q: z.string().trim().max(100).optional(), mine: z.enum(['1', 'true']).optional() }).parse(req.query);
    const p = currentPrincipal(req);
    const { tickets, rows } = await listTickets(db, p, { status: q.status, q: q.q || undefined, mine: !!q.mine });
    const manage = canManage(p);
    const out: ParkingListView = { tickets, manage, isAdmin: isSessionAdmin(p), totals: manage ? totalsOf(rows) : null };
    res.json(out);
  });

  // @mcp parking_settings_get
  r.get('/settings', async (req, res) => {
    const p = currentPrincipal(req);
    if (!canCapture(p) && !canManage(p)) throw forbidden('You cannot see parking tickets.');
    res.json(await settingsView(db, p));
  });

  // PKT-044: the auto-pay limit (admins) and the vehicle list (people who manage parking tickets).
  // @mcp skip Requires a signed-in person under the existing Parking Tickets session policy.
  r.put('/settings', async (req, res) => {
    const p = currentPrincipal(req);
    const body = parseBody(parkingSettingsSchema.partial(), req);
    if (body.autoPayLimitCents !== undefined && !isSessionAdmin(p)) throw forbidden('Only Ben (an admin) sets the auto-pay limit.');
    if (body.vehicles !== undefined && !(canManage(p) && p.via === 'session')) throw forbidden('Only people who manage parking tickets change the vehicle list.');
    const before = await settingsView(db, p);
    await saveSettings(db, body, actorOf(p));
    await audit(db, req, { module: 'parkingtickets', action: 'parking.settings_changed', before: { autoPayLimitCents: before.autoPayLimitCents, vehicles: before.vehicles }, after: body });
    res.json(await settingsView(db, p));
  });

  // @mcp parking_jobs_list
  r.get('/jobs', async (req, res) => {
    const p = currentPrincipal(req);
    if (!canCapture(p)) throw forbidden('You cannot add parking tickets.');
    const q = z.object({ q: z.string().trim().max(100).optional() }).parse(req.query);
    res.json({ jobs: await pickerJobs(db, p, q.q || undefined) });
  });

  // PKT-034: CSV for the bookkeeper (managers).
  // @mcp parking_tickets_export
  r.get('/export.csv', async (req, res) => {
    const p = currentPrincipal(req);
    if (!canManage(p)) throw forbidden('Only people who manage parking tickets can export them.');
    const rows = await ticketRows(db, p, { status: 'all' });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="parking-tickets.csv"');
    res.setHeader('Cache-Control', 'private, no-store');
    await audit(db, req, { module: 'parkingtickets', action: 'parking.exported', after: { count: rows.length } });
    res.send(await exportTicketRows(db, rows));
  });

  // PKT-001..PKT-004: the photos (made smaller in the browser) and the vehicle and job. Idempotent per clientId.
  // @mcp skip Use authenticated framed upload to keep photo bytes out of tool arguments and audit logs.
  r.post('/upload', frame, async (req, res) => {
    const p = currentPrincipal(req);
    if (!canCapture(p)) throw forbidden('You cannot add parking tickets.');
    const { meta: rawMeta, rest } = readFrame(req);
    const parsed = ticketUploadMetaSchema.safeParse(rawMeta);
    if (!parsed.success) throw badRequest('The ticket details are not valid.', 'invalid_body');
    const meta = parsed.data;
    const total = meta.parts.reduce((s, x) => s + x.size, 0);
    if (total !== rest.length) throw badRequest('The upload was cut off. Try again.', 'bad_frame');
    const parts = new Map<string, { data: Buffer; contentType: string }>();
    let at = 0;
    for (const part of meta.parts) {
      const type = part.type.split(';')[0]!.trim().toLowerCase();
      if (!IMAGE_TYPES.has(type)) throw badRequest('Only photos (JPEG or PNG) can be uploaded here.', 'bad_type');
      parts.set(part.name, { data: rest.subarray(at, at + part.size), contentType: type });
      at += part.size;
    }
    const images: CapturedImage[] = [];
    for (let i = 0; i < TICKET_MAX_IMAGES; i++) {
      const full = parts.get(`image-${i}`);
      if (full) images.push({ full, thumb: parts.get(`thumb-${i}`) ?? null });
    }
    if (!images.length) throw badRequest('Take a photo of the ticket.', 'empty');
    const out = await createTicket(db, p, { clientId: meta.clientId, vehicle: meta.vehicle ?? null, jobId: meta.jobId ?? null, note: meta.note ?? null, images });
    if (out.created) await audit(db, req, { module: 'parkingtickets', action: 'parking.captured', entity: 'parking_ticket', entityId: out.ticket.id, after: { photos: images.length, vehicle: meta.vehicle ?? null, jobId: meta.jobId ?? null } });
    res.status(out.created ? 201 : 200).json({ created: out.created, ticket: await ticketView(db, p, out.ticket, { full: true }) });
  });

  // @mcp parking_ticket_inspect parking_ticket_get
  r.get('/:id', async (req, res) => {
    const p = currentPrincipal(req);
    const t = await loadVisible(db, p, uuidParam.parse(req.params.id));
    res.json(await ticketView(db, p, t, { full: true }));
  });

  // PKT-020: correct what was read (before payment).
  // @mcp skip Requires a signed-in person under the existing Parking Tickets session policy.
  r.patch('/:id', async (req, res) => {
    const p = currentPrincipal(req);
    const body = parseBody(ticketEditSchema, req);
    const t = await editTicket(db, p, uuidParam.parse(req.params.id), body);
    await audit(db, req, { module: 'parkingtickets', action: 'parking.edited', entity: 'parking_ticket', entityId: t.id, after: body });
    res.json(await ticketView(db, p, t, { full: true }));
  });

  // PKT-010: read it with Claude (right after the upload, or "Read again").
  // @mcp skip Requires a signed-in person under the existing Parking Tickets session policy.
  r.post('/:id/read', async (req, res) => {
    const p = currentPrincipal(req);
    const body = parseBody(z.object({ again: z.boolean().optional() }), req);
    const t0 = await loadVisible(db, p, uuidParam.parse(req.params.id));
    if (!canEditTicket(p, t0)) throw forbidden('This ticket can no longer be read again.');
    const t = await readTicket(db, t0.id, { again: !!body.again });
    res.json(await ticketView(db, p, t, { full: true }));
  });

  // @mcp skip Requires a signed-in person under the existing Parking Tickets session policy.
  r.post('/:id/confirm', async (req, res) => {
    const p = currentPrincipal(req);
    const t = await confirmTicket(db, p, uuidParam.parse(req.params.id));
    await audit(db, req, { module: 'parkingtickets', action: 'parking.confirmed', entity: 'parking_ticket', entityId: t.id });
    res.json(await ticketView(db, p, t, { full: true }));
  });

  // PKT-041: Ben's decision on the ticket page (the same as the inbox item's buttons).
  // @mcp skip Requires a signed-in person under the existing Parking Tickets session policy.
  r.post('/:id/decide', async (req, res) => {
    const p = currentPrincipal(req);
    if (!isSessionAdmin(p)) throw forbidden('Only Ben (an admin) approves, disputes or drops a ticket.');
    const body = parseBody(z.object({ decision: z.enum(['approve', 'dispute', 'void']), note: z.string().trim().max(1000).optional() }), req);
    const t0 = await loadVisible(db, p, uuidParam.parse(req.params.id));
    const t = await decideTicket(db, t0.id, body.decision, actorOf(p), body.note || null);
    if (t0.status === 'awaiting_approval') await settleApprovalItems(db, t, body.decision === 'approve' ? 'Approve' : body.decision === 'dispute' ? 'Dispute' : "Don't pay", p.name);
    await audit(db, req, { module: 'parkingtickets', action: `parking.${body.decision}`, entity: 'parking_ticket', entityId: t.id, after: { note: body.note ?? null } });
    res.json(await ticketView(db, p, t, { full: true }));
  });

  r.post('/:id/void', async (req, res) => {
    const p = currentPrincipal(req);
    const body = parseBody(z.object({ note: z.string().trim().max(1000).optional() }), req);
    const t = await voidTicket(db, p, uuidParam.parse(req.params.id), body.note || null);
    await audit(db, req, { module: 'parkingtickets', action: 'parking.void', entity: 'parking_ticket', entityId: t.id });
    res.json(await ticketView(db, p, t, { full: true }));
  });

  // @mcp skip Requires a signed-in person under the existing Parking Tickets session policy.
  r.post('/:id/retry', async (req, res) => {
    const p = currentPrincipal(req);
    const t = await retryTicket(db, p, uuidParam.parse(req.params.id));
    await audit(db, req, { module: 'parkingtickets', action: 'parking.retry', entity: 'parking_ticket', entityId: t.id });
    res.json(await ticketView(db, p, t, { full: true }));
  });

  // @mcp skip Requires a signed-in person under the existing Parking Tickets session policy.
  r.post('/:id/mark-paid', async (req, res) => {
    const p = currentPrincipal(req);
    const body = parseBody(z.object({
      confirmationNumber: z.string().trim().max(80).optional(), amountCents: z.number().int().min(0).max(10_000_000),
      paidAt: z.string().datetime({ offset: true }).optional(), note: z.string().trim().max(2000).optional(),
    }), req);
    const t = await markPaidByHand(db, p, uuidParam.parse(req.params.id), {
      confirmationNumber: body.confirmationNumber || null, amountCents: body.amountCents, paidAt: body.paidAt ? new Date(body.paidAt) : null, note: body.note || null,
    });
    await audit(db, req, { module: 'parkingtickets', action: 'parking.marked_paid', entity: 'parking_ticket', entityId: t.id, after: { amountCents: body.amountCents } });
    res.json(await ticketView(db, p, t, { full: true }));
  });

  // The photos, through the server with the same checks (no public URLs). Penny opens them with her token.
  // @mcp parking_ticket_inspect
  r.get('/:id/images/:imageId/:variant', async (req, res) => {
    const p = currentPrincipal(req);
    const t = await loadVisible(db, p, uuidParam.parse(req.params.id));
    const variant = z.enum(['full', 'thumb']).parse(req.params.variant);
    const [img] = await db.select().from(parkingTicketImages).where(and(eq(parkingTicketImages.id, uuidParam.parse(req.params.imageId)), eq(parkingTicketImages.ticketId, t.id)));
    if (!img) throw notFound('That photo was not found.');
    const fileId = variant === 'thumb' ? img.thumbFileId ?? img.fileId : img.fileId;
    await sendFile(db, res, fileId, false);
  });

  // @mcp parking_ticket_inspect
  r.get('/:id/receipt', async (req, res) => {
    const p = currentPrincipal(req);
    const t = await loadVisible(db, p, uuidParam.parse(req.params.id));
    if (!t.receiptFileId) throw notFound('This ticket has no receipt file.');
    await sendFile(db, res, t.receiptFileId, req.query.download === '1');
  });

  return r;
}

async function sendFile(db: Db, res: import('express').Response, fileId: string, download: boolean) {
  const [f] = await db.select().from(files).where(eq(files.id, fileId));
  const data = f ? await getStorage().get(f.storageKey) : null;
  if (!f || !data) throw notFound('The file is missing from storage.');
  const inline = /^(image\/(jpeg|png|webp)|application\/pdf)$/.test(f.contentType);
  res.setHeader('Content-Type', inline ? f.contentType : 'application/octet-stream');
  res.setHeader('Content-Length', String(data.length));
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (download || !inline) res.setHeader('Content-Disposition', `attachment; filename="${f.filename.replace(/[^\w.-]+/g, '_')}"`);
  res.end(data);
}

