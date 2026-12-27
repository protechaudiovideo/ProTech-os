// The approvals inbox vocabulary (plan 5.2, TOD-010..). Shared by the server, the pages and the MCP tools.
import { z } from 'zod';
import { questionVersionInput, type QuestionDelivery } from './missioncontrol/api';

export const INBOX_TYPES = ['decision', 'purchase_approval', 'change_order_send', 'client_message_send', 'payment_run', 'action_item', 'invoice_send', 'service_billing', 'plan_renewal', 'parking_ticket'] as const;
export type InboxType = (typeof INBOX_TYPES)[number];

export const INBOX_TYPE_LABELS: Record<InboxType, string> = {
  decision: 'Decision',
  purchase_approval: 'Purchase approval',
  change_order_send: 'Change order to send',
  client_message_send: 'Client message to send',
  payment_run: 'Vendor payment run',
  action_item: 'Action item',
  invoice_send: 'Invoice to send',
  service_billing: 'Service billing',
  plan_renewal: 'Service plan renewal',
  parking_ticket: 'Parking ticket to pay',
};

/** Approvals: only a person can settle these (never a bot token), with Approve or Decline (payment runs: also Paid). */
export const APPROVAL_TYPES: readonly InboxType[] = ['purchase_approval', 'change_order_send', 'client_message_send', 'payment_run', 'invoice_send', 'service_billing', 'plan_renewal', 'parking_ticket'];
export const isApprovalType = (t: string) => (APPROVAL_TYPES as readonly string[]).includes(t);

export const INBOX_STATUSES = ['open', 'answered', 'approved', 'declined', 'paid', 'expired'] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];
export const SETTLED_STATUSES: readonly InboxStatus[] = ['answered', 'approved', 'declined', 'paid', 'expired'];

export const INBOX_STATUS_LABELS: Record<InboxStatus, string> = {
  open: 'Waiting',
  answered: 'Answered',
  approved: 'Approved',
  declined: 'Declined',
  paid: 'Paid',
  expired: 'No longer needed',
};

/** The buttons offered when an item brings none of its own. */
export function defaultOptions(type: string): string[] {
  if (type === 'payment_run') return ['Approve', 'Decline', 'Paid'];
  // A parking ticket: pay it, dispute it, or don't pay it (docs/features/parking-tickets.md).
  if (type === 'parking_ticket') return ['Approve', 'Dispute', "Don't pay"];
  if (isApprovalType(type)) return ['Approve', 'Decline'];
  if (type === 'action_item') return ['Done', 'Not needed'];
  return [];
}

/**
 * The status an answer settles an item with. Approvals need an explicit outcome (or an answer that is plainly
 * "Approve" / "Decline" / "Paid"); everything else is "answered".
 */
export function outcomeFor(type: string, answer: string, outcome?: string | null): InboxStatus | null {
  if (!isApprovalType(type)) return 'answered';
  const want = outcome ?? (/^\s*approve/i.test(answer) ? 'approved' : /^\s*(decline|reject|no\b|dispute|don.?t pay|do not pay)/i.test(answer) ? 'declined' : /^\s*paid\b/i.test(answer) ? 'paid' : null);
  if (want === 'approved' || want === 'declined') return want;
  if (want === 'paid' && type === 'payment_run') return 'paid';
  return null;
}

const text = (max: number) => z.string().trim().min(1).max(max);

/** postInboxItem / POST /api/inbox / MCP inbox_post. */
export const inboxPostInput = z.object({
  type: z.enum(INBOX_TYPES),
  dedupeKey: text(300),
  customerId: z.string().uuid().nullish(),
  coreProjectId: z.string().uuid().nullish(),
  clientLabel: text(200).nullish(),
  title: text(300),
  body: z.string().trim().max(10_000).nullish(),
  options: z.array(text(300)).max(12).nullish(),
  evidenceUrl: z.string().trim().max(2000).refine((u) => u.startsWith('/') || /^https:\/\//i.test(u), 'Must be a ProTech OS path or an https link').nullish(),
  /** Handler key registered with registerInboxHandler (run when Ben answers). */
  onAnswer: text(100).nullish(),
  data: z.record(z.string(), z.unknown()).nullish(),
  source: text(50).nullish(),
});
export type InboxPostInput = z.input<typeof inboxPostInput>;

export const inboxAnswerInput = z.object({
  questionVersion: questionVersionInput,
  answer: z.string().trim().max(5000).default(''),
  outcome: z.enum(['answered', 'approved', 'declined', 'paid']).nullish(),
});

/** What the API and the pages see. */
export interface InboxItemView {
  ownerFollowUp?: ('register' | 'project' | 'linear' | 'board')[];
  id: string;
  type: InboxType;
  typeLabel: string;
  status: InboxStatus;
  statusLabel: string;
  title: string;
  body: string | null;
  options: string[];
  evidenceUrl: string | null;
  customer: { id: string; name: string } | null;
  job: { id: string; name: string } | null;
  /** The group the item shows under: customer name, else the client label, else "General". */
  group: string;
  source: string;
  older: boolean;
  createdBy: string | null;
  createdByKind: string;
  createdAt: string;
  answer: string | null;
  /** For open Mission Control decisions, return this value with the reply. */
  questionVersion?: string;
  /** Transport state of a locally saved Mission Control reply, when available. */
  delivery?: QuestionDelivery;
  answeredBy: string | null;
  answeredAt: string | null;
  needsPerson: boolean;
  meeting?: { lane: 'decision' | 'waiting' | 'activity'; path?: string; meetingId: string; actions: string[]; review?: string[] };
}

export interface InboxList {
  items: InboxItemView[];
  groups: Array<{ group: string; items: InboxItemView[] }>;
  open: number;
}
