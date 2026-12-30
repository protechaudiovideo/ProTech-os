// Separate, default-off production release for scheduled calendar reminders.
// This never enables the general delivery channel, Send Now or arbitrary phone numbers.
import { asc } from 'drizzle-orm';
import { smsRules, smsTemplates, type SmsEvent, type SmsSettings } from '@shared/schema';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { sha256 } from '../lib/crypto';
import { getJobHealth } from '../platform/jobs';
import { getSettings } from './core';

export async function appointmentRelease(db: Db, at: Date) {
  const [settings, rules, templates, schedules] = await Promise.all([
    getSettings(db), db.select().from(smsRules).orderBy(asc(smsRules.id)),
    db.select().from(smsTemplates).orderBy(asc(smsTemplates.id)), getJobHealth(db),
  ]);
  const job = schedules.find(j => j.name === 'autosms-scheduler');
  const cfg = env();
  const fingerprint = sha256(JSON.stringify({
    settings: settings && { ...settings, lastSyncAt: null },
    rules, templates, sender: cfg.CLICKSEND_FROM, account: cfg.CLICKSEND_USERNAME,
  }));
  const from = cfg.AUTOSMS_APPOINTMENTS_FROM;
  const cutoff = from && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(from) ? Date.parse(from) : NaN;
  const blockers: string[] = [];
  if (cfg.VERCEL_ENV !== 'production') blockers.push('production_only');
  if (outboundEnabled()) blockers.push('shared_delivery_enabled');
  if (!cfg.CLICKSEND_USERNAME?.trim() || !cfg.CLICKSEND_API_KEY?.trim() || !/^\+[1-9]\d{7,14}$/.test(cfg.CLICKSEND_FROM ?? ''))
    blockers.push('provider_or_sender_missing');
  if (!cfg.AUTOSMS_WEBHOOK_SECRET) blockers.push('reply_secret_missing');
  if (!settings?.calendarSyncEnabled || !settings.calendarIds?.length || !settings.calendarFilters?.some(value => value.trim()) ||
      settings.calendarFilterMode !== 'include') blockers.push('calendar_scope_missing');
  if (!settings?.globalSendEnabled || settings.sendMode !== 'auto') blockers.push('auto_off');
  if (!job?.active) blockers.push('schedule_inactive');
  if (!Number.isFinite(cutoff) || cutoff > at.getTime()) blockers.push('handoff_pending');
  if (cfg.AUTOSMS_APPROVED_CONFIG !== fingerprint) blockers.push('configuration_unapproved');
  return { active: blockers.length === 0, blockers, fingerprint, cutoff, job };
}

export function coveredVisit(event: SmsEvent, settings: SmsSettings, cutoff: number, leadMinutes: number) {
  // Do not claim a visit whose earliest possible reminder window belongs to the old sender.
  return !!event.calendarEventId && !!event.calendarId && !!settings.calendarIds?.includes(event.calendarId)
    && !event.templateOverrideId && event.eventType !== 'unknown' && /^\+1\d{10}$/.test(event.phoneNormalized ?? '')
    && event.eventStart.getTime() - (leadMinutes + settings.jobIntervalMinutes) * 60000 >= cutoff;
}

// A digest approval covers the actual current sender, selected calendars, text
// bodies and timing. Recompute immediately before dispatch as well as at job start.
export async function approvedAppointment(db: Db, event: SmsEvent, at: Date) {
  const { active, cutoff } = await appointmentRelease(db, at);
  if (!active) return false;
  const settings = await getSettings(db);
  const rules = (await db.select().from(smsRules)).filter(r =>
    r.isActive && (r.eventType === 'unknown' || r.eventType === event.eventType));
  return !!settings && rules.length > 0 && coveredVisit(event, settings, cutoff,
    Math.max(...rules.map(r => r.offsetHours * 60 + r.offsetMinutes)));
}
