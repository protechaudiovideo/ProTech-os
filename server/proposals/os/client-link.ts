// Proposals on the customer's private link (plan 5.9, D-36): a person shares a proposal (it is presented and its
// fixed copy is shown on the customer's /c/<token> page; ProTech OS sends nothing, the person copies the link),
// the client reads the snapshot, accepts it by signing with ProTech Sign, and sees the deposit instructions.
// Stripe payment of the deposit is offered only when Stripe is set up AND "Client online payments" is on in
// the business rules (off by default).
import { unsafeOption } from '../../engineering/options';
import { isOperationsOwner } from '../../access/owner';
import type { Request } from 'express';
import { eq } from 'drizzle-orm';
import { calculateQuote } from '@shared/proposals/calc';
import { compareDateOnly, daysBetween, todayIn } from '@shared/proposals/dates';
import type { CustomerDocument } from '@shared/proposals/document';
import { checkPricingRules, milestoneDueEvent } from '@shared/proposals/pricing-rules';
import { customers, signDocuments, signFields, signRecipients } from '@shared/schema';
import type { Db } from '../../db';
import { env } from '../../env';
import { conflict, forbidden, notFound } from '../../lib/http';
import { atLeast } from '@shared/modules';
import type { Principal as CorePrincipal } from '../../access/permissions';
import { getBusinessRules } from '../../rules/store';
import { addTimeline } from '../../crm/timeline';
import { hasActiveCustomerLink, issueCustomerLink } from '../../crm/links';
import { audit as signAudit, hash, newId as signId, PLACEHOLDER } from '../../sign/core';
import { storeFile } from '../../sign/files';
import { openPortalSignature } from '../../sign/mail';
import { linkClientsToCustomers } from '../customers';
import type { AppContext } from '../context';
import { newId } from '../ids';
import { benchHold, acceptBySignature, liveDocument, publish } from '../services/publications';
import { contentOf, getQuote, projectForQuote } from '../services/repo';
import { isExpired } from '../services/quotes';
import { executeCommand } from '../services/workspace';
import { stripeSetup } from '../services/payments/config';
import { createPaymentRequest, startCheckout } from '../services/payments/service';
import { fieldlinePrincipal, os, systemPrincipal } from './context';
import { handOffProject } from './handoff';
import { emitQuoteAccepted } from './accepted';
import { ACCEPTANCE_FIELDS, proposalPdf } from './pdf';
import { IMPORTED_READ_ONLY } from '../services/quotes';

type Row = Record<string, unknown>;

export type SharedState = 'open' | 'signing' | 'accepted' | 'expired' | 'replaced' | 'withdrawn';

export interface SharedProposalSummary {
  id: string;
  title: string;
  number: string;
  version: number;
  totalCents: number;
  sharedAt: string;
  state: SharedState;
}

interface SharedRow {
  id: string; quote_id: string; quote_number: string; quote_version: number; fingerprint: string; document: string; shared_at: string;
  status: string; accepted_publication_id: string | null; expires_on: string; stage: string; customer_id: string | null; client_name: string; contact: string;
}

async function sharedRows(ctx: AppContext, tenantId: string, customerId: string, publicationId?: string): Promise<SharedRow[]> {
  return ctx.db
    .prepare(
      `SELECT pub.id, pub.quote_id, pub.quote_number, pub.quote_version, pub.fingerprint, pub.document, pub.shared_at,
              q.status, q.accepted_publication_id, q.expires_on, o.stage, c.customer_id, c.name AS client_name, c.contact
         FROM publications pub
         JOIN quotes q ON q.id = pub.quote_id AND q.tenant_id = pub.tenant_id
         JOIN opportunities o ON o.id = q.opportunity_id AND o.tenant_id = q.tenant_id
         JOIN clients c ON c.id = o.client_id AND c.tenant_id = o.tenant_id
        WHERE pub.tenant_id = ? AND c.customer_id = ? AND pub.shared_at IS NOT NULL ${publicationId ? 'AND pub.id = ?' : ''}
        ORDER BY pub.shared_at DESC`,
    )
    .all<SharedRow>(...[tenantId, customerId, ...(publicationId ? [publicationId] : [])]);
}

async function stateOf(ctx: AppContext, tenantId: string, r: SharedRow): Promise<{ state: SharedState; canSign: boolean; reason: string | null }> {
  if (r.accepted_publication_id === r.id) return { state: 'accepted', canSign: false, reason: null };
  if (r.status === 'accepted') return { state: 'replaced', canSign: false, reason: 'A different version of this proposal was accepted.' };
  if (r.status !== 'presented' || r.stage === 'won' || r.stage === 'lost') return { state: 'withdrawn', canSign: false, reason: 'ProTech is updating this proposal. Ask them for the latest version.' };
  if (await benchHold(ctx, r.quote_id)) return { state: 'withdrawn', canSign: false, reason: 'ProTech is updating this proposal. Please ask for the latest copy.' };
  const quote = await getQuote(ctx.db, tenantId, r.quote_id);
  const live = quote ? await liveDocument(ctx, tenantId, quote).catch(() => null) : null;
  if (!live || live.fingerprint !== r.fingerprint) return { state: 'replaced', canSign: false, reason: 'This copy was replaced by a newer version.' };
  if (isExpired({ expiresOn: r.expires_on }, todayIn(ctx.config.timeZone, ctx.clock.now()))) return { state: 'expired', canSign: false, reason: `This proposal expired on ${r.expires_on}. Ask ProTech for an updated one.` };
  // Legacy shared copies can predate the option check. Never expose
  // staff findings or allow a conflicting offer to start a new signature.
  if (quote && unsafeOption(quote)) {
    return { state: 'withdrawn', canSign: false, reason: 'ProTech needs to update the options. Please ask for a revised proposal.' };
  }
  const sig = await ctx.db.prepare("SELECT status FROM signature_requests WHERE tenant_id = ? AND publication_id = ? AND status IN ('waiting','signed') LIMIT 1").get(tenantId, r.id) as Row | undefined;
  return { state: sig ? 'signing' : 'open', canSign: true, reason: null };
}

/** Pure recheck when a client returns directly to a signing link. */
export async function canSignPublication(customerId: string, publicationId: string) {
  const { ctx, tenantId } = await os();
  const [row] = await sharedRows(ctx, tenantId, customerId, publicationId);
  return !!row && (await stateOf(ctx, tenantId, row)).canSign;
}

/** The customer's page lists every proposal shared with them (newest first). */
export async function sharedProposalsFor(customerId: string): Promise<SharedProposalSummary[]> {
  const { ctx, tenantId } = await os();
  await syncSignatures({ customerId }).catch(() => 0);
  const rows = await sharedRows(ctx, tenantId, customerId);
  const out: SharedProposalSummary[] = [];
  for (const r of rows) {
    const doc = JSON.parse(r.document) as CustomerDocument;
    out.push({ id: r.id, title: doc.proposal.title || doc.proposal.projectName, number: r.quote_number, version: Number(r.quote_version), totalCents: doc.totals.totalCents, sharedAt: r.shared_at, state: (await stateOf(ctx, tenantId, r)).state });
  }
  return out;
}

export interface DepositInfo {
  label: string;
  amountCents: number;
  due: string;
  instructions: string;
  /** Pay online with Stripe: only when Stripe is set up and the business rule is on (default off). */
  online: boolean;
}

/** Read the exact published copy without triggering signature reconciliation,
 * notifications or client activity. Personal downloads use the same state gate. */
export async function readSharedPublication(ctx: AppContext, tenantId: string, customerId: string, publicationId: string) {
  const [r] = await sharedRows(ctx, tenantId, customerId, publicationId);
  if (!r) throw notFound('This proposal is not on your page.');
  const document = JSON.parse(r.document) as CustomerDocument;
  const s = await stateOf(ctx, tenantId, r);
  if (s.state !== 'accepted' && await benchHold(ctx, r.quote_id)) throw conflict('Please ask ProTech for the latest proposal.', 'cannot_view');
  return { r, document, s };
}

/** One shared proposal for the client: the fixed copy exactly as presented, its state and the deposit. */
export async function sharedProposalDetail(db: Db, customerId: string, publicationId: string) {
  const { ctx, tenantId } = await os();
  await syncSignatures({ customerId }).catch(() => 0);
  const { r, document, s } = await readSharedPublication(ctx, tenantId, customerId, publicationId);
  const rules = await getBusinessRules(db);
  const first = document.paymentSchedule.find((m) => milestoneDueEvent({ id: '', label: m.label, due: m.due }) === 'acceptance' && m.amountCents > 0);
  const deposit: DepositInfo | null = first
    ? { label: first.label, amountCents: first.amountCents, due: first.due, instructions: rules.proposalPricing.depositInstructions, online: s.state === 'accepted' && onlinePaymentsOn(ctx, rules.proposalPricing.clientOnlinePayments) }
    : null;
  const acceptance = s.state === 'accepted' ? ((await getQuote(ctx.db, tenantId, r.quote_id))?.acceptanceSnapshot ?? null) : null;
  return {
    id: r.id,
    number: r.quote_number,
    version: Number(r.quote_version),
    sharedAt: r.shared_at,
    state: s.state,
    canSign: s.canSign,
    reason: s.reason,
    document,
    deposit,
    acceptedAt: acceptance?.acceptedAt ?? null,
    signedBy: acceptance?.approverName ?? null,
  };
}

function onlinePaymentsOn(ctx: AppContext, switchedOn: boolean): boolean {
  return switchedOn && stripeSetup(ctx.config).configured;
}

/** Starts (or reopens) the client's signature on a shared proposal. Returns the private Sign page to open. */
export async function requestSignature(db: Db, req: Request, customerId: string, publicationId: string, opts: { signerName?: string } = {}): Promise<{ signUrl: string | null; accepted: boolean }> {
  const { ctx, tenantId } = await os();
  await syncSignatures({ customerId }).catch(() => 0);
  const [r] = await sharedRows(ctx, tenantId, customerId, publicationId);
  if (!r) throw notFound('This proposal is not on your page.');
  const s = await stateOf(ctx, tenantId, r);
  if (s.state === 'accepted') return { signUrl: null, accepted: true };
  if (!s.canSign) throw conflict(s.reason ?? 'This proposal cannot be signed.', 'cannot_sign');

  const named = opts.signerName?.trim().replace(/\s+/g, ' ').slice(0, 200) || null;
  const existing = await ctx.db.prepare("SELECT * FROM signature_requests WHERE tenant_id = ? AND publication_id = ? AND status IN ('waiting','signed') LIMIT 1").get(tenantId, r.id) as Row | undefined;
  // The client portal lets the client type who signs: a different name means a fresh signing document.
  if (existing && existing.status === 'waiting' && named && named !== String(existing.signer_name)) {
    await ctx.db.prepare("UPDATE signature_requests SET status = 'stale' WHERE id = ?").run(String(existing.id));
  } else if (existing) {
    const url = await db.transaction(async (c) => {
      const [d] = await c.select().from(signDocuments).where(eq(signDocuments.id, String(existing.sign_document_id))).for('update');
      if (!d || !['Sent', 'Viewed'].includes(d.status) || (d.expiresAt && d.expiresAt.getTime() <= Date.now())) return null;
      const [rec] = await c.select().from(signRecipients).where(eq(signRecipients.documentId, d.id));
      if (!rec || rec.status === 'Signed') return null;
      return openPortalSignature(c, d, rec, 'Customer link', req);
    });
    if (url) return { signUrl: new URL(url, 'http://x').pathname, accepted: false };
    await ctx.db.prepare("UPDATE signature_requests SET status = 'stale' WHERE id = ?").run(String(existing.id));
  }

  const document = JSON.parse(r.document) as CustomerDocument;
  const [customer] = await db.select().from(customers).where(eq(customers.id, customerId));
  const signerName = named ?? (r.contact || customer?.displayName || r.client_name).trim().slice(0, 200);
  const email = customer?.email?.trim().toLowerCase() || '';
  const { bytes, pageCount } = await proposalPdf(document);
  const key = await storeFile(bytes);
  const today = todayIn(ctx.config.timeZone, ctx.clock.now());
  const days = Math.max(1, Math.min(365, daysBetween(today, r.expires_on) + 1));
  const title = `Proposal ${r.quote_number} v${r.quote_version}: ${document.proposal.title || document.proposal.projectName}`.slice(0, 200);
  const { url, documentId } = await db.transaction(async (c) => {
    const [d] = await c.insert(signDocuments).values({
      title, status: 'Sent', originalKey: key, originalHash: hash(bytes), originalName: `proposal-${r.quote_number}-v${r.quote_version}.pdf`,
      preparedKey: key, preparedHash: hash(bytes), pageCount, sequential: false, expirationDays: days,
      message: 'Review your proposal, then sign on the last page. After signing, return to your ProTech page for the deposit details.',
      sentAt: new Date(), expiresAt: new Date(Date.now() + days * 86_400_000), customerId, createdById: null,
    }).returning();
    const rid = signId();
    const [rec] = await c.insert(signRecipients).values({ id: rid, documentId: d!.id, name: signerName, email: EMAIL.test(email) ? email : PLACEHOLDER(rid), role: 'Client', signingOrder: 1 }).returning();
    for (const [type, box] of Object.entries(ACCEPTANCE_FIELDS) as Array<[keyof typeof ACCEPTANCE_FIELDS, (typeof ACCEPTANCE_FIELDS)[keyof typeof ACCEPTANCE_FIELDS]]>) {
      const fid = signId();
      await c.insert(signFields).values({ id: fid, documentId: d!.id, recipientId: rid, data: { id: fid, recipientId: rid, type, page: pageCount, ...box, required: true, label: type === 'signature' ? 'Signature' : type === 'name' ? 'Name' : 'Date' } });
    }
    await signAudit(c, d!, 'Document uploaded', 'ProTech OS', req, `Made from shared proposal ${r.quote_number} v${r.quote_version} (fixed copy ${r.fingerprint}).`);
    await signAudit(c, d!, 'Sent', 'Customer link', req, 'Opened by the client from their private ProTech page; nothing was emailed.');
    return { url: await openPortalSignature(c, d!, rec!, 'Customer link', req), documentId: d!.id };
  });
  await ctx.db
    .prepare("INSERT INTO signature_requests (id, tenant_id, publication_id, quote_id, customer_id, sign_document_id, signer_name, status, created_at) VALUES (?,?,?,?,?,?,?,'waiting',?)")
    .run(newId('sig'), tenantId, r.id, r.quote_id, customerId, documentId, signerName, new Date().toISOString());
  return { signUrl: new URL(url, 'http://x').pathname, accepted: false };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Finishes signatures whose Sign document is complete: the proposal becomes Accepted (with the Sign document as
 * proof), its project is created, and the job and equipment list follow (handOffProject). Declined, voided or
 * expired documents close their request. Runs when Sign reports a finished document and whenever the client page
 * loads, so nothing is lost if one run fails.
 */
export async function syncSignatures(filter: { documentId?: string; customerId?: string } = {}): Promise<number> {
  const { ctx, tenantId } = await os();
  const rows = await ctx.db
    .prepare(`SELECT * FROM signature_requests WHERE tenant_id = ? AND status IN ('waiting','signed') ${filter.documentId ? 'AND sign_document_id = ?' : ''} ${filter.customerId ? 'AND customer_id = ?' : ''}`)
    .all<Row>(...[tenantId, ...(filter.documentId ? [filter.documentId] : []), ...(filter.customerId ? [filter.customerId] : [])]);
  let accepted = 0;
  for (const s of rows) {
    const doc = await ctx.db.prepare('SELECT status, completed_at, expires_at FROM sign.documents WHERE id = ?').get(String(s.sign_document_id)) as Row | undefined;
    if (!doc) continue;
    if (['Declined', 'Voided'].includes(String(doc.status)) || (doc.status !== 'Completed' && doc.expires_at && new Date(String(doc.expires_at)).getTime() <= Date.now())) {
      await ctx.db.prepare("UPDATE signature_requests SET status = 'declined', completed_at = ? WHERE id = ?").run(new Date().toISOString(), String(s.id));
      continue;
    }
    if (doc.status !== 'Completed') continue;
    const signedAt = new Date(String(doc.completed_at ?? new Date().toISOString())).toISOString();
    const principal = systemPrincipal(tenantId, 'Client e-signature');
    try {
      await ctx.db.prepare("UPDATE signature_requests SET status = 'signed', completed_at = ? WHERE id = ? AND status = 'waiting'").run(signedAt, String(s.id));
      await acceptBySignature(ctx, principal, String(s.publication_id), { signerName: String(s.signer_name), signDocumentId: String(s.sign_document_id), signedAt });
      let project = await projectForQuote(ctx.db, tenantId, String(s.quote_id));
      if (!project) {
        const t = await ctx.db.prepare('SELECT revision FROM tenants WHERE id = ?').get(tenantId) as { revision: number };
        await executeCommand(ctx, principal, { command: { type: 'opportunity.win', quoteId: String(s.quote_id) }, revision: Number(t.revision) });
        project = await projectForQuote(ctx.db, tenantId, String(s.quote_id));
      }
      if (project) await handOffProject(ctx, tenantId, project.id, { method: 'e_signature', actorName: 'Client e-signature', signerName: String(s.signer_name) });
      await ctx.db.prepare("UPDATE signature_requests SET status = 'accepted' WHERE id = ?").run(String(s.id));
      accepted++;
      // AUT-010: the job set-up automation (deposit invoice for Ben, notifications); never throws.
      await emitQuoteAccepted({ quoteId: String(s.quote_id), method: 'e_signature', actorName: 'Client e-signature', signerName: String(s.signer_name) });
    } catch (err) {
      // A stale copy (the proposal changed after sharing) cannot be accepted: the person sees it on the proposal.
      const code = (err as { code?: string }).code;
      if (code === 'snapshot_stale' || code === 'quote_accepted' || code === 'opportunity_closed') {
        await ctx.db.prepare("UPDATE signature_requests SET status = 'stale' WHERE id = ?").run(String(s.id));
      }
      ctx.log.warn('proposals.signature_sync_failed', { id: String(s.id), code: code ?? null, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return accepted;
}

/** Who may (re)create the customer's link while sharing: creating the first link needs Proposals "edit";
 *  replacing a working link (the old one stops) needs Proposals or Customers "manage". */
function canReplaceLink(p: CorePrincipal): boolean {
  return p.isAdmin || atLeast(p.access.proposals ?? 'none', 'manage') || atLeast(p.access.crm ?? 'none', 'manage');
}

/**
 * Shares a proposal with its client: presents the saved proposal (a fixed copy), marks the copy as shown on the
 * customer's page, and returns the page link to copy when one is made. Refused while a pricing rule that must
 * hold for clients (validity, discount, one recommended plan, one extra-parts line) is not met.
 */
export async function shareProposal(db: Db, req: Request, p: CorePrincipal, quoteId: string, opts: { newLink: boolean; customerLink?: boolean }) {
  if (p.via !== 'session' || !await isOperationsOwner(db, p)) throw forbidden('Only the signed-in owner can share a proposal.');
  const { ctx, tenantId } = await os();
  const principal = fieldlinePrincipal(p, tenantId);
  const quote = await getQuote(ctx.db, tenantId, quoteId);
  if (!quote) throw notFound('Proposal not found.');
  if (quote.importedFrom === 'dtools') throw conflict(IMPORTED_READ_ONLY, 'quote_imported');
  if (quote.status === 'accepted') throw conflict('This proposal is already accepted.', 'quote_accepted');
  const rules = await getBusinessRules(db);
  // Validity counts from the day the proposal is presented (today, or when it already was).
  const presented = quote.status === 'presented'
    ? (await ctx.db.prepare('SELECT MAX(created_at) AS at FROM publications WHERE tenant_id = ? AND quote_id = ?').get(tenantId, quoteId) as Row | undefined)?.at
    : null;
  const today = presented ? todayIn(ctx.config.timeZone, new Date(String(presented))) : todayIn(ctx.config.timeZone, ctx.clock.now());
  const blocking = checkPricingRules(contentOf(quote), rules, { today, expiresOn: quote.expiresOn, totals: calculateQuote(contentOf(quote)) }).filter((i) => i.blocking);
  if (blocking.length) throw conflict(`Fix this before sharing: ${blocking[0]!.message}`, 'pricing_rules');

  await linkClientsToCustomers(ctx, tenantId, db).catch(() => undefined);
  const ref = await ctx.db.prepare('SELECT c.customer_id, c.name FROM quotes q JOIN opportunities o ON o.id = q.opportunity_id JOIN clients c ON c.id = o.client_id WHERE q.tenant_id = ? AND q.id = ?').get(tenantId, quoteId) as Row;
  const customerId = (ref?.customer_id as string | null) ?? null;
  if (!customerId) throw conflict('This client is not linked to a CRM customer yet (it is waiting in Customers → Review). Link it first.', 'no_customer');

  const live = await liveDocument(ctx, tenantId, quote);
  const published = await publish(ctx, principal, { quoteId, expectedFingerprint: live.fingerprint, action: 'present' });
  const pubId = published.publication.id;
  const now = new Date().toISOString();
  const first = await ctx.db.prepare("UPDATE publications SET shared_at = ?, shared_by = ? WHERE tenant_id = ? AND id = ? AND shared_at IS NULL").run(now, p.name, tenantId, pubId);
  if (first.changes) {
    await addTimeline(db, opts.customerLink === false
      ? { customerId, kind: 'proposal', module: 'proposals', sourceRef: `shared:${pubId}`, title: `Proposal ${quote.number} v${quote.version} put on the client portal`, body: `By ${p.name}.`, actorUserId: p.userId }
      : { customerId, kind: 'proposal', module: 'proposals', sourceRef: `shared:${pubId}`, title: `Proposal ${quote.number} v${quote.version} shared on the customer's page`, body: `Shared by ${p.name}. Nothing was emailed.`, actorUserId: p.userId });
  }

  // The client portal (server/proposals/portal) sends its own per-job link and does not make a customer link.
  if (opts.customerLink === false) return { publicationId: pubId, customerId, linkUrl: null, linkActive: await hasActiveCustomerLink(db, customerId), revision: published.revision };
  const active = await hasActiveCustomerLink(db, customerId);
  let url: string | null = null;
  if (!active || opts.newLink) {
    if (active && !canReplaceLink(p)) throw forbidden('Making a new link stops the old one; only managers can do that. Copy the link from the customer page instead.');
    const token = await issueCustomerLink(db, customerId, p.userId);
    const base = env().APP_URL ?? `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;
    url = `${base}/c/${token}`;
  }
  return { publicationId: pubId, customerId, linkUrl: url, linkActive: true, revision: published.revision };
}

/** Sharing state for the editor: which copies are on the customer's page and the signature status. */
export async function sharingStatus(quoteId: string) {
  const { ctx, tenantId } = await os();
  await syncSignatures().catch(() => 0);
  return storedSharingStatus(ctx, tenantId, quoteId);
}

/** Pure lookup for agents. The editor's sync can accept a quote and create a job. */
export async function storedSharingStatus(ctx: AppContext, tenantId: string, quoteId: string) {
  const rows = await ctx.db
    .prepare(`SELECT pub.id, pub.shared_at, pub.shared_by, pub.fingerprint, s.status AS signature, s.signer_name, s.sign_document_id
                FROM publications pub LEFT JOIN signature_requests s ON s.tenant_id = pub.tenant_id AND s.publication_id = pub.id AND s.status <> 'stale'
               WHERE pub.tenant_id = ? AND pub.quote_id = ? AND pub.shared_at IS NOT NULL ORDER BY pub.shared_at DESC`)
    .all<Row>(tenantId, quoteId);
  const ref = await ctx.db.prepare('SELECT c.customer_id FROM quotes q JOIN opportunities o ON o.id = q.opportunity_id JOIN clients c ON c.id = o.client_id WHERE q.tenant_id = ? AND q.id = ?').get(tenantId, quoteId) as Row | undefined;
  return {
    customerId: (ref?.customer_id as string | null) ?? null,
    shared: rows.map((r) => ({ publicationId: String(r.id), sharedAt: String(r.shared_at), sharedBy: String(r.shared_by ?? ''), signature: (r.signature as string | null) ?? null, signerName: (r.signer_name as string | null) ?? null, signDocumentId: (r.sign_document_id as string | null) ?? null })),
  };
}

/** Stripe checkout for the deposit, from the client's page: only when switched on and set up. */
export async function depositCheckout(db: Db, customerId: string, publicationId: string) {
  const { ctx, tenantId } = await os();
  const detail = await sharedProposalDetail(db, customerId, publicationId);
  if (detail.state !== 'accepted' || !detail.deposit?.online) throw conflict('Online payment is not available for this proposal. Please follow the deposit instructions.', 'payments_off');
  const [r] = await sharedRows(ctx, tenantId, customerId, publicationId);
  const project = await projectForQuote(ctx.db, tenantId, r!.quote_id);
  if (!project) throw conflict('The project is still being set up. Try again in a minute.', 'not_ready');
  const milestone = project.paymentSchedule.find((m) => milestoneDueEvent(m) === 'acceptance');
  if (!milestone) throw conflict('This proposal has no deposit.', 'no_deposit');
  const principal = systemPrincipal(tenantId, 'Client deposit');
  const request = await createPaymentRequest(ctx, principal, { projectId: project.id, milestone: milestone.id });
  const checkout = await startCheckout(ctx, principal, request.request.id);
  return { clientSecret: checkout.clientSecret, publishableKey: checkout.publishableKey };
}

