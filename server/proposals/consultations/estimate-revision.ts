import { creditIncludedParts } from './design-review';
import { isResearchEnabled } from '../../openrouter/research';
import { collectRequests, sourceProducts } from './estimate-sourcing';
import { randomUUID } from 'node:crypto';
import type { EstimateReport } from '@shared/estimating';
import { estimateAI, isStandardEstimatePart, type EstimateOptions, type EstimatePass } from './estimate-ai';
import { checkDependencies, holdUnsupportedPromises } from './estimate-dependencies';
import { standardsGaps } from './standards-checks';
import { designFeedback, reviewEstimate } from './estimate-engineering';
import { searchEstimateCatalog, searchPhrases } from './estimate-search';
import { excerpts, OpenAIDraftError } from './openai-draft';
import { reconcileRequests, quotedToOrder } from './estimate-requests';
import { reviewLandscapeAudio } from './installation-audio';

type Review = EstimateReport['engineering'];
const omission =
  /\b(?:missing|omitted|not (?:included|listed|specified|present)|without |no (?:compatible |matching )?(?:device|power|mount|switch|module|controller|hardware|equipment|cable|contact|adapter)|requires? (?:an? |additional )|add (?:an? |the ))/i;

// Only design findings go to Sales, never vendor links, evidence from other jobs,
// private notes, prices, historical data or benchmark details.
function suggestions(questions: string[]) {
  return questions
    .filter(
      (q) => omission.test(q) || /\b(?:catalog|source|sourced|unavailable|not found|omitted equipment)\b/i.test(q),
    )
    .flatMap((q) => excerpts(q))
    .map((q) => q.replace(/^(?:can|could|which|should|what|please)\s+(?:we |the )?/i, '').slice(0, 100));
}

// Group related catalog lookups for one review without suppressing model or
// quantity differences. Queries are internal search hints, never billable lines.
export function groupRequirements(raw: string[], questions: string[]) {
  const key = (text: string) =>
    text
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[?.!]+$/, '')
      .trim();
  const seen = new Set<string>();
  const result = questions.filter((q) => {
    const normalized = key(q);
    if (!normalized || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
  const buckets = new Map<string, string[]>();
  const categories: [string, RegExp][] = [
    ['wiring', /\b(?:cat ?[56]a?|ethernet|rj45|patch|keystone|termination|cables?|wire|hdmi)\b/i],
    ['network', /\b(?:router|gateway|switch|access point|wifi|wi-fi|poe|network)\b/i],
    ['security', /\b(?:alarm|sensor|camera|contact|lock|deadbolt|doorbell|keypad|siren|security)\b/i],
    ['rack', /\b(?:rack|power|vented|shelf|surge|pdu)\b/i],
    ['audio and video', /\b(?:tv|mount|speaker|receiver|audio|soundbar|amplifier|projector|display)\b/i],
  ];
  for (const phrase of raw) {
    const normalized = key(phrase);
    if (!normalized || seen.has(normalized)) continue;
    const category = categories.find(([, match]) => match.test(phrase))?.[0] || 'other';
    const bucket = buckets.get(category) || [];
    bucket.push(phrase.trim());
    buckets.set(category, bucket);
    seen.add(normalized);
  }
  for (const [category, items] of buckets) {
    for (let i = 0; i < items.length; i += 3)
      result.push('Confirm outstanding equipment for ' + category + ' · ' + items.slice(i, i + 3).join(' · '));
  }
  return result;
}

export async function reviseEstimate(opts: EstimateOptions, id: string, deadline: number, first: EstimatePass) {
  let draft = first;
  const review = () => [
    ...checkDependencies(draft.plan, opts.transcript),
    ...standardsGaps(draft.plan, opts.transcript),
  ];
  const revisions: NonNullable<EstimateReport['revisions']> = [];
  const seen = new Set<string>();
  let stalled = false;
  async function repair(round: number, feedback: string[]) {
    // Leave engineering gaps visible, but a factory quote cannot be
    // filled by another pass through the same stock list.
    const custom = draft.plan.pendingProducts?.filter(quotedToOrder) ?? [];
    const dependencies = review().filter(gap => !gap.key.startsWith('scope.') ||
      !custom.some(p => gap.searches.some(search => search.length >= 4 &&
        p.query.toLowerCase().split(/[^a-z0-9]+/).includes(search.toLowerCase()))));
    if (custom.length && !draft.searches.length && !dependencies.some(d => d.searches.length) &&
        !suggestions(draft.plan.openQuestions).length) return false;
    const specialtyOnly = Boolean(first.designed || localOnly);
    // A site check cannot be answered by re-reading a catalog. Keep all
    // findings for review. Only look up concrete shortages or actual orders.
    const shortages = dependencies.filter(d => d.critical);
    const requested = searchPhrases(
      specialtyOnly ? draft.searches.filter(q => !draft.plan.pendingProducts?.some(p => p.query === q) ||
        draft.plan.pendingProducts.some(p => p.query === q && p.evidence && !p.productId && !p.sourceUrl)) : [
        ...shortages.filter(d => d.key.startsWith('scope.')).flatMap(d => d.searches),
        ...shortages.map(d => d.searches[0]).filter(Boolean),
        ...draft.searches,
        ...shortages.flatMap(d => d.searches.slice(1)),
        ...suggestions(draft.plan.openQuestions),
        ...suggestions(feedback),
      ],
      seen,
    );
    if (!requested.length) return false;
    // A free exact match and the correction on remaining requests are one round.
    const rev: (typeof revisions)[number] = revisions.find(r => r.round === round) ?? { round, searches: 0, added: [], notes: [] };
    const { notes, added } = rev;
    if (!revisions.includes(rev)) revisions.push(rev);
    const hold = (message: string) => {
      notes.push(message);
      draft.plan.openQuestions.push(message);
      stalled = true;
      return false;
    };
    if (deadline - Date.now() < 30000)
      return hold('The correction window ended. Review outstanding equipment before presentation.');
    try {
      requested.forEach((q) => seen.add(q));
      // A second destination may call for the same model. Verification
      // requires a separate grounded request before reusing a prior SKU.
      const excluded = new Set(draft.plan.lines.filter(l => !draft.plan.pendingProducts?.some(
        r => r.evidence && r.room && r.quantity && r.room.toLowerCase() !== l.room.toLowerCase(),
      )).map((l) => l.productId).filter((v): v is string => !!v));
      const matched = await searchEstimateCatalog(opts.db, requested, opts.rulesText, excluded);
      const products = specialtyOnly
        ? matched.filter((p) => !isStandardEstimatePart(p.sku))
        : matched;
      rev.searches = Math.max(rev.searches, requested.length);
      // A named pending request is already visible. Do not repeat it as a
      // generic warning when there is no local product for a focused pass.
      if (!products.length && sourcing) return false;
      if (!products.length) return hold('No additional verified catalog matches. Check the outstanding requirements.');
      const time = Math.min(specialtyOnly ? 105000 : 70000, deadline - Date.now() - 10000);
      if (time < 15000) return hold('Insufficient time for another correction. Review remaining design requirements.');
      const corrected = await estimateAI(
        { ...opts, signal: AbortSignal.timeout(time) },
        {
          previous: draft,
          products,
          specialtyOnly,
          feedback: [
            ...dependencies.filter((d) => d.key.startsWith('scope.')),
            ...dependencies.filter((d) => !d.key.startsWith('scope.')),
          ]
            .map((d) => d.question)
            .concat(feedback),
        },
      );
      const newLines = corrected.plan.lines.slice(draft.plan.lines.length);
      reconcileRequests(draft.plan.pendingProducts, corrected);
      if (!newLines.length) {
        notes.push('No additional equipment passed the catalog and evidence checks.');
        draft.plan.openQuestions = [...new Set([...draft.plan.openQuestions, ...corrected.plan.openQuestions])];
        // A correction can clarify the route without adding another product.
        if (corrected.plan.prewire?.length) draft.plan.prewire = corrected.plan.prewire;
        draft.options = corrected.options;
        if (corrected.searches.length) {
          draft.searches = corrected.searches;
          draft.plan.pendingProducts = corrected.plan.pendingProducts;
        }
        return false;
      }
      // Do not overwrite surviving evidence or bill an extra allowance a second time.
      const parts = /\bparts (?:&|and) materials\b/i;
      if (corrected.plan.lines.filter((l) => parts.test(l.name)).length > 1)
        return hold('Review duplicate materials allowances. The proposed additions were held.');
      added.push(...newLines.map((l) => l.quantity + ' × ' + l.name + ' · ' + l.room));
      notes.push('Added only verified catalog lines with supporting transcript excerpts.');
      if (specialtyOnly) {
        corrected.plan.openQuestions = [...new Set([...draft.plan.openQuestions, ...corrected.plan.openQuestions])];
      }
      draft = corrected;
      return true;
    } catch (e) {
      return hold(
        e instanceof OpenAIDraftError
          ? 'Correction paused. ' + e.message
          : 'Correction unavailable. Check the remaining design requirements.',
      );
    }
  }
  // Local SKU recovery uses the same verified prices and speech checks in
  // production, private replays and rehearsals. It never needs a web key.
  // Only an opted-in live run can request external research or stage products.
  // Remove filled requests before searching or calling a provider. A pending
  // lookup in another room, quantity or variant still needs its own match.
  const requested = draft.searches;
  reconcileRequests(undefined, draft);
  draft.searches = requested.filter(q => draft.searches.includes(q));
  const recover = opts.db && (!first.designed || first.specialtyRecovery);
  const research = Boolean(recover && !opts.blind && await isResearchEnabled(opts.db).catch(() => false));
  if (research) collectRequests(opts, draft);
  const sourcing = research && !!draft.plan.pendingProducts?.length;
  const grounded = draft.plan.pendingProducts?.some(p => p.evidence && p.quantity && p.room);
  if (sourcing || (recover && grounded)) {
    try {
      const local = await sourceProducts(opts, id, deadline, draft, research);
      if (sourcing || local.added.length) revisions.push(local);
    } catch {
      draft.plan.openQuestions.push('Correction unavailable. Check outstanding equipment before presentation.');
    }
  }
  // Research may resolve only some products. A live design can still use
  // the short, request-only match pass for its remaining catalog candidates.
  // A specialty-only job may not have standard assemblies. Resolve its
  // precise open requests with the short input as long as no other system
  // was missed. The original evidence checks still run on the full text.
  const localOnly = !first.designed && !!opts.standards && grounded && draft.searches.length > 0 &&
    !review().some(g => g.key.startsWith('scope.') && g.critical);
  const focused = localOnly || first.designed && first.specialtyRecovery && draft.searches.length && (!sourcing || opts.standards);
  if (focused || (!sourcing && !first.designed)) {
    await repair(1, first.designed ? [] : designFeedback(draft.plan));
  }
  // Engineering inspects the corrected configuration. Its review can request one
  // more catalog pass. Reserve against the monthly allowance for every paid check.
  const credits = creditIncludedParts(draft, opts.transcript);
  let engineering: Review = await reviewEstimate(opts.db, id, draft.plan, deadline, opts.blind);
  const unresolved = engineering.findings.filter((f) => f.startsWith('Critical'));
  const critical = unresolved.flatMap((f) => excerpts(f)).slice(0, 15);
  if (!sourcing && !first.designed && !localOnly && !stalled && (await repair(2, [...critical, ...designFeedback(draft.plan)]))) {
    credits.push(...creditIncludedParts(draft, opts.transcript));
    const updated = await reviewEstimate(opts.db, randomUUID(), draft.plan, deadline, opts.blind);
    engineering = {
      ...updated,
      searches: engineering.searches + updated.searches,
      costCents:
        engineering.costCents === null || updated.costCents === null ? null : engineering.costCents + updated.costCents,
      findings:
        updated.status === 'completed'
          ? updated.findings
          : [...new Set(['The revised design still needs verification.', ...updated.findings, ...unresolved])],
    };
  }
  reconcileRequests(undefined,draft);
  reviewLandscapeAudio(draft.plan, opts.origin);
  const gaps = review();
  draft.plan.openQuestions = groupRequirements(draft.searches, draft.plan.openQuestions);
  if (draft.plan.pendingProducts?.length) draft.plan.finished = false;
  holdUnsupportedPromises(draft.plan, gaps);
  if (revisions.length === 2 && gaps.length)
    revisions[1].notes.push('Remaining gaps require review after two correction passes.');
  return { ...draft, engineering, revisions, gaps, credits };
}
