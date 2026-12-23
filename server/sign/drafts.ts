// Shared Sign actions. Call inside a transaction with the source locked for agent retries.
import { eq } from 'drizzle-orm';
import { signDocuments, signRecipients, signFields, type signTemplates } from '@shared/schema';
import { HttpError } from '../lib/http';
import { newId, hash, PLACEHOLDER, verifyChain, type Conn, type Doc, type FieldData } from './core';
import { fileBytes } from './files';
import { requireIndependentFile } from './portal';

export async function verifyIntegrity(c: Conn, d: Doc) {
  const actual = hash(await fileBytes(d.finalKey ?? d.preparedKey));
  if ((d.finalHash ?? d.preparedHash) !== actual) throw new HttpError(409, 'Integrity verification failed.');
  if (d.certificateKey && d.certificateHash && hash(await fileBytes(d.certificateKey)) !== d.certificateHash) throw new HttpError(409, 'Integrity verification failed.');
  if (!(await verifyChain(c, d.id))) throw new HttpError(409, 'Audit history integrity verification failed.');
}

export async function duplicate(c: Conn, d: Doc, actorUserId: string, id: string = newId()) {
  await requireIndependentFile(c, d.preparedKey);
  const [copy] = await c.insert(signDocuments).values({
    id, title: `${d.title} (copy)`.slice(0, 200), originalKey: d.originalKey, originalHash: d.originalHash, originalName: d.originalName, preparedKey: d.preparedKey, preparedHash: d.preparedHash,
    pageCount: d.pageCount, sequential: d.sequential, message: d.message, expirationDays: d.expirationDays, customerId: d.customerId, createdById: actorUserId,
  }).returning();
  await copyRecipientsAndFields(c, d.id, copy!.id, (r) => ({ name: r.name, email: r.email }));
  return copy!;
}

/** One copy routine for duplicates and templates (A-SGN-21). */
async function copyRecipientsAndFields(c: Conn, fromId: string, toId: string, who: (r: { name: string; email: string }, newId: string) => { name: string; email: string }) {
  const recipients = await c.select({ id: signRecipients.id, name: signRecipients.name, email: signRecipients.email, role: signRecipients.role, signingOrder: signRecipients.signingOrder, requireCode: signRecipients.requireCode }).from(signRecipients).where(eq(signRecipients.documentId, fromId));
  const mapping = new Map<string, string>();
  for (const r of recipients) {
    const rid = newId();
    mapping.set(r.id, rid);
    await c.insert(signRecipients).values({ id: rid, documentId: toId, ...who(r, rid), role: r.role, signingOrder: r.signingOrder, requireCode: r.requireCode });
  }
  const fields = await c.select({ recipientId: signFields.recipientId, data: signFields.data }).from(signFields).where(eq(signFields.documentId, fromId));
  for (const f of fields) {
    const fid = newId();
    const rid = mapping.get(f.recipientId)!;
    await c.insert(signFields).values({ id: fid, documentId: toId, recipientId: rid, data: { ...(f.data as FieldData), id: fid, recipientId: rid } });
  }
}

export async function fromTemplate(c: Conn, t: typeof signTemplates.$inferSelect, actorUserId: string, id: string = newId()) {
  const data = t.data as { originalKey: string; preparedKey: string; originalHash: string; preparedHash: string; originalName?: string; pageCount: number; sequential: boolean; message: string; expirationDays: number; recipients: Array<{ id: string; role: string; order: number; requireCode: boolean }>; fields: Array<FieldData & { id: string; recipientId: string }> };
  await requireIndependentFile(c, data.preparedKey);
  const [d] = await c.insert(signDocuments).values({
    id, title: t.name, originalKey: data.originalKey, preparedKey: data.preparedKey, originalHash: data.originalHash, preparedHash: data.preparedHash, originalName: data.originalName ?? null,
    pageCount: data.pageCount, sequential: data.sequential, message: data.message, expirationDays: data.expirationDays, createdById: actorUserId,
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
  return d!;
}
