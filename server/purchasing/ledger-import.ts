// A historical order ledger contains purchases, credits and outbound postage in the same sheet.
// None of these records can enter the order-placement queue.
import { CsvError, isBlankRecord, parseDelimited } from '@shared/proposals/csv';
import { sha256 } from '../lib/crypto';
import { badRequest } from '../lib/http';
import { VENDORS } from './vendors';

export const kinds = ['purchase', 'pickup', 'shipment', 'postage', 'refund', 'return', 'cancelled', 'review'] as const;
export type LedgerKind = typeof kinds[number];
export type LedgerEvidence = {
  source: 'ledger' | 'gmail';
  date: string | null;
  vendor: string;
  orderNumber: string | null;
  item: string;
  sku: string | null;
  qty: number | null;
  unitPrice: number | null;
  total: number | null;
  currency: string | null;
  shipTo: string | null;
  tracking: string | null;
  emailLink: string | null;
  returnBy: string | null;
  status: string;
  kind: LedgerKind;
  needsReview: boolean;
};

const columns = 'date vendor order_number item sku qty unit_price total currency ship_to tracking email_link return_by status'.split(' ');
const norm = (s: string | null) => (s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const clean = (s: string) => /^(?:n\/?a|none|unknown|-|—|\?)?$/i.test(s.trim()) ? null : s.trim();

export function classify(item: string, vendor: string, status: string, shipTo: string | null, total: number | null): LedgerKind {
  const s = status.replace(/[_-]/g,' ');
  if (/pirate ship/i.test(vendor) || /^(outbound|shipping label|postage|return label)\b/i.test(item)) return 'postage';
  if (/\b(cancelled|canceled|voided)\b/i.test(s) || /^cancell?ed\b/i.test(item)) return 'cancelled';
  if ((total ?? 0) < 0 || /\b(credit|credited|refund|refunded)\b/i.test(s) || /^(credit|refund)\b/i.test(item)) return 'refund';
  if (/\b(rma|return|returned|replacement|exchange)\b/i.test(s) || /^(return|rma|exchange|replacement)\b/i.test(item)) return 'return';
  if (/^(invoice payment|payment|tax|shipping fee|service fee|freight|grille paint)\b/i.test(item)) return 'review';
  if (/\b(will[ -]?call|pickup|picked up|pick up|bopis|courier)\b/i.test([s,shipTo,item].join(' '))) return 'pickup';
  return /^(ordered|order placed|purchased|paid|invoiced|delivered|shipped|received|completed?|in transit|confirmed)\b/i.test(s) ? 'purchase' : 'review';
}

// The source sheet doesn't provide stable line IDs. Match by vendor, order, type and product.
// A changed quantity/price on the same identity is a conflict, never a silent overwrite.
export function identity(row: LedgerEvidence) {
  if (row.source === 'gmail') return sha256(JSON.stringify([row.source,row.emailLink,row.sku,row.item]));
  const parts = [row.source, row.vendor, row.orderNumber, row.kind, row.sku, row.item];
  if (!row.orderNumber) parts.push(row.date, row.tracking);
  return sha256(JSON.stringify(parts.map(norm)));
}

function day(raw: string, name: string) {
  const v = clean(raw);
  if (!v) return null;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
  const date = us ? [us[3],us[1]!.padStart(2,'0'),us[2]!.padStart(2,'0')].join('-') : v;
  const t = Date.parse(date);
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(t) || new Date(t).toISOString().slice(0,10) !== date) throw Error('Check '+name+' (YYYY-MM-DD).');
  return date;
}
function amount(raw: string, name: string) {
  const v = clean(raw);
  if (!v) return null;
  const token = v.replace(/^\((.*)\)$/, '-$1');
  if (!/^-?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,4})?$/.test(token)) throw Error('Check '+name+'.');
  const n = Number(token.replace(/[$,]/g,''));
  if (Math.abs(n)>1e9) throw Error('Check '+name+'.');
  return n;
}

// Imported notes regularly include addresses, mailbox links, discounts and
// phone numbers. Retain the purchase fields, never pass raw notes to search.
const sensitive = /(?:https?:|www\.|@|\$|\bUSD\b|\b(?:ship(?:ped)? to|deliver(?:ed)? to|billing|serial|tel|email|phone|address|password|passcode|contact|invoice total|card|amex|visa|mastercard|payment|customer|client|tracking|PO name|secret|token|login|account|pin)\b|\b\d{3}[-. ]\d{3}[-. ]\d{4}\b|\b\d{1,6}\s.{2,35}\b(?:st|ave|rd|road|street|dr|drive|ln|lane|blvd)\b)/i;

export function itemLabel(raw: string, sku: string | null) {
  const label = raw.split(/[;|\r\n]|\s+[—–]\s+/)[0].trim();
  if (/^Constant Contact subscription$/i.test(label)) return label;
  return !label || sensitive.test(label) || label.length > 180 ? sku ?? 'Order item' : label;
}

function structuredOrder(value: string | null) {
  if (!value || sensitive.test(value)) return null;
  const tokens = value.match(/\b(?:[A-Z]{0,5}-?)?\d[A-Z0-9-]{3,39}\b/gi);
  if (tokens?.length === 1) return tokens[0];
  return /^[#]?[A-Z0-9_-]{1,45}$/i.test(value) ? value.replace(/^#/,'') : null;
}

function displayStatus(raw: string, kind: LedgerKind) {
  const first = /^(?:picked up|pickup|fulfilled|paid|ordered|order placed|confirmed|delivered|shipped|invoiced|purchased|received|in transit|completed?)\b/i.exec(raw.replace(/[_-]/g,' '));
  return (kind==='purchase' || kind==='pickup') && first ? first[0] : kind;
}

export type LedgerIssue = {line:number;reason:string};
export function parseOrderLedger(csv: string) {
  if (csv.includes('\0') || Buffer.byteLength(csv)>1_500_000) throw badRequest('Upload a text CSV under 1.5 MB.');
  let records;
  try { records = parseDelimited(csv).filter(r=>!isBlankRecord(r.cells)); }
  catch(err) { if (err instanceof CsvError) throw badRequest('Malformed CSV near line '+err.line+'.'); throw err; }
  const header = records.shift()?.cells.map(c=>norm(c).replace(/ /g,'_')) ?? [];
  if (header.length!==columns.length || columns.some(c=>!header.includes(c))) throw badRequest('Use the original Orders Ledger columns in the header. Expected '+columns.join(', ')+'.');
  if (!records.length || records.length>5000) throw badRequest('Choose a file with 1–5,000 data rows.');
  const issues: LedgerIssue[] = [];
  const entries = new Map<string, {line:number;row:LedgerEvidence}>();
  let duplicates=0;
  for (const {line,cells} of records) {
    try {
      if (cells.length!==header.length || cells.some(c=>c.length>16_384)) throw Error('Check column count and length.');
      const get=(name:string)=>cells[header.indexOf(name)]!.trim();
      const vendor=clean(get('vendor')), item=clean(get('item'));
      if (!item || !vendor) throw Error('Vendor and item are required.');
      const qty = amount(get('qty'), 'quantity');
      const status = get('status');
      const date = day(get('date'), 'date');
      const shipTo = clean(get('ship_to'));
      let ambiguous = /\bneeds review\b/i.test(status);
      function price(name: string) {
        const raw = get(name);
        if (clean(raw) && /[a-z]/i.test(raw)) {
          ambiguous = true;
          return null;
        }
        return amount(raw, name);
      }
      const unitPrice = price('unit_price'), total = price('total');
      const deadline = clean(get('return_by'));
      let returnBy: string | null = null;
      if (deadline) {
        // A plain date can have a weekday prefix. Do not guess an expiry date
        // from a free-text RMA policy or a note containing multiple dates.
        try { returnBy = day(deadline.replace(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+/i,''), 'return deadline'); }
        catch { ambiguous = true; }
      }
      const rawOrder = clean(get('order_number'));
      const orderNumber = structuredOrder(rawOrder);
      const part = clean(get('sku'));
      const sku = part && /^[a-z\d][a-z\d./_+-]{0,59}$/i.test(part) && !sensitive.test(part) ? part : null;
      const tracking = clean(get('tracking'));
      const currency = clean(get('currency'));
      const kind = classify(item,vendor,status,shipTo,total);
      const vendorLabel = VENDORS.find(v => v.aliases.includes(norm(vendor)))?.name ??
        (!sensitive.test(vendor) && /^[\p{L}\d .,()&'#+_-]{1,80}$/u.test(vendor) ? vendor : 'Other vendor');
      const row: LedgerEvidence = {
        source:'ledger', vendor:vendorLabel, item:kind === 'postage' ? 'Shipping label' : itemLabel(item,sku),
        qty, status:displayStatus(status,kind), orderNumber, sku, total, date, kind, unitPrice,
        currency:currency && /^[a-z]{3}$/i.test(currency) ? currency.toUpperCase() : null,
        tracking:tracking && /^[a-z\d-]{5,45}$/i.test(tracking) && !sensitive.test(tracking) ? tracking : null,
        shipTo:null, emailLink:null, returnBy,
        needsReview:ambiguous || kind==='review' || !date || !orderNumber || vendorLabel==='Other vendor' ||
          ((kind==='purchase'||kind==='pickup') && (!sku || !qty || qty<1 || !Number.isInteger(qty))),
      };
      // Hash original identifiers before masking, so two different source rows
      // can never collapse into one merely because we hid a private note.
      const key = identity({...row, item, vendor, orderNumber:rawOrder, sku:part, tracking});
      const prior = entries.get(key);
      if (prior) {
        if (JSON.stringify(prior.row)!==JSON.stringify(row)) throw Error('Conflicts with line '+prior.line+'. Reconcile this order line first.');
        duplicates++;
      } else entries.set(key,{line,row});
    } catch(err) { issues.push({line,reason:err instanceof Error ? err.message : 'Invalid row.'}); }
  }
  return {entries,issues,duplicates,count:records.length,digest:sha256(csv)};
}
