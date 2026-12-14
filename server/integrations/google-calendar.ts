// Google Calendar for jobs, service calls and consultations (plan 5.12; INTG-030..INTG-039): the conflict check
// (calendar_check_slot) and bookings. Reads and writes go through the one calendar service (./calendar, D-44): the
// calendar Ben connected in Admin → Integrations, or, without it, the older service account (GOOGLE_CALENDAR_CREDENTIALS
// + GOOGLE_CALENDAR_IDS) while the switch is on. Reads are used for the conflict check across every calendar ProTech OS
// reads. Writes (create / update an event) happen only when the Google Calendar switch is on AND OUTBOUND_ENABLED=true;
// otherwise the booking is kept in ProTech OS as "held" and nothing reaches Google.
// Events are created without guests and without Google Meet, so Google never emails a client (Skyler's rule:
// the client is invited by a person after Ben says yes).
// Without a connection the slot check still works from ProTech OS's own data: the calendar events Auto SMS has
// stored and the bookings held here.
import { and, eq, gt, lt, ne, sql } from 'drizzle-orm';
import { calendarBookings, smsEvents, type CalendarBooking } from '@shared/schema';
import { CALENDAR_TIMEZONE, TYPE_LABELS, validateCalendarEvent, type BusyEvent, type CalendarCheck, type CalendarEventInput, type CalendarEventKind } from '@shared/integrations/calendar-rules';
import type { Db } from '../db';
import { recordEvent } from './settings';
import { calendarSource, createEvent, freeBusy, setCalendarFetch, updateEvent, writeBlockedReason, type FetchLike } from './calendar';

/** Tests hand in a fake; nothing in tests reaches Google. (The calendar service's fetch: one fake for everything.) */
export function setGoogleCalendarFetch(f: FetchLike | null) {
  setCalendarFetch(f);
}

/** The calendars the conflict check reads (none when nothing is connected). */
export async function readableCalendarIds(db: Db): Promise<string[]> {
  return (await calendarSource(db))?.calendarIds ?? [];
}

export { writeBlockedReason };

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
  conflicts: CalendarCheck['conflicts'];
  calendars: string[];
  note?: string;
}

/** Busy events overlapping [start, end) across every calendar ProTech OS can see. */
export async function busyBetween(db: Db, start: Date, end: Date): Promise<{ source: SlotResult['source']; events: BusyEvent[]; note?: string }> {
  if (await calendarSource(db)) {
    try {
      const google = await freeBusy(db, { timeMin: start, timeMax: end });
      return { source: 'google', events: [...google, ...(await protechBusy(db, start, end, false))] };
    } catch (err) {
      const note = `Google Calendar could not be read (${err instanceof Error ? err.message : 'error'}); checked ProTech OS’s copy instead.`;
      return { source: 'protech_os', events: await protechBusy(db, start, end, true), note };
    }
  }
  return { source: 'protech_os', events: await protechBusy(db, start, end, true), note: 'Google Calendar is not connected: checked the events ProTech OS has stored.' };
}

/** Read-only: is this time free on every calendar? Also checks the rules when the event's details are given. */
export async function checkSlot(db: Db, input: { start: Date; end: Date; ignoreId?: string | null; event?: Omit<CalendarEventInput, 'start' | 'end'> | null }) {
  const busy = await busyBetween(db, input.start, input.end);
  const events = busy.events.filter((e) => !input.ignoreId || (e.id !== input.ignoreId && (e as { bookingId?: string }).bookingId !== input.ignoreId));
  const conflicts = events.map((e) => ({ title: e.title, start: new Date(e.start).toISOString(), end: new Date(e.end).toISOString(), calendarId: e.calendarId ?? null }));
  const slot: SlotResult = { source: busy.source, free: conflicts.length === 0, conflicts, calendars: await readableCalendarIds(db), ...(busy.note ? { note: busy.note } : {}) };
  const rules = input.event ? validateCalendarEvent({ ...input.event, start: input.start, end: input.end }, events) : null;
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

function googleBody(b: { title: string; description: string; location: string | null; startsAt: Date; endsAt: Date }, colorId: string | null) {
  return {
    summary: b.title, description: b.description, location: b.location ?? undefined,
    start: { dateTime: b.startsAt.toISOString(), timeZone: CALENDAR_TIMEZONE },
    end: { dateTime: b.endsAt.toISOString(), timeZone: CALENDAR_TIMEZONE },
    ...(colorId ? { colorId } : {}),
  };
}

export type BookingOutcome = { booking: CalendarBooking; check: CalendarCheck; sent: boolean; heldReason: string | null };

async function pushToGoogle(db: Db, booking: CalendarBooking, colorId: string | null): Promise<CalendarBooking> {
  const body = googleBody(booking, colorId);
  try {
    // The service adds the rest of the rule: no guests, no Meet, sendUpdates=none, and only with the switches on.
    const res = booking.googleEventId
      ? await updateEvent(db, { calendarId: booking.calendarId, eventId: booking.googleEventId, body })
      : await createEvent(db, { calendarId: booking.calendarId, body });
    const [row] = await db.update(calendarBookings).set({ googleEventId: res.id, calendarId: res.calendarId, status: 'synced', lastError: null, updatedAt: new Date() }).where(eq(calendarBookings.id, booking.id)).returning();
    await recordEvent(db, { integration: 'google_calendar', kind: booking.googleEventId ? 'event_updated' : 'event_created', status: 'sent', summary: `“${booking.title}” written to Google Calendar`, externalId: null, customerId: booking.customerId });
    return row!;
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 200) : 'error';
    const [row] = await db.update(calendarBookings).set({ status: 'error', lastError: message, updatedAt: new Date() }).where(eq(calendarBookings.id, booking.id)).returning();
    await recordEvent(db, { integration: 'google_calendar', kind: 'event_error', status: 'error', summary: `“${booking.title}” could not be written: ${message}`, customerId: booking.customerId });
    return row!;
  }
}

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
  const check = validateCalendarEvent({ title: input.title, description: input.description, location: input.location, start: input.start, end: input.end, eventType: input.eventType }, others);
  if (!check.ok) throw new BookingRejected(check);
  const values = {
    eventType: check.eventType ?? input.eventType ?? 'meeting', title: input.title.trim(), description: input.description.trim(), location: input.location?.trim() || null,
    startsAt: input.start, endsAt: input.end, customerId: input.customerId ?? existing?.customerId ?? null, projectId: input.projectId ?? existing?.projectId ?? null, updatedAt: new Date(),
  };
  const [row] = existing
    ? await db.update(calendarBookings).set({ ...values, status: existing.status === 'synced' ? 'synced' : 'held' }).where(eq(calendarBookings.id, existing.id)).returning()
    : await db.insert(calendarBookings).values({ ...values, calendarId: (await calendarSource(db))?.defaultCalendarId ?? null, status: 'held', createdById: actorUserId }).returning();
  const heldReason = await writeBlockedReason(db);
  if (heldReason) {
    const [held] = await db.update(calendarBookings).set({ status: 'held', updatedAt: new Date() }).where(eq(calendarBookings.id, row!.id)).returning();
    await recordEvent(db, { integration: 'google_calendar', kind: existing ? 'event_updated' : 'event_created', status: 'held', summary: `“${values.title}” saved in ProTech OS (held, not on Google)`, customerId: values.customerId });
    return { booking: held!, check, sent: false, heldReason };
  }
  const pushed = await pushToGoogle(db, row!, check.colorId);
  return { booking: pushed, check, sent: pushed.status === 'synced', heldReason: null };
}

export const eventTypeLabel = (k: string) => TYPE_LABELS[k as CalendarEventKind] ?? k;
