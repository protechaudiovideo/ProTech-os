import { CHANGE_ORDER_TECH_RATE_CENTS, CHANGE_ORDER_TECH_CAP } from './field-change';
import { standardPlanRules } from './proposals/service-plans';
// The business rules (plan 4.2 and Phase 7, SPN-030): one typed settings store that replaces the rules copied
// across dozens of Notion pages and bot prompts. Each section is validated with zod and has a default taken
// from Ben's decisions (docs/decisions.md D-36..D-42). The server reads them with getBusinessRules()
// (server/rules/store.ts); bots read them with the business_rules_get MCP tool; admins edit them on
// Admin → Business rules, and every change is audited.
import { z } from 'zod';

const money = z.number().int().min(0).max(100_000_000); // cents
const text = (max = 500) => z.string().trim().min(1).max(max);
const optText = (max = 500) => z.string().trim().max(max).default('');

export const laborRatesSchema = z.object({
  /** Project labor when the crew is Mike and Jules (D-40). */
  standardCents: money,
  standardLabel: text(200),
  /** Project labor when Alman is on the project (D-40: most projects). */
  withAlmanCents: money,
  withAlmanLabel: text(200),
  /** New orders use the same per-person rate and simultaneous headcount limit across all calculators. */
  changeOrderTechnicianCents: z.literal(CHANGE_ORDER_TECH_RATE_CENTS).default(CHANGE_ORDER_TECH_RATE_CENTS),
  changeOrderTechnicianCap: z.literal(CHANGE_ORDER_TECH_CAP).default(CHANGE_ORDER_TECH_CAP),
  /** Service fallback and legacy office orders only. */
  changeOrderPerTechCents: money,
  notes: optText(1000),
});

const milestone = z.object({ label: text(100), percent: z.number().min(0).max(100), due: text(300) });
const schedule = z.object({ name: text(100), milestones: z.array(milestone).min(1).max(10) }).refine(
  (s) => Math.abs(s.milestones.reduce((t, m) => t + m.percent, 0) - 100) < 0.001,
  { message: 'Milestones must add up to 100%.' },
);
const newConstructionTerms = {
  name: 'New construction (30/30/30/10)',
  milestones: [
    { label: 'Deposit', percent: 30, due: 'On acceptance' },
    { label: 'Prewire', percent: 30, due: 'When all prewire work is finished' },
    { label: 'Equipment', percent: 30, due: 'First install day (equipment installed on site)' },
    { label: 'Completion', percent: 10, due: 'Substantial completion' },
  ],
};

export const paymentTermsSchema = z.object({
  newConstruction: schedule.default(() => structuredClone(newConstructionTerms)),
  standard: schedule,
  wholeHome: schedule,
  neverFullUpfront: z.boolean(),
  notes: optText(1000),
});

const address = z.object({ name: text(200), line1: text(200), line2: optText(200), city: text(100), state: text(40), postalCode: text(20) });
export const shipToSchema = z.object({
  /** The default delivery address for orders (D-41: NextFab, was Staples). */
  primary: address,
  /** Shipping to the client's site: "{FirstName}'s House" (the client's first name is filled in). */
  siteOptionLabel: text(100),
  siteOptionEnabled: z.boolean(),
  notes: optText(1000),
});

export const poNamingSchema = z.object({
  /** In order: the client's name for residential jobs, the company name for commercial jobs, else this label. */
  rules: z.array(text(300)).min(1).max(10),
  businessExpensesLabel: text(100),
});

const route = z.object({ items: text(200), steps: z.array(text(200)).min(1).max(8), note: optText(300) });
export const vendorRoutingSchema = z.object({ routes: z.array(route).min(1).max(50) });

export const purchaseApprovalSchema = z.object({
  /** Every condition must hold for an order to be approved without Ben. */
  autoApproveWhenAll: z.array(text(200)).min(1).max(10),
  otherwiseApprover: text(100),
  /** These always go to the approver, whatever else is true. */
  neverWithoutApproval: z.array(text(200)).max(10),
  notes: optText(1000),
});

export const orderTimingSchema = z.object({
  /** Days before the install date. */
  standardDaysBefore: z.number().int().min(0).max(120),
  courierDaysBefore: z.number().int().min(0).max(60),
  recheckDaysBefore: z.number().int().min(0).max(60),
  notes: optText(1000),
});

export const cardSplitSchema = z.object({
  /** Whole vendor charge at or above this threshold uses the designated rewards card (cents). */
  thresholdCents: money,
  note: optText(1000),
});

export const visibilitySchema = z.object({
  /** Field roles (technicians): what they may see. */
  field: z.array(text(200)).min(1).max(10),
  /** Project manager (Mike, D-39). */
  projectManager: z.array(text(200)).min(1).max(10),
  notes: optText(1000),
});

const pct = z.number().min(0).max(100);
const planTier = z.object({
  name: text(100),
  monthlyCents: money,
  /** Recommended when the proposal's one-time total is at most this (cents); 0 = any size. */
  recommendUpToCents: money,
  /** Never recommended by default (Signature): only offered as a higher tier. */
  neverDefault: z.boolean().default(false),
});
/**
 * Proposal pricing (plan 5.9, D-36/D-40): what "Apply ProTech pricing rules" does to a proposal. A new section,
 * so saved business rules from before stay valid (a missing section uses these defaults).
 */
export const proposalPricingSchema = z.object({
  /** Project management: a percentage of equipment + labor (D-Tools "PM adj."). */
  pmPercent: pct,
  pmLabel: text(100),
  /** Mobilization, which includes trash removal: a percentage of labor. */
  mobilizationPercent: pct,
  mobilizationLabel: text(100),
  /** Labor nobody sees on a line (travel, setup, cleanup): extra install hours as a percentage, 0 = off. */
  invisibleLaborPercent: pct,
  invisibleLaborLabel: text(100),
  /** UniFi / Ubiquiti equipment sells at unit cost plus this percentage. */
  unifiMarkupPercent: pct,
  unifiBrands: z.array(text(60)).min(1).max(10),
  /** A proposal is valid for at least this many days. */
  minValidityDays: z.number().int().min(1).max(365),
  /** Discounts only as a line (never a percentage off the whole proposal). */
  discountLineLabel: text(100),
  /** At most one catch-all parts line. */
  extraPartsLabel: text(100),
  servicePlans: z.array(planTier).min(1).max(8),
  /** Annual plans cost this much less than 12 months. */
  annualDiscountPercent: pct,
  /** What the client link says about paying the deposit. */
  depositInstructions: text(1000),
  /** Card/ACH deposit through Stripe on the client link: only when Stripe is set up AND this is on. */
  clientOnlinePayments: z.boolean(),
  notes: optText(1000),
});

export const BUSINESS_RULE_SCHEMAS = {
  laborRates: laborRatesSchema,
  paymentTerms: paymentTermsSchema,
  shipTo: shipToSchema,
  poNaming: poNamingSchema,
  vendorRouting: vendorRoutingSchema,
  purchaseApproval: purchaseApprovalSchema,
  orderTiming: orderTimingSchema,
  cardSplit: cardSplitSchema,
  visibility: visibilitySchema,
  proposalPricing: proposalPricingSchema,
} as const;

export type BusinessRuleKey = keyof typeof BUSINESS_RULE_SCHEMAS;
export const BUSINESS_RULE_KEYS = Object.keys(BUSINESS_RULE_SCHEMAS) as BusinessRuleKey[];
export type BusinessRules = { [K in BusinessRuleKey]: z.infer<(typeof BUSINESS_RULE_SCHEMAS)[K]> };

export function isBusinessRuleKey(v: unknown): v is BusinessRuleKey {
  return typeof v === 'string' && (BUSINESS_RULE_KEYS as string[]).includes(v);
}

/** Plain-language titles for the admin page. */
export const BUSINESS_RULE_TITLES: Record<BusinessRuleKey, { title: string; description: string }> = {
  laborRates: { title: 'Labor rates', description: 'Project, change-order and service labor.' },
  paymentTerms: { title: 'Payment terms', description: 'New construction includes prewire. Existing homes use standard terms regardless of size. Signed terms stay in effect.' },
  shipTo: { title: 'Ship-to', description: 'Where orders are delivered.' },
  poNaming: { title: 'PO naming', description: 'What goes in the PO name field.' },
  vendorRouting: { title: 'Vendor routing', description: 'Which vendor to try first for each kind of item.' },
  purchaseApproval: { title: 'Purchase approval', description: 'When an order is approved automatically, and when it needs Ben.' },
  orderTiming: { title: 'Order timing', description: 'When orders are placed before the install date.' },
  cardSplit: { title: 'Rewards card', description: 'Use the whole vendor charge, including tax and shipping.' },
  visibility: { title: 'Who sees what', description: 'What each role may see. The server enforces these rules.' },
  proposalPricing: { title: 'Proposal pricing', description: 'PM, mobilization, UniFi markup, validity, service plans and the deposit on new proposals.' },
};

/** Sections that contain money or purchasing rules: only people with Proposals or Account Balances access (or admins) see them. */
export const MONEY_SECTIONS: readonly BusinessRuleKey[] = ['laborRates', 'paymentTerms', 'purchaseApproval', 'cardSplit', 'vendorRouting', 'poNaming', 'proposalPricing'];

/** Defaults from Ben's decisions (Dec 12, D-36..D-42) and the Notion buy-out rules. */
export const DEFAULT_BUSINESS_RULES: BusinessRules = {
  laborRates: {
    standardCents: 25_000,
    standardLabel: 'Mike and Jules',
    withAlmanCents: 29_500,
    withAlmanLabel: 'With Alman on the project (most projects)',
    changeOrderTechnicianCents: CHANGE_ORDER_TECH_RATE_CENTS,
    changeOrderTechnicianCap: CHANGE_ORDER_TECH_CAP,
    changeOrderPerTechCents: 12_500,
    notes: 'Change orders bill each technician’s time, up to two technicians at a time.',
  },
  paymentTerms: {
    standard: {
      name: 'Standard (50/40/10)',
      milestones: [
        { label: 'Deposit', percent: 50, due: 'On acceptance' },
        { label: 'Equipment', percent: 40, due: 'First install day (equipment installed on site)' },
        { label: 'Completion', percent: 10, due: 'Substantial completion' },
      ],
    },
    newConstruction: newConstructionTerms,
    wholeHome: {
      name: 'Whole-home (30/30/30/10)',
      milestones: [
        { label: 'Deposit', percent: 30, due: 'On acceptance' },
        { label: 'Equipment', percent: 30, due: 'First install day (equipment delivery day)' },
        { label: 'Progress', percent: 30, due: 'Mid-project milestone' },
        { label: 'Completion', percent: 10, due: 'Substantial completion' },
      ],
    },
    neverFullUpfront: true,
    notes: 'Bill installation when equipment is first installed. Substantial completion means the client has been trained and can use the system. Track minor punch work separately.',
  },
  shipTo: {
    primary: { name: 'NextFab', line1: '1800 N American St', line2: '', city: 'Philadelphia', state: 'PA', postalCode: '19122' },
    siteOptionLabel: "{FirstName}'s House",
    siteOptionEnabled: true,
    notes: 'NextFab replaced Staples as the ship-to (Dec 2026).',
  },
  poNaming: {
    rules: ['Residential job: the client’s name', 'Commercial job: the company name', 'Not for a job: "Business Expenses"'],
    businessExpensesLabel: 'Business Expenses',
  },
  vendorRouting: {
    routes: [
      { items: 'Snap One / ADI items', steps: ['Snap One Partner Store', 'SnapAV.com'], note: '' },
      { items: 'UniFi', steps: ['Tri-State (in stock only)', 'B&H', 'UniFi Store'], note: 'Never order a backordered item from Tri-State.' },
      { items: 'TVs', steps: ['Snap One Partner Store', 'Best Buy'], note: '' },
      { items: 'Leon speakers', steps: ['Aurora'], note: '' },
      { items: 'Elite Core panels', steps: ['Inventory only'], note: 'Never purchased; pulled from stock.' },
      { items: 'Amazon items', steps: ['Amazon Business'], note: '' },
    ],
  },
  purchaseApproval: {
    autoApproveWhenAll: [
      'The project is accepted',
      'The deposit has cleared',
      'Inventory has been checked',
      'The cart matches the approved lines exactly',
    ],
    otherwiseApprover: 'Ben',
    neverWithoutApproval: ['Substitutions', 'Backordered items', 'Items showing "Call" instead of a price', 'Price increases', 'Test purchases'],
    notes: 'Project managers can handle unexpected costs up to $500 per issue across vendors. Test purchases require owner review in Engineering.',
  },
  orderTiming: {
    standardDaysBefore: 14,
    courierDaysBefore: 4,
    recheckDaysBefore: 2,
    notes: 'Standard orders about T-14; courier to the site at T-4; recheck everything at T-2 (buy-out rules).',
  },
  cardSplit: { thresholdCents: 500_000, note: 'Use the designated rewards card at or above the threshold. Keep each vendor charge together.' },
  visibility: {
    field: ['Scope of work', 'MSRP only (never cost, margin, totals, payroll or payments)'],
    projectManager: ['Sundry prices', 'Not business finances, project equipment cost or margin, payroll or payments'],
    notes: 'Enforced on the server, not just hidden in the app.',
  },
  proposalPricing: {
    pmPercent: 4,
    pmLabel: 'Project Management & Coordination',
    mobilizationPercent: 13,
    mobilizationLabel: 'Project Mobilization, Logistics & Closeout',
    invisibleLaborPercent: 0,
    invisibleLaborLabel: 'Site setup and cleanup labor',
    unifiMarkupPercent: 40,
    unifiBrands: ['Ubiquiti', 'UniFi'],
    minValidityDays: 30,
    discountLineLabel: 'Discount',
    extraPartsLabel: 'Extra parts & materials',
    servicePlans: standardPlanRules,
    annualDiscountPercent: 10,
    depositInstructions: 'The deposit is due when you accept. ProTech will send the deposit invoice with payment options; equipment is ordered once it clears.',
    clientOnlinePayments: false,
    notes: 'Mobilization (13%) is the invisible labor on most jobs, so the separate invisible-labor percentage starts at 0. Every proposal carries one recommended service plan (never Signature by default) and higher tiers as options.',
  },
};

/** "{FirstName}'s House" → "Jane's House". */
export function siteShipToLabel(rules: Pick<BusinessRules, 'shipTo'>, firstName: string | null | undefined): string {
  return rules.shipTo.siteOptionLabel.replace('{FirstName}', (firstName ?? '').trim() || 'Client');
}
