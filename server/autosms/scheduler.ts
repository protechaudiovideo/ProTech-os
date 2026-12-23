// The automatic texts (protech-auto-sms `server/scheduler.ts`, SMS-029..036). Same checks in the same order, with:
//  - claim-before-send so overlapping runs send once (A-SMS-11)
//  - one template choice shared with Send Now and Preview (A-SMS-12)
//  - a "missed" record when a send window passes without a text (A-SMS-13), shown in the logs and event history
//  - opt-outs read once per run (A-SMS-25)
//  - texts that would go out while ProTech OS texting is off are saved as "held" and the event waits as "scheduled"
import { and, asc, gte, lte, sql } from 'drizzle-orm';
import { smsEvents, smsOptOuts, smsRules, type SmsSettings } from '@shared/schema';
import type { Db } from '../db';
import { ensureSeeded, getSettings, listTemplates, log, pickTemplate, renderFor, updateEvent } from './core';
import { submitReminder, insertOnce } from './outbound';
import { excludedAppointment } from './exclusions';

export interface SchedulerResult {
  processed: number;
  sent: number;
  errors: number;
  held: number;
  missed: number;
}

/** Test hook for the clock (the app read `new Date()`). */
let clock = () => new Date();
export function setSchedulerClock(f: (() => Date) | null) {
  clock = f ?? (() => new Date());
}
export const now = () => clock();

export function upcomingEvents(db: Db, windowDays: number, from: Date) {
  const future = new Date(from.getTime() + windowDays * 24 * 60 * 60 * 1000);
  return db.select().from(smsEvents).where(and(gte(smsEvents.eventStart, from), lte(smsEvents.eventStart, future))).orderBy(asc(smsEvents.eventStart), sql`${smsEvents.id} collate "C"`);
}

export async function runScheduler(db: Db, refreshedIds?: ReadonlySet<string>): Promise<SchedulerResult> {
  await ensureSeeded(db);
  const result: SchedulerResult = { processed: 0, sent: 0, errors: 0, held: 0, missed: 0 };
  const settings = await getSettings(db);
  if (!settings) return result;

  const activeRules = (await db.select().from(smsRules)).filter((r) => r.isActive);
  if (activeRules.length === 0) return result;

  const at = now();
  const events = await upcomingEvents(db, settings.syncWindowDays, at);
  const templates = await listTemplates(db);
  const optedOut = new Set((await db.select({ phone: smsOptOuts.phone }).from(smsOptOuts)).map((o) => o.phone));

  for (const event of events) {
    result.processed++;
    const who = event.id;

    if (['skipped', 'opted_out', 'sent', 'confirmed'].includes(event.status)) {
      log(`  [${who}] Skipped — status is ${event.status}`, 'scheduler');
      continue;
    }
    // Also cover appointments saved before these rules, even when calendar sync is off.
    if (excludedAppointment(event)) {
      await updateEvent(db, event.id, { status: 'skipped' });
      continue;
    }
    if (event.calendarEventId !== null && !refreshedIds?.has(event.id)) {
      result.held++;
      continue;
    }
    if (!event.phoneNormalized) {
      log(`  [${who}] Skipped — no phone number`, 'scheduler');
      if (event.status !== 'missing_phone') await updateEvent(db, event.id, { status: 'missing_phone' });
      continue;
    }
    if (event.eventType === 'unknown') {
      log(`  [${who}] Skipped — unknown event type`, 'scheduler');
      if (event.status !== 'unknown_type') await updateEvent(db, event.id, { status: 'unknown_type' });
      continue;
    }
    if (optedOut.has(event.phoneNormalized)) {
      log(`  [${who}] Skipped — phone opted out`, 'scheduler');
      await updateEvent(db, event.id, { status: 'opted_out' });
      continue;
    }

    const applicableRules = activeRules.filter((r) => r.eventType === event.eventType || r.eventType === 'unknown');
    if (applicableRules.length === 0) {
      log(`  [${who}] Skipped — no matching rules for type "${event.eventType}"`, 'scheduler');
      continue;
    }

    for (const rule of applicableRules) {
      const offsetMs = (rule.offsetHours * 60 + rule.offsetMinutes) * 60 * 1000;
      const sendTime = new Date(new Date(event.eventStart).getTime() - offsetMs);
      // "Background Job Interval" only sets how early a text may go (A-SMS-16: the job itself runs every 10 minutes).
      const toleranceMs = (settings.jobIntervalMinutes || 10) * 60 * 1000;
      const windowStart = new Date(sendTime.getTime() - toleranceMs);
      const windowEnd = new Date(sendTime.getTime() + 60 * 60 * 1000);
      const dedupeKey = `${event.calendarEventId || event.id}:${new Date(event.eventStart).toISOString()}:${rule.id}`;
      const sendOffset = `${rule.offsetHours}h${rule.offsetMinutes}m`;
      const template = pickTemplate(templates, event, rule);

      if (at < windowStart) {
        log(`  [${who}] Not yet — sends in ${((sendTime.getTime() - at.getTime()) / 3600000).toFixed(1)}h`, 'scheduler');
        continue;
      }
      if (at > windowEnd) {
        // A-SMS-13: the window closed without a text (quiet hours, or the event was added too late). Recorded once,
        // under its own key so it never blocks a text for this rule.
        const missed = await insertOnce(db, {
          eventId: event.id, templateId: template?.id ?? null, phone: event.phoneNormalized, direction: 'outbound',
          body: template ? renderFor(template.body, event, settings) : '', status: 'missed', sendOffset, dedupeKey: `missed:${dedupeKey}`, scheduledAt: sendTime,
          errorDetails: 'The send window (up to 1 hour after the send time) passed without a text.',
        });
        if (missed) {
          result.missed++;
          log(`  [${who}] Missed — send window passed ${((at.getTime() - sendTime.getTime()) / 3600000).toFixed(1)}h ago`, 'scheduler');
        }
        continue;
      }
      if (isInQuietHours(at, settings)) {
        log(`  [${who}] Delayed — quiet hours active`, 'scheduler');
        continue;
      }
      if (!template) {
        log(`No template found for event ${event.id} type ${event.eventType}`, 'scheduler');
        continue;
      }
      const body = renderFor(template.body, event, settings);
      const outcome = await submitReminder(db,event,{templateId:template.id,body,sendOffset,scheduledAt:sendTime},
        {manual:false,rule},settings,at);
      if (!outcome) continue;
      if (outcome.status === 'held') result.held++;
      else if (outcome.status === 'failed') result.errors++;
      else result.sent++; // Existing scheduler counter includes recorded dry runs and queued approvals.
      break; // One confirmation for this occurrence, regardless of how many rules match.
    }
  }

  log(`Scheduler run: ${result.processed} events, ${result.sent} sent, ${result.errors} errors, ${result.held} held, ${result.missed} missed`, 'scheduler');
  return result;
}

export function isInQuietHours(at: Date, settings: Pick<SmsSettings, 'defaultTimezone' | 'quietHoursStart' | 'quietHoursEnd'>): boolean {
  const hour = parseInt(at.toLocaleString('en-US', { timeZone: settings.defaultTimezone || 'America/New_York', hour: 'numeric', hour12: false }), 10) % 24;
  const start = settings.quietHoursStart;
  const end = settings.quietHoursEnd;
  if (start > end) return hour >= start || hour < end;
  return hour >= start && hour < end;
}
