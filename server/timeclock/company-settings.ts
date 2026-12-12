// Company-wide Timeclock settings (audit A-TCK-09, picked by Ben in section 3). In the Replit app the Settings
// page's "company" switches (Slack alerts, reminder times, drive time allowance) only changed the signed-in
// admin's own user row, while clock events, reminders and payroll read each technician's row (and reminder
// times "the first admin found"). Here they are real company settings, kept in app_settings.
//  - Until they are first saved, each falls back to the first admin's row: exactly what the app used, so data
//    copied from Replit behaves the same.
//  - Drive time allowance: saving it also sets every employee's own allowance, which payroll reads (TCK-100);
//    a worker's own allowance can still be changed afterwards with the bots' update_user tool (TCK-158).
//  - A worker's own notify* flags still apply on top (they were never shown on a screen).
import { eq, sql } from "drizzle-orm";
import { users } from "@shared/schema/timeclock";
import { db } from "./db";
import { storage } from "./storage";

export interface CompanySettings {
  notifyClockEvents: boolean;
  notifyReminders: boolean;
  notifyApprovals: boolean;
  notifyCalendarDigest: boolean;
  notifyDriveAlerts: boolean;
  clockInReminderTime: string;
  clockOutReminderTime: string;
  driveTimeAllowance: number;
  /** On-site, service-call and consultation clock-ins need a project (plan 5.7 labor variance; default on, MNY-054). */
  requireProjectForJobs: boolean;
}

const KEYS: Record<keyof CompanySettings, string> = {
  notifyClockEvents: "company:notify-clock-events",
  notifyReminders: "company:notify-reminders",
  notifyApprovals: "company:notify-approvals",
  notifyCalendarDigest: "company:notify-calendar-digest",
  notifyDriveAlerts: "company:notify-drive-alerts",
  clockInReminderTime: "company:clock-in-reminder-time",
  clockOutReminderTime: "company:clock-out-reminder-time",
  driveTimeAllowance: "company:drive-time-allowance",
  requireProjectForJobs: "company:require-project-for-jobs",
};

async function firstAdminRow() {
  const [admin] = await db.select().from(users).where(eq(users.role, "admin")).orderBy(sql`${users.username} collate "C"`).limit(1);
  return admin;
}

export async function getCompanySettings(): Promise<CompanySettings> {
  const admin = await firstAdminRow();
  const read = async (key: keyof CompanySettings) => storage.getAppSetting(KEYS[key]);
  const bool = async (key: keyof CompanySettings, fallback: boolean | null | undefined) => {
    const v = await read(key);
    return v === null ? fallback ?? true : v === "true";
  };
  const allowance = await read("driveTimeAllowance");
  return {
    notifyClockEvents: await bool("notifyClockEvents", admin?.notifyClockEvents),
    notifyReminders: await bool("notifyReminders", admin?.notifyReminders),
    notifyApprovals: await bool("notifyApprovals", admin?.notifyApprovals),
    notifyCalendarDigest: await bool("notifyCalendarDigest", admin?.notifyCalendarDigest),
    notifyDriveAlerts: await bool("notifyDriveAlerts", admin?.notifyDriveAlerts),
    clockInReminderTime: (await read("clockInReminderTime")) ?? admin?.clockInReminderTime ?? "09:00",
    clockOutReminderTime: (await read("clockOutReminderTime")) ?? admin?.clockOutReminderTime ?? "17:00",
    driveTimeAllowance: allowance !== null ? Number(allowance) : admin?.driveTimeAllowance ?? 45,
    requireProjectForJobs: (await read("requireProjectForJobs")) !== "false",
  };
}

export async function setCompanySettings(patch: Partial<CompanySettings>): Promise<void> {
  for (const [key, value] of Object.entries(patch) as Array<[keyof CompanySettings, unknown]>) {
    if (value === undefined) continue;
    await storage.setAppSetting(KEYS[key], String(value));
  }
  if (patch.driveTimeAllowance !== undefined) {
    await db.update(users).set({ driveTimeAllowance: patch.driveTimeAllowance }).where(eq(users.employmentType, "employee"));
  }
}
