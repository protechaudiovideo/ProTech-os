import { projectFees, type ProjectFees } from './project-fees';
import { resolvePresentation } from './presentation';
import { extendCents } from './money';
import { customerDiscount, documentItems, summaryAllowances, type CustomerDocumentGroup, type SummaryAllowance } from './document';
import { isMonitoring, policyLines } from './service-plans';
// What the client may choose on their proposal page (client portal, CLP-020..023): optional items (on/off), one
// line out of each group of alternates, and the service plan. Choices are keyed by position ("o3" = the proposal's
// fourth line, "p1" = its second plan), so no internal id ever reaches the client; the keys are only valid for the
// exact copy the client is looking at (the fingerprint is checked before any choice is applied).
import { allocatePayments, calculateQuote, isLineIncluded } from './calc';
import { repriceRuleLines, type PricingRules } from './pricing-rules';
import type { QuoteContent } from './schemas';

export interface ChoiceOption {
  key: string;
  name: string;
  description: string;
  manufacturer: string;
  model: string;
  imageUrl: string;
  quantity: number;
  location: string;
  system: string;
  /** Alternates: the client picks at most one line of a group. '' = a plain on/off option. */
  group: string;
  selected: boolean;
  /** What the line itself costs (only when the proposal shows item prices). */
  priceCents: number | null;
}

export interface ChoicePlan { monitoring:boolean; terms:string; recommended:boolean; key: string; name: string; description: string; monthlyCents: number; annualCents: number; selected: boolean }

export interface ClientChoices { options: string[]; plan: string | null; monitoring?:string|null; cadence?:'monthly'|'annual' }

export interface ChoicesView { options: ChoiceOption[]; plans: ChoicePlan[]; current: ClientChoices }

export function choicesView(content: QuoteContent): ChoicesView {
  const view = resolvePresentation(content.presentation);
  // Historical snapshots retained model fields for matching, but never displayed them.
  const keepModel = content.presentation.showModelNumbers !== false;
  const options: ChoiceOption[] = [];
  content.lines.forEach((l, i) => {
    if (!l.optional) return;
    options.push({
      key: `o${i}`, name: l.name, description: view.showDescriptions ? l.description : '',
      manufacturer: keepModel ? l.manufacturer : '', model: keepModel ? l.model : '',
      imageUrl: view.showImages ? l.imageUrl : '',
      quantity: l.quantity, location: l.location, system: l.system, group: l.optionGroup.trim(), selected: isLineIncluded(l),
      priceCents: view.showOptionalPrices ? extendCents(l.quantity, l.priceCents) : null,
    });
  });
  const plans = content.supportPlans.map((p, i) => ({ key: `p${i}`, monitoring:isMonitoring(p), terms:[p.terms,...policyLines(p.policy)].filter(Boolean).join('\n'), recommended:p.recommended??p.selected, name: p.name, description: p.description, monthlyCents: p.monthlyCents, annualCents: p.annualCents, selected: p.selected }));
  const selected = content.supportPlans.findIndex(p=>p.clientChoice && p.selected && !isMonitoring(p));
  const alarm = content.supportPlans.findIndex(p=>p.clientChoice && p.selected && isMonitoring(p));
  return { options, plans, current: { options: options.filter((o) => o.selected).map((o) => o.key), plan: plans[selected]?.key ?? null, cadence:content.supportPlans[selected]?.cadence??'annual', monitoring:plans[alarm]?.key??null } };
}

export class ChoiceError extends Error {}

/**
 * The proposal content with the client's choices applied: optional lines on or off (one per group of alternates),
 * the chosen service plan (or none) and the pricing-rule lines re-priced. Unknown keys are refused.
 */
export function applyChoices(content: QuoteContent, choices: ClientChoices, rules: PricingRules): QuoteContent {
  const c: QuoteContent = structuredClone(content);
  const wanted = new Set(choices.options);
  const known = new Set(c.lines.flatMap((l, i) => (l.optional ? [`o${i}`] : [])));
  for (const k of wanted) if (!known.has(k)) throw new ChoiceError('That option is not on this proposal.');
  const groups = new Map<string, string>();
  c.lines.forEach((l, i) => {
    if (!l.optional) return;
    const key = `o${i}`;
    const on = wanted.has(key);
    const g = l.optionGroup.trim();
    if (on && g) {
      if (groups.has(g)) throw new ChoiceError(`Choose only one of "${g}".`);
      groups.set(g, key);
    }
    l.selected = on;
  });
  if (choices.plan !== null && !/^p\d+$/.test(choices.plan)) throw new ChoiceError('That service plan is not on this proposal.');
  const planIndex = choices.plan === null ? -1 : Number(choices.plan.slice(1));
  if (planIndex >= c.supportPlans.length) throw new ChoiceError('That service plan is not on this proposal.');
  if (planIndex>=0 && isMonitoring(c.supportPlans[planIndex]!)) throw new ChoiceError('Choose monitoring separately.');
  const alarm = choices.monitoring == null ? -1 : Number(choices.monitoring.slice(1));
  if (choices.monitoring != null && (!/^p\d+$/.test(choices.monitoring) || !c.supportPlans[alarm] || !isMonitoring(c.supportPlans[alarm]!))) throw new ChoiceError('That monitoring offer is unavailable.');
  c.supportPlans = c.supportPlans.map((p, i) => ({ ...p, selected:i===planIndex || i===alarm, clientChoice:true,
    cadence:i===planIndex && p.annualCents && choices.cadence!=='monthly'?'annual':'monthly' }));
  return repriceRuleLines(c, rules);
}

export function sameChoices(a: ClientChoices, b: ClientChoices): boolean {
  return a.plan === b.plan && (a.monitoring??null)===(b.monitoring??null) && (a.cadence??"annual")===(b.cadence??"annual") && a.options.length === b.options.length && [...a.options].sort().join() === [...b.options].sort().join();
}

export interface PricedChoices {
  /** Rebuilt after a client selection so the room and system totals stay in sync. */
  groups?: CustomerDocumentGroup[];
  allowances: SummaryAllowance[];
  totals: ProjectFees & { equipmentCents: number; laborCents: number; allowanceCents: number; laborTaxCents: number; subtotalCents: number; discountCents?: number; adjustments: { label: string; amountCents: number }[]; taxCents: number; totalCents: number };
  paymentSchedule: { label: string; due: string; basisPoints: number; amountCents: number }[];
  supportMonthlyCents: number;
}

/** Totals and payment schedule for a set of choices (what the client page shows as they tick options). */
export function priceChoices(content: QuoteContent, choices: ClientChoices, rules: PricingRules): PricedChoices {
  const c = applyChoices(content, choices, rules);
  const t = calculateQuote(c);
  const view = resolvePresentation(c.presentation);
  return {
    ...(view.groupBySystem || c.presentation.showGroupTotals !== undefined ? { groups: documentItems(c, t).groups } : {}),
    allowances: summaryAllowances(c, t),
    totals: { ...projectFees(c.lines, t, c.presentation.showItemPrices), equipmentCents: t.equipmentCents, laborCents: t.laborCents, allowanceCents: t.allowanceCents, laborTaxCents: t.laborTaxCents, ...customerDiscount(c, t), adjustments: c.adjustments.map((a) => ({ label: a.label, amountCents: a.amountCents })), taxCents: t.taxCents, totalCents: t.totalCents },
    paymentSchedule: allocatePayments(t.totalCents, c.paymentSchedule).map((m) => ({ label: m.label, due: m.due, basisPoints: m.basisPoints, amountCents: m.amountCents })),
    supportMonthlyCents: c.supportPlans.filter((p) => p.selected).reduce((s, p) => s + p.monthlyCents, 0),
  };
}
