// Timeclock's Slack posts become ProTech OS notifications (D-10, D-16): same trigger, same wording, in the app
// and pushed to phones. Nothing is sent to Slack. Who gets them:
//  - the app's main channel (clock events, time-change requests) and the overtime and #timeclock-changes
//    channels → the people with Timeclock manage (the app's admins);
//  - the "clocktrack" channel (daily reminders, follow-ups, drive alerts, snooze / day-off confirmations) →
//    the worker it is about, plus the Timeclock managers who read that channel.
// Slack buttons (Snooze, Day Off, Clock Out Now) become a link to the Timeclock reminder page, where the
// action is confirmed with a POST (audit A-TCK-18).
import { notify } from "../platform/notifications";
import { db } from "./db";
import type { SlackMessage } from "./notify-format";
import { timeclockManagerIds } from "./protech-auth";

/** Slack mrkdwn → plain text: *bold*, :emoji: codes and <url|label> links. */
export function plainText(value: string): string {
  return value
    .replace(/<([^|>]+)\|([^>]+)>/g, "$2")
    .replace(/:[a-z0-9_+-]+:\s?/g, "")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .trim();
}

/** Title (first line of the message) and body (the rest of its blocks), without Slack markup. */
export function messageParts(message: SlackMessage): { title: string; body: string } {
  const lines: string[] = [];
  for (const block of message.blocks ?? []) {
    if (block?.type === "section" && block.text?.text) lines.push(block.text.text);
    if (block?.type === "section" && Array.isArray(block.fields)) for (const f of block.fields) lines.push(f.text);
    if (block?.type === "context" && Array.isArray(block.elements)) for (const e of block.elements) if (e.text) lines.push(e.text);
  }
  const all = plainText(lines.length ? lines.join("\n") : message.text).split("\n").map((l) => l.trim()).filter(Boolean);
  const title = plainText(message.text).split("\n")[0]!.trim();
  const body = all.filter((l, i) => !(i === 0 && l === title)).join("\n");
  return { title: title.slice(0, 200), body };
}

export interface TimeclockNotifyOptions {
  kind: string;
  preferenceKind?: "clock-request";
  /** Path inside ProTech OS, e.g. /timeclock/admin/requests */
  url?: string;
  /** Extra recipients besides the Timeclock managers (ProTech OS user ids). */
  alsoNotify?: Array<string | null | undefined>;
  /** Only these recipients (no managers). */
  onlyTo?: Array<string | null | undefined>;
  dedupeKey?: string;
  data?: Record<string, unknown>;
}

/** Test hook: everything Timeclock hands to notify(), in order. */
export const sentForTests: Array<{ userIds: string[]; kind: string; title: string; body: string; url?: string }> = [];

/** A "<path|label>" link inside ProTech OS in the message (e.g. "Review and approve"), if any. */
function linkedPath(message: SlackMessage): string | undefined {
  const all = JSON.stringify(message);
  return /<(\/timeclock[^|>]*)\|/.exec(all)?.[1];
}

export async function sendTimeclockNotification(message: SlackMessage, opts: TimeclockNotifyOptions): Promise<boolean> {
  try {
    opts = { ...opts, url: opts.url ?? linkedPath(message) };
    const recipients = new Set<string>();
    if (opts.onlyTo) {
      for (const id of opts.onlyTo) if (id) recipients.add(id);
    } else {
      for (const id of await timeclockManagerIds()) recipients.add(id);
      for (const id of opts.alsoNotify ?? []) if (id) recipients.add(id);
    }
    const { title, body } = messageParts(message);
    const userIds = [...recipients];
    if (process.env.NODE_ENV === "test") sentForTests.push({ userIds, kind: opts.kind, title, body, url: opts.url });
    if (!userIds.length) return true;
    await notify(db, { userIds, module: "timeclock", kind: opts.kind, preferenceKind: opts.preferenceKind, title, body, url: opts.url ?? "/timeclock", data: opts.data, dedupeKey: opts.dedupeKey });
    return true;
  } catch (error) {
    console.error("[timeclock] Notification failed:", error instanceof Error ? error.message : error);
    return false;
  }
}

// The app's sender names, so routes.ts reads as before.

/** The app's main Slack channel (SLACK_WEBHOOK_URL): clock events and time-change requests. */
export function sendSlackNotification(message: SlackMessage, opts: Partial<TimeclockNotifyOptions> = {}) {
  return sendTimeclockNotification(message, { kind: "clock-event", ...opts });
}

/** The app's "clocktrack" Slack channel: reminders and their confirmations. */
export function sendClocktrackSlackNotification(message: SlackMessage, opts: Partial<TimeclockNotifyOptions> = {}) {
  return sendTimeclockNotification(message, { kind: "reminder", ...opts });
}

/** The app's overtime channel (SLACK_OVERTIME_CHANNEL_ID). */
export function sendOvertimeSlackNotification(message: SlackMessage, opts: Partial<TimeclockNotifyOptions> = {}) {
  return sendTimeclockNotification(message, { kind: "overtime-watch", url: "/timeclock/admin/reports", ...opts });
}

/** The app's calendar digest channel (SLACK_CALENDAR_WEBHOOK_URL). */
export function sendCalendarDigestToSlack(message: SlackMessage, opts: Partial<TimeclockNotifyOptions> = {}) {
  return sendTimeclockNotification(message, { kind: "calendar-digest", ...opts });
}
