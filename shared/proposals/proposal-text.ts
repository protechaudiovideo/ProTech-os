import type { CustomerDocument } from './document';

/** Use existing section titles as headings instead of repeating them as the first line. */
export function proposalSections(doc: CustomerDocument) {
  const split = (source: string, fallback: string, header: RegExp) => {
    const [first, ...rest] = source.trim().split(/\r?\n/);
    return header.test(first.trim())
      ? { title: first.trim(), body: rest.join('\n').trim() }
      : { title: fallback, body: source };
  };
  const profile = doc.companyIntro?.trim();
  const intro = (profile || doc.summary.trim()).split(/\r?\n(?=Company Profile (?:&|and) Services\s*(?:\r?\n|$))/i)
    .filter(Boolean)
    .map(text => split(text, profile ? 'Company profile' : 'Summary', /^(?:Philosophy|Company Profile (?:&|and) Services)$/i));
  if (profile && doc.summary.trim()) intro.push({ title: 'Project overview', body: doc.summary });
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

export function proposalTextBlocks(text: string, headings = true, roomNames?: ReadonlySet<string>): ProposalTextBlock[] {
  const blocks: ProposalTextBlock[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) continue;
    const previous = lines[i - 1]?.trim() ? blocks[blocks.length - 1] : undefined;
    const match = item.exec(line);
    if (headings && (roomNames?.has(line) || isHeading(line, match?.[1]))) {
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

// The estimator historically interleaved capacity calculations and customer
// caveats. Match its whole generated bullets only. Keep contract language,
// storage/retention assumptions and any authored annotations intact.
const calculations = [
  /^• Network · \d+(?:\/\d+)? ports \(\d+ PoE, \d+ LAN, \d+ extra drops, 1 uplink\)\. Known PoE [\d.]+ W, [\d.]+(?:\/[\d.]+)? W with 20% allowance\.$/,
  /^• Rack · \d+\/\d+U occupied including \d+U of vents\. \d+U empty \(\d+%\)\.$/,
  /^• Rack · \d+U known, including ventilation\. At least \d+U required with 20% empty\.$/,
  /^• Origin [^·]+ · \d+ outputs for [^·]+ · (?:70V at [\d.]+ W|low impedance) · peak channel \d+%\.$/,
  /^• KGEAR [^·]+ · [^·]+ · [^·]+ · \d+ × [^·]+ at [\d.]+ Ω on \d+ channels\.$/,
];

export function splitQuoteAssumptions(assumptions: string) {
  const engineering: string[] = [];
  const customer: string[] = [];
  for (const line of assumptions.split(/\r?\n/)) {
    (calculations.some(pattern => pattern.test(line)) ? engineering : customer).push(line);
  }
  return { engineering, customer: engineering.length ? customer.join('\n') : assumptions };
}

export function updateCustomerAssumptions(assumptions: string, edited: string) {
  const { engineering, customer } = splitQuoteAssumptions(assumptions);
  if (customer === edited) return assumptions;
  return [...engineering, edited].filter(Boolean).join('\n');
}
