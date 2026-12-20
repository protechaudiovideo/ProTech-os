// Sign module API, ported from protech-sign `routes/documents.ts`, `routes/resources.ts` and
// `routes/signing.ts`. Staff need Sign access (view to read, edit to change); signers use their link.
import { randomInt } from 'node:crypto';
import { Router, raw, type Request, type Response } from 'express';
import { and, asc, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIVE_STATUSES, signAudit, signContacts, signDocuments, signEmailAttempts, signEmailJobs, signFields, signRecipients, signSettings, signTemplates, signUploads,
} from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { badRequest, conflict, HttpError, notFound, parseBody } from '../lib/http';

/** A malformed id is the caller's mistake (400), not a server error. */
function uuidParam(value: unknown, what = 'id'): string {
  const r = z.string().uuid().safeParse(value);
  if (!r.success) throw badRequest(`Invalid ${what}.`);
  return r.data;
}
import { rateLimit } from '../lib/rate-limit';
import { sealingConfigured } from '../lib/seal';
import { currentPrincipal, requireModule } from '../access/middleware';
import { getStorage } from '../platform/files';
import { emailSender } from '../platform/email';
import { notify } from '../platform/notifications';
import { matchCustomer } from '../crm/matching';
import { addTimeline } from '../crm/timeline';
import {
  assertActive, audit, auditList, cancelQueued, documentView, documentViews, hash, isActive, loadDocument, newId, PLACEHOLDER, recipientView, settings, shownStatus,
  verifyChain, type Conn, type Doc, type FieldData, type Tx,
} from './core';
import { certificate, fileBytes, finalizePdf, MAX_UPLOAD, prepareFile, signatureFile, storeFile } from './files';
import { issueLink, notifyAll, queueEmail } from './mail';
import { signDocumentFinished } from './hooks';
import './tools';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = ['Client', 'Employee', 'Subcontractor', 'Other'] as const;
const FIELD_TYPES = ['signature', 'initials', 'date', 'text', 'checkbox', 'name'] as const;
const UPLOAD_TYPES = ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];

const staffName = (req: Request) => currentPrincipal(req).email;

/** SGN-056: API responses are never cached and never indexed; links never leak through referrers. */
function protect(_req: Request, res: Response, next: () => void) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
}

const tx = <T,>(db: Db, fn: (c: Tx) => Promise<T>) => db.transaction(fn);

async function duplicate(c: Conn, d: Doc, actorUserId: string | null) {
  const [copy] = await c.insert(signDocuments).values({
    title: `${d.title} (copy)`.slice(0, 200), originalKey: d.originalKey, originalHash: d.originalHash, originalName: d.originalName, preparedKey: d.preparedKey, preparedHash: d.preparedHash,
    pageCount: d.pageCount, sequential: d.sequential, message: d.message, expirationDays: d.expirationDays, customerId: d.customerId, createdById: actorUserId,
  }).returning();
  await copyRecipientsAndFields(c, d.id, copy!.id, (r) => ({ name: r.name, email: r.email }));
  return copy!;
}

/** One copy routine for duplicates and templates (A-SGN-21). */
async function copyRecipientsAndFields(c: Conn, fromId: string, toId: string, who: (r: { name: string; email: string }, newId: string) => { name: string; email: string }) {
  const recipients = await c.select().from(signRecipients).where(eq(signRecipients.documentId, fromId));
  const mapping = new Map<string, string>();
  for (const r of recipients) {
    const rid = newId();
    mapping.set(r.id, rid);
    await c.insert(signRecipients).values({ id: rid, documentId: toId, ...who(r, rid), role: r.role, signingOrder: r.signingOrder, requireCode: r.requireCode });
  }
  const fields = await c.select().from(signFields).where(eq(signFields.documentId, fromId));
  for (const f of fields) {
    const fid = newId();
    const rid = mapping.get(f.recipientId)!;
    await c.insert(signFields).values({ id: fid, documentId: toId, recipientId: rid, data: { ...(f.data as FieldData), id: fid, recipientId: rid } });
  }
}

/** Plan §2: a signed agreement shows on its customer's timeline and customer link. */
async function linkCustomer(c: Conn, d: Doc) {
  if (d.customerId) return d.customerId;
  const clients = await c.select().from(signRecipients).where(and(eq(signRecipients.documentId, d.id), eq(signRecipients.role, 'Client')));
  for (const r of clients) {
    const m = await matchCustomer(c as Db, { email: r.email, name: r.name });
    if (m.status === 'matched') {
      await c.update(signDocuments).set({ customerId: m.customerId }).where(eq(signDocuments.id, d.id));
      return m.customerId;
    }
  }
  return null;
}

export function signRoutes(db: Db) {
  const r = Router();
  r.use(protect);
  const read = requireModule('sign', 'view');
  const edit = requireModule('sign', 'edit');

  // SGN-053
  // @mcp sign_dashboard
  r.get('/dashboard', read, async (_req, res) => {
    const docs = await db.select().from(signDocuments).where(isNull(signDocuments.deletedAt)).orderBy(desc(signDocuments.updatedAt));
    const counts = { total: docs.length, awaiting: 0, completed: 0, drafts: 0 };
    for (const d of docs) {
      const s = shownStatus(d);
      if (isActive(s)) counts.awaiting++;
      if (s === 'Completed') counts.completed++;
      if (s === 'Draft') counts.drafts++;
    }
    res.json({ ...counts, recentDocuments: await documentViews(db, docs.slice(0, 8)), activity: await auditList(db, undefined, 12) });
  });

  // ---------- Upload (SGN-005, SGN-006) ----------

  r.post('/uploads', edit, async (req, res) => {
    const input = parseBody(z.object({ name: z.string().min(1).max(255), size: z.number().int().min(1).max(MAX_UPLOAD), contentType: z.string().max(200) }), req);
    if (!/\.(pdf|docx)$/i.test(input.name)) throw badRequest('Upload a PDF or DOCX file.');
    const key = `sign/uploads/${newId()}`;
    const [up] = await db.insert(signUploads).values({ storageKey: key, ownerId: currentPrincipal(req).userId, name: input.name, size: input.size, contentType: input.contentType }).returning();
    const storage = getStorage();
    if (storage.kind === 'blob') {
      // The browser sends the file straight to private storage (Vercel requests stop at about 4.5 MB).
      const { generateClientTokenFromReadWriteToken } = await import('@vercel/blob/client');
      const clientToken = await generateClientTokenFromReadWriteToken({
        token: env().BLOB_READ_WRITE_TOKEN!, pathname: key, maximumSizeInBytes: MAX_UPLOAD, allowedContentTypes: UPLOAD_TYPES,
        validUntil: Date.now() + 15 * 60 * 1000, addRandomSuffix: false, allowOverwrite: false,
      });
      res.json({ uploadId: up!.id, mode: 'blob', pathname: key, clientToken });
    } else {
      res.json({ uploadId: up!.id, mode: 'server', url: `/api/sign/uploads/${up!.id}/content` });
    }
  });

  /** Local and test storage only: the file comes through the server. */
  r.put('/uploads/:id/content', edit, raw({ type: '*/*', limit: MAX_UPLOAD + 1 }), async (req, res) => {
    if (getStorage().kind !== 'local') throw notFound();
    const [up] = await db.select().from(signUploads).where(and(eq(signUploads.id, String(req.params.id)), eq(signUploads.ownerId, currentPrincipal(req).userId), eq(signUploads.consumed, false)));
    if (!up) throw badRequest('Upload session not found or already used.');
    await getStorage().put(up.storageKey, req.body as Buffer, up.contentType || 'application/octet-stream');
    res.json({ ok: true });
  });

  r.post('/documents', edit, async (req, res) => {
    const input = parseBody(z.object({ uploadId: z.string().uuid(), title: z.string().trim().min(1).max(200) }), req);
    const p = currentPrincipal(req);
    const [up] = await db.select().from(signUploads).where(and(eq(signUploads.id, input.uploadId), eq(signUploads.ownerId, p.userId), eq(signUploads.consumed, false), gt(signUploads.createdAt, new Date(Date.now() - 3600_000))));
    if (!up) throw badRequest('Upload session not found or already used.');
    const bytes = await fileBytes(up.storageKey, MAX_UPLOAD);
    if (bytes.length !== up.size) throw badRequest('Uploaded size does not match the selected file.');
    // File work happens before the transaction (A-SGN-09).
    const prepared = await prepareFile(bytes, up.name);
    const docx = up.name.toLowerCase().endsWith('.docx');
    const originalKey = await storeFile(bytes, docx ? 'docx' : 'pdf');
    const preparedKey = await storeFile(prepared.bytes);
    const view = await tx(db, async (c) => {
      const [claimed] = await c.update(signUploads).set({ consumed: true }).where(and(eq(signUploads.id, up.id), eq(signUploads.consumed, false))).returning();
      if (!claimed) throw badRequest('Upload session not found or already used.');
      const s = await settings(c);
      const [d] = await c.insert(signDocuments).values({
        title: input.title, originalKey, originalHash: hash(bytes), originalName: up.name, preparedKey, preparedHash: hash(prepared.bytes),
        pageCount: prepared.pageCount, expirationDays: s.expirationDays, createdById: p.userId,
      }).returning();
      await audit(c, d!, 'Document uploaded', p.email, req);
      return documentView(c, d!);
    });
    // A-SGN-14: the raw upload is not needed once copied.
    await getStorage().delete(up.storageKey).catch(() => undefined);
    res.status(201).json(view);
  });

  // @mcp sign_list_documents
  r.get('/documents', read, async (_req, res) => {
    const docs = await db.select().from(signDocuments).where(isNull(signDocuments.deletedAt)).orderBy(desc(signDocuments.updatedAt));
    res.json(await documentViews(db, docs));
  });

  // @mcp sign_get_document
  r.get('/documents/:id', read, async (req, res) => {
    res.json(await documentView(db, await loadDocument(db, String(req.params.id))));
  });

  // ---------- Save draft (SGN-014) ----------

  const recipientInput = z.object({
    id: z.string().regex(UUID, 'Invalid recipient identifier.'), name: z.string().max(150), email: z.string().max(254), role: z.enum(ROLES),
    order: z.number().int().min(1).max(20), requireCode: z.boolean().optional(),
  });
  const fieldInput = z.object({
    id: z.string().regex(UUID), recipientId: z.string(), type: z.enum(FIELD_TYPES), page: z.number().int().min(1),
    x: z.number().min(0).max(1), y: z.number().min(0).max(1), width: z.number().max(1), height: z.number().max(1), required: z.boolean(), label: z.string().max(120).optional(),
  });

  r.put('/documents/:id', edit, async (req, res) => {
    const input = parseBody(z.object({
      title: z.string().trim().min(1).max(200), sequential: z.boolean(), message: z.string().max(5000), expirationDays: z.number().int().min(1).max(365).nullable().optional(),
      recipients: z.array(recipientInput).max(20), fields: z.array(fieldInput).max(500),
    }), req);
    const view = await tx(db, async (c) => {
      const d = await loadDocument(c, String(req.params.id), true);
      if (d.status !== 'Draft') throw conflict('Only drafts can be edited.');
      if (new Set(input.recipients.map((x) => x.id)).size !== input.recipients.length || new Set(input.fields.map((f) => f.id)).size !== input.fields.length) throw badRequest('Duplicate field or recipient identifiers.');
      const emails = input.recipients.map((x) => x.email.trim().toLowerCase() || PLACEHOLDER(x.id));
      if (new Set(emails).size !== input.recipients.length) throw badRequest('Each recipient must have a different email.');
      const ids = new Set(input.recipients.map((x) => x.id));
      for (const f of input.fields) {
        if (!ids.has(f.recipientId) || f.page > d.pageCount || f.x + f.width > 1.001 || f.y + f.height > 1.001 || f.width <= 0 || f.height <= 0) throw badRequest('A field has invalid placement or recipient.');
      }
      await c.delete(signFields).where(eq(signFields.documentId, d.id));
      await c.delete(signRecipients).where(eq(signRecipients.documentId, d.id));
      for (const [i, x] of input.recipients.entries()) {
        await c.insert(signRecipients).values({ id: x.id, documentId: d.id, name: x.name.trim(), email: emails[i]!, role: x.role, signingOrder: x.order, requireCode: !!x.requireCode });
      }
      for (const f of input.fields) await c.insert(signFields).values({ id: f.id, documentId: d.id, recipientId: f.recipientId, data: f });
      const [updated] = await c.update(signDocuments).set({
        title: input.title, sequential: input.sequential, message: input.message, expirationDays: input.expirationDays || d.expirationDays, version: d.version + 1, updatedAt: new Date(),
      }).where(eq(signDocuments.id, d.id)).returning();
      await audit(c, updated!, 'Draft saved', staffName(req), req);
      return documentView(c, updated!);
    });
    res.json(view);
  });

  /** SGN-041 with A-SGN-07/08: drafts only, kept as a tombstone so the audit event survives. */
  r.delete('/documents/:id', edit, async (req, res) => {
    await tx(db, async (c) => {
      const d = await loadDocument(c, String(req.params.id), true);
      if (d.status !== 'Draft') throw conflict('Only drafts can be deleted.');
      await audit(c, d, 'Draft deleted', staffName(req), req);
      await c.update(signDocuments).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(signDocuments.id, d.id));
    });
    res.status(204).end();
  });

  // @mcp sign_document_history
  r.get('/documents/:id/audit', read, async (req, res) => {
    const d = await loadDocument(db, String(req.params.id));
    res.json(await auditList(db, d.id));
  });

  // SGN-033
  r.get('/documents/:id/pdf', read, async (req, res) => {
    const d = await loadDocument(db, String(req.params.id));
    const original = req.query.version === 'original';
    const key = original ? d.originalKey : d.finalKey ?? d.preparedKey;
    const bytes = await fileBytes(key);
    const expected = original ? d.originalHash : d.finalHash ?? d.preparedHash;
    if (hash(bytes) !== expected) throw new HttpError(409, 'Document integrity verification failed.');
    const docx = key.endsWith('.docx');
    res.setHeader('Content-Type', docx ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/pdf');
    res.setHeader('Content-Disposition', `${docx ? 'attachment' : 'inline'}; filename="agreement.${docx ? 'docx' : 'pdf'}"`);
    res.send(bytes);
  });

  r.get('/documents/:id/certificate', read, async (req, res) => {
    const d = await loadDocument(db, String(req.params.id));
    if (!d.certificateKey) throw notFound('Completion certificate not available.');
    const bytes = await fileBytes(d.certificateKey);
    if (d.certificateHash && hash(bytes) !== d.certificateHash) throw new HttpError(409, 'Certificate integrity verification failed.');
    res.type('pdf').setHeader('Content-Disposition', 'attachment; filename="completion-certificate.pdf"');
    res.send(bytes);
  });

  // ---------- Actions: send, remind, link, void, duplicate, verify ----------

  r.post('/documents/:id/actions', edit, async (req, res) => {
    const input = parseBody(z.object({ action: z.enum(['send', 'remind', 'link', 'void', 'duplicate', 'verify']), recipientId: z.string().optional() }), req);
    const p = currentPrincipal(req);
    const result = await tx(db, async (c) => {
      let d = await loadDocument(c, String(req.params.id), true);
      const recipients = await c.select().from(signRecipients).where(eq(signRecipients.documentId, d.id)).orderBy(asc(signRecipients.signingOrder), asc(signRecipients.id));
      if (input.action === 'duplicate') {
        const copy = await duplicate(c, d, p.userId);
        await audit(c, copy, 'Document duplicated', p.email, req);
        return { message: 'New draft created.', documentId: copy.id };
      }
      if (input.action === 'verify') {
        const actual = hash(await fileBytes(d.finalKey ?? d.preparedKey));
        if ((d.finalHash ?? d.preparedHash) !== actual) throw new HttpError(409, 'Integrity verification failed.');
        if (d.certificateKey && d.certificateHash && hash(await fileBytes(d.certificateKey)) !== d.certificateHash) throw new HttpError(409, 'Integrity verification failed.');
        if (!(await verifyChain(c, d.id))) throw new HttpError(409, 'Audit history integrity verification failed.');
        return { message: 'Stored PDF and audit event hash chain both pass integrity verification.' };
      }
      if (input.action === 'send') {
        if (d.status !== 'Draft') throw conflict('Document has already been sent.');
        const s = await settings(c);
        if (!EMAIL.test(s.senderEmail)) throw badRequest('Set a verified Resend sender address in Settings first.');
        if (!sealingConfigured()) throw badRequest('Sign needs DATA_ENCRYPTION_KEY set up before it can queue invitations.', 'not_configured');
        const fields = await c.select().from(signFields).where(eq(signFields.documentId, d.id));
        if (!recipients.length || recipients.some((x) => !x.name || x.email.endsWith('@invalid.local') || !EMAIL.test(x.email))) throw badRequest('Add a name and valid email for every recipient.');
        if (recipients.some((x) => !fields.some((f) => f.recipientId === x.id && (f.data as FieldData).required && ['signature', 'initials'].includes((f.data as FieldData).type)))) {
          throw badRequest('Each recipient needs a required signature or initials field.');
        }
        if (hash(await fileBytes(d.preparedKey)) !== d.preparedHash) throw new HttpError(409, 'Document integrity verification failed.');
        [d] = (await c.update(signDocuments).set({
          status: 'Sent', sentAt: new Date(), expiresAt: new Date(Date.now() + d.expirationDays * 86_400_000), updatedAt: new Date(),
        }).where(eq(signDocuments.id, d.id)).returning()) as [Doc];
        for (const x of recipients) {
          await c.insert(signContacts).values({ name: x.name, email: x.email, role: x.role }).onConflictDoNothing();
          if (!d.sequential || x.signingOrder === recipients[0]!.signingOrder) await issueLink(c, d, x, { actor: p.email, req });
        }
        await audit(c, d, 'Sent', p.email, req, 'Signing invitations queued for durable delivery.');
        const customerId = await linkCustomer(c, d);
        if (customerId) await addTimeline(c as Db, { customerId, kind: 'document', title: `Sent for signature: ${d.title}`, module: 'sign', sourceRef: `sign:${d.id}:sent`, actorUserId: p.userId });
        return { message: emailSender() ? 'Agreement sent. Invitations are queued for delivery.' : 'Agreement sent. Email is switched off in ProTech OS for now, so invitations are queued; use "New link" to share a link yourself.' };
      }
      if (!isActive(d.status)) throw conflict('This document is no longer awaiting signatures.');
      if (d.expiresAt && d.expiresAt.getTime() <= Date.now()) throw new HttpError(410, 'This document has expired.');
      if (input.action === 'void') {
        await c.update(signDocuments).set({ status: 'Voided', updatedAt: new Date() }).where(eq(signDocuments.id, d.id));
        await c.update(signRecipients).set({ tokenHash: null, codeHash: null }).where(eq(signRecipients.documentId, d.id));
        await cancelQueued(c, d.id, ['invitation', 'verification']);
        await audit(c, d, 'Voided', p.email, req);
        await notifyAll(c, d, 'voided', 'This agreement has been voided. Signing links are no longer active.');
        return { message: 'Document voided and signing access revoked.' };
      }
      let pending = recipients.filter((x) => x.status !== 'Signed');
      if (d.sequential) pending = pending.filter((x) => x.signingOrder === pending[0]?.signingOrder);
      if (input.recipientId) pending = pending.filter((x) => x.id === input.recipientId);
      if (!pending.length) throw badRequest('No eligible recipient selected.');
      if (input.action === 'link') {
        return { message: 'New private signing link created. Previous link is revoked.', url: await issueLink(c, d, pending[0]!, { sendEmail: false, actor: p.email, req }) };
      }
      if (d.lastReminderAt && Date.now() - d.lastReminderAt.getTime() < 60_000) throw new HttpError(429, 'Wait a minute before sending another reminder.');
      for (const x of pending) await issueLink(c, d, x, { actor: p.email, req });
      await c.update(signDocuments).set({ lastReminderAt: new Date() }).where(eq(signDocuments.id, d.id));
      await audit(c, d, 'Reminder queued', p.email, req);
      return { message: 'Reminder queued. Previous signing links have been replaced.' };
    });
    res.json(result);
  });

  // ---------- Contacts (SGN-045) ----------

  r.get('/contacts', read, async (_req, res) => {
    res.json(await db.select().from(signContacts).orderBy(asc(signContacts.name)));
  });
  r.post('/contacts', edit, async (req, res) => {
    const v = parseBody(z.object({ id: z.string().uuid().optional(), name: z.string().trim().min(1).max(150), email: z.string().trim().toLowerCase().email(), role: z.enum(ROLES), company: z.string().max(150).optional() }), req);
    if (v.id) {
      const [row] = await db.update(signContacts).set({ name: v.name, email: v.email, role: v.role, company: v.company ?? '' }).where(eq(signContacts.id, v.id)).returning();
      if (!row) throw notFound('Contact not found.');
      res.json(row);
      return;
    }
    const [row] = await db.insert(signContacts).values({ name: v.name, email: v.email, role: v.role, company: v.company ?? '' })
      .onConflictDoUpdate({ target: signContacts.email, set: { name: v.name, role: v.role, company: v.company ?? '' } }).returning();
    res.json(row);
  });
  r.delete('/contacts/:id', edit, async (req, res) => {
    await db.delete(signContacts).where(eq(signContacts.id, uuidParam(req.params.id)));
    res.status(204).end();
  });

  // ---------- Templates (SGN-043, SGN-044) ----------

  const templateView = (t: typeof signTemplates.$inferSelect) => {
    const data = t.data as { recipients: unknown[]; fields: unknown[] };
    return { id: t.id, name: t.name, category: t.category, createdAt: t.createdAt.toISOString(), roleCount: data.recipients.length, fieldCount: data.fields.length };
  };
  // @mcp sign_list_templates
  r.get('/templates', read, async (_req, res) => {
    res.json((await db.select().from(signTemplates).orderBy(desc(signTemplates.createdAt))).map(templateView));
  });
  r.post('/templates', edit, async (req, res) => {
    const input = parseBody(z.object({ documentId: z.string().uuid(), name: z.string().trim().min(1).max(200), category: z.string().max(100) }), req);
    const t = await tx(db, async (c) => {
      const d = await loadDocument(c, input.documentId, true);
      const view = await documentView(c, d);
      if (!view.fields.length) throw badRequest('Prepare fields before saving a template.');
      const data = {
        originalKey: d.originalKey, preparedKey: d.preparedKey, originalHash: d.originalHash, preparedHash: d.preparedHash, originalName: d.originalName, pageCount: d.pageCount,
        sequential: d.sequential, message: d.message, expirationDays: d.expirationDays,
        recipients: view.recipients.map((x) => ({ id: x.id, role: x.role, order: x.order, requireCode: x.requireCode })), fields: view.fields,
      };
      const [row] = await c.insert(signTemplates).values({ name: input.name, category: input.category, data }).returning();
      return row!;
    });
    res.status(201).json(templateView(t));
  });
  r.post('/templates/:id/use', edit, async (req, res) => {
    const view = await tx(db, async (c) => {
      const [t] = await c.select().from(signTemplates).where(eq(signTemplates.id, uuidParam(req.params.id)));
      if (!t) throw notFound('Template not found.');
      const data = t.data as { originalKey: string; preparedKey: string; originalHash: string; preparedHash: string; originalName?: string; pageCount: number; sequential: boolean; message: string; expirationDays: number; recipients: Array<{ id: string; role: string; order: number; requireCode: boolean }>; fields: Array<FieldData & { id: string; recipientId: string }> };
      const [d] = await c.insert(signDocuments).values({
        title: t.name, originalKey: data.originalKey, preparedKey: data.preparedKey, originalHash: data.originalHash, preparedHash: data.preparedHash, originalName: data.originalName ?? null,
        pageCount: data.pageCount, sequential: data.sequential, message: data.message, expirationDays: data.expirationDays, createdById: currentPrincipal(req).userId,
      }).returning();
      const mapping = new Map<string, string>();
      for (const x of data.recipients) {
        const rid = newId();
        mapping.set(x.id, rid);
        await c.insert(signRecipients).values({ id: rid, documentId: d!.id, name: '', email: PLACEHOLDER(rid), role: x.role, signingOrder: x.order, requireCode: x.requireCode });
      }
      for (const f of data.fields) {
        const fid = newId();
        const rid = mapping.get(f.recipientId)!;
        await c.insert(signFields).values({ id: fid, documentId: d!.id, recipientId: rid, data: { ...f, id: fid, recipientId: rid } });
      }
      await audit(c, d!, 'Draft created from template', staffName(req), req, t.name);
      return documentView(c, d!);
    });
    res.status(201).json(view);
  });
  r.delete('/templates/:id', edit, async (req, res) => {
    await db.delete(signTemplates).where(eq(signTemplates.id, uuidParam(req.params.id)));
    res.status(204).end();
  });

  // ---------- Settings (SGN-046, SGN-047) ----------

  const settingsView = async () => {
    const s = await settings(db);
    return { ...s, adminEmail: env().SIGN_NOTIFY_EMAIL ?? '', emailReady: !!s.senderEmail, emailSwitchedOn: !!emailSender(), storageReady: true, encryptionReady: sealingConfigured() };
  };
  r.get('/settings', read, async (_req, res) => {
    res.json(await settingsView());
  });
  r.put('/settings', edit, async (req, res) => {
    const input = parseBody(z.object({
      businessName: z.string().trim().min(1).max(150), senderName: z.string().trim().min(1).max(150), senderEmail: z.string().trim().max(254),
      reminderDays: z.number().int().min(0).max(30), expirationDays: z.number().int().min(1).max(365), logoUrl: z.string().max(2000).optional().default(''), brandColor: z.string().max(7).optional().default(''),
    }), req);
    if (!input.senderEmail) {
      const [busy] = await db.select({ id: signDocuments.id }).from(signDocuments).where(and(inArray(signDocuments.status, [...ACTIVE_STATUSES]), isNull(signDocuments.deletedAt))).limit(1);
      if (busy) throw badRequest('Keep a sender email configured while agreements are awaiting signatures.');
    }
    if (input.senderEmail && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(input.senderEmail)) throw badRequest('Enter a valid sender email.');
    if (input.logoUrl && !/^https:\/\/[^\s]+$/.test(input.logoUrl)) throw badRequest('Logo URL must be HTTPS.');
    if (input.brandColor && !/^#[a-f0-9]{6}$/i.test(input.brandColor)) throw badRequest('Brand color must be a six-digit hex color.');
    await db.insert(signSettings).values({ id: 1, data: input }).onConflictDoUpdate({ target: signSettings.id, set: { data: input } });
    res.json(await settingsView());
  });

  // SGN-051 with A-SGN-13: filtered on the server.
  // @mcp sign_email_events
  r.get('/email-events', read, async (req, res) => {
    const documentId = req.query.documentId ? uuidParam(req.query.documentId, 'documentId') : undefined;
    const rows = await db.select({
      id: signEmailJobs.id, documentId: signEmailJobs.documentId, kind: signEmailJobs.kind, recipient: signEmailJobs.recipient, status: signEmailJobs.status,
      attempts: signEmailJobs.attempts, lastError: signEmailJobs.lastError, createdAt: signEmailJobs.createdAt, updatedAt: signEmailJobs.updatedAt,
    }).from(signEmailJobs).where(documentId ? eq(signEmailJobs.documentId, documentId) : undefined).orderBy(desc(signEmailJobs.createdAt)).limit(documentId ? 20 : 200);
    res.json(rows);
  });

  // SGN-052 (ported as it is; A-SGN-06 was not picked).
  r.get('/export', read, async (_req, res) => {
    // archiver 8 (the version Sign uses) exports ZipArchive and ships no types.
    // @ts-expect-error no type declarations for archiver 8
    const { ZipArchive } = (await import('archiver')) as { ZipArchive: new (o: object) => import('node:stream').Transform & { append(data: Buffer | string, o: { name: string }): void; finalize(): Promise<void> } };
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="protech-sign-backup.zip"');
    const archive = new ZipArchive({ zlib: { level: 5 } });
    archive.on('error', () => res.destroy());
    archive.pipe(res);
    const docs = await db.select().from(signDocuments).where(isNull(signDocuments.deletedAt)).orderBy(asc(signDocuments.createdAt));
    for (const d of docs) {
      archive.append(await fileBytes(d.originalKey), { name: `${d.id}/original.${d.originalKey.endsWith('.docx') ? 'docx' : 'pdf'}` });
      archive.append(await fileBytes(d.preparedKey), { name: `${d.id}/prepared.pdf` });
      if (d.finalKey) archive.append(await fileBytes(d.finalKey), { name: `${d.id}/signed.pdf` });
      if (d.certificateKey) archive.append(await fileBytes(d.certificateKey), { name: `${d.id}/certificate.pdf` });
      archive.append(JSON.stringify(await documentView(db, d), null, 2), { name: `${d.id}/metadata.json` });
      // The raw rows, hashes, IP and browser included, as the Replit backup kept them for evidence.
      archive.append(JSON.stringify(await db.select().from(signAudit).where(eq(signAudit.documentId, d.id)).orderBy(asc(signAudit.sequence)), null, 2), { name: `${d.id}/audit.json` });
    }
    archive.append(JSON.stringify(await db.select().from(signContacts), null, 2), { name: 'contacts.json' });
    archive.append(JSON.stringify(await db.select().from(signTemplates), null, 2), { name: 'templates.json' });
    archive.append(JSON.stringify(await db.select({ id: signEmailJobs.id, documentId: signEmailJobs.documentId, kind: signEmailJobs.kind, recipient: signEmailJobs.recipient, status: signEmailJobs.status, attempts: signEmailJobs.attempts, providerId: signEmailJobs.providerId, lastError: signEmailJobs.lastError, createdAt: signEmailJobs.createdAt, updatedAt: signEmailJobs.updatedAt }).from(signEmailJobs), null, 2), { name: 'email-events.json' });
    archive.append(JSON.stringify(await db.select().from(signEmailAttempts), null, 2), { name: 'email-attempts.json' });
    await archive.finalize();
  });

  return r;
}

// ---------- Public signing (SGN-017..027) ----------

async function session(c: Conn, raw: string, lock = false) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(raw)) throw new HttpError(404, 'Signing link not found.');
  const [lookup] = await c.select({ documentId: signRecipients.documentId }).from(signRecipients).where(eq(signRecipients.tokenHash, hash(raw)));
  if (!lookup) throw new HttpError(404, 'Signing link not found or replaced.');
  const d = await loadDocument(c, lookup.documentId, lock);
  const [rec] = await c.select().from(signRecipients).where(and(eq(signRecipients.tokenHash, hash(raw)), eq(signRecipients.documentId, d.id)));
  if (!rec) throw new HttpError(410, 'This link was replaced. Use the latest invitation.');
  await assertActive(c, d, rec);
  return { d, rec };
}

async function documentIdForToken(c: Conn, raw: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(raw)) return null;
  const [r] = await c.select({ documentId: signRecipients.documentId }).from(signRecipients).where(eq(signRecipients.tokenHash, hash(raw)));
  return r?.documentId ?? null;
}

/** The consent sentence the signer sees is exactly the one recorded (A-SGN-01). */
export const CONSENT_TEXT = 'I agree to sign this document electronically, and I understand my electronic signature is legally binding, the same as a handwritten one.';

export function publicSignRoutes(db: Db) {
  const r = Router();
  r.use(protect);
  // SGN-054: per address, 120 signing requests a minute.
  r.use(async (req, _res, next) => {
    try {
      await rateLimit(db, `sign:${req.ip ?? 'unknown'}`, 120, 60_000);
      next();
    } catch (err) {
      next(err);
    }
  });

  r.get('/:token', async (req, res) => {
    const token = String(req.params.token);
    const result = await tx(db, async (c) => {
      const { d, rec } = await session(c, token, true);
      if (!rec.viewedAt && rec.status !== 'Signed') {
        await c.update(signRecipients).set({ viewedAt: new Date(), status: 'Viewed' }).where(eq(signRecipients.id, rec.id));
        await c.update(signDocuments).set({ status: sql`case when ${signDocuments.status} = 'Sent' then 'Viewed' else ${signDocuments.status} end`, updatedAt: new Date() }).where(eq(signDocuments.id, d.id));
        await audit(c, d, 'Viewed', rec.email, req);
      }
      const fields = await c.select().from(signFields).where(and(eq(signFields.documentId, d.id), eq(signFields.recipientId, rec.id)));
      const s = await settings(c);
      const [fresh] = await c.select({ status: signDocuments.status }).from(signDocuments).where(eq(signDocuments.id, d.id));
      return {
        title: d.title, recipient: recipientView(rec), fields: fields.map((f) => ({ ...(f.data as FieldData), id: f.id, recipientId: rec.id })),
        pdfUrl: `/api/public/sign/${token}/pdf`, status: fresh?.status ?? d.status, businessName: s.businessName, pageCount: d.pageCount, requiresCode: rec.requireCode,
        message: d.message, consentText: CONSENT_TEXT,
      };
    });
    res.json(result);
  });

  r.get('/:token/pdf', async (req, res) => {
    const { d } = await session(db, String(req.params.token));
    const bytes = await fileBytes(d.finalKey ?? d.preparedKey);
    if (hash(bytes) !== (d.finalHash ?? d.preparedHash)) throw new HttpError(409, 'Document integrity check failed.');
    res.type('pdf').send(bytes);
  });

  // SGN-023
  r.post('/:token/verification', async (req, res) => {
    await tx(db, async (c) => {
      const { d, rec } = await session(c, String(req.params.token), true);
      if (!rec.requireCode || rec.status === 'Signed') throw badRequest('Verification is not required.');
      if (rec.codeExpires && rec.codeExpires.getTime() > Date.now() + 9 * 60_000) throw new HttpError(429, 'Wait a minute before requesting another code.');
      if (!sealingConfigured()) throw badRequest('Codes can’t be sent yet. Please contact ProTech.', 'not_configured');
      const code = String(randomInt(100000, 1000000));
      await c.update(signRecipients).set({ codeHash: hash(`${rec.id}:${code}`), codeExpires: new Date(Date.now() + 10 * 60_000), codeAttempts: 0 }).where(eq(signRecipients.id, rec.id));
      await queueEmail(c, d, rec.email, 'verification', 'Your ProTech Sign verification code', `Your verification code is ${code}. It expires in 10 minutes. Do not share this code.`);
      await audit(c, d, 'Verification code issued', rec.email, req);
    });
    res.json({ message: 'A verification code has been queued for your email.' });
  });

  // SGN-025
  r.post('/:token', async (req, res) => {
    const input = parseBody(z.object({
      consent: z.boolean(), code: z.string().max(12).optional(), values: z.record(z.string(), z.string().max(400_000)),
      methods: z.record(z.string(), z.enum(['drawn', 'typed'])).optional(),
    }), req);
    // Verification failures must commit their attempt counter, not roll it back.
    const result = await tx(db, async (c) => {
      const { d, rec } = await session(c, String(req.params.token), true);
      if (rec.status === 'Signed') return { message: 'Your signature is already recorded.', completed: d.status === 'Completed' };
      if (!input.consent) throw badRequest('You must affirmatively consent to electronic signing.');
      if (rec.requireCode) {
        if (!rec.codeHash || !rec.codeExpires || rec.codeExpires.getTime() < Date.now() || rec.codeAttempts >= 5) return { error: 'Request a new verification code.' };
        if (hash(`${rec.id}:${input.code ?? ''}`) !== rec.codeHash) {
          await c.update(signRecipients).set({ codeAttempts: rec.codeAttempts + 1 }).where(eq(signRecipients.id, rec.id));
          return { error: 'Verification code is incorrect.' };
        }
      }
      const fields = await c.select().from(signFields).where(and(eq(signFields.documentId, d.id), eq(signFields.recipientId, rec.id)));
      const ids = new Set(fields.map((f) => f.id));
      if (Object.keys(input.values).some((k) => !ids.has(k))) throw new HttpError(403, 'You may only sign fields assigned to you.');
      const signedAt = new Date().toISOString();
      for (const f of fields) {
        const data = f.data as FieldData;
        let value = input.values[f.id] ?? '';
        let valueHash: string | null = null;
        if (data.type === 'date') value = signedAt.slice(0, 10);
        if (data.type === 'name') value = rec.name;
        if (data.required && (!value.trim() || (data.type === 'checkbox' && value !== 'true'))) throw badRequest('Complete every required field before finishing.');
        if (data.type === 'checkbox' && value && !['true', 'false'].includes(value)) throw badRequest('Invalid checkbox value.');
        if ((data.type === 'signature' || data.type === 'initials') && value) {
          const stored = await signatureFile(value);
          value = stored.key;
          valueHash = stored.hash;
        } else if (value.length > 2000) throw badRequest('Text field is too long.');
        await c.update(signFields).set({ value, valueHash, valueMethod: valueHash ? input.methods?.[f.id] ?? null : null }).where(eq(signFields.id, f.id));
      }
      await audit(c, d, 'Electronic signature consent', rec.email, req, CONSENT_TEXT);
      await c.update(signRecipients).set({ status: 'Signed', signedAt: new Date(signedAt), codeHash: null }).where(eq(signRecipients.id, rec.id));
      const methods = [...new Set(fields.map((f) => input.methods?.[f.id]).filter(Boolean))];
      await audit(c, d, 'Signed', rec.email, req, `Recipient ${rec.id}; attribution: private email link${rec.requireCode ? ' and emailed one-time code' : ''}.${methods.length ? ` Signature ${methods.join(' and ')}.` : ''}`);
      const remaining = await c.select().from(signRecipients).where(and(eq(signRecipients.documentId, d.id), ne(signRecipients.status, 'Signed'))).orderBy(asc(signRecipients.signingOrder));
      if (!remaining.length) {
        const final = await finalizePdf(c, d);
        await audit(c, d, 'Completed', 'System', req, `Final PDF SHA-256: ${final.finalHash}`);
        const cert = await certificate(c, d, final.finalHash, signedAt);
        const [completed] = await c.update(signDocuments).set({
          status: 'Completed', finalKey: final.finalKey, finalHash: final.finalHash, certificateKey: cert.certificateKey, certificateHash: cert.certificateHash, completedAt: new Date(signedAt), updatedAt: new Date(),
        }).where(eq(signDocuments.id, d.id)).returning();
        await cancelQueued(c, d.id, ['invitation', 'verification']);
        await notifyAll(c, completed!, 'completed', 'All recipients have signed. The completed agreement and audit certificate are attached.');
        const customerId = await linkCustomer(c, completed!);
        if (customerId) await addTimeline(c as Db, { customerId, kind: 'signature', title: `Signed: ${d.title}`, module: 'sign', sourceRef: `sign:${d.id}:completed`, occurredAt: new Date(signedAt) });
        if (d.createdById) await notify(c as Db, { userIds: [d.createdById], module: 'sign', kind: 'sign_completed', title: 'Agreement signed by everyone', body: d.title, url: `/sign/documents/${d.id}`, dedupeKey: `sign-completed:${d.id}` });
        return { message: 'The agreement is complete. Your signed copy will be emailed to you.', completed: true };
      }
      await c.update(signDocuments).set({ status: 'Partially Signed', updatedAt: new Date() }).where(eq(signDocuments.id, d.id));
      if (d.sequential) {
        const next = remaining.filter((n) => n.signingOrder === remaining[0]!.signingOrder && !n.tokenHash);
        for (const n of next) await issueLink(c, d, n, { actor: 'System' });
        // A-SGN-19: the reminder clock starts again when the next group is invited.
        if (next.length) await c.update(signDocuments).set({ lastReminderAt: new Date() }).where(eq(signDocuments.id, d.id));
      }
      return { message: 'Your signature is recorded. The agreement is awaiting the remaining recipients.', completed: false };
    });
    if ('error' in result) {
      res.status(400).json(result);
      return;
    }
    if (result.completed) {
      const docId = await documentIdForToken(db, String(req.params.token));
      if (docId) await signDocumentFinished(docId, 'Completed');
    }
    res.json(result);
  });

  // SGN-026
  r.post('/:token/decline', async (req, res) => {
    const input = parseBody(z.object({ reason: z.string().max(1000).optional() }), req);
    const docId = await documentIdForToken(db, String(req.params.token));
    await tx(db, async (c) => {
      const { d, rec } = await session(c, String(req.params.token), true);
      if (rec.status === 'Signed' || d.status === 'Completed') throw conflict('A signed agreement cannot be declined.');
      await c.update(signDocuments).set({ status: 'Declined', updatedAt: new Date() }).where(eq(signDocuments.id, d.id));
      await c.update(signRecipients).set({ tokenHash: null, codeHash: null }).where(eq(signRecipients.documentId, d.id));
      await cancelQueued(c, d.id, ['invitation', 'verification']);
      await audit(c, d, 'Declined', rec.email, req, input.reason ?? '');
      await notifyAll(c, d, 'declined', `${rec.name} declined the agreement.${input.reason ? `\nReason: ${input.reason}` : ''}`);
      if (d.createdById) await notify(c as Db, { userIds: [d.createdById], module: 'sign', kind: 'sign_declined', title: 'Agreement declined', body: `${rec.name} declined ${d.title}.`, url: `/sign/documents/${d.id}`, dedupeKey: `sign-declined:${d.id}` });
    });
    if (docId) await signDocumentFinished(docId, 'Declined');
    res.json({ message: 'The agreement has been declined. The sender will be notified.' });
  });

  return r;
}
