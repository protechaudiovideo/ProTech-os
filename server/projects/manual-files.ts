// ProTech OS (D-51): whether each product manual's PDF is actually in ProTech OS file storage, so the list can say
// "File not moved yet" instead of linking to a file that is not there.
//
// Why a file can be missing: the data move copies the Projects app's manual rows (their file_url stays
// "/os-manuals/manuals/<file>"), but the PDFs themselves live in the Replit app's private file storage, which only the
// app itself can read. They arrive only when the Projects file export is run from the app's Replit Shell
// (docs/phase-6-plan.md "Files"); it stores each one at projects/manuals/<file>, the key this module reads.
import fs from "node:fs";
import { getStorage, storageHas } from "../platform/files";
import { manualLocation } from "./mcp-files";
import type { ProductManual } from "@shared/schema/projects";

export type ManualFileStatus = "stored" | "link" | "missing";

/** replit_integrations/object_storage.ts keeps every Projects object under projects/<object name>. */
const storageKey = (objectName: string) => `projects/${objectName}`;
const PREFIX = "projects/manuals/";
const TTL_MS = 60_000;

let listed: { at: number; keys: Set<string> } | null = null;
const checked = new Map<string, { at: number; present: boolean }>();

/** After an upload or a delete: the next list reads storage again. */
export function forgetStoredManualFiles() {
  listed = null;
  checked.clear();
}

async function storedKeys(keys: string[]): Promise<Set<string>> {
  const files = getStorage();
  const now = Date.now();
  if (files.list) {
    if (!listed || now - listed.at > TTL_MS) listed = { at: now, keys: new Set(await files.list(PREFIX)) };
    return listed.keys;
  }
  // Storage without a listing: one existence check per file, a few at a time, remembered for a minute.
  const present = new Set<string>();
  const todo = keys.filter((key) => {
    const hit = checked.get(key);
    if (hit && now - hit.at <= TTL_MS) {
      if (hit.present) present.add(key);
      return false;
    }
    return true;
  });
  for (let i = 0; i < todo.length; i += 8) {
    await Promise.all(todo.slice(i, i + 8).map(async (key) => {
      const has = await storageHas(files, key).catch(() => false);
      checked.set(key, { at: now, present: has });
      if (has) present.add(key);
    }));
  }
  return present;
}

/** Each manual's file status: stored (opens), link (an outside address, opens there) or missing (not moved yet). */
export async function manualFileStatuses(manuals: Pick<ProductManual, "id" | "fileUrl">[]): Promise<Map<string, ManualFileStatus>> {
  const result = new Map<string, ManualFileStatus>();
  const wanted: Array<{ id: string; key: string }> = [];
  for (const manual of manuals) {
    let location: ReturnType<typeof manualLocation>;
    try {
      location = manualLocation(manual.fileUrl);
    } catch {
      result.set(manual.id, "missing"); // a reference ProTech OS cannot serve
      continue;
    }
    if (location.link) result.set(manual.id, "link");
    else if (location.local) result.set(manual.id, fs.existsSync(location.local) ? "stored" : "missing");
    else wanted.push({ id: manual.id, key: storageKey(location.objectName!) });
  }
  if (wanted.length) {
    let keys: Set<string> | null = null;
    try {
      keys = await storedKeys(wanted.map((w) => w.key));
    } catch (error) {
      // Storage could not be asked: leave the links as they were (opening one still shows a friendly page).
      console.error("[manuals] Could not check stored manual files:", (error as Error)?.message ?? error);
    }
    for (const w of wanted) result.set(w.id, !keys || keys.has(w.key) ? "stored" : "missing");
  }
  return result;
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The page a browser gets instead of raw JSON when a manual's file cannot be opened. */
export function manualUnavailablePage(opts: { name?: string | null; notMoved: boolean }): string {
  const what = opts.name ? `“${escapeHtml(opts.name)}”` : "This manual";
  const title = opts.notMoved ? "File not moved yet" : "This manual could not be opened";
  const body = opts.notMoved
    ? `${what} is listed in ProTech OS, but its PDF is still in the old Projects app. It will open here once the manual files are moved over.`
    : `${what} could not be opened just now. Try again in a minute; if it keeps happening, upload the PDF again.`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ProTech OS</title>
<style>
:root{color-scheme:light dark;--bg:#f2f2f7;--card:#fff;--ink:#1c1c1e;--muted:#5b5b63;--line:#e3e3e8;--brand:#0a6fbe}
@media (prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--ink:#f2f2f7;--muted:#a1a1aa;--line:#2c2c2e;--brand:#4db2f7}}
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--bg);color:var(--ink);font:15px/22px -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{width:100%;max-width:420px;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:20px}
h1{margin:0 0 6px;font-size:17px;line-height:22px;font-weight:600}p{margin:0 0 16px;color:var(--muted);font-size:14px;line-height:20px}
a{display:inline-flex;align-items:center;height:36px;padding:0 14px;border-radius:12px;background:var(--brand);color:#fff;font-weight:600;font-size:14px;text-decoration:none}
@media (prefers-color-scheme:dark){a{color:#000}}
</style></head>
<body><main data-testid="manual-unavailable"><h1>${title}</h1><p>${body}</p><a href="/jobs/manuals">Back to manuals</a></main></body></html>`;
}
