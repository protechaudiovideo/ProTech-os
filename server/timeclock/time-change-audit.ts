import { randomUUID } from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import {
  appSettings,
  projects,
  timeEntries,
  users,
  type InsertTimeEntry,
  type TimeEntry,
} from "@shared/schema/timeclock";
import { db } from "./db";
import { conflict } from "../lib/http";
import { entrySnapshot, lockActivePunch } from "./punches";
import { sendTimeclockNotification } from "./notifications";

// ProTech OS: the #timeclock-changes Slack channel (hard-coded channel id in the app) becomes a ProTech OS
// notification to the people with Timeclock manage (D-16). The outbox, leases and retries are unchanged;
// the notification is stored once per event (dedupe key), so a retried delivery cannot repeat it.
export const TIME_CHANGE_AUDIT_TIMEZONE = "America/New_York";

const KEY_PREFIX = "time-change-audit:";
const LEASE_MS = 10 * 60_000;
const HEARTBEAT_MS = 60_000;

export type TimeChangeActor = {
  id: string;
  username: string;
  displayName?: string | null;
  role?: string | null;
};

export function sanitizeTimeChangeActor(actor: TimeChangeActor): TimeChangeActor {
  return {
    id: actor.id,
    username: actor.username,
    displayName: actor.displayName ?? null,
    ...(actor.role === undefined ? {} : { role: actor.role }),
  };
}

export type TimeChangeAction = "created" | "updated" | "deleted";

type CanonicalEntry = {
  clockInTime: string;
  clockOutTime: string | null;
  breakStartTime: string | null;
  breakMinutes: number;
  locationType: string;
  projectId: string | null;
  notes: string | null;
  address: string | null;
};

export type TimeChangeAuditEvent = {
  version: 1;
  id: string;
  timeEntryId: string;
  action: TimeChangeAction;
  actor: TimeChangeActor;
  source: string;
  occurredAt: string;
  technician: string;
  before: CanonicalEntry | null;
  after: CanonicalEntry | null;
  beforeProject: string | null;
  afterProject: string | null;
};

type OutboxRecord = {
  event: TimeChangeAuditEvent;
  status: "pending" | "leased" | "delivered";
  attempts: number;
  nextAttemptAt: string;
  leaseToken?: string;
  leaseUntil?: string;
  deliveredAt?: string;
  lastError?: string;
};

export interface TimeChangeAuditDeliveryDependencies {
  claim(now: Date, token: string): Promise<{ key: string; record: OutboxRecord } | null>;
  renew(key: string, token: string, leaseUntil: Date): Promise<boolean>;
  complete(key: string, token: string, deliveredAt: Date): Promise<boolean>;
  fail(key: string, token: string, error: string, nextAttemptAt: Date): Promise<boolean>;
  send(text: string, eventId: string): Promise<void>;
  now(): Date;
  randomId(): string;
  /** Test hooks; production uses the module's ten-minute lease. */
  leaseMs?: number;
  heartbeatMs?: number;
}

const editableFields: Array<{
  key: keyof CanonicalEntry;
  label: string;
}> = [
  { key: "clockInTime", label: "Clock in" },
  { key: "clockOutTime", label: "Clock out" },
  { key: "breakStartTime", label: "Break start" },
  { key: "breakMinutes", label: "Break minutes" },
  { key: "locationType", label: "Location" },
  { key: "projectId", label: "Project" },
  { key: "notes", label: "Notes" },
  { key: "address", label: "Address" },
];

function canonical(entry: TimeEntry): CanonicalEntry {
  return {
    clockInTime: new Date(entry.clockInTime).toISOString(),
    clockOutTime: entry.clockOutTime ? new Date(entry.clockOutTime).toISOString() : null,
    breakStartTime: entry.breakStartTime ? new Date(entry.breakStartTime).toISOString() : null,
    breakMinutes: entry.breakMinutes ?? 0,
    locationType: entry.locationType,
    projectId: entry.projectId ?? null,
    notes: entry.notes ?? null,
    address: entry.address ?? null,
  };
}

function sameValue(left: unknown, right: unknown): boolean {
  return left === right;
}

export function changedTimeEntryFields(
  before: CanonicalEntry | null,
  after: CanonicalEntry | null,
): Array<keyof CanonicalEntry> {
  if (!before || !after) return editableFields.map(field => field.key);
  return editableFields
    .filter(field => !sameValue(before[field.key], after[field.key]))
    .map(field => field.key);
}

function escapeSlackText(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("@", "@\u200b");
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_CHANGE_AUDIT_TIMEZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  }).format(new Date(value));
}

function displayValue(
  key: keyof CanonicalEntry,
  value: CanonicalEntry | null,
  projectName: string | null,
): string {
  if (!value) return "—";
  const raw = value[key];
  if (key === "clockInTime" || key === "clockOutTime" || key === "breakStartTime") {
    return raw ? formatDate(String(raw)) : "—";
  }
  if (key === "projectId") return projectName || (raw ? String(raw) : "—");
  if (raw === null || raw === "") return "—";
  return String(raw);
}

export function formatTimeChangeAuditMessage(event: TimeChangeAuditEvent): string {
  const actor = event.actor.displayName || event.actor.username;
  const changed = changedTimeEntryFields(event.before, event.after);
  const lines = changed.map(key => {
    const metadata = editableFields.find(field => field.key === key)!;
    return `${metadata.label}: ${displayValue(key, event.before, event.beforeProject)} → ${displayValue(key, event.after, event.afterProject)}`;
  });
  return [
    `Time entry ${event.action}`,
    `Actor: ${actor} (${event.actor.username}, ${event.actor.role || "unknown role"}, ID ${event.actor.id})`,
    `Technician: ${event.technician}`,
    ...lines,
    `When: ${formatDate(event.occurredAt)} (${TIME_CHANGE_AUDIT_TIMEZONE})`,
    `Source: ${event.source}`,
    `Time entry ID: ${event.timeEntryId}`,
    `Event ID: ${event.id}`,
  ].map(escapeSlackText).join("\n");
}

async function lookupNames(tx: any, entry: TimeEntry) {
  const [technician] = await tx.select({
    username: users.username,
    displayName: users.displayName,
    firstName: users.firstName,
    lastName: users.lastName,
  }).from(users).where(eq(users.id, entry.userId));
  let projectName: string | null = null;
  if (entry.projectId) {
    const [project] = await tx.select({ name: projects.name })
      .from(projects).where(eq(projects.id, entry.projectId));
    projectName = project?.name || null;
  }
  const technicianName = technician
    ? technician.displayName || `${technician.firstName} ${technician.lastName}`.trim() || technician.username
    : `Unknown technician (${entry.userId})`;
  return { technicianName, projectName };
}

export async function enqueueTimeChange(
  tx: any,
  actor: TimeChangeActor,
  action: TimeChangeAction,
  beforeEntry: TimeEntry | null,
  afterEntry: TimeEntry | null,
  source: string,
) {
  const reference = afterEntry || beforeEntry;
  if (!reference) throw new Error("Audit event requires a time entry");
  const beforeNames = beforeEntry ? await lookupNames(tx, beforeEntry) : null;
  const afterNames = afterEntry ? await lookupNames(tx, afterEntry) : null;
  const event: TimeChangeAuditEvent = {
    version: 1,
    id: randomUUID(),
    timeEntryId: reference.id,
    action,
    // Callers commonly pass a full User object. Structural typing does not
    // remove its password or preferences, so persist an explicit allowlist.
    actor: sanitizeTimeChangeActor(actor),
    source,
    occurredAt: new Date().toISOString(),
    technician: (afterNames || beforeNames)!.technicianName,
    before: beforeEntry ? canonical(beforeEntry) : null,
    after: afterEntry ? canonical(afterEntry) : null,
    beforeProject: beforeNames?.projectName ?? null,
    afterProject: afterNames?.projectName ?? null,
  };
  const record: OutboxRecord = {
    event,
    status: "pending",
    attempts: 0,
    nextAttemptAt: event.occurredAt,
  };
  await tx.insert(appSettings).values({
    key: `${KEY_PREFIX}${event.id}`,
    value: JSON.stringify(record),
    updatedAt: new Date(),
  });
}

export async function auditedCreateTimeEntry(
  actor: TimeChangeActor,
  values: InsertTimeEntry,
  source = "application",
): Promise<TimeEntry> {
  const entry = await db.transaction(async tx => {
    if (values.clockOutTime == null && await lockActivePunch(tx, values.userId)) {
      throw conflict("This worker already has an open shift. Review the timesheet first.");
    }
    const [created] = await tx.insert(timeEntries).values(values).returning();
    await enqueueTimeChange(tx, actor, "created", null, created, source);
    return created;
  });
  triggerTimeChangeAuditDelivery();
  return entry;
}

// An earlier reminder must never clock out a replacement drive or site visit.
// Check and close under the same lock as Switch and the regular clock-out.
export async function auditedDriveClockOut(actor: TimeChangeActor, userId: string, driveEntryId: string) {
  await db.transaction(async tx => {
    const active = await lockActivePunch(tx, userId);
    if (!active || active.id !== driveEntryId || active.locationType !== "drive") {
      throw conflict("That drive has ended or changed. Check your current shift.");
    }
    const clockOutTime = new Date();
    const [closed] = await tx.update(timeEntries).set({
      clockOutTime,
      ...(active.breakStartTime && {
        breakMinutes: (active.breakMinutes ?? 0) + Math.max(0, Math.round((+clockOutTime - +active.breakStartTime) / 60000)),
        breakStartTime: null,
      }),
    }).where(eq(timeEntries.id, active.id)).returning();
    await enqueueTimeChange(tx, actor, "updated", active, closed, "drive_time_alert_clock_out");
  });
  triggerTimeChangeAuditDelivery();
}

export async function auditedUpdateTimeEntry(
  actor: TimeChangeActor,
  expected: TimeEntry,
  updates: Partial<InsertTimeEntry>,
  source = "application",
): Promise<TimeEntry | undefined> {
  const result = await db.transaction(async tx => {
    const { id, userId } = expected;
    // Only reopening an entry can introduce another active shift. Keep a
    // time-only correction on archived history independent of today's roster.
    if (updates.clockOutTime === null && expected.clockOutTime && await lockActivePunch(tx, userId)) {
      throw conflict("This worker already has an open shift. Review the timesheet first.");
    }
    const [before] = await tx.select().from(timeEntries)
      .where(eq(timeEntries.id, id)).for("update");
    if (!before || before.userId !== userId || entrySnapshot(before) !== entrySnapshot(expected)) {
      throw conflict("Time entry changed since it was read. Refresh and retry.");
    }
    const [after] = await tx.update(timeEntries).set(updates)
      .where(eq(timeEntries.id, id)).returning();
    const hasChanges = changedTimeEntryFields(canonical(before), canonical(after)).length > 0;
    if (hasChanges) await enqueueTimeChange(tx, actor, "updated", before, after, source);
    return { entry: after, audited: hasChanges };
  });
  if (result.audited) triggerTimeChangeAuditDelivery();
  return result.entry;
}

export async function auditedDeleteTimeEntry(
  actor: TimeChangeActor,
  expected: TimeEntry,
  source = "application",
): Promise<boolean> {
  const deleted = await db.transaction(async tx => {
    const { id, userId } = expected;
    const [before] = await tx.select().from(timeEntries)
      .where(eq(timeEntries.id, id)).for("update");
    if (!before || before.userId !== userId || entrySnapshot(before) !== entrySnapshot(expected)) {
      throw conflict("Time entry changed after preview. Preview the deletion again.");
    }
    const rows = await tx.delete(timeEntries).where(eq(timeEntries.id, id)).returning();
    if (!rows.length) return false;
    await enqueueTimeChange(tx, actor, "deleted", before, null, source);
    return true;
  });
  if (deleted) triggerTimeChangeAuditDelivery();
  return deleted;
}

function parseRecord(value: string): OutboxRecord | null {
  try {
    const record = JSON.parse(value);
    return record?.event?.id && record?.status ? record : null;
  } catch {
    return null;
  }
}

const databaseDeliveryDependencies: TimeChangeAuditDeliveryDependencies = {
  async claim(now, token) {
    const rows = await db.select().from(appSettings)
      .where(like(appSettings.key, `${KEY_PREFIX}%`));
    for (const row of rows) {
      const record = parseRecord(row.value);
      if (!record || record.status === "delivered") continue;
      const leaseExpired = record.status === "leased"
        && (!record.leaseUntil || new Date(record.leaseUntil) <= now);
      if (record.status !== "pending" && !leaseExpired) continue;
      if (new Date(record.nextAttemptAt) > now) continue;
      const claimed: OutboxRecord = {
        ...record,
        status: "leased",
        leaseToken: token,
        leaseUntil: new Date(now.getTime() + LEASE_MS).toISOString(),
      };
      const updated = await db.update(appSettings).set({
        value: JSON.stringify(claimed),
        updatedAt: now,
      }).where(and(eq(appSettings.key, row.key), eq(appSettings.value, row.value))).returning();
      if (updated.length) return { key: row.key, record: claimed };
    }
    return null;
  },
  async renew(key, token, leaseUntil) {
    return mutateClaim(key, token, record => ({
      ...record,
      leaseUntil: leaseUntil.toISOString(),
    }));
  },
  async complete(key, token, deliveredAt) {
    return mutateClaim(key, token, record => ({
      ...record,
      status: "delivered",
      deliveredAt: deliveredAt.toISOString(),
      leaseToken: undefined,
      leaseUntil: undefined,
      lastError: undefined,
    }));
  },
  async fail(key, token, error, nextAttemptAt) {
    return mutateClaim(key, token, record => ({
      ...record,
      status: "pending",
      attempts: record.attempts + 1,
      nextAttemptAt: nextAttemptAt.toISOString(),
      leaseToken: undefined,
      leaseUntil: undefined,
      lastError: error.slice(0, 500),
    }));
  },
  async send(text, eventId) {
    const lines = text.split("\n");
    const ok = await sendTimeclockNotification({ text: lines[0] ?? "Time entry changed", blocks: [{ type: "section", text: { type: "mrkdwn", text } }] }, {
      kind: "time-change-audit", url: "/timeclock/admin/reports", dedupeKey: `timeclock-change:${eventId}`,
    });
    if (!ok) throw new Error("Notification delivery failed");
  },
  now: () => new Date(),
  randomId: randomUUID,
};

async function mutateClaim(
  key: string,
  token: string,
  transform: (record: OutboxRecord) => OutboxRecord,
): Promise<boolean> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, key));
  if (!row) return false;
  const record = parseRecord(row.value);
  if (!record || record.status !== "leased" || record.leaseToken !== token) return false;
  const updated = await db.update(appSettings).set({
    value: JSON.stringify(transform(record)),
    updatedAt: new Date(),
  }).where(and(eq(appSettings.key, key), eq(appSettings.value, row.value))).returning();
  return updated.length > 0;
}

export async function deliverOneTimeChangeAudit(
  dependencies: TimeChangeAuditDeliveryDependencies = databaseDeliveryDependencies,
): Promise<boolean> {
  const token = dependencies.randomId();
  const claimed = await dependencies.claim(dependencies.now(), token);
  if (!claimed) return false;
  const leaseMs = dependencies.leaseMs ?? LEASE_MS;
  const heartbeatMs = dependencies.heartbeatMs ?? HEARTBEAT_MS;
  let leaseLost = false;
  let renewalInFlight: Promise<void> = Promise.resolve();
  const recordLeaseLoss = (operation: "heartbeat" | "completion" | "failure") => {
    if (!leaseLost) deliveryStats.leaseLosses++;
    leaseLost = true;
    console.warn(
      `[Time change audit] Lease lost during ${operation}; delivery state is ambiguous`,
      { eventId: claimed.record.event.id },
    );
  };
  const heartbeat = setInterval(() => {
    // Serialize renewals and await the final one before completion/failure CAS.
    renewalInFlight = renewalInFlight.then(async () => {
      const renewed = await dependencies.renew(
        claimed.key,
        token,
        new Date(dependencies.now().getTime() + leaseMs),
      );
      if (!renewed) recordLeaseLoss("heartbeat");
    }).catch(error => {
      recordLeaseLoss("heartbeat");
      console.warn("[Time change audit] Lease heartbeat failed", {
        eventId: claimed.record.event.id,
        error: error instanceof Error ? error.message : "Unknown heartbeat error",
      });
    });
  }, heartbeatMs);
  heartbeat.unref?.();
  let sendFailed = false;
  let sendError: unknown;
  try {
    await dependencies.send(formatTimeChangeAuditMessage(claimed.record.event), claimed.record.event.id);
  } catch (error) {
    sendFailed = true;
    sendError = error;
  }

  // The network request has settled, so stop renewal and await any in-flight
  // heartbeat before the final compare-and-set.
  clearInterval(heartbeat);
  await renewalInFlight;

  if (sendFailed) {
    const attempts = claimed.record.attempts + 1;
    const delay = Math.min(60 * 60_000, 5_000 * 2 ** Math.min(attempts - 1, 9));
    const message = sendError instanceof Error ? sendError.message : "Unknown Slack delivery error";
    let released = false;
    try {
      released = await dependencies.fail(
        claimed.key,
        token,
        message,
        new Date(dependencies.now().getTime() + delay),
      );
    } catch (error) {
      console.warn("[Time change audit] Failed to persist retry state; lease remains recoverable", {
        eventId: claimed.record.event.id,
        error: error instanceof Error ? error.message : "Unknown persistence error",
      });
    }
    if (!released) recordLeaseLoss("failure");
    return released && !leaseLost;
  }

  try {
    const completed = await dependencies.complete(claimed.key, token, dependencies.now());
    if (!completed) recordLeaseLoss("completion");
    return completed && !leaseLost;
  } catch (error) {
    recordLeaseLoss("completion");
    console.warn("[Time change audit] Failed to persist Slack completion; lease remains recoverable", {
      eventId: claimed.record.event.id,
      error: error instanceof Error ? error.message : "Unknown persistence error",
    });
    return false;
  }
}

const deliveryStats = { leaseLosses: 0 };

export function getTimeChangeAuditDeliveryStats(): Readonly<{ leaseLosses: number }> {
  return { ...deliveryStats };
}

let deliveryRunning = false;
async function drain(): Promise<void> {
  if (deliveryRunning) return;
  deliveryRunning = true;
  try {
    while (await deliverOneTimeChangeAudit()) {
      // Drain all currently eligible events. Slack delivery is at-least-once:
      // a process crash after Slack accepts but before completion can duplicate.
    }
  } finally {
    deliveryRunning = false;
  }
}

export function triggerTimeChangeAuditDelivery(): void {
  void drain();
}

/** ProTech OS: the 15-second worker is the timeclock-minute job (jobs.ts); this drains the outbox once. */
export async function drainTimeChangeAudits(): Promise<number> {
  let delivered = 0;
  while (await deliverOneTimeChangeAudit()) delivered++;
  return delivered;
}
