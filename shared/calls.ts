import type { TodayCardItem } from './today';

export const CALL_OUTCOMES = ['booked', 'no_answer', 'call_later', 'waiting', 'pass'] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];
export const CALL_LABELS: Record<CallOutcome, string> = {
  booked: 'Booked', no_answer: 'No answer', call_later: 'Call later', waiting: 'Waiting for reply', pass: 'Pass',
};

export interface CallFit {
  kind: 'target' | 'middle' | 'lower' | 'below' | 'tv' | 'exception' | 'unknown';
  label: string;
  detail: string;
}

export interface CallDetails {
  fit?: CallFit;
  version: string;
  customerId: string | null;
  propertyId: string | null;
  property: string | null;
  sites: Array<{ id: string; address: string }>;
  opportunities: Array<{ id: string; name: string; propertyId: string | null }>;
  bookingReview?: string;
  phone: string | null;
  email: string | null;
  owner: string | null;
  title: string;
  source: string | null;
  sourcesUnavailable?: boolean;
  sources: Array<{ label: string; href: string }>;
  receivedAt: string;
  notes: string | null;
  dueOn: string | null;
  reminders: Array<{ id: string; note: string | null; dueOn: string }>;
  reasons: string[];
  lastOutcome: { outcome: CallOutcome; at: string; note: string | null } | null;
  lastContact: { kind: string; at: string } | null;
  allowedOutcomes: CallOutcome[];
}

export interface CallCounts {
  overdue: number;
  dueToday: number;
  unassigned: number;
  missingNextStep: number;
}

export interface CallPage {
  date: string;
  count: number;
  callCounts: CallCounts;
  items: TodayCardItem[];
}

export interface CallReceipt {
  requestId: string;
  leadId: string;
  outcome: CallOutcome;
  retryOn: string | null;
  visitOn: string | null;
  followUpId: string | null;
  opportunityId: string | null;
  propertyId: string | null;
  replayed: boolean;
}
