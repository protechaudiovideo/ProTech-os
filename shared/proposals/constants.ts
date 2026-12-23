/** Capacity limits and field bounds. Validated server-side; UI uses them for hints. */
export const LIMITS = {
  catalogProducts: 10_000,
  catalogPageSize: 60,
  catalogBatch: 100,
  aggregateRecords: 1_000,
  quoteLines: 200,
  projectTasks: 200,
  adjustments: 50,
  milestones: 24,
  supportPlans: 8,
  activity: 100,
  snapshotsPerQuote: 50,
  transcriptsPerOwner: 1_000,
  transcriptsListed: 100,
  transcriptMinChars: 40,
  transcriptMaxChars: 100_000,
  transcriptFileBytes: 300 * 1024,
  transcriptSegmentChars: 1_200,
  paymentRequestsPerOwner: 100,
  paymentMinCents: 50,
  paymentMaxCents: 8_000_000,
  priceSheetBytes: 10 * 1024 * 1024,
  priceSheetRows: 10_000,
  assetBytes: 5 * 1024 * 1024,
  mcpBodyBytes: 250 * 1024,
  workspaceBodyBytes: 4_500_000,
  idMax: 100,
  name: 180,
  sku: 80,
  group: 100,
  description: 3_000,
  longText: 10_000,
  serviceTerms: 15_000,
  revisionNote: 3_000,
  summary: 3_000,
  supportTerms: 5_000,
  taskTitle: 180,
  notes: 10_000,
  quantityMin: 0.01,
  quantityMax: 10_000,
  hoursMax: 1_000,
  unitCentsMax: 100_000_000,
  adjustmentAbsMax: 100_000_000,
  discountBpsMax: 10_000,
  taxBpsMax: 3_000,
  contractCentsMax: 10_000_000_000, // $100 million
  milestoneIdMax: 80,
  sourceIdMax: 180,
  approverName: 180,
  approvalNote: 3_000,
  urlMax: 2_000,
} as const;

// D-Tools' own opportunity stages (Ben, Dec 13: "as close to my D-Tools experience as possible"): Quoting,
// Proposals Sent, Revisions, On Hold, Won, Lost. The stored keys stay the same; only the names follow D-Tools.
export const OPPORTUNITY_STAGES = ['new', 'discovery', 'estimating', 'proposal', 'revisions', 'on_hold', 'won', 'lost'] as const;
export type OpportunityStage = (typeof OPPORTUNITY_STAGES)[number];
export const OPEN_STAGES: readonly OpportunityStage[] = ['new', 'discovery', 'estimating', 'proposal', 'revisions', 'on_hold'];
export const ACTIVE_STAGES: readonly OpportunityStage[] = ['new', 'discovery', 'estimating', 'proposal', 'revisions'];
export const STAGE_LABELS: Record<OpportunityStage, string> = {
  new: 'Opportunities',
  discovery: 'Discovery',
  estimating: 'Quoting',
  proposal: 'Proposals Sent',
  revisions: 'Revisions',
  on_hold: 'On Hold',
  won: 'Won',
  lost: 'Lost',
};

export const QUOTE_STATUSES = ['open', 'presented', 'accepted', 'declined'] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];
export const QUOTE_STATUS_LABELS: Record<QuoteStatus, string> = {
  // D-Tools' words: a quote that was never sent is a Draft (D-Tools also calls a sent one "Presented").
  open: 'Draft',
  presented: 'Presented',
  accepted: 'Accepted',
  declined: 'Declined',
};

export const PROJECT_STATUSES = ['planning', 'in_progress', 'complete'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  planning: 'Planning',
  in_progress: 'In progress',
  complete: 'Complete',
};

export const LINE_KINDS = ['equipment', 'labor', 'allowance'] as const;

/** ProTech pricing rules (plan 5.9): lines a rule made or priced ('' = typed by a person). */
export const PRICING_RULE_KEYS = ['', 'pm', 'mobilization', 'invisible_labor', 'unifi_markup', 'extra_parts'] as const;
export type PricingRuleKey = (typeof PRICING_RULE_KEYS)[number];
/** D-40: the crew sets the labor rate. */
export const CREW_KEYS = ['', 'standard', 'with_alman'] as const;
export type CrewKey = (typeof CREW_KEYS)[number];
/** Business-rules payment schedules: standard or new construction. Preserve the historical wholeHome key on saved copies. */
export const CONSTRUCTION_TYPES = ['existing', 'new_construction'] as const;
export type ConstructionType = (typeof CONSTRUCTION_TYPES)[number];
export const PAYMENT_TERMS_KEYS = ['', 'standard', 'newConstruction', 'wholeHome'] as const;
export type PaymentTermsKey = (typeof PAYMENT_TERMS_KEYS)[number];
export type LineKind = (typeof LINE_KINDS)[number];

export const PRICING_STATUSES = ['verified', 'needs_price', 'sample'] as const;
export type PricingStatus = (typeof PRICING_STATUSES)[number];
export const PRICING_STATUS_LABELS: Record<PricingStatus, string> = {
  verified: 'Price approved',
  needs_price: 'Needs price',
  sample: 'Sample price',
};

export const GROUP_BY = ['location', 'system', 'phase'] as const;
export type GroupBy = (typeof GROUP_BY)[number];

export const TRANSCRIPT_SOURCE_KINDS = ['plaud-export', 'pasted', 'file', 'plaud-mcp', 'agent'] as const;
export type TranscriptSourceKind = (typeof TRANSCRIPT_SOURCE_KINDS)[number];
export const AGENT_TRANSCRIPT_SOURCE_KINDS = ['plaud-mcp', 'agent', 'pasted'] as const;
export const TRANSCRIPT_STATUSES = ['imported', 'analyzing', 'review', 'applied'] as const;
export type TranscriptStatus = (typeof TRANSCRIPT_STATUSES)[number];

export const PAYMENT_STATUSES = ['ready', 'processing', 'verification_required', 'failed', 'expired', 'paid', 'refunded', 'disputed'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const DEFAULT_TASKS = ['Confirm scope and schedule', 'Order equipment', 'Install and commission', 'Client handover'] as const;

export const QUOTE_DEFAULTS = {
  expiryDays: 30,
  laborRateCents: 12_500,
  laborCostCents: 6_500,
  discountBps: 0,
  taxBps: 0,
  laborTaxBps: 0,
  scope:
    'We will design, supply, install, and commission the systems described in this proposal. Work includes equipment procurement, rough-in and finish installation, configuration and programming, testing, and a walkthrough of the completed systems with you.',
  terms:
    'Example payment terms — review and edit before presenting: payments are due according to the milestone schedule below. Equipment is ordered after the deposit is received. Balances not received by the due date may delay scheduling.',
  presentation: { groupBy: 'location', showItemPrices: true, showLaborHours: true } as const,
  paymentSchedule: [
    { id: 'deposit', label: 'Deposit', basisPoints: 5_000, due: 'Due on acceptance' },
    { id: 'installation', label: 'Installation', basisPoints: 4_000, due: 'First install day (equipment installed on site)' },
    { id: 'final', label: 'Final', basisPoints: 1_000, due: 'Substantial completion' },
  ],
} as const;

export const RESERVED_MILESTONE_IDS = ['demo'] as const;
export const DEMO_PAYMENT = { projectId: 'demo-80000', milestone: 'demo', amountCents: 8_000_000 } as const;
