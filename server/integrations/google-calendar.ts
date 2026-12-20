// Read the selected Google calendars for conflict checks. Bookings stay in ProTech OS.
// Without Google, conflicts are checked against locally stored events and bookings.
import { and, asc, eq, gt, gte, lt, ne, sql } from 'drizzle-orm';
import { calendarBookings, smsEvents, type CalendarBooking } from '@shared/schema';
import { TYPE_LABELS, validateCalendarEvent, type BusyEvent, type CalendarCheck, type CalendarEventInput, type CalendarEventKind } from '@shared/integrations/calendar-rules';
import type { Db } from '../db';
import { recordEvent } from './settings';
import { calendarSource, freeBusy, getConnection, setCalendarFetch, writeBlockedReason, type FetchLike } from './calendar';

/** Tests hand in a fake; nothing in tests reaches Google. (The calendar service's fetch: one fake for everything.) */
export function setGoogleCalendarFetch(f: FetchLike | null) {
  setCalendarFetch(f);
}

/** The calendars the conflict check reads (none when nothing is connected). */
export async function readableCalendarIds(db: Db): Promise<string[]> {
  return (await calendarSource(db))?.calendarIds ?? [];
}

export { writeBlockedReason };

// Keep the booking list's inclusive lower boundary and stable ordering for both clients.
// Availability uses the separate, half-open overlap test below.
export const bookingPeriod = (from: Date, to: Date) =>
  and(gte(calendarBookings.endsAt, from), lt(calendarBookings.startsAt, to));
export const bookingOrder = () => [asc(calendarBookings.startsAt), asc(calendarBookings.id)];

/** What ProTech OS itself knows is booked: Auto SMS's stored calendar events and bookings not yet on Google. */
async function protechBusy(db: Db, timeMin: Date, timeMax: Date, includeSynced: boolean): Promise<BusyEvent[]> {
  const sms = await db
    .select({ id: smsEvents.calendarEventId, title: smsEvents.rawTitle, start: smsEvents.eventStart, end: smsEvents.eventEnd, calendarId: smsEvents.calendarId })
    .from(smsEvents)
    .where(and(lt(smsEvents.eventStart, timeMax), gt(sql`coalesce(${smsEvents.eventEnd}, ${smsEvents.eventStart} + interval '1 hour')`, timeMin)));
  const bookings = await db
    .select()
    .from(calendarBookings)
    .where(and(ne(calendarBookings.status, 'cancelled'), lt(calendarBookings.startsAt, timeMax), gt(calendarBookings.endsAt, timeMin)));
  return [
    ...(includeSynced ? sms.map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end ?? new Date(e.start.getTime() + 3600_000), calendarId: e.calendarId })) : []),
    ...bookings
      .filter((b) => includeSynced || b.status !== 'synced')
      .map((b) => ({ id: b.googleEventId ?? b.id, bookingId: b.id, title: b.title, start: b.startsAt, end: b.endsAt, calendarId: b.calendarId })),
  ];
}

export interface SlotResult {
  /** google: read from every calendar ProTech OS reads; protech_os: from ProTech OS's own data (no Google). */
  source: 'google' | 'protech_os';
  free: boolean;
  complete: boolean;
  conflicts: CalendarCheck['conflicts'];
  calendars: string[];
  note?: string;
}

/** Busy events overlapping [start, end) across every calendar ProTech OS can see. */
export async function busyBetween(db: Db, start: Date, end: Date): Promise<{ source: SlotResult['source']; complete: boolean; events: BusyEvent[]; note?: string }> {
  if (await calendarSource(db)) {
    try {
      const google = await freeBusy(db, { timeMin: start, timeMax: end });
      return { source: 'google', complete: true, events: [...google, ...(await protechBusy(db, start, end, false))] };
    } catch {
      return { source: 'protech_os', complete: false, events: await protechBusy(db, start, end, true),
        note: 'Google Calendar could not be read. Availability is unverified.' };
    }
  }
  const configured = Boolean(await getConnection(db));
  return { source: 'protech_os', complete: !configured, events: await protechBusy(db, start, end, true),
    note: configured ? 'Check the shared Google Calendar connection and selection. Availability is unverified.'
      : 'Google Calendar is not connected. Only ProTech OS events were checked.' };
}

// Redact before validation too, as the overlap message can include a title.
function privateBusy(e: BusyEvent): BusyEvent {
  return { ...e, title: 'bookingId' in e ? e.title : 'Busy', calendarId: null };
}

function requireComplete(check: CalendarCheck, busy: { complete: boolean; note?: string }) {
  if (!busy.complete) {
    check.ok = false;
    check.errors.push({ code: 'availability_unverified', message: busy.note ?? 'Availability is unverified.' });
  }
}

/** Read-only: is this time free on every calendar? Also checks the rules when the event's details are given. */
export async function checkSlot(db: Db, input: { start: Date; end: Date; includeDetails?: boolean; maskTitles?: boolean; ignoreBookingId?: string; ignoreId?: string | null; event?: Omit<CalendarEventInput, 'start' | 'end'> | null }) {
  const busy = await busyBetween(db, input.start, input.end);
  const details = input.includeDetails && busy.complete;
  const events = busy.events.filter((e) => !input.ignoreId || (e.id !== input.ignoreId && (e as { bookingId?: string }).bookingId !== input.ignoreId))
    // Agent rescheduling may exclude one exact local booking, never a Google event or other calendar.
    .filter((e) => !input.ignoreBookingId || (e as { bookingId?: string }).bookingId !== input.ignoreBookingId)
    .map((e) => input.maskTitles ? { ...e, title: 'Busy', calendarId: null } : details ? e : privateBusy(e));
  const conflicts = events.map((e) => ({ title: e.title, start: new Date(e.start).toISOString(), end: new Date(e.end).toISOString(), calendarId: e.calendarId ?? null }));
  const slot: SlotResult = { source: busy.source, complete: busy.complete, free: busy.complete && conflicts.length === 0, conflicts, calendars: details ? await readableCalendarIds(db) : [], ...(busy.note ? { note: busy.note } : {}) };
  const rules = input.event ? validateCalendarEvent({ ...input.event, start: input.start, end: input.end }, events) : null;
  if (rules) requireComplete(rules, busy);
  return { slot, rules };
}

// ---------- Booking ----------

export interface BookingInput {
  title: string;
  description: string;
  location?: string | null;
  start: Date;
  end: Date;
  eventType?: CalendarEventKind | null;
  customerId?: string | null;
  projectId?: string | null;
}

export type BookingOutcome = { booking: CalendarBooking; check: CalendarCheck; sent: boolean; heldReason: string | null };

export class BookingRejected extends Error {
  constructor(public check: CalendarCheck) {
    super(check.errors.map((e) => e.message).join(' '));
  }
}

/** Creates (or, with `id`, changes) a booking. Rule errors and overlaps block it; warnings do not. */
export async function saveBooking(db: Db, input: BookingInput, actorUserId: string | null, id?: string): Promise<BookingOutcome> {
  const existing = id ? (await db.select().from(calendarBookings).where(eq(calendarBookings.id, id)))[0] : undefined;
  if (id && !existing) throw new Error('not_found');
  const busy = await busyBetween(db, input.start, input.end);
  const others = busy.events.filter((e) => !existing || ((e as { bookingId?: string }).bookingId !== existing.id && (!existing.googleEventId || e.id !== existing.googleEventId)));
  const check = validateCalendarEvent({ title: input.title, description: input.description, location: input.location, start: input.start, end: input.end, eventType: input.eventType }, others.map(privateBusy));
  requireComplete(check, busy);
  if (!check.ok) throw new BookingRejected(check);
  const values = {
    eventType: check.eventType ?? input.eventType ?? 'meeting', title: input.title.trim(), description: input.description.trim(), location: input.location?.trim() || null,
    startsAt: input.start, endsAt: input.end, customerId: input.customerId ?? existing?.customerId ?? null, projectId: input.projectId ?? existing?.projectId ?? null, updatedAt: new Date(),
  };
  const [row] = existing
    ? await db.update(calendarBookings).set({ ...values, status: 'held' }).where(eq(calendarBookings.id, existing.id)).returning()
    : await db.insert(calendarBookings).values({ ...values, calendarId: (await calendarSource(db))?.defaultCalendarId ?? null, status: 'held', createdById: actorUserId }).returning();
  const heldReason = await writeBlockedReason(db);
  await recordEvent(db, { integration: 'google_calendar', kind: existing ? 'event_updated' : 'event_created', status: 'held', summary: `“${values.title}” saved in ProTech OS (held, not on Google)`, customerId: values.customerId });
  return { booking: row!, check, sent: false, heldReason };
}

export const eventTypeLabel = (k: string) => TYPE_LABELS[k as CalendarEventKind] ?? k;
