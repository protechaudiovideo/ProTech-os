import type { Product } from '@shared/proposals/schemas';
import { hasMaxDecimals } from '@shared/proposals/money';
import { LIMITS } from '@shared/proposals/constants';
import {
  evidenceOccursIn,
  type AnalysisItem,
  type AnalysisRequirement,
  type SourceRef,
  type TranscriptAnalysis,
  type TranscriptSegment,
} from '@shared/proposals/transcript';
import { ANALYSIS_LIMITS, type RawAnalysis } from './schema';

/**
 * Server-side grounding of model output. Exact matching proves a cited passage exists
 * in the claimed segment; it does not prove the product inference is right — the owner
 * still reviews every suggestion.
 */
const clip = (s: string, n: number) => {
  const t = s.trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export function groundAnalysis(
  raw: RawAnalysis,
  segments: TranscriptSegment[],
  candidates: Product[],
  meta: { generatedAt: string; provider: string; model: string; responseId?: string },
): TranscriptAnalysis {
  const warnings: string[] = [];
  const segById = new Map(segments.map((s) => [s.id, s]));
  const candidateById = new Map(candidates.map((p) => [p.id, p]));
  let removedCitations = 0;

  const groundRefs = (refs: RawAnalysis['requirements'][number]['sourceRefs']): SourceRef[] => {
    const out: SourceRef[] = [];
    for (const r of refs.slice(0, ANALYSIS_LIMITS.citationsPerItem)) {
      const seg = segById.get(r.segmentId.trim());
      const quote = clip(r.quote, ANALYSIS_LIMITS.quote);
      if (!seg || !evidenceOccursIn(seg, quote)) {
        removedCitations++;
        continue;
      }
      out.push({ segmentId: seg.id, quote, timestamp: seg.start, speaker: seg.speaker });
    }
    removedCitations += Math.max(0, refs.length - ANALYSIS_LIMITS.citationsPerItem);
    return out;
  };

  const capList = (xs: string[], label: string) => {
    if (xs.length > ANALYSIS_LIMITS.listEntries) warnings.push(`Only the first ${ANALYSIS_LIMITS.listEntries} ${label} were kept.`);
    return xs
      .slice(0, ANALYSIS_LIMITS.listEntries)
      .map((x) => clip(x, ANALYSIS_LIMITS.shortText))
      .filter(Boolean);
  };

  if (raw.requirements.length > ANALYSIS_LIMITS.requirements) warnings.push(`Only the first ${ANALYSIS_LIMITS.requirements} requirements were kept.`);
  const requirements: AnalysisRequirement[] = raw.requirements.slice(0, ANALYSIS_LIMITS.requirements).map((r) => {
    const sourceRefs = groundRefs(r.sourceRefs);
    return { description: clip(r.description, ANALYSIS_LIMITS.shortText), sourceRefs, verified: sourceRefs.length > 0 };
  });

  if (raw.proposedItems.length > ANALYSIS_LIMITS.proposedItems) warnings.push(`Only the first ${ANALYSIS_LIMITS.proposedItems} suggested items were kept.`);
  let unmatched = 0;
  let unknownIds = 0;
  let noQty = 0;
  let low = 0;
  const proposedItems: AnalysisItem[] = raw.proposedItems.slice(0, ANALYSIS_LIMITS.proposedItems).map((it) => {
    const flags: string[] = [];
    const sourceRefs = groundRefs(it.sourceRefs);
    if (it.sourceRefs.length && sourceRefs.length < Math.min(it.sourceRefs.length, ANALYSIS_LIMITS.citationsPerItem)) flags.push('One or more citations did not match the transcript and were removed.');
    let product = null as AnalysisItem['product'];
    let catalogProductId: string | null = null;
    if (it.catalogProductId) {
      const p = candidateById.get(it.catalogProductId.trim());
      if (p && p.pricingStatus !== 'needs_price') {
        catalogProductId = p.id;
        product = {
          id: p.id,
          name: p.name,
          manufacturer: p.manufacturer,
          model: p.model,
          sku: p.sku,
          priceCents: p.priceCents,
          pricingStatus: p.pricingStatus,
          imageUrl: p.imageUrl,
        };
        if (p.pricingStatus === 'sample') flags.push('Matched product has a SAMPLE price, not an approved price.');
      } else {
        unknownIds++;
        flags.push('The suggested catalog ID was not among the supplied catalog candidates, so no product is matched.');
      }
    }
    if (!catalogProductId) unmatched++;
    let quantity: number | null = null;
    if (it.quantity !== null) {
      if (Number.isFinite(it.quantity) && it.quantity >= LIMITS.quantityMin && it.quantity <= LIMITS.quantityMax && hasMaxDecimals(it.quantity, 4)) quantity = it.quantity;
      else flags.push('The suggested quantity was out of range and was cleared.');
    }
    if (quantity === null) noQty++;
    if (it.confidence === 'low') low++;
    if (!sourceRefs.length) flags.push('No verified evidence in the transcript.');
    return {
      description: clip(it.description, ANALYSIS_LIMITS.shortText),
      catalogProductId,
      quantity,
      location: clip(it.location, LIMITS.group),
      system: clip(it.system, LIMITS.group),
      rationale: clip(it.rationale, ANALYSIS_LIMITS.shortText),
      confidence: it.confidence,
      sourceRefs,
      verified: sourceRefs.length > 0,
      product,
      flags,
    };
  });

  if (removedCitations) warnings.push(`${removedCitations} citation${removedCitations === 1 ? '' : 's'} did not match the cited transcript segment and ${removedCitations === 1 ? 'was' : 'were'} removed.`);
  const unverifiedReqs = requirements.filter((r) => !r.verified).length;
  if (unverifiedReqs) warnings.push(`${unverifiedReqs} requirement${unverifiedReqs === 1 ? ' has' : 's have'} no verified transcript evidence — confirm with the client.`);
  if (unknownIds) warnings.push(`${unknownIds} suggestion${unknownIds === 1 ? '' : 's'} referenced catalog IDs that were not supplied; those were left unmatched.`);
  if (unmatched) warnings.push(`${unmatched} suggestion${unmatched === 1 ? ' has' : 's have'} no catalog match and will not be added automatically.`);
  if (noQty) warnings.push(`${noQty} suggestion${noQty === 1 ? ' has' : 's have'} no stated quantity — set quantities in the editor.`);
  if (low) warnings.push(`${low} suggestion${low === 1 ? ' is' : 's are'} low confidence.`);
  if (!proposedItems.length) warnings.push('No equipment was identified in this transcript.');

  return {
    title: clip(raw.title, ANALYSIS_LIMITS.title),
    summary: clip(raw.summary, ANALYSIS_LIMITS.summary),
    scope: clip(raw.scope, ANALYSIS_LIMITS.scope),
    assumptions: capList(raw.assumptions, 'assumptions'),
    exclusions: capList(raw.exclusions, 'exclusions'),
    questions: capList(raw.questions, 'questions'),
    requirements,
    proposedItems,
    warnings,
    generatedAt: meta.generatedAt,
    provider: { provider: meta.provider, model: meta.model, ...(meta.responseId ? { responseId: meta.responseId } : {}) },
    candidateCount: candidates.length,
  };
}
