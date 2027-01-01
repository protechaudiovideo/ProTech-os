import { sql } from "drizzle-orm";
import { db } from "./db";
import { linkedInventory } from "./inventory-receiver";

type Options = { database?: typeof db; baseUrl?: string; apiKey?: string; timeoutMs?: number };
let running: Promise<void> | undefined;

// Reject non-text, markup, identifiers and prices rather than exposing upstream
// diagnostics/metadata. Valid notes remain verbatim plain text.
export function validInventoryNote(value: unknown, ids: string[]): value is string {
  return typeof value === "string" && value.length <= 4000 &&
    !/[<>]|[\u0000-\u0008\u000b\u000c\u000e-\u001f]|https?:\/\/|[$€£¥]|\b(?:USD|EUR|GBP)\b|\b\d+\.\d{2}\b|[a-f0-9]{8}-[a-f0-9-]{27,}|\b(?:item|project|inventory)?\s*id\s*[:=#]/i.test(value) &&
    !ids.some(id => value.toLowerCase().includes(id.toLowerCase()));
}

export async function syncInventoryReservedNotes(itemIds?: string[], given: Options = {}) {
  // ProTech OS: the Inventory module's private address and key, unless the caller passed its own.
  const options = await linkedInventory(given);
  const database = options.database ?? db;
  const base = options.baseUrl ?? process.env.INVENTORY_BASE_URL ??
    (process.env.REPLIT_DEPLOYMENT ? "https://protechinventory.replit.app" : undefined);
  const apiKey = options.apiKey ?? process.env.INVENTORY_API_KEY;
  if (!base?.trim() || !apiKey) return;
  try {
    const url = new URL("/api/integrations/projects/reserved-notes", base);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || (!local && !process.env.REPLIT_DEPLOYMENT) ||
      (url.protocol !== "https:" && !(local && url.protocol === "http:"))) return;
    const enabled = await database.execute(sql`SELECT 1 FROM projects.feature_settings WHERE id = 'inventory_app' AND enabled = true`);
    if (!enabled.rows.length) return;
    const filter = itemIds ? Array.from(new Set(itemIds)) : undefined;
    if (filter && !filter.length) return;
    const rows = await database.execute(sql`SELECT i.id FROM projects.items i
      JOIN projects.projects p ON p.id=i.project_id WHERE p.history_of_id IS NULL
      ${filter ? sql`AND i.id IN (${sql.join(filter.map(id => sql`${id}`), sql`, `)})` : sql``}
      ORDER BY i.id`);
    const ids = rows.rows.map(row => String(row.id));
    const notes = new Map<string, string | null>();
    for (let start = 0; start < ids.length; start += 200) {
      const batch = ids.slice(start, start + 200);
      url.searchParams.set("itemIds", batch.join(","));
      const response = await fetch(url, {
        headers: { "x-api-key": apiKey }, redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
      });
      if (response.status !== 200 || !response.headers.get("content-type")?.includes("application/json")) {
        await response.body?.cancel();
        return;
      }
      // Bound memory and reject incomplete/malformed responses without clearing.
      const reader = response.body?.getReader();
      let text = "";
      const decoder = new TextDecoder();
      if (!reader) return;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
        if (text.length > 2_000_000) { await reader.cancel(); return; }
      }
      text += decoder.decode();
      const result = JSON.parse(text);
      if (!result || !result.notes || typeof result.notes !== "object" || Array.isArray(result.notes)) return;
      // A reply for a different batch cannot establish that a requested
      // line has no reservation. Leave the entire previous result intact.
      if (Object.entries(result.notes).some(([id, note]) => !batch.includes(id) || !validInventoryNote(note, batch))) return;
      for (const id of batch) {
        notes.set(id, Object.prototype.hasOwnProperty.call(result.notes, id) ? result.notes[id] : null);
      }
    }
    await database.transaction(async tx => {
        for (const [id, note] of Array.from(notes)) {
          // Deliberately bypass the item updater: no timestamp, activity,
          // quantity, status, link or deduction writes.
          await tx.execute(sql`UPDATE projects.items i SET inventory_reserved_note = ${note}
            WHERE id = ${id}
            AND EXISTS (SELECT 1 FROM projects.projects p WHERE p.id=i.project_id AND p.history_of_id IS NULL)
            AND inventory_reserved_note IS DISTINCT FROM ${note}`);
        }
    });
  } catch {
    // Inventory outages/invalid responses are silent and preserve cached notes.
  }
}

// Coalesce periodic sweeps; on-demand single-line reads remain independent.
export function wakeInventoryReservedNotes(options: Options = {}) {
  if (!running) running = syncInventoryReservedNotes(undefined, options).finally(() => { running = undefined; });
}
