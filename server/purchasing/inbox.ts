// The vendor email inbox (plan 5.4 step 6, PUR-090..PUR-096). Confirmation and shipping emails forwarded from
// contact@ arrive at /api/purchasing/inbound-email. Each is parsed (best effort, email-parse.ts), stored once,
// and matched to an order: by the vendor's order number, else by vendor + PO name when exactly one open order fits.
// A matched email adds evidence to the order: tracking numbers become shipments (and ProTrack packages), a total or
// order number that disagrees with what GrokBot reported is flagged for Ben. Unmatched emails wait on the Vendor
// inbox screen, where a person attaches them to an order or dismisses them. This replaces the daily Gmail-plus-Trash
// scan; it never replies to anyone.
import { and, desc, eq, inArray } from 'drizzle-orm';
import { purchaseOrders, vendorEmails, type OrderMismatch, type PurchaseOrder, type VendorEmail } from '@shared/schema';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { conflict, notFound } from '../lib/http';
import { getPurchasingSettings } from './context';
import { parseVendorEmail, type InboundEmail } from './email-parse';
import { addEvent, getOrderRow, orderTitle, purchasingRecipients, type Actor } from './orders';
import { addShipment } from './tracking';
import { notify } from '../platform/notifications';

const key = (s: unknown) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const MATCHABLE = ['claimed', 'placed', 'shipped', 'partial', 'received'] as const;
const dollars = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Accepts the usual inbound-email JSON shapes: { from, subject, text, html } or Postmark's { From, Subject, TextBody, HtmlBody }. */
export function normalizeInbound(body: unknown): InboundEmail & { receivedAt?: Date } {
  const b = (body ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' ? v : null);
  let from = s(b.from) ?? s(b.From) ?? s((b.from as { address?: string })?.address) ?? s(b.sender);
  let subject = s(b.subject) ?? s(b.Subject);
  let text = s(b.text) ?? s(b.TextBody) ?? s(b['body-plain']) ?? s(b.plain);
  const html = s(b.html) ?? s(b.HtmlBody) ?? s(b['body-html']);
  const raw = s(b.raw) ?? s(b.RawEmail);
  if (raw && !text && !html) {
    // A raw message: take From/Subject from the headers and the rest as text.
    const [head, ...rest] = raw.split(/\r?\n\r?\n/);
    from = from ?? /^from:\s*(.+)$/im.exec(head ?? '')?.[1] ?? null;
    subject = subject ?? /^subject:\s*(.+)$/im.exec(head ?? '')?.[1] ?? null;
    text = rest.join('\n\n');
  }
  const when = s(b.receivedAt) ?? s(b.Date) ?? s(b.date);
  const receivedAt = when && !Number.isNaN(new Date(when).getTime()) ? new Date(when) : undefined;
  return { from, subject, text, html, receivedAt };
}

async function findOrder(db: Db, vendor: string | null, numbers: string[], poName: string | null): Promise<PurchaseOrder | null> {
  const open = await db.select().from(purchaseOrders).where(inArray(purchaseOrders.status, [...MATCHABLE, 'approved'])).orderBy(desc(purchaseOrders.createdAt)).limit(500);
  const wanted = new Set(numbers.map(key));
  const byNumber = open.find((o) => o.vendorOrderNumber && wanted.has(key(o.vendorOrderNumber)));
  if (byNumber) return byNumber;
  if (!vendor || !poName) return null;
  const candidates = open.filter((o) => norm(o.vendor) === norm(vendor) && (MATCHABLE as readonly string[]).includes(o.status)
    && (norm(poName).includes(norm(o.poName)) || norm(o.poName).includes(norm(poName))));
  return candidates.length === 1 ? candidates[0]! : null;
}

/** Applies a matched email's evidence to its order. */
async function applyToOrder(db: Db, email: VendorEmail, order: PurchaseOrder, actor: Actor) {
  const settings = await getPurchasingSettings(db);
  await addEvent(db, order.id, 'email', actor, `Vendor email: ${email.subject ?? '(no subject)'}${email.orderNumbers.length ? ` (order ${email.orderNumbers.join(', ')})` : ''}.`, { emailId: email.id, kind: email.kind, totalCents: email.totalCents });
  const mismatches: OrderMismatch[] = [];
  if (order.vendorOrderNumber && email.orderNumbers.length && !email.orderNumbers.some((n) => key(n) === key(order.vendorOrderNumber))) {
    mismatches.push({ kind: 'order_number', message: `Vendor email shows order ${email.orderNumbers.join(', ')}, GrokBot reported ${order.vendorOrderNumber}.` });
  }
  const reference = order.placedTotalCents ?? order.approvedTotalCents;
  if (email.kind !== 'shipping' && email.totalCents != null && reference && email.totalCents > reference * (1 + settings.totalTolerancePercent / 100)) {
    mismatches.push({ kind: 'total', money: true, message: `Vendor email total ${dollars(email.totalCents)} is more than the ${order.placedTotalCents != null ? 'reported' : 'approved'} ${dollars(reference)}.` });
  }
  if (mismatches.length) {
    const [row] = await db.update(purchaseOrders).set({ mismatches: [...order.mismatches, ...mismatches], mismatchStatus: 'open', updatedAt: new Date() }).where(eq(purchaseOrders.id, order.id)).returning();
    await addEvent(db, order.id, 'mismatch', { name: 'Purchasing check', kind: 'system' }, `The vendor email differs: ${mismatches.map((m) => m.kind).join(', ')}.`, { mismatches });
    await notify(db, {
      userIds: await purchasingRecipients(db), module: 'purchasing', kind: 'purchase_mismatch', title: `${orderTitle(row!)}: the vendor email differs`,
      body: mismatches.map((m) => m.message).join(' '), url: `/purchasing/orders/${order.id}`, dedupeKey: `purchasing:email-mismatch:${email.id}`,
    });
  }
  for (const t of email.tracking) {
    try {
      await addShipment(db, order.id, t.number, t.carrier, 'email', actor);
    } catch {
      /* a malformed number is left in the email for a person */
    }
  }
}

export async function receiveInboundEmail(db: Db, body: unknown): Promise<{ id: string; status: string; duplicate: boolean; orderId: string | null }> {
  const e = normalizeInbound(body);
  const parsed = parseVendorEmail(e);
  const contentHash = sha256(`${norm(e.from)}\n${norm(e.subject)}\n${parsed.text}`);
  const [existing] = await db.select().from(vendorEmails).where(eq(vendorEmails.contentHash, contentHash));
  if (existing) return { id: existing.id, status: existing.status, duplicate: true, orderId: existing.matchedOrderId };
  const order = await findOrder(db, parsed.vendor, parsed.orderNumbers, parsed.poName);
  const notes = ['Read automatically (best effort): check the numbers against the email.'];
  if (!parsed.vendor) notes.push('Vendor not recognised.');
  const [row] = await db.insert(vendorEmails).values({
    receivedAt: e.receivedAt ?? new Date(), fromAddress: e.from?.slice(0, 300) ?? null, subject: e.subject?.slice(0, 500) ?? null, vendor: parsed.vendor, kind: parsed.kind,
    orderNumbers: parsed.orderNumbers, totalCents: parsed.totalCents, tracking: parsed.tracking, poName: parsed.poName, bodyText: parsed.text.slice(0, 50_000),
    contentHash, matchedOrderId: order?.id ?? null, status: order ? 'matched' : 'unmatched', notes,
  }).onConflictDoNothing().returning();
  if (!row) {
    const [again] = await db.select().from(vendorEmails).where(eq(vendorEmails.contentHash, contentHash));
    return { id: again!.id, status: again!.status, duplicate: true, orderId: again!.matchedOrderId };
  }
  if (order) await applyToOrder(db, row, order, { name: 'Vendor inbox', kind: 'email' });
  return { id: row.id, status: row.status, duplicate: false, orderId: order?.id ?? null };
}

/** A person attaches an unmatched email to an order. */
export async function attachEmail(db: Db, emailId: string, orderId: string, actor: Actor): Promise<VendorEmail> {
  const [email] = await db.select().from(vendorEmails).where(eq(vendorEmails.id, emailId));
  if (!email) throw notFound('That email is gone.');
  if (email.status === 'matched') throw conflict('That email is already attached to an order.');
  const order = await getOrderRow(db, orderId);
  const [row] = await db.update(vendorEmails).set({ status: 'matched', matchedOrderId: order.id, reviewedByName: actor.name }).where(eq(vendorEmails.id, emailId)).returning();
  await applyToOrder(db, row!, order, actor);
  return row!;
}

export async function dismissEmail(db: Db, emailId: string, actor: Actor): Promise<VendorEmail> {
  const [row] = await db.update(vendorEmails).set({ status: 'dismissed', reviewedByName: actor.name }).where(and(eq(vendorEmails.id, emailId), eq(vendorEmails.status, 'unmatched'))).returning();
  if (!row) throw notFound('That email is not waiting for review.');
  return row;
}
