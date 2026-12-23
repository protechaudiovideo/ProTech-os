import { designGate, holdCategory } from '../engineering/design-holds';
// Sign core, ported from protech-sign `lib/sign-core.ts`: the per-document hash-chained audit trail
// (SGN-031), settings defaults, the document view and the link-is-active rules (SGN-018).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { ACTIVE_STATUSES, signAudit, signDocuments, signEmailJobs, signFields, signRecipients, signSettings } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { HttpError } from '../lib/http';
import { portalManaged, requireCurrentPortalDocument } from './portal';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Conn = Db | Tx;
export type Doc = typeof signDocuments.$inferSelect;
export type Recipient = typeof signRecipients.$inferSelect;
export type FieldData = { type: 'signature' | 'initials' | 'date' | 'text' | 'checkbox' | 'name'; page: number; x: number; y: number; width: number; height: number; required: boolean; label?: string };

export const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export const newId = () => randomUUID();
export const newToken = () => randomBytes(32).toString('base64url');
export const isActive = (s: string) => (ACTIVE_STATUSES as readonly string[]).includes(s);
export const PLACEHOLDER = (rid: string) => `unassigned-${rid}@invalid.local`;

/**
 * Appends one event to the document's hash chain. Call while holding the document row lock so the
 * chain stays in order. The event shape is the Replit app's, so migrated chains verify unchanged.
 */
export async function audit(c: Conn, d: Pick<Doc, 'id' | 'title' | 'version'>, action: string, actor: string, req?: Request, detail = '') {
  const [prev] = await c.select({ h: signAudit.eventHash }).from(signAudit).where(eq(signAudit.documentId, d.id)).orderBy(desc(signAudit.sequence)).limit(1);
  const previous = prev?.h ?? '';
  const event = {
    id: newId(), documentId: d.id, action, actor, detail, version: d.version || 1,
    ip: req?.ip ?? '', userAgent: req?.get('user-agent')?.slice(0, 1000) ?? '', createdAt: new Date().toISOString(), previous,
  };
  await c.insert(signAudit).values({
    id: event.id, documentId: d.id, documentTitle: d.title, action, actor, detail, ip: event.ip, userAgent: event.userAgent,
    version: event.version, createdAt: new Date(event.createdAt), previousHash: previous, eventHash: hash(JSON.stringify(event)),
  });
}

/** Re-walks the chain (SGN-032). Returns false at the first broken link. */
export async function verifyChain(c: Conn, documentId: string): Promise<boolean> {
  const events = await c.select().from(signAudit).where(eq(signAudit.documentId, documentId)).orderBy(asc(signAudit.sequence));
  let previous = '';
  for (const e of events) {
    const event = { id: e.id, documentId: e.documentId, action: e.action, actor: e.actor, detail: e.detail, version: e.version, ip: e.ip, userAgent: e.userAgent, createdAt: e.createdAt.toISOString(), previous };
    if (e.previousHash !== previous || hash(JSON.stringify(event)) !== e.eventHash) return false;
    previous = e.eventHash;
  }
  return true;
}

export const defaults = () => ({
  businessName: 'ProTech Audio & Video', senderName: 'ProTech Audio & Video', senderEmail: '', reminderDays: 3, expirationDays: 30, logoUrl: '', brandColor: '#176b5b',
});
export type SignSettings = ReturnType<typeof defaults>;

export async function settings(c: Conn): Promise<SignSettings> {
  const [row] = await c.select().from(signSettings).where(eq(signSettings.id, 1));
  return { ...defaults(), ...(row?.data as Partial<SignSettings> | undefined) };
}

export async function loadDocument(c: Conn, docId: string, lock = false): Promise<Doc> {
  if (!/^[a-f0-9-]{36}$/i.test(docId)) throw new HttpError(404, 'Document not found');
  const q = c.select().from(signDocuments).where(and(eq(signDocuments.id, docId), isNull(signDocuments.deletedAt)));
  const [d] = lock ? await q.for('update') : await q;
  if (!d) throw new HttpError(404, 'Document not found');
  return d;
}

/** A document past its expiry still reads "Sent" in the row until the worker runs; show it as Expired. */
export const shownStatus = (d: Pick<Doc, 'status' | 'expiresAt'>) => (d.expiresAt && d.expiresAt.getTime() <= Date.now() && isActive(d.status) ? 'Expired' : d.status);

export function recipientView(r: Recipient) {
  return { id: r.id, name: r.name, email: r.email.endsWith('@invalid.local') ? '' : r.email, role: r.role, order: r.signingOrder, requireCode: r.requireCode, status: r.status, signedAt: r.signedAt?.toISOString() ?? null };
}

/** Batched lookups for any number of documents (A-SGN-12). */
export async function documentViews(c: Conn, docs: Doc[]) {
  if (!docs.length) return [];
  const ids = docs.map((d) => d.id);
  const [rs, fs, managed] = await Promise.all([
    c.select().from(signRecipients).where(inArray(signRecipients.documentId, ids)).orderBy(asc(signRecipients.signingOrder), asc(signRecipients.id)),
    c.select().from(signFields).where(inArray(signFields.documentId, ids)).orderBy(asc(signFields.id)),
    c.select({ id: signDocuments.id }).from(signDocuments).where(and(inArray(signDocuments.id, ids), portalManaged)),
  ]);
  const portalIds = new Set(managed.map(row => row.id));
  return docs.map((d) => ({
    portalManaged: portalIds.has(d.id),
    id: d.id, title: d.title, status: shownStatus(d), sequential: d.sequential, message: d.message, expirationDays: d.expirationDays,
    createdAt: d.createdAt.toISOString(), updatedAt: d.updatedAt.toISOString(), sentAt: d.sentAt?.toISOString() ?? null, completedAt: d.completedAt?.toISOString() ?? null,
    expiresAt: d.expiresAt?.toISOString() ?? null, pageCount: d.pageCount, customerId: d.customerId,
    pdfUrl: `/api/sign/documents/${d.id}/pdf`, originalUrl: `/api/sign/documents/${d.id}/pdf?version=original`, originalIsDocx: d.originalKey.endsWith('.docx'),
    certificateUrl: d.certificateKey ? `/api/sign/documents/${d.id}/certificate` : null, finalHash: d.finalHash,
    recipients: rs.filter((r) => r.documentId === d.id).map(recipientView),
    fields: fs.filter((f) => f.documentId === d.id).map((f) => ({ ...(f.data as FieldData), id: f.id, recipientId: f.recipientId })),
  }));
}
export const documentView = async (c: Conn, d: Doc) => (await documentViews(c, [d]))[0]!;

export async function auditList(c: Conn, docId?: string, limit = 500) {
  const rows = await c.select().from(signAudit).where(docId ? eq(signAudit.documentId, docId) : undefined).orderBy(desc(signAudit.sequence)).limit(limit);
  return rows.map((r) => ({ id: r.id, documentId: r.documentId, documentTitle: r.documentTitle, action: r.action, actor: r.actor, createdAt: r.createdAt.toISOString(), detail: r.detail }));
}

/** SGN-018: when a signing link stops working; SGN-010: later signers wait their turn. */
export async function assertActive(c: Conn, d: Doc, r: Recipient) {
  if (['Voided', 'Declined', 'Expired', 'Draft'].includes(d.status) || (d.expiresAt && d.expiresAt.getTime() <= Date.now() && d.status !== 'Completed')) {
    throw new HttpError(410, 'This signing link is no longer active.');
  }
  if (d.status !== 'Completed') {
    const { rows } = await c.execute<{ id: string }>(sql`
      select s.quote_id as id from proposals.signature_requests s where s.sign_document_id=${d.id}
      union select l.ref_id from core.client_documents cd join proposals.change_order_links l
        on l.lifecycle_change_order_id=cd.change_order_id where cd.sign_document_id=${d.id} and l.kind='quote'`);
    for (const { id } of rows) {
      if (holdCategory(await designGate(c, id))) throw new HttpError(409, 'Please ask ProTech for an updated document.');
    }
    await requireCurrentPortalDocument(c, d);
  }
  if (d.sequential && r.status !== 'Signed') {
    const [waiting] = await c.select({ n: sql<number>`count(*)::int` }).from(signRecipients).where(and(eq(signRecipients.documentId, d.id), sql`${signRecipients.signingOrder} < ${r.signingOrder}`, sql`${signRecipients.status} <> 'Signed'`));
    if (waiting?.n) throw new HttpError(409, 'Waiting for an earlier recipient to sign.');
  }
}

/** One place for "cancel queued emails" (A-SGN-21). */
export async function cancelQueued(c: Conn, documentId: string, kinds: string[], recipient?: string) {
  await c.update(signEmailJobs).set({ status: 'Cancelled', payload: null, updatedAt: new Date() })
    .where(and(eq(signEmailJobs.documentId, documentId), inArray(signEmailJobs.kind, kinds), eq(signEmailJobs.status, 'Queued'), recipient ? eq(signEmailJobs.recipient, recipient) : undefined));
}

/** Links use the configured app address, not whatever page the sender was on (A-SGN-17). */
export function linkBase(req?: Request) {
  return env().APP_URL ?? (req ? `${req.protocol}://${req.get('x-forwarded-host') ?? req.get('host')}` : '');
}
