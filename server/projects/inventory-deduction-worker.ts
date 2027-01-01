import { sql } from "drizzle-orm";
import type { RequestHandler } from "express4";
import { db } from "./db";
import { wakeInventoryReservedNotes } from "./inventory-reserved-notes";
import { linkedInventory } from "./inventory-receiver";
import { inventoryDeductionEnabled, setInventoryDeductionWake, requestInventoryDeductionWake, enqueueAfterRestored } from "./inventory-deduction";

const RESULTS = new Set(["applied", "already_processed", "needs_match", "needs_review", "ignored"]);
const REVERT_RESULTS = new Set(["flagged", "flagged_for_review", "already_flagged", "restored"]);
const MAX_AGE_MS = 48 * 60 * 60 * 1000;
export type WorkerOptions = {
  database?: typeof db; baseUrl?: string; apiKey?: string;
  now?: () => Date; timeoutMs?: number;
};

export function configuredInventoryBaseUrl(
  explicitUrl = process.env.INVENTORY_BASE_URL,
  deployment = process.env.REPLIT_DEPLOYMENT,
): string | undefined {
  return explicitUrl?.trim() || (deployment ? "https://protechinventory.replit.app" : undefined);
}

function receiverUrl(baseUrl: string): URL {
  const base = new URL(baseUrl);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname);
  if (base.username || base.password || (base.protocol !== "https:" && !(loopback && base.protocol === "http:"))) {
    throw new Error("Invalid Inventory receiver URL");
  }
  // Development/test runs may NEVER call the live Inventory application.
  if (!process.env.REPLIT_DEPLOYMENT && !loopback) {
    throw new Error("Development Inventory delivery requires a local mock receiver");
  }
  return new URL("/api/integrations/projects/deduct", base.origin);
}

export async function deliverInventoryDeduction(given: WorkerOptions = {}): Promise<boolean> {
  // ProTech OS: the Inventory module's private address and key, unless the caller passed its own.
  const options = await linkedInventory(given);
  const database = options.database || db;
  const now = options.now?.() || new Date();
  return database.transaction(async tx => {
    if (!(await inventoryDeductionEnabled(tx))) return false;
    const baseUrl = configuredInventoryBaseUrl(options.baseUrl);
    const claimed = await tx.execute(sql`
      SELECT d.* FROM projects.inventory_deduction_outbox d
      WHERE delivered_at IS NULL AND result IS NULL
        AND NOT EXISTS (SELECT 1 FROM projects.projects p WHERE p.history_of_id IS NOT NULL
          AND (p.id=d.project_id OR p.id=(SELECT i.project_id FROM projects.items i WHERE i.id=d.project_item_id)))
        AND (next_attempt_at <= ${now} OR (${Boolean(baseUrl)} AND created_at <= ${new Date(now.getTime() - MAX_AGE_MS)}))
      ORDER BY next_attempt_at, id
      LIMIT 1 FOR UPDATE SKIP LOCKED
    `);
    const row = claimed.rows[0];
    if (!row) return false;
    if (!baseUrl) {
      // Configuration absence is not a delivery attempt or a terminal failure.
      // Keep even older rows pending until a receiver is explicitly available.
      await tx.execute(sql`UPDATE projects.inventory_deduction_outbox SET
        last_error = 'no inventory url configured',
        next_attempt_at = ${new Date(now.getTime() + 60000)}, updated_at = ${now}
        WHERE id = ${row.id}`);
      return true;
    }
    if (now.getTime() - new Date(row.created_at as string).getTime() >= MAX_AGE_MS) {
      await tx.execute(sql`UPDATE projects.inventory_deduction_outbox SET
        result = 'failed', last_error = 'Delivery window expired after 48 hours', updated_at = ${now}
        WHERE id = ${row.id}`);
      return true;
    }
    const attempts = Number(row.attempts) + 1;
    let httpStatus: number | null = null;
    let result: string | null = null;
    let error = "Network error or timeout";
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const url = receiverUrl(baseUrl);
      const apiKey = options.apiKey ?? process.env.INVENTORY_API_KEY;
      if (!apiKey) throw new Error("Inventory API key not configured");
      const abort = new AbortController();
      timer = setTimeout(() => abort.abort(), options.timeoutMs ?? 8000);
      // Hold the row lock through response processing/commit. Other workers
      // skip it. Remote deduplication by eventId handles crash/timeout ambiguity.
      const response = await fetch(url, {
        method: "POST", redirect: "error", signal: abort.signal,
        headers: { "Content-Type": "application/json", "x-api-key": apiKey, "Idempotency-Key": String(row.id) },
        body: JSON.stringify(row.payload),
      });
      httpStatus = response.status;
      if (!response.ok) {
        error = `HTTP ${response.status}`;
        await response.body?.cancel();
      } else if (!response.headers.get("content-type")?.toLowerCase().includes("application/json")) {
        error = "Expected a JSON response";
        await response.body?.cancel();
      } else {
        // Bound response size; never persist arbitrary receiver text or secrets.
        const reader = response.body?.getReader();
        let text = "";
        if (reader) {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            text += Buffer.from(chunk.value).toString("utf8");
            if (text.length > 16384) { await reader.cancel(); throw new Error("Response too large"); }
          }
        }
        let json: unknown;
        try { json = JSON.parse(text); } catch { error = "Invalid JSON response"; }
        const value = json && typeof json === "object" && "result" in json ? (json as { result: unknown }).result : undefined;
        // A legacy return may have succeeded before its HTTP acknowledgement was lost.
        // Both of these replies are final only for a return.
        if (row.event_kind === "revert" && value === "restored_already") result = "restored";
        else if (row.event_kind === "revert" && value === "ignored_no_deduction") result = "ignored";
        else if (typeof value === "string" && (RESULTS.has(value) ||
          (row.event_kind === "revert" && REVERT_RESULTS.has(value)))) result = value;
        else if (json !== undefined) error = "Unrecognized deduction result";
      }
    } catch (caught) {
      // No exception text: URLs, API keys or receiver data must not enter logs.
      const safeErrors = new Set([
        "Invalid Inventory receiver URL",
        "Development Inventory delivery requires a local mock receiver",
        "Inventory API key not configured",
        "Response too large",
      ]);
      if (caught instanceof Error && safeErrors.has(caught.message)) error = caught.message;
    } finally {
      if (timer) clearTimeout(timer);
    }
    const finished = options.now?.() || new Date();
    if (result) {
      await tx.execute(sql`UPDATE projects.inventory_deduction_outbox SET
        attempts = ${attempts}, delivered_at = ${finished}, result = ${result},
        last_error = NULL, last_http_status = ${httpStatus}, updated_at = ${finished}
        WHERE id = ${row.id}`);
      if (result === "restored" && row.event_kind === "revert") {
        await enqueueAfterRestored(tx, String(row.id));
      }
    } else {
      const expired = finished.getTime() - new Date(row.created_at as string).getTime() >= MAX_AGE_MS;
      const delay = Math.min(60, 2 ** Math.min(attempts - 1, 6)) * 60000;
      await tx.execute(sql`UPDATE projects.inventory_deduction_outbox SET
        attempts = ${attempts}, next_attempt_at = ${new Date(finished.getTime() + delay)},
        last_error = ${error}, last_http_status = ${httpStatus},
        result = ${expired ? "failed" : null}, updated_at = ${finished}
        WHERE id = ${row.id}`);
    }
    return true;
  });
}

// Register before body parsers/auth so even rejected API requests can wake due
// work. Finish + setImmediate keeps delivery out of the request's critical path.
export const inventoryDeductionAfterRequest: RequestHandler = (req, res, next) => {
  if (req.path === "/api" || req.path.startsWith("/api/") || req.path === "/mcp") {
    res.once("finish", () => { setImmediate(requestInventoryDeductionWake); });
  }
  next();
};

export function startInventoryDeductionWorker(options: WorkerOptions = {}) {
  let running = false;
  let stopped = false;
  const wake = () => {
    if (running || stopped) return;
    running = true;
    void (async () => {
      for (let count = 0; count < 25 && !stopped; count++) {
        if (!(await deliverInventoryDeduction(options))) break;
      }
    })().catch(() => console.error("Inventory deduction worker unavailable; will retry on next wake"))
      .finally(() => { running = false; });
  };
  setInventoryDeductionWake(wake);
  const tick = () => { wake(); wakeInventoryReservedNotes(options); };
  const timer = setInterval(tick, 60000);
  timer.unref();
  tick();
  return () => { stopped = true; clearInterval(timer); setInventoryDeductionWake(undefined); };
}
