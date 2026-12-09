// Deterministic structure detection for plain-text scopes of work.
// Render-only: never changes stored text. Turns plain lines into
// bold headers and bullet items so the app matches the D-Tools layout.
import { isLikelyScopeHeading, scopeHeadingText } from "./scope-formatting";

export type ScopeBlock =
  | { kind: "title"; text: string }
  | { kind: "heading"; text: string }
  | { kind: "bullets"; items: string[] }
  | { kind: "numbered"; items: string[] };

const BULLET = /^[-*\u2022]\s+/;
const NUMBERED = /^\d+[.)]\s+/;
const MD_HEADING = /^#{1,3}\s+\S/;
const FULL_BOLD = /^\*\*[^*].*\*\*$/;

function stripMarkers(line: string): string {
  return line.trim().replace(/^#{1,3}\s+/, "").replace(/\*\*/g, "").trim();
}

function isForcedHeading(line: string, all: string[]): boolean {
  const t = line.trim();
  if (MD_HEADING.test(t) || FULL_BOLD.test(t)) return true;
  if (/^scope of work\b/i.test(stripMarkers(t))) return true;
  return isLikelyScopeHeading(t, all);
}

function isHeaderLike(line: string, all: string[]): boolean {
  const t = line.trim();
  if (isForcedHeading(t, all)) return true;
  if (BULLET.test(t) || NUMBERED.test(t) || t.startsWith("(")) return false;
  const c = stripMarkers(t);
  if (!c || !/[A-Za-z]/.test(c)) return false;
  if (c.length > 100 || c.split(/\s+/).length > 14) return false;
  if (/[.!?;:,]$/.test(c)) return false;
  if (/^https?:\/\//i.test(c) || /:\s/.test(c)) return false;
  // Title case: every word of 4+ letters starts with a capital or a digit.
  return c.split(/\s+/).every((word) => {
    const letters = word.replace(/[^A-Za-z0-9]/g, "");
    return letters.length < 4 || /^[A-Z0-9]/.test(letters);
  });
}

export function parseScopeBlocks(value: string): ScopeBlock[] {
  const all = value.replace(/\r\n/g, "\n").split("\n");
  const lines = all.map((line) => line.trim()).filter(Boolean);

  const out: ScopeBlock[] = [];
  const pushItem = (kind: "bullets" | "numbered", text: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.items.push(text);
    else out.push({ kind, items: [text] });
  };
  for (const line of lines) {
    if (isHeaderLike(line, all)) {
      const text = scopeHeadingText(line, all);
      out.push(out.length === 0 ? { kind: "title", text } : { kind: "heading", text });
    } else if (NUMBERED.test(line)) {
      pushItem("numbered", line.replace(NUMBERED, ""));
    } else {
      pushItem("bullets", line.replace(BULLET, ""));
    }
  }
  return out;
}
