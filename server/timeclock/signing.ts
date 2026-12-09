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

/**
 * A reminder button's token (audit A-TCK-18): one per action and worker, valid until the end of the Eastern
 * day it was made (as the app's links were), compared in constant time.
 */
export async function reminderActionToken(action: ReminderAction, userId: string, now = new Date()): Promise<string> {
  const expiresAt = endOfEasternDay(now).getTime();
  const mac = createHmac("sha256", await signingSecret()).update(`${action}:${userId}:${expiresAt}`).digest("base64url");
  return `${expiresAt}.${mac}`;
}

export async function validReminderActionToken(action: string, userId: string, token: string, now = new Date()): Promise<boolean> {
  if (!(REMINDER_ACTIONS as readonly string[]).includes(action) || typeof token !== "string") return false;
  const [expires, mac] = token.split(".");
  const expiresAt = Number(expires);
  if (!mac || !Number.isSafeInteger(expiresAt) || expiresAt < now.getTime()) return false;
  const expected = createHmac("sha256", await signingSecret()).update(`${action}:${userId}:${expiresAt}`).digest("base64url");
  return safeCompare(mac, expected);
}
