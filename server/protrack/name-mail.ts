import { authenticated } from './shipping-evidence';
import { bestAmazonItemName, isAmazonOrderEmail, pdfParse, shipmentStructuredText, type GmailClient } from './gmail';
import { isFreightQuote, isReturnMail, uniFiItems } from './review-evidence';
import { invoiceItems } from './invoice-items';
import { invoiceLabel, matchName, needsItemName, shipmentKey, type NameDocument, type Shipment } from './shipment-name';

type Part = {
  headers?: { name: string; value: string }[];
  parts?: Part[];
  filename?: string;
  mimeType?: string;
  body?: { data?: string; attachmentId?: string; size?: number };
};
type Message = { payload?: Part; labelIds?: string[] };
const orderRef = /\b(?:\d{3}-\d{7}-\d{7})\b/g;
const numbers = /\b(?:1Z[A-Z0-9]{16}|TBA\d{9,15}|[A-Z]{2}\d{9}US|\d{12,24})\b/gi;

function document(text: string, domain: string, keys: Set<string>, source: NameDocument['source']): NameDocument {
  const visible = text.replace(/https?:\/\/\S+/gi, ' ');
  const shipmentText = visible.replace(/\b(?:customer |vendor )?(?:account|acct|invoice)\s*(?:number|no\.?|#|id)\s*[:#]?\s*\d{12,24}\b/gi, ' ');
  const tracking = new Set((shipmentText.match(numbers) ?? []).map(n => n.toUpperCase()));
  for (const token of shipmentText.toUpperCase().match(/[A-Z0-9-]{9,36}/g) ?? []) {
    if (keys.has(token) && !token.includes('-')) tracking.add(token);
  }
  const orders = new Set(visible.match(orderRef) ?? []);
  for (const m of visible.matchAll(/\b(?:sales )?order\s*(?:#|number|no\.?|id)\s*[:#]?\s*([A-Z0-9-]{6,30})\b/gi)) {
    const id = m[1].toUpperCase();
    if (/\d/.test(id) && !tracking.has(id) && !/purchase\s+$/i.test(visible.slice(Math.max(0, m.index! - 18),m.index))) orders.add(id);
  }
  const rows = invoiceItems(visible);
  return { domain, source, tracking: [...tracking], orders: [...orders], label: invoiceLabel(rows),
    singleUnit: rows.length === 1 && rows[0].quantity === 1,
    split: tracking.size > 1 || orders.size > 1 || /\b(?:split shipment|ships? separately|partial shipment|box \d+ of [2-9]|backordered items)\b/i.test(visible) };
}

// Only use Gmail's authentication result, never quoted or forwarded content.
// A PDF is matched on its own identifiers, not all numbers in its email thread.
export async function messageDocuments(message: Message, keys: Set<string>,
  attachment: (id: string) => Promise<Buffer>, parse = pdfParse): Promise<NameDocument[]> {
  const root = message.payload;
  if (!root || message.labelIds?.some(v => ['SPAM','DRAFT','SENT'].includes(v))) return [];
  const headers = (key: string) => (root.headers ?? []).filter(h => h.name.toLowerCase() === key).map(h => h.value);
  const from = headers('from');
  const domain = /^(?:[^<>]*<)?[^@\s<>]+@([a-z0-9.-]+\.[a-z]+)>?$/i.exec(from[0]?.trim())?.[1].toLowerCase();
  const subject = headers('subject')[0] ?? '';
  if (from.length !== 1 || !domain || !authenticated(headers('authentication-results')[0] ?? '', domain) ||
      isReturnMail(subject) || isFreightQuote(subject) || /^\s*(?:re|fw|fwd):|cancel(?:led|ed|lation)|credit memo/i.test(subject)) return [];
  const bodies: string[] = [], pdfs: Part[] = [];
  function visit(part: Part) {
    if (part.mimeType === 'message/rfc822') return;
    if (part.mimeType === 'application/pdf' || /\.pdf$/i.test(part.filename ?? '')) pdfs.push(part);
    else if (part.body?.data && !part.filename && /^text\/(?:plain|html)$/i.test(part.mimeType ?? '')) {
      const value = Buffer.from(part.body.data, 'base64url').toString('utf8').slice(0,250_000);
      if (part.mimeType === 'text/plain') bodies.unshift(value);
      else bodies.push(shipmentStructuredText(value));
    }
    for (const child of part.parts ?? []) visit(child);
  }
  visit(root);
  const docs: NameDocument[] = [];
  const body = bodies.find(b => b.trim()) ?? '';
  const mail = document(subject + '\n' + body, domain, keys, 'email');
  if (!mail.label && bodies.length > 1 && domain !== 'amazon.com') {
    const alternative = document(subject + '\n' + bodies[1], domain, keys, 'email');
    if (alternative.label && !alternative.split) docs.push(alternative);
  }
  if (domain === 'amazon.com') {
    if (!isAmazonOrderEmail(from[0]) || mail.orders.length !== 1) return [];
    const name = bestAmazonItemName(subject, body);
    mail.label = name && !needsItemName(name) ? name : undefined;
    if (/\band \d+ more/i.test(subject) && !mail.label?.includes(' + ')) mail.label = undefined;
  } else if (domain === 'ui.com' || domain.endsWith('.ui.com')) {
    mail.label ??= uniFiItems(body);
  }
  docs.push(mail);
  if (pdfs.length > 3) return docs;
  for (const part of pdfs) {
    const data = part.body;
    if (!data || (data.size ?? 0) > 4_000_000 || /(?:return|credit[-_ ]?memo|quote|packing[-_ ]?label)/i.test(part.filename ?? '')) continue;
    const bytes = data.data ? Buffer.from(data.data, 'base64url') : data.attachmentId ? await attachment(data.attachmentId) : null;
    if (!bytes || bytes.length > 4_000_000 || bytes.toString('ascii', 0, 5) !== '%PDF-') continue;
    const pdf = await parse(bytes);
    if (pdf.text.length > 180_000 || /\b(?:credit memo|return authorization)\b/i.test(pdf.text)) continue;
    const doc = document(pdf.text, domain, keys, 'invoice');
    docs.push(doc);
  }
  return docs;
}

// One batched, read-only search. No ingestion, status updates or notifications.
// Trashed receipts are common with the business mailbox's auto-filing rules.
export async function lookupNames(gmail: GmailClient, packages: Shipment[], signal: AbortSignal) {
  const keys = new Set(packages.flatMap(p => !p.isReturn && shipmentKey(p) ? [shipmentKey(p)!] : []));
  const docs: NameDocument[] = [];
  const seen = new Set<string>();
  async function search(ids: Set<string>) {
    if (!ids.size) return;
    signal.throwIfAborted();
    const q = 'in:anywhere -in:spam -in:sent -in:drafts {' + [...ids].map(id => '"' + id + '"').join(' ') + '}';
    const { data } = await gmail.users.messages.list({ q, includeSpamTrash: true, maxResults: 32 });
    if (data.nextPageToken) throw new Error('Narrow the shipment batch');
    const queue: string[] = (data.messages ?? []).map((m: {id:string}) => m.id).filter((id: string) => id && !seen.has(id));
    for (let i = 0; i < queue.length; i += 3) {
      signal.throwIfAborted();
      const results = await Promise.all(queue.slice(i, i + 3).map(async id => {
        seen.add(id);
        const message = await gmail.users.messages.get({ id, format:'full' });
        return messageDocuments(message.data, keys, async attachmentId => {
          const part = await gmail.users.messages.attachments.get({ messageId:id, id:attachmentId });
          return Buffer.from(part.data.data, 'base64url');
        });
      }));
      docs.push(...results.flat());
    }
  }
  await search(keys);
  const orders = new Set(docs.flatMap(d => d.tracking.length === 1 && keys.has(d.tracking[0]) &&
    !d.split && !d.label && d.orders.length === 1 && !keys.has(d.orders[0]) ? d.orders : []));
  if (orders.size <= 10) await search(orders);
  return packages.map(p => matchName(p, docs));
}
