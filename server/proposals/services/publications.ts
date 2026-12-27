import { estimateReview, expireConstructionReview, openEstimateReview, requireEstimateReview, requestEstimateReview } from '../consultations/presentation-review';
import { withOriginals } from '../os/originals';
import { holdCategory, quoteGate } from '../../engineering/design-holds';
import { z } from 'zod';
import { LIMITS } from '@shared/proposals/constants';
import { calculateQuote } from '@shared/proposals/calc';
import { PENDING_EQUIPMENT_MESSAGE } from '@shared/proposals/pricing-rules';
import { buildCustomerDocument, canonicalJson, summaryAllowances, type CustomerDocument } from '@shared/proposals/document';
import { todayIn } from '@shared/proposals/dates';
import type { AcceptanceSnapshot, ClientIdentity, Quote } from '@shared/proposals/schemas';
import type { AppContext, Principal } from '../context';
import { tx } from '../db';
import { conflict, forbidden, fromZod, invalid, notFound, revisionConflict } from '../http/errors';
import { newId, sha256Hex } from '../ids';
import { IMPORTED_READ_ONLY, isExpired, validateContentOrThrow, writeQuote } from './quotes';
import { contentOf, getClient, getOpportunity, getQuote, getTenant, projectForQuote, tenantCompany } from './repo';
import type { WriteEnv } from './env';
import { trackPerformance } from '../feedback/performance';
import { requireRelease } from './release';

/**
 * Immutable proposal publications ("fixed snapshots") and reported offline approval.
 *
 * A publication stores the allowlisted customer document exactly as captured, with a
 * deterministic SHA-256 fingerprint of its canonical JSON. Presenting and recording
 * approval are only possible here — generic workspace commands and agent tools cannot
 * set a quote to Presented or Accepted.
 */

export async function benchHold(ctx: AppContext, quoteId: string) {
  return !!(await quoteGate(ctx.db, quoteId)).reason;
}

async function requireBench(ctx: AppContext, quoteId: string) {
  await ctx.db.prepare('SELECT id FROM quotes WHERE id = ? FOR UPDATE').get(quoteId);
  const gate = await quoteGate(ctx.db, quoteId);
  if (gate.option) throw conflict(gate.option, 'unsafe_option');
  if (gate.reason) throw conflict(gate.reason === 'test'
    ? 'Resolve the critical equipment tests in Engineering before presenting this proposal.'
    : 'Resolve the equipment incompatibility in Engineering before presenting this proposal.', 'engineering_hold');
}

export const fingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/, 'Fingerprint must be a 64-character lowercase SHA-256 hex string');

export const publishBodySchema = z.object({
  quoteId: z.string().min(1).max(100),
  expectedFingerprint: fingerprintSchema,
  action: z.enum(['capture', 'present']),
  /** Optional compatibility extension: the workspace revision the caller reviewed. */
  revision: z.int().min(0).optional(),
});

export const acceptBodySchema = z.object({
  expectedFingerprint: fingerprintSchema,
  approverName: z.string().trim().min(1, 'Enter the name of the person who approved').max(LIMITS.approverName),
  note: z.string().trim().min(1, 'Describe how the approval was received').max(LIMITS.approvalNote),
  acknowledgeOffline: z.literal(true, { error: 'Confirm that this records approval received outside Fieldline and is not a signature.' }),
  revision: z.int().min(0).optional(),
});

export function fingerprintOf(doc: CustomerDocument): string {
  return sha256Hex(canonicalJson(doc));
}

export async function clientIdentityFor(ctx: AppContext, tenantId: string, quote: Quote): Promise<{ identity: ClientIdentity; projectName: string }> {
  const opp = await getOpportunity(ctx.db, tenantId, quote.opportunityId);
  if (!opp) throw notFound('Opportunity');
  const client = await getClient(ctx.db, tenantId, opp.clientId);
  if (!client) throw notFound('Client');
  return { identity: { name: client.name, contact: client.contact, email: client.email, phone: client.phone, address: opp.siteAddress ?? client.address }, projectName: opp.name };
}

/** Builds the live customer document from saved state (never from unsaved browser state). */
export async function liveDocument(ctx: AppContext, tenantId: string, quote: Quote): Promise<{ document: CustomerDocument; fingerprint: string }> {
  if (quote.pendingProducts?.length) {
    throw conflict(PENDING_EQUIPMENT_MESSAGE, 'pending_equipment');
  }
  const company = tenantCompany(await getTenant(ctx.db, tenantId));
  const { identity, projectName } = await clientIdentityFor(ctx, tenantId, quote);
  const { content } = validateContentOrThrow(contentOf(quote));
  const document = buildCustomerDocument({
    content,
    number: quote.number,
    version: quote.version,
    expiresOn: quote.expiresOn,
    projectName,
    company,
    client: identity,
  });
  return { document, fingerprint: fingerprintOf(document) };
}

interface PublicationRow {
  id: string;
  quote_id: string;
  quote_number: string;
  quote_version: number;
  fingerprint: string;
  document: string;
  created_at: string;
}
interface EventRow {
  id: string;
  publication_id: string;
  kind: 'created' | 'offline_acceptance' | 'signed_acceptance';
  actor_name: string;
  approver_name: string;
  note: string;
  created_at: string;
}

export interface PublicationEvent {
  id: string;
  kind: 'created' | 'offline_acceptance' | 'signed_acceptance';
  recordedBy: string;
  approverName: string;
  note: string;
  createdAt: string;
}

export interface PublicationSummary {
  id: string;
  quoteId: string;
  quoteNumber: string;
  quoteVersion: number;
  fingerprint: string;
  createdAt: string;
  totalCents: number;
  events: PublicationEvent[];
  accepted: boolean;
}

export interface PublicationDetail extends PublicationSummary {
  document: CustomerDocument;
  quoteStatus: Quote['status'];
  /** True when this snapshot equals the quote's current saved content. */
  matchesCurrent: boolean;
  currentFingerprint: string | null;
  canAccept: boolean;
  projectId: string | null;
  delivery: DeliveryStatus;
}

export interface DeliveryStatus {
  customerDelivery: 'not_recorded';
  publicAccess: false;
  onlineSignature: boolean;
  explanation: string;
}

export const DELIVERY_STATUS: DeliveryStatus = {
  customerDelivery: 'not_recorded',
  publicAccess: false,
  onlineSignature: false,
  explanation:
    'Saving a snapshot or marking a presentation sends nothing. Check Pricing & client for shared links and message history.',
};

const mapEvent = (e: EventRow): PublicationEvent => ({
  id: e.id,
  kind: e.kind,
  recordedBy: e.actor_name,
  approverName: e.approver_name,
  note: e.note,
  createdAt: e.created_at,
});

async function eventsFor(ctx: AppContext, tenantId: string, publicationIds: string[]): Promise<Map<string, PublicationEvent[]>> {
  const out = new Map<string, PublicationEvent[]>();
  if (!publicationIds.length) return out;
  const stmt = ctx.db.prepare('SELECT * FROM publication_events WHERE tenant_id = ? AND publication_id = ? ORDER BY created_at, kind');
  for (const id of publicationIds) out.set(id, ((await stmt.all(tenantId, id)) as EventRow[]).map(mapEvent));
  return out;
}

function summarize(row: PublicationRow, events: PublicationEvent[]): PublicationSummary {
  const doc = JSON.parse(row.document) as CustomerDocument;
  return {
    id: row.id,
    quoteId: row.quote_id,
    quoteNumber: row.quote_number,
    quoteVersion: row.quote_version,
    fingerprint: row.fingerprint,
    createdAt: row.created_at,
    totalCents: doc.totals.totalCents,
    events,
    accepted: events.some((e) => e.kind === 'offline_acceptance' || e.kind === 'signed_acceptance'),
  };
}

export async function listPublications(ctx: AppContext, tenantId: string, quoteId: string, canReadHistory = false, canReadInbox = false) {
  const quote = await getQuote(ctx.db, tenantId, quoteId);
  if (!quote) throw notFound('Proposal');
  const rows = await ctx.db.prepare('SELECT * FROM publications WHERE tenant_id = ? AND quote_id = ? ORDER BY created_at DESC, id').all(tenantId, quoteId) as PublicationRow[];
  const events = await eventsFor(
    ctx,
    tenantId,
    rows.map((r) => r.id),
  );
  const [view] = await withOriginals(ctx.db, tenantId, [quote], canReadHistory);
  let live: { document: CustomerDocument; fingerprint: string } | null = null;
  let liveError: string | null = null;
  try {
    if (view?.original) liveError = 'Open the imported quote to see its original price and supporting records.';
    else live = await liveDocument(ctx, tenantId, quote);
  } catch (e) {
    liveError = e instanceof Error ? e.message : 'The live preview could not be built.';
  }
  const review = live ? await estimateReview(ctx, tenantId, quote, live.fingerprint) : null;
  return {
    quoteId,
    quoteStatus: view?.status ?? quote.status,
    original: view?.original,
    revision: (await getTenant(ctx.db, tenantId)).revision,
    // Add the allowance breakdown beside the document. Keep the signed bytes and fingerprint untouched.
    current: live ? {
      fingerprint: live.fingerprint, document: live.document,
      allowances: summaryAllowances(quote, calculateQuote(quote)),
    } : null,
    currentError: liveError,
    engineeringHold: live && quote.status !== 'accepted' ? holdCategory(await quoteGate(ctx.db, quote.id)) : null,
    estimateReview: review?.status ?? null,
    ...(review?.confirmExistingHome && review.status !== 'reviewed' ? { confirmExistingHome: true as const } : {}),
    ...(canReadInbox && review?.inboxItemId ? { reviewInboxItemId: review.inboxItemId } : {}),
    publications: rows.map((r) => summarize(r, events.get(r.id) ?? [])),
    limit: LIMITS.snapshotsPerQuote,
    delivery: { ...DELIVERY_STATUS, onlineSignature: rows.some(r => events.get(r.id)?.some(e => e.kind === 'signed_acceptance')) },
  };
}

export async function getPublicationDetail(ctx: AppContext, tenantId: string, publicationId: string): Promise<PublicationDetail> {
  const row = await ctx.db.prepare('SELECT * FROM publications WHERE tenant_id = ? AND id = ?').get(tenantId, publicationId) as PublicationRow | undefined;
  if (!row) throw notFound('Proposal snapshot');
  const quote = await getQuote(ctx.db, tenantId, row.quote_id);
  if (!quote) throw notFound('Proposal');
  const events = (await eventsFor(ctx, tenantId, [row.id])).get(row.id) ?? [];
  let currentFingerprint: string | null = null;
  try {
    currentFingerprint = (await liveDocument(ctx, tenantId, quote)).fingerprint;
  } catch {
    currentFingerprint = null;
  }
  const today = todayIn(ctx.config.timeZone, ctx.clock.now());
  const opp = await getOpportunity(ctx.db, tenantId, quote.opportunityId);
  const matchesCurrent = currentFingerprint === row.fingerprint;
  const project = await projectForQuote(ctx.db, tenantId, quote.id);
  return {
    ...summarize(row, events),
    document: JSON.parse(row.document),
    quoteStatus: quote.status,
    matchesCurrent,
    currentFingerprint,
    canAccept: quote.status === 'presented' && !holdCategory(await quoteGate(ctx.db, quote.id)) && matchesCurrent && !isExpired(quote, today) && !!opp && opp.stage !== 'won' && opp.stage !== 'lost',
    projectId: project?.id ?? null,
    delivery: { ...DELIVERY_STATUS, onlineSignature: events.some(e => e.kind === 'signed_acceptance') },
  };
}

async function withEnv<T>(ctx: AppContext, principal: Principal, fn: (env: WriteEnv, tenantRevision: number) => Promise<T>): Promise<T> {
  return tx(ctx.db, async () => {
    const t = await getTenant(ctx.db, principal.tenantId);
    const now = ctx.clock.now();
    const env: WriteEnv = {
      ctx,
      principal,
      tenantId: principal.tenantId,
      baseRevision: null,
      currentRevision: t.revision,
      newRevision: t.revision + 1,
      now: now.toISOString(),
      today: todayIn(ctx.config.timeZone, now),
      assertFresh() {},
      async activity(kind, text, refType = '', refId = '') {
        await ctx.db.prepare('INSERT INTO activity (tenant_id, at, kind, text, ref_type, ref_id) VALUES (?,?,?,?,?,?)').run(principal.tenantId, now.toISOString(), kind, text, refType, refId);
        await ctx.db
          .prepare('DELETE FROM activity WHERE tenant_id = ? AND id NOT IN (SELECT id FROM activity WHERE tenant_id = ? ORDER BY id DESC LIMIT ?)')
          .run(principal.tenantId, principal.tenantId, LIMITS.activity);
      },
    };
    return fn(env, t.revision);
  });
}

async function bumpRevision(env: WriteEnv) {
  await env.ctx.db.prepare('UPDATE tenants SET revision = ?, updated_at = ? WHERE id = ?').run(env.newRevision, env.now, env.tenantId);
}

// A designer requesting a manager review must never present the proposal,
// even if a manager resolves it while the request is in flight.
const estimateRequestSchema = publishBodySchema.pick({ quoteId: true, expectedFingerprint: true, revision: true })
  .required().strict();

export async function requestManagerReview(ctx: AppContext, principal: Principal, body: unknown) {
  if (principal.via !== 'session' || principal.userId === 'system') throw forbidden();
  const input = estimateRequestSchema.safeParse(body);
  if (!input.success) throw fromZod(input.error);
  const { quoteId, expectedFingerprint, revision } = input.data;
  const request = await withEnv(ctx, principal, async (env, currentRevision) => {
    const quote = await getQuote(ctx.db, principal.tenantId, quoteId);
    if (!quote) throw notFound('Proposal');
    if (quote.status !== 'open' || quote.importedFrom === 'dtools' || quote.rev > revision || revision > currentRevision)
      throw revisionConflict(currentRevision, 'This proposal');
    const { fingerprint } = await liveDocument(ctx, env.tenantId, quote);
    if (fingerprint !== expectedFingerprint) throw revisionConflict(currentRevision, 'This proposal');
    const review = await estimateReview(ctx, env.tenantId, quote, fingerprint);
    if (!review || review.status !== 'required') return null;
    return { quote, tenant: env.tenantId, requestedBy: principal.userId, review };
  });
  if (request) await openEstimateReview(request);
  return { requested: !!request };
}

/**
 * capture: preserve a fixed snapshot of the saved proposal.
 * present: capture (or reuse) the snapshot AND record the quote as Presented.
 * Same quote + fingerprint returns the existing publication. A changed revision or
 * content rejects the whole operation without writing anything.
 */
export function publish(ctx: AppContext, principal: Principal, body: unknown, clientChoice = false) {
  const parsed = publishBodySchema.safeParse(body);
  if (!parsed.success) throw fromZod(parsed.error);
  const { quoteId, expectedFingerprint, action, revision } = parsed.data;
  return withEnv(ctx, principal, async (env, tenantRevision) => {
    const approvedOptions = clientChoice && principal.userId === 'system' && principal.via === 'session' && principal.scopes.includes('client-choices');
    if (action === 'present' && !approvedOptions) await requireRelease(principal);
    if (revision !== undefined && revision !== tenantRevision) {
      const q0 = await getQuote(ctx.db, env.tenantId, quoteId);
      if (q0 && q0.rev > revision) throw revisionConflict(tenantRevision, 'This proposal');
    }
    const quote = await getQuote(ctx.db, env.tenantId, quoteId);
    if (!quote) throw notFound('Proposal');
    const { document, fingerprint } = await liveDocument(ctx, env.tenantId, quote);
    if (fingerprint !== expectedFingerprint) {
      throw conflict('The saved proposal changed since you reviewed it. Review the current preview and try again.', 'content_changed', {
        currentRevision: tenantRevision,
        currentFingerprint: fingerprint,
      });
    }
    const opp = await getOpportunity(ctx.db, env.tenantId, quote.opportunityId);
    if (!opp) throw notFound('Opportunity');
    if (quote.status === 'accepted') throw conflict('This proposal is already Accepted; its approved snapshot is preserved.', 'quote_accepted');
    if (action === 'present') {
      await requireBench(ctx, quoteId);
      if (quote.importedFrom === 'dtools') throw conflict(IMPORTED_READ_ONLY, 'quote_imported');
      if (quote.status === 'declined') throw conflict('Reopen this Declined proposal before presenting it again.', 'invalid_transition');
      if (opp.stage === 'won' || opp.stage === 'lost') throw conflict(`This opportunity is ${opp.stage === 'won' ? 'Won' : 'Lost'}; it cannot be presented.`, 'opportunity_closed');
      if (document.includedItemCount === 0) throw invalid('Add at least one included line before presenting.');
      if (isExpired(quote, env.today)) throw invalid(`This proposal expired on ${quote.expiresOn}. Update the expiry date before presenting.`);
      // Client choices are limited to options on an already reviewed, signed-off presentation.
      if (!approvedOptions) await requireEstimateReview(ctx, principal, quote, fingerprint);
    }
    let row = await ctx.db.prepare('SELECT * FROM publications WHERE tenant_id = ? AND quote_id = ? AND fingerprint = ?').get(env.tenantId, quote.id, fingerprint) as
      | PublicationRow
      | undefined;
    let created = false;
    if (!row) {
      const n = (await ctx.db.prepare('SELECT COUNT(*) AS n FROM publications WHERE tenant_id = ? AND quote_id = ?').get(env.tenantId, quote.id) as { n: number }).n;
      if (n >= LIMITS.snapshotsPerQuote) {
        throw invalid(`This proposal already has ${LIMITS.snapshotsPerQuote} fixed snapshots. Create a new version to continue the history.`);
      }
      const id = newId('pub', 14);
      await ctx.db
        .prepare('INSERT INTO publications (id, tenant_id, quote_id, quote_number, quote_version, fingerprint, document, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(id, env.tenantId, quote.id, quote.number, quote.version, fingerprint, JSON.stringify(document), env.now);
      await ctx.db
        .prepare("INSERT INTO publication_events (id, tenant_id, publication_id, kind, actor_name, created_at) VALUES (?,?,?,'created',?,?)")
        .run(newId('pev'), env.tenantId, id, principal.displayName, env.now);
      row = await ctx.db.prepare('SELECT * FROM publications WHERE id = ?').get(id) as PublicationRow;
      created = true;
    }
    let statusChanged = false;
    if (action === 'present' && quote.status !== 'presented') {
      const { totals } = validateContentOrThrow(contentOf(quote));
      await writeQuote(env, { ...quote, status: 'presented' }, totals);
      if (!approvedOptions) {
        await trackPerformance(env, quote, undefined, true);
        await expireConstructionReview(ctx, env.tenantId, quote);
      }
      if (opp.stage !== 'proposal') {
        await ctx.db.prepare("UPDATE opportunities SET stage = 'proposal', rev = ?, updated_at = ? WHERE tenant_id = ? AND id = ?").run(env.newRevision, env.now, env.tenantId, opp.id);
      }
      statusChanged = true;
      await env.activity('quote.presented', `${quote.number} v${quote.version} marked Presented (recorded internally; not sent to the client)`, 'quote', quote.id);
    } else if (created) {
      await env.activity('quote.snapshot', `Preserved a fixed snapshot of ${quote.number} v${quote.version}`, 'quote', quote.id);
    }
    if (created || statusChanged) await bumpRevision(env);
    return {
      publication: summarize(row, (await eventsFor(ctx, env.tenantId, [row.id])).get(row.id) ?? []),
      created,
      statusChanged,
      revision: created || statusChanged ? env.newRevision : tenantRevision,
    };
  }).catch(requestEstimateReview);
}

/**
 * Records approval the owner already received outside Fieldline against the exact
 * current Presented snapshot. This is NOT an electronic signature.
 */
export function acceptOffline(ctx: AppContext, principal: Principal, publicationId: string, body: unknown) {
  const parsed = acceptBodySchema.safeParse(body);
  if (!parsed.success) throw fromZod(parsed.error);
  const { expectedFingerprint, approverName, note } = parsed.data;
  return withEnv(ctx, principal, async (env, tenantRevision) => {
    await requireRelease(principal);
    const row = await ctx.db.prepare('SELECT * FROM publications WHERE tenant_id = ? AND id = ?').get(env.tenantId, publicationId) as PublicationRow | undefined;
    if (!row) throw notFound('Proposal snapshot');
    const quote = await getQuote(ctx.db, env.tenantId, row.quote_id);
    if (!quote) throw notFound('Proposal');
    const existing = await ctx.db
      .prepare("SELECT * FROM publication_events WHERE tenant_id = ? AND publication_id = ? AND kind = 'offline_acceptance'")
      .get(env.tenantId, row.id) as EventRow | undefined;
    if (existing && quote.status === 'accepted' && quote.acceptedPublicationId === row.id) {
      // Safe retry: the identical approval is already recorded.
      return { publicationId: row.id, quoteId: quote.id, replayed: true, revision: tenantRevision, acceptance: quote.acceptanceSnapshot };
    }
    if (quote.status === 'accepted') throw conflict('This proposal is already Accepted from a different snapshot.', 'quote_accepted');
    await requireBench(ctx, quote.id);
    if (quote.status !== 'presented') throw conflict('Only a Presented proposal can record approval. Present the current snapshot first.', 'quote_not_presented');
    if (row.fingerprint !== expectedFingerprint) throw conflict('The selected snapshot does not match the fingerprint you reviewed.', 'fingerprint_mismatch');
    if (parsed.data.revision !== undefined && quote.rev > parsed.data.revision) throw revisionConflict(tenantRevision, 'This proposal');
    if (isExpired(quote, env.today)) throw invalid(`This proposal expired on ${quote.expiresOn}. Update it, present it again, then record approval.`);
    const opp = await getOpportunity(ctx.db, env.tenantId, quote.opportunityId);
    if (!opp) throw notFound('Opportunity');
    if (opp.stage === 'won' || opp.stage === 'lost') throw conflict('The opportunity is closed.', 'opportunity_closed');
    const live = await liveDocument(ctx, env.tenantId, quote);
    if (live.fingerprint !== row.fingerprint) {
      throw conflict(
        'This snapshot no longer matches the saved proposal, company or client details. Capture and present the current version before recording approval.',
        'snapshot_stale',
        { currentFingerprint: live.fingerprint },
      );
    }
    if (existing) throw conflict('Approval was already recorded for this snapshot.', 'already_recorded');
    await ctx.db
      .prepare(
        "INSERT INTO publication_events (id, tenant_id, publication_id, kind, actor_name, approver_name, note, created_at) VALUES (?,?,?,'offline_acceptance',?,?,?,?)",
      )
      .run(newId('pev'), env.tenantId, row.id, principal.displayName, approverName, note, env.now);
    const doc = live.document;
    const acceptance: AcceptanceSnapshot = {
      acceptedAt: env.now,
      publicationId: row.id,
      fingerprint: row.fingerprint,
      approverName,
      recordedBy: principal.displayName,
      note,
      method: 'offline_acceptance',
      client: { ...doc.preparedFor },
      company: { ...doc.preparedBy },
    };
    const { totals } = validateContentOrThrow(contentOf(quote));
    await writeQuote(env, { ...quote, status: 'accepted', acceptedPublicationId: row.id, acceptanceSnapshot: acceptance }, totals);
    await env.activity('quote.accepted', `Recorded offline approval of ${quote.number} v${quote.version} reported by ${approverName}`, 'quote', quote.id);
    await bumpRevision(env);
    return { publicationId: row.id, quoteId: quote.id, replayed: false, revision: env.newRevision, acceptance };
  });
}

/**
 * ProTech OS (plan 5.9): the client accepted a shared snapshot by signing it with ProTech Sign. Same checks as
 * recording offline approval (the snapshot must be the presented one and still match the saved proposal), and the
 * acceptance names the Sign document, so the signed PDF and its audit certificate prove it.
 */
export function acceptBySignature(ctx: AppContext, principal: Principal, publicationId: string, input: { signerName: string; signDocumentId: string; signedAt: string }) {
  return withEnv(ctx, principal, async (env, tenantRevision) => {
    const row = await ctx.db.prepare('SELECT * FROM publications WHERE tenant_id = ? AND id = ?').get(env.tenantId, publicationId) as PublicationRow | undefined;
    if (!row) throw notFound('Proposal snapshot');
    const quote = await getQuote(ctx.db, env.tenantId, row.quote_id);
    if (!quote) throw notFound('Proposal');
    if (quote.status === 'accepted' && quote.acceptedPublicationId === row.id) {
      return { publicationId: row.id, quoteId: quote.id, replayed: true, revision: tenantRevision, acceptance: quote.acceptanceSnapshot };
    }
    if (quote.status === 'accepted') throw conflict('This proposal is already Accepted from a different snapshot.', 'quote_accepted');
    await requireBench(ctx, quote.id);
    if (quote.status !== 'presented') throw conflict('Only a Presented proposal can be accepted.', 'quote_not_presented');
    const opp = await getOpportunity(ctx.db, env.tenantId, quote.opportunityId);
    if (!opp) throw notFound('Opportunity');
    if (opp.stage === 'won' || opp.stage === 'lost') throw conflict('The opportunity is closed.', 'opportunity_closed');
    const live = await liveDocument(ctx, env.tenantId, quote);
    if (live.fingerprint !== row.fingerprint) throw conflict('This copy no longer matches the saved proposal.', 'snapshot_stale', { currentFingerprint: live.fingerprint });
    const note = `Signed electronically with ProTech Sign (document ${input.signDocumentId}).`;
    await ctx.db
      .prepare("INSERT INTO publication_events (id, tenant_id, publication_id, kind, actor_name, approver_name, note, created_at) VALUES (?,?,?,'signed_acceptance',?,?,?,?)")
      .run(newId('pev'), env.tenantId, row.id, 'Client e-signature', input.signerName, note, input.signedAt);
    const acceptance: AcceptanceSnapshot = {
      acceptedAt: input.signedAt,
      publicationId: row.id,
      fingerprint: row.fingerprint,
      approverName: input.signerName,
      recordedBy: 'ProTech Sign',
      note,
      method: 'e_signature',
      signDocumentId: input.signDocumentId,
      client: { ...live.document.preparedFor },
      company: { ...live.document.preparedBy },
    };
    const { totals } = validateContentOrThrow(contentOf(quote));
    await writeQuote(env, { ...quote, status: 'accepted', acceptedPublicationId: row.id, acceptanceSnapshot: acceptance }, totals);
    await env.activity('quote.accepted', `${quote.number} v${quote.version} accepted: signed by ${input.signerName} with ProTech Sign`, 'quote', quote.id);
    await bumpRevision(env);
    return { publicationId: row.id, quoteId: quote.id, replayed: false, revision: env.newRevision, acceptance };
  });
}

/** Downloadable JSON audit receipt for a fixed snapshot. */
export async function auditReceipt(ctx: AppContext, tenantId: string, publicationId: string) {
  const detail = await getPublicationDetail(ctx, tenantId, publicationId);
  return {
    receiptType: 'fieldline.proposal-audit-receipt/1',
    generatedAt: ctx.clock.now().toISOString(),
    documentVersion: detail.document.schema,
    snapshotId: detail.id,
    proposal: { number: detail.quoteNumber, version: detail.quoteVersion },
    fingerprint: { algorithm: 'SHA-256 of canonical JSON (sorted keys)', value: detail.fingerprint },
    capturedAt: detail.createdAt,
    auditEvents: detail.events.map((e) => ({
      kind: e.kind,
      at: e.createdAt,
      recordedBy: e.recordedBy,
      ...(e.kind === 'offline_acceptance' ? { reportedApprover: e.approverName, note: e.note } : {}),
      ...(e.kind === 'signed_acceptance' ? { signedBy: e.approverName, note: e.note } : {}),
    })),
    statement: detail.delivery.onlineSignature
      ? 'The client signed this fixed proposal snapshot with ProTech Sign. The signed acceptance event records the signer and date.'
      : 'No online signature is recorded for this snapshot. Any offline acceptance event records approval reported by the owner. See the client portal history for message delivery.',
    document: detail.document,
  };
}
