import type { CustomerDocument } from '@shared/proposals/document';
import type { AcceptanceSnapshot, QuoteContent } from '@shared/proposals/schemas';
import { apiFetch } from '../../lib/api';

/** Client-side shapes of /api/proposals* (mirrors src/server/services/publications.ts). */
export interface PublicationEvent {
  id: string;
  kind: 'created' | 'offline_acceptance' | 'signed_acceptance';
  recordedBy: string;
  approverName: string;
  note: string;
  createdAt: string;
}

export interface PublicationSummary {
  id: string;
  quoteId: string;
  quoteNumber: string;
  quoteVersion: number;
  fingerprint: string;
  createdAt: string;
  totalCents: number;
  events: PublicationEvent[];
  accepted: boolean;
}

export interface DeliveryStatus {
  customerDelivery: 'not_recorded';
  publicAccess: false;
  onlineSignature: boolean;
  explanation: string;
}

export interface PublicationList {
  engineeringHold?: import('@shared/engineering-design').DesignHold;
  estimateReview?: 'required' | 'pending' | 'reviewed' | null;
  confirmExistingHome?: true;
  reviewInboxItemId?: string;
  quoteId: string;
  quoteStatus: 'open' | 'presented' | 'accepted' | 'declined';
  revision: number;
  current: { fingerprint: string; document: CustomerDocument; allowances?: CustomerDocument['allowances'] } | null;
  currentError: string | null;
  publications: PublicationSummary[];
  limit: number;
  delivery: DeliveryStatus;
}

export interface PublicationDetail extends PublicationSummary {
  document: CustomerDocument;
  quoteStatus: PublicationList['quoteStatus'];
  matchesCurrent: boolean;
  currentFingerprint: string | null;
  canAccept: boolean;
  projectId: string | null;
  delivery: DeliveryStatus;
}

export interface PublishResult {
  publication: PublicationSummary;
  created: boolean;
  statusChanged: boolean;
  revision: number;
}

export interface AcceptResult {
  publicationId: string;
  quoteId: string;
  replayed: boolean;
  revision: number;
  acceptance: AcceptanceSnapshot | null;
}

export const publicationsKey = (quoteId: string) => ['publications', quoteId] as const;
export const publicationKey = (id: string) => ['publication', id] as const;

export function fetchPublications(quoteId: string, signal?: AbortSignal) {
  return apiFetch<PublicationList>(`/api/proposals?quoteId=${encodeURIComponent(quoteId)}`, { signal });
}

export function fetchPublication(id: string, signal?: AbortSignal) {
  return apiFetch<PublicationDetail>(`/api/proposals/${encodeURIComponent(id)}`, { signal });
}

export function publishProposal(body: { quoteId: string; expectedFingerprint: string; action: 'capture' | 'present'; revision?: number }) {
  return apiFetch<PublishResult>('/api/proposals', { method: 'POST', body });
}

export function requestManagerReview(body: { quoteId: string; expectedFingerprint: string; revision: number }) {
  return apiFetch<{ requested: boolean }>('/api/proposals/estimate-review', { method: 'POST', body });
}

export function acceptProposal(publicationId: string, body: { expectedFingerprint: string; approverName: string; note: string; acknowledgeOffline: true }) {
  return apiFetch<AcceptResult>(`/api/proposals/${encodeURIComponent(publicationId)}/accept`, { method: 'POST', body });
}

export function shortFingerprint(fp: string): string {
  return `${fp.slice(0, 8)}…${fp.slice(-4)}`;
}

export type { QuoteContent };
