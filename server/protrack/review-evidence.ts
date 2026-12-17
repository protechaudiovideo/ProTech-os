import { cleanItemTitle } from '@shared/protrack-titles';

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
  const names = table.split(/\s+\d+\s+\$[\d,]+\.\d\d/).slice(0, -1).map(name => cleanItemTitle(name))
    .filter(Boolean).slice(0, 6);
  return [...new Set(names)].join(', ').slice(0, 250) || undefined;
}
