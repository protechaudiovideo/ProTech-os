/** Internal proposal review only. Never part of the customer document. */
export interface EngineeringSource {
  id: string;
  kind:
    | 'scope'
    | 'opportunity'
    | 'transcript'
    | 'consultation'
    | 'intake'
    | 'call'
    | 'meeting'
    | 'layout'
    | 'rack'
    | 'service'
    | 'manual'
    | 'notion'
    | 'designer'
    | 'other';
  title: string;
  text: string;
  url?: string;
  date?: string;
  speaker?: string;
  timestamp?: string;
  leadOnly?: boolean;
}
export interface EngineeringLine {
  id: string;
  productId: string | null;
  name: string;
  manufacturer: string;
  model: string;
  sku: string;
  location: string;
  system: string;
  category: string;
  quantity: number;
  description: string;
  selected: boolean;
  optional: boolean;
  optionGroup: string;
  manualIds: string[];
  clientSupplied?: boolean;
}
export interface EngineeringContext {
  quoteId: string;
  tenantId: string;
  opportunityId: string;
  jobId: string | null;
  title: string;
  version: number;
  quoteRevision?: number;
  /** Verified applied contract revision on a sold job, separate from the original proposal. */
  acceptedChange?: number;
  materialsListIds?: string[];
  origin?: 'dtools' | 'protech';
  lines: EngineeringLine[];
  sources: EngineeringSource[];
  warnings: string[];
}
export interface Requirement {
  id: string;
  room: string;
  text: string;
  sourceIds: string[];
  lineIds: string[];
  critical: boolean;
}
export interface Evidence {
  title: string;
  url?: string;
  sourceId?: string;
  excerpt: string;
  checkedAt: string;
}
export type FindingStatus = 'verified' | 'incompatible' | 'needs_information' | 'testing_required';
export interface Finding {
  readOnly?: boolean;
  id: string;
  requirementId: string;
  lineIds: string[];
  status: FindingStatus;
  title: string;
  detail: string;
  nextStep: string;
  alternatives: string[];
  evidence: Evidence[];
  critical: boolean;
}
export interface ReviewResult {
  requirements: Requirement[];
  findings: Finding[];
  warnings: string[];
}
export interface EngineeringReview {
  design?: import('./engineering-design').DesignReview;
  corrections?: import('./engineering-corrections').DraftCorrectionsState;
  allowanceStatus?: 'pending' | 'declined';
  automatic?: boolean;
  atLimit?: boolean;
  context: EngineeringContext;
  revision: string;
  notes: string;
  answers: Record<string, string>;
  result: ReviewResult;
  stale: boolean;
  canEdit: boolean;
  researchEnabled: boolean;
  status: 'local' | 'queued' | 'researching' | 'completed' | 'failed';
  reviewedAt: string | null;
}
export interface EngineeringSummary {
  quoteId: string;
  title: string;
  status: EngineeringReview['status'];
  reviewedAt: string | null;
  critical: number;
  unresolved: number;
}
export interface ProductLesson {
  title: string;
  detail: string;
  status: FindingStatus;
  evidence: Evidence[];
  reviewedAt: string;
  configuration: string;
}

// Admin diagnostic. Only the fixed public example can populate this result.
export interface EngineeringSample {
  retryOf?: string;
  primarySources?: string[];
  startedAt: string;
  status: 'started' | 'cited' | 'uncited' | 'failed';
  http?: number;
  searches: number;
  sources: number;
  inputCount: number;
  cachedCount?: number;
  outputCount: number;
  citations: { url: string; excerpt: string; detail: string; nextStep: string }[];
  diagnostic?: string;
}

export interface EngineeringUsage {
  estimatedUsd: number;
  sampleUsd: number;
  sampleCount: number;
  incomplete: number;
  searches: number;
  reused: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  recent: {
    date: string;
    title: string;
    outcome: string;
    estimatedUsd: number | null;
    incomplete: boolean;
    searches: number;
    reused: number;
  }[];
}

export interface EngineeringAllowance {
  owner: boolean;
  extraUsed: number;
  pending: { id: string; title: string; requestedAt: string }[];
}
