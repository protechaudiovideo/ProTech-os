import { checkFinalDesign } from './design-review';
import { reconcileWiringChecks } from './prewire-confirmed';
import { calculatorVersions } from './calculator-revisions';
import { loadCatalog } from '../../origin/catalog';
import { sql } from 'drizzle-orm';
import { surveySite } from './site-survey';
import type { Db } from '../../db';
import type { EstimateReport } from '@shared/estimating';
import { calculateQuote, isLineIncluded } from '@shared/proposals/calc';
import { isMonitoring } from '@shared/proposals/service-plans';
import {
  applyPricingRules,
  checkPricingRules,
  minimumExpiry,
  constructionFromScope,
  termsForConstruction,
  NEW_PROPOSAL_CREW,
} from '@shared/proposals/pricing-rules';
import { getBusinessRules } from '../../rules/store';
import { newId } from '../ids';
import { defaultQuoteContent, validateContentOrThrow } from '../services/quotes';
import { consultationQuotePatch } from './materialize';
import { withProTechCopy } from '../services/proposalDefaults';
import { monitoringDecision } from './monitoring';
import { ownerConfirmations } from './estimate-questions';
import { installationScope } from './installation-scope';
import { getQuote } from '../services/repo';
import { os } from '../os/context';
import { ESTIMATE_MODEL, estimateAI, type EstimateOptions } from './estimate-ai';
import { approvedPreferences } from '../feedback/store';
import { designStandards, selectStandards } from './standards-library';
import { compareHistory } from './history';
import { reviseEstimate } from './estimate-revision';
import { laborMix } from './labor-mix';
import { estimateCompleteness } from './estimate-completeness';
import { sourceOutletParts } from './installation-outlets';
import { ownerSuppliedDataCable } from './installation-materials';
import { reviewCrewTime } from './crew-time-review';
import { customProgramming, freezeDeviceMinutes, minutesSummary } from './programming';
import { estimateStaffing } from './crew-headcount';
import { pendingSpeakerPair } from './installation-pending-pair';
import { applyCrewCommitments, crewSchedule } from './crew-commitments';
import { summarizeCrew } from '@shared/proposals/crew-plan';
import { estimateLabor, prepareCatalogLabor } from './estimate-labor';
import { ESTIMATE_VERSION, priorReplay, recordDraftUsage } from './estimate-store';
import { currentSalesRules } from './settings';
import type { EstimateMatch } from './estimate-match';
import type { FetchLike } from './transcribe';
import { cleanTranscript } from './design';
import { estimateTranscript } from './plaud-evidence';
import { excerpts, OpenAIDraftError } from './openai-draft';

export const SALES_GUIDANCE = `Group confirmed equipment by room. Combine identical products only within the same room.
Keep rack equipment in the rack location. Check included rack accessories, vented gaps and storage.
Do not add an OvrC hub by default with UniFi routing. Do not mix Ring and UniFi video unless explicitly requested.
Include a cellular communicator with Honeywell alarms. Do not double bill bundled adapters. Verify outdoor ratings, amplifier zones and surround amplification.
Never sell an existing or client-supplied device. Include confirmed installation or setup as clientInstallations. Ask only if the model, ownership or work is unclear.
Preferred product: ceiling speaker = Origin Acoustics | D85
Preferred product: in-ceiling speaker = Origin Acoustics | D85`;

export function estimateTax(site: string) {
  // Preliminary equipment-only estimating convention. Tax treatment remains for review.
  if (!/\b(?:PA|Pennsylvania)\s+\d{5}\b/i.test(site)) return 0;
  if (/\bPhiladelphia\b/i.test(site)) return 800;
  if (/\b(?:Pittsburgh|Allegheny County)\b/i.test(site)) return 700;
  return 600;
}
// For private evaluation, follow an order through assembly and pricing
// without saving words from the walkthrough. Repeated or derived evidence
// has no unique source. Never attribute it to the first matching room.
export function selectionSources(speech: string[], items: {evidence?: string}[], pending: {evidence?: string}[] = []) {
  function locate({evidence}: {evidence?: string}) {
    const quote = evidence?.trim();
    if (!quote || quote.length < 4) return null;
    let ref = null;
    for (let i = 0; i < speech.length; i++) {
      const start = speech[i].indexOf(quote);
      if (start < 0 || /[a-z0-9]/i.test(speech[i][start-1] || '') ||
        (/[a-z0-9]$/i.test(quote) && /[a-z0-9]/i.test(speech[i][start+quote.length] || ''))) continue;
      if (ref !== null) return null;
      ref = i + 1;
    }
    return ref;
  }
  return { items:items.map(locate), pendingProducts:pending.map(locate) };
}

export async function estimate(
  db: Db,
  params: {
    id: string;
    apiKey: string;
    transcript: string;
    recorderSummary?: string | null;
    recordedAt: Date | null;
    match: EstimateMatch;
    deadline: number;
    excludeQuoteId: string | null;
    blind?: boolean;
    fetch?: FetchLike;
    rehearsal?: EstimateOptions['rehearsal'];
    captureFictional?: EstimateOptions['captureFictional'];
  },
) {
  const { id, apiKey, recordedAt, match, deadline, excludeQuoteId } = params;
  const transcript = estimateTranscript(params.transcript);
  if (params.rehearsal && (!params.blind || apiKey || match.customerId || match.site || excludeQuoteId))
    throw new Error('Rehearsal must be isolated.');
  const rulesText = await currentSalesRules(db, SALES_GUIDANCE);
  if (deadline - Date.now() < 15000)
    throw new OpenAIDraftError('Insufficient time to estimate. The transcript was saved.');
  let inputTokens = 0,
    outputTokens = 0,
    costMicros = 0;
  const standards = selectStandards(transcript);
  // Never use learned preferences during blind evaluation, even across clients.
  const preferences = params.blind ? [] : await approvedPreferences(db, transcript, standards.skus);
  if (preferences.length) standards.text += '\nManager-approved preferences for matching scope only. Do not override specific instructions, compatibility or current business rules.\n' + preferences.join('\n');
  const origin = await loadCatalog(db);
  const options: EstimateOptions = {
    origin,
    standards,
    blind: params.blind,
    selection: params.blind ? { model: ESTIMATE_MODEL, passes: 0, lookups: 0, requirements: [], items: [] } : undefined,
    db,
    apiKey,
    transcript,
    recorderSummary: params.recorderSummary,
    rulesText,
    fetch: params.fetch,
    rehearsal: params.rehearsal,
    captureFictional: params.captureFictional,
    signal: AbortSignal.timeout(Math.min(175000, deadline - Date.now())),
    onUsage: async (u) => {
      inputTokens += u.inputTokens;
      outputTokens += u.outputTokens;
      costMicros += await recordDraftUsage(db, id, u);
    },
  };
  const first = await estimateAI(options);
  const firstCost = costMicros;
  const {
    plan,
    evidence,
    engineering,
    revisions,
    gaps: draftGaps,
    credits,
    laborEvidence,
    options: alternatives,
  } = await reviseEstimate(options, id, deadline, first);
  prepareCatalogLabor(plan, transcript);
  // In calibration, even a second client record, an earlier revision, or
  // an unlinked job must not reveal the outcome. Skip all history queries.
  const history: EstimateReport['history'] = params.blind
    ? { eligible: 0, matches: [], adjustments: [], accessories: [], notes: ['History disabled for blind calibration.'] }
    : await compareHistory(db, plan, {
        excludeCustomerId: match.customerId,
        excludeQuoteId,
        before: recordedAt,
        transcript,
      });
  const pair = pendingSpeakerPair(plan, transcript);
  if (pair) plan.prewire = pair.workRoutes;
  const laborTasks = estimateLabor(plan, history, transcript, first.originalScope);
  if (pair) {
    // The lookup is still pending. Preserve its original citations. This
    // only budgets installation on existing leads, never a hardware price.
    plan.finished = false;
    if (!plan.labor.length && !laborTasks.some(t => t.hours || t.credit)) {
      const { room, hours, basis } = pair;
      const task = 'Install and connect prewired ceiling speakers';
      plan.labor.push({ key: 'task-ceiling-pair', description: task, hours, room, note: '' });
      laborTasks.push({ task, hours, credit: 0, basis });
      plan.openQuestions.push('Confirm labor coverage for the ceiling speaker cutouts after matching the model and price.');
    } else plan.openQuestions.push('Confirm labor coverage for the speaker pair against the other installation work.');
  }
  const hubMinutes = freezeDeviceMinutes(plan);
  customProgramming(plan, transcript, laborTasks, hubMinutes);
  const visit=applyCrewCommitments(plan,laborTasks,transcript,true,hubMinutes);
  sourceOutletParts(plan,transcript,laborTasks);
  // Only a fully corroborated, labor-only installation resolves the generic
  // equipment mismatch. Leave the original technical findings available.
  let gaps=draftGaps.filter(g=>!(
    ((visit?.retained==='surround' || visit?.retained==='display') && g.question.startsWith('Reconcile displays. The draft describes this work without matching equipment.')) ||
    (visit?.retained==='network' && g.question.startsWith('Reconcile access points. The draft describes this work without matching equipment.'))));
  const suppliedWire=!plan.lines.length && !plan.pendingProducts?.length &&
    plan.prewire?.every(r=>r.endpoint==='data' && !r.provisional && (r.status==='new' || r.status==='reuse')) &&
    !!plan.prewire?.some(r=>r.status==='new') && laborTasks.some(t=>t.newRuns && !t.provisionalRuns && t.hours>0) &&
    ownerSuppliedDataCable(transcript, laborTasks.reduce((count,t)=>count+(t.newRuns??0),0));
  const suppliedJob=!!visit?.retained || !!suppliedWire;
  const reserve = crewSchedule(plan, transcript);
  if (reserve) plan.schedulingReserveHours = reserve.hours;
  else delete plan.schedulingReserveHours;
  // The client copy may use friendlier titles. Keep the original job type
  // for the internal comparison without feeding it back into pricing.
  const laborContext = { title: plan.title, summary: plan.summary, scope: plan.scope, lines: plan.lines };
  // Never use unverified model prose to promise missing equipment. The
  // customer scope follows the corrected assemblies and priced work.
  if(visit?.scope)Object.assign(plan,visit.scope);
  else if (pair) Object.assign(plan,{title: pair.title, summary: pair.summary, scope: pair.scope});
  else if (plan.lines.length || plan.prewire?.length || laborTasks.length) {
    const verified = installationScope(plan, transcript, laborTasks, evidence, [first.originalSummary, first.originalScope].join('\n'));
    // Only the explicit replacement, playback test and verified connections
    // resolve this scope mismatch. Keep unrelated design and load checks.
    if (verified === 'verified-amp-reuse') gaps = gaps.filter(g => g.key !== 'scope.speakers');
  }
  // Calendar matches alone cannot trigger a public lookup. Require one
  // exact CRM service address. Never load a customer during blind replay.
  const wiring = laborTasks.some(t => !!t.newRuns) || !!plan.prewire?.some(r => r.status === 'new');
  const site = !params.blind && wiring && !match.conflict && match.customerId && match.site && process.env.VERCEL_ENV === 'production'
    ? (await db.execute<{ plans: boolean }>(sql`
      select exists(
        select 1 from core.projects j join layout.plans p on p.core_project_id=j.id
        join layout.plan_files f on f.plan_id=p.id
        where j.property_id=a.id and j.customer_id=a.customer_id and p.deleted_at is null and f.status='ready'
      ) as plans from core.properties a
      where a.customer_id=${match.customerId} and coalesce(a.address2,'')=''
      and lower(regexp_replace(concat_ws(' ',a.address1,a.city,a.state,a.postal_code),'[^a-zA-Z0-9]','','g')) =
          lower(regexp_replace(${match.site},'[^a-zA-Z0-9]','','g')) limit 2`)).rows : [];
  let siteCost = 0;
  const survey = await surveySite({
    transcript, match, blind: params.blind, wiring, routes:plan.prewire, apiKey, deadline, fetch:params.fetch,
    allowLookup: site.length === 1, hasPlans: site.some(x=>x.plans),
    onUsage: async (u) => {
      siteCost = await recordDraftUsage(db,id,u);
      costMicros += siteCost;
      inputTokens += u.inputTokens;
      outputTokens += u.outputTokens;
    }
  });
  if (survey.question) plan.openQuestions.push('Design review · ' + survey.question);
  const rules = await getBusinessRules(db);
  const taxBps = estimateTax(match.site);
  const construction = constructionFromScope(transcript);
  if (construction) plan.constructionType = construction;
  else plan.openQuestions.push('Confirm whether this is new construction before presenting the payment schedule.');
  const monitoring = monitoringDecision(transcript);
  plan.monitoringOffer = monitoring.offer;
  if (monitoring.question) plan.openQuestions.push(monitoring.question);
  const base = {
    ...withProTechCopy(defaultQuoteContent(plan.title)),
    ...consultationQuotePatch({ ...plan, estimateTaxBps: taxBps }),
  };
  const { content } = applyPricingRules(base, rules, {
    crew: NEW_PROPOSAL_CREW,
    paymentTermsKey: termsForConstruction(construction ?? 'existing'),
    newId: (p) => newId(p, 8),
  });
  const totals = content.lines.length ? validateContentOrThrow(content).totals : calculateQuote(content);
  const today = new Date().toISOString().slice(0, 10);
  const checks = checkPricingRules(content, rules, { today, expiresOn: minimumExpiry(rules, today), totals }).map(
    (i) => i.message,
  );
  if (!params.blind && !match.customerId) checks.push(match.reason);
  checks.push(
    taxBps
      ? 'Verify site jurisdiction and equipment tax before presentation.'
      : 'No confirmed tax jurisdiction. Review tax before presentation.',
  );
  for (const line of plan.lines) {
    if (!line.clientSupplied && line.costCents >= line.priceCents) checks.push('Verify catalog margin for ' + line.name + '.');
  }
  if (engineering.status !== 'completed') checks.push('Engineering requires review (' + engineering.status + ').');
  if (!engineering.sources?.length)
    checks.push('No cited online product evidence. Verify compatibility before presenting.');
  const items = plan.lines.map((l, i) => ({
    ...(l.clientSupplied ? { clientSupplied: l.clientSupplied } : {}),
    name: l.name,
    ...(l.category ? { category: l.category } : {}),
    sku: l.sku,
    room: l.room,
    quantity: l.quantity,
    hours: (totals.lines[base.lines[i].id]?.laborHundredths ?? 0) / 100,
    ...(l.deviceLabor && {
      installMinutes: totals.lines[base.lines[i].id]?.installMinutes,
      programmingMinutes: totals.lines[base.lines[i].id]?.programmingMinutes,
      hubMinutes: totals.lines[base.lines[i].id]?.hubMinutes,
    }),
    equipmentCents: totals.lines[base.lines[i].id]?.extendedCents ?? 0,
    evidence: evidence.find((e) => e.lineKey === l.key)?.quote ?? '',
  }));
  const equipmentCents = totals.equipmentCents - totals.allowanceCents;
  const timeChecks = reviewCrewTime(plan, laborTasks, transcript, totals.hours, laborEvidence);
  const staffingEstimate = estimateStaffing(plan, transcript, totals.hours, timeChecks);
  reconcileWiringChecks(plan, cleanTranscript(transcript), laborTasks);
  // Local checks on the final installed configuration. Never let the paid
  // reviewer or a correction pass clear a demonstrable capacity shortfall.
  const { gaps: finalChecks, ...designReview } = checkFinalDesign(plan, transcript, origin.amps, credits, alternatives);
  if (finalChecks.some(g => g.key === 'design.network'))
    gaps = gaps.filter(g => g.key !== 'network.capacity' && g.key !== 'network.power');
  gaps.push(...finalChecks);
  const completeness = estimateCompleteness(plan, {
    laborTasks,
    checks,
    engineering,
    gaps,
    suppliedJob,
    options: plan.laborOption
      ? [...(alternatives??[]).filter(s=>!s.toLowerCase().includes(plan.laborOption!.room.toLowerCase())),
        plan.laborOption.room+' · Optional access point setup · '+plan.laborOption.hours+' crew h. Excluded from the base.']
      :alternatives,
    hours: totals.hours,
  });
  if (options.selection)
    options.selection.sources = selectionSources(cleanTranscript(transcript),items,plan.pendingProducts);
  const report: EstimateReport = {
    designReview,
    ...(options.selection && {selection: options.selection}),
    commercial: {
      construction,
      scheduleBps: content.paymentSchedule.map(m => m.basisPoints),
      support: content.supportPlans.filter(p => !isMonitoring(p)).map(p => ({
        tier: p.tier ?? '', recommended: p.recommended ?? p.selected, annualCents: p.annualCents ?? 0,
      })),
      monitoringOffer: monitoring.offer,
      monitoringMonthlyCents: content.supportPlans.find(isMonitoring)?.monthlyCents ?? 0,
    },
    ...(plan.pendingProducts?.length ? {
      pendingProducts: plan.pendingProducts.map(({ evidence, ...product }) =>
        params.blind ? product : { ...product, evidence }),
    } : {}),
    ...(params.recorderSummary ? {
      sourceCounts: {
        transcriptExcerpts: cleanTranscript(transcript).length,
        recorderSummaryExcerpts: excerpts(params.recorderSummary).length,
      },
    } : {}),
    completeness,
    crew: summarizeCrew(content, totals),
    laborMinutes: minutesSummary(content.lines, totals),
    ...(timeChecks.length ? {timeChecks} : {}),
    ...(staffingEstimate && {staffingEstimate}),
    ...(reserve && { scheduleBasis: reserve.basis }),
    laborMix: laborMix(equipmentCents, totals.laborCents, laborContext, laborTasks.find((t) => t.newRuns)?.newRuns ?? 0),
    version: ESTIMATE_VERSION,
    calculators: calculatorVersions(origin),
    standards: {
      edition: designStandards.version,
      ...(preferences.length ? { preferences } : {}),
      applications: designStandards.applications
        .filter(a => standards.topics.includes(a.topic))
        .map(({ topic, rule }) => ({ topic, rule })),
    },
    revisions,
    gaps: gaps.map(({ question, critical }) => ({ question, critical })),
    laborTasks,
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
    equipmentCents,
    laborCents: totals.laborCents,
    feesCents: totals.allowanceCents,
    taxCents: totals.taxCents,
    totalCents: totals.totalCents,
    benchmark: null,
    stages: [
      { stage: 'Catalog and historical comparisons', costCents: 0 },
      { stage: 'OpenAI estimating', costCents: firstCost / 10000 },
      { stage: 'OpenAI corrections', costCents: (costMicros - firstCost - siteCost) / 10000 },
      ...(siteCost ? [{stage:'Property lookup', costCents:siteCost/10000}]:[]),
      { stage: 'Engineering', costCents: engineering.costCents },
    ],
  };
  const allReview = [
    ...new Set([
      // Use the same priority order in the inbox, editor and estimate, without hiding later checks.
      ...completeness.priorities.map(q => gaps.some(g => g.critical && g.question === q) ? 'Critical · ' + q : q),
      ...completeness.blockers.filter((q) => !gaps.some((g) => g.question === q)),
      ...plan.openQuestions,
      ...gaps.map((g) => (g.critical ? 'Critical · ' : '') + g.question),
      ...checks,
      ...engineering.findings.filter((x) => x.startsWith('Critical')),
    ]),
  ];
  // Keep any listing link in the private estimator report only.
  report.technicalReview = allReview;
  plan.openQuestions = ownerConfirmations(plan, report, allReview,suppliedJob);
  report.confirmations = [...plan.openQuestions];
  if (survey.note) report.checks.push([survey.note, survey.source].filter(Boolean).join(' '));
  plan.finished = !allReview.length && !plan.pendingProducts?.length && completeness.status !== 'incomplete';
  return { plan, report, evidence, inputTokens, outputTokens, costMicros, taxBps, content };
}

// Read the reference only AFTER the proposed design, pricing and research are finalized.
type Part = { sku: string; name: string; quantity: number };
function compareParts(before: Part[], after: Part[], label: string) {
  const counts = (items: Part[]) => {
    const m = new Map<string, number>();
    for (const item of items) {
      const k = (item.sku || item.name).trim().toUpperCase();
      m.set(k, (m.get(k) || 0) + item.quantity);
    }
    return m;
  };
  const previous = counts(before),
    current = counts(after);
  return [...new Set([...previous.keys(), ...current.keys()])]
    .filter((k) => previous.get(k) !== current.get(k))
    .map((k) => k + ' · ' + label + ' ' + (previous.get(k) || 0) + ' → estimate ' + (current.get(k) || 0));
}
export async function attachComparison(db: Db, report: EstimateReport, quoteId: string | null, transcriptId: string) {
  const prior = await priorReplay(db, transcriptId);
  if (prior) {
    const { items, ...amounts } = prior;
    report.previous = { ...amounts, count: items.length, differences: compareParts(items, report.items, 'previous') };
  }
  if (!quoteId) return;
  const { ctx, tenantId } = await os();
  const reference = await getQuote(ctx.db, tenantId, quoteId);
  if (!reference || reference.sourceTranscriptId !== transcriptId) return;
  const totals = calculateQuote(reference);
  const parts = reference.lines.filter((l) => isLineIncluded(l) && l.kind === 'equipment');
  report.benchmark = {
    number: reference.number,
    totalCents: totals.totalCents,
    hours: totals.hours,
    equipmentCents: totals.equipmentCents - totals.allowanceCents,
    laborCents: totals.laborCents,
    feesCents: totals.allowanceCents,
    taxCents: totals.taxCents,
    count: parts.length,
    differences: compareParts(parts, report.items, 'benchmark'),
  };
}
