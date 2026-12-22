import { assertChangeBench } from '../../engineering/bench-sync';
// Change orders through the client portal (CLP-050..058): the job's lifecycle change order (LIF-040..) is sent to the
// client like a small proposal. The client sees what changes, the price difference and the new contract total,
// accepts and signs (a ProTech Sign document made from the change-order PDF with an acceptance page), or declines with
// a reason; then pays (P1's invoice, kind change_order). An accepted change order goes into the contract the way an
// approved one does today: the change-order proposal on the job's ProTech OS project (FLD-123) is accepted and
// applied, so the project's equipment list (BOM) and contract follow.
import type { Request } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { CO_KIND_LABELS, approvesChangeOrders, lineAmountCents } from '@shared/lifecycle';
import { changeOrders, clientDocuments, customers, signDocuments, signFields, signRecipients, type ChangeOrder, type ClientDocument, type ClientPortal } from '@shared/schema';
import type { Principal as CorePrincipal } from '../../access/permissions';
import { getDb, type Db } from '../../db';
import { badRequest, conflict, forbidden, notFound } from '../../lib/http';
import { decideChangeOrder, loadChangeOrder, lockForApproval, markChangeOrderSent, totalsFor } from '../../lifecycle/change-orders';
import { fixedScope, renderChangeOrderPdf } from '../../lifecycle/co-pdf';
import { localDate } from '../../lifecycle/store';
import { settleChangeOrderItem } from '../../inbox/lifecycle';
import { actorFrom } from '../../inbox/store';
import { getJobSummary } from '../../spine/summary';
import { audit as signAudit, hash, newId as signId, PLACEHOLDER } from '../../sign/core';
import { storeFile } from '../../sign/files';
import { issueLink } from '../../sign/mail';
import { onSignDocumentFinished } from '../../sign/hooks';
import { invoicePayUrl, issueInvoice } from '../../money/invoices-api';
import { getAcceptedPaymentSchedule } from '../os/accepted';
import { changeOrderProposal } from '../os/actions';
import { os, systemPrincipal } from '../os/context';
import { ACCEPTANCE_FIELDS } from '../os/pdf';
import { executeMutation } from '../services/workspace';
import { getTenant } from '../services/repo';
import { documentStatus, findDocument, notifyStep, recordView, timeline, updateDocument, upsertDocument } from './documents';
import { firstName, recordCopiedLink, sendEmail, sendText } from './outbound';
import { sendView, type SendInput } from './proposal';
import { fillMessage, getPortalSettings } from './settings';
import { portalFor, portalUrl } from './tokens';

type Row = Record<string, unknown>;
const money = (c: number) => `${c < 0 ? '-' : ''}${(Math.abs(c) / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })}`;

async function jobOf(db: Db, jobId: string) {
  const [r] = (await db.execute(sql`select p.id, p.name, p.number, p.customer_id, p.dtools_id, p.price_cents, c.display_name, c.email from core.projects p
    left join core.customers c on c.id = p.customer_id where p.id = ${jobId}`)).rows as Row[];
  if (!r) throw notFound('Job not found.');
  return { id: String(r.id), name: String(r.name), number: (r.number as string | null) ?? null, customerId: (r.customer_id as string | null) ?? null, dtools: !!r.dtools_id, priceCents: r.price_cents == null ? null : Number(r.price_cents), customerName: (r.display_name as string | null) ?? null, email: (r.email as string | null) ?? null };
}

const coTitle = (co: ChangeOrder, jobName: string) => co.field ? `Change order ${co.seq}` : `Change order ${co.seq}: ${co.title?.trim() || jobName}`;

/**
 * The contract before this change order: the accepted ProTech OS proposal (or the job's price) plus every change order
 * the client already accepted through the portal.
 */
async function contractBefore(db: Db, jobId: string, excludeCoId: string): Promise<number | null> {
  const accepted = await getAcceptedPaymentSchedule(db, jobId);
  const job = await jobOf(db, jobId);
  // The accepted proposal's total as it was accepted (its frozen milestones add up to it); the project's live
  // contract already includes the change orders applied since.
  const base = accepted ? accepted.paymentSchedule.reduce((s, m) => s + m.amountCents, 0) : job.priceCents;
  if (base == null) return null;
  const [r] = (await db.execute(sql`select coalesce(sum(accepted_total_cents), 0)::bigint as n from core.client_documents
    where job_id = ${jobId} and kind = 'change_order' and accepted_at is not null and change_order_id <> ${excludeCoId}`)).rows as Row[];
  return base + Number(r?.n ?? 0);
}

/**
 * "Send to client" for a change order. A project manager sends one Ben approved; Ben (an admin) may send a draft or
 * a waiting one directly, which approves it in the same step (recorded as his approval).
 */
export async function sendChangeOrder(db: Db, req: Request, p: CorePrincipal, coId: string, input: SendInput & { mode: 'send' | 'link' }) {
  if (input.mode === 'send' && !input.emails.length && !input.phones.length) throw badRequest('Choose at least one email address or mobile number.');
  await assertChangeBench(db, coId);
  let co = await loadChangeOrder(db, coId);
  const job = await jobOf(db, co.jobId);
  if (!job.customerId) throw conflict('This job has no customer yet; link it to a customer first.', 'no_customer');
  if (co.field) {
    if (co.field.kind === 'courtesy') throw conflict('Courtesy work stays on the job. No signature or invoice is needed.', 'courtesy');
    const prior = await findDocument(db, 'change_order', coId);
    if (prior?.acceptedAt || prior?.signedAt) throw conflict('This change order is already signed. Create a separate change for additional work.', 'accepted');
    if (prior?.declinedAt) throw conflict('The client declined this change order. Prepare a new one to request approval.', 'declined');
  }
  if (co.status === 'declined') throw conflict('This change order was sent back; its lines are on the job’s draft.', 'declined');
  if (co.status === 'draft' || co.status === 'ready') {
    if (!approvesChangeOrders(p)) throw forbidden('Ben approves change orders before they go to the client.');
    if (co.status === 'draft') co = await lockForApproval(db, coId, p.userId);
    co = await decideChangeOrder(db, coId, 'approve', p.userId, 'Approved when sent to the client.');
    await settleChangeOrderItem(db, coId, 'approve', actorFrom(p)).catch(() => undefined);
  }
  if (co.status === 'approved') co = await markChangeOrderSent(db, coId, p.userId);
  const { token } = await portalFor(db, job.id, job.customerId, p.userId);
  const url = portalUrl(token, req, `/change-orders/${co.id}`);
  let doc = await upsertDocument(db, { kind: 'change_order', refId: co.id, changeOrderId: co.id, jobId: job.id, customerId: job.customerId, title: coTitle(co, job.name) });
  if (!co.field && doc.declinedAt) doc = await updateDocument(db, doc.id, { declinedAt: null, declineReason: null, signDocumentId: null });
  const now = new Date();
  if (input.mode === 'link') {
    await recordCopiedLink(db, doc, p.userId);
    doc = await updateDocument(db, doc.id, { firstSentAt: doc.firstSentAt ?? now, lastSentAt: now, sentById: p.userId });
    return { url, sends: [], document: documentStatus(doc) };
  }
  const settings = await getPortalSettings(db);
  const name = firstName(job.customerName ?? '');
  const message = fillMessage(input.message?.trim() || settings.changeOrderMessage, { firstName: name, name: job.customerName ?? '', title: job.name, number: String(co.seq) });
  const stamp = now.getTime().toString(36);
  const sends = [];
  for (const to of input.emails) sends.push(await sendEmail(db, settings, doc, { to, subject: `Change order ${co.seq} for ${job.name}`, message, url, buttonLabel: 'Review the change order', sentById: p.userId, idempotencyKey: `client-co-${doc.id}-${stamp}-${to}` }));
  for (const to of input.phones) sends.push(await sendText(db, settings, doc, { to, body: `${name ? `Hi ${name}, c` : 'C'}hange order ${co.seq} for ${job.name} is ready to review: ${url}`, sentById: p.userId, dedupeKey: `${doc.id}:${stamp}:${to}` }));
  doc = await updateDocument(db, doc.id, { firstSentAt: doc.firstSentAt ?? now, lastSentAt: now, sentById: p.userId });
  const delivered = sends.some((s) => s.status === 'sent' || s.status === 'queued');
  const summary = sends.map((s) => `${s.channel === 'email' ? 'email' : 'text'} to ${s.recipient}: ${s.status}${['held', 'failed', 'skipped'].includes(s.status) ? ` (${s.detail})` : ''}`).join('; ');
  await timeline(db, doc, `sent:${stamp}`, `${doc.title} ${delivered ? 'sent to the client' : 'ready to send (held)'}`, summary, p.userId);
  return { url, sends: sends.map(sendView), document: documentStatus(doc) };
}

// ---------------------------------------------------------------------------------------------------------------
// The client's change-order page
// ---------------------------------------------------------------------------------------------------------------

async function documentForChangeOrder(db: Db, portal: ClientPortal, coId: string): Promise<ClientDocument> {
  const d = await findDocument(db, 'change_order', coId);
  if (!d || d.jobId !== portal.jobId) throw notFound('This change order is not on your page.');
  if (!d.acceptedAt && !d.signedAt) await assertChangeBench(db, coId);
  return d;
}

export type CoClientState = 'open' | 'signing' | 'accepted' | 'declined' | 'withdrawn';

export async function portalChangeOrder(db: Db, portal: ClientPortal, coId: string) {
  const d = await documentForChangeOrder(db, portal, coId);
  await syncChangeOrderSignature(db, d).catch(() => undefined);
  const fresh = (await findDocument(db, 'change_order', coId))!;
  const co = await loadChangeOrder(db, coId);
  const t = await totalsFor(db, co);
  const job = await jobOf(db, co.jobId);
  const before = await contractBefore(db, co.jobId, co.id);
  const total = fresh.acceptedTotalCents ?? t.totalCents;
  const state: CoClientState = fresh.acceptedAt ? 'accepted' : fresh.declinedAt ? 'declined' : co.status !== 'sent' ? 'withdrawn' : fresh.signDocumentId ? 'signing' : 'open';
  return {
    id: co.id, number: co.seq, title: fresh.title, jobName: job.name, customerName: job.customerName,
    state, reason: state === 'withdrawn' ? 'ProTech is updating this change order. Ask them for the latest version.' : null,
    ...(co.field ? { fixedScope: fixedScope(co, t.items) } : {}),
    lines: co.field ? [] : t.items.filter((i) => i.kind !== 'note').map((i) => ({
      kind: i.kind, kindLabel: CO_KIND_LABELS[i.kind] ?? i.kind, description: i.description, quantity: Number(i.quantity),
      detail: i.kind === 'labor' ? `${i.technicians ?? 1} technician${(i.technicians ?? 1) === 1 ? '' : 's'} × ${Number(i.hours ?? 0)} hr` : i.kind === 'credit' ? 'Credit' : Number(i.quantity) !== 1 ? `${Number(i.quantity)} × ${i.unitPriceCents == null ? '' : money(i.unitPriceCents)}` : '',
      amountCents: lineAmountCents(i, t.rate) ?? 0,
    })),
    totalCents: total,
    contractBeforeCents: before,
    newContractCents: before == null ? null : before + total,
    sentAt: fresh.firstSentAt?.toISOString() ?? null,
    signedBy: fresh.signerName, acceptedAt: fresh.acceptedAt?.toISOString() ?? null, declinedAt: fresh.declinedAt?.toISOString() ?? null, declineReason: fresh.declineReason,
    signerDefault: job.customerName ?? '',
    payment: fresh.acceptedAt && total > 0 ? { invoiceId: fresh.invoiceId, paid: !!fresh.paidAt, paidAt: fresh.paidAt?.toISOString() ?? null } : null,
  };
}

export async function viewChangeOrder(db: Db, portal: ClientPortal, coId: string, staff: boolean) {
  await recordView(db, await documentForChangeOrder(db, portal, coId), { staff });
}

/** The change-order PDF with an acceptance page whose signature, name and date boxes are Sign's fields. */
async function changeOrderSignPdf(db: Db, co: ChangeOrder, before: number | null): Promise<{ bytes: Uint8Array; pageCount: number; total: number }> {
  const t = await totalsFor(db, co);
  const s = await getJobSummary(db, co.jobId);
  const base = await renderChangeOrderPdf({ co, items: t.items, rateCents: t.rate, totalCents: t.totalCents, electronicSignature: !!co.field,
    job: { name: s?.name ?? 'Job', number: s?.number ?? null, customerName: s?.customer?.name ?? null, address: s?.address ?? null } });
  const pdf = await PDFDocument.load(base);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 48;
  const page = pdf.addPage([W, H]);
  const ink = rgb(0.1, 0.1, 0.12), muted = rgb(0.45, 0.45, 0.5);
  let y = H - M;
  page.drawText('Acceptance', { x: M, y: y - 18, size: 18, font: bold, color: ink });
  y -= 50;
  const clean = (v: string) => v.replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
  const lines = [
    `By signing below, the client accepts change order ${co.seq} for ${s?.name ?? 'the job'}: ${money(t.totalCents)}.`,
    before == null || co.field ? '' : `The contract total becomes ${money(before + t.totalCents)} (was ${money(before)}).`,
    t.totalCents > 0 ? 'The change-order amount is due on acceptance.' : '',
    co.field ? 'Additional work requires your approval.' : '',
  ].filter(Boolean);
  for (const text of lines) {
    const words = clean(text).split(' ');
    let line = '';
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(next, 11) > W - 2 * M) { page.drawText(line, { x: M, y, size: 11, font, color: ink }); y -= 16; line = w; } else line = next;
    }
    if (line) { page.drawText(line, { x: M, y, size: 11, font, color: ink }); y -= 22; }
  }
  for (const [box, label] of [[ACCEPTANCE_FIELDS.signature, 'Signature'], [ACCEPTANCE_FIELDS.name, 'Name'], [ACCEPTANCE_FIELDS.date, 'Date']] as const) {
    const x = box.x * W, yTop = H - box.y * H, h = box.height * H;
    page.drawLine({ start: { x, y: yTop - h }, end: { x: x + box.width * W, y: yTop - h }, thickness: 0.8, color: ink });
    page.drawText(label, { x, y: yTop - h - 12, size: 8, font, color: muted });
  }
  return { bytes: await pdf.save(), pageCount: pdf.getPageCount(), total: t.totalCents };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** "Accept and sign": a Sign document for this change order (made once per signer), and the client's signing token. */
export async function acceptChangeOrder(db: Db, req: Request, portal: ClientPortal, coId: string, input: { signerName: string }) {
  let d = await documentForChangeOrder(db, portal, coId);
  await syncChangeOrderSignature(db, d);
  d = (await findDocument(db, 'change_order', coId))!;
  if (d.acceptedAt) return { signToken: null, accepted: true };
  if (d.declinedAt) throw conflict('You declined this change order. Ask ProTech to send it again if you changed your mind.', 'declined');
  const co = await loadChangeOrder(db, coId);
  if (co.status !== 'sent') throw conflict('ProTech is updating this change order. Ask them for the latest version.', 'withdrawn');
  const signerName = input.signerName.trim().replace(/\s+/g, ' ').slice(0, 200);
  if (!signerName) throw badRequest('Type your full name.');

  if (d.signDocumentId) {
    const reuse = await db.transaction(async (c) => {
      const [doc] = await c.select().from(signDocuments).where(eq(signDocuments.id, d.signDocumentId!)).for('update');
      if (doc?.status === 'Completed') throw conflict('This change order has already been signed. Refresh to see the signed copy.', 'accepted');
      if (!doc || !['Sent', 'Viewed'].includes(doc.status) || (doc.expiresAt && doc.expiresAt.getTime() <= Date.now())) return null;
      const [rec] = await c.select().from(signRecipients).where(eq(signRecipients.documentId, doc.id));
      if (!rec || rec.status === 'Signed' || rec.name !== signerName) {
        if (rec && rec.status !== 'Signed') await c.update(signDocuments).set({ status: 'Voided', updatedAt: new Date() }).where(eq(signDocuments.id, doc.id));
        return null;
      }
      return issueLink(c, doc, rec, { sendEmail: false, actor: 'Client portal', req });
    });
    if (reuse) return { signToken: new URL(reuse, 'http://x').pathname.slice('/sign/'.length), accepted: false };
  }

  const before = await contractBefore(db, co.jobId, co.id);
  const { bytes, pageCount } = await changeOrderSignPdf(db, co, before);
  const [customer] = d.customerId ? await db.select().from(customers).where(eq(customers.id, d.customerId)) : [];
  const email = customer?.email?.trim().toLowerCase() ?? '';
  const days = 30;
  const url = await db.transaction(async (c) => {
    // Two devices may start signing the same link. Publish only one active signature
    // request, in the same transaction that ties it to the change order.
    const [current] = await c.select().from(clientDocuments).where(eq(clientDocuments.id, d.id)).for('update');
    if (!current || current.signDocumentId !== d.signDocumentId || current.acceptedAt || current.declinedAt) {
      throw conflict('This change order has changed. Refresh before signing.', 'changed');
    }
    const key = await storeFile(bytes);
    const [doc] = await c.insert(signDocuments).values({
      title: d.title.slice(0, 200), status: 'Sent', originalKey: key, originalHash: hash(bytes), originalName: `change-order-${co.seq}.pdf`,
      preparedKey: key, preparedHash: hash(bytes), pageCount, sequential: false, expirationDays: days,
      message: 'Review the change order, then sign on the last page.', sentAt: new Date(), expiresAt: new Date(Date.now() + days * 86_400_000),
      customerId: d.customerId, createdById: d.sentById,
    }).returning();
    const rid = signId();
    const [rec] = await c.insert(signRecipients).values({ id: rid, documentId: doc!.id, name: signerName, email: EMAIL.test(email) ? email : PLACEHOLDER(rid), role: 'Client', signingOrder: 1 }).returning();
    for (const [type, box] of Object.entries(ACCEPTANCE_FIELDS) as Array<[keyof typeof ACCEPTANCE_FIELDS, (typeof ACCEPTANCE_FIELDS)[keyof typeof ACCEPTANCE_FIELDS]]>) {
      const fid = signId();
      await c.insert(signFields).values({ id: fid, documentId: doc!.id, recipientId: rid, data: { id: fid, recipientId: rid, type, page: pageCount, ...box, required: true, label: type === 'signature' ? 'Signature' : type === 'name' ? 'Name' : 'Date' } });
    }
    await signAudit(c, doc!, 'Document uploaded', 'ProTech OS', req, `Made from change order ${co.seq} (job ${co.jobId}).`);
    await signAudit(c, doc!, 'Sent', 'Client portal', req, 'Opened by the client from their private ProTech page.');
    await c.update(clientDocuments).set({ signDocumentId: doc!.id, updatedAt: new Date() }).where(eq(clientDocuments.id, d.id));
    return issueLink(c, doc!, rec!, { sendEmail: false, actor: 'Client portal', req });
  });
  return { signToken: new URL(url, 'http://x').pathname.slice('/sign/'.length), accepted: false };
}

/** A finished Sign document: completed → accepted (once); declined → declined. Runs from Sign's hook and on page load. */
async function syncChangeOrderSignature(db: Db, d: ClientDocument) {
  if (!d.signDocumentId || d.acceptedAt) return;
  const [doc] = await db.select().from(signDocuments).where(eq(signDocuments.id, d.signDocumentId));
  if (!doc) return;
  if (doc.status === 'Completed') await finalizeChangeOrder(db, d, doc.completedAt ?? new Date());
  else if (doc.status === 'Declined' && !d.declinedAt) await markDeclined(db, d, 'Declined on the signing page.');
}

onSignDocumentFinished(async (documentId) => {
  const db = getDb();
  const [d] = await db.select().from(clientDocuments).where(and(eq(clientDocuments.kind, 'change_order'), eq(clientDocuments.signDocumentId, documentId)));
  if (d) await syncChangeOrderSignature(db, d);
});

async function markDeclined(db: Db, d: ClientDocument, reason: string) {
  const doc = await db.transaction(async (c) => {
    const [current] = await c.select().from(clientDocuments).where(eq(clientDocuments.id, d.id)).for('update');
    if (current?.declinedAt) return null;
    if (!current || current.signDocumentId !== d.signDocumentId || current.acceptedAt) {
      throw conflict('This change order has changed. Refresh before declining.', 'changed');
    }
    if (current.signDocumentId) {
      const [sign] = await c.select().from(signDocuments).where(eq(signDocuments.id, current.signDocumentId)).for('update');
      if (sign?.status === 'Completed') throw conflict('This change order is already signed.', 'accepted');
      if (sign && ['Sent', 'Viewed'].includes(sign.status)) {
        await c.update(signDocuments).set({ status: 'Voided', updatedAt: new Date() }).where(eq(signDocuments.id, sign.id));
      }
    }
    const [updated] = await c.update(clientDocuments).set({ declinedAt: new Date(), declineReason: reason.slice(0, 1000), updatedAt: new Date() })
      .where(eq(clientDocuments.id, d.id)).returning();
    return updated;
  });
  if (!doc) return;
  await timeline(db, doc, `declined:${doc.declinedAt!.getTime()}`, `The client declined ${doc.title}`, reason);
  await notifyStep(db, doc, 'declined', reason);
}

/** "Decline" with a reason. A waiting signing document is voided. */
export async function declineChangeOrder(db: Db, portal: ClientPortal, coId: string, reason: string) {
  const d = await documentForChangeOrder(db, portal, coId);
  if (d.acceptedAt) throw conflict('This change order is already accepted.', 'accepted');
  if (d.declinedAt) return { declined: true };
  const text = reason.trim();
  if (!text) throw badRequest('Tell ProTech why, so they can adjust it.');
  await markDeclined(db, d, text);
  return { declined: true };
}

/** The principal the change-order proposal is made with: the person who sent it, else ProTech OS itself. */
function actingPrincipal(d: ClientDocument): CorePrincipal {
  return d.sentById
    ? { userId: d.sentById, name: 'Client e-signature', email: '', roleId: '', roleName: '', isAdmin: true, access: {}, via: 'session' }
    : { userId: 'system', name: 'Client e-signature', email: '', roleId: '', roleName: '', isAdmin: true, access: {}, via: 'token' };
}

/**
 * The client signed: accepted (with the signer and the total they saw), into the contract like an approved change
 * order (FLD-123 change-order proposal accepted and applied on the job's ProTech OS project; the job's price follows
 * for ProTech OS jobs), the change-order invoice issued, Ben told, and the client thanked with the pay link.
 */
async function finalizeChangeOrder(db: Db, d: ClientDocument, signedAt: Date) {
  if (!d.signDocumentId) return;
  const co = await loadChangeOrder(db, d.changeOrderId!);
  const t = await totalsFor(db, co);
  const [rec] = await db.select().from(signRecipients).where(eq(signRecipients.documentId, d.signDocumentId));
  const [accepted] = await db.update(clientDocuments).set({
    acceptedAt: signedAt, signedAt, signerName: rec?.name ?? null, acceptedTotalCents: t.totalCents, updatedAt: new Date(),
  }).where(and(eq(clientDocuments.id, d.id), eq(clientDocuments.signDocumentId, d.signDocumentId),
    sql`${clientDocuments.acceptedAt} is null and ${clientDocuments.declinedAt} is null`)).returning();
  if (!accepted) return;
  let doc = accepted;
  const before = await contractBefore(db, co.jobId, co.id);
  await applyToContract(db, doc, co, t.totalCents).catch((err) => console.warn('[client-portal] change order not applied to the proposal project', err instanceof Error ? err.message : err));
  const body = `Signed by ${doc.signerName ?? 'the client'}. ${money(t.totalCents)}${before == null ? '' : `; contract now ${money(before + t.totalCents)}`}.`;
  await timeline(db, doc, 'accepted', `${doc.title} accepted and signed`, body);
  await notifyStep(db, doc, 'signed', body);
  let payUrl: string | null = null;
  if (t.totalCents > 0) {
    try {
      payUrl = (await ensureChangeOrderInvoice(db, doc, co, t.totalCents)).payUrl;
      doc = (await findDocument(db, 'change_order', co.id))!;
    } catch (err) {
      console.warn('[client-portal] change-order invoice not issued', err instanceof Error ? err.message : err);
    }
  }
  const settings = await getPortalSettings(db);
  const { token } = await portalFor(db, doc.jobId, doc.customerId, null);
  const [last] = (await db.execute(sql`select recipient from core.client_sends where document_id = ${doc.id} and channel = 'email' and reminder = false order by created_at desc limit 1`)).rows as Row[];
  if (last?.recipient) {
    await sendEmail(db, settings, doc, {
      to: String(last.recipient), subject: `Thank you: ${doc.title}`,
      message: `Thank you! ${doc.title} is accepted and signed. Your signed copy is on your ProTech page${payUrl ? ', where you can also pay it by card or bank transfer' : ''}.\n\nBen\nProTech Audio & Video`,
      url: portalUrl(token, undefined, `/change-orders/${co.id}`), buttonLabel: payUrl ? 'Pay the change order' : 'Open your page', idempotencyKey: `client-co-thanks-${doc.id}`,
    }).catch(() => undefined);
  }
}

async function applyToContract(db: Db, d: ClientDocument, co: ChangeOrder, totalCents: number) {
  const { ctx, tenantId } = await os();
  const project = await ctx.db.prepare('SELECT id FROM projects WHERE tenant_id = ? AND core_project_id = ? ORDER BY created_at DESC LIMIT 1').get(tenantId, co.jobId) as Row | undefined;
  const accepted = await getAcceptedPaymentSchedule(db, co.jobId);
  if (accepted) {
    // The job's price is the contract for a job made from a ProTech OS proposal (FLD-120).
    const before = await contractBefore(db, co.jobId, co.id);
    if (before != null) await db.execute(sql`update core.projects set price_cents = ${before + totalCents}, updated_at = now() where id = ${co.jobId} and dtools_id is null`);
  }
  if (!project) return;
  const link = await changeOrderProposal(db, actingPrincipal(d), co.id, d);
  if (link.kind !== 'change_order') return;
  const principal = systemPrincipal(tenantId, 'Client e-signature');
  const run = async (command: Record<string, unknown>) => {
    const t = await getTenant(ctx.db, tenantId);
    await executeMutation(ctx, principal, { command, revision: Number(t.revision) });
  };
  const row = await ctx.db.prepare('SELECT status, applied_at FROM change_orders WHERE tenant_id = ? AND id = ?').get(tenantId, link.refId) as Row | undefined;
  if (!row || row.applied_at) return;
  if (row.status === 'open') await run({ type: 'changeOrder.transition', changeOrderId: link.refId, to: 'presented' });
  if (row.status !== 'accepted') await run({ type: 'changeOrder.transition', changeOrderId: link.refId, to: 'accepted' });
  await run({ type: 'changeOrder.apply', changeOrderId: link.refId });
}

async function ensureChangeOrderInvoice(db: Db, d: ClientDocument, co: ChangeOrder, totalCents: number) {
  if (d.invoiceId) return { invoiceId: d.invoiceId, payUrl: await invoicePayUrl(db, d.invoiceId) };
  const job = await jobOf(db, co.jobId);
  const issued = await issueInvoice(db, {
    sourceKey: `change-order:${co.id}`, kind: 'change_order', jobId: co.jobId, customerId: d.customerId, label: `Change order ${co.seq}: ${job.name}`.slice(0, 200),
    amountCents: totalCents, dueDate: localDate(), changeOrderId: co.id, autoSend: false,
  });
  await updateDocument(db, d.id, { invoiceId: issued.invoiceId });
  return { invoiceId: issued.invoiceId, payUrl: issued.payUrl };
}

/** "Pay": the change-order invoice's pay link (issued now if it was not yet). */
export async function payChangeOrder(db: Db, portal: ClientPortal, coId: string) {
  const d = await documentForChangeOrder(db, portal, coId);
  if (!d.acceptedAt) throw conflict('Accept and sign the change order first.', 'not_accepted');
  const co = await loadChangeOrder(db, coId);
  const total = d.acceptedTotalCents ?? (await totalsFor(db, co)).totalCents;
  if (total <= 0) throw conflict('Nothing is due on this change order.', 'nothing_due');
  try {
    return await ensureChangeOrderInvoice(db, d, co, total);
  } catch (e) {
    if ((e as { status?: number }).status) throw e;
    throw conflict('Online payment is not available yet. ProTech will send you an invoice.', 'payments_unavailable');
  }
}

/** Change-order client status for the job page. */
export async function changeOrderClientStatus(db: Db, coId: string) {
  const [co] = await db.select().from(changeOrders).where(eq(changeOrders.id, coId));
  if (!co) throw notFound('No such change order.');
  return documentStatus(await findDocument(db, 'change_order', coId));
}
