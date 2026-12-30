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
import { recordMissedReminder, submitReminder } from './outbound';
import { withReminderStatus } from './reads';
import { env, outboundEnabled } from '../env';
import { approvedAppointment } from './appointments';
import { excludedAppointment } from './exclusions';

export interface SchedulerResult {
  processed: number;
  /** Provider accepted the request. Delivery and the customer's reply are separate. */
  sent: number;
  dryRun: number;
  queued: number;
  uncertain: number;
  errors: number;
  held: number;
  missed: number;
}

export function schedulerSummary(r: SchedulerResult) {
  return `${r.processed} ${r.processed === 1 ? 'event' : 'events'}, ${r.sent} accepted, ${r.dryRun} simulated, ` +
    `${r.queued} awaiting approval, ${r.held} held, ${r.uncertain} uncertain, ${r.errors} ${r.errors === 1 ? 'error' : 'errors'}, ${r.missed} missed`;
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
  const result: SchedulerResult = { processed: 0, sent: 0, dryRun: 0, queued: 0, uncertain: 0, errors: 0, held: 0, missed: 0 };
  const settings = await getSettings(db);
  if (!settings) return result;

  const activeRules = (await db.select().from(smsRules)).filter((r) => r.isActive);
  if (activeRules.length === 0) return result;

  const at = now();
  const events = await withReminderStatus(db, await upcomingEvents(db, settings.syncWindowDays, at));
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
      if (!event.deliveryStatus) result.held++;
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
    // A recorded attempt (including a simulation) already owns this start time.
    // Switching modes neither retries the reminder nor creates a missed notice.
    if (event.deliveryStatus && event.deliveryStatus !== 'missed') continue;

    const applicableRules = activeRules.filter((r) => r.eventType === event.eventType || r.eventType === 'unknown');
    if (applicableRules.length === 0) {
      log(`  [${who}] Skipped — no matching rules for type "${event.eventType}"`, 'scheduler');
      continue;
    }

    if (env().VERCEL_ENV === 'production' && !outboundEnabled() && settings.globalSendEnabled && settings.sendMode === 'auto'
      && !await approvedAppointment(db,event,at)) {
      result.held++;
      continue;
    }
    for (const rule of applicableRules) {
      const offsetMs = (rule.offsetHours * 60 + rule.offsetMinutes) * 60 * 1000;
      const sendTime = new Date(new Date(event.eventStart).getTime() - offsetMs);
      // "Background Job Interval" only sets how early a text may go (A-SMS-16: the job itself runs every 10 minutes).
      const toleranceMs = (settings.jobIntervalMinutes || 10) * 60 * 1000;
      const windowStart = new Date(sendTime.getTime() - toleranceMs);
      const windowEnd = new Date(sendTime.getTime() + 60 * 60 * 1000);
      const sendOffset = `${rule.offsetHours}h${rule.offsetMinutes}m`;
      const template = pickTemplate(templates, event, rule);

      if (at < windowStart) {
        log(`  [${who}] Not yet — sends in ${((sendTime.getTime() - at.getTime()) / 3600000).toFixed(1)}h`, 'scheduler');
        continue;
      }
      if (at > windowEnd) {
        // A-SMS-13: the window closed without a text (quiet hours, or the event was added too late). Recorded once,
        // under its own key so it never blocks a text for this rule.
        const missed = await recordMissedReminder(db, event, rule, {
          templateId: template?.id ?? null, body: template ? renderFor(template.body, event, settings) : '',
          sendOffset, scheduledAt: sendTime,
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
      switch (outcome.status) {
        case 'sent': result.sent++; break;
        case 'dry_run': result.dryRun++; break;
        case 'queued': result.queued++; break;
        case 'held': result.held++; break;
        case 'failed':
          if (outcome.uncertain) result.uncertain++;
          else result.errors++;
          break;
      }
      break; // One confirmation for this occurrence, regardless of how many rules match.
    }
  }

  log(`Scheduler run: ${schedulerSummary(result)}`, 'scheduler');
  return result;
}

export function isInQuietHours(at: Date, settings: Pick<SmsSettings, 'defaultTimezone' | 'quietHoursStart' | 'quietHoursEnd'>): boolean {
  const hour = parseInt(at.toLocaleString('en-US', { timeZone: settings.defaultTimezone || 'America/New_York', hour: 'numeric', hour12: false }), 10) % 24;
  const start = settings.quietHoursStart;
  const end = settings.quietHoursEnd;
  if (start > end) return hour >= start || hour < end;
  return hour >= start && hour < end;
}
