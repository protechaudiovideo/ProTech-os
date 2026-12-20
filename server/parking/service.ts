// Parking tickets (docs/features/parking-tickets.md, PKT-xxx): capture, reading, review, Ben's decision, Penny's
// claim and report, and the views. Every function checks rights itself or is called only after the route did.
//
//   new ──read──▶ needs review ──(fixed / "Looks right")──▶ waiting for Ben ──Approve──▶ ready to pay ──claim──▶
//   sent to Penny ──report paid──▶ paid          (or failed → Try again, disputed, not paying)
//   A clean read (sure of every field, a PPA ticket, no duplicate) under the auto-pay limit skips Ben (off by default).
//
// ProTech OS never pays a ticket and never stores card data: Penny pays on the PPA site and reports back.
import { and, asc, desc, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import {
  files, parkingSettings, parkingTicketEvents, parkingTicketImages, parkingTickets, projects, type ParkingTicket,
} from '@shared/schema';
import { atLeast } from '@shared/modules';
import {
  dueStateFor, dollars, EDITABLE_STATUSES, isPpa, MONEY_FIELDS, OPEN_STATUSES, PARKING_MODULE, PARKING_STATUS_LABELS, PAYMENT_FIELDS,
  payAmountCents, REMIND_DAYS, REQUIRED_FIELDS, TICKET_FIELD_LABELS, TICKET_FIELDS,
  type FieldFlag, type ParkingSettingsView, type ParkingStatus, type ParkingTicketView, type ParkingTotals, type TicketEdit, type TicketField,
} from '@shared/parking-tickets';
import { easternDate } from '@shared/today';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { hasScope } from '../access/middleware';
import { usersWithAccess } from '../access/recipients';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { getStorage, saveFile } from '../platform/files';
import { notify } from '../platform/notifications';
import { removeFiles, imageSize } from '../photos/api';
import { anthropicEnabled } from '../proposals/anthropic-policy';
import { draftModel, resolveKey } from '../proposals/consultations/settings';
import { fakeReader, fakeReaderEnabled, readTicketImages, ReadError, sdkReader, type ReaderClaude, type ReadResult } from './reader';

// ---------- who may do what ----------

const level = (p: Principal) => p.access[PARKING_MODULE] ?? 'none';
/** Take tickets and see your own (Technicians and Project Managers by default). */
export const canCapture = (p: Principal) => atLeast(level(p), 'edit') && hasScope(p, PARKING_MODULE, 'edit');
/** Every ticket, its amount, totals, CSV (admins, and roles or people given Parking tickets "manage"). */
export const canManage = (p: Principal) => atLeast(level(p), 'manage') && hasScope(p, PARKING_MODULE, 'view');
/** Ben's decisions and the auto-pay limit: an admin, signed in (never a bot token). */
export const isSessionAdmin = (p: Principal) => p.isAdmin && p.via === 'session';
export const canSeeTicket = (p: Principal, t: Pick<ParkingTicket, 'takenById'>) =>
  canManage(p) || (atLeast(level(p), 'view') && hasScope(p, PARKING_MODULE, 'view') && !!t.takenById && t.takenById === p.userId);

export interface Actor { id: string | null; name: string; kind: 'person' | 'bot' | 'system' }
export const actorOf = (p: Principal): Actor => ({ id: p.userId, name: p.via === 'token' ? `${p.tokenName ?? p.name} (bot)` : p.name, kind: p.via === 'token' ? 'bot' : 'person' });
const SYSTEM: Actor = { id: null, name: 'ProTech OS', kind: 'system' };

// ---------- settings ----------

export async function getSettings(db: Db) {
  const [row] = await db.select().from(parkingSettings).where(eq(parkingSettings.key, 'default'));
  return { autoPayLimitCents: row?.autoPayLimitCents ?? null, vehicles: row?.vehicles ?? [], claimMinutes: row?.claimMinutes ?? 60 };
}

export async function saveSettings(db: Db, patch: { autoPayLimitCents?: number | null; vehicles?: string[] }, by: Actor) {
  const cur = await getSettings(db);
  const values = {
    autoPayLimitCents: patch.autoPayLimitCents !== undefined ? patch.autoPayLimitCents : cur.autoPayLimitCents,
    vehicles: patch.vehicles !== undefined ? [...new Set(patch.vehicles.map((v) => v.trim()).filter(Boolean))] : cur.vehicles,
    updatedById: by.id, updatedAt: new Date(),
  };
  await db.insert(parkingSettings).values({ key: 'default', ...values }).onConflictDoUpdate({ target: parkingSettings.key, set: values });
  return getSettings(db);
}

export async function settingsView(db: Db, p: Principal): Promise<ParkingSettingsView> {
  const s = await getSettings(db);
  const [last] = await db.select({ vehicle: parkingTickets.vehicle }).from(parkingTickets)
    .where(and(eq(parkingTickets.takenById, p.userId), sql`${parkingTickets.vehicle} is not null`)).orderBy(desc(parkingTickets.createdAt)).limit(1);
  return {
    autoPayLimitCents: canManage(p) ? s.autoPayLimitCents : null, vehicles: s.vehicles, claimMinutes: s.claimMinutes,
    canEditLimit: isSessionAdmin(p), canEditVehicles: canManage(p) && p.via === 'session', lastVehicle: last?.vehicle ?? null,
    claudeReady: fakeReaderEnabled() || !!(await resolveKey(db, 'claude')),
  };
}

// ---------- events and loading ----------

export async function addEvent(db: Db, ticketId: string, kind: string, by: Actor | string | null, text: string) {
  await db.insert(parkingTicketEvents).values({ ticketId, kind, byName: typeof by === 'string' ? by : by?.name ?? null, text: text.slice(0, 2000) });
}

export async function getTicket(db: Db, id: string): Promise<ParkingTicket> {
  const [t] = await db.select().from(parkingTickets).where(eq(parkingTickets.id, id));
  if (!t) throw notFound('That parking ticket was not found.');
  return t;
}

/** A ticket this person may see (404 otherwise, so ids cannot be probed). */
export async function loadVisible(db: Db, p: Principal, id: string) {
  const t = await getTicket(db, id);
  if (!canSeeTicket(p, t)) throw notFound('That parking ticket was not found.');
  return t;
}

const label = (t: Pick<ParkingTicket, 'citationNumber'>) => (t.citationNumber ? `#${t.citationNumber}` : '(no number yet)');
const ppaReady = (t: Pick<ParkingTicket, 'agency'>) => isPpa(t.agency);

// ---------- capture ----------

export interface CapturedImage { full: { data: Buffer; contentType: string }; thumb: { data: Buffer; contentType: string } | null }

/** Stores a new ticket with its photos (status new, reading pending). Idempotent per the browser's clientId. */
export async function createTicket(db: Db, p: Principal, input: { clientId: string; vehicle?: string | null; jobId?: string | null; note?: string | null; images: CapturedImage[] }) {
  if (!canCapture(p)) throw forbidden('You cannot add parking tickets.');
  const [existing] = await db.select().from(parkingTickets).where(eq(parkingTickets.clientId, input.clientId));
  if (existing) {
    if (existing.takenById !== p.userId) throw conflict('That upload belongs to someone else.', 'not_yours');
    return { ticket: existing, created: false };
  }
  if (!input.images.length) throw badRequest('Take a photo of the ticket.', 'empty');
  if (input.jobId) {
    const [job] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, input.jobId));
    if (!job) throw notFound('That job was not found.');
  }
  const [row] = await db.insert(parkingTickets).values({
    clientId: input.clientId, status: 'new', readStatus: 'pending', vehicle: input.vehicle?.trim() || null, jobId: input.jobId ?? null,
    note: input.note?.trim() || null, takenById: p.userId, takenByName: p.via === 'token' ? `${p.tokenName ?? p.name} (bot)` : p.name,
  }).onConflictDoNothing({ target: parkingTickets.clientId }).returning();
  if (!row) {
    const [again] = await db.select().from(parkingTickets).where(eq(parkingTickets.clientId, input.clientId));
    return { ticket: again!, created: false };
  }
  const stored: string[] = [];
  try {
    for (const [i, img] of input.images.entries()) {
      const full = await saveFile(db, { module: PARKING_MODULE, filename: `${row.id}-${i + 1}.jpg`, contentType: img.full.contentType, data: img.full.data, entity: 'parking_ticket', entityId: row.id, uploadedById: p.userId });
      stored.push(full.id);
      const thumb = img.thumb ? await saveFile(db, { module: PARKING_MODULE, filename: `${row.id}-${i + 1}-thumb.jpg`, contentType: img.thumb.contentType, data: img.thumb.data, entity: 'parking_ticket', entityId: row.id, uploadedById: p.userId }) : null;
      if (thumb) stored.push(thumb.id);
      const size = imageSize(img.full.data);
      await db.insert(parkingTicketImages).values({ ticketId: row.id, position: i, fileId: full.id, thumbFileId: thumb?.id ?? null, width: size?.width ?? null, height: size?.height ?? null });
    }
  } catch (err) {
    await db.delete(parkingTickets).where(eq(parkingTickets.id, row.id));
    await removeFiles(db, stored).catch(() => undefined);
    throw err;
  }
  await addEvent(db, row.id, 'captured', actorOf(p), `Photographed by ${row.takenByName}${row.vehicle ? ` (${row.vehicle})` : ''}: ${input.images.length} photo${input.images.length === 1 ? '' : 's'}.`);
  return { ticket: row, created: true };
}

// ---------- reading ----------

let readerOverride: ReaderClaude | null = null;
/** Tests: a fake Claude for reading (null restores the real one). */
export function setParkingReader(r: ReaderClaude | null) {
  readerOverride = r;
}

const READ_STALE_MS = 3 * 60_000;
const readerEnabled = () => fakeReaderEnabled() || anthropicEnabled();

/**
 * Reads the ticket's photos with Claude (once at a time per ticket) and fills the fields a person has not typed.
 * Without a key, or when reading fails, the ticket is saved as "needs reading" and a person types the fields.
 * Never throws for a reading problem; returns the updated ticket.
 */
export async function readTicket(db: Db, id: string, opts: { again?: boolean } = {}): Promise<ParkingTicket> {
  // A stale client must not reset a previously reviewed ticket with an unavailable reader.
  if (opts.again && !readerEnabled()) throw badRequest('Automatic reading is off. Enter ticket details by hand.', 'reader_disabled');
  const now = new Date();
  const readable = opts.again
    ? inArray(parkingTickets.readStatus, ['pending', 'needs_reading', 'read'])
    : inArray(parkingTickets.readStatus, ['pending']);
  const [t] = await db.update(parkingTickets)
    .set({ readStatus: 'reading', readStartedAt: now, readAttempts: sql`${parkingTickets.readAttempts} + 1`, updatedAt: now })
    .where(and(eq(parkingTickets.id, id), inArray(parkingTickets.status, ['new', 'needs_review']),
      or(readable, and(eq(parkingTickets.readStatus, 'reading'), lt(parkingTickets.readStartedAt, new Date(now.getTime() - READ_STALE_MS))))))
    .returning();
  if (!t) return getTicket(db, id);

  const key = fakeReaderEnabled() && !readerOverride ? 'fake' : await resolveKey(db, 'claude');
  if (!key) {
    return finishUnread(db, t, 'Automatic reading is off. Enter the details from the ticket.');
  }
  const reader = readerOverride ?? (fakeReaderEnabled() ? fakeReader() : sdkReader(key));
  try {
    const imgs = await db.select({ key: files.storageKey, type: files.contentType }).from(parkingTicketImages)
      .innerJoin(files, eq(files.id, parkingTicketImages.fileId)).where(eq(parkingTicketImages.ticketId, t.id)).orderBy(asc(parkingTicketImages.position));
    const images = [];
    for (const i of imgs) {
      const data = await getStorage().get(i.key);
      if (data) images.push({ data, contentType: i.type });
    }
    if (!images.length) return finishUnread(db, t, 'The ticket photo is missing from storage. Type in what the ticket says.');
    const result = await readTicketImages(reader, images, { model: draftModel() });
    return finishRead(db, t, result);
  } catch (err) {
    const reason = err instanceof ReadError ? err.message : `Reading failed: ${err instanceof Error ? err.message.slice(0, 200) : 'unknown error'}`;
    return finishUnread(db, t, `${reason}`);
  }
}

async function finishUnread(db: Db, t: ParkingTicket, reason: string) {
  const [row] = await db.update(parkingTickets).set({ readStatus: 'needs_reading', readError: reason.slice(0, 500), updatedAt: new Date() })
    .where(eq(parkingTickets.id, t.id)).returning();
  await addEvent(db, t.id, 'read', SYSTEM, `Not read: ${reason}`);
  return route(db, row!);
}

async function finishRead(db: Db, t: ParkingTicket, r: ReadResult & { model: string; usage: Record<string, number> }) {
  const set: Record<string, unknown> = {};
  const confidence: Record<string, number> = { ...t.confidence };
  const flags: Record<string, string> = { ...t.flags };
  for (const f of TICKET_FIELDS) {
    if (flags[f] === 'edited') continue; // a person typed it: keep theirs
    set[f] = r.fields[f];
    confidence[f] = r.confidence[f] ?? 0;
    if (r.flags[f]) flags[f] = r.flags[f]!;
    else delete flags[f];
  }
  const [row] = await db.update(parkingTickets).set({
    ...set, confidence, flags, readStatus: 'read', readError: null, readAt: new Date(), readModel: r.model,
    readRaw: { ...r.raw } as Record<string, unknown>, readUsage: r.usage, updatedAt: new Date(),
  }).where(eq(parkingTickets.id, t.id)).returning();
  const toCheck = Object.entries(flags).filter(([, v]) => v === 'unreadable' || v === 'low_confidence').length;
  await addEvent(db, t.id, 'read', SYSTEM, `Read by Claude${toCheck ? `: ${toCheck} field${toCheck === 1 ? '' : 's'} to check` : ''}.${r.notes ? ` Note: ${r.notes}` : ''}`);
  return route(db, row!);
}

// ---------- review and the approval rule ----------

/** Fields whose doubt blocks payment until a person checks them (the rest are only flagged on the page). */
const BLOCKING: readonly TicketField[] = ['citationNumber', 'plate', 'plateState', 'fineCents', 'penaltyCents', 'amountDueCents', 'dueDate', 'agency'];
const norm = (s: string | null) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Another ticket with the same number (and the same plate, when both have one), not voided. */
export async function findDuplicate(db: Db, t: ParkingTicket): Promise<ParkingTicket | null> {
  const n = norm(t.citationNumber);
  if (!n) return null;
  const rows = await db.select().from(parkingTickets).where(and(ne(parkingTickets.id, t.id), ne(parkingTickets.status, 'void'),
    sql`upper(regexp_replace(coalesce(${parkingTickets.citationNumber}, ''), '[^A-Za-z0-9]', '', 'g')) = ${n}`)).orderBy(asc(parkingTickets.createdAt));
  return rows.find((o) => !o.plate || !t.plate || norm(o.plate) === norm(t.plate)) ?? null;
}

/** Why this ticket waits for a person, in plain sentences (empty: it can go to Ben, or be paid automatically). */
export function reviewReasons(t: ParkingTicket, dup: ParkingTicket | null): string[] {
  const out: string[] = [];
  const reviewed = !!t.reviewedAt;
  if (t.readStatus === 'needs_reading' && !reviewed) out.push(`${t.readError ?? 'The ticket was not read.'} Then press “Looks right”.`);
  if (t.readStatus === 'read' && (t.readRaw as { is_parking_ticket?: boolean } | null)?.is_parking_ticket === false && !reviewed) out.push('Claude says this photo may not be a parking ticket.');
  const missing = REQUIRED_FIELDS.filter((f) => !t[f]).map((f) => TICKET_FIELD_LABELS[f]);
  if (payAmountCents(t) == null) missing.push('the amount');
  if (missing.length) out.push(`Missing: ${missing.join(', ')}.`);
  // Missing required fields and amounts are said above; the rest Claude was unsure of (or could not read) is listed.
  const unsure = BLOCKING.filter((f) => t.flags[f] === 'low_confidence' || (t.flags[f] === 'unreadable' && !REQUIRED_FIELDS.includes(f) && !MONEY_FIELDS.includes(f)));
  if (unsure.length) out.push(`Check: ${unsure.map((f) => TICKET_FIELD_LABELS[f]).join(', ')} (Claude was not sure).`);
  if (!isPpa(t.agency) && !(t.flags.agency === 'unreadable' && !reviewed)) {
    out.push(t.agency
      ? `Issued by ${t.agency}, not the Philadelphia Parking Authority: Penny only pays PPA tickets. Pay it yourself and mark it paid, or choose Not paying.`
      : 'No issuing agency: Penny only pays Philadelphia Parking Authority tickets. Fill it in, or pay it yourself and mark it paid.');
  }
  if (dup) {
    out.push(dup.status === 'paid'
      ? `Already paid: the same ticket was photographed before (${label(dup)}). Choose Not paying for this one.`
      : `Possible duplicate of ticket ${label(dup)} (${PARKING_STATUS_LABELS[dup.status as ParkingStatus] ?? dup.status}). Choose Not paying for one of them.`);
  }
  return out;
}

/** Eligible for "pay automatically up to $X": a clean read nobody had to fix or accept. */
export function autoPayEligible(t: ParkingTicket): boolean {
  return t.readStatus === 'read' && !t.personEdited && !t.reviewedAt && isPpa(t.agency)
    && !Object.values(t.flags).some((f) => f === 'low_confidence' || f === 'unreadable' || f === 'confirmed' || f === 'edited');
}

let onReady: (db: Db, t: ParkingTicket) => Promise<void> = async () => undefined;
let onApprovalNeeded: (db: Db, t: ParkingTicket) => Promise<void> = async () => undefined;
let onApprovalGone: (db: Db, t: ParkingTicket, why: string) => Promise<void> = async () => undefined;
/** The GrokBot push (server/parking/grokbot.ts) and the inbox (server/parking/inbox.ts) plug in here. */
export function setParkingHooks(h: { onReady?: typeof onReady; onApprovalNeeded?: typeof onApprovalNeeded; onApprovalGone?: typeof onApprovalGone }) {
  if (h.onReady) onReady = h.onReady;
  if (h.onApprovalNeeded) onApprovalNeeded = h.onApprovalNeeded;
  if (h.onApprovalGone) onApprovalGone = h.onApprovalGone;
}

/**
 * Decides where a new or reviewed ticket goes: back to a person (needs review), to Ben (waiting for Ben, an inbox
 * item), or straight to Penny when the auto-pay limit is on and the read was clean and within it.
 */
export async function route(db: Db, t: ParkingTicket): Promise<ParkingTicket> {
  if (!['new', 'needs_review'].includes(t.status)) return t;
  if (t.readStatus === 'pending' || t.readStatus === 'reading') return t;
  const dup = await findDuplicate(db, t);
  const reasons = reviewReasons(t, dup);
  if (reasons.length) {
    const changed = t.status !== 'needs_review' || reasons.join('|') !== t.reviewReasons.join('|');
    const [row] = await db.update(parkingTickets).set({ status: 'needs_review', reviewReasons: reasons, duplicateOfId: dup?.id ?? null, updatedAt: new Date() })
      .where(eq(parkingTickets.id, t.id)).returning();
    if (changed) await addEvent(db, t.id, 'review', SYSTEM, `Needs review: ${reasons.join(' ')}`);
    return row!;
  }
  const settings = await getSettings(db);
  const amount = payAmountCents(t)!;
  if (settings.autoPayLimitCents != null && amount <= settings.autoPayLimitCents && autoPayEligible(t)) {
    const [row] = await db.update(parkingTickets).set({
      status: 'ready_to_pay', reviewReasons: [], duplicateOfId: null, approvedAmountCents: amount, approvedAuto: true, approvedAt: new Date(),
      approvedById: null, approvedByName: 'Auto-pay limit', readyAt: new Date(), updatedAt: new Date(),
    }).where(and(eq(parkingTickets.id, t.id), inArray(parkingTickets.status, ['new', 'needs_review']))).returning();
    if (!row) return getTicket(db, t.id);
    await addEvent(db, t.id, 'auto_approved', SYSTEM, `Ready to pay without asking Ben: ${dollars(amount)} is within the auto-pay limit of ${dollars(settings.autoPayLimitCents)}.`);
    await notify(db, {
      userIds: await usersWithAccess(db, PARKING_MODULE, 'manage'), module: PARKING_MODULE, kind: 'parking_auto_approved',
      title: `Parking ticket ${label(row)} (${dollars(amount)}) goes to Penny automatically`, body: `Within your auto-pay limit of ${dollars(settings.autoPayLimitCents)}.`,
      url: `/parking-tickets/${row.id}`, dedupeKey: `parking:auto:${row.id}:${row.readyAt!.getTime()}`,
    });
    await onReady(db, row);
    return row;
  }
  const [row] = await db.update(parkingTickets).set({ status: 'awaiting_approval', reviewReasons: [], duplicateOfId: null, approvalRequestedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(parkingTickets.id, t.id), inArray(parkingTickets.status, ['new', 'needs_review']))).returning();
  if (!row) return getTicket(db, t.id);
  await addEvent(db, t.id, 'approval', SYSTEM, `Waiting for Ben: pay ${dollars(amount)}?`);
  await onApprovalNeeded(db, row);
  return row;
}

// ---------- people's changes ----------

export function canEditTicket(p: Principal, t: ParkingTicket) {
  if (!EDITABLE_STATUSES.includes(t.status as ParkingStatus)) return false;
  if (canManage(p) && p.via === 'session') return true;
  return canCapture(p) && t.takenById === p.userId && p.via === 'session';
}

/** Back to review: the approval is undone (its inbox item no longer needed), Penny's claim dropped. */
async function resetApproval(db: Db, t: ParkingTicket, why: string, by: Actor) {
  const [row] = await db.update(parkingTickets).set({
    status: 'needs_review', approvedAmountCents: null, approvedById: null, approvedByName: null, approvedAt: null, approvedAuto: false,
    readyAt: null, claimedBy: null, claimedByName: null, claimedAt: null, claimExpiresAt: null, updatedAt: new Date(),
  }).where(eq(parkingTickets.id, t.id)).returning();
  await addEvent(db, t.id, 'review', by, why);
  await onApprovalGone(db, t, why);
  return row!;
}

export async function editTicket(db: Db, p: Principal, id: string, patch: TicketEdit): Promise<ParkingTicket> {
  let t = await loadVisible(db, p, id);
  if (!canEditTicket(p, t)) throw t.status === 'sent_to_penny' ? conflict('Penny is paying this ticket right now. Try again in a little while.', 'claimed') : forbidden('This ticket can no longer be changed.');
  if (patch.jobId) {
    const [job] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, patch.jobId));
    if (!job) throw notFound('That job was not found.');
  }
  const set: Record<string, unknown> = {};
  const flags: Record<string, string> = { ...t.flags };
  const confidence: Record<string, number> = { ...t.confidence };
  const changed: TicketField[] = [];
  for (const f of TICKET_FIELDS) {
    if (!(f in patch)) continue;
    const v = (patch as Record<string, unknown>)[f] ?? null;
    if (v === t[f]) {
      // Re-entering the same value is a person checking it.
      if (flags[f] === 'low_confidence' || flags[f] === 'unreadable') { flags[f] = 'confirmed'; set.flags = flags; }
      continue;
    }
    set[f] = v;
    flags[f] = 'edited';
    confidence[f] = 1;
    changed.push(f);
  }
  for (const k of ['vehicle', 'jobId', 'note'] as const) if (k in patch && patch[k] !== t[k]) set[k] = patch[k] ?? null;
  if (!Object.keys(set).length) return t;
  const paymentChanged = changed.some((f) => PAYMENT_FIELDS.includes(f));
  const [row] = await db.update(parkingTickets).set({
    ...set, ...(changed.length ? { flags, confidence } : {}), ...(paymentChanged ? { personEdited: true } : {}), updatedById: p.userId, updatedAt: new Date(),
  }).where(eq(parkingTickets.id, t.id)).returning();
  t = row!;
  if (changed.length) {
    await addEvent(db, t.id, 'edited', actorOf(p), `Changed ${changed.map((f) => `${TICKET_FIELD_LABELS[f]}${MONEY_FIELDS.includes(f) ? ` to ${dollars(t[f] as number | null) || 'empty'}` : ` to ${t[f] ?? 'empty'}`}`).join(', ')}.`);
  }
  if (paymentChanged && ['awaiting_approval', 'ready_to_pay', 'failed'].includes(t.status)) {
    t = await resetApproval(db, t, 'Changed after it was sent to Ben: it is checked again.', actorOf(p));
  }
  if (changed.length) t = await route(db, t);
  return t;
}

/** "Looks right": the person accepts the fields Claude was unsure of, as they are now. */
export async function confirmTicket(db: Db, p: Principal, id: string): Promise<ParkingTicket> {
  const t = await loadVisible(db, p, id);
  if (!canEditTicket(p, t) || t.status !== 'needs_review') throw conflict('Only a ticket that needs review can be confirmed.', 'not_in_review');
  const flags = Object.fromEntries(Object.entries(t.flags).map(([k, v]) => [k, v === 'low_confidence' || v === 'unreadable' ? 'confirmed' : v]));
  const [row] = await db.update(parkingTickets).set({ flags, reviewedAt: new Date(), reviewedByName: p.name, readStatus: t.readStatus === 'pending' ? 'needs_reading' : t.readStatus, updatedAt: new Date() })
    .where(eq(parkingTickets.id, t.id)).returning();
  await addEvent(db, t.id, 'review', actorOf(p), `${p.name} checked it: looks right.`);
  return route(db, row!);
}

/** Ben's answer (signed-in admin): pay it, dispute it, or don't pay it. */
export async function decideTicket(db: Db, id: string, decision: 'approve' | 'dispute' | 'void', by: Actor, note?: string | null): Promise<ParkingTicket> {
  const t = await getTicket(db, id);
  if (t.status !== 'awaiting_approval' && !(decision !== 'approve' && ['needs_review', 'ready_to_pay', 'failed', 'new'].includes(t.status))) {
    throw conflict(`This ticket is "${PARKING_STATUS_LABELS[t.status as ParkingStatus] ?? t.status}" now; nothing to decide.`, 'not_waiting');
  }
  if (decision === 'approve') {
    const amount = t.ppaAmountCents ?? payAmountCents(t);
    if (amount == null) throw badRequest('The ticket has no amount yet.');
    if (!ppaReady(t)) throw badRequest('Penny only pays Philadelphia Parking Authority tickets. Pay this one yourself and mark it paid.');
    const now = new Date();
    const [row] = await db.update(parkingTickets).set({
      status: 'ready_to_pay', approvedAmountCents: amount, approvedById: by.id, approvedByName: by.name, approvedAt: now, approvedAuto: false, readyAt: now,
      decisionNote: note ?? null, updatedAt: now,
    }).where(and(eq(parkingTickets.id, id), eq(parkingTickets.status, 'awaiting_approval'))).returning();
    if (!row) throw conflict('Someone else answered this ticket first.', 'not_waiting');
    await addEvent(db, id, 'approved', by, `Approved by ${by.name}: pay ${dollars(amount)}.${note ? ` ${note}` : ''}`);
    await onReady(db, row);
    return row;
  }
  const status: ParkingStatus = decision === 'dispute' ? 'disputed' : 'void';
  const [row] = await db.update(parkingTickets).set({
    status, decisionNote: note ?? null, claimedBy: null, claimedByName: null, claimedAt: null, claimExpiresAt: null, updatedAt: new Date(),
  }).where(and(eq(parkingTickets.id, id), eq(parkingTickets.status, t.status))).returning();
  if (!row) throw conflict('The ticket changed meanwhile. Open it again.', 'changed');
  await addEvent(db, id, decision === 'dispute' ? 'disputed' : 'void', by, `${decision === 'dispute' ? 'Disputed' : 'Not paying'} (${by.name}).${note ? ` ${note}` : ''}`);
  // The open inbox item is settled by the caller: the inbox itself, or the ticket page's route.
  if (status === 'void') await rerouteDuplicatesOf(db, id);
  return row;
}

/** A ticket that waited as a possible duplicate of this (now dropped) one can go on. */
async function rerouteDuplicatesOf(db: Db, id: string) {
  const others = await db.select().from(parkingTickets).where(and(eq(parkingTickets.duplicateOfId, id), eq(parkingTickets.status, 'needs_review')));
  for (const o of others) await route(db, o);
}

/** A person takes a ticket back before it is approved (wrong photo, a duplicate), or a manager drops one. */
export async function voidTicket(db: Db, p: Principal, id: string, note?: string | null) {
  const t = await loadVisible(db, p, id);
  const mine = t.takenById === p.userId && canCapture(p) && ['new', 'needs_review', 'awaiting_approval'].includes(t.status);
  const manager = canManage(p) && p.via === 'session' && ['new', 'needs_review', 'awaiting_approval', 'ready_to_pay', 'failed', 'disputed'].includes(t.status);
  if (!mine && !manager) throw forbidden(t.status === 'sent_to_penny' ? 'Penny is paying this ticket right now.' : 'You cannot drop this ticket.');
  const [row] = await db.update(parkingTickets).set({ status: 'void', decisionNote: note ?? null, readyAt: null, updatedAt: new Date(), updatedById: p.userId })
    .where(and(eq(parkingTickets.id, id), eq(parkingTickets.status, t.status))).returning();
  if (!row) throw conflict('The ticket changed meanwhile. Open it again.', 'changed');
  await addEvent(db, id, 'void', actorOf(p), `Not paying (${p.name}).${note ? ` ${note}` : ''}`);
  if (t.status === 'awaiting_approval') await onApprovalGone(db, row, 'Not paying');
  await rerouteDuplicatesOf(db, id);
  return row;
}

/** After Penny could not pay: send it to her again (a new push). */
export async function retryTicket(db: Db, p: Principal, id: string) {
  const t = await loadVisible(db, p, id);
  if (!canManage(p) || p.via !== 'session') throw forbidden('Only people who manage parking tickets can send it again.');
  if (t.status !== 'failed') throw conflict('Only a ticket Penny could not pay can be sent again.', 'not_failed');
  const [row] = await db.update(parkingTickets).set({ status: 'ready_to_pay', readyAt: new Date(), failureReason: null, updatedAt: new Date() })
    .where(and(eq(parkingTickets.id, id), eq(parkingTickets.status, 'failed'))).returning();
  await addEvent(db, id, 'retry', actorOf(p), `Sent to Penny again by ${p.name}.`);
  await onReady(db, row!);
  return row!;
}

/** Paid outside Penny (a non-PPA ticket, paid at the window): recorded by a manager. */
export async function markPaidByHand(db: Db, p: Principal, id: string, input: { confirmationNumber: string | null; amountCents: number; paidAt: Date | null; note: string | null }) {
  const t = await loadVisible(db, p, id);
  if (!canManage(p) || p.via !== 'session') throw forbidden('Only people who manage parking tickets can mark one paid.');
  if (!['new', 'needs_review', 'awaiting_approval', 'ready_to_pay', 'failed', 'disputed'].includes(t.status)) throw conflict('This ticket cannot be marked paid now.', 'not_open');
  const [row] = await db.update(parkingTickets).set({
    status: 'paid', confirmationNumber: input.confirmationNumber, paidAmountCents: input.amountCents, paidAt: input.paidAt ?? new Date(), paidByName: p.name,
    receiptText: input.note, readyAt: null, updatedAt: new Date(),
  }).where(and(eq(parkingTickets.id, id), eq(parkingTickets.status, t.status))).returning();
  if (!row) throw conflict('The ticket changed meanwhile. Open it again.', 'changed');
  await addEvent(db, id, 'paid', actorOf(p), `Marked paid by ${p.name}: ${dollars(input.amountCents)}${input.confirmationNumber ? `, confirmation ${input.confirmationNumber}` : ''}.`);
  if (t.status === 'awaiting_approval') await onApprovalGone(db, row, 'Paid by hand');
  await tellPaid(db, row);
  return row;
}

// ---------- Penny ----------

export interface Claimant { key: string; name: string }
export const claimantOf = (p: Principal): Claimant => ({ key: p.tokenId ? `token:${p.tokenId}` : `user:${p.userId}`, name: p.tokenName ?? p.name });

const claimable = (claimant: Claimant, now: Date) => or(
  eq(parkingTickets.status, 'ready_to_pay'),
  and(eq(parkingTickets.status, 'sent_to_penny'), or(lt(parkingTickets.claimExpiresAt, now), eq(parkingTickets.claimedBy, claimant.key))),
);

/** Approved tickets nobody is paying (plus this caller's own claims and claims that ran out). */
export async function readyTickets(db: Db, claimant: Claimant) {
  return db.select().from(parkingTickets).where(claimable(claimant, new Date()))
    .orderBy(sql`${parkingTickets.dueDate} asc nulls last`, asc(parkingTickets.createdAt)).limit(50);
}

/** An atomic lock (about an hour) so two bots never pay the same ticket. */
export async function claimTicket(db: Db, id: string, claimant: Claimant) {
  const s = await getSettings(db);
  const now = new Date();
  const [row] = await db.update(parkingTickets).set({
    status: 'sent_to_penny', claimedBy: claimant.key, claimedByName: claimant.name, claimedAt: now, claimExpiresAt: new Date(now.getTime() + s.claimMinutes * 60_000), updatedAt: now,
  }).where(and(eq(parkingTickets.id, id), claimable(claimant, now))).returning();
  if (!row) {
    const t = await getTicket(db, id);
    if (t.status === 'sent_to_penny') throw conflict(`Already claimed by ${t.claimedByName ?? 'another bot'} until ${t.claimExpiresAt?.toISOString()}.`, 'already_claimed');
    throw conflict(`This ticket can't be paid now: it is "${PARKING_STATUS_LABELS[t.status as ParkingStatus] ?? t.status}". Only tickets that are ready to pay can be claimed.`, 'not_ready');
  }
  await addEvent(db, id, 'claimed', claimant.name, `Claimed by ${claimant.name} for ${s.claimMinutes} minutes.`);
  return row;
}

function requireClaim(t: ParkingTicket, claimant: Claimant) {
  if (t.status !== 'sent_to_penny' || t.claimedBy !== claimant.key) {
    throw conflict(t.status === 'sent_to_penny' ? 'Another bot holds this ticket.' : `Claim the ticket first (it is "${PARKING_STATUS_LABELS[t.status as ParkingStatus] ?? t.status}").`, 'not_claimed');
  }
}

export interface PaidReport {
  confirmationNumber: string; amountPaidCents: number; paidAt: Date;
  receiptText: string | null; receiptUrl: string | null; attachment: { data: Buffer; name: string; contentType: string } | null;
}

let fileReceipt: (db: Db, t: ParkingTicket, r: PaidReport, fileId: string | null) => Promise<string | null> = async () => null;
/** Files › Parking tickets (server/parking/receipts.ts) plugs in here. */
export function setReceiptFiler(fn: typeof fileReceipt) { fileReceipt = fn; }

export async function reportPaid(db: Db, id: string, claimant: Claimant, r: PaidReport) {
  const t = await getTicket(db, id);
  requireClaim(t, claimant);
  let fileId: string | null = null;
  if (r.attachment) {
    const f = await saveFile(db, { module: PARKING_MODULE, filename: r.attachment.name.replace(/[\\/\r\n]/g, '_') || 'receipt', contentType: r.attachment.contentType, data: r.attachment.data, entity: 'parking_ticket', entityId: id });
    fileId = f.id;
  }
  const [row] = await db.update(parkingTickets).set({
    status: 'paid', confirmationNumber: r.confirmationNumber, paidAmountCents: r.amountPaidCents, paidAt: r.paidAt, paidByName: claimant.name,
    receiptText: r.receiptText, receiptUrl: r.receiptUrl, receiptFileId: fileId, readyAt: null, claimExpiresAt: null, updatedAt: new Date(),
  }).where(and(eq(parkingTickets.id, id), eq(parkingTickets.status, 'sent_to_penny'), eq(parkingTickets.claimedBy, claimant.key))).returning();
  if (!row) throw conflict('The ticket changed meanwhile. Read it again with parking_tickets_ready.', 'changed');
  const differences: string[] = [];
  if (row.approvedAmountCents != null && r.amountPaidCents !== row.approvedAmountCents) {
    differences.push(`Paid ${dollars(r.amountPaidCents)}, approved ${dollars(row.approvedAmountCents)}.`);
  }
  await addEvent(db, id, 'paid', claimant.name, `Paid by ${claimant.name}: ${dollars(r.amountPaidCents)}, PPA confirmation ${r.confirmationNumber}.${differences.length ? ` ${differences.join(' ')}` : ''}`);
  let driveItemId: string | null = null;
  try {
    driveItemId = await fileReceipt(db, row, r, fileId);
  } catch (err) {
    console.error('Parking tickets: filing the receipt in Files failed', err instanceof Error ? err.message : err);
  }
  const [final] = driveItemId ? await db.update(parkingTickets).set({ receiptDriveItemId: driveItemId }).where(eq(parkingTickets.id, id)).returning() : [row];
  await tellPaid(db, final!, differences);
  return { ticket: final!, differences };
}

async function tellPaid(db: Db, t: ParkingTicket, differences: string[] = []) {
  const managers = await usersWithAccess(db, PARKING_MODULE, 'manage');
  const amount = dollars(t.paidAmountCents);
  await notify(db, {
    userIds: managers, module: PARKING_MODULE, kind: 'parking_paid', title: `Parking ticket ${label(t)} paid (${amount})`,
    body: [t.confirmationNumber ? `Confirmation ${t.confirmationNumber}.` : '', ...differences].filter(Boolean).join(' ') || undefined,
    url: `/parking-tickets/${t.id}`, dedupeKey: `parking:paid:${t.id}`,
  });
  if (t.takenById && !managers.includes(t.takenById)) {
    await notify(db, {
      userIds: [t.takenById], module: PARKING_MODULE, kind: 'parking_paid', title: `Your parking ticket ${label(t)} is paid`,
      body: t.plate ? `Plate ${t.plate}. Nothing more to do.` : 'Nothing more to do.', url: `/parking-tickets/${t.id}`, dedupeKey: `parking:paid:${t.id}`,
    });
  }
}

export async function reportFailed(db: Db, id: string, claimant: Claimant, reason: string) {
  const t = await getTicket(db, id);
  requireClaim(t, claimant);
  const [row] = await db.update(parkingTickets).set({
    status: 'failed', failureReason: reason, claimedBy: null, claimedByName: null, claimedAt: null, claimExpiresAt: null, readyAt: null, updatedAt: new Date(),
  }).where(and(eq(parkingTickets.id, id), eq(parkingTickets.status, 'sent_to_penny'))).returning();
  await addEvent(db, id, 'failed', claimant.name, `${claimant.name} could not pay it: ${reason}`);
  await notify(db, {
    userIds: await usersWithAccess(db, PARKING_MODULE, 'manage'), module: PARKING_MODULE, kind: 'parking_failed',
    title: `Penny could not pay parking ticket ${label(row!)}`, body: reason.slice(0, 300), url: `/parking-tickets/${id}`, dedupeKey: `parking:failed:${id}:${Date.now()}`,
  });
  return row!;
}

/**
 * The PPA site shows another amount (a penalty was added). Within what Ben approved, or within the auto-pay limit
 * for a ticket that could have been paid automatically: Penny goes ahead. Otherwise it goes back to Ben and the
 * claim is released; Penny must not pay.
 */
export async function reportChanged(db: Db, id: string, claimant: Claimant, input: { ppaAmountCents: number; detail: string }) {
  const t = await getTicket(db, id);
  requireClaim(t, claimant);
  const s = await getSettings(db);
  const approved = t.approvedAmountCents ?? 0;
  const withinApproved = input.ppaAmountCents <= approved;
  const withinAuto = s.autoPayLimitCents != null && input.ppaAmountCents <= s.autoPayLimitCents && autoPayEligible(t);
  if (withinApproved || withinAuto) {
    const [row] = await db.update(parkingTickets).set({
      ppaAmountCents: input.ppaAmountCents, ppaNote: input.detail, updatedAt: new Date(),
      ...(withinApproved ? {} : { approvedAmountCents: input.ppaAmountCents, approvedAuto: true, approvedByName: 'Auto-pay limit', approvedAt: new Date() }),
    }).where(eq(parkingTickets.id, id)).returning();
    await addEvent(db, id, 'changed', claimant.name, `PPA shows ${dollars(input.ppaAmountCents)} (ticket: ${dollars(payAmountCents(t))}). ${withinApproved ? 'Within what Ben approved' : 'Within the auto-pay limit'}: Penny goes ahead. ${input.detail}`);
    return { ticket: row!, payNow: true, message: withinApproved ? 'Go ahead: it is within what Ben approved.' : 'Go ahead: it is within the auto-pay limit.' };
  }
  const [row] = await db.update(parkingTickets).set({
    status: 'awaiting_approval', ppaAmountCents: input.ppaAmountCents, ppaNote: input.detail, approvalRequestedAt: new Date(),
    approvedAmountCents: null, approvedById: null, approvedByName: null, approvedAt: null, approvedAuto: false, readyAt: null,
    claimedBy: null, claimedByName: null, claimedAt: null, claimExpiresAt: null, updatedAt: new Date(),
  }).where(and(eq(parkingTickets.id, id), eq(parkingTickets.status, 'sent_to_penny'))).returning();
  await addEvent(db, id, 'changed', claimant.name, `PPA shows ${dollars(input.ppaAmountCents)}, more than approved (${dollars(approved)}): back to Ben. ${input.detail}`);
  await onApprovalNeeded(db, row!);
  return { ticket: row!, payNow: false, message: "Don't pay it: the new amount went back to Ben." };
}

// ---------- the scheduled run ----------

/** Penny's claims that ran out go back to "ready to pay" (she, or another bot, can claim them again). */
export async function releaseStaleClaims(db: Db, now = new Date()) {
  const rows = await db.update(parkingTickets).set({ status: 'ready_to_pay', claimedBy: null, claimedByName: null, claimedAt: null, claimExpiresAt: null, updatedAt: now })
    .where(and(eq(parkingTickets.status, 'sent_to_penny'), lt(parkingTickets.claimExpiresAt, now))).returning();
  for (const r of rows) await addEvent(db, r.id, 'released', SYSTEM, 'Penny’s claim ran out without a report: ready to pay again.');
  return rows.length;
}

/** Reminders to Ben for unpaid tickets due within REMIND_DAYS days, and once more when overdue. */
export async function sendDueReminders(db: Db, now = new Date()) {
  const today = easternDate(now);
  const until = new Date(`${today}T12:00:00Z`);
  until.setUTCDate(until.getUTCDate() + REMIND_DAYS);
  const rows = await db.select().from(parkingTickets).where(and(inArray(parkingTickets.status, [...OPEN_STATUSES]), sql`${parkingTickets.dueDate} is not null`,
    sql`${parkingTickets.dueDate} <= ${until.toISOString().slice(0, 10)}`));
  const people = rows.length ? await usersWithAccess(db, PARKING_MODULE, 'manage') : [];
  let sent = 0;
  for (const t of rows) {
    const overdue = t.dueDate! < today;
    const n = await notify(db, {
      userIds: people, module: PARKING_MODULE, kind: 'parking_due',
      title: overdue ? `Parking ticket ${label(t)} is overdue (was due ${t.dueDate})` : `Parking ticket ${label(t)} is due ${t.dueDate === today ? 'today' : t.dueDate}`,
      body: `${dollars(payAmountCents(t))}${t.plate ? ` · plate ${t.plate}` : ''} · ${PARKING_STATUS_LABELS[t.status as ParkingStatus]}`,
      url: `/parking-tickets/${t.id}`, dedupeKey: `parking:due:${t.id}:${overdue ? 'overdue' : 'soon'}:${t.dueDate}`,
    });
    if (n) {
      sent++;
      await addEvent(db, t.id, 'reminder', SYSTEM, overdue ? 'Reminder sent: overdue.' : `Reminder sent: due ${t.dueDate}.`);
    }
  }
  return { checked: rows.length, sent };
}

/** Tickets whose reading never finished (the phone went away): read them now. */
export async function readPending(db: Db, limit = 5) {
  const rows = await db.select({ id: parkingTickets.id }).from(parkingTickets).where(and(eq(parkingTickets.status, 'new'),
    or(eq(parkingTickets.readStatus, 'pending'), and(eq(parkingTickets.readStatus, 'reading'), lt(parkingTickets.readStartedAt, new Date(Date.now() - READ_STALE_MS))))))
    .orderBy(asc(parkingTickets.createdAt)).limit(limit);
  for (const r of rows) await readTicket(db, r.id);
  return rows.length;
}

// ---------- views ----------

const imageUrl = (ticketId: string, imageId: string, variant: 'full' | 'thumb') => `/api/parking-tickets/${ticketId}/images/${imageId}/${variant}`;

export async function ticketView(db: Db, p: Principal, t: ParkingTicket, opts: { full?: boolean } = {}): Promise<ParkingTicketView> {
  const [imgs, events, job, dup] = await Promise.all([
    db.select().from(parkingTicketImages).where(eq(parkingTicketImages.ticketId, t.id)).orderBy(asc(parkingTicketImages.position)),
    opts.full ? db.select().from(parkingTicketEvents).where(eq(parkingTicketEvents.ticketId, t.id)).orderBy(desc(parkingTicketEvents.createdAt)).limit(100) : Promise.resolve([]),
    t.jobId ? db.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.id, t.jobId)).then((r) => r[0] ?? null) : Promise.resolve(null),
    t.duplicateOfId ? db.select().from(parkingTickets).where(eq(parkingTickets.id, t.duplicateOfId)).then((r) => r[0] ?? null) : Promise.resolve(null),
  ]);
  return viewOf(p, t, { imgs, events, job, dup });
}

function viewOf(p: Principal, t: ParkingTicket, x: { imgs: Array<typeof parkingTicketImages.$inferSelect>; events: Array<typeof parkingTicketEvents.$inferSelect>; job: { id: string; name: string } | null; dup: ParkingTicket | null }): ParkingTicketView {
  const status = t.status as ParkingStatus;
  const manager = canManage(p) && p.via === 'session';
  const edit = canEditTicket(p, t);
  const dupVisible = x.dup && canSeeTicket(p, x.dup) ? x.dup : null;
  return {
    id: t.id, status, statusLabel: PARKING_STATUS_LABELS[status] ?? t.status,
    citationNumber: t.citationNumber, plate: t.plate, plateState: t.plateState, issueDate: t.issueDate, issueTime: t.issueTime,
    violationCode: t.violationCode, violationText: t.violationText, location: t.location,
    fineCents: t.fineCents, penaltyCents: t.penaltyCents, amountDueCents: t.amountDueCents, dueDate: t.dueDate, agency: t.agency,
    payAmountCents: payAmountCents(t),
    confidence: t.confidence as ParkingTicketView['confidence'], flags: t.flags as ParkingTicketView['flags'], reviewReasons: t.reviewReasons,
    readStatus: t.readStatus as ParkingTicketView['readStatus'], readError: t.readError, isPpa: isPpa(t.agency),
    dueState: dueStateFor(status, t.dueDate, easternDate()),
    vehicle: t.vehicle, job: x.job, takenBy: { id: t.takenById, name: t.takenByName }, createdAt: t.createdAt.toISOString(), note: t.note,
    duplicateOf: dupVisible ? { id: dupVisible.id, citationNumber: dupVisible.citationNumber, status: dupVisible.status as ParkingStatus } : null,
    approval: t.approvedAt ? { amountCents: t.approvedAmountCents, by: t.approvedByName, at: t.approvedAt.toISOString(), auto: t.approvedAuto } : null,
    claim: status === 'sent_to_penny' && t.claimedByName && t.claimExpiresAt ? { by: t.claimedByName, until: t.claimExpiresAt.toISOString() } : null,
    payment: status === 'paid' ? {
      confirmationNumber: t.confirmationNumber, amountCents: t.paidAmountCents, paidAt: t.paidAt?.toISOString() ?? null, receiptText: t.receiptText,
      receiptUrl: t.receiptUrl, receiptFileUrl: t.receiptFileId ? `/api/parking-tickets/${t.id}/receipt` : null, by: t.paidByName,
    } : null,
    ppaAmountCents: t.ppaAmountCents, failureReason: t.failureReason,
    images: x.imgs.map((i) => ({ id: i.id, url: imageUrl(t.id, i.id, 'full'), thumbUrl: imageUrl(t.id, i.id, i.thumbFileId ? 'thumb' : 'full'), width: i.width, height: i.height })),
    events: x.events.map((e) => ({ at: e.createdAt.toISOString(), by: e.byName, kind: e.kind, text: e.text })),
    can: {
      edit, confirm: edit && status === 'needs_review',
      approve: isSessionAdmin(p) && status === 'awaiting_approval',
      void: (t.takenById === p.userId && canCapture(p) && ['new', 'needs_review', 'awaiting_approval'].includes(status)) || (manager && ['new', 'needs_review', 'awaiting_approval', 'ready_to_pay', 'failed', 'disputed'].includes(status)),
      retry: manager && status === 'failed',
      markPaid: manager && ['new', 'needs_review', 'awaiting_approval', 'ready_to_pay', 'failed', 'disputed'].includes(status),
      read: edit && readerEnabled() && ['new', 'needs_review'].includes(status) && t.readStatus !== 'reading',
    },
  };
}

export interface ListFilters { status?: string; mine?: boolean; q?: string }

/** The list: everyone's for managers, your own for everyone else. Newest first. */
export async function ticketRows(db: Db, p: Principal, f: ListFilters = {}, offset = 0, limit = 500) {
  const manage = canManage(p);
  if (!manage && (!atLeast(level(p), 'view') || !hasScope(p, PARKING_MODULE, 'view'))) throw forbidden('You cannot see parking tickets.');
  const conds = [];
  if (!manage || f.mine) conds.push(eq(parkingTickets.takenById, p.userId));
  if (f.status === 'open') conds.push(inArray(parkingTickets.status, [...OPEN_STATUSES]));
  else if (f.status && f.status !== 'all') conds.push(eq(parkingTickets.status, f.status));
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    conds.push(sql`(${parkingTickets.citationNumber} ilike ${like} or ${parkingTickets.plate} ilike ${like} or ${parkingTickets.vehicle} ilike ${like} or ${parkingTickets.takenByName} ilike ${like} or ${parkingTickets.location} ilike ${like})`);
  }
  return db.select().from(parkingTickets).where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(parkingTickets.createdAt), desc(parkingTickets.id)).limit(limit).offset(offset);
}

export async function listTickets(db: Db, p: Principal, f: ListFilters = {}): Promise<{ tickets: ParkingTicketView[]; rows: ParkingTicket[] }> {
  const rows = await ticketRows(db, p, f);
  const ids = rows.map((r) => r.id);
  const [imgs, jobs, dups] = await Promise.all([
    ids.length ? db.select().from(parkingTicketImages).where(inArray(parkingTicketImages.ticketId, ids)).orderBy(asc(parkingTicketImages.position)) : [],
    db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, [...new Set(rows.map((r) => r.jobId).filter((x): x is string => !!x)), '00000000-0000-0000-0000-000000000000'])),
    db.select().from(parkingTickets).where(inArray(parkingTickets.id, [...new Set(rows.map((r) => r.duplicateOfId).filter((x): x is string => !!x)), '00000000-0000-0000-0000-000000000000'])),
  ]);
  const tickets = rows.map((t) => viewOf(p, t, {
    imgs: imgs.filter((i) => i.ticketId === t.id), events: [], job: jobs.find((j) => j.id === t.jobId) ?? null, dup: dups.find((d) => d.id === t.duplicateOfId) ?? null,
  }));
  return { tickets, rows };
}

/** Totals by month (the issue date, else when it was photographed), person and vehicle; voided tickets left out. */
export function totalsOf(rows: ParkingTicket[]): ParkingTotals {
  const amount = (t: ParkingTicket) => (t.status === 'paid' ? t.paidAmountCents ?? 0 : payAmountCents(t) ?? 0);
  const add = <K extends string>(m: Map<K, { count: number; cents: number }>, k: K, c: number) => { const v = m.get(k) ?? { count: 0, cents: 0 }; v.count++; v.cents += c; m.set(k, v); };
  const months = new Map<string, { count: number; cents: number }>();
  const people = new Map<string, { count: number; cents: number }>();
  const vehicles = new Map<string, { count: number; cents: number }>();
  for (const t of rows) {
    if (t.status === 'void') continue;
    const c = amount(t);
    add(months, (t.issueDate ?? easternDate(t.createdAt)).slice(0, 7), c);
    add(people, t.takenByName ?? 'Unknown', c);
    add(vehicles, t.vehicle ?? 'No vehicle given', c);
  }
  return {
    byMonth: [...months].sort((a, b) => b[0].localeCompare(a[0])).map(([month, v]) => ({ month, ...v })),
    byPerson: [...people].sort((a, b) => b[1].cents - a[1].cents).map(([name, v]) => ({ name, ...v })),
    byVehicle: [...vehicles].sort((a, b) => b[1].cents - a[1].cents).map(([vehicle, v]) => ({ vehicle, ...v })),
  };
}

export async function exportTicketRows(db: Db, rows: ParkingTicket[]) {
  const jobIds = [...new Set(rows.map(t => t.jobId).filter((id): id is string => !!id))];
  const jobs = jobIds.length ? await db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, jobIds)) : [];
  return ticketsCsv(rows, new Map(jobs.map(j => [j.id, j.name])));
}

// Quoting alone does not prevent spreadsheet evaluation of a captured field.
const csvCell = (v: unknown) => {
  const raw = String(v ?? '');
  const s = /^\s*[=+\-@]/.test(raw) ? "'" + raw : raw;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const money = (c: number | null) => (c == null ? '' : (c / 100).toFixed(2));

export function ticketsCsv(rows: ParkingTicket[], jobNames: Map<string, string>): string {
  const head = ['Ticket number', 'Status', 'Plate', 'State', 'Issued', 'Time', 'Violation code', 'Violation', 'Location', 'Fine', 'Penalty', 'Amount due', 'Due date', 'Agency', 'Vehicle', 'Job', 'Taken by', 'Photographed', 'Approved amount', 'Approved by', 'Paid amount', 'Paid at', 'PPA confirmation'];
  const lines = [head.join(',')];
  for (const t of rows) {
    lines.push([
      t.citationNumber, PARKING_STATUS_LABELS[t.status as ParkingStatus] ?? t.status, t.plate, t.plateState, t.issueDate, t.issueTime, t.violationCode, t.violationText, t.location,
      money(t.fineCents), money(t.penaltyCents), money(t.amountDueCents), t.dueDate, t.agency, t.vehicle, t.jobId ? jobNames.get(t.jobId) ?? '' : '', t.takenByName,
      t.createdAt.toISOString(), money(t.approvedAmountCents), t.approvedByName, money(t.paidAmountCents), t.paidAt?.toISOString() ?? '', t.confirmationNumber,
    ].map(csvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** Jobs to pick from on the capture page: the person's crew jobs around today first, then active jobs. */
export async function pickerJobs(db: Db, p: Principal, q?: string) {
  const cols = sql`p.id, p.name, p.number, c.display_name as customer_name`;
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
    const rows = (await db.execute(sql`select ${cols} from core.projects p left join core.customers c on c.id = p.customer_id
      where p.name ilike ${like} or p.number ilike ${like} or c.display_name ilike ${like} order by (p.status = 'active') desc, p.updated_at desc limit 20`)).rows;
    return rows.map((r) => pickRow(r, false));
  }
  const crew = (await db.execute(sql`select ${cols} from core.projects p left join core.customers c on c.id = p.customer_id
    join core.job_lifecycle l on l.job_id = p.id
    where ${p.userId}::uuid = any(l.crew_user_ids) and l.install_start is not null and l.install_start <= current_date + 3 and coalesce(l.install_end, l.install_start) >= current_date - 3
    order by l.install_start limit 6`)).rows;
  const seen = new Set(crew.map((r) => String(r.id)));
  const active = (await db.execute(sql`select ${cols} from core.projects p left join core.customers c on c.id = p.customer_id
    where p.status = 'active' order by p.updated_at desc limit 30`)).rows.filter((r) => !seen.has(String(r.id)));
  return [...crew.map((r) => pickRow(r, true)), ...active.map((r) => pickRow(r, false))];
}

const pickRow = (r: Record<string, unknown>, today: boolean) => ({ id: String(r.id), name: String(r.name), number: (r.number as string | null) ?? null, customerName: (r.customer_name as string | null) ?? null, today });

