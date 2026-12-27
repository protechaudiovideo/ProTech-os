// Only accessible to proposal editors. No raw provider messages, contact data or other jobs' scope.
export interface EstimateHistory {
  /** Admin-only. Project-level elapsed crew time per original quoted hour. */
  crewVariance?: { samples: number; medianRatio: number; lowRatio: number; highRatio: number };
  wiring?: { median: number; samples: number; low: number; high: number };
  benchmarks?: Array<{ key: string; sku: string; low: number; median: number; high: number; samples: number }>;
  eligible: number;
  matches: Array<{
    quoteId: string;
    number: string;
    score: number;
    hours: number;
    marginPercent: number | null;
    /** Recorded on-site person-hours after recorded breaks. */
    actualHours: number | null;
    /** Gross on-site time counting overlapping technician shifts once. No inferred break timing. */
    elapsedCrewHours?: number | null;
    completedBeforeVisit?: boolean;
    purchasedCents: number | null;
    changeOrders: number | null;
    serviceCalls: number | null;
    fieldIssues: number | null;
  }>;
  adjustments: Array<{ key: string; sku: string; from: number; to: number; samples: number; reason: string }>;
  accessories: Array<{ sku: string; count: number }>;
  notes: string[];
}
export interface EstimateItem {
  /** Original category for consistent scope checks after loading the report. */
  category?: string;
  installMinutes?: number;
  programmingMinutes?: number;
  hubMinutes?: number;
  clientSupplied?: true;
  name: string;
  sku: string;
  room: string;
  quantity: number;
  hours: number;
  equipmentCents: number;
  evidence: string;
}
export interface EstimateAmounts {
  equipmentCents: number;
  laborCents: number;
  taxCents: number;
  feesCents: number;
  count: number;
}
export interface LaborMix {
  equipmentRatio: number;
  laborShare: number;
  reference: 'whole-home' | 'new-construction' | 'wiring' | null;
}
export interface EstimateCompleteness {
  status: 'incomplete' | 'review';
  blockers: string[];
  priorities: string[];
  options: string[];
  missingSystems: string[];
  wiring: { runs: number; provisionalRuns?: number; unresolved: number; crewHours: number; bulkCable: boolean };
}
/** Internal sourcing work, separate from priced equipment and totals. */
export interface PendingProduct {
  query: string;
  name: string;
  sku?: string;
  manufacturer?: string;
  sourceUrl?: string;
  productId?: string;
  referencePriceCents?: number;
  quantity?: number;
  room?: string;
  evidence?: string;
  status: 'needs_price' | 'needs_match' | 'needs_review';
}

export interface EstimateReport {
  /** Opted-in fictional sandbox only. Replay using the same synthetic transcript and summary. */
  fictionalReadings?: string[];
  /** Private blind-test decisions. No transcript, room names or raw model output. */
  selection?: {
    model: string;
    passes: number;
    lookups: number;
    repeatedRows?: number;
    /** Indexes into the original speech for final report.items and pendingProducts, in order. */
    sources?: { items: (number | null)[]; pendingProducts: (number | null)[] };
    sizeCorrections?: {from:string; to:string}[];
    requirements: {role: string; state: string; quantity: number | null; cites?: number[]}[];
    items: {pass: number; sku: string | null; quantity: number; decision: string; cites?: number[]}[];
  };
  /** Private final equipment checks. Empty findings do not certify a topology or authorize presentation. */
  designReview?: { checkedLines: number; corrections: string[]; findings: string[] };
  /** Complete internal checklist and the shorter decisions for the consultation inbox. */
  technicalReview?: string[];
  confirmations?: string[];
  /** Suggested terms for a fresh draft. A saved revision may retain negotiated terms. */
  commercial?: {
    construction: 'existing' | 'new_construction' | null;
    scheduleBps: number[];
    support: Array<{ tier: string; recommended: boolean; annualCents: number }>;
    monitoringOffer: 'intrusion' | 'intrusion_fire' | 'none';
    monitoringMonthlyCents: number;
  };
  pendingProducts?: PendingProduct[];
  /** Counts of the separate inputs supplied to the scope model after privacy filtering. */
  sourceCounts?: { transcriptExcerpts: number; recorderSummaryExcerpts: number };
  calculators?: Record<string,string>;
  completeness?: EstimateCompleteness;
  laborMix?: LaborMix;
  scheduleBasis?: string;
  /** Explicit installer assignment without an agreed duration. No billing effect. */
  staffingEstimate?: { people: number; estimatedPersonHours: number };
  /** Private task minutes. Hub minutes are a subset of programming. */
  laborMinutes?: { installation: number; programming: number; hubs: number; programmingRateCents: number };
  /** For staff only. These are comparisons, never an instruction to charge. */
  timeChecks?: Array<{
    kind: 'total'|'wiring'|'unit'|'separate'|'included'|'scheduling';
    work?: 'programming';
    cite?: number;
    statedHours: number;
    /** Only when explicitly assigned together for the entire agreed visit. */
    crewSize?: number;
    /** Ordered, non-overlapping phases when staffing changes mid-visit. */
    blocks?: { people: number; hours: number; cite?: number }[];
    personHours?: number;
    comparedHours?: number;
    status:'matches'|'review'|'context';
  }>;
  /** Internal elapsed crew hours. The customer receives only the normal labor summary. */
  crew?: ReturnType<typeof import('./proposals/crew-plan').summarizeCrew>;
  version?: number;
  /** Internal snapshot of the guidance selected at draft time, separate from scope evidence. */
  standards?: { edition: string; preferences?: string[]; applications: { topic: string; rule: string }[] };
  previous?: EstimateAmounts & { totalCents: number; hours: number; costCents: number | null; differences: string[] };
  laborTasks?: Array<{ task: string; hours: number; credit: number; basis: string; newRuns?: number; provisionalRuns?: number }>;
  revisions?: Array<{ round: number; searches: number; added: string[]; notes: string[] }>;
  gaps?: Array<{ question: string; critical: boolean }>;
  title: string;
  scope: string;
  summary: string;
  assumptions: string[];
  questions: string[];
  customer: string | null;
  matchReason: string;
  recordedAt: string | null;
  items: EstimateItem[];
  history: EstimateHistory;
  hours: number;
  equipmentCents: number;
  laborCents: number;
  feesCents: number;
  taxCents: number;
  totalCents: number;
  rateCents: number;
  taxPercent: number;
  checks: string[];
  stages?: Array<{ stage: string; costCents: number | null }>;
  engineering: {
    sources?: Array<{ title: string; url: string }>;
    status: string;
    findings: string[];
    searches: number;
    costCents: number | null;
  };
  benchmark:
    | null
    | (Partial<EstimateAmounts> & { number: string; totalCents: number; hours: number; differences: string[] });
}
export interface EstimateRun {
  upgradeAvailable?: boolean;
  calculatorUpdates?: string[];
  id: string;
  status: 'running' | 'completed' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  inputTokens: number;
  outputTokens: number;
  costCents: number | null;
  error: string | null;
  report: EstimateReport | null;
}

export interface EquipmentCheck {
  runId: string;
  versions?: Record<string,string>;
  notes: string[];
  issues: string[];
}
