// Auto SMS API (protech-auto-sms `server/routes.ts`), under /api/autosms behind ProTech OS login (A-SMS-01).
// Access: view = look only; edit = normal use (events, Send Now, Skip, calendar Refresh, templates, adding an
// opt-out); manage = the app's settings powers (settings, rules, removing an opt-out, test text, and the
// API-only admin routes). Every write route checks its body (A-SMS-19); errors use ProTech OS's generic bodies.
// The ClickSend reply webhook is separate (autosmsWebhookRoutes): no login, a shared secret in its URL (A-SMS-02).
import { isDeepStrictEqual } from 'node:util';
import express, { Router, type Request } from 'express';
import { and, asc, desc, eq, gt, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  EVENT_TYPES, REPLY_TYPES, SEND_MODES, smsEvents, smsInboundMessages, smsMessages, smsOptOuts, smsRules, smsTemplates,
  type SmsEvent, type SmsSettings,
} from '@shared/schema';
import { SMS_UNCERTAIN } from '@shared/autosms/delivery';
import { SMS_TIMEZONES } from '@shared/autosms/format';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { safeEqual, sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound, parseBody } from '../lib/http';
import { requireModule } from '../access/middleware';
import { clicksendConfig, clicksendConfigured, validateCredentials } from './clicksend';
import { calendarEventCurrent, isCalendarConnected, listCalendars, NOT_CONNECTED_STATUS, refreshCalendar, syncCalendarEvents } from './calendar';
import { CALENDAR_SETTINGS_PATH, getConnection } from '../integrations/calendar';
import {
  dedupeKeyFor, deleteEvents, ensureSeeded, ensureSettings, eventById, getSettings, listTemplates, log, messagesForEvent, notifyReply,
  parsedFields, recordOnTimeline, renderFor, statusFromParse, updateEvent, updateSettings,
} from './core';
import { normalizePhone, parseEvent } from './parser';
import { excludedAppointment } from './exclusions';
import { claimAndSend, submitReminder } from './outbound';
import { now, runScheduler } from './scheduler';
import { eventStats, eventTimeframe, isOptedOut, messageView, previewTemplate, appointmentBlocker, reminderState, withReminderStatus } from './reads';
import './tools';

const view = requireModule('autosms', 'view');
const edit = requireModule('autosms', 'edit');
const manage = requireModule('autosms', 'manage');

const idParam = (req: Request, name = 'id') => String(req.params[name]);

/** Settings as the pages see them: never a key (A-SMS-03/04), plus where texting stands in ProTech OS. */
export function settingsView(s: SmsSettings) {
  const c = clicksendConfig();
  return {
    ...s,
    clicksend: { usernameSet: Boolean(c.username), apiKeySet: Boolean(c.apiKey), fromNumber: c.from },
    outboundEnabled: outboundEnabled(),
    webhookConfigured: Boolean(env().AUTOSMS_WEBHOOK_SECRET),
  };
}

const settingsPatch = z
  .object({
    companyName: z.string().max(200),
    senderName: z.string().max(200),
    defaultTimezone: z.enum(SMS_TIMEZONES),
    globalSendEnabled: z.boolean(),
    sendMode: z.enum(SEND_MODES),
    quietHoursStart: z.number().int().min(0).max(23),
    quietHoursEnd: z.number().int().min(0).max(23),
    calendarSyncEnabled: z.boolean(),
    calendarIds: z.array(z.string().max(500)).max(100).nullable(),
    calendarFilters: z.array(z.string().max(200)).max(200).nullable(),
    calendarFilterMode: z.enum(['include', 'exclude']),
    syncWindowDays: z.number().int().min(1).max(60),
    jobIntervalMinutes: z.number().int().min(1).max(60),
  })
  .partial();

const templateBody = z.object({
  name: z.string().trim().min(1, 'Name is required').max(200),
  eventType: z.enum(EVENT_TYPES),
  body: z.string().min(1, 'Body is required').max(2000),
  isActive: z.boolean().optional(),
  isReplyTemplate: z.boolean().optional(),
  replyType: z.enum(REPLY_TYPES).nullable().optional(),
  priority: z.number().int().optional(),
});

const ruleBody = z.object({
  eventType: z.enum(EVENT_TYPES),
  offsetHours: z.number().int().min(0).max(24 * 60),
  offsetMinutes: z.number().int().min(0).max(59 * 60).optional(),
  isActive: z.boolean().optional(),
  templateId: z.string().nullable().optional(),
});

const eventBody = z.object({
  rawTitle: z.string().trim().min(1, 'Title is required').max(500),
  rawDescription: z.string().max(10_000).nullable().optional(),
  rawLocation: z.string().max(1000).nullable().optional(),
  eventStart: z.string().refine((v) => !Number.isNaN(new Date(v).getTime()), 'Invalid date'),
});

async function ruleTemplateOk(db: Db, templateId: string | null | undefined) {
  if (!templateId) return;
  const [t] = await db.select({ id: smsTemplates.id }).from(smsTemplates).where(eq(smsTemplates.id, templateId));
  if (!t) throw badRequest('That template does not exist.');
}

const OPTED_OUT = 'This phone number is on the opt-out list.';

export function autosmsRoutes(db: Db) {
  const r = Router();
  r.use(async (_req, _res, next) => {
    try {
      await ensureSeeded(db);
      next();
    } catch (e) {
      next(e);
    }
  });

  r.get('/health', view, (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  // Settings (SMS-055)
  // @mcp autosms_status
  r.get('/settings', view, async (_req, res) => {
    res.json(settingsView(await ensureSettings(db)));
  });

  r.patch('/settings', manage, async (req, res) => {
    const data = parseBody(settingsPatch, req);
    res.json(settingsView(await updateSettings(db, data)));
  });

  // Templates (SMS-038)
  // @mcp autosms_status autosms_preview
  r.get('/templates', view, async (_req, res) => {
    res.json(await listTemplates(db));
  });

  r.post('/templates', edit, async (req, res) => {
    const data = parseBody(templateBody, req);
    const [row] = await db.insert(smsTemplates).values(data).returning();
    res.json(row);
  });

  r.patch('/templates/:id', edit, async (req, res) => {
    const data = parseBody(templateBody.partial(), req);
    const [row] = await db.update(smsTemplates).set(data).where(eq(smsTemplates.id, idParam(req))).returning();
    if (!row) throw notFound('Template not found');
    res.json(row);
  });

  r.delete('/templates/:id', edit, async (req, res) => {
    try {
      await db.delete(smsTemplates).where(eq(smsTemplates.id, idParam(req)));
    } catch (err) {
      // As in the app, a template used by a rule, an event or a past message cannot be deleted (the database refuses).
      if ((err as { cause?: { code?: string } }).cause?.code === '23503' || (err as { code?: string }).code === '23503') {
        throw conflict('This template is used by a rule or by past messages, so it cannot be deleted.', 'template_in_use');
      }
      throw err;
    }
    res.json({ success: true });
  });

  // Scheduling rules (SMS-056)
  // @mcp autosms_status
  r.get('/rules', view, async (_req, res) => {
    res.json(await db.select().from(smsRules).orderBy(asc(smsRules.eventType), desc(sql`${smsRules.offsetHours} * 60 + ${smsRules.offsetMinutes}`), sql`${smsRules.id} collate "C"`));
  });

  r.post('/rules', manage, async (req, res) => {
    const body = { ...(req.body ?? {}) };
    if (body.templateId === 'default' || body.templateId === '') body.templateId = null;
    const data = ruleBody.safeParse(body);
    if (!data.success) throw badRequest(data.error.issues[0]?.message ?? 'Invalid rule.', 'invalid_body');
    await ruleTemplateOk(db, data.data.templateId);
    const [row] = await db.insert(smsRules).values(data.data).returning();
    res.json(row);
  });

  r.patch('/rules/:id', manage, async (req, res) => {
    const body = { ...(req.body ?? {}) };
    if (body.templateId === 'default' || body.templateId === '') body.templateId = null;
    const data = ruleBody.partial().safeParse(body);
    if (!data.success) throw badRequest(data.error.issues[0]?.message ?? 'Invalid rule.', 'invalid_body');
    await ruleTemplateOk(db, data.data.templateId);
    const [row] = await db.update(smsRules).set(data.data).where(eq(smsRules.id, idParam(req))).returning();
    if (!row) throw notFound('Rule not found');
    res.json(row);
  });

  r.delete('/rules/:id', manage, async (req, res) => {
    await db.delete(smsRules).where(eq(smsRules.id, idParam(req)));
    res.json({ success: true });
  });

  // Events (SMS-018..025)
  // @mcp autosms_events autosms_event_status
  r.get('/events', view, async (req, res) => {
    const timeframe = String(req.query.timeframe ?? 'upcoming');
    const where = eventTimeframe(timeframe, now());
    const events = await db.select().from(smsEvents).where(where).orderBy(desc(smsEvents.eventStart), sql`${smsEvents.id} collate "C"`);
    res.json(await withReminderStatus(db,events));
  });

  r.post('/events', edit, async (req, res) => {
    const { rawTitle, rawDescription, rawLocation, eventStart } = parseBody(eventBody, req);
    const parsed = parseEvent(rawTitle, rawDescription || '');
    const [event] = await db.insert(smsEvents).values({
      rawTitle, rawDescription: rawDescription || null, rawLocation: rawLocation || null, ...parsedFields(parsed), eventStart: new Date(eventStart),
      status: excludedAppointment({ rawTitle, rawDescription, rawLocation }) ? 'skipped' : statusFromParse(parsed),
    }).returning();
    res.json(event);
  });

  // @mcp autosms_delivery_check
  r.post('/events/:id/send-now', edit, async (req, res) => {
    const event = await eventById(db, idParam(req));
    if (!event) throw notFound('Event not found');
    const expected = parseBody(z.object({
      expectedStart:z.iso.datetime({offset:true}).optional(), expectedUpdatedAt:z.iso.datetime({offset:true}).optional(),
    }).strict(),req);
    if ((expected.expectedStart && Date.parse(expected.expectedStart) !== event.eventStart.getTime()) ||
        (expected.expectedUpdatedAt && Date.parse(expected.expectedUpdatedAt) !== event.updatedAt.getTime())) {
      throw conflict('This appointment changed. Review the current details before sending.', 'stale_appointment');
    }
    if (excludedAppointment(event)) throw conflict('Auto SMS skips this appointment.', 'excluded_appointment');
    if (!event.phoneNormalized) throw badRequest('No phone number');
    if (await isOptedOut(db, event.phoneNormalized)) throw badRequest(OPTED_OUT, 'opted_out');
    const state = await reminderState(db,event);
    if (state.blocker === 'delivery_unknown' || state.blocker === 'in_progress') throw conflict(SMS_UNCERTAIN, 'delivery_unknown');
    if (state.blocker === 'stale_phone') throw conflict('The appointment phone changed. Review the saved text.', 'stale_phone');
    if (state.blocker || appointmentBlocker(event,now())) {
      throw conflict('This appointment is not eligible for another reminder. Check message history.', state.blocker ?? 'ineligible_appointment');
    }
    const settings = await getSettings(db);
    if (!await calendarEventCurrent(db, event, settings)) {
      throw conflict('Could not verify the current appointment. Refresh Calendar before sending.', 'stale_calendar_event');
    }
    // A-SMS-14: approve the saved text for this occurrence, if any.
    const { waiting } = state;
    const template = waiting ? null : await previewTemplate(db,event);
    if (!waiting && !template) throw badRequest('No template available');
    const body = waiting ? waiting.body : renderFor(template!.body,event,settings);
    const result = await submitReminder(db,event,{templateId:waiting ? waiting.templateId : template!.id, body, sendOffset:'manual'},
      {manual:true, waiting},settings,now());
    if (!result) throw conflict('The appointment changed or a reminder was already claimed. Check message history.', 'reminder_unavailable');
    if (result.status === 'dry_run') return res.json({success:true,dryRun:true,body});
    if (result.status === 'held') return res.json({success:false,held:true,error:result.reason});
    if (result.status === 'failed' && result.uncertain) return res.json({success:false,uncertain:true,error:SMS_UNCERTAIN});
    res.json({success:result.status === 'sent',error:result.status === 'failed' ? result.error : undefined});
  });

  // SMS-016 (API only, kept as an admin endpoint)
  r.post('/events/reparse-all', manage, async (_req, res) => {
    const events = await db.select().from(smsEvents);
    let updated = 0;
    for (const event of events) {
      const parsed = parseEvent(event.rawTitle, event.rawDescription || '');
      await updateEvent(db, event.id, {
        ...parsedFields(parsed), phone: parsed.phone || event.phone, phoneNormalized: parsed.phoneNormalized || event.phoneNormalized,
      });
      updated++;
    }
    res.json({ updated });
  });

  // @mcp autosms_preview
  r.get('/events/:id/preview', view, async (req, res) => {
    const event = await eventById(db, idParam(req));
    if (!event) throw notFound('Event not found');
    const settings = await getSettings(db);
    const template = await previewTemplate(db, event);
    if (!template) throw badRequest('No matching template found');
    res.json({ to: event.phoneNormalized, from: clicksendConfig().from, templateName: template.name, body: renderFor(template.body, event, settings) });
  });

  r.delete('/events/:id', edit, async (req, res) => {
    await deleteEvents(db, [idParam(req)]);
    res.json({ success: true });
  });

  r.post('/events/:id/skip', edit, async (req, res) => {
    const event = await updateEvent(db, idParam(req), { status: 'skipped' });
    if (!event) throw notFound('Event not found');
    res.json(event);
  });

  // Messages (SMS-050, SMS-051, SMS-020)
  // @mcp autosms_history
  r.get('/messages', view, async (_req, res) => {
    const rows = await db.select().from(smsMessages).orderBy(desc(smsMessages.createdAt), sql`${smsMessages.id} collate "C"`);
    res.json(rows.map(messageView));
  });

  // @mcp autosms_history
  r.get('/messages/event/:eventId', view, async (req, res) => {
    res.json((await messagesForEvent(db, idParam(req, 'eventId'))).map(messageView));
  });

  // SMS-017 (API only)
  r.post('/parse-test', view, async (req, res) => {
    const { title, description } = parseBody(z.object({ title: z.string().max(500).optional(), description: z.string().max(10_000).optional() }), req);
    res.json(parseEvent(title || '', description || ''));
  });

  // SMS-053: a real test text (A-SMS-07: not to an opted-out number). Held while ProTech OS texting is off.
  r.post('/test-sms', manage, async (req, res) => {
    const { phone } = parseBody(z.object({ phone: z.string().trim().max(40).optional() }), req);
    if (!phone) return res.status(400).json({ success: false, error: 'Phone number is required' });
    if (!clicksendConfigured()) {
      return res.status(400).json({ success: false, error: 'ClickSend keys are not set. Ben adds CLICKSEND_USERNAME and CLICKSEND_API_KEY in the ProTech OS settings (Vercel).' });
    }
    if (await isOptedOut(db, phone)) return res.status(400).json({ success: false, error: OPTED_OUT });
    const settings = await getSettings(db);
    const testBody = `Test SMS from ${settings?.companyName || 'ProTech Audio & Video'}. Your SMS system is working!`;
    const outcome = await claimAndSend(db, { phone, body: testBody, dedupeKey: `test:${phone}:${Date.now()}` }, null);
    const result = outcome!.result;
    if (result.status === 'sent') return res.json({ success: true, messageId: result.messageId });
    return res.json({ success: false, held: result.status === 'held', error: result.status === 'held' ? result.reason : result.error });
  });

  // SMS-054 (API only)
  // @mcp autosms_check_setup
  r.post('/clicksend/validate', manage, async (_req, res) => {
    res.json(await validateCredentials());
  });

  // SMS-028 (API only)
  r.post('/scheduler/run', manage, async (_req, res) => {
    const { eligibleIds } = await refreshCalendar(db);
    res.json(await runScheduler(db, eligibleIds));
  });

  // Stats (SMS-018), counted in the database (A-SMS-25)
  // @mcp autosms_status
  r.get('/stats', view, async (_req, res) => {
    res.json(await eventStats(db, now()));
  });

  // Opt-outs (SMS-049); stored normalized so the scheduler finds them (A-SMS-05)
  // @mcp autosms_event_status
  r.get('/opt-outs', view, async (_req, res) => {
    res.json(await db.select().from(smsOptOuts).orderBy(desc(smsOptOuts.createdAt), sql`${smsOptOuts.id} collate "C"`));
  });

  r.post('/opt-outs', edit, async (req, res) => {
    const { phone, reason } = parseBody(z.object({ phone: z.string().trim().min(1, 'Phone number is required').max(40), reason: z.string().max(200).nullable().optional() }), req);
    const normalized = normalizePhone(phone);
    if (!normalized) throw badRequest('Enter a full phone number (10 digits).', 'invalid_phone');
    const [row] = await db.insert(smsOptOuts).values({ phone: normalized, reason: reason ?? null }).onConflictDoNothing().returning();
    res.json(row ?? (await db.select().from(smsOptOuts).where(eq(smsOptOuts.phone, normalized)))[0]);
  });

  r.delete('/opt-outs/:id', manage, async (req, res) => {
    await db.delete(smsOptOuts).where(eq(smsOptOuts.id, idParam(req)));
    res.json({ success: true });
  });

  // Google Calendar (SMS-010, SMS-011): the calendar connected in Admin → Integrations (D-44).
  // @mcp autosms_status
  r.get('/calendar/status', view, async (_req, res) => {
    const connected = await isCalendarConnected(db);
    const settings = await getSettings(db);
    const connection = await getConnection(db);
    res.json({
      connected,
      message: connected ? null : NOT_CONNECTED_STATUS,
      account: connection?.googleEmail ?? null,
      managedIn: CALENDAR_SETTINGS_PATH,
      syncEnabled: settings?.calendarSyncEnabled || false,
      selectedCalendars: settings?.calendarIds || [],
      lastSyncAt: settings?.lastSyncAt || null,
    });
  });

  r.get('/calendar/list', view, async (_req, res) => {
    res.json(await listCalendars(db));
  });

  // @mcp autosms_calendar_refresh
  r.post('/calendar/sync', edit, async (_req, res) => {
    res.json(await syncCalendarEvents(db, true));
  });

  return r;
}

// ---------------------------------------------------------------------------------------------------------
// Inbound replies from ClickSend (SMS-043..048)
// ---------------------------------------------------------------------------------------------------------

export function classifyReply(smsBody: string): 'yes' | 'no' | 'stop' | 'unknown' {
  const text = smsBody.trim().toUpperCase();
  if (['YES', 'Y', 'CONFIRM', 'CONFIRMED', 'OK', 'OKAY'].includes(text)) return 'yes';
  if (['NO', 'N', 'RESCHEDULE', 'CANCEL'].includes(text)) return 'no';
  if (['STOP', 'UNSUBSCRIBE', 'OPTOUT', 'OPT-OUT', 'OPT OUT'].includes(text)) return 'stop';
  return 'unknown';
}

// Legacy callbacks identify only the sender. A supplied outbound ID must agree
// with the single eligible reminder, never override an ambiguous history.
async function replyCandidate(db: Db, phone: string, originalId: unknown, lock = false) {
  const query = db
    .select({ event: smsEvents, messageId: smsMessages.id, key: smsMessages.dedupeKey,
      status: smsMessages.status, acceptedAt: smsMessages.sentAt, reference: smsMessages.providerMessageId })
    .from(smsMessages)
    .innerJoin(smsEvents, eq(smsEvents.id, smsMessages.eventId))
    .where(and(
      eq(smsMessages.phone, phone), eq(smsMessages.direction, 'outbound'), isNotNull(smsMessages.dedupeKey),
      sql`${smsMessages.dedupeKey} not like 'test:%'`, sql`${smsMessages.dedupeKey} not like 'missed:%'`, gt(smsEvents.eventStart, now()),
    ))
    .orderBy(asc(smsEvents.id), asc(smsMessages.id))
    .limit(2);
  const [row, other] = await (lock ? query.for('update') : query);
  if (!row || other || !['sent', 'delivered'].includes(row.status) || !row.acceptedAt || !row.reference?.trim()) return null;
  if (originalId !== undefined && originalId !== row.reference) return null;
  const { event } = row;
  if (event.phoneNormalized !== phone || excludedAppointment(event) ||
      !['sent', 'confirmed', 'reschedule_requested'].includes(event.status)) return null;
  // Current reminders and legacy manual/rule keys share this exact prefix.
  const prefix = dedupeKeyFor(event, '');
  if (!row.key?.startsWith(prefix) || !/^[^:]+$/.test(row.key.slice(prefix.length))) return null;
  return row;
}

const inboundBody = z.object({
  from: z.string().trim().min(1).max(40),
  body: z.string().min(1).max(2000),
  message_id: z.union([z.string(), z.number()]).optional(),
  // Malformed references prevent linking, but must never discard a STOP.
  original_message_id: z.unknown().optional(),
});

export function autosmsWebhookRoutes(db: Db) {
  const r = Router();
  r.use(express.json({ limit: '100kb' }), express.urlencoded({ extended: false, limit: '100kb' }));

  // @mcp skip Only authenticated inbound ClickSend callbacks can record client replies.
  r.post('/clicksend/:secret', async (req, res) => {
    const secret = env().AUTOSMS_WEBHOOK_SECRET;
    if (!secret) throw notFound();
    if (!safeEqual(sha256(String(req.params.secret)), sha256(secret))) throw forbidden();
    await ensureSeeded(db);

    const parsed = inboundBody.safeParse(req.body ?? {});
    if (!parsed.success) throw badRequest('Missing from or body');
    const { from, body: smsBody, original_message_id: originalId } = parsed.data;
    const providerId = parsed.data.message_id !== undefined ? String(parsed.data.message_id) : null;
    const normalized = normalizePhone(from);
    const phone = normalized ?? from;
    const replyType = classifyReply(smsBody);

    // A-SMS-06: a ClickSend retry of the same message is answered once.
    if (providerId) {
      const [seen] = await db.select({ id: smsInboundMessages.id }).from(smsInboundMessages).where(eq(smsInboundMessages.messageId, providerId));
      if (seen) return res.json({ success: true });
    }

    // Calendar can change between syncs. Never hold a database lock during
    // that lookup, and never make an opt-out depend on Calendar availability.
    const candidate = normalized && (replyType === 'yes' || replyType === 'no') && !await isOptedOut(db, phone)
      ? await replyCandidate(db, phone, originalId) : null;
    const settings = candidate ? await getSettings(db) : undefined;
    const verified = candidate && await calendarEventCurrent(db, candidate.event, settings);
    const saved = await db.transaction(async tx => {
      const current = normalized && (verified || replyType === 'stop') ? await replyCandidate(tx, phone, originalId, true) : null;
      const match = replyType === 'stop' || (current && isDeepStrictEqual(current, candidate) &&
        !await isOptedOut(tx, phone) && isDeepStrictEqual(settings, await getSettings(tx))) ? current : null;
      const eventId = match?.event.id ?? null;
      const [inbound] = await tx.insert(smsInboundMessages).values({
        phone, body: smsBody, replyType, matchedEventId: eventId, matchedMessageId: match?.messageId ?? null, processed: true, messageId: providerId,
      }).onConflictDoNothing().returning();
      if (!inbound) return null;
      const [logged] = await tx.insert(smsMessages).values({ phone, direction: 'inbound', body: smsBody, status: 'delivered', eventId }).returning();
      if (replyType === 'stop') {
        await tx.insert(smsOptOuts).values({ phone, reason: 'STOP reply' }).onConflictDoNothing();
      }
      const status = replyType === 'stop' ? 'opted_out' : replyType === 'yes' ? 'confirmed' : 'reschedule_requested';
      const changed = match && match.event.status !== status ? await updateEvent(tx, match.event.id, { status }) : null;
      return { inbound, logged: logged!, event: match?.event, changed };
    });
    if (!saved) return res.json({ success: true });
    await recordOnTimeline(db, saved.event, saved.logged);
    const matchedEvent = saved.changed;
    if ((replyType === 'yes' || replyType === 'no') && matchedEvent) {
      await notifyReply(db, {
        inboundId: saved.inbound.id, clientName: matchedEvent.fullName || matchedEvent.firstName || null, phone, eventTitle: matchedEvent.rawTitle,
        eventStart: new Date(matchedEvent.eventStart), replyType, replyBody: smsBody, timezone: settings?.defaultTimezone,
      });
      await autoReply(db, matchedEvent, replyType, phone, settings);
    }
    res.json({ success: true });
  });
  return r;
}

/** SMS-047: the YES / NO reply template goes back at once, also in Manual Approval mode (open question 7, as the app does). */
async function autoReply(db: Db, event: SmsEvent, replyType: 'yes' | 'no', phone: string, settings: SmsSettings | undefined) {
  const templates = await listTemplates(db);
  const replyTemplate = templates.find((t) => t.isActive && t.isReplyTemplate && t.replyType === replyType);
  if (!replyTemplate) return;
  if (await isOptedOut(db, phone)) return; // A-SMS-07
  if (event.phoneNormalized !== phone || !isDeepStrictEqual(event, await eventById(db, event.id)) ||
      !isDeepStrictEqual(settings, await getSettings(db))) return;
  const body = renderFor(replyTemplate.body, event, settings);
  const base = { eventId: event.id, templateId: replyTemplate.id, phone, body };
  if (!settings?.globalSendEnabled || settings?.sendMode === 'dry_run') {
    await db.insert(smsMessages).values({ ...base, direction: 'outbound', status: 'dry_run', sentAt: null });
    return;
  }
  const outcome = await claimAndSend(db, base, event);
  if (outcome && outcome.result.status !== 'sent') log(`Auto-reply for event ${event.id}: ${outcome.result.status}`, 'webhook');
}

