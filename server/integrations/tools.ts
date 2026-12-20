// GrokBot tool for the calendar rules (plan 5.12, 5.13 "Calendar rule checks (Skyler's validation)"; INTG-037).
// Read-only: checks a time against every listed calendar (Google when connected, otherwise the events ProTech OS
// has stored) and, when the event's details are given, against ProTech's calendar rules. It never books anything.
// Needs crm:read on the token and Customers view for its user.
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { badRequest, notFound } from '../lib/http';
import { calendarBookings, CALENDAR_EVENT_TYPES } from '@shared/schema';
import { registerTool } from '../platform/mcp';
import { bookingOrder, bookingPeriod, busyBetween, checkSlot, writeBlockedReason } from './google-calendar';

const iso = z.string().refine((v) => !Number.isNaN(new Date(v).getTime()), 'Use an ISO date-time, e.g. 2026-12-14T09:00:00-05:00');

registerTool({
  name: 'calendar_check_slot', prefix: 'calendar', module: 'crm', access: 'read', strictInput: true,
  description:
    'Check whether a time is free on every ProTech calendar and, when title/description/location are given, whether the event follows the calendar rules ' +
    '(title "Purpose (Topic) - Name"; description exactly 3 lines: type / contact name / phone; full address with ZIP; projects Monday–Thursday as 10-hour days; ' +
    'Friday service calls; consultations 1 hour). For a reschedule preview, ignoreBookingId excludes only an existing local booking. No booking is created or changed. ' +
    'Read slot.source and slot.complete before relying on free. Conflicts are anonymized. Rules include errors and warnings.',
  input: {
    start: iso, end: iso,
    title: z.string().max(300).optional(),
    description: z.string().max(2000).optional(),
    location: z.string().max(500).optional(),
    eventType: z.enum(CALENDAR_EVENT_TYPES).optional(),
    hasConference: z.boolean().optional(),
    ignoreBookingId: z.string().uuid().optional(),
  },
  async handler(args, { db }) {
    const start = new Date(args.start);
    const end = new Date(args.end);
    if (end.getTime() <= start.getTime()) throw badRequest('The end must be after the start.');
    if (end.getTime() - start.getTime() > 31 * 24 * 3600_000) throw badRequest('Check at most 31 days at a time.');
    if (args.ignoreBookingId) {
      const [booking] = await db.select({ id: calendarBookings.id }).from(calendarBookings).where(eq(calendarBookings.id, args.ignoreBookingId));
      if (!booking) throw notFound('Booking not found.');
    }
    const event = args.title !== undefined || args.description !== undefined
      ? { title: args.title ?? '', description: args.description ?? '', location: args.location ?? null, eventType: args.eventType ?? null, hasConference: args.hasConference }
      : null;
    return checkSlot(db, { start, end, event, maskTitles: true, ignoreBookingId: args.ignoreBookingId });
  },
});

const instant = z.iso.datetime({ offset: true });
const bookingStates = ['held', 'synced', 'error', 'cancelled'] as const;

registerTool({
  name: 'calendar_list_bookings', prefix: 'calendar', module: 'crm', access: 'read', strictInput: true,
  description: 'Find ProTech OS booking IDs, linked customer and project IDs, event type, times and status. Supply bookingId or a from/to range of up to 60 days. Includes bookings ending at from, excludes those starting at to. Held records are local only. Omits contact details, titles, addresses and Google identifiers.',
  input: {
    bookingId: z.string().uuid().optional(), from: instant.optional(), to: instant.optional(),
    projectId: z.string().uuid().optional(), customerId: z.string().uuid().optional(),
    eventType: z.enum(CALENDAR_EVENT_TYPES).optional(), status: z.enum(bookingStates).optional(),
    limit: z.number().int().min(1).max(100).optional(), offset: z.number().int().min(0).max(1000000).optional(),
  },
  async handler({ bookingId, from, to, projectId, customerId, eventType, status, limit = 25, offset = 0 }, { db }) {
    if ((!bookingId && !from) || Boolean(from) !== Boolean(to)) throw badRequest('Give a bookingId or both from and to.');
    const start = from ? new Date(from) : null, end = to ? new Date(to) : null;
    if (start && end && (start >= end || end.getTime() - start.getTime() > 60 * 86400_000)) {
      throw badRequest('Choose a positive interval of at most 60 days.');
    }
    const b = calendarBookings;
    const rows = await db.select({ id: b.id, projectId: b.projectId, customerId: b.customerId, eventType: b.eventType,
      startsAt: b.startsAt, endsAt: b.endsAt, status: b.status, updatedAt: b.updatedAt })
      .from(b).where(and(start && end ? bookingPeriod(start, end) : undefined,
        bookingId ? eq(b.id, bookingId) : undefined, projectId ? eq(b.projectId, projectId) : undefined,
        customerId ? eq(b.customerId, customerId) : undefined, eventType && eq(b.eventType, eventType), status && eq(b.status, status)))
      .orderBy(...bookingOrder()).limit(limit + 1).offset(offset);
    return {
      items: rows.slice(0, limit).map(r => ({ ...r, eventType: CALENDAR_EVENT_TYPES.find(t => t === r.eventType) ?? null,
        status: bookingStates.find(t => t === r.status) ?? null })),
      nextOffset: rows.length > limit ? offset + limit : null, writeBlocked: await writeBlockedReason(db),
    };
  },
});

registerTool({
  name: 'calendar_availability', prefix: 'calendar', module: 'crm', access: 'read', strictInput: true,
  description: 'Find common gaps of at least minMinutes (default 60) across the selected calendars and local bookings within a time range of at most 31 days. Returns UTC intervals only. Local-only results do not verify Google availability. Incomplete checks return no openings. Supply working hours in the range and validate each proposal with calendar_check_slot before scheduling.',
  input: { start: instant, end: instant, minMinutes: z.number().int().min(1).max(1440).optional() },
  async handler({ start, end, minMinutes = 60 }, { db }) {
    const from = new Date(start), to = new Date(end);
    if (from >= to || to.getTime() - from.getTime() > 31 * 86400_000) throw badRequest('Choose a positive interval of at most 31 days.');
    const busy = await busyBetween(db, from, to);
    const info = { source: busy.source, complete: busy.complete, googleVerified: busy.complete && busy.source === 'google', note: busy.note };
    if (!busy.complete) return { ...info, openings: [] };
    const intervals = busy.events.map(e => ({ start: new Date(e.start).getTime(), end: new Date(e.end).getTime() }));
    if (intervals.some(i => !Number.isFinite(i.start) || !Number.isFinite(i.end) || i.start >= i.end)) {
      return { ...info, complete: false, googleVerified: false, note: 'Invalid calendar interval. Availability is unverified.', openings: [] };
    }
    const openings: Array<{ start: string; end: string }> = [];
    let cursor = from.getTime();
    const addGap = (until: number) => {
      if (until - cursor >= minMinutes * 60_000) openings.push({ start: new Date(cursor).toISOString(), end: new Date(until).toISOString() });
    };
    for (const block of intervals.sort((a, b) => a.start - b.start)) {
      if (block.start >= to.getTime()) break;
      addGap(block.start);
      cursor = Math.max(cursor, block.end);
    }
    addGap(to.getTime());
    return { ...info, openings };
  },
});
