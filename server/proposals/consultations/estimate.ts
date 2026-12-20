import type { Db } from '../../db';
import type { EstimateReport } from '@shared/estimating';
import { calculateQuote, isLineIncluded } from '@shared/proposals/calc';
import { applyPricingRules, checkPricingRules, minimumExpiry } from '@shared/proposals/pricing-rules';
import { getBusinessRules } from '../../rules/store';
import { newId } from '../ids';
import { defaultQuoteContent, validateContentOrThrow } from '../services/quotes';
import { linesFromPlan } from './materialize';
import { getQuote } from '../services/repo';
import { os } from '../os/context';
import { estimateAI } from './estimate-ai';
import { compareHistory } from './history';
import { reviewEstimate } from './estimate-engineering';
import { recordDraftUsage } from './estimate-store';
import { currentSalesRules } from './settings';
import type { EstimateMatch } from './estimate-match';
import type { FetchLike } from './transcribe';
import { OpenAIDraftError } from './openai-draft';

export const SALES_GUIDANCE = `Group confirmed equipment by room. Combine identical products only within the same room.
Keep rack equipment in the rack location. Check included rack accessories, vented gaps and storage.
Do not add an OvrC hub by default with UniFi routing. Do not mix Ring and UniFi video unless explicitly requested.
Include a cellular communicator with Honeywell alarms. Do not double bill bundled adapters. Verify outdoor ratings, amplifier zones and surround amplification.
Never sell an existing or client-supplied device. Ask about installation labor separately.
Preferred product: ceiling speaker = Origin Acoustics | D85
Preferred product: in-ceiling speaker = Origin Acoustics | D85`;

export function estimateTax(site: string) {
  // Preliminary equipment-only estimating convention. Tax treatment remains for review.
  if (!/\b(?:PA|Pennsylvania)\s+\d{5}\b/i.test(site)) return 0;
  if (/\bPhiladelphia\b/i.test(site)) return 800;
  if (/\b(?:Pittsburgh|Allegheny County)\b/i.test(site)) return 700;
  return 600;
}
export async function estimate(
  db: Db,
  params: {
    id: string;
    apiKey: string;
    transcript: string;
    recordedAt: Date | null;
    match: EstimateMatch;
    deadline: number;
    excludeQuoteId: string | null;
    fetch?: FetchLike;
  },
) {
  const { id, apiKey, transcript, recordedAt, match, deadline, excludeQuoteId } = params;
  const rulesText = await currentSalesRules(db, SALES_GUIDANCE);
  if (deadline - Date.now() < 15000) throw new OpenAIDraftError('Insufficient time to estimate. The transcript was saved.');
  let inputTokens = 0,
    outputTokens = 0,
    costMicros = 0;
  const { plan, evidence } = await estimateAI({
    db,
    apiKey,
    transcript,
    rulesText,
    fetch: params.fetch,
    signal: AbortSignal.timeout(Math.min(145000, deadline - Date.now())),
    onUsage: async (u) => {
      inputTokens += u.inputTokens;
      outputTokens += u.outputTokens;
      costMicros += await recordDraftUsage(db, id, u);
    },
  });
  const history = await compareHistory(db, plan, {
    excludeCustomerId: match.customerId,
    excludeQuoteId,
    before: recordedAt,
    transcript,
  });
  const rules = await getBusinessRules(db);
  const taxBps = estimateTax(match.site);
  const base = defaultQuoteContent(plan.title);
  base.taxBps = taxBps;
  base.laborTaxBps = 0;
  base.lines = linesFromPlan(plan);
  const { content } = applyPricingRules(base, rules, {
    crew: 'standard',
    paymentTermsKey: 'standard',
    newId: (p) => newId(p, 8),
  });
  const totals = content.lines.length ? validateContentOrThrow(content).totals : calculateQuote(content);
  const today = new Date().toISOString().slice(0, 10);
  const checks = checkPricingRules(content, rules, { today, expiresOn: minimumExpiry(rules, today), totals }).map(
    (i) => i.message,
  );
  if (!match.customerId) checks.push(match.reason);
  checks.push(
    taxBps
      ? 'Verify site jurisdiction and equipment tax before presentation.'
      : 'No confirmed tax jurisdiction. Review tax before presentation.',
  );
  for (const line of plan.lines) {
    if (line.costCents >= line.priceCents) checks.push('Verify catalog margin for ' + line.name + '.');
    if (line.laborHoursPerUnit <= 0.01 && /\b(wire|cable|cabling)\b/i.test(line.name))
      checks.push('Confirm installation hours for ' + line.name + '.');
  }
  const engineering = await reviewEstimate(db, id, plan, deadline);
  if (engineering.status !== 'completed') checks.push('Engineering requires review (' + engineering.status + ').');
  if (!engineering.sources?.length) checks.push('No cited online product evidence. Verify compatibility before presenting.');
  const items = plan.lines.map((l, i) => ({
    name: l.name,
    sku: l.sku,
    room: l.room,
    quantity: l.quantity,
    hours: (totals.lines[base.lines[i].id]?.laborHundredths ?? 0) / 100,
    equipmentCents: totals.lines[base.lines[i].id]?.extendedCents ?? 0,
    evidence: evidence.find((e) => e.lineKey === l.key)?.quote ?? '',
  }));
  const report: EstimateReport = {
    title: plan.title,
    summary: plan.summary,
    scope: plan.scope,
    assumptions: plan.assumptions,
    questions: [...plan.openQuestions],
    checks,
    items,
    history,
    engineering,
    recordedAt: recordedAt?.toISOString() ?? null,
    customer: match.name,
    matchReason: match.reason,
    hours: totals.hours,
    rateCents: content.laborRateCents,
    taxPercent: taxBps / 100,
    equipmentCents: totals.equipmentCents - totals.allowanceCents,
    laborCents: totals.laborCents,
    feesCents: totals.allowanceCents,
    taxCents: totals.taxCents,
    totalCents: totals.totalCents,
    benchmark: null,
    stages: [
      { stage: 'Catalog and historical comparisons', costCents: 0 },
      { stage: 'OpenAI estimating', costCents: costMicros / 10000 },
      { stage: 'Engineering', costCents: engineering.costCents },
    ],
  };
  plan.openQuestions = [
    ...new Set([...plan.openQuestions, ...checks, ...engineering.findings.filter((x) => x.startsWith('Critical'))]),
  ];
  plan.finished = !plan.openQuestions.length;
  return { plan, report, evidence, inputTokens, outputTokens, costMicros, taxBps };
}

// Read the reference only AFTER the proposed design, pricing and research are finalized.
export async function attachComparison(report: EstimateReport, quoteId: string, transcriptId: string) {
  const { ctx, tenantId } = await os();
  const reference = await getQuote(ctx.db, tenantId, quoteId);
  if (!reference || reference.sourceTranscriptId !== transcriptId) return;
  const totals = calculateQuote(reference);
  const counts = (items: { sku: string; name: string; quantity: number }[]) => {
    const m = new Map<string, number>();
    for (const item of items) {
      const k = (item.sku || item.name).trim().toUpperCase();
      m.set(k, (m.get(k) || 0) + item.quantity);
    }
    return m;
  };
  const previous = counts(reference.lines.filter((l) => isLineIncluded(l) && l.kind === 'equipment'));
  const current = counts(report.items);
  const differences = [...new Set([...previous.keys(), ...current.keys()])]
    .filter((k) => previous.get(k) !== current.get(k))
    .map((k) => k + ' · benchmark ' + (previous.get(k) || 0) + ' → estimate ' + (current.get(k) || 0));
  report.benchmark = { number: reference.number, totalCents: totals.totalCents, hours: totals.hours, differences };
}
