import { randomUUID } from 'node:crypto';
import type { EstimateReport } from '@shared/estimating';
import { estimateAI, type EstimateOptions, type EstimatePass } from './estimate-ai';
import { checkDependencies } from './estimate-dependencies';
import { designFeedback, reviewEstimate } from './estimate-engineering';
import { searchEstimateCatalog, searchPhrases } from './estimate-search';
import { excerpts, OpenAIDraftError } from './openai-draft';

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

export async function reviseEstimate(opts: EstimateOptions, id: string, deadline: number, first: EstimatePass) {
  let draft = first;
  const revisions: NonNullable<EstimateReport['revisions']> = [];
  const seen = new Set<string>();
  let stalled = false;
  async function repair(round: number, feedback: string[]) {
    const dependencies = checkDependencies(draft.plan, opts.transcript);
    const requested = searchPhrases([
      ...dependencies.filter((d) => d.key.startsWith('scope.')).flatMap((d) => d.searches),
      ...draft.searches,
      ...dependencies.map((d) => d.searches[0]).filter(Boolean),
      ...dependencies.flatMap((d) => d.searches.slice(1)),
      ...suggestions(draft.plan.openQuestions),
      ...suggestions(feedback),
    ]).filter((s) => !seen.has(s));
    if (!requested.length) return false;
    const notes: string[] = [];
    const added: string[] = [];
    const rev = { round, searches: 0, added, notes };
    revisions.push(rev);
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
      const excluded = new Set(draft.plan.lines.map((l) => l.productId).filter((v): v is string => !!v));
      const products = await searchEstimateCatalog(opts.db, requested, opts.rulesText, excluded);
      rev.searches = requested.length;
      if (!products.length) return hold('No additional verified catalog matches. Check the outstanding requirements.');
      const time = Math.min(70000, deadline - Date.now() - 10000);
      if (time < 15000) return hold('Insufficient time for another correction. Review remaining design requirements.');
      const corrected = await estimateAI(
        { ...opts, signal: AbortSignal.timeout(time) },
        {
          previous: draft,
          products,
          feedback: [...dependencies.map((d) => d.question), ...feedback],
        },
      );
      const newLines = corrected.plan.lines.slice(draft.plan.lines.length);
      if (!newLines.length) {
        notes.push('No additional equipment passed the catalog and evidence checks.');
        draft.plan.openQuestions = [...new Set([...draft.plan.openQuestions, ...corrected.plan.openQuestions])];
        // A correction can clarify the route without adding another product.
        if (corrected.plan.prewire?.length) draft.plan.prewire = corrected.plan.prewire;
        draft.options = corrected.options;
        draft.searches = corrected.searches;
        return false;
      }
      // Do not overwrite surviving evidence or bill an extra allowance a second time.
      const parts = /\bparts (?:&|and) materials\b/i;
      if (corrected.plan.lines.filter((l) => parts.test(l.name)).length > 1)
        return hold('Review duplicate materials allowances. The proposed additions were held.');
      added.push(...newLines.map((l) => l.quantity + ' × ' + l.name + ' · ' + l.room));
      notes.push('Added only verified catalog lines with supporting transcript excerpts.');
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
  await repair(1, designFeedback(draft.plan));
  // Engineering inspects the corrected configuration. Its review can request one
  // more catalog pass. Reserve against the monthly allowance for every paid check.
  let engineering: Review = await reviewEstimate(opts.db, id, draft.plan, deadline, opts.blind);
  const unresolved = engineering.findings.filter((f) => f.startsWith('Critical'));
  const critical = unresolved.flatMap((f) => excerpts(f)).slice(0, 15);
  if (!stalled && (await repair(2, [...critical, ...designFeedback(draft.plan)]))) {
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
  const gaps = checkDependencies(draft.plan, opts.transcript);
  for (const missing of draft.searches)
    if (!draft.plan.openQuestions.some((q) => q.toLowerCase().includes(missing.toLowerCase())))
      draft.plan.openQuestions.push('Confirm outstanding equipment requirement · ' + missing);
  if (revisions.length === 2 && gaps.length)
    revisions[1].notes.push('Remaining gaps require review after two correction passes.');
  return { ...draft, engineering, revisions, gaps };
}
