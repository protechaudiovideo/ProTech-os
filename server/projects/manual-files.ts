// ProTech OS (D-51): whether each product manual's PDF is actually in ProTech OS file storage, so the list can say
// "File not moved yet" instead of linking to a file that is not there.
//
// Why a file can be missing: the data move copies the Projects app's manual rows (their file_url stays
// "/os-manuals/manuals/<file>"), but the PDFs themselves live in the Replit app's private file storage, which only the
// app itself can read. They arrive only when the Projects file export is run from the app's Replit Shell
// (docs/phase-6-plan.md "Files"); it stores each one at projects/manuals/<file>, the key this module reads.
import fs from "node:fs";
import type { Response } from "express4";
import { getStorage, MAX_UPLOAD_BYTES, storageHas, storedSize } from "../platform/files";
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

/** How long a signed link to a manual PDF works (the browser follows it at once). */
export const MANUAL_SIGNED_URL_MS = 5 * 60 * 1000;

/**
 * Sends a manual PDF kept in file storage under `key`. On Blob it is a redirect to a signed URL that expires in five
 * minutes (Vercel responses stop at about 4.5 MB, and restored manuals are often bigger), never a permanent public
 * URL; on local storage the bytes come from here. "missing" when the PDF is not stored (not moved yet).
 */
export async function sendStoredManual(res: Response, key: string, fileName: string): Promise<"sent" | "missing"> {
  const files = getStorage();
  res.setHeader("Cache-Control", "private, no-store");
  if (files.signedReadUrl) {
    if ((await storedSize(files, key)) === null) return "missing";
    res.redirect(302, await files.signedReadUrl(key, MANUAL_SIGNED_URL_MS));
    return "sent";
  }
  const data = await files.get(key);
  if (!data) return "missing";
  res.setHeader("Content-Type", /\.pdf$/i.test(fileName) ? "application/pdf" : "application/octet-stream");
  res.setHeader("Content-Length", String(data.length));
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `inline; filename="${fileName.replace(/[^\x20-\x7e]|"/g, "_")}"`);
  res.end(data);
  return "sent";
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

/**
 * The zip of all manuals is built by the server and sent as one response, which Vercel stops at about 4.5 MB. On
 * Blob the zip is only made while the stored PDFs add up to at most 4 MB; a bigger library is refused up front
 * (manuals open one by one instead, each through a signed link).
 */
export const MANUAL_ZIP_MAX_BYTES = MAX_UPLOAD_BYTES;

/** Whether the zip of all manuals would be too big to send on this storage (false on local storage). */
export async function manualZipTooLarge(manuals: Pick<ProductManual, "id" | "fileUrl" | "fileSize">[]): Promise<boolean> {
  const files = getStorage();
  if (files.kind !== "blob") return false;
  const statuses = await manualFileStatuses(manuals);
  let total = 0;
  for (const manual of manuals) {
    if (statuses.get(manual.id) !== "stored") continue;
    let size = manual.fileSize && manual.fileSize > 0 ? manual.fileSize : null;
    if (size === null) {
      const location = manualLocation(manual.fileUrl);
      size = location.objectName ? (await storedSize(files, storageKey(location.objectName)).catch(() => null)) ?? 0 : 0;
    }
    total += size;
    if (total > MANUAL_ZIP_MAX_BYTES) return true;
  }
  return false;
}

/** The page a browser gets when the zip of all manuals is too big to make here. */
export function manualZipTooLargePage(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Too large to zip · ProTech OS</title>
<style>
:root{color-scheme:light dark;--bg:#f2f2f7;--card:#fff;--ink:#1c1c1e;--muted:#5b5b63;--line:#e3e3e8;--brand:#0a6fbe}
@media (prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--ink:#f2f2f7;--muted:#a1a1aa;--line:#2c2c2e;--brand:#4db2f7}}
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--bg);color:var(--ink);font:15px/22px -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{width:100%;max-width:420px;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:20px}
h1{margin:0 0 6px;font-size:17px;line-height:22px;font-weight:600}p{margin:0 0 16px;color:var(--muted);font-size:14px;line-height:20px}
a{display:inline-flex;align-items:center;height:36px;padding:0 14px;border-radius:12px;background:var(--brand);color:#fff;font-weight:600;font-size:14px;text-decoration:none}
@media (prefers-color-scheme:dark){a{color:#000}}
</style></head>
<body><main data-testid="manual-zip-too-large"><h1>Too many manuals for one zip</h1><p>${ZIP_TOO_LARGE_TEXT}</p><a href="/jobs/manuals">Back to manuals</a></main></body></html>`;
}

export const ZIP_TOO_LARGE_TEXT = "The manual PDFs together are more than 4 MB, more than one download can carry here. Open or download each manual from the list instead.";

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
