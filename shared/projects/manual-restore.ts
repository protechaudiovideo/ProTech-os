// Restoring product manual PDFs from a zip (D-51 follow-up): which PDF in the zip belongs to which manual row.
//
// The rows were copied from the old Projects app with file_url "/os-manuals/manuals/<file>", but their PDFs were not.
// The zip is most likely that app's "Download all manuals" zip (GET /api/manuals/download-zip, server/projects/
// routes.ts, unchanged from the app): one entry per manual that is not a link, newest manual first, named
//   manual name with < > : " / \ | ? * turned into "_", trimmed, ".pdf" added unless it already ends with it,
//   and a repeated name (ignoring case) becomes "<name> (1).pdf", "<name> (2).pdf", …
// It may also be a folder of the raw stored files (named like "1712345678901-ab12cd-Sonos_Amp.pdf"), or PDFs someone
// renamed by hand. So a zip entry is matched, in this order, by:
//   1. the exact stored file name (the end of the row's file_url),
//   2. the "Download all" name (the size must agree when both are known; duplicates are told apart by size),
//   3. a loose name (case, spaces and punctuation ignored; the "(1)" suffix and the stored-file prefix dropped),
//      preferring a row whose recorded size is the same.
// Folders, macOS "__MACOSX" and "._" files, and anything that is not a .pdf are ignored.

export type ManualFileStatus = "stored" | "link" | "missing";

export interface RestoreManual {
  id: string;
  name: string;
  fileName: string;
  fileUrl: string;
  fileSize: number | null;
  fileStatus?: ManualFileStatus;
  createdAt?: string | Date | null;
}

export interface RestoreZipEntry {
  /** The full path inside the zip. */
  path: string;
  /** Uncompressed size in bytes. */
  size: number;
}

export type RestoreMatchKind = "file" | "name" | "similar";

export interface RestorePlan<E extends RestoreZipEntry = RestoreZipEntry> {
  /** PDFs to upload: the manual's file is missing and this entry is its PDF. */
  restore: Array<{ entry: E; manualId: string; how: RestoreMatchKind }>;
  /** PDFs whose manual already has its file (nothing to do; a re-run lands here). */
  present: Array<{ entry: E; manualId: string }>;
  /** PDFs that match no manual. */
  unmatched: E[];
  /** Entries left out: folders, macOS extras and files that are not PDFs. */
  ignored: number;
  /** Manuals whose file is missing and that no PDF in the zip matched. */
  stillMissing: string[];
}

/** Per-file limit for a restored manual PDF (the server refuses bigger ones too). */
export const MANUAL_RESTORE_MAX_BYTES = 100 * 1024 * 1024;

const STORED_PREFIX = "/os-manuals/manuals/";

/** The stored file name of a manual kept in file storage ("<file>" of "/os-manuals/manuals/<file>"), else null. */
export function storedManualFileName(fileUrl: string): string | null {
  if (!fileUrl.startsWith(STORED_PREFIX)) return null;
  const name = fileUrl.slice(STORED_PREFIX.length);
  return /^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,499}$/.test(name) && !name.includes("..") ? name : null;
}

/** The last part of a zip path ("Manuals/Sonos Amp.pdf" → "Sonos Amp.pdf"). */
export function zipBaseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? "";
}

/** Whether a zip entry is a PDF worth looking at (not a folder, not a macOS extra, ends in .pdf). */
export function isRestorablePdfPath(path: string): boolean {
  if (!path || path.endsWith("/") || path.endsWith("\\")) return false;
  if (/(^|[\\/])__MACOSX([\\/]|$)/.test(path)) return false;
  const base = zipBaseName(path);
  if (!base || base.startsWith("._") || base.startsWith(".")) return false;
  return /\.pdf$/i.test(base);
}

const isLink = (m: RestoreManual) => m.fileStatus === "link" || /^https?:\/\//i.test(m.fileUrl);
const createdMs = (m: RestoreManual) => {
  const t = m.createdAt ? new Date(m.createdAt).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
};

/**
 * The entry name each manual gets in the "Download all manuals" zip, exactly as that route names it: manuals newest
 * first, links left out, unsafe characters replaced, ".pdf" added, and repeats numbered " (1)", " (2)", …
 */
export function downloadAllNames(manuals: RestoreManual[]): Map<string, string> {
  const ordered = manuals
    .map((m, i) => ({ m, i }))
    .sort((a, b) => createdMs(b.m) - createdMs(a.m) || a.i - b.i)
    .map(({ m }) => m);
  const used = new Set<string>();
  const names = new Map<string, string>();
  for (const manual of ordered) {
    if (isLink(manual)) continue;
    let safeName = manual.name.replace(/[<>:"/\\|?*]/g, "_").trim();
    if (!safeName.toLowerCase().endsWith(".pdf")) safeName += ".pdf";
    let finalName = safeName;
    let counter = 1;
    while (used.has(finalName.toLowerCase())) {
      finalName = `${safeName.replace(/\.pdf$/i, "")} (${counter}).pdf`;
      counter++;
    }
    used.add(finalName.toLowerCase());
    names.set(manual.id, finalName);
  }
  return names;
}

/**
 * A loose key for a file or manual name: lower case, no ".pdf", no " (1)" repeat number, no stored-file prefix
 * ("1712345678901-ab12cd-"), and only letters and digits.
 */
export function looseManualKey(name: string): string {
  let s = name.normalize("NFKD").replace(/[̀-ͯ]/g, "");
  s = s.replace(/\.pdf$/i, "").replace(/\s*\(\d+\)\s*$/, "");
  s = s.replace(/^\d{10,}-[a-z0-9]{4,10}-/i, "");
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

const sizeKnown = (n: number | null | undefined): n is number => typeof n === "number" && n > 0;

/** Works out which PDFs in a zip go to which manuals. `manuals` is the whole list (GET /api/manuals). */
export function planManualRestore<E extends RestoreZipEntry>(manuals: RestoreManual[], entries: E[]): RestorePlan<E> {
  const pdfs = entries.filter((e) => isRestorablePdfPath(e.path));
  const ignored = entries.length - pdfs.length;
  // Only manuals kept in file storage can be restored (or count as already there).
  const restorable = manuals.filter((m) => !isLink(m) && storedManualFileName(m.fileUrl));
  const byId = new Map(restorable.map((m) => [m.id, m]));
  const missing = (m: RestoreManual) => m.fileStatus === "missing";

  const taken = new Set<string>(); // manual ids already given a zip entry
  const done = new Set<E>(); // entries already placed
  const plan: RestorePlan<E> = { restore: [], present: [], unmatched: [], ignored, stillMissing: [] };
  const place = (entry: E, manual: RestoreManual, how: RestoreMatchKind) => {
    taken.add(manual.id);
    done.add(entry);
    if (missing(manual)) plan.restore.push({ entry, manualId: manual.id, how });
    else plan.present.push({ entry, manualId: manual.id });
  };

  // 1. The exact stored file name.
  const byFile = new Map<string, RestoreManual>();
  for (const m of restorable) byFile.set(storedManualFileName(m.fileUrl)!, m);
  for (const entry of pdfs) {
    const m = byFile.get(zipBaseName(entry.path));
    if (m && !taken.has(m.id)) place(entry, m, "file");
  }

  // 2. The "Download all manuals" name (the size must not disagree).
  const schemeNames = downloadAllNames(manuals);
  const byScheme = new Map<string, RestoreManual>();
  for (const [id, name] of schemeNames) {
    const m = byId.get(id);
    if (m) byScheme.set(name.toLowerCase(), m);
  }
  for (const entry of pdfs) {
    if (done.has(entry)) continue;
    const m = byScheme.get(zipBaseName(entry.path).toLowerCase());
    if (!m || taken.has(m.id)) continue;
    if (sizeKnown(m.fileSize) && sizeKnown(entry.size) && m.fileSize !== entry.size) continue; // let step 3 decide
    place(entry, m, "name");
  }

  // 3. A loose name, preferring a missing manual whose recorded size is the same.
  const byLoose = new Map<string, RestoreManual[]>();
  const addLoose = (key: string, m: RestoreManual) => {
    if (!key) return;
    const list = byLoose.get(key) ?? [];
    if (!list.includes(m)) list.push(m);
    byLoose.set(key, list);
  };
  for (const m of restorable) {
    addLoose(looseManualKey(m.name), m);
    if (m.fileName && m.fileName !== "__link__") addLoose(looseManualKey(m.fileName), m);
    addLoose(looseManualKey(storedManualFileName(m.fileUrl)!), m);
  }
  // Entries with an exact size match first, so a same-named copy cannot take another one's manual.
  const rest = pdfs.filter((e) => !done.has(e));
  const sameSize = (e: E, m: RestoreManual) => sizeKnown(m.fileSize) && m.fileSize === e.size;
  for (const pass of [true, false]) {
    for (const entry of rest) {
      if (done.has(entry)) continue;
      const candidates = (byLoose.get(looseManualKey(zipBaseName(entry.path))) ?? []).filter((m) => !taken.has(m.id));
      if (!candidates.length) continue;
      const exact = candidates.filter((m) => sameSize(entry, m));
      if (pass) {
        const pick = exact.find(missing) ?? exact[0];
        if (pick) place(entry, pick, "similar");
        continue;
      }
      // A size that disagrees is only accepted when the manual's size is unknown or nothing better is left.
      const pick = candidates.find((m) => missing(m) && !sizeKnown(m.fileSize))
        ?? candidates.find(missing)
        ?? candidates[0];
      place(entry, pick!, "similar");
    }
  }

  plan.unmatched = pdfs.filter((e) => !done.has(e));
  const restoring = new Set(plan.restore.map((r) => r.manualId));
  plan.stillMissing = manuals
    .filter((m) => m.fileStatus === "missing" && !restoring.has(m.id))
    .map((m) => m.id);
  return plan;
}
