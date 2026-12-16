import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import type { PaymentStatus } from '@shared/proposals/constants';
import { apiFetch } from '../../lib/api';

/** Mirrors the sanitized server view (src/server/services/payments/service.ts). */
export interface PaymentRequestView {
  id: string;
  reference: string;
  projectId: string;
  projectName: string;
  clientName: string;
  milestone: string;
  milestoneLabel: string;
  milestoneDue: string;
  basisPoints: number | null;
  title: string;
  amountCents: number;
  status: PaymentStatus;
  method: string;
  isDemo: boolean;
  createdAt: string;
  checkedAt: string | null;
  paidAt: string | null;
  sessionExpiresAt: string | null;
  hasSession: boolean;
  attemptNumber: number;
  verification: { type: 'amounts' | 'descriptor_code' | null; arrivalDate: string | null; hostedVerificationUrl: string | null } | null;
  canCheckout: boolean;
  pending: boolean;
  busy: boolean;
  lastError: string | null;
}

export interface PayableMilestone {
  milestone: string;
  label: string;
  due: string;
  basisPoints: number;
  amountCents: number;
  payable: boolean;
  reason: string | null;
  requestId: string | null;
  requestStatus: PaymentStatus | null;
}

export interface PaymentsOverview {
  configured: boolean;
  testMode: true;
  setupIssues: string[];
  liveKeyRejected: boolean;
  publishableKey: string | null;
  limits: { minCents: number; maxCents: number; requestsPerOwner: number };
  totals: { count: number; requestedCents: number; processingCents: number; paidCents: number };
  requests: PaymentRequestView[];
  projects: {
    id: string;
    number: string;
    name: string;
    clientName: string;
    status: string;
    contractCents: number;
    baseContractCents: number;
    milestones: PayableMilestone[];
  }[];
  demo: { projectId: string; milestone: string; amountCents: number; requestId: string | null };
}

export const PAYMENTS_KEY = ['payments'] as const;

export function usePayments() {
  return useQuery({
    queryKey: PAYMENTS_KEY,
    queryFn: ({ signal }) => apiFetch<PaymentsOverview>('/api/payments', { signal }),
    staleTime: 5_000,
  });
}

function patchRequest(qc: ReturnType<typeof useQueryClient>, req: PaymentRequestView) {
  qc.setQueryData<PaymentsOverview>(PAYMENTS_KEY, (old) => {
    if (!old) return old;
    const exists = old.requests.some((r) => r.id === req.id);
    return { ...old, requests: exists ? old.requests.map((r) => (r.id === req.id ? req : r)) : [req, ...old.requests] };
  });
}

export function useCreatePaymentRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { projectId: string; milestone: string }) =>
      apiFetch<{ request: PaymentRequestView; created: boolean }>('/api/payments', { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: PAYMENTS_KEY }),
  });
}

export function useRefreshPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<{ request: PaymentRequestView; checked: boolean }>(`/api/payments/${encodeURIComponent(id)}/refresh`, { method: 'POST', body: {} }),
    onSuccess: (res) => {
      patchRequest(qc, res.request);
      void qc.invalidateQueries({ queryKey: PAYMENTS_KEY });
    },
  });
}

export function useVerifyMicrodeposits() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: { descriptorCode: string } | { amounts: [number, number] } }) =>
      apiFetch<{ request: PaymentRequestView; verified: boolean }>(`/api/payments/${encodeURIComponent(id)}/verify`, { method: 'POST', body }),
    onSuccess: (res) => {
      patchRequest(qc, res.request);
      void qc.invalidateQueries({ queryKey: PAYMENTS_KEY });
    },
  });
}

export function startCheckout(id: string) {
  return apiFetch<{ clientSecret: string; sessionId: string; publishableKey: string; status: PaymentStatus; reused: boolean }>(
    `/api/payments/${encodeURIComponent(id)}/checkout`,
    { method: 'POST', body: {} },
  );
}

const stripeCache = new Map<string, Promise<Stripe | null>>();
/** Loads Stripe.js once per publishable key (test keys only; the server never returns a live key). */
export function stripeFor(publishableKey: string): Promise<Stripe | null> {
  if (!publishableKey.startsWith('pk_test_')) return Promise.reject(new Error('Only Stripe test publishable keys are accepted.'));
  let p = stripeCache.get(publishableKey);
  if (!p) {
    p = loadStripe(publishableKey);
    stripeCache.set(publishableKey, p);
  }
  return p;
}

export const STATUS_LABELS: Record<PaymentStatus, string> = {
  ready: 'Ready to pay',
  processing: 'Processing',
  verification_required: 'Bank verification needed',
  failed: 'Failed — can retry',
  expired: 'Checkout expired',
  paid: 'Paid (TEST)',
  refunded: 'Refunded',
  disputed: 'Disputed',
};

export function statusTone(s: PaymentStatus): 'neutral' | 'primary' | 'signal' | 'danger' | 'success' | 'info' | 'test' {
  switch (s) {
    case 'paid':
      return 'success';
    case 'processing':
      return 'info';
    case 'verification_required':
      return 'signal';
    case 'failed':
    case 'disputed':
      return 'danger';
    case 'refunded':
    case 'expired':
      return 'neutral';
    default:
      return 'primary';
  }
}
