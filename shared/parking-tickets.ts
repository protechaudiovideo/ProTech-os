// Parking tickets (Ben, Dec 13; docs/features/parking-tickets.md, PKT-xxx). Shared by the server, the pages and the
// bot tools. ProTech OS captures, reads (Claude vision), tracks and decides; Penny (a GrokBot specialist) pays on the
// Philadelphia Parking Authority site with a card kept in her own vault. ProTech OS never stores card data and never
// pays a ticket itself.
import { z } from 'zod';

export const PARKING_MODULE = 'parkingtickets';

export const PARKING_STATUSES = ['new', 'needs_review', 'awaiting_approval', 'ready_to_pay', 'sent_to_penny', 'paid', 'failed', 'disputed', 'void'] as const;
export type ParkingStatus = (typeof PARKING_STATUSES)[number];

export const PARKING_STATUS_LABELS: Record<ParkingStatus, string> = {
  new: 'New',
  needs_review: 'Needs review',
  awaiting_approval: 'Waiting for Ben',
  ready_to_pay: 'Ready to pay',
  sent_to_penny: 'Sent to Penny',
  paid: 'Paid',
  failed: 'Penny could not pay',
  disputed: 'Disputed',
  void: 'Not paying',
};

/** Still to be paid (due-date badges and reminders apply). */
export const OPEN_STATUSES: readonly ParkingStatus[] = ['new', 'needs_review', 'awaiting_approval', 'ready_to_pay', 'sent_to_penny', 'failed'];
/** Fields can be corrected in these (never while Penny is paying, never after). */
export const EDITABLE_STATUSES: readonly ParkingStatus[] = ['new', 'needs_review', 'awaiting_approval', 'ready_to_pay', 'failed'];

/** The fields read from the photo, in the order the page shows them. */
export const TICKET_FIELDS = [
  'citationNumber', 'plate', 'plateState', 'issueDate', 'issueTime', 'violationCode', 'violationText', 'location',
  'fineCents', 'penaltyCents', 'amountDueCents', 'dueDate', 'agency',
] as const;
export type TicketField = (typeof TICKET_FIELDS)[number];

export const TICKET_FIELD_LABELS: Record<TicketField, string> = {
  citationNumber: 'Ticket number',
  plate: 'Plate',
  plateState: 'Plate state',
  issueDate: 'Issued on',
  issueTime: 'Time',
  violationCode: 'Violation code',
  violationText: 'Violation',
  location: 'Location',
  fineCents: 'Fine',
  penaltyCents: 'Penalty / late amount',
  amountDueCents: 'Amount due',
  dueDate: 'Due date',
  agency: 'Issuing agency',
};

export const MONEY_FIELDS: readonly TicketField[] = ['fineCents', 'penaltyCents', 'amountDueCents'];
/** A change to one of these after the ticket was approved sends it back to Ben. */
export const PAYMENT_FIELDS: readonly TicketField[] = ['citationNumber', 'plate', 'plateState', 'fineCents', 'penaltyCents', 'amountDueCents', 'agency'];
/** Without these Penny cannot pay. */
export const REQUIRED_FIELDS: readonly TicketField[] = ['citationNumber', 'plate', 'plateState'];
/** Below this a read value is flagged "check this" until a person confirms or corrects it. */
export const LOW_CONFIDENCE = 0.8;
/** Due-date badge: due within this many days. */
export const DUE_SOON_DAYS = 7;
/** Ben's reminder: unpaid tickets due within this many days (and again once overdue). */
export const REMIND_DAYS = 3;

export const isPpa = (agency: string | null | undefined) => !!agency && /philadelphia\s+parking\s+authority|\bppa\b/i.test(agency);

export type FieldFlag = 'unreadable' | 'low_confidence' | 'edited' | 'confirmed';

export interface TicketFieldsView {
  citationNumber: string | null; plate: string | null; plateState: string | null;
  issueDate: string | null; issueTime: string | null; violationCode: string | null; violationText: string | null; location: string | null;
  fineCents: number | null; penaltyCents: number | null; amountDueCents: number | null; dueDate: string | null; agency: string | null;
}

/** The amount to pay: the amount due when the ticket shows one, else fine + penalty. */
export function payAmountCents(f: Pick<TicketFieldsView, 'fineCents' | 'penaltyCents' | 'amountDueCents'>): number | null {
  if (f.amountDueCents != null) return f.amountDueCents;
  if (f.fineCents == null) return null;
  return f.fineCents + (f.penaltyCents ?? 0);
}

// ---------- requests ----------

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-13.');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 14:05.');
const cents = z.number().int().min(0).max(10_000_000);
const textField = (max: number) => z.string().trim().max(max).transform((s) => s || null).nullable();

/** PATCH /api/parking-tickets/:id: any subset of the fields, plus the vehicle and job. */
export const ticketEditSchema = z.object({
  citationNumber: textField(40), plate: textField(12).transform((s) => (s ? s.toUpperCase().replace(/[^A-Z0-9]/g, '') || null : null)),
  plateState: textField(2).transform((s) => (s ? s.toUpperCase() : null)),
  issueDate: day.nullable(), issueTime: time.nullable(), violationCode: textField(20), violationText: textField(200), location: textField(200),
  fineCents: cents.nullable(), penaltyCents: cents.nullable(), amountDueCents: cents.nullable(), dueDate: day.nullable(), agency: textField(120),
  vehicle: textField(80), jobId: z.string().uuid().nullable(), note: textField(1000),
}).partial();
export type TicketEdit = z.infer<typeof ticketEditSchema>;

/** The details sent with an upload (the first part of the framed body, shared/photos.ts frameHeader). */
export const ticketUploadMetaSchema = z.object({
  clientId: z.string().uuid(),
  vehicle: z.string().trim().max(80).nullable().optional(),
  jobId: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
  parts: z.array(z.object({ name: z.string().regex(/^(image|thumb)-[0-3]$/), type: z.string().max(60), size: z.number().int().min(1) })).min(1).max(8),
});
export type TicketUploadMeta = z.infer<typeof ticketUploadMetaSchema>;

/** Ticket photos made in the browser: the longest side 2000 px (sharp enough to read), a 400 px thumbnail. */
export const TICKET_IMAGE_SIZES = { full: 2000, thumb: 400 } as const;
export const TICKET_UPLOAD_BUDGET = 3_900_000;
export const TICKET_MAX_IMAGES = 4;

export const parkingSettingsSchema = z.object({
  /** Null: off (every ticket needs Ben's yes). */
  autoPayLimitCents: z.number().int().min(100).max(100_000).nullable(),
  vehicles: z.array(z.string().trim().min(1).max(80)).max(30),
});
export type ParkingSettingsInput = z.infer<typeof parkingSettingsSchema>;

// ---------- views ----------

export interface TicketImageView { id: string; url: string; thumbUrl: string; width: number | null; height: number | null }
export interface TicketEventView { at: string; by: string | null; kind: string; text: string }

export interface ParkingTicketView extends TicketFieldsView {
  id: string;
  status: ParkingStatus; statusLabel: string;
  payAmountCents: number | null;
  confidence: Partial<Record<TicketField, number>>;
  flags: Partial<Record<TicketField, FieldFlag>>;
  reviewReasons: string[];
  readStatus: 'pending' | 'reading' | 'read' | 'needs_reading';
  readError: string | null;
  isPpa: boolean;
  dueState: 'overdue' | 'due_soon' | null;
  vehicle: string | null;
  job: { id: string; name: string } | null;
  takenBy: { id: string | null; name: string | null };
  createdAt: string;
  note: string | null;
  duplicateOf: { id: string; citationNumber: string | null; status: ParkingStatus } | null;
  approval: { amountCents: number | null; by: string | null; at: string | null; auto: boolean } | null;
  claim: { by: string; until: string } | null;
  payment: { confirmationNumber: string | null; amountCents: number | null; paidAt: string | null; receiptText: string | null; receiptUrl: string | null; receiptFileUrl: string | null; by: string | null } | null;
  ppaAmountCents: number | null;
  failureReason: string | null;
  images: TicketImageView[];
  events: TicketEventView[];
  can: { edit: boolean; confirm: boolean; approve: boolean; void: boolean; retry: boolean; markPaid: boolean; read: boolean };
}

export interface ParkingTotals {
  byMonth: Array<{ month: string; count: number; cents: number }>;
  byPerson: Array<{ name: string; count: number; cents: number }>;
  byVehicle: Array<{ vehicle: string; count: number; cents: number }>;
}

export interface ParkingListView {
  tickets: ParkingTicketView[];
  manage: boolean;
  isAdmin: boolean;
  totals: ParkingTotals | null;
}

export interface ParkingSettingsView {
  autoPayLimitCents: number | null;
  vehicles: string[];
  claimMinutes: number;
  canEditLimit: boolean;
  canEditVehicles: boolean;
  /** The person's last vehicle (from their last ticket). */
  lastVehicle: string | null;
  claudeReady: boolean;
}

export const dollars = (c: number | null | undefined) => (c == null ? '' : `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** "overdue" past the due date, "due_soon" within DUE_SOON_DAYS, for tickets still to pay. today = yyyy-mm-dd. */
export function dueStateFor(status: ParkingStatus, dueDate: string | null, today: string): 'overdue' | 'due_soon' | null {
  if (!dueDate || !OPEN_STATUSES.includes(status)) return null;
  if (dueDate < today) return 'overdue';
  const soon = new Date(`${today}T12:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + DUE_SOON_DAYS);
  return dueDate <= soon.toISOString().slice(0, 10) ? 'due_soon' : null;
}
