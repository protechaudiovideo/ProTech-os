// Timeclock's background work as ProTech OS jobs (audit A-TCK-10; plan §5). On Replit these were in-process
// timers (every minute, hourly, daily) with "already sent today" markers in memory. Here Vercel Cron runs
// them (vercel.json) and the "send once" markers live in the database: notification dedupe keys and, for the
// overtime watch, the app's own app_settings claim.
//  - timeclock-minute (every minute): daily clock-in/clock-out reminders, follow-up reminders (every 5 min),
//    drive time alerts (every 15 min) and delivery of the time-change audit outbox (the app polled every 15 s).
//  - timeclock-overtime-watch (hourly): the 32-hour warning, on the one overtime rule (D-12).
//  - timeclock-paychecks (daily): automatic next paychecks, caught up period by period (audit A-TCK-29).
//  - timeclock-calendar-digest (weekdays 7 AM Eastern): today's events from the Google Calendar connected in
//    Admin → Integrations (D-44), filtered as in the app, as a Time Clock notification (TCK-156).
import crypto from "node:crypto";
import { registerJob } from "../platform/jobs";
import { easternParts, payrollDateRange } from "@shared/timeclock/payroll-period";
import { computeCurrentWeeklyBillableMinutes, getOvertimeWeekRange } from "@shared/timeclock/weekly-hours";
import { isEmployee, receivesWorkerReminders } from "@shared/timeclock/worker-policy";
import type { User } from "@shared/schema/timeclock";
import { storage } from "./storage";
import { generateNextPaycheck } from "./payroll";
import { getCompanySettings } from "./company-settings";
import { drainTimeChangeAudits } from "./time-change-audit";
import {
  formatDailyClockInReminder,
  formatDailyClockOutReminder,
  formatDailyCalendarDigest,
  formatDriveTimeAlert,
  formatFollowUpClockInReminder,
  formatFollowUpClockOutReminder,
  formatOvertimeWarning,
} from "./notify-format";
import { sendCalendarDigestToSlack, sendClocktrackSlackNotification, sendOvertimeSlackNotification } from "./notifications";
import { reminderActionToken } from "./signing";
import { CALENDAR_NOT_CONNECTED, digestOwner, easternDay, filterDigestEvents, getTodayEvents } from "./google-calendar";
import { calendarConnected, getConnection } from "../integrations/calendar";
import { db } from "./db";
import { onProposalAccepted } from "../proposals/os/accepted";
import { syncProjectDirectory } from "./project-directory";

onProposalAccepted(async () => { await syncProjectDirectory(); });

/** Who paycheck auto-generation records as the creator (audit A-TCK-29: was whichever admin came first). */
export const SYSTEM_ACTOR_ID = "system";

function parseTimeString(timeStr: string): { hour: number; minute: number } {
  const [h, m] = timeStr.split(':').map(Number);
  return { hour: h!, minute: m! };
}

// Within the app's 2-minute window after the configured time.
function isTimeMatch(estHour: number, estMinute: number, configuredTime: string): boolean {
  const { hour, minute } = parseTimeString(configuredTime);
  return estHour === hour && estMinute >= minute && estMinute < minute + 2;
}

function minutesSinceMidnight(configuredTime: string): number {
  const { hour, minute } = parseTimeString(configuredTime);
  return hour * 60 + minute;
}

function timeLabel(configured: string): string {
  const { hour, minute } = parseTimeString(configured);
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

const nameOf = (u: User) => u.displayName || `${u.firstName} ${u.lastName}`;

/** The reminder page in Timeclock for a worker's buttons (the Slack buttons, D-16). */
async function reminderPage(kind: "clock-in" | "clock-out" | "drive", user: User, now: Date): Promise<string> {
  const params = new URLSearchParams({ kind, userId: user.id });
  if (kind === "clock-in") {
    params.set("snooze", await reminderActionToken("snooze-clock-in", user.id, now));
    params.set("dayOff", await reminderActionToken("day-off", user.id, now));
  } else if (kind === "clock-out") {
    params.set("snooze", await reminderActionToken("snooze-clock-out", user.id, now));
    params.set("dayOff", await reminderActionToken("day-off", user.id, now));
  } else {
    params.set("clockOut", await reminderActionToken("drive-clock-out", user.id, now));
  }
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
  const currentMinutes = hour * 60 + minute;
  const company = await getCompanySettings();

  const allUsers = await storage.getAllUsers(); // active only
  const reminderUsers = allUsers.filter((u) => receivesWorkerReminders(u) && (u.role === 'technician' || u.role === 'manager'));
  // Filter out muted users (muted for the day by admin)
  const activeUsers = reminderUsers.filter((u) => !u.remindersMutedUntil || new Date(u.remindersMutedUntil) <= now);
  const recipientsOf = (users: User[]) => users.map((u) => u.coreUserId).filter((id): id is string => !!id);

  // Daily clock-in reminder - one notification at the company time for all technicians (ProTech OS: the
  // clocktrack channel → each technician who gets reminders, once a day by dedupe key).
  const globalClockInTime = company.clockInReminderTime;
  const globalClockOutTime = company.clockOutReminderTime;
  if (isTimeMatch(hour, minute, globalClockInTime)) {
    const label = timeLabel(globalClockInTime);
    await sendClocktrackSlackNotification(formatDailyClockInReminder(label), {
      kind: "daily-clock-in-reminder", onlyTo: recipientsOf(reminderUsers), url: "/timeclock", dedupeKey: `timeclock:daily-clock-in:${todayKey}`,
    });
    log.push(`daily clock-in reminder ${label}`);
  }
  if (isTimeMatch(hour, minute, globalClockOutTime)) {
    const label = timeLabel(globalClockOutTime);
    await sendClocktrackSlackNotification(formatDailyClockOutReminder(label), {
      kind: "daily-clock-out-reminder", onlyTo: recipientsOf(reminderUsers), url: "/timeclock", dedupeKey: `timeclock:daily-clock-out:${todayKey}`,
    });
    log.push(`daily clock-out reminder ${label}`);
  }

  const usersWithReminders = company.notifyReminders
    ? activeUsers.filter((u) => u.followUpReminders && u.notifyReminders !== false)
    : [];
  const bucket5 = `${todayKey}-${hour}-${Math.floor(minute / 5)}`;

  // Follow-up clock-in reminders: every 5 min after the company clock-in time until 4 hours later.
  const clockInMinutes = minutesSinceMidnight(globalClockInTime);
  if (currentMinutes >= clockInMinutes + 5 && currentMinutes <= clockInMinutes + 240) {
    for (const user of usersWithReminders) {
      if (user.clockInReminderSnoozedUntil && new Date(user.clockInReminderSnoozedUntil) > now) continue;
      if (await storage.getActiveShiftForUser(user.id)) continue;
      const message = formatFollowUpClockInReminder(nameOf(user));
      await sendClocktrackSlackNotification(message, {
        kind: "follow-up-clock-in", alsoNotify: [user.coreUserId], url: await reminderPage("clock-in", user, now),
        dedupeKey: `timeclock:follow-up-in:${bucket5}:${user.id}`,
      });
      log.push(`follow-up clock-in ${nameOf(user)}`);
    }
  }

  // Follow-up clock-out reminders: every 5 min after the clock-out time until 4 hours later.
  // ProTech OS: the company clock-out time (the app read each technician's own, which no screen could set).
  const clockOutMinutes = minutesSinceMidnight(globalClockOutTime);
  if (currentMinutes >= clockOutMinutes && currentMinutes <= clockOutMinutes + 240) {
    for (const user of usersWithReminders) {
      if (user.clockOutReminderSnoozedUntil && new Date(user.clockOutReminderSnoozedUntil) > now) continue;
      if (!await storage.getActiveShiftForUser(user.id)) continue;
      const message = formatFollowUpClockOutReminder(nameOf(user));
      await sendClocktrackSlackNotification(message, {
        kind: "follow-up-clock-out", alsoNotify: [user.coreUserId], url: await reminderPage("clock-out", user, now),
        dedupeKey: `timeclock:follow-up-out:${bucket5}:${user.id}`,
      });
      log.push(`follow-up clock-out ${nameOf(user)}`);
    }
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
          url: isActiveDriveShift ? await reminderPage("drive", user, now) : "/timeclock",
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

/**
 * Automatic next paychecks for employee technicians/managers with a rate who already have a paycheck.
 * ProTech OS (audit A-TCK-29): every ended period is created in one run (the app made one per day), the
 * creator is the fixed "system" actor, and one worker's refusal (overlap) does not stop the others.
 */
export async function autoGeneratePaychecks(): Promise<string[]> {
  const log: string[] = [];
  const technicians = (await storage.getAllUsers()).filter(u => isEmployee(u) && (u.role === 'technician' || u.role === 'manager') && u.hourlyRate);
  for (const tech of technicians) {
    for (let i = 0; i < 60; i++) {
      let paycheck;
      try {
        paycheck = await generateNextPaycheck(tech.id, SYSTEM_ACTOR_ID);
      } catch (error) {
        log.push(`${nameOf(tech)}: ${error instanceof Error ? error.message : String(error)}`);
        break;
      }
      if (!paycheck) break;
      log.push(`Auto-generated paycheck for ${nameOf(tech)}: ${paycheck.totalMinutes} min, $${paycheck.totalPay.toFixed(2)}`);
    }
  }
  return log;
}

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
