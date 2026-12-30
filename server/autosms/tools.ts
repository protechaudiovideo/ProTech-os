// Appointment diagnostics. The normal router seeds defaults on entry, so reads here call the
// side-effect-free queries directly. Explicit admin checks below can refresh Calendar or verify ClickSend. No sends.
import { and, asc, desc, eq, gte, ilike, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appointmentStatus, recordedOutcome, submitted, uncertainReasons, type SmsOutcome } from '@shared/autosms/delivery';
import { SMS_TIMEZONES } from '@shared/autosms/format';
import { EVENT_STATUSES, EVENT_TYPES, MESSAGE_STATUSES, smsEvents, smsMessages, smsOptOuts, smsRules, type SmsEvent } from '@shared/schema';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { badRequest, notFound } from '../lib/http';
import { setSchedule } from '../platform/jobs';
import { registerTool } from '../platform/mcp';
import { appointmentRelease, approvedAppointment } from './appointments';
import { isCalendarConnected, syncCalendarEvents } from './calendar';
import { mayDeliver } from '../platform/delivery-controls';
import { clicksendConfigured, validateCredentials } from './clicksend';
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
function eventSummary(e: SmsEvent & {deliveryStatus: SmsOutcome | null; replyVerified: boolean}) {
  return {
    deliveryStatus:e.deliveryStatus, displayStatus:appointmentStatus(e), submitted:submitted(e), replyVerified:e.replyVerified,
    eventId: e.id, name: displayName(e.fullName), eventType: e.eventType, eventStart: e.eventStart,
    eventEnd: e.eventEnd, status: e.status, fromCalendar: !!e.calendarEventId,
    hasRecipient: !!e.phoneNormalized, excluded: excludedAppointment(e),
  };
}

registerTool({
  name: 'autosms_events', module: 'autosms', access: 'read', strictInput: true,
  description: 'Search saved Auto SMS appointments by parsed name, type, status and start time. Status is the stored workflow state and can include old simulations. Use displayStatus and deliveryStatus for this visit. Submitted is provider acceptance. Require replyVerified for an appointment response. Unknown needs provider verification. Defaults to upcoming, newest first. Use timeframe=all with historical dates. Inspect eventId with autosms_event_status, autosms_history or autosms_preview.',
  input: { q: name.optional(), timeframe: z.enum(['upcoming', 'past', 'all']).optional(),
    eventType: z.enum(EVENT_TYPES).optional(), status: z.enum(EVENT_STATUSES).optional().describe('Stored workflow status only. Check submitted and deliveryStatus before reporting a send.'), ...paging },
  async handler({ q, timeframe = 'upcoming', eventType, status, from, until, limit = 25, offset = 0 }, { db }) {
    const { start, end } = timeRange(from, until);
    const rows = await db.select().from(smsEvents).where(and(eventTimeframe(timeframe, now()),
      q ? ilike(smsEvents.fullName, '%' + q + '%') : undefined, eventType && eq(smsEvents.eventType, eventType),
      status && eq(smsEvents.status, status), start && gte(smsEvents.eventStart, start), end && lt(smsEvents.eventStart, end)))
      .orderBy(desc(smsEvents.eventStart), sql`${smsEvents.id} collate "C"`).limit(limit + 1).offset(offset);
    const events = await withReminderStatus(db,rows.slice(0,limit));
    return { events: events.map(eventSummary), nextOffset: rows.length > limit ? offset + limit : null };
  },
});

registerTool({
  name: 'autosms_event_status', module: 'autosms', access: 'read', strictInput: true,
  description: 'Inspect one appointment, exclusion, current opt-out and reminder deliveryStatus by internal event ID. Use submitted and displayStatus. Require replyVerified for a response to this exact reminder. Provider acceptance alone cannot confirm a visit. Unknown, unverified or check_reply needs human review. A null opt-out result means no normalized recipient. This does not verify calendar freshness or authorize a send.',
  input: eventInput,
  async handler({ eventId }, { db }) {
    const event = await loadEvent(db, eventId);
    // Do not let a database exception echo a bound recipient into the protocol error response.
    const optedOut = event.phoneNormalized ? await isOptedOut(db, event.phoneNormalized)
      .catch(() => { throw new Error('Opt-out status unavailable.'); }) : null;
    const [current] = await withReminderStatus(db,[event]);
    return { ...eventSummary(current!), optedOut };
  },
});

registerTool({
  name: 'autosms_history', module: 'autosms', access: 'read', strictInput: true,
  description: 'Review delivery history newest first, optionally by appointment, direction, message status and creation time. Distinguishes dry runs, queued, held, missed and failed records. Use deliveryStatus for the outcome. Unlinked inbound messages have no appointment evidence. Use status=unknown for ambiguous failures and outbound records missing a receipt. The failed filter excludes these. Dry runs have no sentAt. Verify provider history before any retry. Omits texts, phone numbers and provider details.',
  input: { eventId: id.optional(), status: z.enum([...MESSAGE_STATUSES,'unknown']).optional(), direction: z.enum(['inbound', 'outbound']).optional(), ...paging },
  async handler({ eventId, direction, status, from, until, limit = 25, offset = 0 }, { db }) {
    const { start, end } = timeRange(from, until);
    if (eventId) await loadEvent(db, eventId);
    const m = smsMessages;
    // Filter by the same outcome as the message log, before paging. A
    // definite failure can have a NULL reason, so keep that case explicit.
    const missingReceipt = sql`(${m.direction} = 'outbound' and ${m.status} in ('sent','delivered')
      and (${m.sentAt} is null or ${m.providerMessageId} is null or ${m.providerMessageId} !~ '[^[:space:]]'))`;
    const ambiguous = and(eq(m.status, 'failed'), inArray(m.errorDetails, uncertainReasons));
    const unknown = sql`(${missingReceipt} or (${ambiguous}) is true)`;
    const filter = status === 'unknown' ? unknown : status && and(eq(m.status, status), sql`not ${unknown}`);
    const rows = await db.select({ id: m.id, eventId: m.eventId, templateId: m.templateId, status: m.status, providerMessageId:m.providerMessageId,
      direction: m.direction, createdAt: m.createdAt, scheduledAt: m.scheduledAt, sentAt: m.sentAt, errorDetails:m.errorDetails })
      .from(m).where(and(eventId ? eq(m.eventId, eventId) : undefined, direction && eq(m.direction, direction),
        filter, start && gte(m.createdAt, start), end && lt(m.createdAt, end)))
      .orderBy(desc(m.createdAt), sql`${m.id} collate "C"`).limit(limit + 1).offset(offset);
    const messages = rows.slice(0,limit).map(({errorDetails,providerMessageId,...row}) =>
      ({...row,sentAt:row.status === 'dry_run' ? null : row.sentAt,deliveryStatus:recordedOutcome({...row,errorDetails,providerMessageId})}));
    return { messages, nextOffset: rows.length > limit ? offset + limit : null };
  },
});

registerTool({
  name: 'autosms_status', module: 'autosms', access: 'read', strictInput: true,
  description: 'Inspect saved Auto SMS settings, the isolated calendar appointment release, scheduler, quiet hours, calendar sync health, delivery switches, event counts, scheduling rules and template metadata. Sent totals count reminders accepted for the current start. Confirmed requires a matching processed YES on the accepted reminder. NotSent counts past non-skipped appointments without proven submission. No recipient list, template text, credentials, live validation or sync.',
  input: {},
  async handler(_, { db }) {
    const [s, stats, connected, templates, rules] = await Promise.all([
      getSettings(db), eventStats(db, now()), isCalendarConnected(db), listTemplates(db),
      db.select().from(smsRules).orderBy(asc(smsRules.eventType), desc(sql`${smsRules.offsetHours} * 60 + ${smsRules.offsetMinutes}`), sql`${smsRules.id} collate "C"`),
    ]);
    const release = await appointmentRelease(db, now());
    return {
      appointmentDelivery: { active:release.active, blockers:release.blockers, schedule:release.job,
        from:Number.isFinite(release.cutoff) ? new Date(release.cutoff).toISOString() : null },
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
  description: 'Check one saved appointment for local delivery blockers, the current reminder deliveryStatus, held or queued texts, and dry-run mode. A simulation_recorded blocker means no submission and no automatic retry. Unknown or pending delivery blocks repeat submissions. Does not refresh the calendar, authorize a send, expose the phone or body, or run the scheduler.',
  input: eventInput,
  async handler({ eventId }, { db }) {
    const e = await loadEvent(db, eventId);
    const blockers: string[] = [];
    if (excludedAppointment(e)) blockers.push('excluded');
    if (!e.phoneNormalized) blockers.push('missing_phone');
    else if (await isOptedOut(db, e.phoneNormalized).catch(() => { throw new Error('Opt-out status unavailable.'); })) blockers.push('opted_out');
    const {waiting,blocker,deliveryStatus} = await reminderState(db,e);
    const status = appointmentBlocker(e,now());
    for (const reason of [status === 'already_sent' && !submitted({status:e.status, deliveryStatus}) ? 'review_history' : status,blocker]) {
      if (reason && !blockers.includes(reason)) blockers.push(reason);
    }
    const s = await getSettings(db);
    if (!waiting && !await previewTemplate(db, e)) blockers.push('missing_template');
    const dryRun = !s?.globalSendEnabled || s.sendMode === 'dry_run';
    if (!dryRun && !(await approvedAppointment(db,e,now())) &&
        (!clicksendConfigured() || !outboundEnabled() || !e.phoneNormalized || !await mayDeliver(db,'sms',e.phoneNormalized)))
      blockers.push('delivery_disabled');
    return { eventId, blockers, dryRun, deliveryStatus, waitingStatus: waiting?.status ?? null, needsCalendarCheck: !!e.calendarEventId };
  },
});

const operator = {module:'autosms', access:'write', tokenOnly:true, strictInput:true,
  permitted: (p: import('../access/permissions').Principal) =>
    p.isAdmin && p.access.autosms === 'manage' && !!p.scopes?.includes('autosms:write')} as const;

registerTool({
  ...operator, name:'autosms_calendar_refresh',
  description:'Administrator only. Sync the already selected calendars into Auto SMS, including cancellations. Does not run the scheduler, reserve a reminder, validate credentials or send anything. Returns counts only.',
  input:{},
  async handler(_, {db}) {
    if (!(await getSettings(db))?.calendarIds?.length) throw badRequest('Select a calendar first.');
    return syncCalendarEvents(db,true).catch(() => { throw new Error('Calendar refresh unavailable.'); });
  },
});

registerTool({
  ...operator, name:'autosms_check_setup',
  description:'Administrator only. Check the isolated appointment configuration, schedule, opt-out count and optional live ClickSend account validation without sending. The configuration fingerprint identifies reviewed settings, not approval. Always verify inbound routing and reconcile previous submissions before activation.',
  input:{validateProvider:z.boolean().default(false)},
  async handler({validateProvider}, {db}) {
    const { active, blockers, fingerprint, job } = await appointmentRelease(db,now());
    return {active, blockers, fingerprint, schedule:job, optOutCount:await db.$count(smsOptOuts),
      accountValid:validateProvider ? (await validateCredentials()).valid : null};
  },
});

registerTool({
  ...operator, name:'autosms_calendar_schedule',
  description:'Administrator only. Enable or pause calendar-only ten-minute updates on production while both SMS releases are unconfigured. Cannot run a job or arm sending. Returns the resulting scheduler state.',
  input:{enabled:z.boolean()},
  async handler({enabled},{db,req}) {
    if (env().VERCEL_ENV !== 'production' || outboundEnabled() || env().AUTOSMS_APPOINTMENTS_FROM || env().AUTOSMS_APPROVED_CONFIG)
      throw badRequest('Calendar-only setup requires both delivery paths to be off.');
    if (enabled && (!(await getSettings(db))?.calendarIds?.length || !await isCalendarConnected(db)))
      throw badRequest('Connect and select the calendar first.');
    await setSchedule(db,req,'autosms-scheduler',enabled);
    return (await appointmentRelease(db,now())).job;
  },
});
