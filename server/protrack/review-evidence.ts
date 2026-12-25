import { cleanItemTitle, withItemQuantity } from '@shared/protrack-titles';

// An estimate thread may quote an older dispatch. It isn't itself a new shipment.
export function isFreightQuote(subject: string) {
  return /\b(?:freight|shipping|delivery|shipment) (?:costs?|estimates?|quotes?|rates?|pricing)\b|\b(?:quote|estimate) (?:for )?(?:freight|shipping|delivery)\b/i.test(subject);
}

export function isReturnMail(subject: string) {
  return /\b(?:return(?:s|ing|ed)?|refund\w*|rma|prepaid label)\b/i.test(subject) &&
    !/\b(?:free returns?|return policy|return window|return by|no returns?)\b/i.test(subject);
}

export function isReturnName(name?: string | null) {
  return /^\s*(?:returns?|returning|rma)(?:\s+pending)?\s*[:#–—-]|^\s*return (?:to (?:sender|vendor)|label)\b/i.test(name ?? '');
}

// UniFi's order table repeats product / quantity / price. Exclude the surrounding
// progress tracker (which contains “Delivered” even on new orders) and footer.
export function uniFiItems(body: string) {
  const text = body.slice(0, 256_000).replace(/<[^<>]{0,4096}>|&(?:nbsp|#\d+);/gi, ' ').replace(/\s+/g, ' ');
  const table = text.split(/\border details\s+\d+\s+items?\b/i)[1]?.split(/\b(?:subtotal|track orders|shipping address)\b/i)[0];
  if (!table) return;
  const names: string[] = [];
  let start = 0;
  for (const row of table.matchAll(/\s+(\d{1,4})\s+\$[\d,]+\.\d\d/g)) {
    const title = cleanItemTitle(table.slice(start, row.index));
    if (title) names.push(withItemQuantity(title, Number(row[1])));
    if (names.length === 6) break;
    start = row.index! + row[0].length;
  }
  return [...new Set(names)].join(', ').slice(0, 250) || undefined;
}
