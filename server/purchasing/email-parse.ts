// Vendor email parsing (plan 5.4 step 6, PUR-090..PUR-094). BEST EFFORT: vendors change their emails without
// notice, so every pattern is tolerant and nothing here decides anything by itself. What is found (order numbers,
// the order total, tracking numbers, the PO name) is attached to the matching order as evidence, or the email
// waits on the Vendor inbox screen for a person. Patterns were written from the vendors' usual wording (ADI /
// SnapAV, Snap One Partner Store, B&H, Amazon, Origin, Home Depot, Tri-State); the fixtures in
// tests/server/fixtures/purchasing-emails are made-up examples of each.
import { detectCarrier, normalizeTracking } from './tracking';
import { vendorForEmail } from './vendors';

export interface InboundEmail { from?: string | null; subject?: string | null; text?: string | null; html?: string | null }

export interface ParsedEmail {
  vendor: string | null;
  kind: 'confirmation' | 'shipping' | 'invoice' | 'other';
  orderNumbers: string[];
  totalCents: number | null;
  tracking: Array<{ number: string; carrier: string }>;
  poName: string | null;
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d|table)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#?\w+);/g, (m, e: string) => ENTITIES[e.toLowerCase()] ?? (e.startsWith('#') ? String.fromCharCode(Number(e.slice(1)) || 32) : m))
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/** Vendor-specific order-number shapes, tried before the generic "Order number: …" label. */
const VENDOR_ORDER_PATTERNS: Record<string, RegExp[]> = {
  'Amazon Business': [/\b(\d{3}-\d{7}-\d{7})\b/g],
  'Snap One Partner Store': [/\b(SO-?\d{6,9})\b/gi],
  'SnapAV.com': [/\b(?:web order|order|sales order)\s*(?:number|no\.?|#)?\s*[:#]?\s*(\d{6,10})\b/gi, /\b(SO-?\d{6,9})\b/gi],
  'Tri-State': [/\b(W\d{6,9})\b/g],
  'Origin Acoustics': [/\b(?:sales order|order|SO)\s*(?:number|no\.?|#)?\s*[:#-]?\s*((?:SO-?)?\d{5,8})\b/gi],
  'Home Depot': [/\b(W\d{9}|H\d{4}-\d{5,6}|C\d{8,10})\b/g],
  'B&H': [/\border\s*(?:number|no\.?|#)\s*[:#]?\s*(\d{9,12})\b/gi],
};

const GENERIC_ORDER = /\b(?:order|sales order|web order|confirmation)\s*(?:number|no\.?|#|id)\s*[:#]?\s*([A-Z]{0,3}-?\d[A-Z0-9-]{3,24})\b/gi;

function collect(re: RegExp, text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))) if (m[1]) out.push(m[1].trim());
  return out;
}

export function parseMoney(s: string): number | null {
  const n = Number(s.replace(/[,$\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

export function findTotal(text: string): number | null {
  const strong = /(?:order total|grand total|total charged|amount charged|total amount|total due|invoice total)\s*[:\-]?\s*(?:USD\s*)?\$\s*([\d,]+\.\d{2})/gi;
  const s = collect(strong, text);
  if (s.length) return parseMoney(s[s.length - 1]!);
  const weak = /(?<![a-z])total\s*[:\-]?\s*(?:USD\s*)?\$\s*([\d,]+\.\d{2})/gi;
  const w = collect(weak, text);
  return w.length ? parseMoney(w[w.length - 1]!) : null;
}

export function findTracking(text: string): Array<{ number: string; carrier: string }> {
  const found = new Map<string, string>();
  const add = (n: string, hint?: string) => {
    const t = normalizeTracking(n);
    if (t.length >= 10 && !found.has(t)) found.set(t, detectCarrier(t, hint));
  };
  for (const n of collect(/\b(1Z[0-9A-Z]{16})\b/gi, text)) add(n, 'ups');
  for (const n of collect(/\b(TBA\d{9,15})\b/g, text)) add(n, 'amazon');
  for (const n of collect(/\b(9[2-5]\d{2}\s?\d{4}\s?\d{4}\s?\d{4}\s?\d{4}\s?\d{2,6})\b/g, text)) add(n, 'usps');
  // Labelled numbers ("Tracking number: 123456789012", "FedEx tracking # 7712…").
  for (const m of text.matchAll(/(ups|fed ?ex|usps|amazon)?[^\n]{0,20}?tracking\s*(?:number|no\.?|#|id)?\s*[:#]?\s*([A-Z0-9]{10,34})\b/gi)) {
    if (/\d{6,}/.test(m[2]!)) add(m[2]!, m[1] ?? (/fed ?ex/i.test(text) ? 'fedex' : undefined));
  }
  return [...found].map(([number, carrier]) => ({ number, carrier }));
}

export function findPoName(text: string): string | null {
  const m = /(?:P\.?\s?O\.?\s*(?:name|number|#|no\.?)?|purchase order|your reference|customer reference|job name)\s*[:#]\s*([^\n]{2,60})/i.exec(text);
  if (!m) return null;
  const v = m[1]!.trim().replace(/\s{2,}.*$/, '');
  return v && !/^\d+$/.test(v) ? v : v || null;
}

export function emailKind(subject: string, text: string): ParsedEmail['kind'] {
  const s = `${subject}\n${text.slice(0, 3000)}`;
  if (/\b(has shipped|have shipped|shipped|on (its|the) way|shipment|out for delivery|tracking (number|#|info))/i.test(s)) return 'shipping';
  if (/\binvoice\b/i.test(subject)) return 'invoice';
  if (/(order confirmation|confirm(ed|ing)? your order|thank you for your (order|purchase)|order (received|placed)|we('ve| have) received your order|sales order|order #|order number)/i.test(s)) return 'confirmation';
  return 'other';
}

export function parseVendorEmail(e: InboundEmail): ParsedEmail {
  const subject = (e.subject ?? '').trim();
  const text = (e.text?.trim() ? e.text : e.html ? htmlToText(e.html) : '').slice(0, 100_000);
  const vendor = vendorForEmail(e.from, subject, text);
  const both = `${subject}\n${text}`;
  const numbers = new Set<string>();
  for (const re of vendor ? VENDOR_ORDER_PATTERNS[vendor.name] ?? [] : Object.values(VENDOR_ORDER_PATTERNS).flat().filter((r) => !/\(\\d\{3\}-/.test(r.source))) {
    for (const n of collect(re, both)) numbers.add(n.toUpperCase());
  }
  if (!numbers.size) for (const n of collect(GENERIC_ORDER, both)) numbers.add(n.toUpperCase());
  const tracking = findTracking(both);
  // A tracking number is not an order number.
  for (const t of tracking) numbers.delete(t.number);
  return {
    vendor: vendor?.name ?? null,
    kind: emailKind(subject, text),
    orderNumbers: [...numbers].slice(0, 10),
    totalCents: findTotal(text),
    tracking,
    poName: findPoName(text),
    text,
  };
}
