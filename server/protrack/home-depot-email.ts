import { withItemQuantity } from '@shared/protrack-titles';

// Conservative, dependency-free extraction from Home Depot shipping notices.
// Do not infer a product from arbitrary text near a tracking number.
const decode = (value: string): string => value
  .replace(/&#(?:x([0-9a-f]+)|([0-9]+));/gi, (_, hex, dec) => {
    const code = parseInt(hex || dec, hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
  })
  .replace(/&nbsp;?(?![a-z0-9])|&(?:amp|lt|gt|quot|apos|ndash|mdash|#39);/gi, entity => ({
    '&amp;': '&', '&nbsp;': ' ', '&lt;': '<', '&gt;': '>', '&quot;': '"',
    '&apos;': "'", '&ndash;': '–', '&mdash;': '—', '&#39;': "'",
  })[entity.toLowerCase().replace(/^&nbsp$/, '&nbsp;')] || ' ');

const clean = (value: string): string => decode(value).replace(/<[^>]*>/g, ' ')
  .replace(/[\u200b-\u200f\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();

const field = /\b(?:(?:Job\s*\/\s*PO\s*(?:Number|#)?|PO\s*(?:Number|#)|Order\s*(?:Number|#)|Tracking\s*(?:Number|#)?|Ship(?:ping)?\s*(?:To|Date|Method)|Delivery\s*(?:Date|Address)?|Carrier|Quantity|Qty|Item|Product|Description|Subtotal|Total|View\s+(?:Order|Tracking)|Estimated\s+Delivery)\s*:|Customer\s+Phone\s+Number\b)/i;
const garbage = /(?:https?:\/\/|www\.|@media|[{}]|!important|(?:view|track)\s+(?:your\s+)?(?:order|package|shipment)|(?:shop|buy)\s+now|unsubscribe|privacy\s+policy|customer\s+service)/i;
const address = /(?:\b\d{1,6}\s+[\w.' -]+\s+(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd|way|court|ct)\b|\bP\.?\s*O\.?\s*Box\s+\d+\b|\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b)/i;

function linesFromEmail(source: string): string[] {
  const html = /<[a-z][\s\S]*?>/i.test(source);
  const prepared = source
    .replace(/<(?:style|script|head)\b[^>]*>[\s\S]*?<\/(?:style|script|head)>/gi, '')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/<\/?(?:tr|td|th|div|p|li|h[1-6]|section|article|table)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, html ? ' ' : '');
  return prepared.split(/\r?\n/).map(clean).filter(Boolean);
}

export function extractHomeDepotJobPO(source: string): string | undefined {
  const lines = linesFromEmail(source);
  for (let i = 0; i < lines.length; i++) {
    const label = /\bJob\s*\/\s*PO\s*(?:Number|#)?\s*:?\s*/i.exec(lines[i]);
    if (!label) continue;
    // A table often puts the label in its own cell. Never traverse more than one cell.
    let value = lines[i].slice(label.index + label[0].length).trim();
    if (!value && i + 1 < lines.length) value = lines[i + 1];
    value = value.replace(/^#\s*/, '').split(field)[0]
      .replace(/\s+(?:estimated\s+delivery|arriving\s+(?:by|on)|delivery\s+(?:by|on|date|status)|shipped\s+(?:by|on)|tracking\s+(?:number|#)|customer\s+phone\s+number)\b.*$/i, '')
      .replace(/\s+(?:by\s+)?(?:FedEx|UPS|USPS)\b.*$/i, '')
      .replace(/\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\b.*$/i, '')
      .replace(/[,;:\s.]+$/, '').trim();
    if (value && value.length <= 79 && /[a-z0-9]/i.test(value) &&
        !field.test(value) && !garbage.test(value) && !address.test(value) &&
        !/^(?:#|n\/a|none|not applicable|\d{1,6}\s+\w+\s+(?:apt|suite|unit))$/i.test(value)) {
      return value;
    }
  }
  return undefined;
}

const nonProduct = /^(?:home depot(?: package| order)?|package|shipment|tracking|carrier|status|delivery|expected|estimated|ship(?:ping)?|order|date|qty|quantity|price|total|subtotal|sku|upc|model|ground|express|priority|standard|economy|fedex|ups|usps|view|shop|buy|click|manage|track|return|customer|contact|address|payment|billing|thank you)\b/i;
const nonProductImage = /^(?:the\s+)?(?:home\s*depot\s*)?(?:logo|banner|icon|download\s+(?:the\s+)?app|free\s+shipping|app\s+store|google\s+play|facebook|instagram|twitter|social\s+media|email\s+icon)\b/i;
function product(value: string): string | undefined {
  const raw = clean(value);
  // A dimension like 2 x 4 lumber is not a count.
  const prefix = /^(\d{1,4})\s*[x×]\s+(?=[a-z])/i.exec(raw);
  const name = prefix ? raw.slice(prefix[0].length) : raw;
  if (name.length < 5 || name.length > 180 || !/[a-z]{2}/i.test(name) ||
      nonProduct.test(name) || garbage.test(name) || address.test(name) ||
      field.test(name) || /\b(?:tracking|order)\s*(?:number|#|id)\b/i.test(name) ||
      /^(?:\$[\d,.]+|[\d\s#-]+)$/i.test(name) || /^(?:https?:|www\.)/i.test(name)) return undefined;
  return prefix ? withItemQuantity(name, Number(prefix[1])) : name;
}

type Candidate = { name: string; position: number; weight: number };
function productCandidates(source: string): Candidate[] {
  const results: Candidate[] = [];
  function add(name: string, position: number, end: number, weight: number) {
    // Accept only the adjacent quantity field, never a later item or shipment.
    const adjacent = clean(source.slice(end, end + 240));
    const count = /^(?:qty|quantity)\b\s*:?\s*(\d{1,4})\b/i.exec(adjacent);
    results.push({ name: count ? withItemQuantity(name, Number(count[1])) : name, position, weight });
  }
  const html = /<[a-z][\s\S]*?>/i.test(source);
  if (html) {
    const links = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let match: RegExpExecArray | null;
    while ((match = links.exec(source))) {
      if (!/\bhref\s*=\s*["'][^"']*\/p\/[^"']*["']/i.test(match[1])) continue;
      const visible = product(match[2].replace(/<img\b[^>]*>/gi, ''));
      const alt = /<img\b[^>]*\balt\s*=\s*["']([^"']+)["'][^>]*>/i.exec(match[2]);
      const title = visible || (alt && !nonProductImage.test(clean(alt[1])) && product(alt[1]));
      if (title) add(title, match.index, links.lastIndex, 3);
    }
    const images = /<img\b[^>]*>/gi;
    while ((match = images.exec(source))) {
      const alt = /\balt\s*=\s*["']([^"']+)["']/i.exec(match[0]);
      const title = alt && !nonProductImage.test(clean(alt[1])) && product(alt[1]);
      if (title) add(title, match.index, images.lastIndex, 2);
    }
  }
  // Explicit descriptors only. Text after an unlabeled tracking line can be anything.
  const descriptor = /\b(?:Item|Product|Description)\s*:\s*([^\r\n<]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = descriptor.exec(source))) {
    const label = match[1].split(field)[0];
    const name = product(label);
    if (name) add(name, match.index, descriptor.lastIndex - match[1].length + label.length, 2);
  }
  if (html) {
    // A label and its value may be in separate table cells.
    const cells = Array.from(source.matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi));
    for (let i = 0; i + 1 < cells.length; i++) {
      if (!/^(?:Item|Product|Description)\s*:?\s*$/i.test(clean(cells[i][1]))) continue;
      const name = product(cells[i + 1][1]);
      if (name) add(name, cells[i + 1].index!, cells[i + 1].index! + cells[i + 1][0].length, 2);
    }
  }
  return results;
}

export function extractHomeDepotItemName(source: string, trackingNumber: string): string | undefined {
  const candidates = productCandidates(source);
  if (!candidates.length) return undefined;
  const escaped = trackingNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const occurrences = Array.from(source.matchAll(new RegExp(escaped, 'gi'))).map(m => m.index!);
  if (!occurrences.length) {
    // A single clearly labeled item is safe even when the tracking number is absent.
    return candidates.length === 1 ? candidates[0].name : undefined;
  }
  const headings = Array.from(source.matchAll(/\b(?:shipment|package)\s*(?:#\s*)?\d+\s*(?:of\s*\d+)?\b/gi)).map(m => m.index!);
  const section = (position: number) => headings.filter(p => p < position).length;
  const trackingPositions = Array.from(source.matchAll(/\b(?:1Z[A-Z0-9]{16}|\d{12,22}|(?:94|92)\d{18,20})\b/gi))
    .map(m => ({ position: m.index!, value: m[0].toUpperCase() }));
  const wanted = trackingNumber.toUpperCase();
  // Without headings, assign only to the closest tracking number. Never borrow
  // an item from another shipment merely because it appears later in the email.
  const assigned = candidates.filter(c => {
    if (headings.length) return occurrences.some(position => section(position) === section(c.position));
    const nearest = trackingPositions.reduce((best, entry) =>
      !best || Math.abs(entry.position - c.position) < Math.abs(best.position - c.position)
        ? entry : best, undefined as (typeof trackingPositions)[number] | undefined);
    return nearest ? nearest.value === wanted :
      occurrences.some(position => Math.abs(position - c.position) === Math.min(...occurrences.map(p => Math.abs(p - c.position))));
  });
  if (!assigned.length) return undefined;
  const unique = new Map<string, string>();
  for (const { name } of assigned.sort((a, b) => a.position - b.position)) {
    const key = name.replace(/^\(\d+\) /, '').toLowerCase();
    if (!unique.has(key) || /^\(\d+\) /.test(name)) unique.set(key, name);
  }
  return [...unique.values()].join(', ');
}

export function shouldUpgradeHomeDepotName(existing: string | null | undefined, incoming: string | null | undefined): boolean {
  if (!incoming || incoming === existing || !product(incoming)) return false;
  if (!existing || /^(?:&nbsp;?|home depot package|home depot order|package|shipment|unknown|item|product)$/i.test(existing.trim())) return true;
  return !product(existing) && /^(?:fedex|ups|usps|ground|express|priority|standard|economy|delivery|tracking|view|track|ship(?:ping)?|order)\b/i.test(existing.trim());
}

export function isDirtyHomeDepotPO(value: string | null | undefined): boolean {
  if (!value) return false;
  return value.length > 79 || garbage.test(value) || address.test(value) || field.test(value) ||
    /[\r\n{}]/.test(value);
}