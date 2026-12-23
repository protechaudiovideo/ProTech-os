import type { Request } from 'express';
import { and, eq } from 'drizzle-orm';
import { signContacts, signDocuments, signFields, signRecipients } from '@shared/schema';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { badRequest, conflict, HttpError } from '../lib/http';
import { sealingConfigured } from '../lib/seal';
import { emailSender } from '../platform/email';
import { matchCustomer } from '../crm/matching';
import { addTimeline } from '../crm/timeline';
import { audit, hash, settings, type Tx, type Conn, type Doc, type FieldData, type Recipient } from './core';
import { fileBytes } from './files';
import { issueLink } from './mail';
import { requireIndependentFile } from './portal';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Plan §2: a signed agreement shows on its customer's timeline and customer link. */
export async function linkCustomer(c: Conn, d: Doc) {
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

export async function checkDraft(c: Tx, d: Doc, recipients: Recipient[]) {
  await requireIndependentFile(c, d.preparedKey);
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
}

export async function sendDraft(c: Tx, d: Doc, recipients: Recipient[], req: Request) {
  const p = currentPrincipal(req);
  await checkDraft(c, d, recipients);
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
