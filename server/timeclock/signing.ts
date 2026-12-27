// Signed links and confirmation tokens. The Replit app signed them with SESSION_SECRET; ProTech OS has no
// such setting, so Timeclock keeps its own random signing key in its database (made on first use, never sent
// anywhere, never in code: audit A-TCK-03).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { endOfEasternDay } from "@shared/timeclock/payroll-period";
import { appSettings } from "@shared/schema/timeclock";
import { db } from "./db";
import { storage } from "./storage";

const KEY = "internal:signing-secret";
let cached: string | undefined;

export async function signingSecret(): Promise<string> {
  if (cached) return cached;
  const existing = await storage.getAppSetting(KEY);
  if (existing) return (cached = existing);
  await db.insert(appSettings).values({ key: KEY, value: randomBytes(32).toString("base64url") }).onConflictDoNothing();
  return (cached = (await storage.getAppSetting(KEY))!);
}

/** Test hook: the database is emptied between tests. */
export function resetSigningSecretCache() {
  cached = undefined;
}

export function safeCompare(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export const REMINDER_ACTIONS = ["snooze-clock-in", "snooze-clock-out", "day-off", "drive-clock-out"] as const;
export type ReminderAction = typeof REMINDER_ACTIONS[number];

// Keep existing snooze and day-off links. A drive alert can end work, so
// sign the specific open entry into the same opaque link as well.
function subject(action: string, userId: string, expiresAt: number, drive?: string) {
  return drive ? JSON.stringify([action, userId, expiresAt, drive]) : `${action}:${userId}:${expiresAt}`;
}

export async function reminderActionToken(action: ReminderAction, userId: string, now = new Date(), driveEntryId?: string): Promise<string> {
  if ((action === "drive-clock-out") !== !!driveEntryId) throw new Error("Drive reminders require a specific entry.");
  const expiresAt = endOfEasternDay(now).getTime();
  const drive = driveEntryId ? Buffer.from(driveEntryId).toString("base64url") : undefined;
  const mac = createHmac("sha256", await signingSecret()).update(subject(action, userId, expiresAt, drive)).digest("base64url");
  return drive ? `${expiresAt}.${mac}.${drive}` : `${expiresAt}.${mac}`;
}

// Verify the action, worker and exact drive before looking up any employee.
// Refuse older drive links with no entry on them, even on the day of issue.
export async function readReminderActionToken(action: ReminderAction, userId: string, token: string, now = new Date()) {
  const parts = token.split(".");
  const [expires, mac, drive] = parts;
  const expiresAt = Number(expires);
  if (parts.length !== (action === "drive-clock-out" ? 3 : 2) || (action === "drive-clock-out" && !drive)) return null;
  if (!mac || !Number.isSafeInteger(expiresAt) || expiresAt < now.getTime()) return null;
  const expected = createHmac("sha256", await signingSecret()).update(subject(action, userId, expiresAt, drive)).digest("base64url");
  if (!safeCompare(mac, expected)) return null;
  return { driveEntryId: drive ? Buffer.from(drive, "base64url").toString() : null };
}
