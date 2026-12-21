import type { CustomerDocument } from './document';

/** Use existing section titles as headings instead of repeating them as the first line. */
export function proposalSections(doc: CustomerDocument) {
  const split = (source: string, fallback: string, header: RegExp) => {
    const [first, ...rest] = source.trim().split(/\r?\n/);
    return header.test(first.trim())
      ? { title: first.trim(), body: rest.join('\n').trim() }
      : { title: fallback, body: source };
  };
  const intro = doc.summary.trim().split(/\r?\n(?=Company Profile (?:&|and) Services\s*(?:\r?\n|$))/i)
    .filter(Boolean)
    .map(text => split(text, 'Summary', /^(?:Philosophy|Company Profile (?:&|and) Services)$/i));
  return {
    intro,
    scope: split(doc.scope, 'Scope of Work', /^Scope of Work(?:\s*[-–—:]\s*.+)?$/i),
    payment: split(doc.paymentTerms, 'Payment Terms', /^Payment Terms$/i),
    legal: split(doc.serviceTerms, 'Terms & Conditions', /^Terms (?:&|and) Conditions$/i),
  };
}

/** Presentation only. Never rewrite the scope or terms stored in a customer document. */
export type ProposalTextBlock =
  | { kind: 'section' | 'heading' | 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: Array<{ marker: string; text: string }> };

/** Retain explicit markers so clauses such as "4.2" and "b)" are never renumbered. */
const item = /^([-*•–]|(?:\d{1,3}\.)*\d{1,3}[.)]|\d{1,3}(?:\.\d{1,3})+|[a-zA-Z]\)|\([a-zA-Z0-9]{1,3}\))\s+(.+)$/;

function isHeading(line: string, marker?: string) {
  if (line.length > 110 || /[.!?]$/.test(line)) return false;
  if (marker && !/^\d+\.$/.test(marker)) return false;
  if (line.endsWith(':') || (/[A-Z]{2}/.test(line) && !/[a-z]/.test(line))) return true;
  // D-Tools uses plain title-case headings, including numbered contract sections.
  const title = line.replace(/^\d+\.\s+/, '');
  const words = title.split(/\s+/);
  return /^[A-Z]/.test(title) && words.length <= 10 &&
    words.every(word => /^[A-Z0-9]/.test(word) || /^(?:and|of|the|in|for|to|with|&|–|—)$/.test(word));
}

export function proposalTextBlocks(text: string, headings = true): ProposalTextBlock[] {
  const blocks: ProposalTextBlock[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) continue;
    const previous = lines[i - 1]?.trim() ? blocks[blocks.length - 1] : undefined;
    const match = item.exec(line);
    if (headings && isHeading(line, match?.[1])) {
      blocks.push({ kind: match ? 'section' : 'heading', text: line });
    } else if (match) {
      const [, marker, body] = match;
      const ordered = !/^[-*•–]$/.test(marker);
      const entry = { marker, text: body };
      if (previous?.kind === 'list' && previous.ordered === ordered) previous.items.push(entry);
      else blocks.push({ kind: 'list', ordered, items: [entry] });
    } else if (previous?.kind === 'paragraph') {
      previous.text += '\n' + line;
    } else {
      blocks.push({ kind: 'paragraph', text: line });
    }
  }
  return blocks;
}
