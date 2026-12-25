import { cleanItemTitle, withItemQuantity } from '@shared/protrack-titles';
import { amazonBoxTitle } from './amazon-title';
import type { InvoiceItem } from './invoice-items';
import { isReturnName } from './review-evidence';

export function codeOnly(value?: string | null) {
  return !!value && /^(?:\d+\/)?(?=[\w./-]*[\d/-])[\w./-]{3,64}$/i.test(value.trim());
}

export function needsItemName(value?: string | null) {
  const title = cleanItemTitle(value);
  return !value || !title || codeOnly(title) || /^(?:unknown\b|item name unavailable|unnamed\b)|\b(?:package|parcel|shipment)(?: [IV]+)?$|\bcompatible (?:with|for)\b|\.{3}$|…$|^\d+\/\S+/i.test(value) ||
    /\+\s*\d+ more\b/i.test(value) || title.length > 68 || /^[A-Z\d /-]{12,}$/.test(title) && title.includes('/');
}

// Format one item, never split a stored multi-product package on commas.
export function productLabel(value: string) {
  const title = cleanItemTitle(value);
  if (!title || isReturnName(title) || /(?:https?:|@|\$|[<>]|\b(?:password|secret|unsubscribe|invoice #|bill to|ship to)\b)/i.test(value)) return;
  const studio = /^APPLE (?:MAC )?STUDIO\s*\/\s*(M\d+ (?:MAX|ULTRA))(?:\/\d+[CG]){0,2}\/(\d+GB)\/(\d+[GT]B)$/i.exec(title);
  if (studio) return 'Apple Mac Studio ' + studio[1].replace(/MAX/i, 'Max').replace(/ULTRA/i, 'Ultra') +
    ' (' + studio[2].replace(/GB/i, ' GB') + ', ' + studio[3].replace(/([GT]B)/i, ' $1') + ')';
  if (codeOnly(title)) return;
  const speaker = /^([A-Z]+\d+\w*) Seasons On-Wall Series - Outdoor On-Wall Loudspeaker\b/i.exec(title);
  if (speaker) return speaker[1] + ' Outdoor On-Wall Speaker' + (/\(pair\)$/i.test(title) ? 's (pair)' : '');
  if (/^Triad\b.*\bSA1\b/i.test(title) && /streaming amplifier/i.test(title)) return 'Triad SA1 Streaming Amplifier';
  if (/professional certified network administrator.*\bkit\b.*Araknis/i.test(title)) return 'Araknis PCNA Network Kit';
  const core = title.split(/\s+\|\s+|\s+(?:compatible with|designed for|works with)\s+/i)[0];
  return core.length >= 12 ? core : title;
}

export function invoiceLabel(items: InvoiceItem[]) {
  const labels: string[] = [];
  for (const item of items) {
    const label = productLabel(item.name);
    if (!label || needsItemName(label) && label.length <= 68) return;
    labels.push(withItemQuantity(label, item.quantity));
  }
  return labels.length && labels.join(' + ').length <= 180 ? labels.join(' + ') : amazonBoxTitle(labels);
}

export type Shipment = {
  trackingNumber: string;
  amazonOrderRef?: string | null;
  amazonShipmentHash?: string | null;
  amazonMultipleBoxes?: boolean;
  isReturn?: boolean | null;
};
export type NameDocument = {
  domain: string;
  tracking: string[];
  orders: string[];
  label?: string;
  source: 'invoice' | 'email';
  split: boolean;
  singleUnit: boolean;
};
export type Suggestion = { name: string; source: 'invoice' | 'email' | 'order' };

export function shipmentKey(p: Shipment) {
  const key = p.trackingNumber.trim().toUpperCase();
  return /^(?=[A-Z0-9-]*\d)[A-Z0-9-]{9,36}$/.test(key) ? key : undefined;
}

export function canUseOrder(p: Shipment) {
  return !p.amazonShipmentHash && !p.amazonMultipleBoxes &&
    /^\d{3}-\d{7}-\d{7}$/.test(p.trackingNumber) && (!p.amazonOrderRef || p.amazonOrderRef === p.trackingNumber);
}

function unique(docs: NameDocument[], source: Suggestion['source']): Suggestion | undefined {
  const labels = new Set(docs.map(d => d.label).filter(Boolean));
  if (labels.size === 1) return { name: docs.find(d => d.label)!.label!, source };
}

// Match the shipment printed on the document itself. Never use a PO, SKU,
// supplier, or nearby delivery date as proof that an item is in this box.
export function matchName(p: Shipment, docs: NameDocument[]): Suggestion | undefined {
  const key = shipmentKey(p);
  if (!key || p.isReturn) return;
  const direct = docs.filter(d => d.tracking.includes(key));
  if (direct.some(d => d.split || d.tracking.length > 1)) return;
  const exact = direct.filter(d => d.tracking.length === 1 && !d.split && d.label);
  const invoices = exact.filter(d => d.source === 'invoice');
  if (invoices.length) return unique(invoices, 'invoice');
  if (exact.length) return unique(exact, 'email');
  if (canUseOrder(p)) {
    const orders = docs.filter(d => d.domain === 'amazon.com' && d.orders.includes(key));
    if (orders.some(d => d.split || d.tracking.length || d.orders.length !== 1)) return;
    return unique(orders, 'order');
  }
  // A separate confirmation can fill a missing product only when it came
  // from the same authenticated sender domain and contains a single unit.
  if (direct.some(s => s.orders.length > 1)) return;
  const candidates = docs.filter(d => !d.tracking.length && d.singleUnit && !d.split && d.label && d.orders.length === 1 &&
    direct.some(s => s.domain === d.domain && s.tracking.length === 1 && !s.split &&
      s.orders.length === 1 && s.orders[0] === d.orders[0]) &&
    !docs.some(other => other.orders.includes(d.orders[0]) && (other.split || other.tracking.some(n => n !== key))));
  return unique(candidates, 'order');
}
