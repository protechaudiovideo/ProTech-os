// Auto SMS shared pieces: settings and seed data, template choice, rendering, deleting events, and what happens
// around a text (customer timeline, team notifications). Ported from protech-auto-sms `server/storage.ts`,
// `server/seed.ts`, `server/scheduler.ts` (findTemplate) and `server/slack.ts`.
import { asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import {
  smsEvents, smsInboundMessages, smsMessages, smsRules, smsSettings, smsTemplates, users,
  type SmsEvent, type SmsEventStatus, type SmsMessage, type SmsRule, type SmsSettings, type SmsTemplate,
} from '@shared/schema';
import { SMS_UNCERTAIN, smsOutcome } from '@shared/autosms/delivery';
import { conflict } from '../lib/http';
import { formatPhone } from '@shared/autosms/format';
import type { Db } from '../db';
import { loadPrincipal } from '../access/permissions';
import { notify } from '../platform/notifications';
import { matchCustomer } from '../crm/matching';
import { addTimeline } from '../crm/timeline';
import type { ParsedEvent } from './parser';
import { renderTemplate } from './parser';

export type Conn = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

export function log(message: string, source = 'autosms') {
  const time = new Date().toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });
  // Phones and names stay out of the logs (A-SMS-03); callers pass ids and counts.
  if (process.env.NODE_ENV !== 'test') console.log(`${time} EST [${source}] ${message}`);
}

// ---------------------------------------------------------------------------------------------------------
// Settings and seed data (SMS-039..041, SMS-055, SMS-061)
// ---------------------------------------------------------------------------------------------------------

export async function getSettings(db: Conn): Promise<SmsSettings | undefined> {
  const [row] = await db.select().from(smsSettings).orderBy(asc(smsSettings.id)).limit(1);
  return row;
}

/** `GET /api/settings` created the row with defaults when it was missing. */
export async function ensureSettings(db: Db): Promise<SmsSettings> {
  await ensureSeeded(db);
  const existing = await getSettings(db);
  if (existing) return existing;
  const [created] = await db.insert(smsSettings).values({}).returning();
  return created!;
}

export async function updateSettings(db: Conn, data: Partial<typeof smsSettings.$inferInsert>): Promise<SmsSettings> {
  const existing = await getSettings(db);
  if (existing) {
    const [updated] = await db.update(smsSettings).set(data).where(eq(smsSettings.id, existing.id)).returning();
    return updated!;
  }
  const [created] = await db.insert(smsSettings).values(data).returning();
  return created!;
}

let seeded: Promise<void> | undefined;

/**
 * The app seeded an empty database on start and re-added the Service Call defaults on every start (SMS-061,
 * open question 6: kept). ProTech OS has no long-running start, so this runs once per server instance, on the
 * first Auto SMS request or job run.
 */
export function ensureSeeded(db: Db): Promise<void> {
  seeded ??= seedData(db).catch((err) => {
    seeded = undefined;
    throw err;
  });
  return seeded;
}

/** Test hook: the next request seeds again (as after a restart). */
export function resetAutosmsSeed() {
  seeded = undefined;
}

export async function seedData(db: Db) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('autosms-seed'))`);
    if (await getSettings(tx)) {
      await ensureServiceCallDefaults(tx);
      return;
    }
    await updateSettings(tx, {
      companyName: 'ProTech Audio & Video', senderName: 'Ben', defaultTimezone: 'America/New_York', globalSendEnabled: false, sendMode: 'dry_run',
      quietHoursStart: 21, quietHoursEnd: 8, syncWindowDays: 14, jobIntervalMinutes: 10,
    });
    // clock_timestamp(), not the transaction's now(): templates with the same priority list in the order they were
    // made, as in the app (side-by-side check, Dec 10).
    const template = async (v: typeof smsTemplates.$inferInsert) =>
      (await tx.insert(smsTemplates).values({ ...v, createdAt: sql`clock_timestamp()` }).returning())[0]!;
    const consult = await template({
      name: 'Consultation Confirmation', eventType: 'consultation', isActive: true, isReplyTemplate: false, priority: 10,
      body: 'Hi {first_name}, this is {sender_name} from {company_name}. Just confirming your consultation on {date} at {time}. Please reply YES to confirm or NO if you need to reschedule. Thanks!',
    });
    const meeting = await template({
      name: 'Meeting Confirmation', eventType: 'meeting', isActive: true, isReplyTemplate: false, priority: 10,
      body: 'Hi {first_name}, {sender_name} here from {company_name}. Confirming our meeting on {date} at {time}. Reply YES to confirm or NO to reschedule. See you soon!',
    });
    const project = await template({
      name: 'Project Confirmation', eventType: 'project', isActive: true, isReplyTemplate: false, priority: 10,
      body: "Hi {first_name}, this is {sender_name} from {company_name}. We're scheduled to begin your project on {date} at {time}. Please reply YES to confirm or NO if you need to reschedule. Looking forward to it!",
    });
    await template({
      name: 'Reschedule Follow-Up', eventType: 'consultation', isActive: true, isReplyTemplate: true, replyType: 'no', priority: 5,
      body: "Hi {first_name}, thanks for letting us know. We'll reach out shortly to reschedule your appointment. - {sender_name}, {company_name}",
    });
    await template({
      name: 'Confirmation Received', eventType: 'consultation', isActive: true, isReplyTemplate: true, replyType: 'yes', priority: 5,
      body: 'Thanks {first_name}! Your appointment is confirmed. See you on {date} at {time}. - {sender_name}, {company_name}',
    });
    // A-SMS-15 (one text per appointment, as the app behaves since 2026-04-24): the seed no longer adds the
    // 2-hour consultation rule, which could never fire after the 24-hour text.
    await tx.insert(smsRules).values([
      { eventType: 'consultation', offsetHours: 24, offsetMinutes: 0, isActive: true, templateId: consult.id },
      { eventType: 'meeting', offsetHours: 24, offsetMinutes: 0, isActive: true, templateId: meeting.id },
      { eventType: 'project', offsetHours: 24, offsetMinutes: 0, isActive: true, templateId: project.id },
    ]);
    await ensureServiceCallDefaults(tx);
    // The Replit seed's five demonstration events are not created (A-SMS-28).
  });
}

async function ensureServiceCallDefaults(db: Conn) {
  const settings = await getSettings(db);
  if (settings) {
    const filters = settings.calendarFilters || [];
    if (!filters.some((filter) => filter.toLowerCase().trim() === 'service call')) {
      await updateSettings(db, { calendarFilters: [...filters, 'Service Call'] });
    }
  }
  const templates = await db.select().from(smsTemplates);
  let serviceTemplate = templates.find((t) => t.eventType === 'service_call' && !t.isReplyTemplate);
  if (!serviceTemplate) {
    [serviceTemplate] = await db.insert(smsTemplates).values({
      createdAt: sql`clock_timestamp()`,
      name: 'Service Call Confirmation', eventType: 'service_call', isActive: true, isReplyTemplate: false, priority: 10,
      body: "Hi {first_name}, this is {sender_name} from {company_name}. We're scheduled for your service call tomorrow, {date}, between {time_window}. Please reply YES to confirm or NO if you need to reschedule.",
    }).returning();
  }
  const rules = await db.select().from(smsRules);
  if (!rules.some((r) => r.eventType === 'service_call')) {
    await db.insert(smsRules).values({ eventType: 'service_call', offsetHours: 24, offsetMinutes: 0, isActive: true, templateId: serviceTemplate!.id });
  }
}

// ---------------------------------------------------------------------------------------------------------
// Templates, rendering, statuses (A-SMS-12, A-SMS-26)
// ---------------------------------------------------------------------------------------------------------

/** Templates, highest priority first (the app's order), then oldest first so ties are stable. */
export function listTemplates(db: Conn): Promise<SmsTemplate[]> {
  return db.select().from(smsTemplates).orderBy(desc(smsTemplates.priority), asc(smsTemplates.createdAt), sql`${smsTemplates.id} collate "C"`);
}

/** The rule a manual send or preview stands in for: the event's first active rule (longest offset first). */
export function firstRuleFor(rules: SmsRule[], event: SmsEvent): SmsRule | null {
  const applicable = rules
    .filter((r) => r.isActive && (r.eventType === event.eventType || r.eventType === 'unknown'))
    .sort((a, b) => b.offsetHours * 60 + b.offsetMinutes - (a.offsetHours * 60 + a.offsetMinutes));
  return applicable[0] ?? null;
}

/**
 * One template choice for the scheduler, Send Now and Preview (A-SMS-12): the event's override (if active) →
 * the rule's template (if active) → the highest-priority active confirmation template for the event type →
 * the highest-priority active "Any Type" confirmation template (protech-auto-sms `findTemplate`).
 */
export function pickTemplate(templates: SmsTemplate[], event: SmsEvent, rule: SmsRule | null): SmsTemplate | null {
  if (event.templateOverrideId) {
    const override = templates.find((t) => t.id === event.templateOverrideId && t.isActive);
    if (override) return override;
  }
  if (rule?.templateId) {
    const ruleTemplate = templates.find((t) => t.id === rule.templateId && t.isActive);
    if (ruleTemplate) return ruleTemplate;
  }
  const byPriority = (a: SmsTemplate, b: SmsTemplate) => b.priority - a.priority;
  const matching = templates.filter((t) => t.isActive && !t.isReplyTemplate && t.eventType === event.eventType).sort(byPriority);
  if (matching.length > 0) return matching[0]!;
  const fallback = templates.filter((t) => t.isActive && !t.isReplyTemplate && t.eventType === 'unknown').sort(byPriority);
  return fallback[0] ?? null;
}

/** The one render call every path uses (the app copied this block four times; the reply path left out notes). */
export function renderFor(body: string, event: SmsEvent, settings: SmsSettings | undefined): string {
  return renderTemplate(body, {
    firstName: event.firstName || undefined,
    lastName: event.lastName || undefined,
    fullName: event.fullName || undefined,
    eventType: event.eventType,
    eventStart: new Date(event.eventStart),
    timezone: settings?.defaultTimezone,
    companyName: settings?.companyName,
    senderName: settings?.senderName,
    location: event.rawLocation || undefined,
    address: event.address || undefined,
    notes: event.notes || undefined,
  });
}

/** missing_phone, unknown_type or ready, from a parse (the app copied this three times). */
export function statusFromParse(parsed: Pick<ParsedEvent, 'phoneNormalized' | 'eventType'>): SmsEventStatus {
  if (!parsed.phoneNormalized) return 'missing_phone';
  if (parsed.eventType === 'unknown') return 'unknown_type';
  return 'ready';
}

export function parsedFields(parsed: ParsedEvent) {
  return {
    firstName: parsed.firstName, lastName: parsed.lastName, fullName: parsed.fullName, phone: parsed.phone, phoneNormalized: parsed.phoneNormalized,
    eventType: parsed.eventType, address: parsed.address, notes: parsed.notes,
  };
}

export const dedupeKeyFor = (event: Pick<SmsEvent, 'id'|'calendarEventId'|'eventStart'>, suffix: string) =>
  `${event.calendarEventId || event.id}:${new Date(event.eventStart).toISOString()}:${suffix}`;

export async function updateEvent(db: Conn, id: string, data: Partial<typeof smsEvents.$inferInsert>) {
  const [row] = await db.update(smsEvents).set({ ...data, updatedAt: new Date() }).where(eq(smsEvents.id, id)).returning();
  return row;
}

/** Deletes events with their messages; their inbound rows are kept but unlinked (`storage.deleteEvent`, batched: A-SMS-25). */
export async function deleteEvents(db: Db, ids: string[]) {
  if (!ids.length) return;
  await db.transaction(async (tx) => {
    // Deletion followed by a calendar refresh must not erase an unresolved claim.
    await tx.select({id:smsEvents.id}).from(smsEvents).where(inArray(smsEvents.id,ids)).for('update');
    const messages = await tx.select({id:smsMessages.id,status:smsMessages.status,errorDetails:smsMessages.errorDetails,
      direction:smsMessages.direction}).from(smsMessages).where(inArray(smsMessages.eventId,ids));
    if (messages.some(m => m.direction === 'outbound' && (m.status === 'sending' || smsOutcome(m) === 'unknown'))) {
      throw conflict(SMS_UNCERTAIN, 'delivery_unknown');
    }
    const msgIds = messages.map(m => m.id);
    if (msgIds.length) await tx.update(smsInboundMessages).set({ matchedMessageId: null }).where(inArray(smsInboundMessages.matchedMessageId, msgIds));
    await tx.update(smsInboundMessages).set({ matchedEventId: null }).where(inArray(smsInboundMessages.matchedEventId, ids));
    await tx.delete(smsMessages).where(inArray(smsMessages.eventId, ids));
    await tx.delete(smsEvents).where(inArray(smsEvents.id, ids));
  });
}

// ---------------------------------------------------------------------------------------------------------
// Around a text: customer timeline (plan §3, Q10) and team notifications (D-16, replaces Slack)
// ---------------------------------------------------------------------------------------------------------

/**
 * A text that reached the client (sent) or came from them goes on the customer's timeline when the event's phone,
 * or name + address, clearly matches one ProTech OS customer. Otherwise it is left unmatched.
 */
export async function recordOnTimeline(db: Db, event: SmsEvent | undefined | null, message: SmsMessage) {
  if (!event) return;
  if (message.direction === 'outbound' && message.status !== 'sent') return;
  try {
    const m = await matchCustomer(db, { phone: event.phoneNormalized || event.phone, name: event.fullName, address1: event.address });
    if (m.status !== 'matched') return;
    await addTimeline(db, {
      customerId: m.customerId, kind: 'text', module: 'autosms', sourceRef: `autosms:message:${message.id}`,
      title: message.direction === 'outbound' ? `Text sent: ${event.rawTitle}` : `Text received: ${event.rawTitle}`,
      body: message.body, occurredAt: message.sentAt ?? message.createdAt,
    });
  } catch (err) {
    log(`Timeline entry failed for message ${message.id}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Everyone who can work in Auto SMS (edit or manage) hears about confirmations and reschedule requests. */
async function autosmsPeople(db: Db): Promise<string[]> {
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.isActive, true));
  const out: string[] = [];
  for (const r of rows) {
    const p = await loadPrincipal(db, r.id);
    if (p && atLeast(p.access.autosms ?? 'none', 'edit')) out.push(p.userId);
  }
  return out;
}

function formatEventDate(d: Date, timezone?: string): string {
  try {
    return d.toLocaleString('en-US', { timeZone: timezone || 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
  } catch {
    return d.toLocaleString();
  }
}

/** SMS-048: the Slack alert's content ("Appointment Confirmed" / "Appointment Reschedule Requested"), as a ProTech OS notification. */
export async function notifyReply(
  db: Db,
  data: { inboundId: string; clientName: string | null; phone: string; eventTitle: string; eventStart: Date; replyType: 'yes' | 'no'; replyBody: string; timezone?: string },
) {
  try {
    const statusLabel = data.replyType === 'yes' ? 'Confirmed' : 'Reschedule Requested';
    const clientDisplay = data.clientName || formatPhone(data.phone);
    await notify(db, {
      userIds: await autosmsPeople(db), module: 'autosms', kind: data.replyType === 'yes' ? 'autosms_confirmed' : 'autosms_reschedule',
      title: `Appointment ${statusLabel}`,
      body: `${clientDisplay} - ${data.eventTitle}\nPhone: ${formatPhone(data.phone)}\nDate: ${formatEventDate(data.eventStart, data.timezone)}\nReply received: "${data.replyBody}"`,
      url: '/auto-sms', dedupeKey: `autosms-reply:${data.inboundId}`,
    });
  } catch (err) {
    // Like the Slack call, a failed notification never fails the webhook.
    log(`Notification error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export const eventById = async (db: Conn, id: string) => (await db.select().from(smsEvents).where(eq(smsEvents.id, id)))[0];

export const messagesForEvent = (db: Conn, eventId: string) =>
  db.select().from(smsMessages).where(eq(smsMessages.eventId, eventId)).orderBy(asc(smsMessages.createdAt), sql`${smsMessages.id} collate "C"`);

