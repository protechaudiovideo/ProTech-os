const NUMBERED_LINE = /^\s*(\d+)[.)]\s+(.+?)\s*$/;
const TASK_VERB = /^(?:add|assemble|check|complete|connect|confirm|configure|coordinate|document|ensure|install|label|mount|perform|place|program|provide|pull|remove|replace|review|route|run|secure|set|test|terminate|verify|wire)\b/i;

function isTitleLike(value: string): boolean {
  const words = value.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 14 || TASK_VERB.test(value)) return false;
  const smallWords = new Set(["a", "an", "and", "for", "in", "of", "or", "the", "to", "with"]);
  return words.every((word) => smallWords.has(word.toLowerCase()) || /^[A-Z0-9]/.test(word));
}

/**
 * Imported D-Tools scopes often use "1." for every section heading. That is
 * structural numbering, not an ordered task list. Keep this intentionally
 * conservative so ordinary numbered installation steps remain lists.
 */
export function isLikelyScopeHeading(line: string, allLines: string[] = []): boolean {
  const trimmed = line.trim().replace(/^#{1,3}\s+/, "").replace(/\*\*/g, "");
  if (!trimmed) return false;
  if (/^scope of work\b/i.test(trimmed)) return true;
  const candidate = trimmed.match(NUMBERED_LINE)?.[2] || trimmed;
  if (/^(?:outcome|materials?(?:\s+and\s+|\s*&\s*)infrastructure|infrastructure)\b/i.test(candidate)) return true;
  if (isTitleLike(candidate) &&
      /\b(?:system|upgrade|installation|infrastructure|outcome)\b/i.test(candidate) &&
      candidate.length <= 120 &&
      !/[.!?:;]$/.test(candidate)) {
    return true;
  }

  const numbered = trimmed.match(NUMBERED_LINE);
  if (!numbered || /[.!?:;]$/.test(numbered[2]) || !isTitleLike(numbered[2])) return false;
  const numberedLines = allLines
    .map((value) => value.trim().match(NUMBERED_LINE))
    .filter(Boolean) as RegExpMatchArray[];
  const repeatedStructuralNumber = numberedLines.length >= 2 &&
    numberedLines.every((value) => value[1] === numbered[1]);
  return repeatedStructuralNumber;
}

export function scopeHeadingText(line: string, allLines: string[] = []): string {
  const withoutMarkdown = line.trim().replace(/^#{1,3}\s+/, "").replace(/\*\*/g, "");
  const numbered = withoutMarkdown.match(NUMBERED_LINE);
  return numbered && isLikelyScopeHeading(line, allLines) ? numbered[2] : withoutMarkdown;
}

export function normalizeScopeContent(text: string): string {
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n");
  return lines
    .map((line) => {
      let normalized = line.trim()
        .replace(/^#{1,3}\s+/, "")
        .replace(/^[-*•]\s+/, "")
        .replace(/\*\*/g, "");
      if (isLikelyScopeHeading(normalized, lines)) {
        normalized = scopeHeadingText(normalized, lines);
      }
      return normalized;
    })
    .join("\n")
    .replace(/\s+/g, " ")
    .trim();
}