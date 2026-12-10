// Mission Control: the app's `artifacts/mission-control/src/lib/plain-language.ts`, copied unchanged.
/** Display only. Always retain original IDs and answer values for API requests. */
const REMOVED = "\u0000";

export function plainLanguage(value: string | null | undefined): string {
  if (!value) return "";
  let s = value
    .replace(/\u0000/g, "")
    .replace(/\[(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*[AP]M)?\]/gi, REMOVED)
    .replace(/\b(?:PRO|INV|CO|P|Q)-\d+\b/gi, REMOVED)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, REMOVED)
    .replace(/\b[0-9a-f]{16,}\b/gi, REMOVED);

  // Remove empty or code-only brackets/parens/braces and collapse adjacent removed markers
  let prev: string;
  do {
    prev = s;
    s = s
      .replace(/\(\s*(?:[\u0000,;:|/—–-]\s*)*\)/g, REMOVED)
      .replace(/\[\s*(?:[\u0000,;:|/—–-]\s*)*\]/g, REMOVED)
      .replace(/\{\s*(?:[\u0000,;:|/—–-]\s*)*\}/g, REMOVED)
      .replace(/\u0000(?:\s*[,;:|/—–-]+\s*\u0000)+/g, REMOVED)
      .replace(/\u0000\s+\u0000/g, REMOVED);
  } while (s !== prev);

  // Preserve a single clause comma/semicolon when a removed code sat between two of them
  s = s.replace(/([,;])\s*\u0000\s*[,;]/g, "$1 ");

  // Remove dangling separators directly adjacent to a removed code
  s = s
    .replace(/\s*[,;:|/—–-]+\s*\u0000/g, " ")
    .replace(/\u0000\s*[,;:|/—–-]+\s*/g, " ")
    .replace(/\u0000/g, " ");

  return s
    .replace(/\s+([,.;!?])/g, "$1")
    .replace(/([,;:|/—–-])(?:\s*[,;:|/—–-])+/g, "$1")
    .replace(/^\s*[,;:|/—–-]+\s*|\s*[,;:|/—–-]+\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cleans display text, falling back to the original string if stripping leaves it empty. */
export function plainOrOriginal(value: string): string {
  return plainLanguage(value) || value;
}

/** Cleans each part and joins only non-empty parts with the separator. */
export function joinPlain(parts: Array<string | null | undefined>, separator = " / "): string {
  return parts.map((p) => plainLanguage(p)).filter(Boolean).join(separator);
}
