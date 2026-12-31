import { z } from 'zod';
import { changeOrderTechnicians } from '../field-change';
import {
  CREW_KEYS,
  GROUP_BY,
  LIMITS,
  PAYMENT_TERMS_KEYS,
  PRICING_RULE_KEYS,
  LINE_KINDS,
  OPPORTUNITY_STAGES,
  PRICING_STATUSES,
  PROJECT_STATUSES,
  QUOTE_STATUSES,
} from './constants';
import { isValidDateOnly } from './dates';
import type { LibraryItem } from './proposalLibrary';
import { hasMaxDecimals, HOURS_PLACES, QTY_PLACES } from './money';

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

export const idSchema = z
  .string()
  .min(1)
  .max(LIMITS.idMax)
  .regex(/^[A-Za-z0-9_\-:.]+$/, 'IDs may contain letters, numbers, _ - : . only');

export const text = (max: number) => z.string().max(max, `Must be at most ${max} characters`);
export const name = (max: number = LIMITS.name) => z.string().trim().min(1, 'Required').max(max, `Must be at most ${max} characters`);

export const centsSchema = z.int().min(0).max(LIMITS.unitCentsMax);
export const signedAdjustmentCents = z.int().min(-LIMITS.adjustmentAbsMax).max(LIMITS.adjustmentAbsMax);
export const bpsDiscount = z.int().min(0).max(LIMITS.discountBpsMax);
export const bpsTax = z.int().min(0).max(LIMITS.taxBpsMax);

export const quantitySchema = z
  .number()
  .min(LIMITS.quantityMin, `Quantity must be at least ${LIMITS.quantityMin}`)
  .max(LIMITS.quantityMax, `Quantity must be at most ${LIMITS.quantityMax}`)
  .refine((v) => hasMaxDecimals(v, QTY_PLACES), `Quantity supports at most ${QTY_PLACES} decimal places`);

export const laborHoursSchema = z
  .number()
  .min(0)
  .max(LIMITS.hoursMax, `Install hours must be at most ${LIMITS.hoursMax} per unit`)
  .refine((v) => hasMaxDecimals(v, HOURS_PLACES), `Hours support at most ${HOURS_PLACES} decimal places`);

export const dateOnlySchema = z.string().refine(isValidDateOnly, 'Use a real calendar date (YYYY-MM-DD)');
export const optionalDateOnly = z.union([z.literal(''), dateOnlySchema]);

/**
 * Image references: HTTPS URLs or same-origin uploaded asset/library paths only.
 * Rejects javascript:, data:, protocol-relative and malformed values.
 */
export function isSafeImageUrl(value: string): boolean {
  if (value === '') return true;
  if (value.length > LIMITS.urlMax) return false;
  if (/[\s<>"'`\\]/.test(value)) return false;
  if (value.startsWith('/')) {
    return /^\/(api\/assets\/[A-Za-z0-9_-]{1,100}|library\/[A-Za-z0-9_.-]{1,120})$/.test(value);
  }
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}

export const imageUrlSchema = z.string().refine(isSafeImageUrl, 'Images must be HTTPS URLs or uploaded assets');

export function isSafeHttpsUrl(value: string): boolean {
  if (value === '') return true;
  if (value.length > LIMITS.urlMax || /[\s<>"'`\\]/.test(value)) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}
export const httpsUrlSchema = z.string().refine(isSafeHttpsUrl, 'Must be an HTTPS URL');

export const emailSchema = z.union([z.literal(''), z.email('Enter a valid email address').max(254)]);
export const phoneSchema = z
  .string()
  .max(40)
  .refine((v) => v === '' || /^[0-9+().\-\s x#ext]{3,40}$/i.test(v), 'Enter a valid phone number');

export const milestoneIdSchema = z
  .string()
  .min(1)
  .max(LIMITS.milestoneIdMax)
  .regex(/^[A-Za-z0-9_-]+$/, 'Milestone IDs use letters, numbers, underscore and dash');

/** Canonical milestone identity: case-insensitive; legacy install/installation are the same milestone. */
export function canonicalMilestoneId(id: string): string {
  const v = id.trim().toLowerCase();
  return v === 'install' ? 'installation' : v;
}

// ---------------------------------------------------------------------------
// Company & clients
// ---------------------------------------------------------------------------

export const companySchema = z.object({
  name: name(),
  email: emailSchema.default(''),
  phone: phoneSchema.default(''),
  address: text(500).default(''),
  logoUrl: imageUrlSchema.default(''),
  accentColor: z
    .string()
    .regex(/^(#[0-9a-fA-F]{6})?$/, 'Use a hex color like #1F6F5C')
    .default(''),
  tagline: text(180).default(''),
  website: httpsUrlSchema.default(''),
});
export type Company = z.infer<typeof companySchema>;

export const clientInputSchema = z.object({
  id: idSchema.optional(),
  name: name(),
  contact: text(LIMITS.name).default(''),
  email: emailSchema.default(''),
  phone: phoneSchema.default(''),
  address: text(500).default(''),
});
export type ClientInput = z.infer<typeof clientInputSchema>;
export interface Client {
  id: string;
  /** Internal workspace navigation only, present for CRM readers with a linked client. */
  customerId?: string;
  name: string;
  contact: string;
  email: string;
  phone: string;
  address: string;
  createdAt: string;
  updatedAt: string;
  rev: number;
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export const productInputSchema = z.object({
  id: idSchema.optional(),
  name: name(),
  sku: z.string().trim().min(1, 'SKU / model is required').max(LIMITS.sku),
  category: text(LIMITS.group).default(''),
  costCents: centsSchema.default(0),
  priceCents: centsSchema.default(0),
  laborHours: laborHoursSchema.default(0),
  taxable: z.boolean().default(true),
  manufacturer: text(LIMITS.name).default(''),
  model: text(LIMITS.sku).default(''),
  description: text(LIMITS.description).default(''),
  imageUrl: imageUrlSchema.default(''),
  sourceUrl: httpsUrlSchema.default(''),
  supplier: text(LIMITS.name).default(''),
  supplierSku: text(LIMITS.sku).default(''),
  unit: text(40).default('ea'),
  pricingStatus: z.enum(PRICING_STATUSES).default('needs_price'),
});
export type ProductInput = z.infer<typeof productInputSchema>;
export interface Product {
  manufacturerSpecs?: import('../catalog-specs').ManufacturerSpecs | null;
  id: string;
  name: string;
  sku: string;
  category: string;
  costCents: number;
  priceCents: number;
  laborHours: number;
  laborHoursPerUnit?: number;
  deviceLabor?: {installMinutes: number; programmingMinutes: number; catalogVersion?: 2};
  taxable: boolean;
  manufacturer: string;
  model: string;
  description: string;
  imageUrl: string;
  sourceUrl: string;
  supplier: string;
  supplierSku: string;
  unit: string;
  pricingStatus: (typeof PRICING_STATUSES)[number];
  updatedAt: string;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Opportunities
// ---------------------------------------------------------------------------

export const opportunityStageSchema = z.enum(OPPORTUNITY_STAGES);
export interface Opportunity {
  /** Booked site only. An empty address means the property still needs confirmation. */
  siteAddress?: string;
  /** A reported consultation date does not create or verify a calendar event. */
  visitOn?: string | null;
  visitResult?: import('../visits').VisitResult;
  id: string;
  name: string;
  clientId: string;
  stage: (typeof OPPORTUNITY_STAGES)[number];
  budgetCents: number;
  targetDate: string;
  notes: string;
  /** Set on opportunities imported from D-Tools (D-43). */
  importedFrom?: 'dtools';
  createdAt: string;
  updatedAt: string;
  rev: number;
}

// ---------------------------------------------------------------------------
// Quote content
// ---------------------------------------------------------------------------

export const quoteLineSchema = z.object({
  id: idSchema,
  productId: idSchema.nullable().default(null),
  /** A verified client-owned installation on this line only. Set by the consultation drafter. */
  clientSupplied: z.literal(true).optional(),
  name: name(),
  sku: text(LIMITS.sku).default(''),
  quantity: quantitySchema,
  costCents: centsSchema.default(0),
  priceCents: centsSchema.default(0),
  laborHours: laborHoursSchema.default(0),
  /** Frozen per-unit labor. Older quotes stay on their original hourly calculation. */
  deviceLabor: z.strictObject({
    installMinutes: z.number().min(0).max(6000).multipleOf(0.5),
    programmingMinutes: z.int().min(0).max(6000),
    // Lines saved before per-device programming retain their old pricing.
    catalogVersion: z.literal(2).optional(),
    /** User-set minutes already cover all connected endpoints. */
    fixed: z.boolean().optional(),
  }).optional(),
  /** A single crew duration for a stock line, independent of the amount purchased. */
  laborBasis: z.literal('total').optional(),
  location: text(LIMITS.group).default(''),
  system: text(LIMITS.group).default(''),
  phase: text(LIMITS.group).default(''),
  category: text(LIMITS.group).default(''),
  taxable: z.boolean().default(true),
  kind: z.enum(LINE_KINDS).default('equipment'),
  description: text(LIMITS.description).default(''),
  optional: z.boolean().default(false),
  selected: z.boolean().default(true),
  optionGroup: text(LIMITS.group).default(''),
  laborType: text(LIMITS.group).default(''),
  laborRateCents: centsSchema.nullable().default(null),
  /** Actual headcount and combined hourly price. Older crew-priced equipment has only the rate. */
  changeOrderTechnicians: changeOrderTechnicians.optional(),
  /** Approved lifecycle projections keep their original staffing. */
  changeOrderStaffingLocked: z.literal(true).optional(),
  changeOrderCrewRateCents: centsSchema.optional(),
  laborCostCents: centsSchema.nullable().default(null),
  imageUrl: imageUrlSchema.default(''),
  manufacturer: text(LIMITS.name).default(''),
  model: text(LIMITS.sku).default(''),
  /** ProTech pricing rules (plan 5.9): which rule made or priced this line ('' = typed by a person). */
  ruleKey: z.enum(PRICING_RULE_KEYS).default(''),
  /** Rate recorded by pricing rules for project-fee presentation only. */
  feePercent: z.number().min(0).max(100).optional(),
  /** A deliberate line-level markup override. Zero sells at cost. */
  markupBps: z.int().min(0).max(1_000_000).optional(),
  /** Keep an explicitly entered unit price when applying automated pricing. */
  priceOverride: z.literal(true).optional(),
  /** Original retail reference, independent of cost-based markup. */
  msrpCents: centsSchema.nullable().default(null),
});
export type QuoteLine = z.infer<typeof quoteLineSchema>;

export const adjustmentSchema = z.object({
  id: idSchema,
  label: name(),
  amountCents: signedAdjustmentCents,
  taxable: z.boolean().default(false),
});
export type Adjustment = z.infer<typeof adjustmentSchema>;

export const milestoneSchema = z.object({
  id: milestoneIdSchema,
  label: name(),
  basisPoints: z.int().min(1, 'Each milestone needs a percentage').max(10_000),
  due: text(300).default(''),
});
export type Milestone = z.infer<typeof milestoneSchema>;

export const presentationSchema = z.object({
  groupBy: z.enum(GROUP_BY).default('location'),
  showItemPrices: z.boolean().default(true),
  showLaborHours: z.boolean().default(true),
  // No defaults here. Serialization of old proposals must remain identical.
  groupBySystem: z.boolean().optional(),
  showGroupTotals: z.boolean().optional(),
  showSystemTotals: z.boolean().optional(),
  showUnitPrices: z.boolean().optional(),
  showExtendedPrices: z.boolean().optional(),
  showOptionalPrices: z.boolean().optional(),
  showQuantity: z.boolean().optional(),
  showDescriptions: z.boolean().optional(),
  showImages: z.boolean().optional(),
  showModelNumbers: z.boolean().optional(),
  showDiscount: z.boolean().optional(),
  discountAsPercent: z.boolean().optional(),
  showSubtotal: z.boolean().optional(),
  allowPdfDownload: z.boolean().optional(),
  separateLabor: z.boolean().optional(),
});
export type Presentation = z.infer<typeof presentationSchema>;

// Optional verified promises only. A missing value is never a promise of zero or an implied SLA.
const serviceDetail = z.string().trim().min(1).max(300).optional();
const serviceOfferPolicy = z.object({
  cancellation: serviceDetail,
  noticeDays: z.number().int().min(0).max(365).optional(),
  channels: serviceDetail, hours: serviceDetail, supportOwner: serviceDetail,
  priority: serviceDetail, labor: serviceDetail, tripFee: serviceDetail,
  monitoring: serviceDetail, updates: serviceDetail,
  responseMinutes: z.number().int().min(1).max(10080).optional(),
  urgentDays: z.number().int().min(1).max(90).optional(),
  visits: z.number().int().min(0).max(365).optional(),
  reviewsPerYear: z.number().int().min(0).max(12).optional(),
}).strict();
export type ServiceOfferPolicy = z.infer<typeof serviceOfferPolicy>;
export const supportPlanSchema = z.object({
  policy: serviceOfferPolicy.optional(),
  tier: z.enum(['essentials_plus','priority','proactive','signature','intrusion','intrusion_fire']).optional(),
  catalog: z.literal('residential-2026-12-v1').optional(),
  cadence: z.enum(['annual','monthly']).optional(),
  recommended: z.boolean().optional(),
  manual: z.boolean().optional(),
  clientChoice: z.boolean().optional(),
  id: idSchema,
  name: name(),
  description: text(LIMITS.description).default(''),
  monthlyCents: centsSchema.default(0),
  /** D-17: plans have an annual price too (0 = not offered annually). */
  annualCents: centsSchema.default(0),
  selected: z.boolean().default(false),
  terms: text(LIMITS.supportTerms).default(''),
});
export type SupportPlan = z.infer<typeof supportPlanSchema>;

// Staff-only sourcing notes. Never turn a public reference price into a quote line or charge.
const pendingProductsSchema = z.array(z.strictObject({
  query: name(100),
  name: name(200),
  sku: text(100).optional(),
  manufacturer: text(100).optional(),
  sourceUrl: z.url({ protocol: /^https$/ }).max(2048).refine(value => {
    try {
      const url = new URL(value);
      return !url.username && !url.password;
    } catch {
      return false;
    }
  }).optional(),
  productId: name(100).optional(),
  referencePriceCents: z.int().nonnegative().optional(),
  quantity: z.int().positive().max(999).optional(),
  room: text(100).optional(),
  status: z.enum(['needs_price', 'needs_match', 'needs_review']),
// The original estimate and up to two corrections each allow twenty requests.
}) satisfies z.ZodType<import('../estimating').PendingProduct>).max(60).optional();

const crewHours = z.number().min(0).max(160).refine((h) => hasMaxDecimals(h, 2), 'Use hours to two decimal places');
/** Internal crew budget. Only the first four fields add to installation labor. */
export const crewPlanSchema = z.object({
  access: crewHours,
  integration: crewHours,
  returnVisit: crewHours,
  instruction: crewHours,
  reserve: crewHours,
}).strict();
export type CrewPlan = z.infer<typeof crewPlanSchema>;

export const quoteContentSchema = z.object({
  crewPlan: crewPlanSchema.optional(),
  pendingProducts: pendingProductsSchema,
  title: name(),
  lines: z.array(quoteLineSchema).max(LIMITS.quoteLines, `A proposal can have at most ${LIMITS.quoteLines} lines`).default([]),
  discountBps: bpsDiscount.default(0),
  taxBps: bpsTax.default(0),
  laborTaxBps: bpsTax.default(0),
  laborRateCents: centsSchema.default(12_500),
  laborCostCents: centsSchema.default(6_500),
  /** D-01: the named labor rate the proposal was priced with ('' = typed in). */
  laborRateName: text(LIMITS.name).default(''),
  /** Company profile is distinct from project-specific evidence used by Engineering. */
  companyIntro: text(LIMITS.summary).optional(),
  summary: text(LIMITS.summary).default(''),
  scope: text(LIMITS.longText).default(''),
  terms: text(LIMITS.longText).default(''),
  assumptions: text(LIMITS.longText).default(''),
  exclusions: text(LIMITS.longText).default(''),
  serviceTerms: text(LIMITS.serviceTerms).default(''),
  revisionNote: text(LIMITS.revisionNote).default(''),
  adjustments: z.array(adjustmentSchema).max(LIMITS.adjustments).default([]),
  paymentSchedule: z.array(milestoneSchema).min(1, 'Add at least one payment milestone').max(LIMITS.milestones),
  presentation: presentationSchema.default({ groupBy: 'location', showItemPrices: true, showLaborHours: true }),
  supportPlans: z.array(supportPlanSchema).max(LIMITS.supportPlans).default([]),
  coverImageUrl: imageUrlSchema.default(''),
  /** D-40: who is on the crew, which sets the labor rate ('' = not chosen yet). */
  crew: z.enum(CREW_KEYS).default(''),
  /** Which business-rules payment schedule the proposal uses ('' = typed or from the library). */
  paymentTermsKey: z.enum(PAYMENT_TERMS_KEYS).default(''),
});
export type QuoteContent = z.infer<typeof quoteContentSchema>;

// Optional wrappers in Zod 4 still apply nested defaults. A partial save must
// merge only submitted fields. Full validation after the merge fills new lines.
function patchFields<S extends z.ZodRawShape>(shape: S) {
  const fields = Object.fromEntries(Object.entries(shape).map(([k, field]) =>
    [k, field instanceof z.ZodDefault ? field.removeDefault() : field],
  )) as { [K in keyof S]: S[K] extends z.ZodDefault<infer T> ? T : S[K] };
  return z.object(fields).partial();
}
const linePatch = patchFields(quoteLineSchema.shape).extend({ id: idSchema });

/** Quote content fields that may be patched by quote.save (all optional; omitted fields are preserved). */
export const quoteContentPatchSchema = z.object({
  crewPlan: crewPlanSchema.optional(),
  pendingProducts: pendingProductsSchema,
  title: name().optional(),
  lines: z.array(linePatch).max(LIMITS.quoteLines).optional(),
  discountBps: bpsDiscount.optional(),
  taxBps: bpsTax.optional(),
  laborTaxBps: bpsTax.optional(),
  laborRateCents: centsSchema.optional(),
  laborCostCents: centsSchema.optional(),
  laborRateName: text(LIMITS.name).optional(),
  companyIntro: text(LIMITS.summary).optional(),
  summary: text(LIMITS.summary).optional(),
  scope: text(LIMITS.longText).optional(),
  terms: text(LIMITS.longText).optional(),
  assumptions: text(LIMITS.longText).optional(),
  exclusions: text(LIMITS.longText).optional(),
  serviceTerms: text(LIMITS.serviceTerms).optional(),
  revisionNote: text(LIMITS.revisionNote).optional(),
  adjustments: z.array(adjustmentSchema).max(LIMITS.adjustments).optional(),
  paymentSchedule: z.array(milestoneSchema).min(1).max(LIMITS.milestones).optional(),
  presentation: patchFields(presentationSchema.shape).optional(),
  supportPlans: z.array(supportPlanSchema).max(LIMITS.supportPlans).optional(),
  coverImageUrl: imageUrlSchema.optional(),
  crew: z.enum(CREW_KEYS).optional(),
  paymentTermsKey: z.enum(PAYMENT_TERMS_KEYS).optional(),
});
export type QuoteContentPatch = z.infer<typeof quoteContentPatchSchema>;

export interface AcceptanceSnapshot {
  acceptedAt: string;
  publicationId: string;
  fingerprint: string;
  approverName: string;
  recordedBy: string;
  note: string;
  /** offline_acceptance: approval reported to ProTech; e_signature: the client signed with ProTech Sign. */
  method: 'offline_acceptance' | 'e_signature';
  /** The Sign document the client signed (e_signature only). */
  signDocumentId?: string;
  client: ClientIdentity;
  company: CompanyIdentity;
}

export interface ClientIdentity {
  name: string;
  contact: string;
  email: string;
  phone: string;
  address: string;
}
export type CompanyIdentity = Company;

export interface Quote extends QuoteContent {
  id: string;
  number: string;
  opportunityId: string;
  version: number;
  status: (typeof QUOTE_STATUSES)[number];
  expiresOn: string;
  parentQuoteId: string | null;
  sourceTranscriptId: string | null;
  acceptedPublicationId: string | null;
  acceptanceSnapshot: AcceptanceSnapshot | null;
  /** Set on proposals imported from D-Tools (D-43): read-only history; "Revise" makes a new ProTech OS version. */
  importedFrom?: 'dtools';
  /** Read-only archive projection. Never copied into a revision or approval. */
  original?: { sourceId: string; totalCents: number; localVersion: number; localStatus: (typeof QUOTE_STATUSES)[number] };
  createdAt: string;
  updatedAt: string;
  rev: number;
}

export interface Template {
  id: string;
  name: string;
  description: string;
  content: QuoteContent;
  createdAt: string;
  updatedAt: string;
  rev: number;
}

// ---------------------------------------------------------------------------
// Projects, tasks, change orders
// ---------------------------------------------------------------------------

export interface Task {
  id: string;
  title: string;
  dueDate: string;
  done: boolean;
  createdAt: string;
  completedAt: string | null;
}

export interface ScheduledMilestone extends Milestone {
  amountCents: number;
}

export interface ProjectAcceptedRef {
  quoteId: string;
  quoteNumber: string;
  quoteVersion: number;
  publicationId: string | null;
  fingerprint: string | null;
  acceptedAt: string | null;
  approverName: string | null;
  client: ClientIdentity;
  company: CompanyIdentity;
}

export interface Project {
  id: string;
  number: string;
  name: string;
  clientId: string;
  opportunityId: string;
  quoteId: string;
  status: (typeof PROJECT_STATUSES)[number];
  accepted: ProjectAcceptedRef;
  bom: QuoteLine[];
  contractCents: number;
  baseContractCents: number;
  paymentSchedule: ScheduledMilestone[];
  contractQuote: QuoteContent;
  changeOrderRevision: number;
  appliedChangeOrderIds: string[];
  tasks: Task[];
  createdAt: string;
  updatedAt: string;
  rev: number;
}

export interface ChangeOrder {
  id: string;
  number: string;
  projectId: string;
  title: string;
  reason: string;
  status: (typeof QUOTE_STATUSES)[number];
  baseRevision: number;
  baseContractCents: number;
  baseLines: QuoteLine[];
  proposed: QuoteContent;
  deltaCents: number;
  createdAt: string;
  updatedAt: string;
  appliedAt: string | null;
  rev: number;
}

export interface ActivityEntry {
  id: number;
  at: string;
  kind: string;
  text: string;
  refType: string;
  refId: string;
}

export interface Workspace {
  /** Session capability returned by the OS browser bridge. */
  canRelease?: boolean;
  revision: number;
  company: Company;
  sampleData: boolean;
  clients: Client[];
  opportunities: Opportunity[];
  quotes: Quote[];
  templates: Template[];
  projects: Project[];
  changeOrders: ChangeOrder[];
  activity: ActivityEntry[];
  catalogCount: number;
  /** D-01/D-02/D-03: labor rates, payment options and service plans (retired ones included). */
  library: LibraryItem[];
  today: string;
  timeZone: string;
}

export const projectStatusSchema = z.enum(PROJECT_STATUSES);
export const quoteStatusSchema = z.enum(QUOTE_STATUSES);
