import { calculateQuote } from '@shared/proposals/calc';
import { summaryAllowances } from '@shared/proposals/document';
import { flagSignedServiceReview, linkSignedServices, markServiceChoice } from '../../service/service-choices';
// Proposals through the client portal (CLP-010..028):
//  - "Send to client": presents the proposal (Share with the client, FLD-116), puts it on the job's portal, and
//    emails / texts the client a short message with the link (held unless switched on), or the person copies it.
//  - The client's page: the fixed copy, optional items and alternates they can tick (the total follows), the service
//    plan, then Accept → sign (ProTech Sign's own signing, inline) → pay the deposit (P1's invoice pay link).
//  - Choices that differ from what was presented become a new presented copy of the same proposal (the client's
//    choices), so the accepted snapshot is exactly what they accepted and the contract total follows (FLD-119/120).
import { unsafeOption } from '../../engineering/options';
import type { Request } from 'express';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { applyChoices, ChoiceError, choicesView, priceChoices, sameChoices, type ClientChoices } from '@shared/proposals/client-choices';
import type { CustomerDocument } from '@shared/proposals/document';
import { clientSends, contacts, customers, type ClientDocument } from '@shared/schema';
import type { Principal as CorePrincipal } from '../../access/permissions';
import { getDb, type Db } from '../../db';
import { badRequest, conflict, notFound } from '../../lib/http';
import { getBusinessRules } from '../../rules/store';
import { localDate } from '../../lifecycle/store';
import { customerConflict, requireSignedCustomer } from '../../money/identity';
import { invoicePayUrl, issueInvoice } from '../../money/invoices-api';
import { createMilestoneSchedule, getSchedule } from '../../money/milestones';
import { getAcceptedPaymentSchedule, onProposalAccepted } from '../os/accepted';
import { ensureJobForQuote } from '../os/actions';
import { requestSignature, sharedProposalDetail, shareProposal } from '../os/client-link';
import { os, systemPrincipal } from '../os/context';
import { benchHold, fingerprintOf, liveDocument, publish } from '../services/publications';
import { contentOf, getQuote, getTenant } from '../services/repo';
import { executeMutation } from '../services/workspace';
import type { AppContext, Principal } from '../context';
import { documentPayment } from './settlement';
import { requireOpenBalance } from '../../money/settlement';
import { documentStatus, findDocument, notifyStep, recordView, timeline, updateDocument, upsertDocument } from './documents';
import { deliverySummary, firstName, recordCopiedLink, sendReview, sendThanks } from './outbound';
import { fillMessage, getPortalSettings } from './settings';
import { portalFor, portalUrl } from './tokens';
import type { ClientPortal } from '@shared/schema';

type Row = Record<string, unknown>;
const money = (c: number) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

async function run(ctx: AppContext, principal: Principal, command: Record<string, unknown>) {
  const t = await getTenant(ctx.db, principal.tenantId);
  return (await executeMutation(ctx, principal, { command, revision: Number(t.revision) })).selectedId;
}

/** Who the proposal can go to: the customer's own email and mobile, and each contact's. */
export async function recipientsFor(db: Db, customerId: string | null) {
  if (!customerId) return [];
  const [c] = await db.select().from(customers).where(eq(customers.id, customerId));
  const people = await db.select().from(contacts).where(eq(contacts.customerId, customerId)).orderBy(asc(contacts.createdAt));
  const out: Array<{ name: string; email: string | null; phone: string | null; primary: boolean }> = [];
  if (c) out.push({ name: c.displayName, email: c.email ?? null, phone: c.mobile ?? c.phone ?? null, primary: true });
  for (const p of people) {
    if (out.some((o) => (p.email && o.email?.toLowerCase() === p.email.toLowerCase()) && (!p.mobile && !p.phone))) continue;
    out.push({ name: p.name, email: p.email ?? null, phone: p.mobile ?? p.phone ?? null, primary: p.isPrimary });
  }
  return out;
}

interface QuoteRef { quoteId: string; number: string; version: number; title: string; customerId: string | null; contact: string; clientName: string }

async function quoteRef(quoteId: string): Promise<QuoteRef> {
  const { ctx, tenantId } = await os();
  const q = await getQuote(ctx.db, tenantId, quoteId);
  if (!q) throw notFound('Proposal not found.');
  const r = await ctx.db.prepare('SELECT o.name AS opp, c.customer_id, c.contact, c.name AS client_name FROM opportunities o JOIN clients c ON c.id = o.client_id WHERE o.tenant_id = ? AND o.id = ?').get(tenantId, q.opportunityId) as Row | undefined;
  return { quoteId, number: q.number, version: q.version, title: q.title || String(r?.opp ?? 'Proposal'), customerId: (r?.customer_id as string | null) ?? null, contact: String(r?.contact ?? ''), clientName: String(r?.client_name ?? '') };
}

const proposalTitle = (q: QuoteRef) => `Proposal ${q.number} v${q.version}: ${q.title}`;

export interface SendInput { reviewed?: string[]; message?: string; emails: string[]; phones: string[] }

/**
 * "Send to client" (and "Copy link", which sends nothing): presents and shares the proposal, puts it on the job's
 * portal, and emails / texts the link. Each email or text is sent, or held with the reason.
 */
export async function sendProposal(db: Db, req: Request, p: CorePrincipal, quoteId: string, input: SendInput & { mode: 'send' | 'link' }) {
  if (input.mode === 'send' && !input.emails.length && !input.phones.length) throw badRequest('Choose at least one email address or mobile number.');
  const shared = await shareProposal(db, req, p, quoteId, { newLink: false, customerLink: false });
  const { coreProjectId: jobId } = await ensureJobForQuote(db, p, quoteId);
  const { token } = await portalFor(db, jobId, shared.customerId, p.userId);
  const url = portalUrl(token, req, `/proposals/${shared.publicationId}`);
  const q = await quoteRef(quoteId);
  let doc = await upsertDocument(db, { kind: 'proposal', refId: quoteId, jobId, customerId: shared.customerId, title: proposalTitle(q) });
  const settings = await getPortalSettings(db);
  if (input.mode === 'link') {
    await recordCopiedLink(db, doc, p.userId);
    return { url, sends: [], document: documentStatus(doc) };
  }
  const name = firstName(q.contact || q.clientName);
  const message = fillMessage(input.message?.trim() || settings.proposalMessage, { firstName: name, name: q.contact || q.clientName, title: q.title, number: q.number });
  const sends = await sendReview(db, settings, doc, p.userId, input, {
    subject: `Your proposal from ProTech Audio & Video: ${q.title}`, message, url, buttonLabel: 'View your proposal',
    text: `${name ? `Hi ${name}, y` : 'Y'}our proposal from ProTech Audio & Video is ready: ${url}`,
  });
  const stamp = sends[0]!.id;
  doc = (await findDocument(db, 'proposal', quoteId))!;
  const summary = sends.map((s) => `${s.channel === 'email' ? 'email' : 'text'} to ${s.recipient}: ${s.status}${s.status === 'held' || s.status === 'failed' || s.status === 'skipped' ? ` (${s.detail})` : ''}`).join('; ');
  await timeline(db, doc, `sent:${stamp}`, `${proposalTitle(q)} ${deliverySummary(sends)}`, summary, p.userId);
  return { url, sends: sends.map(sendView), document: documentStatus(doc) };
}

export const sendView = (s: { id: string; channel: string; recipient: string | null; status: string; detail: string | null; reminder: boolean; createdAt: Date }) => ({
  id: s.id, channel: s.channel, recipient: s.recipient, status: s.status, detail: s.detail, reminder: s.reminder, createdAt: s.createdAt.toISOString(),
});

// ---------------------------------------------------------------------------------------------------------------
// The client's proposal page
// ---------------------------------------------------------------------------------------------------------------

/** The proposal document behind a publication, only when it belongs to this portal's job. */
export async function documentForPublication(db: Db, portal: ClientPortal, publicationId: string): Promise<{ doc: ClientDocument; quoteId: string }> {
  const { ctx, tenantId } = await os();
  const pub = await ctx.db.prepare('SELECT quote_id FROM publications WHERE tenant_id = ? AND id = ? AND shared_at IS NOT NULL').get(tenantId, publicationId) as Row | undefined;
  const doc = pub ? await findDocument(db, 'proposal', String(pub.quote_id)) : null;
  if (!doc || doc.jobId !== portal.jobId || !doc.customerId || doc.customerId !== portal.customerId) throw notFound('This proposal is not on your page.');
  return { doc, quoteId: String(pub!.quote_id) };
}

const reviewRequired = 'Please review the proposal before continuing.';
type SharedDetail = Awaited<ReturnType<typeof sharedProposalDetail>>;

function signingReason(detail: SharedDetail, submitting = false) {
  if (detail.canSign) return null;
  if (detail.state === 'replaced' || detail.state === 'withdrawn') {
    return submitting ? reviewRequired : 'This proposal is unavailable for signing. Please contact ProTech.';
  }
  return detail.reason;
}

/** Follow shared links on reads only. The job and customer are checked before this
 * lookup. Never redirect price, acceptance, deposit or signing requests made
 * against an earlier copy. Those require the exact id returned to the reader.
 *
 * A restored offer can reuse an old publication, so timestamps alone cannot
 * identify the current one. The accepted record is authoritative after signing.
 */
async function linkedProposal(db: Db, ctx: AppContext, tenantId: string, customerId: string, quoteId: string, publicationId: string) {
  const original = await sharedProposalDetail(db, customerId, publicationId);
  if (original.state !== 'replaced') return original;
  const quote = await getQuote(ctx.db, tenantId, quoteId);
  let current: Row | undefined;
  if (quote?.status === 'accepted' && quote.acceptedPublicationId) {
    current = await ctx.db.prepare(
      'SELECT id FROM publications WHERE tenant_id = ? AND quote_id = ? AND shared_at IS NOT NULL AND id = ?',
    ).get(tenantId, quoteId, quote.acceptedPublicationId) as Row | undefined;
  } else if (quote?.status === 'presented') {
    const live = await liveDocument(ctx, tenantId, quote).catch(() => null);
    if (!live) return original;
    current = await ctx.db.prepare(
      'SELECT id FROM publications WHERE tenant_id = ? AND quote_id = ? AND shared_at IS NOT NULL AND fingerprint = ?',
    ).get(tenantId, quoteId, live.fingerprint) as Row | undefined;
  }
  if (!current || current.id === original.id) return original;
  // Re-check the customer, actual state, and signature on the resolved copy.
  // Do not chase a second link if the owner published during this read.
  return sharedProposalDetail(db, customerId, String(current.id));
}

// Choice keys are positional. Match the exact offered copy again when loading
// the lines, including under the write lock before any reopen or save.
export async function selectableQuote(ctx: AppContext, tenantId: string, quoteId: string, offered: CustomerDocument) {
  const quote = await getQuote(ctx.db, tenantId, quoteId);
  if (!quote || quote.status !== 'presented' || unsafeOption(quote) || await benchHold(ctx,quoteId) ||
      (await liveDocument(ctx, tenantId, quote)).fingerprint !== fingerprintOf(offered)) {
    throw conflict(reviewRequired, 'cannot_change');
  }
  return quote;
}

export async function portalProposal(db: Db, portal: ClientPortal, publicationId: string) {
  const { ctx, tenantId } = await os();
  const { doc, quoteId } = await documentForPublication(db, portal, publicationId);
  const detail = await linkedProposal(db, ctx, tenantId, doc.customerId!, quoteId, publicationId);
  const offered = detail.canSign
    ? contentOf(await selectableQuote(ctx, tenantId, quoteId, detail.document))
    : null;
  const fresh = (await findDocument(db, 'proposal', quoteId))!;
  return {
    ...detail,
    reason: signingReason(detail),
    choices: offered ? choicesView(offered) : null,
    // Enrich this view only. Never change the published copy or its signature fingerprint.
    document: offered ? { ...detail.document, allowances: summaryAllowances(offered, calculateQuote(offered)) } : detail.document,
    deposit: detail.deposit ? { label: detail.deposit.label, amountCents: detail.deposit.amountCents, due: detail.deposit.due, instructions: detail.deposit.instructions } : null,
    payment: detail.state === 'accepted' ? await documentPayment(db, fresh, detail.deposit?.amountCents) : null,
  };
}

export async function viewProposal(db: Db, portal: ClientPortal, publicationId: string, staff: boolean) {
  const { doc } = await documentForPublication(db, portal, publicationId);
  await recordView(db, doc, { staff });
}

export function checkChoices(input: unknown): ClientChoices {
  const c = input as ClientChoices;
  if (!c || !Array.isArray(c.options) || c.options.length > 400 || c.options.some((k) => typeof k !== 'string' || !/^o\d{1,4}$/.test(k))) throw badRequest('Those choices are not valid.');
  if (c.plan !== null && (typeof c.plan !== 'string' || !/^p\d{1,3}$/.test(c.plan))) throw badRequest('That service plan is not valid.');
  if (c.monitoring != null && (typeof c.monitoring !== 'string' || !/^p\d{1,3}$/.test(c.monitoring))) throw badRequest('Invalid monitoring choice.');
  if (c.cadence !== undefined && !['monthly','annual'].includes(c.cadence)) throw badRequest('Invalid billing frequency.');
  return { options: [...new Set(c.options)], plan: c.plan, monitoring:c.monitoring??null, cadence:c.cadence??'annual' };
}

/** Totals and payment schedule for the client's ticks, as they tick. */
export async function priceProposal(db: Db, portal: ClientPortal, publicationId: string, raw: unknown) {
  const { ctx, tenantId } = await os();
  const { doc, quoteId } = await documentForPublication(db, portal, publicationId);
  const detail = await sharedProposalDetail(db, doc.customerId!, publicationId);
  if (!detail.canSign) throw conflict(signingReason(detail, true) ?? 'This proposal can no longer change.', 'cannot_change');
  const quote = await selectableQuote(ctx, tenantId, quoteId, detail.document);
  try {
    return priceChoices(contentOf(quote), checkChoices(raw), await getBusinessRules(db));
  } catch (e) {
    if (e instanceof ChoiceError) throw badRequest(e.message, 'invalid_choice');
    throw e;
  }
}

/**
 * The client's choices become the presented copy: the proposal is reopened, its options and plan set as chosen
 * (rule lines re-priced), presented again and shown on the portal. Returns the new copy's id.
 */
async function applyClientChoices(db: Db, d: ClientDocument, quoteId: string, choices: ClientChoices, offered: CustomerDocument): Promise<string> {
  const { ctx, tenantId } = await os();
  const principal = systemPrincipal(tenantId, 'Client choices');
  principal.scopes.push('client-choices');
  const rules = await getBusinessRules(db);
  const { id, live } = await ctx.db.transaction(async () => {
    const quote = await selectableQuote(ctx, tenantId, quoteId, offered);
    const next = applyChoices(contentOf(quote), choices, rules);
    if (unsafeOption(next)) throw conflict('Please ask ProTech for a revised proposal.', 'cannot_change');
    await run(ctx, principal, { type: 'quote.transition', quoteId, to: 'open' });
    await run(ctx, principal, { type: 'quote.save', quoteId, patch: { lines: next.lines, supportPlans: next.supportPlans } });
    const saved = (await getQuote(ctx.db, tenantId, quoteId))!;
    const live = await liveDocument(ctx, tenantId, saved);
    const published = await publish(ctx, principal, { quoteId, expectedFingerprint: live.fingerprint, action: 'present' }, true);
    const id = published.publication.id;
    await ctx.db.prepare('UPDATE publications SET shared_at = ?, shared_by = ? WHERE tenant_id = ? AND id = ? AND shared_at IS NULL').run(new Date().toISOString(), 'Client choices', tenantId, id);
    return { id, live };
  });
  const picked = live.document.options.length;
  await timeline(db, d, `choices:${id}`, `The client chose their options on ${d.title}`, `New total ${money(live.document.totals.totalCents)}${picked ? `; ${picked} option${picked === 1 ? '' : 's'} left out` : ''}.`);
  return id;
}

/**
 * "Accept and sign": applies the client's choices when they changed anything, then opens ProTech Sign's signature for
 * that exact copy (signed by the name the client typed). The client signs inline with Sign's own endpoint.
 */
export async function acceptProposal(db: Db, req: Request, portal: ClientPortal, publicationId: string, input: { choices?: unknown; signerName: string }) {
  const { ctx, tenantId } = await os();
  const { doc, quoteId } = await documentForPublication(db, portal, publicationId);
  const detail = await sharedProposalDetail(db, doc.customerId!, publicationId);
  if (detail.state === 'accepted') return { publicationId, signToken: null, accepted: true };
  if (!detail.canSign) throw conflict(signingReason(detail, true) ?? 'This proposal cannot be accepted.', 'cannot_sign');
  const quote = await selectableQuote(ctx, tenantId, quoteId, detail.document);
  let target = publicationId;
  if (input.choices !== undefined) {
    const wanted = checkChoices(input.choices);
    if (!sameChoices(choicesView(contentOf(quote)).current, wanted)) {
      try {
        target = await applyClientChoices(db, doc, quoteId, wanted, detail.document);
      } catch (e) {
        if (e instanceof ChoiceError) throw badRequest(e.message, 'invalid_choice');
        throw e;
      }
    }
  }
  if (input.choices!==undefined && quote.supportPlans.length) {
    await markServiceChoice(db,target,doc.jobId,doc.customerId!);
  }
  const signed = await requestSignature(db, req, doc.customerId!, target, { signerName: input.signerName });
  if (signed.accepted || !signed.signUrl) return { publicationId: target, signToken: null, accepted: true };
  return { publicationId: target, signToken: signed.signUrl.slice('/sign/'.length), accepted: false };
}

// ---------------------------------------------------------------------------------------------------------------
// The deposit (P1's invoice and pay page)
// ---------------------------------------------------------------------------------------------------------------

/**
 * The deposit invoice for an accepted proposal: the job's acceptance milestone (MNY-010, made from the accepted
 * schedule), issued once (source key "milestone:<id>", the same key milestone invoicing uses) and its pay link.
 */
export async function ensureDepositInvoice(db: Db, d: ClientDocument): Promise<{ invoiceId: string; payUrl: string }> {
  if (d.kind !== 'proposal' || !d.acceptedAt || d.declinedAt) throw customerConflict();
  await requireSignedCustomer(db, d.jobId, d.customerId, d.refId);
  const target = { kind: 'deposit', jobId: d.jobId, customerId: d.customerId, quoteId: d.refId, changeOrderId: null };
  if (d.invoiceId) return { invoiceId: d.invoiceId, payUrl: await invoicePayUrl(db, d.invoiceId, target) };
  let { schedule, milestones } = await getSchedule(db, d.jobId);
  if (!schedule) {
    const accepted = await getAcceptedPaymentSchedule(db, d.jobId);
    if (!accepted?.paymentSchedule.some(m => m.dueEvent === 'acceptance')) throw conflict('This proposal has no deposit.', 'no_deposit');
    // Recover a missing handoff under the same job lock and source key used by the worker.
    ({ schedule, milestones } = await createMilestoneSchedule(db, d.jobId, {
      terms: 'proposal', acceptedOn: localDate(new Date(accepted.acceptedAt)), userId: null,
    }));
  }
  const m = milestones.find(item => item.trigger === 'acceptance');
  if (!m) throw conflict('This proposal has no deposit.', 'no_deposit');
  const { amountCents, label } = m;
  if (amountCents <= 0) throw conflict('Nothing is due on acceptance.', 'no_deposit');
  const issued = await issueInvoice(db, {
    sourceKey: `milestone:${m.id}`, kind: 'deposit', jobId: d.jobId, customerId: d.customerId,
    label: `${label}: ${d.title}`.slice(0, 200), amountCents, dueDate: localDate(), milestoneId: m.id, autoSend: false,
  });
  const payUrl = await invoicePayUrl(db, issued.invoiceId, { ...target, milestoneId: m.id });
  await updateDocument(db, d.id, { invoiceId: issued.invoiceId });
  return { invoiceId: issued.invoiceId, payUrl };
}

export async function proposalDeposit(db: Db, portal: ClientPortal, publicationId: string) {
  const { quoteId } = await documentForPublication(db, portal, publicationId);
  const d = (await findDocument(db, 'proposal', quoteId))!;
  const detail = await sharedProposalDetail(db, d.customerId!, publicationId);
  if (detail.state !== 'accepted') throw conflict('Accept and sign the proposal first.', 'not_accepted');
  if (!detail.deposit) throw conflict('This proposal has no deposit.', 'no_deposit');
  try {
    if (!d.invoiceId) requireOpenBalance(await documentPayment(db, d, detail.deposit.amountCents));
    const result = await ensureDepositInvoice(db, d);
    requireOpenBalance(await documentPayment(db, { ...d, invoiceId: result.invoiceId }, detail.deposit.amountCents));
    return result;
  } catch (e) {
    if ((e as { status?: number }).status) throw e;
    throw conflict('Online payment is not available yet. Please follow the deposit instructions on this page.', 'payments_unavailable');
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Acceptance: Ben is told, the timeline shows it, the deposit invoice is issued and the client gets a thank-you
// ---------------------------------------------------------------------------------------------------------------

onProposalAccepted(async (e) => {
  const db = getDb();
  await requireSignedCustomer(db, e.coreProjectId, e.customerId, e.proposal.quoteId);
  const d = await findDocument(db, 'proposal', e.proposal.quoteId);
  if (d && (d.customerId !== e.customerId || d.jobId !== e.coreProjectId)) throw customerConflict();
  try {
    await linkSignedServices(db,e);
  } catch {
    console.warn('[service] Signed choice needs review',e.proposal.quoteId);
    await flagSignedServiceReview(db,e).catch(()=>console.warn('[service] Review queue unavailable',e.proposal.quoteId));
  }
  if (!d || d.acceptedAt) return;
  const at = new Date(e.acceptedAt);
  const doc = await updateDocument(db, d.id, { acceptedAt: at, signedAt: e.method === 'e_signature' ? at : null, signerName: e.signerName || null, jobId: e.coreProjectId });
  const how = e.method === 'e_signature' ? `Signed by ${e.signerName} with ProTech Sign` : 'Approval recorded in ProTech OS';
  await timeline(db, doc, 'accepted', `${doc.title} accepted`, `${how}. Contract ${money(e.totalCents)}.`);
  await notifyStep(db, doc, 'signed', `${how}. Contract ${money(e.totalCents)}.`);
  if (e.method !== 'e_signature') return;
  let payUrl: string | null = null;
  try {
    if (e.paymentSchedule.some(m => m.dueEvent === 'acceptance' && m.amountCents > 0)) payUrl = (await ensureDepositInvoice(db, doc)).payUrl;
  } catch (err) {
    console.warn('[client-portal] deposit invoice not issued', err instanceof Error ? err.message : err);
  }
  await thankYou(db, doc, payUrl).catch((err) => console.warn('[client-portal] thank-you not sent', err instanceof Error ? err.message : err));
});

/** "Thank you" email after signing, with the portal link (and the deposit to pay there). Held like every email. */
async function thankYou(db: Db, d: ClientDocument, payUrl: string | null) {
  const settings = await getPortalSettings(db);
  const [last] = await db.select().from(clientSends).where(and(eq(clientSends.documentId, d.id), eq(clientSends.channel, 'email'), eq(clientSends.reminder, false))).orderBy(desc(clientSends.createdAt)).limit(1);
  if (!last?.recipient || last.status !== 'sent' || !last.providerId?.trim() || !last.sentById ||
      !(await recipientsFor(db, d.customerId)).some(r => r.email?.trim().toLowerCase() === last.recipient!.trim().toLowerCase())) return;
  const { token } = await portalFor(db, d.jobId, d.customerId, null);
  const url = portalUrl(token);
  const message = `Thank you! ${d.title} is accepted and signed. Your signed copy is on your ProTech page${payUrl ? ', where you can also pay the deposit by card or bank transfer' : ''}.\n\nBen\nProTech Audio & Video`;
  await sendThanks(db, settings, d, { to: last.recipient, subject: `Thank you: ${d.title}`, message, url, buttonLabel: payUrl ? 'Pay the deposit' : 'Open your page' });
}

export { documentStatus };
export type { CustomerDocument };
