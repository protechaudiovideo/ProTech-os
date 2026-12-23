// Appointment diagnostics only. The normal router seeds defaults on entry, so reads here call the
// side-effect-free queries directly. No provider requests, recipient lookups by phone or sends.
import { and, asc, desc, eq, gte, ilike, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { smsOutcome, uncertainReasons } from '@shared/autosms/delivery';
import { SMS_TIMEZONES } from '@shared/autosms/format';
import { EVENT_STATUSES, EVENT_TYPES, MESSAGE_STATUSES, smsEvents, smsMessages, smsRules, type SmsEvent } from '@shared/schema';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { badRequest, notFound } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { isCalendarConnected } from './calendar';
import { clicksendConfigured } from './clicksend';
import { eventById, getSettings, listTemplates, renderFor } from './core';
import { excludedAppointment } from './exclusions';
import { eventStats, eventTimeframe, isOptedOut, previewTemplate, appointmentBlocker, reminderState, withReminderStatus } from './reads';
import { now } from './scheduler';

const id = z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
const eventInput = { eventId: id.describe('Internal ID from autosms_events. Never supply a phone number.') };
const paging = {
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(1000000).optional(),
  from: z.iso.datetime({ offset: true }).optional().describe('Inclusive start with UTC or numeric offset'),
  until: z.iso.datetime({ offset: true }).optional().describe('Exclusive end with UTC or numeric offset'),
};
const name = z.string().trim().min(1).max(100).regex(/^[\p{L}\p{M} '’.-]+$/u);
function displayName(value: string | null) {
  const parsed = name.safeParse(value);
  return parsed.success ? parsed.data : null;
}
function timeRange(from?: string, until?: string) {
  const start = from ? new Date(from) : undefined;
  const end = until ? new Date(until) : undefined;
  if (start && end && start >= end) throw badRequest('The end must follow the start.');
  return { start, end };
}
async function loadEvent(db: Db, eventId: string) {
  const event = await eventById(db, eventId);
  if (!event) throw notFound('Event not found');
  return event;
}
function eventSummary(e: SmsEvent) {
  return {
    eventId: e.id, name: displayName(e.fullName), eventType: e.eventType, eventStart: e.eventStart,
    eventEnd: e.eventEnd, status: e.status, fromCalendar: !!e.calendarEventId,
    hasRecipient: !!e.phoneNormalized, excluded: excludedAppointment(e),
  };
}

registerTool({
  name: 'autosms_events', module: 'autosms', access: 'read', strictInput: true,
  description: 'Search saved Auto SMS appointments by parsed name, type, status and start time. Includes deliveryStatus for the current appointment time. Unknown needs provider verification. Defaults to upcoming, newest first. Use timeframe=all with historical dates. Inspect eventId with autosms_event_status, autosms_history or autosms_preview.',
  input: { q: name.optional(), timeframe: z.enum(['upcoming', 'past', 'all']).optional(),
    eventType: z.enum(EVENT_TYPES).optional(), status: z.enum(EVENT_STATUSES).optional(), ...paging },
  async handler({ q, timeframe = 'upcoming', eventType, status, from, until, limit = 25, offset = 0 }, { db }) {
    const { start, end } = timeRange(from, until);
    const rows = await db.select().from(smsEvents).where(and(eventTimeframe(timeframe, now()),
      q ? ilike(smsEvents.fullName, '%' + q + '%') : undefined, eventType && eq(smsEvents.eventType, eventType),
      status && eq(smsEvents.status, status), start && gte(smsEvents.eventStart, start), end && lt(smsEvents.eventStart, end)))
      .orderBy(desc(smsEvents.eventStart), sql`${smsEvents.id} collate "C"`).limit(limit + 1).offset(offset);
    const events = await withReminderStatus(db,rows.slice(0,limit));
    return { events: events.map(e => ({...eventSummary(e), deliveryStatus:e.deliveryStatus})), nextOffset: rows.length > limit ? offset + limit : null };
  },
});

registerTool({
  name: 'autosms_event_status', module: 'autosms', access: 'read', strictInput: true,
  description: 'Inspect one appointment, exclusion, current opt-out and reminder deliveryStatus by internal event ID. Unknown or sending requires verification before further action. A null opt-out result means no normalized recipient. This does not verify calendar freshness or authorize a send.',
  input: eventInput,
  async handler({ eventId }, { db }) {
    const event = await loadEvent(db, eventId);
    // Do not let a database exception echo a bound recipient into the protocol error response.
    const optedOut = event.phoneNormalized ? await isOptedOut(db, event.phoneNormalized)
      .catch(() => { throw new Error('Opt-out status unavailable.'); }) : null;
    const { deliveryStatus } = await reminderState(db,event);
    return { ...eventSummary(event), optedOut, deliveryStatus };
  },
});

registerTool({
  name: 'autosms_history', module: 'autosms', access: 'read', strictInput: true,
  description: 'Review delivery history newest first, optionally by appointment, direction, message status and creation time. Distinguishes dry runs, queued, held, missed and failed records. Use deliveryStatus for the outcome. A failed record can be unknown. Filter status=unknown for uncertain results. Verify provider history before any retry. Omits texts, phone numbers and provider details.',
  input: { eventId: id.optional(), status: z.enum([...MESSAGE_STATUSES,'unknown']).optional(), direction: z.enum(['inbound', 'outbound']).optional(), ...paging },
  async handler({ eventId, direction, status, from, until, limit = 25, offset = 0 }, { db }) {
    const { start, end } = timeRange(from, until);
    if (eventId) await loadEvent(db, eventId);
    const m = smsMessages;
    const rows = await db.select({ id: m.id, eventId: m.eventId, templateId: m.templateId, status: m.status,
      direction: m.direction, createdAt: m.createdAt, scheduledAt: m.scheduledAt, sentAt: m.sentAt, errorDetails:m.errorDetails })
      .from(m).where(and(eventId ? eq(m.eventId, eventId) : undefined, direction && eq(m.direction, direction),
        status === 'unknown' ? and(eq(m.status,'failed'),inArray(m.errorDetails,uncertainReasons)) : status && eq(m.status, status), start && gte(m.createdAt, start), end && lt(m.createdAt, end)))
      .orderBy(desc(m.createdAt), sql`${m.id} collate "C"`).limit(limit + 1).offset(offset);
    const messages = rows.slice(0,limit).map(({errorDetails,...row}) =>
      ({...row,deliveryStatus:smsOutcome({status:row.status,errorDetails})}));
    return { messages, nextOffset: rows.length > limit ? offset + limit : null };
  },
});

registerTool({
  name: 'autosms_status', module: 'autosms', access: 'read', strictInput: true,
  description: 'Inspect saved Auto SMS settings, quiet hours, calendar sync health, delivery switches, event counts, scheduling rules and template metadata. No recipient list, template text, credentials, live validation or sync.',
  input: {},
  async handler(_, { db }) {
    const [s, stats, connected, templates, rules] = await Promise.all([
      getSettings(db), eventStats(db, now()), isCalendarConnected(db), listTemplates(db),
      db.select().from(smsRules).orderBy(asc(smsRules.eventType), desc(sql`${smsRules.offsetHours} * 60 + ${smsRules.offsetMinutes}`), sql`${smsRules.id} collate "C"`),
    ]);
    return {
      settings: s ? {
        globalSendEnabled: s.globalSendEnabled, sendMode: s.sendMode, defaultTimezone: SMS_TIMEZONES.find(t => t === s.defaultTimezone) ?? null,
        quietHoursStart: s.quietHoursStart, quietHoursEnd: s.quietHoursEnd,
        syncWindowDays: s.syncWindowDays, jobIntervalMinutes: s.jobIntervalMinutes,
      } : null,
      outboundEnabled: outboundEnabled(), providerConfigured: clicksendConfigured(), webhookConfigured: !!env().AUTOSMS_WEBHOOK_SECRET,
      calendar: { connected, syncEnabled: s?.calendarSyncEnabled ?? false, selectedCount: s?.calendarIds?.length ?? 0, lastSyncAt: s?.lastSyncAt ?? null },
      stats,
      templates: templates.map(({ id, eventType, isActive, isReplyTemplate, replyType, priority }) =>
        ({ id, eventType, isActive, isReplyTemplate, replyType, priority })),
      rules: rules.map(({ id, eventType, isActive, offsetHours, offsetMinutes, templateId }) =>
        ({ id, eventType, isActive, offsetHours, offsetMinutes, templateId })),
    };
  },
});

registerTool({
  name: 'autosms_preview', module: 'autosms', access: 'read', strictInput: true,
  description: 'Preview the current matching appointment template with personal and free-text fields masked. Text is withheld if the template itself contains numbers, links or sensitive markers. Does not show a previously queued message, check eligibility or send anything.',
  input: eventInput,
  async handler({ eventId }, { db }) {
    const event = await loadEvent(db, eventId);
    const template = await previewTemplate(db, event);
    if (!template) throw badRequest('No matching template found');
    const settings = await getSettings(db);
    const sensitive = /[\p{N}@/:=]|www\.|\b(?:password|passcode|passphrase|pin|secret|token|key|code|bearer|credentials?)\b|[a-zA-Z_-]{30,}/iu;
    const hidden = sensitive.test(template.body) || (settings && !SMS_TIMEZONES.some(t => t === settings.defaultTimezone));
    const body = hidden ? null : renderFor(template.body, {
      ...event, firstName: '[first name]', lastName: '[last name]', fullName: '[name]',
      address: '[address]', rawLocation: '[location]', notes: '[notes]',
    }, settings && { ...settings, companyName: '[company]', senderName: '[sender]' });
    return { eventId, templateId: template.id, body, masked: true, withheld: body === null };
  },
});

registerTool({
  name: 'autosms_delivery_check', module: 'autosms', access: 'read', strictInput: true,
  description: 'Check one saved appointment for local delivery blockers, the current reminder deliveryStatus, held or queued texts, and dry-run mode. Delivery unknown and in progress block repeat submissions. Does not refresh the calendar, authorize a send, expose the phone or body, or run the scheduler.',
  input: eventInput,
  async handler({ eventId }, { db }) {
    const e = await loadEvent(db, eventId);
    const blockers: string[] = [];
    if (excludedAppointment(e)) blockers.push('excluded');
    if (!e.phoneNormalized) blockers.push('missing_phone');
    else if (await isOptedOut(db, e.phoneNormalized).catch(() => { throw new Error('Opt-out status unavailable.'); })) blockers.push('opted_out');
    const {waiting,blocker,deliveryStatus} = await reminderState(db,e);
    for (const reason of [appointmentBlocker(e,now()),blocker]) {
      if (reason && !blockers.includes(reason)) blockers.push(reason);
    }
    const s = await getSettings(db);
    if (!waiting && !await previewTemplate(db, e)) blockers.push('missing_template');
    const dryRun = !s?.globalSendEnabled || s.sendMode === 'dry_run';
    if (!dryRun && (!clicksendConfigured() || !outboundEnabled())) blockers.push('delivery_disabled');
    return { eventId, blockers, dryRun, deliveryStatus, waitingStatus: waiting?.status ?? null, needsCalendarCheck: !!e.calendarEventId };
  },
});
