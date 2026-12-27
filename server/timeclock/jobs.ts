// Timeclock's background work as ProTech OS jobs (audit A-TCK-10; plan §5). On Replit these were in-process
// timers (every minute, hourly, daily) with "already sent today" markers in memory. Here Vercel Cron runs
// them (vercel.json) and the "send once" markers live in the database: notification dedupe keys and, for the
// overtime watch, the app's own app_settings claim.
//  - timeclock-minute (every minute): individual arrival and long-day reminders,
//    drive time alerts (every 15 min) and delivery of the time-change audit outbox (the app polled every 15 s).
//  - timeclock-overtime-watch (hourly): the 32-hour warning, on the one overtime rule (D-12).
//  - timeclock-paychecks (daily): refresh configured drafts for review.
//  - timeclock-calendar-digest (weekdays 7 AM Eastern): today's events from the Google Calendar connected in
//    Admin → Integrations (D-44), filtered as in the app, as a Time Clock notification (TCK-156).
import crypto from "node:crypto";
import { registerJob } from "../platform/jobs";
import { easternParts, payrollDateRange } from "@shared/timeclock/payroll-period";
import { computeCurrentWeeklyBillableMinutes, getOvertimeWeekRange } from "@shared/timeclock/weekly-hours";
import { receivesWorkerReminders } from "@shared/timeclock/worker-policy";
import type { User } from "@shared/schema/timeclock";
import { storage } from "./storage";
import { refreshPayRuns } from "./pay-runs";
import { getCompanySettings } from "./company-settings";
import { drainTimeChangeAudits } from "./time-change-audit";
import {
  formatDailyCalendarDigest,
  formatDriveTimeAlert,
  formatOvertimeWarning,
} from "./notify-format";
import { sendCalendarDigestToSlack, sendClocktrackSlackNotification, sendOvertimeSlackNotification } from "./notifications";
import { reminderActionToken } from "./signing";
import { sendRoutineReminders } from "./routine-reminders";
import { CALENDAR_NOT_CONNECTED, digestOwner, easternDay, filterDigestEvents, getTodayEvents } from "./google-calendar";
import { calendarConnected, getConnection } from "../integrations/calendar";
import { db } from "./db";
import { onProposalAccepted } from "../proposals/os/accepted";
import { syncProjectDirectory } from "./project-directory";

onProposalAccepted(async () => { await syncProjectDirectory(); });

const nameOf = (u: User) => u.displayName || `${u.firstName} ${u.lastName}`;

async function driveReminderPage(user: User, now: Date, entryId: string): Promise<string> {
  const params = new URLSearchParams({ kind: "drive", userId: user.id,
    clockOut: await reminderActionToken("drive-clock-out", user.id, now, entryId) });
  return `/timeclock/reminder?${params.toString()}`;
}

/** One pass of the app's every-minute reminder timer, for the Eastern time `now`. */
export async function runReminderTick(now: Date = new Date()): Promise<string[]> {
  const log: string[] = [];
  const et = easternParts(now);
  const isWeekday = et.weekday >= 1 && et.weekday <= 5;
  if (!isWeekday) return log;
  const todayKey = et.dateKey;
  const hour = et.hour;
  const minute = et.minute;
  const company = await getCompanySettings();

  const allUsers = await storage.getAllUsers(); // active only
  const unmuted = allUsers.filter(u => receivesWorkerReminders(u) && (!u.remindersMutedUntil || u.remindersMutedUntil <= now));
  const activeUsers = unmuted.filter(u => u.role === "technician" || u.role === "manager");
  if (company.notifyReminders) {
    const routine = [...activeUsers, ...unmuted.filter(u => u.role === "project_manager")];
    log.push(...await sendRoutineReminders(routine, now, company.clockOutReminderTime));
  }

  // Drive time monitoring once per 15-minute slot: 3+ hours of drive time today, once per worker per day.
  const driveSlot = `${todayKey}-${hour}-${Math.floor(minute / 15)}`;
  const lastDriveSlot = await storage.getAppSetting("timeclock-job:drive-check-slot");
  if (lastDriveSlot !== driveSlot && company.notifyDriveAlerts) {
    await storage.setAppSetting("timeclock-job:drive-check-slot", driveSlot);
    const dayStart = payrollDateRange(todayKey, todayKey);
    for (const user of activeUsers) {
      const activeShift = await storage.getActiveShiftForUser(user.id);
      const todayEntries = await storage.getTimeEntriesForUserInPeriod(user.id, dayStart.start, dayStart.end);
      let driveMinutesToday = 0;
      for (const entry of todayEntries) {
        if (entry.locationType === "drive" && entry.clockOutTime) {
          const dur = (new Date(entry.clockOutTime).getTime() - new Date(entry.clockInTime).getTime()) / 60000;
          driveMinutesToday += dur - (entry.breakMinutes || 0);
        }
      }
      if (activeShift && activeShift.locationType === "drive") {
        const activeDur = (now.getTime() - new Date(activeShift.clockInTime).getTime()) / 60000;
        driveMinutesToday += activeDur - (activeShift.breakMinutes || 0);
      }
      if (driveMinutesToday >= 180 && user.notifyDriveAlerts !== false) {
        const isActiveDriveShift = !!activeShift && activeShift.locationType === "drive";
        const message = formatDriveTimeAlert(nameOf(user), driveMinutesToday);
        await sendClocktrackSlackNotification(message, {
          kind: "drive-time-alert", alsoNotify: [user.coreUserId],
          url: isActiveDriveShift ? await driveReminderPage(user, now, activeShift.id) : "/timeclock",
          dedupeKey: `timeclock:drive-alert:${todayKey}:${user.id}`,
        });
        log.push(`drive alert ${nameOf(user)} ${Math.round(driveMinutesToday)} min`);
      }
    }
  }
  return log;
}

/** The app's hourly overtime watch, on the one overtime rule: Sunday–Saturday weeks, drive rule, open shift counted. */
export async function checkWeeklyOvertime(now: Date = new Date()): Promise<string[]> {
  const log: string[] = [];
  const { start, end, weekKey } = getOvertimeWeekRange(now);
  const users = (await storage.getAllUsers()).filter(
    (user) => receivesWorkerReminders(user) && user.role === "technician",
  );
  for (const user of users) {
    // The app's marker key format, with the Sunday week key now (D-12).
    const alertKey = `overtime-warning:32:${weekKey}:${user.id}`;
    const entries = await storage.getTimeEntriesForUserInPeriod(user.id, start, new Date(end.getTime() - 1));
    const billableMinutes = computeCurrentWeeklyBillableMinutes(entries, user.driveTimeAllowance ?? 45, now);
    if (billableMinutes < 32 * 60) continue;

    const claimValue = `pending:${crypto.randomUUID()}`;
    const claimed = await storage.claimAppSetting(alertKey, claimValue, new Date(now.getTime() - 10 * 60_000));
    if (!claimed) continue;
    const name = nameOf(user);
    const sent = await sendOvertimeSlackNotification(formatOvertimeWarning(name, billableMinutes), {
      dedupeKey: `timeclock:overtime-watch:${weekKey}:${user.id}`,
    });
    if (sent) {
      await storage.completeAppSettingClaim(alertKey, claimValue, JSON.stringify({ sentAt: now.toISOString(), billableMinutes }));
      log.push(`overtime watch ${name} ${billableMinutes} min`);
    } else {
      await storage.releaseAppSettingClaim(alertKey, claimValue);
    }
  }
  return log;
}

/** Prepare drafts only. No provider, approval or history writes. */
export const autoGeneratePaychecks = refreshPayRuns;

/** The calendars the digest reads, as in the app (TCK-156). */
export const DIGEST_CALENDAR_WORDS = ["ProTech", "Vital"];

/**
 * Today's digest from the connected Google Calendar: calendars named "ProTech" / "Vital", minus events with an
 * excluded guest, "install" titles and internal meetings. Sent as a Time Clock notification (D-16), so nothing leaves
 * ProTech OS. `manual` is the Settings page's "Send to Slack" button (sent again on each press).
 */
export async function sendCalendarDigest(now: Date = new Date(), opts: { manual?: boolean } = {}): Promise<{ sent: boolean; eventCount: number; message: string }> {
  if (!(await calendarConnected(db))) return { sent: false, eventCount: 0, message: CALENDAR_NOT_CONNECTED };
  const owner = await digestOwner();
  const connection = await getConnection(db);
  const events = filterDigestEvents(await getTodayEvents(DIGEST_CALENDAR_WORDS, now), owner?.digestExcludedEmails ?? [], connection?.googleEmail ?? null);
  const name = owner ? nameOf(owner) : "Ben";
  const day = easternDay(now);
  const sent = await sendCalendarDigestToSlack(formatDailyCalendarDigest(events, name), {
    url: "/timeclock/calendar",
    ...(opts.manual ? {} : { dedupeKey: `timeclock:calendar-digest:${day.dateKey}` }),
  });
  return { sent, eventCount: events.length, message: `Digest sent: ${events.length} event${events.length === 1 ? "" : "s"}.` };
}

/** The 7 AM weekday digest (TCK-156), when the company switch "Calendar Digest" is on. */
export async function runCalendarDigest(now: Date = new Date()): Promise<string> {
  const et = easternParts(now);
  if (et.hour !== 7 || et.weekday < 1 || et.weekday > 5) return "Not 7 AM on a weekday in Eastern time.";
  if (!(await getCompanySettings()).notifyCalendarDigest) return "The calendar digest is switched off in Time Clock settings.";
  try {
    return (await sendCalendarDigest(now)).message;
  } catch (err) {
    return `Calendar could not be read: ${err instanceof Error ? err.message : String(err)}`;
  }
}

registerJob({
  name: "timeclock-minute",
  schedule: "* * * * *",
  leaseSeconds: 55,
  async run({ log }) {
    for (const line of await runReminderTick()) log(line);
    const delivered = await drainTimeChangeAudits();
    const sync = await syncProjectDirectory();
    if (sync.linked || sync.created) log(`Timeclock directory: ${sync.linked} linked, ${sync.created} created`);
    if (delivered) log(`time-change audit: ${delivered} delivered`);
  },
});

registerJob({
  name: "timeclock-overtime-watch",
  schedule: "13 * * * *",
  leaseSeconds: 600,
  async run({ log }) {
    for (const line of await checkWeeklyOvertime()) log(line);
  },
});

registerJob({
  name: "timeclock-paychecks",
  schedule: "23 9 * * *",
  leaseSeconds: 600,
  async run({ log }) {
    for (const line of await autoGeneratePaychecks()) log(line);
  },
});

registerJob({
  name: "timeclock-calendar-digest",
  // 7 AM Eastern is 11:00 or 12:00 UTC depending on daylight saving; the job checks the Eastern hour.
  schedule: "0 11,12 * * 1-5",
  leaseSeconds: 120,
  async run() {
    return runCalendarDigest();
  },
});
