import { splitQuoteAssumptions } from './proposal-text';
import { isDocumentFee, projectFees, type ProjectFees } from './project-fees';
import { allocatePayments, type QuoteTotals, calculateQuote, isLineIncluded, supportPlanMonthlyTotal } from './calc';
import type { GroupBy, LineKind } from './constants';
import type { ClientIdentity, Company, QuoteContent, ServiceOfferPolicy } from './schemas';

/**
 * The allowlisted customer document. Customer-facing proposal views, fixed
 * publications, fingerprints and exports are built ONLY from this shape.
 * It never contains unit costs, internal labor cost, profit/margin, tenant or
 * owner IDs, catalog product IDs, line IDs, tokens or internal notes.
 */
export interface CustomerDocumentItem {
  name: string;
  manufacturer: string;
  model: string;
  sku: string;
  description: string;
  imageUrl: string;
  quantity: number;
  kind: LineKind;
  location: string;
  system: string;
  phase: string;
  optional: boolean;
  included: boolean;
  optionGroup: string;
  /** Present only when presentation.showItemPrices is true. */
  unitPriceCents?: number;
  extendedCents?: number;
  /** Present only when presentation.showLaborHours is true. */
  laborHours?: number;
}

export interface CustomerDocumentGroup {
  label: string;
  itemCount: number;
  /** Present only when item prices are shown. Sum of included equipment/allowance items in the group. */
  subtotalCents?: number;
  items: CustomerDocumentItem[];
}

export interface SummaryAllowance {
  name: string;
  description: string;
  amountCents: number | null;
}

/** Only the extended sell amount is public, even with device prices hidden. */
export function summaryAllowances(content: QuoteContent, totals: QuoteTotals): SummaryAllowance[] {
  return content.lines.filter(l => l.kind === 'allowance' && !isDocumentFee(l) && isLineIncluded(l))
    .map(l => ({ name: l.name, description: l.description, amountCents: totals.lines[l.id].extendedCents }));
}

/** Read older fixed copies without rewriting their signed data or inventing a price split. */
export function proposalBreakdown(doc: CustomerDocument) {
  const legacy: SummaryAllowance[] = [];
  const groups = doc.groups.flatMap(group => {
    const items = group.items.filter(item => item.kind !== 'allowance');
    if (items.length === group.items.length) return [group];
    let subtotalCents = group.subtotalCents;
    for (const item of group.items) {
      if (item.kind !== 'allowance') continue;
      legacy.push({ name: item.name, description: item.description, amountCents: item.extendedCents ?? null });
      subtotalCents = subtotalCents !== undefined && item.extendedCents !== undefined ? subtotalCents - item.extendedCents : undefined;
    }
    return items.length ? [{ ...group, items, itemCount: items.length, subtotalCents }] : [];
  });
  if (legacy.length === 1) legacy[0].amountCents = doc.totals.allowanceCents - (doc.totals.projectFeesCents ?? 0);
  const allowances = (doc.allowances ?? legacy).map(a => ({ ...a, name: /^mobilization (?:and|&) (?:trash|debris) removal$/i.test(a.name) ? 'Project Mobilization, Logistics & Closeout' : a.name }));
  return { groups, allowances };
}

export interface CustomerDocument {
  schema: 'fieldline.customer-proposal/1';
  proposal: {
    number: string;
    version: number;
    title: string;
    projectName: string;
    expiresOn: string;
    revisionNote: string;
    coverImageUrl: string;
  };
  preparedBy: Company;
  preparedFor: ClientIdentity;
  companyIntro?: string;
  summary: string;
  scope: string;
  assumptions: string;
  exclusions: string;
  paymentTerms: string;
  serviceTerms: string;
  presentation: { groupBy: GroupBy; showItemPrices: boolean; showLaborHours: boolean };
  includedItemCount: number;
  groups: CustomerDocumentGroup[];
  allowances?: SummaryAllowance[];
  /** Unselected optional alternatives. Never part of the total. */
  options: CustomerDocumentItem[];
  /** Standalone installation/service labor lines, shown separately from equipment. */
  services: CustomerDocumentItem[];
  laborHours?: number;
  totals: ProjectFees & {
    equipmentCents: number;
    allowanceCents: number;
    laborCents: number;
    subtotalCents: number;
    discountBps: number;
    discountCents: number;
    adjustments: { label: string; amountCents: number; taxable: boolean }[];
    adjustmentCents: number;
    equipmentTaxBps: number;
    equipmentTaxCents: number;
    laborTaxBps: number;
    laborTaxCents: number;
    taxCents: number;
    totalCents: number;
  };
  paymentSchedule: { label: string; due: string; basisPoints: number; amountCents: number }[];
  supportPlans: { recommended?: boolean; policy?:ServiceOfferPolicy; tier?:string; catalog?:string; cadence?:string; clientChoice?:boolean; name: string; description: string; monthlyCents: number; annualCents?: number; selected: boolean; terms: string }[];
  supportMonthlySelectedCents: number;
}

export interface DocumentSource {
  content: QuoteContent;
  number: string;
  version: number;
  expiresOn: string;
  projectName: string;
  company: Company;
  client: ClientIdentity;
}

const UNASSIGNED: Record<GroupBy, string> = {
  location: 'General',
  system: 'General',
  phase: 'General',
};

export function buildCustomerDocument(src: DocumentSource): CustomerDocument {
  const c = src.content;
  const totals = calculateQuote(c);
  const pres = c.presentation;
  const showPrices = pres.showItemPrices;
  const showHours = pres.showLaborHours;

  const toItem = (lineIndex: number): CustomerDocumentItem => {
    const l = c.lines[lineIndex];
    const lt = totals.lines[l.id];
    const item: CustomerDocumentItem = {
      name: l.name,
      manufacturer: l.manufacturer,
      model: l.model,
      sku: l.sku,
      description: l.description,
      imageUrl: l.imageUrl,
      quantity: l.quantity,
      kind: l.kind,
      location: l.location,
      system: l.system,
      phase: l.phase,
      optional: l.optional,
      included: isLineIncluded(l),
      optionGroup: l.optionGroup,
    };
    if (showPrices) {
      item.unitPriceCents = l.priceCents;
      item.extendedCents = lt.extendedCents;
    }
    if (showHours) item.laborHours = lt.laborHundredths / 100;
    return item;
  };

  const groupsMap = new Map<string, CustomerDocumentGroup>();
  const options: CustomerDocumentItem[] = [];
  const services: CustomerDocumentItem[] = [];
  c.lines.forEach((l, i) => {
    if (isDocumentFee(l)) return;
    const item = toItem(i);
    if (l.optional && !item.included) {
      options.push(item);
      return;
    }
    if (l.kind === 'labor') {
      services.push(item);
      return;
    }
    const label = (l[pres.groupBy] || '').trim() || UNASSIGNED[pres.groupBy];
    let g = groupsMap.get(label);
    if (!g) {
      g = { label, itemCount: 0, items: [] };
      if (showPrices) g.subtotalCents = 0;
      groupsMap.set(label, g);
    }
    g.items.push(item);
    g.itemCount++;
    if (showPrices && g.subtotalCents !== undefined) g.subtotalCents += totals.lines[l.id].extendedCents;
  });

  const schedule = allocatePayments(totals.totalCents, c.paymentSchedule).map((m) => ({
    label: m.label,
    due: m.due,
    basisPoints: m.basisPoints,
    amountCents: m.amountCents,
  }));

  const fees = projectFees(c.lines, totals, showPrices);
  const doc: CustomerDocument = {
    schema: 'fieldline.customer-proposal/1',
    proposal: {
      number: src.number,
      version: src.version,
      title: c.title,
      projectName: src.projectName,
      expiresOn: src.expiresOn,
      revisionNote: c.revisionNote,
      coverImageUrl: c.coverImageUrl,
    },
    preparedBy: { ...src.company },
    preparedFor: { ...src.client },
    ...(c.companyIntro ? { companyIntro: c.companyIntro } : {}),
    summary: c.summary,
    scope: c.scope,
    assumptions: c.companyIntro ? splitQuoteAssumptions(c.assumptions).customer : c.assumptions,
    exclusions: c.exclusions,
    paymentTerms: c.terms,
    serviceTerms: c.serviceTerms,
    presentation: { groupBy: pres.groupBy, showItemPrices: showPrices, showLaborHours: showHours },
    includedItemCount: totals.includedLineCount - (fees.projectFees?.length ?? 0),
    groups: [...groupsMap.values()],
    options,
    services,
    totals: {
      ...fees,
      equipmentCents: totals.equipmentCents,
      allowanceCents: totals.allowanceCents,
      laborCents: totals.laborCents,
      subtotalCents: totals.subtotalCents,
      discountBps: c.discountBps,
      discountCents: totals.discountCents,
      adjustments: c.adjustments.map((a) => ({ label: a.label, amountCents: a.amountCents, taxable: a.taxable })),
      adjustmentCents: totals.adjustmentCents,
      equipmentTaxBps: c.taxBps,
      equipmentTaxCents: totals.equipmentTaxCents,
      laborTaxBps: c.laborTaxBps,
      laborTaxCents: totals.laborTaxCents,
      taxCents: totals.taxCents,
      totalCents: totals.totalCents,
    },
    paymentSchedule: schedule,
    // annualCents only when set, so documents (and fingerprints) of proposals without annual prices are unchanged.
    supportPlans: c.supportPlans.map((p) => ({
      ...(p.catalog ? {catalog:p.catalog,tier:p.tier} : {}),
      ...(p.policy ? {policy:p.policy} : {}),
      ...(p.clientChoice ? {clientChoice:true,...(p.cadence ? {cadence:p.cadence} : {})} : {}),
      name: p.name, description: p.description, monthlyCents: p.monthlyCents, ...(p.annualCents ? { annualCents: p.annualCents } : {}), selected: p.selected, terms: p.terms })),
    supportMonthlySelectedCents: supportPlanMonthlyTotal(c),
  };
  if (showHours) doc.laborHours = totals.laborHundredths / 100;
  return doc;
}

/** Deterministic canonical JSON (sorted keys, no undefined) used for fingerprints. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new RangeError('Non-finite number in canonical JSON');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export type DocumentSection =
  | 'title'
  | 'project'
  | 'identity'
  | 'validity'
  | 'summary'
  | 'scope'
  | 'assumptions'
  | 'exclusions'
  | 'terms'
  | 'serviceTerms'
  | 'supportPlans'
  | 'cover'
  | 'revisionNote'
  | 'presentation'
  | 'items'
  | 'options'
  | 'adjustments'
  | 'paymentSchedule'
  | 'totals';

export const SECTION_LABELS: Record<DocumentSection, string> = {
  title: 'Title',
  project: 'Project',
  identity: 'Company / client identity',
  validity: 'Validity',
  summary: 'Summary',
  scope: 'Scope of work',
  assumptions: 'Assumptions',
  exclusions: 'Exclusions',
  terms: 'Payment terms',
  serviceTerms: 'Terms of service',
  supportPlans: 'Support plans',
  cover: 'Cover image',
  revisionNote: 'Revision note',
  presentation: 'Presentation settings',
  items: 'Items',
  options: 'Optional items',
  adjustments: 'Adjustments',
  paymentSchedule: 'Payment schedule',
  totals: 'Totals',
};

/** Compare two customer documents section by section. */
export function compareDocuments(a: CustomerDocument, b: CustomerDocument): { changed: DocumentSection[]; totalDeltaCents: number } {
  const same = (x: unknown, y: unknown) => canonicalJson(x) === canonicalJson(y);
  const checks: [DocumentSection, unknown, unknown][] = [
    ['title', a.proposal.title, b.proposal.title],
    ['project', a.proposal.projectName, b.proposal.projectName],
    ['identity', [a.preparedBy, a.preparedFor], [b.preparedBy, b.preparedFor]],
    ['validity', a.proposal.expiresOn, b.proposal.expiresOn],
    ['summary', [a.companyIntro ?? '', a.summary], [b.companyIntro ?? '', b.summary]],
    ['scope', a.scope, b.scope],
    ['assumptions', a.assumptions, b.assumptions],
    ['exclusions', a.exclusions, b.exclusions],
    ['terms', a.paymentTerms, b.paymentTerms],
    ['serviceTerms', a.serviceTerms, b.serviceTerms],
    ['supportPlans', a.supportPlans, b.supportPlans],
    ['cover', a.proposal.coverImageUrl, b.proposal.coverImageUrl],
    ['revisionNote', a.proposal.revisionNote, b.proposal.revisionNote],
    ['presentation', a.presentation, b.presentation],
    ['items', [a.groups, a.services], [b.groups, b.services]],
    ['options', a.options, b.options],
    ['adjustments', a.totals.adjustments, b.totals.adjustments],
    ['paymentSchedule', a.paymentSchedule, b.paymentSchedule],
    ['totals', a.totals, b.totals],
  ];
  return {
    changed: checks.filter(([, x, y]) => !same(x, y)).map(([s]) => s),
    totalDeltaCents: b.totals.totalCents - a.totals.totalCents,
  };
}
