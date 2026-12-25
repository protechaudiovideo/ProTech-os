/** Quantities come from a shipment line, never a leading model or measurement. */
export function withItemQuantity(name: string, quantity: number) {
  if (!Number.isSafeInteger(quantity) || quantity <= 1 || !name.trim()) return name;
  const prefix = '(' + quantity + ') ';
  if (name.startsWith(prefix)) return name;
  const suffix = [' ×' + quantity, ' x' + quantity, ' (' + quantity + ')'].find(s => name.endsWith(s));
  return prefix + (suffix ? name.slice(0, -suffix.length) : name);
}

type TitleContext = {
  trackingNumber?: string | null;
  poNumber?: string | null;
  order?: string | null;
  source?: string | null;
};

// Keep model numbers (U7, Era 100, K-AN8, etc.). Only remove standalone identifiers
// with a known format, an explicit label, or an exact match to this shipment.
const shipmentId = /\b(?:\d{3}-\d{7}-\d{7}|1Z[A-Z0-9]{16}|TBA\d{9,15}|(?:US|WK)\d{7,12}|SO-\d{5,}|[A-Z]{2}\d{9}US|\d{12,24})\b/gi;
const labelledId = /\b(?:(?:purchase |sales )?order|tracking|shipment|invoice|rma|s\.?o|p\.?o)\b\.?\s*(?:number|no\.?|id|ref\.?)?\s*[:#-]*\s*(?=[a-z\d./-]*\d)[a-z\d-]+(?:[./][a-z\d-]+)*\b/gi;
const brand = /^(?:k[- ]?array|unifi|ubiquiti)$/i;
const vendor = /^(?:amazon(?:\.com| business)?|b&h(?: photo)?|unifi store|(?:the )?home depot|snap|adi|snap (?:av|one)|origin acoustics|ups|usps|fedex|dhl)$/i;
const placeholder = /^(?:your|unnamed|unknown|return pending|refuse at (?:fedex|ups|usps)|items?|info icon|icon|logo|image|essentials|completed|pending|processing|preparing|ordered|shipped|delivered|confirmed|order placed|in transit|out for delivery|on (?:its|the) way|arriving|tracking|shipping|delivery|return|rma|po|\d+ (?:[a-z &-]+ )?items?)$/i;
const separator = /([ ]+[-–—/][ ]+|[ ]*[|·•][ ]*)/;

function isLabel(value: string, source?: string | null) {
  if (placeholder.test(value) || /^(?:p\.?o\.?\s*[:#]|ordered on amazon\b)|\b(?:package|shipment|tracking)$/i.test(value)) return true;
  const bare = value.replace(/^your /i, '').replace(/^(?:package|shipment|order) from /i, '')
    .replace(/\b(?:has (?:been )?)?(?:order|package|parcel|shipment|tracking|delivery|shipping|return|shipped|delivered|confirmed)(?: (?:details?|information|update|confirmation|notice|number|label|tracking|status))?[!.]?$/i, '').trim();
  return !bare || vendor.test(bare) || brand.test(bare) || placeholder.test(bare) || source?.toLowerCase() === bare.toLowerCase();
}

/** A display name only. Missing item evidence should never promote an order ID to a review title. */
export function cleanItemTitle(name: string | null | undefined, context: TitleContext = {}): string | undefined {
  if (!name || name.length > 1024) return;
  let title = name
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/&amp;/gi, '&').replace(/&(?:quot|#34);|[“”]/gi, '"').replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ').trim()
    .replace(/^(?:your )?amazon(?:\.com| business)?(?:\s*:\s*|\s+(?=order\b))/i, '')
    .replace(/\s+(?:and |\+)\d+ more(?: items?)?$/i, '')
    .replace(/^(?:your )?(?:amazon(?:\.com| business)? )?(?:order of|return (?:of|for)|(?:ordered|shipped|delivered|out for delivery|arriving[^:]*|return|item|product)\s*:)\s*/i, '')
    .replace(/^(?:\d+\s*[x×]?\s*)?"(.+?)"(?:\s+(?:has (?:been )?)?(?:shipped|arrived|delivered))?$/i, '$1')
    // Existing operator-entered names often end in a vendor and one or more return/order IDs.
    .replace(/[(\[][^()[\]]{0,120}\b(?:rma|p\.?o|so|order|tracking|WK\d{7,12})\b[^()[\]]{0,120}[)\]]/gi, ' ')
    .replace(/\((?:b&h(?: photo)?|snap|amazon|unifi store|home depot) #?[a-z]*\d{5,}\)/gi, ' ')
    .replace(labelledId, ' ')
    .replace(shipmentId, ' ');

  for (const id of [context.trackingNumber, context.order, context.poNumber]) {
    if (!id?.trim() || id.length > 500 || /^\d{1,4}$/.test(id.trim())) continue;
    const literal = id.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    title = title.replace(new RegExp(`(?<![\\w-])${literal}(?![\\w-])`, 'gi'), ' ');
  }

  // Drop vendor-only segments surrounding an item. Preserve the punctuation in
  // product names such as "Ubiquiti - G3 Reader Pro" and "White (6-pack)".
  const parts = title.replace(/\(\s*(?:p\.?o\.?\s*[:#]?)?\s*\)|\[\s*\]/gi, '').trim().split(separator);
  const items: string[] = [];
  let prefix = '';
  for (let i = 0; i < parts.length; i += 2) {
    const part = parts[i].replace(/\s+/g, ' ').replace(/^[\s:;,#–—-]+|[\s:;,#–—-]+$/g, '')
      .replace(/^"(.+)"$/, '$1').replace(/(?:\.\.\.|…)$/, '').trim();
    if (brand.test(part) && !items.length) prefix = part;
    if (!/[a-z]/i.test(part) || isLabel(part, context.source)) continue;
    if (/^(?:your (?:amazon(?:\.com)? )?(?:order|package|shipment|return)|track (?:your |my )?(?:package|order)|view (?:your )?order|order (?:summary|details)|shipping (?:address|confirmation)|thank you)\b|https?:|www\.|@|<|>/i.test(part)) continue;
    if (items.length) items.push(parts[i - 1]);
    else if (prefix) items.push(prefix, parts[i - 1]);
    items.push(part);
  }
  return items.join('') || undefined;
}
