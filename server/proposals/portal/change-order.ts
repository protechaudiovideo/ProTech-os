import { normalizePhone } from '../../autosms/parser';
import { isOperationsOwner } from '../../access/owner';
import { unsafeJobMessage } from '@shared/job-messages';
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
import { billedTechnicians } from '@shared/field-change';
import { CO_KIND_LABELS, approvesChangeOrders, lineAmountCents } from '@shared/lifecycle';
import { changeOrders, clientDocuments, customers, projects, signDocuments, signFields, signRecipients, type ChangeOrder, type ClientDocument, type ClientPortal } from '@shared/schema';
import type { Principal as CorePrincipal } from '../../access/permissions';
import { getDb, type Db } from '../../db';
import { badRequest, conflict, forbidden, notFound } from '../../lib/http';
import { currentChangeSite, decideChangeOrder, loadChangeOrder, lockForApproval, markChangeOrderSent, totalsFor } from '../../lifecycle/change-orders';
import { fixedScope, renderChangeOrderPdf } from '../../lifecycle/co-pdf';
import { localDate } from '../../lifecycle/store';
import { settleChangeOrderItem } from '../../inbox/lifecycle';
import { actorFrom } from '../../inbox/store';
import { getJobSummary } from '../../spine/summary';
import { audit as signAudit, hash, newId as signId, PLACEHOLDER } from '../../sign/core';
import { storeFile } from '../../sign/files';
import { openPortalSignature } from '../../sign/mail';
import { onSignDocumentFinished } from '../../sign/hooks';
import { customerConflict } from '../../money/identity';
import { invoicePayUrl, issueInvoice } from '../../money/invoices-api';
import { getAcceptedPaymentSchedule } from '../os/accepted';
import { changeOrderProposal } from '../os/actions';
import { os, systemPrincipal } from '../os/context';
import { ACCEPTANCE_FIELDS } from '../os/pdf';
import { executeMutation } from '../services/workspace';
import { getTenant } from '../services/repo';
import { documentStatus, findDocument, notifyStep, recordView, timeline, updateDocument, upsertDocument } from './documents';
import { documentPayment } from './settlement';
import { requireOpenBalance } from '../../money/settlement';
import { deliverySummary, firstName, recordCopiedLink, sendReview, sendThanks } from './outbound';
import { recipientsFor, sendView, type SendInput } from './proposal';
import { canShareDestination } from './release';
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

// An OS job can have a signed change before its contract update succeeds.
// Recheck the same project's applied revision and exact signed delta before
// claiming a new total or allowing either path to an invoice. Direct jobs with
// no proposal project retain their signed job-level change.
async function contractUpdated(db: Db, doc: ClientDocument) {
  if (doc.acceptedTotalCents == null || (doc.signingTotalCents != null && doc.signingTotalCents !== doc.acceptedTotalCents)) return false;
  const { tenantId } = await os();
  const { rows } = await db.execute<{ updated: boolean }>(sql`
    with native as (
      select p.id, p.applied_change_order_ids from proposals.projects p
      where p.core_project_id=${doc.jobId} and p.tenant_id=${tenantId}
    ), linked as (
      select l.ref_id, l.kind from proposals.change_order_links l
      where l.lifecycle_change_order_id=${doc.changeOrderId} and l.core_project_id=${doc.jobId} and l.tenant_id=${tenantId}
    )
    select case when not exists (select 1 from native) then
      not exists (select 1 from linked) and not exists (
        select 1 from proposals.job_handoffs h where h.core_project_id=${doc.jobId} and h.tenant_id=${tenantId})
    else (select count(*)=1 from native) and exists (
      select 1 from native p join proposals.change_orders c on c.project_id=p.id and c.tenant_id=${tenantId}
      join linked l on l.kind='change_order' and l.ref_id=c.id
      where c.status='accepted' and c.applied_at is not null and c.delta_cents=${doc.acceptedTotalCents}
        and p.applied_change_order_ids::jsonb ? c.id
    ) end as updated`);
  return rows[0]?.updated === true;
}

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
    where job_id = ${jobId} and customer_id = ${job.customerId} and kind = 'change_order' and accepted_at is not null
      and signed_at is not null and declined_at is null and change_order_id <> ${excludeCoId}`)).rows as Row[];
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
  await currentChangeSite(db, co);
  if (p.via !== 'session') throw forbidden('A signed-in manager must share the client link.');
  // The same bearer also opens every live proposal on the job.
  if (!await canShareDestination(db, p, { jobId: co.jobId })) {
    throw forbidden('Only the owner can share this job link while it also opens a pending sales proposal.');
  }
  if (co.field) {
    if (co.field.kind === 'courtesy') throw conflict('Courtesy work stays on the job. No signature or invoice is needed.', 'courtesy');
    if (!['approved', 'sent'].includes(co.status)) throw conflict('Get the owner’s decision on this field change before sharing it.');
    const prior = await findDocument(db, 'change_order', coId);
    if (prior?.acceptedAt || prior?.signedAt) throw conflict('This change order is already signed. Create a separate change for additional work.', 'accepted');
    if (prior?.declinedAt) throw conflict('The client declined this change order. Prepare a new one to request approval.', 'declined');
  }
  const existing = await findDocument(db, 'change_order', coId);
  if (existing && existing.customerId !== job.customerId) throw conflict('The job customer changed. Check the original recipient.');
  if (existing?.acceptedAt || existing?.signedAt) throw conflict('Use a separate change for work beyond the signed scope.');
  const settings = await getPortalSettings(db);
  const name = firstName(job.customerName ?? '');
  const message = fillMessage(input.message?.trim() || settings.changeOrderMessage, { firstName: name, name: job.customerName ?? '', title: job.name, number: String(co.seq) });
  if (input.mode === 'send') {
    const recipients = await recipientsFor(db, job.customerId);
    const emails = input.emails.map(email => email.toLowerCase());
    const phones = input.phones.map(normalizePhone);
    if (emails.some(email => !recipients.some(r => r.email?.trim().toLowerCase() === email)) ||
      phones.some(phone => !phone || !recipients.some(r => r.phone && normalizePhone(r.phone) === phone))) {
      throw conflict('The recipient does not match a current client contact. Reopen the change and check the customer.');
    }
    if (new Set(emails).size !== emails.length || new Set(phones).size !== phones.length) throw badRequest('Choose each recipient only once.');
    if (unsafeJobMessage(message)) throw badRequest('Use the secure form for temporary access.');
  }
  if (co.status === 'declined') throw conflict('This change order was sent back; its lines are on the job’s draft.', 'declined');
  if (co.status === 'draft' || co.status === 'ready') {
    if (!approvesChangeOrders(p) || !(await isOperationsOwner(db, p))) throw forbidden('Ben approves change orders before they go to the client.');
    const { items } = await totalsFor(db, co);
    if (items.some(i => i.kind === 'credit' || i.review?.ourMistake || (i.review && i.review.exception !== 'standard'))) {
      throw conflict('Submit this exception for a separate owner decision before sharing it.');
    }
    if (co.status === 'draft') co = await lockForApproval(db, coId, p.userId);
    co = await decideChangeOrder(db, coId, 'approve', p.userId, 'Approved when sent to the client.');
    await settleChangeOrderItem(db, coId, 'approve', actorFrom(p)).catch(() => undefined);
  }
  const { token, portal } = await portalFor(db, job.id, job.customerId, p.userId);
  if (portal.customerId !== job.customerId) throw conflict('The customer changed. Check the portal before sharing.');
  if (co.status === 'approved') co = await markChangeOrderSent(db, coId, p.userId, 'portal');
  const url = portalUrl(token, req, `/change-orders/${co.id}`);
  let doc = await upsertDocument(db, { kind: 'change_order', refId: co.id, changeOrderId: co.id, jobId: job.id, customerId: job.customerId, title: coTitle(co, job.name) });
  if (!co.field && doc.declinedAt) doc = await updateDocument(db, doc.id, { declinedAt: null, declineReason: null, signDocumentId: null });
  if (input.mode === 'link') {
    await recordCopiedLink(db, doc, p.userId);
    return { url, sends: [], document: documentStatus(doc) };
  }
  const sends = await sendReview(db, settings, doc, p.userId, input, {
    subject: `Change order ${co.seq} for ${job.name}`, message, url, buttonLabel: 'Review the change order',
    text: `${name ? `Hi ${name}, c` : 'C'}hange order ${co.seq} for ${job.name} is ready to review: ${url}`,
  });
  const stamp = sends[0]!.id;
  doc = (await findDocument(db, 'change_order', co.id))!;
  const summary = sends.map((s) => `${s.channel === 'email' ? 'email' : 'text'} to ${s.recipient}: ${s.status}${['held', 'failed', 'skipped'].includes(s.status) ? ` (${s.detail})` : ''}`).join('; ');
  await timeline(db, doc, `sent:${stamp}`, `${doc.title} ${deliverySummary(sends)}`, summary, p.userId);
  return { url, sends: sends.map(sendView), document: documentStatus(doc) };
}

// ---------------------------------------------------------------------------------------------------------------
// The client's change-order page
// ---------------------------------------------------------------------------------------------------------------

async function documentForChangeOrder(db: Db, portal: ClientPortal, coId: string): Promise<ClientDocument> {
  const d = await findDocument(db, 'change_order', coId);
  if (!d || d.jobId !== portal.jobId || !d.customerId || d.customerId !== portal.customerId ||
    d.changeOrderId !== coId || (await jobOf(db, portal.jobId)).customerId !== portal.customerId) throw notFound('This change order is not on your page.');
  if (!d.acceptedAt && !d.signedAt) {
    await currentChangeSite(db, await loadChangeOrder(db, coId));
    await assertChangeBench(db, coId);
  }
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
  const total = fresh.acceptedTotalCents ?? fresh.signingTotalCents ?? t.totalCents;
  const accepted = !!(fresh.acceptedAt && fresh.signedAt && !fresh.declinedAt && fresh.acceptedTotalCents != null);
  const pending = accepted && !await contractUpdated(db, fresh);
  const state: CoClientState = accepted ? 'accepted' : fresh.acceptedAt || fresh.signedAt ? 'withdrawn' : fresh.declinedAt ? 'declined' : co.status !== 'sent' ? 'withdrawn' : fresh.signDocumentId ? 'signing' : 'open';
  return {
    id: co.id, number: co.seq, title: fresh.title, jobName: job.name, customerName: job.customerName,
    state, reason: state === 'withdrawn' ? 'ProTech is updating this change order. Ask them for the latest version.' : null,
    ...(co.field ? { fixedScope: fixedScope(co, t.items) } : {}),
    lines: co.field ? [] : t.items.filter((i) => i.kind !== 'note').map((i) => ({
      kind: i.kind, kindLabel: CO_KIND_LABELS[i.kind] ?? i.kind, description: i.description, quantity: Number(i.quantity),
      detail: i.kind === 'labor'
        ? co.laborUnit === 'capped_technician_hour' && i.technicians
          ? `${Number(i.hours)} hr, ${i.technicians} on site, ${billedTechnicians(i.technicians)} billed at ${money(t.rate)}/hr each`
          : co.laborUnit === 'elapsed_crew_hour' ? `${Number(i.hours ?? 0)} crew hr × ${money(t.rate)}`
          : `${i.technicians ?? 1} technician${(i.technicians ?? 1) === 1 ? '' : 's'} × ${Number(i.hours ?? 0)} hr`
        : i.kind === 'credit' ? 'Credit' : Number(i.quantity) !== 1 ? `${Number(i.quantity)} × ${i.unitPriceCents == null ? '' : money(i.unitPriceCents)}` : '',
      amountCents: lineAmountCents(i, t.rate, co.laborUnit) ?? 0,
    })),
    totalCents: total,
    contractBeforeCents: before,
    newContractCents: pending || before == null ? null : before + total,
    sentAt: fresh.firstSentAt?.toISOString() ?? null,
    signedBy: fresh.signerName, acceptedAt: fresh.acceptedAt?.toISOString() ?? null, declinedAt: fresh.declinedAt?.toISOString() ?? null, declineReason: fresh.declineReason,
    signerDefault: job.customerName ?? '',
    payment: accepted && !pending && total > 0 ? await documentPayment(db, fresh, total) : null,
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
  if (d.acceptedAt && d.signedAt && !d.declinedAt && d.acceptedTotalCents != null) return { signToken: null, accepted: true };
  if (d.acceptedAt || d.signedAt) throw conflict('Contact ProTech to verify the signed agreement.');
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
      return openPortalSignature(c, doc, rec, 'Client portal', req);
    });
    if (reuse) return { signToken: new URL(reuse, 'http://x').pathname.slice('/sign/'.length), accepted: false };
  }

  const before = await contractBefore(db, co.jobId, co.id);
  const { bytes, pageCount, total } = await changeOrderSignPdf(db, co, before);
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
    await c.update(clientDocuments).set({ signDocumentId: doc!.id, signingTotalCents: total, updatedAt: new Date() }).where(eq(clientDocuments.id, d.id));
    return openPortalSignature(c, doc!, rec!, 'Client portal', req);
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
  // New requests use the exact amount captured with the PDF. Old sent orders
  // have locked lines and rates but no signing snapshot.
  const signedTotal = d.signingTotalCents ?? (await totalsFor(db, co)).totalCents;
  const [rec] = await db.select().from(signRecipients).where(eq(signRecipients.documentId, d.signDocumentId));
  const signDocumentId = d.signDocumentId;
  const [accepted] = await db.transaction(async tx => {
    // Serialize the signed amount with the same job's installment invoices.
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, co.jobId)).for('update');
    const site = await currentChangeSite(tx, co);
    if (d.refId !== co.id || co.status !== 'sent' || co.jobId !== d.jobId || !d.customerId || site.customerId !== d.customerId) {
      throw conflict('Reconcile the job and signed change before issuing an invoice.');
    }
    return tx.update(clientDocuments).set({
      acceptedAt: signedAt, signedAt, signerName: rec?.name ?? null, acceptedTotalCents: signedTotal, updatedAt: new Date(),
    }).where(and(eq(clientDocuments.id, d.id), eq(clientDocuments.signDocumentId, signDocumentId),
      eq(clientDocuments.changeOrderId,co.id), eq(clientDocuments.jobId,co.jobId), eq(clientDocuments.customerId,site.customerId),
      sql`${clientDocuments.acceptedAt} is null and ${clientDocuments.declinedAt} is null`)).returning();
  });
  if (!accepted) return;
  let doc = accepted;
  const before = await contractBefore(db, co.jobId, co.id);
  try {
    await applyToContract(db, doc, co);
  } catch {
    const hold = 'The signed change needs review in Proposals. Verify the project contract before issuing an invoice.';
    await timeline(db, doc, 'accepted', `${doc.title} signed, contract update pending`, hold);
    await notifyStep(db, doc, 'signed', hold);
    return;
  }
  const body = `Signed by ${doc.signerName ?? 'the client'}. ${money(signedTotal)}${before == null ? '' : `; contract now ${money(before + signedTotal)}`}.`;
  await timeline(db, doc, 'accepted', `${doc.title} accepted and signed`, body);
  await notifyStep(db, doc, 'signed', body);
  let payUrl: string | null = null;
  if (signedTotal > 0) {
    try {
      payUrl = (await ensureChangeOrderInvoice(db, doc, co, signedTotal)).payUrl;
      doc = (await findDocument(db, 'change_order', co.id))!;
    } catch (err) {
      console.warn('[client-portal] change-order invoice not issued', err instanceof Error ? err.message : err);
    }
  }
  const settings = await getPortalSettings(db);
  const { token } = await portalFor(db, doc.jobId, doc.customerId, null);
  const [last] = (await db.execute(sql`select recipient, status, sent_by_id, provider_id from core.client_sends where document_id = ${doc.id} and channel = 'email' and reminder = false order by created_at desc limit 1`)).rows as Row[];
  if (last?.recipient && last.status === 'sent' && String(last.provider_id ?? '').trim() && last.sent_by_id && (await recipientsFor(db, doc.customerId)).some(r => r.email?.trim().toLowerCase() === String(last.recipient).trim().toLowerCase())) {
    await sendThanks(db, settings, doc, {
      to: String(last.recipient), subject: `Thank you: ${doc.title}`,
      message: `Thank you! ${doc.title} is accepted and signed. Your signed copy is on your ProTech page${payUrl ? ', where you can also pay it by card or bank transfer' : ''}.\n\nBen\nProTech Audio & Video`,
      url: portalUrl(token, undefined, `/change-orders/${co.id}`), buttonLabel: payUrl ? 'Pay the change order' : 'Open your page',
    }).catch(() => undefined);
  }
}

async function applyToContract(db: Db, d: ClientDocument, co: ChangeOrder) {
  const { ctx, tenantId } = await os();
  if (await contractUpdated(db, d)) return;
  const [project, other] = await ctx.db.prepare('SELECT id FROM projects WHERE tenant_id = ? AND core_project_id = ? LIMIT 2').all<Row>(tenantId, co.jobId);
  if (!project || other) throw conflict('Check the original proposal project.');
  const link = await changeOrderProposal(db, actingPrincipal(d), co.id, d);
  if (link.kind !== 'change_order') throw conflict('Check the matching change order.');
  const principal = systemPrincipal(tenantId, 'Client e-signature');
  const run = async (command: Record<string, unknown>) => {
    const t = await getTenant(ctx.db, tenantId);
    await executeMutation(ctx, principal, { command, revision: Number(t.revision) });
  };
  await ctx.db.transaction(async () => {
    const row = await ctx.db.prepare('SELECT status, applied_at FROM change_orders WHERE tenant_id = ? AND id = ? AND project_id = ? AND delta_cents = ?')
      .get(tenantId, link.refId, project.id, d.acceptedTotalCents) as Row | undefined;
    if (!row) throw conflict('Verify the signed change amount and job.');
    if (!row.applied_at) {
      if (row.status === 'open') await run({ type: 'changeOrder.transition', changeOrderId: link.refId, to: 'presented' });
      if (row.status !== 'accepted') await run({ type: 'changeOrder.transition', changeOrderId: link.refId, to: 'accepted' });
      await run({ type: 'changeOrder.apply', changeOrderId: link.refId });
    }
    // Mirror the successfully applied contract. A failed update rolls the
    // whole projection back and leaves the original signature for review.
    await ctx.db.prepare(`UPDATE core.projects j SET price_cents=p.contract_cents, updated_at=now()
      FROM projects p WHERE p.id=? AND p.tenant_id=? AND j.id=p.core_project_id AND j.id=?
      AND j.customer_id=? AND j.dtools_id IS NULL AND EXISTS (SELECT 1 FROM job_handoffs h
        WHERE h.project_id=p.id AND h.tenant_id=p.tenant_id AND h.core_project_id=j.id)`)
      .run(project.id, tenantId, co.jobId, d.customerId);
  });
  if (!await contractUpdated(db, d)) throw conflict('Reconcile this signed change with the contract.');
}

async function ensureChangeOrderInvoice(db: Db, d: ClientDocument, co: ChangeOrder, totalCents: number) {
  if (d.kind !== 'change_order' || !d.customerId || d.jobId !== co.jobId || d.changeOrderId !== co.id ||
      d.refId !== co.id || !d.acceptedAt || !d.signedAt || d.declinedAt) throw customerConflict();
  if (!await contractUpdated(db, d)) throw conflict('ProTech is updating the contract. Please wait for your invoice.', 'contract_pending');
  const target = { kind: 'change_order', jobId: co.jobId, customerId: d.customerId, changeOrderId: co.id, milestoneId: null };
  if (d.invoiceId) return { invoiceId: d.invoiceId, payUrl: await invoicePayUrl(db, d.invoiceId, target) };
  const job = await jobOf(db, co.jobId);
  const issued = await issueInvoice(db, {
    sourceKey: `change-order:${co.id}`, kind: 'change_order', jobId: co.jobId, customerId: d.customerId, label: `Change order ${co.seq}: ${job.name}`.slice(0, 200),
    amountCents: totalCents, dueDate: localDate(), changeOrderId: co.id, autoSend: false,
  });
  const payUrl = await invoicePayUrl(db, issued.invoiceId, target);
  await updateDocument(db, d.id, { invoiceId: issued.invoiceId });
  return { invoiceId: issued.invoiceId, payUrl };
}

/** "Pay": the change-order invoice's pay link (issued now if it was not yet). */
export async function payChangeOrder(db: Db, portal: ClientPortal, coId: string) {
  const d = await documentForChangeOrder(db, portal, coId);
  if (!d.acceptedAt || !d.signedAt || d.declinedAt || d.acceptedTotalCents == null) throw conflict('Accept and sign the change order first.', 'not_accepted');
  const co = await loadChangeOrder(db, coId);
  const total = d.acceptedTotalCents;
  if (total <= 0) throw conflict('Nothing is due on this change order.', 'nothing_due');
  try {
    // A void frees its source key. If an old document lost its pointer, check
    // the original invoice before asking issuance to recover a missing bill.
    const existing = d.invoiceId ? null : await documentPayment(db, d, total);
    if (existing) requireOpenBalance(existing);
    if (existing && !existing.invoiceId) await currentChangeSite(db, co);
    const target = existing?.invoiceId ? { ...d, invoiceId: existing.invoiceId } : d;
    const result = await ensureChangeOrderInvoice(db, target, co, total);
    requireOpenBalance(await documentPayment(db, { ...d, invoiceId: result.invoiceId }, total));
    return result;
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
