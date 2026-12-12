// GrokBot tool for the calendar rules (plan 5.12, 5.13 "Calendar rule checks (Skyler's validation)"; INTG-037).
// Read-only: checks a time against every listed calendar (Google when connected, otherwise the events ProTech OS
// has stored) and, when the event's details are given, against ProTech's calendar rules. It never books anything.
// Needs crm:read on the token and Customers view for its user.
import { z } from 'zod';
import { CALENDAR_EVENT_TYPES } from '@shared/schema';
import { registerTool } from '../platform/mcp';
import { checkSlot } from './google-calendar';

const iso = z.string().refine((v) => !Number.isNaN(new Date(v).getTime()), 'Use an ISO date-time, e.g. 2026-12-14T09:00:00-05:00');

registerTool({
  name: 'calendar_check_slot', prefix: 'calendar', module: 'crm', access: 'read',
  description:
    'Check whether a time is free on every ProTech calendar and, when title/description/location are given, whether the event follows the calendar rules ' +
    '(title "Purpose (Topic) - Name"; description exactly 3 lines: type / contact name / phone; full address with ZIP; projects Monday–Thursday as 10-hour days; ' +
    'Friday service calls; consultations 1 hour). Read-only: nothing is booked. Returns slot { free, conflicts, source } and rules { ok, errors, warnings }.',
  input: {
    start: iso, end: iso,
    title: z.string().max(300).optional(),
    description: z.string().max(2000).optional(),
    location: z.string().max(500).optional(),
    eventType: z.enum(CALENDAR_EVENT_TYPES).optional(),
  },
  async handler(args, { db }) {
    const start = new Date(args.start);
    const end = new Date(args.end);
    if (end.getTime() <= start.getTime()) throw new Error('The end must be after the start.');
    if (end.getTime() - start.getTime() > 31 * 24 * 3600_000) throw new Error('Check at most 31 days at a time.');
    const event = args.title !== undefined || args.description !== undefined
      ? { title: args.title ?? '', description: args.description ?? '', location: args.location ?? null, eventType: args.eventType ?? null }
      : null;
    return checkSlot(db, { start, end, event });
  },
});
