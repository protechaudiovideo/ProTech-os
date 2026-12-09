import { isLikelyScopeHeading } from "./scope-formatting";

/**
 * Deterministic, plain-text formatter for D-Tools scope-of-work text.
 *
 * It only changes layout: HTML tags, entities, whitespace, heading spacing
 * and bullet markers. It never adds, rewords, reorders, summarizes or invents
 * text. Output contains no HTML tags and no markdown symbols (#, **, `).
 * Formatting its own output again returns the same text (idempotent).
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ",
  ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", sbquo: "‚",
  ldquo: "“", rdquo: "”", bdquo: "„", hellip: "…", bull: "•", middot: "·",
  trade: "™", reg: "®", copy: "©", deg: "°", times: "×", divide: "÷",
  frac12: "½", frac14: "¼", frac34: "¾", plusmn: "±", prime: "′", Prime: "″",
  laquo: "«", raquo: "»", cent: "¢", pound: "£", euro: "€", yen: "¥",
  sect: "§", para: "¶", ensp: " ", emsp: " ", thinsp: " ",
  zwnj: "", zwj: "", shy: "",
};

/** Decodes named, decimal and hex HTML entities in one pass. */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return match;
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

const BLOCK_TAGS = "p|div|h[1-6]|ul|ol|table|thead|tbody|blockquote|section|article|header|footer|pre";
const HAS_MARKUP = /<\/?[a-z][a-z0-9]*\b[^>]*>|<br\s*\/?>/i;
const LINE_MARK = "\u0001";

function htmlToLines(html: string): string {
  let text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");

  // A bold title at the start of a block that runs straight into the next
  // sentence (e.g. <p><strong>Network</strong>Install…</p>) is split onto its
  // own line, so a title is never joined to the following sentence.
  // Labels ending in ":" stay inline.
  text = text.replace(
    new RegExp(`((?:^|<(?:${BLOCK_TAGS})\\b[^>]*>|<br\\s*/?>)\\s*)<(strong|b)\\b[^>]*>([^<]*[^<\\s:])\\s*</\\2\\s*>(?=\\s*(?:&nbsp;\\s*)*[A-Z0-9“"‘'(])`, "gi"),
    (_m, lead: string, _tag: string, title: string) => `${lead}${title}${LINE_MARK}${LINE_MARK}`,
  );

  return text
    .replace(/<br\s*\/?>/gi, LINE_MARK)
    .replace(/<li\b[^>]*>/gi, `${LINE_MARK}- `)
    .replace(/<\/li\s*>/gi, LINE_MARK)
    .replace(new RegExp(`</?(?:${BLOCK_TAGS})\\b[^>]*>`, "gi"), `${LINE_MARK}${LINE_MARK}`)
    .replace(/<\/?(?:tr|dt|dd|dl|figure|figcaption|hr)\b[^>]*>/gi, LINE_MARK)
    .replace(/<\/(?:td|th)\s*>/gi, " ")
    .replace(/<\/?[a-z][a-z0-9]*\b[^>]*>/gi, "")
    .replace(new RegExp(LINE_MARK, "g"), "\n");
}

type Line = { text: string; heading: boolean; bullet: boolean };

function cleanLine(raw: string): Line | null {
  let text = raw.replace(/[\u200b\u200c\u200d\ufeff\u00ad]/g, "").replace(/[ \t\f\v\u00a0\u2000-\u200a\u202f\u205f\u3000]+/g, " ").trim();
  let heading = false;
  const markdownHeading = text.match(/^#{1,6}\s+(.*)$/);
  if (markdownHeading) { text = markdownHeading[1]; heading = true; }
  const wholeBold = text.match(/^\*\*(.+)\*\*$/);
  if (wholeBold && !wholeBold[1].includes("**")) heading = true;
  text = text.replace(/\*\*/g, "").replace(/`/g, "").replace(/ {2,}/g, " ").trim();

  let bullet = false;
  const bulletMatch = text.match(/^(?:[-*•·▪◦‣]\s*)+(?=\S|$)/);
  if (bulletMatch && (text === bulletMatch[0].trim() || /^[-*]\s/.test(text) || /^[•·▪◦‣]/.test(text))) {
    text = text.slice(bulletMatch[0].length).trim();
    bullet = true;
    heading = false;
  }
  if (!text && !bullet) return null;
  return { text, heading, bullet };
}

/** Formats D-Tools scope text (HTML or plain). Returns null for empty input. */
export function formatDToolsScope(input: string | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  let text = String(input).replace(/\r\n?/g, "\n");
  if (HAS_MARKUP.test(text)) text = htmlToLines(text);
  text = decodeHtmlEntities(text);

  // Each entry is a line, or null for a paragraph break.
  const raw = text.split("\n").map(cleanLine);
  const lines: Array<Line | null> = [];
  for (let i = 0; i < raw.length; i++) {
    const line = raw[i];
    if (line && line.bullet && !line.text) {
      // An empty "- " (e.g. <li><p>text</p></li>) takes the next line's text.
      let j = i + 1;
      while (j < raw.length && !raw[j]) j++;
      const next = raw[j];
      if (next && !next.bullet) { lines.push({ text: next.text, heading: false, bullet: true }); i = j; }
      continue;
    }
    lines.push(line);
  }

  const plain = lines.filter((l): l is Line => !!l).map(l => l.text);
  for (const line of lines) {
    if (line && !line.bullet && !line.heading && isLikelyScopeHeading(line.text, plain)) line.heading = true;
  }

  const out: string[] = [];
  const blank = () => { if (out.length && out[out.length - 1] !== "") out.push(""); };
  let prev: Line | null = null;
  let pendingBreak = false;
  for (const line of lines) {
    if (!line) { pendingBreak = true; continue; }
    if (line.heading) {
      blank();
    } else if (pendingBreak && !(line.bullet && prev?.bullet)) {
      blank();
    } else if (prev?.heading) {
      blank();
    }
    out.push(line.bullet ? `- ${line.text}` : line.text);
    prev = line;
    pendingBreak = false;
    if (line.heading) pendingBreak = true;
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  const result = out.join("\n").trim();
  return result ? result : null;
}

/**
 * The words of a scope with all markup removed, for wording-preservation
 * checks: tags dropped, entities decoded, markdown markers removed.
 */
export function scopeSourceText(input: string): string {
  let text = input.replace(/\r\n?/g, "\n");
  if (HAS_MARKUP.test(text)) text = htmlToLines(text);
  return decodeHtmlEntities(text)
    .replace(/[`\u200b\u200c\u200d\ufeff\u00ad]/g, "")
    .split("\n")
    .map(line => line.replace(/^\s*(?:[-*•·▪◦‣]\s*)+(?=\S|$)/, ""))
    .join("\n");
}
