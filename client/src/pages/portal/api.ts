import { ApiError } from '@/lib/api';
// The client portal's data (server/proposals/portal): types for the public pages and small helpers.
import type { CustomerDocument } from '@shared/proposals/document';
import type { ChoicesView, ClientChoices, PricedChoices } from '@shared/proposals/client-choices';

export type ProposalState = 'open' | 'signing' | 'accepted' | 'expired' | 'replaced' | 'withdrawn';
export type CoState = 'open' | 'signing' | 'accepted' | 'declined' | 'withdrawn';

type SettlementState = 'open' | 'partial' | 'processing' | 'review' | 'paid' | 'void' | 'installment_paid';
type DocumentPayment = { invoiceId: string | null; paid: boolean; paidAt: string | null; state: SettlementState;
  paidCents: number; pendingCents: number; balanceCents: number };

export function paymentHold(payment: DocumentPayment | null) {
  switch (payment?.state) {
    case 'processing': return 'Your payment is processing. Please wait before paying again.';
    case 'review': return 'Please contact ProTech to review this invoice before paying.';
    case 'void': return 'This invoice was cancelled. No payment is due on it.';
    case 'installment_paid': return `The current invoice is paid. ${usd(payment.paidCents)} has been applied to this change.`;
    default: return null;
  }
}

export interface PortalOverview {
  guide?: boolean;
  customerName: string;
  job: { name: string; number: string | null; address: string | null };
  proposals: Array<{ id: string; title: string; number: string; version: number; totalCents: number; sharedAt: string; state: ProposalState; sentAt: string | null }>;
  changeOrders: Array<{ id: string; number: number; title: string; totalCents: number; state: CoState; sentAt: string | null; paid: boolean }>;
  invoices: Array<{ id: string; number: string; kind: string; label: string; state: SettlementState; amountCents: number; paidCents: number; balanceCents: number; dueDate: string | null; issuedAt: string; payUrl: string | null }>;
  payments: Array<{ id: string; amountCents: number; surchargeCents: number; refundedCents: number | null; method: string; status: string; receivedAt: string; invoiceNumber: string | null }>;
  signed: Array<{ id: string; title: string; signedAt: string | null }>;
}

export interface ProposalDetail {
  id: string;
  number: string;
  version: number;
  state: ProposalState;
  canSign: boolean;
  reason: string | null;
  document: CustomerDocument;
  deposit: { label: string; amountCents: number; due: string; instructions: string } | null;
  acceptedAt: string | null;
  signedBy: string | null;
  choices: ChoicesView | null;
  payment: DocumentPayment | null;
}

export interface ChangeOrderDetail {
  fixedScope?: { additional: boolean; description: string; schedule: string; equipment: Array<{ name: string; quantity: number }> };
  id: string;
  number: number;
  title: string;
  jobName: string;
  customerName: string | null;
  state: CoState;
  reason: string | null;
  lines: Array<{ kind: string; kindLabel: string; description: string; quantity: number; detail: string; amountCents: number }>;
  totalCents: number;
  contractBeforeCents: number | null;
  newContractCents: number | null;
  sentAt: string | null;
  signedBy: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  signerDefault: string;
  payment: DocumentPayment | null;
}

export type { ChoicesView, ClientChoices, PricedChoices };

export const usd = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
export const usdSigned = (cents: number) => `${cents < 0 ? '−' : '+'}${usd(Math.abs(cents))}`;
export const day = (iso: string | null) => (iso ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '');

/** Proposal images uploaded in ProTech OS need a login; the portal serves the ones its proposals show. */
export function imageUrl(token: string, url: string): string {
  const m = /^\/api\/assets\/([A-Za-z0-9_-]+)$/.exec(url);
  if (m) return `/api/public/portal/${token}/assets/${m[1]}`;
  return /^https:\/\//.test(url) ? url : '';
}

export const base = (token: string) => `/api/public/portal/${token}`;

/**
 * Opens an invoice's pay page. The pay page is served by this same site, so only the link's path is used: a pay link
 * built for another address (APP_URL not set yet, a preview address) still opens here.
 */
export function openPayLink(payUrl: string) {
  let path = payUrl;
  try { const u = new URL(payUrl, window.location.origin); if (u.pathname.startsWith('/pay/')) path = `${u.pathname}${u.search}`; } catch { /* keep the link as given */ }
  window.location.assign(path);
}


/** A normal file download. Only send choices for the currently displayed offer. */
export async function downloadProposalPdf(url: string, choices: ClientChoices | undefined, signal: AbortSignal) {
  const response = await fetch(url, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ choices }),
  });
  if (!response.ok || !response.headers.get('content-type')?.startsWith('application/pdf')) {
    throw new ApiError(response.status, 'Could not download the PDF. Please try again.');
  }
  const file = await response.blob();
  if (signal.aborted) return;
  const href = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.download = response.headers.get('content-disposition')?.match(/filename="?([a-z0-9_-]+\.pdf)"?/i)?.[1] ?? 'Proposal.pdf';
  link.href = href;
  document.body.append(link);
  link.click();
  link.remove();
  // Give Safari time to consume the object URL before releasing the file.
  window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
}
