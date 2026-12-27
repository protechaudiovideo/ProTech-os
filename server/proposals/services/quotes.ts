import { stockEdit } from '@shared/proposals/crew-plan';
import { isMonitoring, monitoringPlans, samePlanDefinition, servicePlansForTotal, standardOffers, syncPlanRecommendation } from '@shared/proposals/service-plans';
import { canonicalJson } from '@shared/proposals/document';
import { needsRuleReprice, repriceRuleLines } from '@shared/proposals/pricing-rules';
import { getBusinessRules } from '../../rules/store';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '@shared/schema';
import type { DB } from '../db';
import { syncRouteMeasurements } from '../../engineering/route-measurements';
import { snapshotNetwork } from '../../engineering/network-map';
import { lockProtection, protection } from '../../engineering/protection';
import { inheritPerformance, trackPerformance } from '../feedback/performance';
import { startTracking, trackSave } from '../feedback/capture';
import { PROTECH_TENANT } from './tenants';
import { withProTechCopy } from './proposalDefaults';
import { calculateQuote, validateQuoteContent, type QuoteTotals } from '@shared/proposals/calc';
import { LIMITS, QUOTE_DEFAULTS } from '@shared/proposals/constants';
import { addDays, compareDateOnly } from '@shared/proposals/dates';
import {
  quoteContentSchema,
  quoteLineSchema,
  type Opportunity,
  type Quote,
  type QuoteContent,
  type QuoteContentPatch,
  type QuoteLine,
} from '@shared/proposals/schemas';
import { fromZod, invalid, notFound, conflict } from '../http/errors';
import { newId } from '../ids';
import type { WriteEnv } from './env';
import { countRows, getOpportunity, getProducts, getQuote, nextNumber } from './repo';

export function defaultQuoteContent(title: string): QuoteContent {
  return {
    title,
    lines: [],
    discountBps: QUOTE_DEFAULTS.discountBps,
    taxBps: QUOTE_DEFAULTS.taxBps,
    laborTaxBps: QUOTE_DEFAULTS.laborTaxBps,
    laborRateCents: QUOTE_DEFAULTS.laborRateCents,
    laborCostCents: QUOTE_DEFAULTS.laborCostCents,
    laborRateName: '',
    summary: '',
    scope: QUOTE_DEFAULTS.scope,
    terms: QUOTE_DEFAULTS.terms,
    assumptions: '',
    exclusions: '',
    serviceTerms: '',
    revisionNote: '',
    adjustments: [],
    paymentSchedule: QUOTE_DEFAULTS.paymentSchedule.map((m) => ({ ...m })),
    presentation: { ...QUOTE_DEFAULTS.presentation },
    supportPlans: [],
    coverImageUrl: '',
    crew: '',
    paymentTermsKey: '',
  };
}

/** Parses + cross-validates content; throws 422 with field issues. Returns normalized content and totals. */
export function validateContentOrThrow(raw: unknown): { content: QuoteContent; totals: QuoteTotals } {
  const parsed = quoteContentSchema.safeParse(raw);
  if (!parsed.success) throw fromZod(parsed.error, 'The proposal has invalid fields.');
  const { issues, totals } = validateQuoteContent(parsed.data);
  if (issues.length || !totals) throw invalid(issues[0]?.message ?? 'The proposal is invalid.', issues);
  return { content: parsed.data, totals };
}

/** Ownership follows a specific installation. Reusing its line ID must not exempt another item from purchasing. */
function checkLineOwnership(line: Partial<QuoteLine>, prior?: QuoteLine, initialDraft = false) {
  if (!line.clientSupplied && !prior?.clientSupplied) return;
  if (line.clientSupplied !== true || !line.productId || line.kind !== 'equipment' ||
      line.costCents !== 0 || line.priceCents !== 0 || line.ruleKey || line.priceOverride || line.markupBps != null) {
    throw invalid('Client-supplied equipment must keep its catalog match and zero equipment cost and price.');
  }
  if (!prior && initialDraft) return;
  if (!prior?.clientSupplied || prior.productId !== line.productId || prior.sku !== line.sku ||
      prior.manufacturer !== line.manufacturer || prior.model !== line.model || prior.name !== line.name ||
      prior.quantity !== line.quantity || prior.location !== line.location || prior.description !== line.description) {
    throw invalid('Only the consultation draft can identify client-supplied equipment. Add new purchases on separate lines.');
  }
}

/**
 * Applies a partial patch. Omitted fields are preserved. Lines are merged by ID so
 * an older client that omits optional line fields does not erase them.
 */
export function mergeContentPatch(base: QuoteContent, patch: QuoteContentPatch, initialDraft = false): unknown {
  const next: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || k === 'lines' || k === 'presentation') continue;
    next[k] = v;
  }
  if (patch.presentation) next.presentation = { ...base.presentation, ...patch.presentation };
  if (patch.lines) {
    const existing = new Map(base.lines.map((l) => [l.id, l]));
    next.lines = patch.lines.map((l) => {
      const prior = existing.get(l.id);
      const merged: Record<string, unknown> = prior ? { ...prior } : {};
      for (const [k, v] of Object.entries(l)) if (v !== undefined) merged[k] = v;
      checkLineOwnership(merged, prior, initialDraft);
      // Converted approved lines may also live on a stand-alone job proposal.
      if (prior?.changeOrderStaffingLocked && (merged.changeOrderTechnicians !== prior.changeOrderTechnicians
        || merged.changeOrderCrewRateCents !== prior.changeOrderCrewRateCents || merged.priceCents !== prior.priceCents
        || merged.quantity !== prior.quantity || merged.kind !== prior.kind))
        throw invalid('Keep the approved labor and staffing. Add a separate change for new work.');
      if (merged.kind !== 'equipment' || (prior && l.deviceLabor === undefined &&
        (prior.productId !== merged.productId || prior.laborHours !== merged.laborHours)))
        delete merged.deviceLabor;
      // JSON omits undefined. Switching pricing modes must clear the previous mode after a save.
      if (merged.kind !== 'equipment') {
        delete merged.markupBps;
        delete merged.priceOverride;
      } else {
        if (l.priceOverride || merged.costCents === 0) delete merged.markupBps;
        if (l.markupBps != null && !l.priceOverride) delete merged.priceOverride;
      }
      // Backward compatible clients omit the flat basis. A quantity edit must
      // preserve the previous job total. A product swap resets its basis.
      if (prior?.laborBasis && l.laborBasis === undefined &&
        (prior.productId !== merged.productId || prior.kind !== merged.kind)) delete merged.laborBasis;
      if (!merged.laborBasis && (!prior || prior.quantity !== merged.quantity ||
        prior.laborHours !== merged.laborHours || prior.productId !== merged.productId)) {
        const parsed = quoteLineSchema.safeParse(merged);
        if (parsed.success) return stockEdit(parsed.data, prior);
      }
      return merged;
    });
  }
  return next;
}

/** New catalog references must exist in this tenant's catalog. */
export async function assertProductRefs(env: WriteEnv, lines: QuoteLine[], previous: QuoteLine[] = []): Promise<void> {
  const known = new Set(previous.map((l) => l.productId).filter(Boolean) as string[]);
  const fresh = lines.map((l) => l.productId).filter((id): id is string => !!id && !known.has(id));
  if (!fresh.length) return;
  const found = await getProducts(env.ctx.db, env.tenantId, fresh);
  const missing = fresh.filter((id) => !found.has(id));
  if (missing.length) throw invalid(`Catalog product ${missing[0]} was not found in your catalog.`, [{ path: 'lines', message: 'Unknown catalog product reference.' }]);
}

export function isOpportunityClosed(o: Opportunity): boolean {
  return o.stage === 'won' || o.stage === 'lost';
}

export async function requireOpenOpportunity(env: WriteEnv, opportunityId: string, action: string): Promise<Opportunity> {
  const opp = await getOpportunity(env.ctx.db, env.tenantId, opportunityId);
  if (!opp) throw notFound('Opportunity');
  if (opp.stage === 'won') throw conflict(`This opportunity is Won and has a project. Use a project change order instead of ${action}.`, 'opportunity_won');
  if (opp.stage === 'lost') throw conflict(`This opportunity is Lost. Reopen it before ${action}.`, 'opportunity_lost');
  return opp;
}

export async function requireQuote(env: WriteEnv, quoteId: string): Promise<Quote> {
  const q = await getQuote(env.ctx.db, env.tenantId, quoteId);
  if (!q) throw notFound('Proposal');
  return q;
}

export async function writeQuote(env: WriteEnv, q: Quote, totals: QuoteTotals): Promise<void> {
  const content = JSON.stringify({
    title: q.title,
    lines: q.lines,
    pendingProducts: q.pendingProducts,
    discountBps: q.discountBps,
    taxBps: q.taxBps,
    laborTaxBps: q.laborTaxBps,
    laborRateCents: q.laborRateCents,
    laborCostCents: q.laborCostCents,
    laborRateName: q.laborRateName ?? '',
    companyIntro: q.companyIntro,
    summary: q.summary,
    scope: q.scope,
    terms: q.terms,
    assumptions: q.assumptions,
    exclusions: q.exclusions,
    serviceTerms: q.serviceTerms,
    revisionNote: q.revisionNote,
    adjustments: q.adjustments,
    paymentSchedule: q.paymentSchedule,
    presentation: q.presentation,
    supportPlans: q.supportPlans,
    coverImageUrl: q.coverImageUrl,
    ...(q.crewPlan ? { crewPlan: q.crewPlan } : {}),
    crew: q.crew ?? '',
    paymentTermsKey: q.paymentTermsKey ?? '',
  } satisfies QuoteContent);
  // A proposal imported from D-Tools (D-43, DTM-021) is read-only history: no path through here may change it.
  const written = await env.ctx.db
    .prepare(
      `INSERT INTO quotes (id, tenant_id, opportunity_id, number, version, status, expires_on, content, total_cents, parent_quote_id,
         source_transcript_id, accepted_publication_id, acceptance_snapshot, rev, created_at, updated_at)
       VALUES (@id, @tenant, @opp, @number, @version, @status, @expires, @content, @total, @parent, @transcript, @pub, @acc, @rev, @created, @updated)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, expires_on = excluded.expires_on, content = excluded.content,
         total_cents = excluded.total_cents, accepted_publication_id = excluded.accepted_publication_id,
         acceptance_snapshot = excluded.acceptance_snapshot, source_transcript_id = excluded.source_transcript_id,
         rev = excluded.rev, updated_at = excluded.updated_at
       WHERE quotes.source <> 'dtools'`,
    )
    .run({
      id: q.id,
      tenant: env.tenantId,
      opp: q.opportunityId,
      number: q.number,
      version: q.version,
      status: q.status,
      expires: q.expiresOn,
      content,
      total: totals.totalCents,
      parent: q.parentQuoteId,
      transcript: q.sourceTranscriptId,
      pub: q.acceptedPublicationId,
      acc: q.acceptanceSnapshot ? JSON.stringify(q.acceptanceSnapshot) : null,
      rev: env.newRevision,
      created: q.createdAt,
      updated: env.now,
    });
  if (written.changes === 0) throw conflict(IMPORTED_READ_ONLY, 'quote_imported');
  if (env.tenantId === PROTECH_TENANT) {
    await env.ctx.db.transaction(client => snapshotNetwork(drizzle(client, { schema }), q.id, env.newRevision, q.lines, q.parentQuoteId));
  }
}

async function assignMeasurements(env: WriteEnv, q: Quote) {
  if (env.tenantId !== PROTECH_TENANT || q.status !== 'open') return;
  await env.ctx.db.transaction(client =>
    syncRouteMeasurements(drizzle(client, { schema }), env.principal, q.id, env.newRevision, q));
}

export const IMPORTED_READ_ONLY = 'This proposal was imported and is kept as read-only history. Use Revise to make a new ProTech OS version.';

/** Creates a new Open quote record on an open opportunity. Moves New/Discovery opportunities to Estimating. */
export async function createQuoteRecord(
  env: WriteEnv,
  opportunity: Opportunity,
  content: QuoteContent,
  extra: { parentQuoteId?: string | null; sourceTranscriptId?: string | null } = {},
): Promise<Quote> {
  if (await countRows(env.ctx.db, 'quotes', env.tenantId) >= LIMITS.aggregateRecords) {
    throw invalid(`You have reached the limit of ${LIMITS.aggregateRecords} proposals.`);
  }
  const { content: valid, totals } = validateContentOrThrow(env.tenantId === PROTECH_TENANT ? withProTechCopy(content) : content);
  if (valid.lines.some(l => l.clientSupplied)) {
    const parent = extra.parentQuoteId && await requireQuote(env, extra.parentQuoteId);
    if (!parent || parent.opportunityId !== opportunity.id) throw invalid('Client-supplied equipment belongs to the original job.');
    const prior = new Map(parent.lines.map(l => [l.id, l]));
    for (const l of valid.lines) checkLineOwnership(l, prior.get(l.id));
  }
  if (env.tenantId === PROTECH_TENANT && !extra.parentQuoteId) {
    valid.supportPlans = syncPlanRecommendation(valid.supportPlans, totals.totalCents);
  }
  const maxVersion = (
    await env.ctx.db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM quotes WHERE tenant_id = ? AND opportunity_id = ?').get(env.tenantId, opportunity.id) as { v: number }
  ).v;
  const quote: Quote = {
    ...valid,
    id: newId('qt'),
    number: `Q-${await nextNumber(env.ctx.db, env.tenantId, 'next_quote_number')}`,
    opportunityId: opportunity.id,
    version: maxVersion + 1,
    status: 'open',
    expiresOn: addDays(env.today, QUOTE_DEFAULTS.expiryDays),
    parentQuoteId: extra.parentQuoteId ?? null,
    sourceTranscriptId: extra.sourceTranscriptId ?? null,
    acceptedPublicationId: null,
    acceptanceSnapshot: null,
    createdAt: env.now,
    updatedAt: env.now,
    rev: env.newRevision,
  };
  await writeQuote(env, quote, totals);
  await startTracking(env, quote);
  await inheritPerformance(env, quote);
  // A version cannot sidestep pending tests or inherit a purchase approval.
  if (extra.parentQuoteId) await env.ctx.db.prepare(
    `INSERT INTO core.engineering_tests(quote_id,quote_rev,test_key,basis,finding_id,critical,title,steps,equipment,alternatives,assignee,active_at)
      SELECT ?,?,test_key,basis,finding_id,critical,title,steps,equipment,alternatives,assignee,CASE WHEN critical OR finding_id LIKE 'route:%' THEN now() END
      FROM core.engineering_pending_tests WHERE quote_id=?`
  ).run(quote.id, quote.rev, extra.parentQuoteId);
  await assignMeasurements(env, quote);
  if (opportunity.stage === 'new' || opportunity.stage === 'discovery') {
    await env.ctx.db
      .prepare("UPDATE opportunities SET stage = 'estimating', rev = ?, updated_at = ? WHERE tenant_id = ? AND id = ?")
      .run(env.newRevision, env.now, env.tenantId, opportunity.id);
  }
  return quote;
}

/** Read and edit tools use the same rule. Writes join the existing proposal transaction. */
export async function agentCanEdit(db: DB, tenantId: string, id: string, writing: boolean) {
  if (tenantId !== PROTECH_TENANT) return true;
  const inspect = writing ? lockProtection : protection;
  const guard = await db.transaction(client => inspect(drizzle(client, { schema }), id));
  return guard.status === 'internal';
}

/** Staff can recommend a tier or offer monitoring, but cannot redefine offers or record client consent. */
function checkPlanChanges(previous: QuoteContent['supportPlans'], next: QuoteContent['supportPlans']) {
  if (canonicalJson(previous) === canonicalJson(next)) return;
  if ([...previous, ...next].some(p => p.clientChoice || p.cadence)) {
    throw invalid('Client service selections are locked. Only a client can choose their service.');
  }
  for (const monitoring of [false, true]) {
    const before = previous.filter(p => isMonitoring(p) === monitoring);
    const plans = next.filter(p => isMonitoring(p) === monitoring);
    if (monitoring && !plans.length) continue;
    if (standardOffers(plans) && plans.some((p, i) =>
      p.selected !== (!monitoring && i === 0) || !!p.recommended !== (!monitoring && i === 0))) {
      throw invalid('Choose one recommendation and offer higher tiers as alternatives. Monitoring is optional.');
    }
    // Preserve the original definitions of existing negotiated offers, including historical prices.
    if (plans.length === before.length && plans.every((p, i) => samePlanDefinition(p, before[i]!))) continue;
    const standard = monitoring ? monitoringPlans() : servicePlansForTotal(0);
    const start = monitoring ? 0 : standard.findIndex(p => p.tier === plans[0]?.tier);
    const expected = standard.slice(start);
    if (start === -1 || plans.length !== expected.length || !plans.every((p, i) => samePlanDefinition(p, expected[i]!))) {
      throw invalid('Service plan definitions are locked. Choose a standard recommendation and its higher alternatives.');
    }
  }
}

/** Applies a validated patch to an Open quote. */
export async function saveQuoteContent(env: WriteEnv, quote: Quote, patch: QuoteContentPatch & { expiresOn?: string }, agentEdit = false): Promise<Quote> {
  if (quote.status !== 'open') {
    throw conflict(`${quote.number} is ${quote.status}. Only Open proposals can change; reopen it or create a new version.`, 'quote_locked');
  }
  // A bot using the existing editor must not bypass the same job history
  // checks by editing an open copy instead of using a correction decision.
  if ((agentEdit || env.principal.via === 'token') && !(await agentCanEdit(env.ctx.db, env.tenantId, quote.id, true))) {
    throw conflict('This design needs owner review in Engineering.', 'quote_protected');
  }
  const opp = await requireOpenOpportunity(env, quote.opportunityId, 'editing this proposal');
  void opp;
  const { expiresOn, ...contentPatch } = patch;
  if (!agentEdit && env.principal.via === 'token' && patch.pendingProducts !== undefined &&
      canonicalJson(patch.pendingProducts) !== canonicalJson(quote.pendingProducts ?? [])) {
    throw conflict('Use the draft proposal edit tool to match pending products to verified catalog items.', 'pending_equipment');
  }
  if (env.tenantId === PROTECH_TENANT && quote.companyIntro) {
    if (contentPatch.companyIntro !== undefined && !contentPatch.companyIntro.trim()) throw invalid('Enter a company introduction.');
    if (contentPatch.serviceTerms !== undefined && !contentPatch.serviceTerms.trim()) throw invalid('Enter the terms of service.');
  }
  // Only the initial consultation save carries this internal scope. Portal choices also run as system.
  const initialDraft = env.tenantId === PROTECH_TENANT && env.principal.userId === 'system' &&
    env.principal.via === 'session' && env.principal.scopes.includes('consultation-draft');
  const merged = mergeContentPatch(quote, contentPatch, initialDraft);
  const checked = validateContentOrThrow(merged);
  const previous = calculateQuote(quote);
  const reprice = env.tenantId === PROTECH_TENANT && needsRuleReprice(checked.content, previous, checked.totals);
  const { content, totals } = reprice
    ? validateContentOrThrow(repriceRuleLines(checked.content,
        await env.ctx.db.transaction(client => getBusinessRules(drizzle(client, { schema })))))
    : checked;
  if (env.tenantId === PROTECH_TENANT && env.principal.userId !== 'system') {
    if (patch.supportPlans) checkPlanChanges(quote.supportPlans, content.supportPlans);
    content.supportPlans = syncPlanRecommendation(content.supportPlans, totals.totalCents);
  }
  await assertProductRefs(env, content.lines, quote.lines);
  const next: Quote = { ...quote, ...content, expiresOn: expiresOn !== undefined && expiresOn !== '' ? expiresOn : quote.expiresOn };
  await writeQuote(env, next, totals);
  await assignMeasurements(env, next);
  await trackSave(env, quote, next, agentEdit);
  const human = env.principal.via === 'session' && env.principal.userId !== 'system' && !agentEdit;
  await trackPerformance(env, next, human ? quote : undefined);
  return next;
}

export function isExpired(quote: Pick<Quote, 'expiresOn'>, today: string): boolean {
  return !!quote.expiresOn && compareDateOnly(quote.expiresOn, today) < 0;
}

export function totalsOf(content: QuoteContent): QuoteTotals {
  return calculateQuote(content);
}

/** Deep copy with fresh line IDs (templates). */
export function withFreshLineIds(content: QuoteContent): QuoteContent {
  const copy = structuredClone(content);
  copy.lines = copy.lines.map((l) => ({ ...l, id: newId('ln', 8) }));
  return copy;
}
