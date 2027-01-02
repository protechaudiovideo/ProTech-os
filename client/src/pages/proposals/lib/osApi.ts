// ProTech OS additions to Proposals (plan 5.9): /api/proposals/os/... These routes answer in ProTech OS's error
// shape ({ error: "message", code }), so they have their own small fetch helper.
import type { RuleIssue } from '@shared/proposals/pricing-rules';
import type { BusinessRules } from '@shared/business-rules';
import { ApiError } from './api';

export async function osFetch<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api/proposals/os${path}`, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const err = data as { error?: string; code?: string } | null;
    throw new ApiError(res.status, err?.code ?? `http_${res.status}`, typeof err?.error === 'string' ? err.error : `The server responded with ${res.status}.`, []);
  }
  return data as T;
}

export interface CustomerHit { id: string; name: string; email: string | null; phone: string | null; address: string | null }

export interface RulesView {
  rackPlans?: import('@shared/proposal-racks').ProposalRack[];
  crews: Array<{ key: 'standard' | 'with_alman'; label: string; rateCents: number }>;
  paymentTerms: Array<{ key: 'standard' | 'newConstruction'; name: string; milestones: Array<{ label: string; percent: number; due: string }> }>;
  proposalPricing: BusinessRules['proposalPricing'];
  changeOrderRateCents: number;
  rules: Pick<BusinessRules, 'laborRates' | 'paymentTerms' | 'proposalPricing'>;
  issues: RuleIssue[];
  minimumExpiry: string | null;
}

export interface SharingView {
  customerId: string | null;
  shared: Array<{ publicationId: string; sharedAt: string; sharedBy: string; signature: string | null; signerName: string | null; signDocumentId: string | null }>;
}

export interface HandoffView {
  equipmentReview?: {
    status: 'match' | 'review' | 'incomplete' | 'unavailable';
    findingCount?: number;
    findings?: Array<
      | { reason: 'quantity' | 'split_or_combined'; room: string; sku: string; expected: number; received: number; expectedRows: number; receivedRows: number }
      | { reason: 'incomplete' | 'ambiguous_model' | 'empty' }
    >;
  };
  coreProjectId: string;
  materialsProjectId: string | null;
  equipmentLines: number;
  milestones: Array<{ key: string; label: string; percent: number; amountCents: number; due: string; dueEvent: string }>;
  method: 'offline_acceptance' | 'e_signature';
  signerName: string;
  createdAt: string;
}
