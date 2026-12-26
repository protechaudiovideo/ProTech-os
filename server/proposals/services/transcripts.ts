import { catalogLabor } from '@shared/proposals/crew-plan';
import { z } from 'zod';
import { withLibraryDefaults } from './proposalLibrary';
import type { WorkspaceCommand } from '@shared/proposals/commands';
import { LIMITS, TRANSCRIPT_SOURCE_KINDS, type TranscriptSourceKind, type TranscriptStatus } from '@shared/proposals/constants';
import type { QuoteContent, QuoteLine } from '@shared/proposals/schemas';
import {
  isDraftable,
  normalizeTranscriptText,
  segmentTranscript,
  type TranscriptAnalysis,
  type TranscriptSegment,
} from '@shared/proposals/transcript';
import type { AppContext, Principal } from '../context';
import { parseJson, tx } from '../db';
import { AppError, busy, conflict, fromZod, invalid, notFound } from '../http/errors';
import { newId, sha256Hex } from '../ids';
import type { WriteEnv } from './env';
import { getBusinessRule } from '../../rules/store';
import { getDb } from '../../db';
import { constructionFromScope, isUnifiLine, productLinePrice } from '@shared/proposals/pricing-rules';
import { createQuoteRecord, defaultQuoteContent, requireOpenOpportunity } from './quotes';
import { getClient, getOpportunity, getProducts, getQuote } from './repo';

/**
 * Transcript library: imports (pasted, file, Plaud export, external agent), deterministic
 * segmentation, source deduplication, analysis lease bookkeeping and transcript → draft linkage.
 * Transcript text is untrusted data: it is stored, segmented and shown, never executed or obeyed.
 */

export const ANALYSIS_LEASE_MS = 120_000;

export const importTranscriptSchema = z.object({
  opportunityId: z.string().min(1).max(LIMITS.idMax),
  title: z.string().trim().min(1, 'Give the transcript a title').max(LIMITS.name),
  sourceKind: z.enum(TRANSCRIPT_SOURCE_KINDS),
  sourceName: z.string().trim().max(LIMITS.sourceIdMax).default(''),
  sourceId: z.string().trim().max(LIMITS.sourceIdMax).default(''),
  transcript: z
    .string()
    .min(LIMITS.transcriptMinChars, `Transcripts need at least ${LIMITS.transcriptMinChars} characters`),
});
export type ImportTranscriptInput = z.input<typeof importTranscriptSchema>;

export interface TranscriptRow {
  id: string;
  tenant_id: string;
  opportunity_id: string;
  title: string;
  source_kind: TranscriptSourceKind;
  source_name: string;
  source_id: string;
  source_key: string;
  content_hash: string;
  transcript: string;
  segments: string;
  analysis: string | null;
  provider: string | null;
  status: TranscriptStatus;
  last_error: string | null;
  applied_quote_id: string | null;
  lease_id: string | null;
  lease_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TranscriptError {
  code: string;
  message: string;
  at: string;
  retryable: boolean;
}

export interface TranscriptSummary {
  id: string;
  title: string;
  opportunityId: string;
  opportunityName: string;
  clientName: string;
  sourceKind: TranscriptSourceKind;
  sourceName: string;
  sourceId: string;
  status: TranscriptStatus;
  analyzing: boolean;
  hasAnalysis: boolean;
  appliedQuoteId: string | null;
  appliedQuoteNumber: string | null;
  segmentCount: number;
  charCount: number;
  lastError: TranscriptError | null;
  createdAt: string;
  updatedAt: string;
}

export interface TranscriptDetail extends TranscriptSummary {
  transcript: string;
  segments: TranscriptSegment[];
  analysis: TranscriptAnalysis | null;
  provider: TranscriptAnalysis['provider'] | null;
  leaseExpiresAt: string | null;
}

/** Plaud exports and Plaud MCP imports of the same recording share one source identity. */
function sourceFamily(kind: TranscriptSourceKind): string {
  return kind === 'plaud-export' || kind === 'plaud-mcp' ? 'plaud' : kind;
}

export function contentHashOf(text: string): string {
  return sha256Hex(normalizeTranscriptText(text).trim());
}

export function sourceKeyOf(kind: TranscriptSourceKind, sourceId: string, contentHash: string): string {
  return sourceId ? sha256Hex(`source:${sourceFamily(kind)}:${sourceId.trim()}`) : sha256Hex(`content:${contentHash}`);
}

function leaseActive(row: Pick<TranscriptRow, 'lease_id' | 'lease_expires_at'>, now: Date): boolean {
  return !!row.lease_id && !!row.lease_expires_at && new Date(row.lease_expires_at).getTime() > now.getTime();
}

/** Status shown to users: an expired analysis lease falls back to the stored result state. */
function effectiveStatus(row: TranscriptRow, now: Date): TranscriptStatus {
  if (row.status === 'analyzing' && !leaseActive(row, now)) return row.applied_quote_id ? 'applied' : row.analysis ? 'review' : 'imported';
  return row.status;
}

async function summarize(ctx: AppContext, row: TranscriptRow): Promise<TranscriptSummary> {
  const opp = await getOpportunity(ctx.db, row.tenant_id, row.opportunity_id);
  const client = opp ? await getClient(ctx.db, row.tenant_id, opp.clientId) : null;
  const quote = row.applied_quote_id ? await getQuote(ctx.db, row.tenant_id, row.applied_quote_id) : null;
  const segments = parseJson<TranscriptSegment[]>(row.segments, []);
  const now = ctx.clock.now();
  return {
    id: row.id,
    title: row.title,
    opportunityId: row.opportunity_id,
    opportunityName: opp?.name ?? '',
    clientName: client?.name ?? '',
    sourceKind: row.source_kind,
    sourceName: row.source_name,
    sourceId: row.source_id,
    status: effectiveStatus(row, now),
    analyzing: row.status === 'analyzing' && leaseActive(row, now),
    hasAnalysis: !!row.analysis,
    appliedQuoteId: row.applied_quote_id,
    appliedQuoteNumber: quote ? `${quote.number} v${quote.version}` : null,
    segmentCount: segments.length,
    charCount: row.transcript.length,
    lastError: parseJson<TranscriptError | null>(row.last_error, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getTranscriptRow(ctx: AppContext, tenantId: string, id: string): Promise<TranscriptRow> {
  const row = await ctx.db.prepare('SELECT * FROM transcripts WHERE tenant_id = ? AND id = ?').get(tenantId, id) as TranscriptRow | undefined;
  if (!row) throw notFound('Transcript');
  return row;
}

export async function transcriptDetail(ctx: AppContext, tenantId: string, id: string): Promise<TranscriptDetail> {
  const row = await getTranscriptRow(ctx, tenantId, id);
  const analysis = parseJson<TranscriptAnalysis | null>(row.analysis, null);
  return {
    ...await summarize(ctx, row),
    transcript: row.transcript,
    segments: parseJson<TranscriptSegment[]>(row.segments, []),
    analysis,
    provider: parseJson<TranscriptAnalysis['provider'] | null>(row.provider, null),
    leaseExpiresAt: leaseActive(row, ctx.clock.now()) ? row.lease_expires_at : null,
  };
}

export async function listTranscripts(ctx: AppContext, tenantId: string): Promise<{ sessions: TranscriptSummary[]; total: number; listed: number; limit: number }> {
  const total = (await ctx.db.prepare('SELECT COUNT(*) AS n FROM transcripts WHERE tenant_id = ?').get(tenantId) as { n: number }).n;
  const rows = await ctx.db.prepare('SELECT * FROM transcripts WHERE tenant_id = ? ORDER BY created_at DESC, id LIMIT ?').all(tenantId, LIMITS.transcriptsListed) as TranscriptRow[];
  return { sessions: await Promise.all(rows.map((r) => summarize(ctx, r))), total, listed: rows.length, limit: LIMITS.transcriptsPerOwner };
}

async function activity(ctx: AppContext, tenantId: string, kind: string, text: string, refId: string) {
  await ctx.db.prepare('INSERT INTO activity (tenant_id, at, kind, text, ref_type, ref_id) VALUES (?,?,?,?,?,?)').run(tenantId, ctx.clock.now().toISOString(), kind, text.slice(0, 300), 'transcript', refId);
  await ctx.db
    .prepare('DELETE FROM activity WHERE tenant_id = ? AND id NOT IN (SELECT id FROM activity WHERE tenant_id = ? ORDER BY id DESC LIMIT ?)')
    .run(tenantId, tenantId, LIMITS.activity);
}

/**
 * Imports a transcript. Same tenant + opportunity + source identity with identical text
 * returns the existing session (deduplicated); identical identity with different text is a
 * 409 so the original is never silently overwritten. Does not call any AI provider.
 */
export async function importTranscript(ctx: AppContext, principal: Principal, raw: unknown): Promise<{ session: TranscriptDetail; deduplicated: boolean }> {
  const parsed = importTranscriptSchema.safeParse(raw);
  if (!parsed.success) throw fromZod(parsed.error, 'The transcript import is invalid.');
  const input = parsed.data;
  const normalized = normalizeTranscriptText(input.transcript);
  if (normalized.trim().length < LIMITS.transcriptMinChars) throw invalid(`Transcripts need at least ${LIMITS.transcriptMinChars} characters of text.`);
  const { segments } = segmentTranscript(normalized);
  if (!segments.length) throw invalid('No transcript text was found after removing subtitle numbering and metadata.');
  const contentHash = contentHashOf(normalized);
  const sourceKey = sourceKeyOf(input.sourceKind, input.sourceId, contentHash);
  const id = await tx(ctx.db, async () => {
    const opp = await getOpportunity(ctx.db, principal.tenantId, input.opportunityId);
    if (!opp) throw notFound('Opportunity');
    const existing = await ctx.db
      .prepare('SELECT id, content_hash FROM transcripts WHERE tenant_id = ? AND opportunity_id = ? AND source_key = ?')
      .get(principal.tenantId, opp.id, sourceKey) as { id: string; content_hash: string } | undefined;
    if (existing) {
      if (existing.content_hash === contentHash) return { id: existing.id, dedup: true };
      throw conflict(
        `A transcript with source ID "${input.sourceId}" was already imported for this opportunity with different text. The original is preserved. To import a revised transcript, use a new source ID (for example "${input.sourceId}:v2").`,
        'source_content_mismatch',
      );
    }
    if (opp.stage === 'won' || opp.stage === 'lost') {
      throw conflict(`This opportunity is ${opp.stage === 'won' ? 'Won' : 'Lost'}. Import transcripts into an open opportunity.`, 'opportunity_closed');
    }
    const count = (await ctx.db.prepare('SELECT COUNT(*) AS n FROM transcripts WHERE tenant_id = ?').get(principal.tenantId) as { n: number }).n;
    if (count >= LIMITS.transcriptsPerOwner) throw invalid(`You have reached the limit of ${LIMITS.transcriptsPerOwner.toLocaleString()} transcripts.`);
    const now = ctx.clock.now().toISOString();
    const tid = newId('tr');
    await ctx.db
      .prepare(
        `INSERT INTO transcripts (id, tenant_id, opportunity_id, title, source_kind, source_name, source_id, source_key, content_hash, transcript, segments, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,'imported',?,?)`,
      )
      .run(tid, principal.tenantId, opp.id, input.title, input.sourceKind, input.sourceName, input.sourceId, sourceKey, contentHash, normalized, JSON.stringify(segments), now, now);
    await activity(ctx, principal.tenantId, 'transcript.imported', `Imported transcript "${input.title}" for ${opp.name}`, tid);
    return { id: tid, dedup: false };
  });
  ctx.log.info('transcript.imported', { transcriptId: id.id, deduplicated: id.dedup, segments: segments.length, sourceKind: input.sourceKind });
  return { session: await transcriptDetail(ctx, principal.tenantId, id.id), deduplicated: id.dedup };
}

/** PATCH link: only a quote that was actually created from this transcript in the same opportunity. */
export async function linkTranscriptQuote(ctx: AppContext, principal: Principal, transcriptId: string, quoteId: string): Promise<TranscriptDetail> {
  await tx(ctx.db, async () => {
    const row = await getTranscriptRow(ctx, principal.tenantId, transcriptId);
    const quote = await getQuote(ctx.db, principal.tenantId, quoteId);
    if (!quote) throw notFound('Proposal');
    if (quote.sourceTranscriptId !== row.id || quote.opportunityId !== row.opportunity_id) {
      throw conflict('That proposal was not created from this transcript in the same opportunity, so it cannot be linked.', 'link_not_allowed');
    }
    if (row.applied_quote_id && row.applied_quote_id !== quote.id) throw conflict('This transcript is already linked to a different draft.', 'draft_exists');
    await ctx.db
      .prepare("UPDATE transcripts SET applied_quote_id = ?, status = 'applied', updated_at = ? WHERE tenant_id = ? AND id = ?")
      .run(quote.id, ctx.clock.now().toISOString(), principal.tenantId, row.id);
  });
  return transcriptDetail(ctx, principal.tenantId, transcriptId);
}

// ---------------------------------------------------------------------------
// Draft creation (shared by the Studio review and the agent draft tool)
// ---------------------------------------------------------------------------

export interface DraftItemInput {
  productId: string;
  pendingIndex?: number;
  quantity: number;
  location: string;
  system: string;
}

/** Builds quote lines from catalog products using saved prices and current pricing rules (never caller-supplied prices). */
export async function linesFromCatalog(env: WriteEnv, items: DraftItemInput[], pathPrefix = 'items'): Promise<QuoteLine[]> {
  const products = await getProducts(
    env.ctx.db,
    env.tenantId,
    items.map((i) => i.productId),
  );
  const issues: { path: string; message: string }[] = [];
  const lines: QuoteLine[] = [];
  const rules = await getBusinessRule(getDb(), 'proposalPricing');
  items.forEach((it, i) => {
    const p = products.get(it.productId);
    if (!p) {
      issues.push({ path: `${pathPrefix}.${i}.productId`, message: `Catalog product ${it.productId} was not found in this workspace.` });
      return;
    }
    if (p.pricingStatus === 'needs_price') {
      issues.push({ path: `${pathPrefix}.${i}.productId`, message: `${p.name} has no approved selling price yet (needs_price). Approve a price in the catalog before adding it.` });
      return;
    }
    const priceCents = productLinePrice(p, rules);
    if (priceCents === null) {
      issues.push({ path: `${pathPrefix}.${i}.productId`, message: `Enter a unit cost for ${p.name} in the catalog before adding it.` });
      return;
    }
    if (it.pendingIndex !== undefined && (p.pricingStatus !== 'verified' || priceCents <= 0)) {
      issues.push({ path: `${pathPrefix}.${i}.productId`, message: 'Match pending equipment with a verified, priced catalog product.' });
      return;
    }
    lines.push({
      id: newId('ln', 8),
      productId: p.id,
      name: p.name,
      sku: p.sku,
      quantity: it.quantity,
      costCents: p.costCents,
      priceCents,
      ...catalogLabor(p, p.laborHours),
      location: it.location.slice(0, LIMITS.group),
      system: it.system.slice(0, LIMITS.group),
      phase: '',
      category: p.category,
      taxable: p.taxable,
      kind: 'equipment',
      description: p.description,
      optional: false,
      selected: true,
      optionGroup: '',
      laborType: '',
      laborRateCents: null,
      laborCostCents: null,
      imageUrl: p.imageUrl,
      manufacturer: p.manufacturer,
      model: p.model,
      ruleKey: isUnifiLine({ ...p, kind: 'equipment' }, rules.unifiBrands) ? 'unifi_markup' : '',
      msrpCents: null,
    });
  });
  if (issues.length) throw invalid(issues[0].message, issues);
  return lines;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const bullets = (xs: string[]) => xs.map((x) => `• ${x}`).join('\n');

/**
 * Creates the one linked Open draft for a transcript inside the caller's mutation and
 * records the link in the same transaction.
 */
export async function createLinkedDraft(
  env: WriteEnv,
  transcriptId: string,
  fields: { title: string; constructionType?: import('@shared/proposals/constants').ConstructionType; summary?: string; scope?: string; terms?: string; assumptions?: string; exclusions?: string; lines: QuoteLine[] },
): Promise<string> {
  const row = await getTranscriptRow(env.ctx, env.tenantId, transcriptId);
  if (row.applied_quote_id) {
    const q = await getQuote(env.ctx.db, env.tenantId, row.applied_quote_id);
    throw conflict(`This transcript already created draft ${q ? `${q.number} v${q.version}` : row.applied_quote_id}. Edit that draft instead of creating another.`, 'draft_exists');
  }
  const opp = await requireOpenOpportunity(env, row.opportunity_id, 'creating a draft');
  // New drafts start from the proposals library defaults (D-01/D-02/D-03), like proposals made by hand.
  const base = await withLibraryDefaults(env.ctx.db, env.tenantId, defaultQuoteContent(clip(fields.title, LIMITS.name)), () => newId('sp'), fields.constructionType ?? constructionFromScope(row.transcript) ?? undefined);
  const content: QuoteContent = {
    ...base,
    summary: clip(fields.summary ?? '', LIMITS.summary),
    scope: fields.scope?.trim() ? clip(fields.scope, LIMITS.longText) : base.scope,
    terms: fields.terms?.trim() ? clip(fields.terms, LIMITS.longText) : base.terms,
    assumptions: clip(fields.assumptions ?? '', LIMITS.longText),
    exclusions: clip(fields.exclusions ?? '', LIMITS.longText),
    lines: fields.lines,
  };
  const quote = await createQuoteRecord(env, opp, content, { sourceTranscriptId: row.id });
  const linked = await env.ctx.db
    .prepare("UPDATE transcripts SET applied_quote_id = ?, status = 'applied', updated_at = ? WHERE tenant_id = ? AND id = ? AND applied_quote_id IS NULL")
    .run(quote.id, env.now, env.tenantId, row.id);
  if (linked.changes !== 1) throw conflict('This transcript was linked to another draft at the same time.', 'draft_exists');
  await env.activity('quote.from-transcript', `Drafted ${quote.number} v${quote.version} from transcript "${row.title}" — review quantities and products`, 'quote', quote.id);
  return quote.id;
}

/** Workspace command `quote.from-transcript`: owner-selected analysis items → one linked Open draft. */
export async function quoteFromTranscript(env: WriteEnv, cmd: Extract<WorkspaceCommand, { type: 'quote.from-transcript' }>): Promise<string> {
  const row = await getTranscriptRow(env.ctx, env.tenantId, cmd.transcriptId);
  const analysis = parseJson<TranscriptAnalysis | null>(row.analysis, null);
  if (!analysis) throw conflict('Analyze this transcript (or draft through a connected agent) before creating a draft from it.', 'analysis_missing');
  const selected = [...new Set(cmd.selectedItems)];
  const issues: { path: string; message: string }[] = [];
  const items: DraftItemInput[] = [];
  for (const idx of selected) {
    const item = analysis.proposedItems[idx];
    if (!item) {
      issues.push({ path: `selectedItems`, message: `Suggestion #${idx + 1} does not exist.` });
      continue;
    }
    if (!isDraftable(item)) {
      issues.push({ path: `selectedItems`, message: `“${item.description}” needs a priced catalog match and a quantity before it can be added; add it manually in the editor instead.` });
      continue;
    }
    items.push({ productId: item.catalogProductId!, quantity: item.quantity!, location: item.location, system: item.system });
  }
  if (issues.length) throw invalid(issues[0].message, issues);
  const lines = await linesFromCatalog(env, items, 'selectedItems');
  return createLinkedDraft(env, row.id, {
    title: cmd.title ?? analysis.title ?? row.title,
    summary: analysis.summary,
    scope: analysis.scope,
    assumptions: bullets(analysis.assumptions),
    exclusions: bullets(analysis.exclusions),
    lines,
  });
}

// ---------------------------------------------------------------------------
// Analysis lease (per transcript, per owner)
// ---------------------------------------------------------------------------

export async function acquireAnalysisLease(ctx: AppContext, tenantId: string, transcriptId: string): Promise<{ leaseId: string; row: TranscriptRow }> {
  return tx(ctx.db, async () => {
    const row = await getTranscriptRow(ctx, tenantId, transcriptId);
    const now = ctx.clock.now();
    if (row.status === 'analyzing' && leaseActive(row, now)) throw busy('This transcript is already being analyzed. Wait for it to finish.');
    const other = await ctx.db
      .prepare("SELECT id FROM transcripts WHERE tenant_id = ? AND id != ? AND status = 'analyzing' AND lease_expires_at > ?")
      .get(tenantId, row.id, now.toISOString()) as { id: string } | undefined;
    if (other) throw busy('Another transcript analysis is running for this workspace. Try again when it finishes.');
    const leaseId = newId('lease');
    await ctx.db
      .prepare("UPDATE transcripts SET status = 'analyzing', lease_id = ?, lease_expires_at = ?, updated_at = ? WHERE tenant_id = ? AND id = ?")
      .run(leaseId, new Date(now.getTime() + ANALYSIS_LEASE_MS).toISOString(), now.toISOString(), tenantId, row.id);
    return { leaseId, row };
  });
}

/** Saves a grounded analysis if this caller still holds the lease. */
export async function completeAnalysis(ctx: AppContext, tenantId: string, transcriptId: string, leaseId: string, analysis: TranscriptAnalysis): Promise<boolean> {
  return tx(ctx.db, async () => {
    const row = await getTranscriptRow(ctx, tenantId, transcriptId);
    if (row.lease_id !== leaseId) return false;
    const status: TranscriptStatus = row.applied_quote_id ? 'applied' : 'review';
    await ctx.db
      .prepare('UPDATE transcripts SET analysis = ?, provider = ?, status = ?, last_error = NULL, lease_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE tenant_id = ? AND id = ?')
      .run(JSON.stringify(analysis), JSON.stringify(analysis.provider), status, ctx.clock.now().toISOString(), tenantId, row.id);
    return true;
  });
}

/** Releases the lease after a failure; the transcript and any earlier analysis are preserved. */
export async function failAnalysis(ctx: AppContext, tenantId: string, transcriptId: string, leaseId: string, err: AppError): Promise<void> {
  await tx(ctx.db, async () => {
    const row = await ctx.db.prepare('SELECT * FROM transcripts WHERE tenant_id = ? AND id = ?').get(tenantId, transcriptId) as TranscriptRow | undefined;
    if (!row || row.lease_id !== leaseId) return;
    const status: TranscriptStatus = row.applied_quote_id ? 'applied' : row.analysis ? 'review' : 'imported';
    const e: TranscriptError = { code: err.code, message: err.message, at: ctx.clock.now().toISOString(), retryable: err.extra.retryable !== false };
    await ctx.db
      .prepare('UPDATE transcripts SET status = ?, last_error = ?, lease_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE tenant_id = ? AND id = ?')
      .run(status, JSON.stringify(e), ctx.clock.now().toISOString(), tenantId, row.id);
  });
}
