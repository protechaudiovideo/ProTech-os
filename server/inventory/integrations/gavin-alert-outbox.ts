import { createHmac } from "node:crypto";
import { and, asc, eq, inArray, lte } from "drizzle-orm";
import { alertOutbox as outbox, auditLogs } from "@shared/schema/inventory";
import { db } from "../db";
import { outboundEnabled } from "../../env";
import { plainLabel } from "./reserved-conflict-presentation";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Alert = typeof outbox.$inferSelect;
type AlertMessage = Pick<Alert, "flagId" | "payload">;
type ConflictPayload = {
  flagId: string;
  projectName: string;
  itemName: string;
  reservingProjectName: string;
  flagTitle: string;
};
type Outcome = { delivered: true; httpStatus: number } |
  { delivered: false; error: string; httpStatus?: number };
const RETRY_MS = 60_000;
const LEASE_MS = 60_000;
const TIMEOUT_MS = 8_000;
const MAX_ATTEMPTS = 6;
const BATCH_SIZE = 16;

export async function enqueueGavinAlert(tx: Tx, payload: ConflictPayload) {
  const project = plainLabel(payload.projectName) || "Unspecified project";
  const item = plainLabel(payload.itemName) || "Unspecified item";
  const reservingProject = plainLabel(payload.reservingProjectName) || "Unspecified project";
  const text = `${payload.flagTitle}. Project: ${project}. Item: ${item}. Reserved for ${reservingProject}.`;
  const inserted = await tx.insert(outbox).values({
    flagId: payload.flagId, payload: JSON.stringify({ flagId: payload.flagId, text }),
  }).onConflictDoNothing({ target: outbox.flagId }).returning({ flagId: outbox.flagId });
  return inserted.length > 0;
}

function auditAttempt(tx: Tx, alert: Alert, outcome: Outcome) {
  return tx.insert(auditLogs).values({
    action: "project_conflict_alert_attempt",
    entityType: "project_deduction_flag",
    entityId: alert.flagId,
    afterValues: {
      flagId: alert.flagId,
      deliveryChannel: "gavin_webhook",
      attempt: alert.attempts,
      delivered: outcome.delivered,
      ...(outcome.httpStatus !== undefined ? { httpStatus: outcome.httpStatus } : {}),
      ...(!outcome.delivered ? { error: outcome.error } : {}),
    },
  });
}

async function claimNext(): Promise<Alert | null | "expired"> {
  return db.transaction(async tx => {
    const now = new Date();
    const [alert] = await tx.select().from(outbox).where(and(
      inArray(outbox.status, ["queued", "sending"]), lte(outbox.nextAttemptAt, now),
    )).orderBy(asc(outbox.nextAttemptAt), asc(outbox.flagId)).limit(1).for("update", { skipLocked: true });
    if (!alert) return null;
    if (alert.status === "sending") {
      await auditAttempt(tx, alert, { delivered: false, error: "Delivery lease expired; outcome unknown" });
    }
    if (alert.attempts >= MAX_ATTEMPTS) {
      await tx.update(outbox).set({ status: "failed", lastError: "Delivery attempt limit reached" })
        .where(eq(outbox.flagId, alert.flagId));
      return "expired";
    }
    // Claim before making network calls. If the worker exits, the lease expires
    // and another instance can retry with the same Idempotency-Key.
    const [claimed] = await tx.update(outbox).set({
      status: "sending", attempts: alert.attempts + 1, nextAttemptAt: new Date(now.getTime() + LEASE_MS),
    }).where(eq(outbox.flagId, alert.flagId)).returning();
    return claimed;
  });
}

function isLoopback(url: URL) {
  return ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
}

async function postAlert(alert: AlertMessage, webhookUrl: string, secret: string): Promise<Outcome> {
  let url: URL;
  try {
    url = new URL(webhookUrl);
    const localDev = process.env.NODE_ENV !== "production" && url.protocol === "http:" && isLoopback(url);
    if ((!localDev && url.protocol !== "https:") || url.username || url.password) {
      return { delivered: false, error: "Invalid webhook URL" };
    }
  } catch {
    return { delivered: false, error: "Invalid webhook URL" };
  }
  const signature = createHmac("sha256", secret).update(alert.payload, "utf8").digest("hex");
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Hub-Signature-256": `sha256=${signature}`,
        "Idempotency-Key": alert.flagId,
      },
      body: alert.payload,
      redirect: "error",
      signal,
    });
    if (response.body) void response.body.cancel().catch(() => {});
    return response.ok
      ? { delivered: true, httpStatus: response.status }
      : { delivered: false, error: `Webhook HTTP ${response.status}`, httpStatus: response.status };
  } catch {
    // Never persist fetch errors, response bodies, URLs or headers; those can carry secrets.
    return { delivered: false, error: signal.aborted ? "Webhook timed out" : "Webhook request failed" };
  }
}

function mayPost(url: string): boolean {
  if (outboundEnabled()) return true;
  try { return isLoopback(new URL(url)); } catch { return false; }
}

export async function sendTestGavinAlert() {
  const url = process.env.GAVIN_ALERT_WEBHOOK_URL?.trim();
  const notConfigured = { status: "skipped", reason: "webhook_not_configured" } as const;
  if (!url) return notConfigured;
  const secret = process.env.GAVIN_ALERT_WEBHOOK_SECRET;
  if (!secret?.trim()) return notConfigured;

  // ProTech OS: nothing leaves until Ben switches outbound on (plan §1); a local test receiver is always allowed.
  if (!mayPost(url)) return { status: "skipped", reason: "local_mock_only" } as const;

  const flagId = `TEST-${Date.now()}`;
  const text = "TEST ALERT, not a real conflict: Inventory is verifying the Gavin alert connection.";
  const outcome = await postAlert({ flagId, payload: JSON.stringify({ flagId, text }) }, url, secret);
  return outcome.delivered
    ? { status: "sent", flagId, httpStatus: outcome.httpStatus } as const
    : { status: "failed", flagId, error: outcome.error, httpStatus: outcome.httpStatus } as const;
}

async function finishAttempt(alert: Alert, outcome: Outcome) {
  await db.transaction(async tx => {
    const now = new Date();
    const [updated] = await tx.update(outbox).set({
      status: outcome.delivered ? "sent" : alert.attempts >= MAX_ATTEMPTS ? "failed" : "queued",
      sentAt: outcome.delivered ? now : null,
      lastError: outcome.delivered ? null : outcome.error,
      nextAttemptAt: outcome.delivered || alert.attempts >= MAX_ATTEMPTS
        ? now : new Date(now.getTime() + RETRY_MS * 2 ** (alert.attempts - 1)),
    }).where(and(
      eq(outbox.flagId, alert.flagId), eq(outbox.status, "sending"), eq(outbox.attempts, alert.attempts),
    )).returning({ flagId: outbox.flagId });
    // Ignore a late result from an expired lease already claimed elsewhere.
    if (updated) await auditAttempt(tx, alert, outcome);
  });
}

export async function deliverDueGavinAlerts() {
  const url = process.env.GAVIN_ALERT_WEBHOOK_URL?.trim();
  if (!url) return;
  const secret = process.env.GAVIN_ALERT_WEBHOOK_SECRET;
  if (!secret?.trim()) return;
  // ProTech OS: alerts stay queued until outbound is switched on (plan §1); a local test receiver is always allowed.
  if (!mayPost(url)) return;
  for (let i = 0; i < BATCH_SIZE; i++) {
    const alert = await claimNext();
    if (alert === null) return;
    if (alert !== "expired") await finishAttempt(alert, await postAlert(alert, url, secret));
  }
}

let running = false;
let wakeRequested = false;
export function wakeGavinAlertSender() {
  wakeRequested = true;
  if (running) return;
  running = true;
  void (async () => {
    try {
      do {
        wakeRequested = false;
        await deliverDueGavinAlerts();
      } while (wakeRequested);
    } catch {
      console.error("Gavin alert sender could not process the outbox; it will retry on the next wake");
    } finally {
      running = false;
    }
  })();
}

export function startGavinAlertSender() {
  wakeGavinAlertSender();
  setInterval(wakeGavinAlertSender, RETRY_MS).unref();
}
