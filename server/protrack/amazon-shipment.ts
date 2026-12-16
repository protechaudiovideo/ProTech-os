import { createHash } from 'node:crypto';

// Amazon Business sends both plain-text and HTML copies of the same tracking
// link. Decode the one known wrapper locally. Never visit or retain mail URLs.
function amazonUrl(value: string): URL | undefined {
  if (!/^https:\/\/(?:www|business)\.amazon\.com\//i.test(value) ||
      /[\s\\#]|%(?![0-9a-f]{2})/i.test(value)) return;
  try {
    return new URL(value);
  } catch {
    return;
  }
}

/** A shipment fingerprint for matching mail, never a carrier tracking number. */
export function amazonParcelLink(text: string, order: string) {
  if (!/^\d{3}-\d{7}-\d{7}$/.test(order) || text.length > 1_048_576) return;
  let shipment: string | undefined;
  let packageIndex: string | undefined;
  let count = 0;
  for (const match of text.matchAll(/(?:^|[\s"'<>])(https:\/\/[^\s"'<>]+)/gi)) {
    // Fail closed rather than pick the first ID if the scan would be incomplete.
    if (++count > 256 || match[1].length > 8192) return;
    let link = amazonUrl(match[1].replace(/&amp;/gi, '&'));
    if (link?.hostname === 'www.amazon.com' && link.pathname === '/gp/f.html') {
      const targets = link.searchParams.getAll('U');
      if (targets.length > 1) return;
      if (!targets.length) continue;
      link = amazonUrl(targets[0]);
    }
    if (!link || !/^\/(?:abredir\/)?progress-tracker\/package\/?$/.test(link.pathname)) continue;
    const orders = link.searchParams.getAll('orderId');
    if (!orders.includes(order)) continue;
    const ids = link.searchParams.getAll('shipmentId');
    if (orders.length !== 1 || ids.length !== 1 || !/^[a-z0-9_-]{1,64}$/i.test(ids[0])) return;
    if (shipment && shipment !== ids[0]) return;
    const indices = link.searchParams.getAll('packageIndex');
    if (indices.length > 1 || (indices.length && !/^\d{1,5}$/.test(indices[0]))) return;
    if (indices.length && packageIndex !== undefined && packageIndex !== indices[0]) return;
    packageIndex ??= indices[0];
    shipment = ids[0];
  }
  if (!shipment) return;
  return {
    hash: createHash('sha256').update(shipment).digest('hex'),
    // An email packageIndex is not an API packageId. Never assume
    // either zero- or one-based indexing across different Amazon systems.
    packageRef: packageIndex === undefined ? undefined : 'email:' + Number(packageIndex),
  };
}

export function amazonShipmentId(text: string, order: string): string | undefined {
  return amazonParcelLink(text, order)?.hash;
}

/** Only accept explicit carrier numbers or Amazon Logistics IDs. Never infer
 * tracking from bare order, invoice, ASIN or portal reference numbers. */
export function amazonParcelNumbers(text: string, carriers: { carrier: 'ups' | 'fedex' | 'usps'; trackingNumber: string }[]) {
  const found = new Map<string, { carrier: 'amazon' | 'ups' | 'fedex' | 'usps'; trackingNumber: string }>();
  for (const candidate of carriers) found.set(candidate.trackingNumber, candidate);
  const visible = text.replace(/https?:\/\/[^\s"'<>]+/gi, ' ').replace(/<[^<>]{0,4096}>/g, ' ');
  for (const [id] of visible.matchAll(/\bTBA\d{12}\b/gi)) {
    const trackingNumber = id.toUpperCase();
    found.set(trackingNumber, { trackingNumber, carrier: 'amazon' });
  }
  return [...found.values()];
}
