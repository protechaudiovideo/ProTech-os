// Package tracking for orders (plan 5.4 step 7, PUR-080..PUR-087). A tracking number reaches an order from
// GrokBot's report, a vendor shipping email or a person. Each number:
//  - becomes (or is linked to) a ProTrack package, following ProTrack's rules: search before adding (one package
//    per tracking number), the package is named after the item only, the PO field holds the PO name, the delivery
//    location is the ship-to; packages are never processed automatically (a person does that in ProTrack);
//  - gets a tracker at the tracking provider (EasyPost) when EASYPOST_API_KEY is set AND OUTBOUND_ENABLED=true;
//  - is followed by the provider's webhook (/api/purchasing/tracking-webhook), which moves the shipment, the
//    ProTrack package (forward only) and the order; "order shipped" and "package problem" go to Slack through
//    notifySlack (which is off unless switched on).
import { createHmac } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { cleanItemTitle } from '@shared/protrack-titles';
import { packages, type Carrier, type PackageStatus } from '@shared/schema/protrack';
import { packageItemLinks } from '@shared/schema/projects';
import { purchaseOrders, purchaseShipments, users, type PurchaseOrder, type PurchaseShipment } from '@shared/schema';
import { users as protrackUsers } from '@shared/schema/protrack';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { safeEqual } from '../lib/crypto';
import { loadPrincipal } from '../access/permissions';
import { notify } from '../platform/notifications';
import { notifySlack } from '../integrations/slack';
import { protrackUserFor } from '../protrack/protech-auth';
import { purchaseDeliveryLocation } from '../protrack/delivery-location';
import { addEvent, applyToProjectLines, orderLines, orderTitle, purchasingRecipients, type Actor } from './orders';

export type ShipmentStatus = 'pre_transit' | 'in_transit' | 'out_for_delivery' | 'delivered' | 'exception' | 'unknown';

export interface TrackerResult { providerId: string | null; status?: ShipmentStatus; estimatedDelivery?: Date | null }

export interface TrackingProvider {
  name: string;
  /** True when the provider's key is set. */
  configured(): boolean;
  /** Starts following a tracking number. Only called when configured and OUTBOUND_ENABLED=true. */
  createTracker(trackingNumber: string, carrier: string): Promise<TrackerResult>;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (u, i) => fetch(u, i);
/** Tests hand in a fake; nothing in tests reaches EasyPost. */
export function setTrackingFetch(f: FetchLike | null) {
  fetchImpl = f ?? ((u, i) => fetch(u, i));
}

const EASYPOST_CARRIERS: Record<string, string> = { ups: 'UPS', fedex: 'FedEx', usps: 'USPS', amazon: 'AmazonShipping' };

export const easyPost: TrackingProvider = {
  name: 'EasyPost',
  configured: () => !!env().EASYPOST_API_KEY,
  async createTracker(trackingNumber, carrier) {
    const res = await fetchImpl('https://api.easypost.com/v2/trackers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${env().EASYPOST_API_KEY}:`).toString('base64')}` },
      body: JSON.stringify({ tracker: { tracking_code: trackingNumber, ...(EASYPOST_CARRIERS[carrier] ? { carrier: EASYPOST_CARRIERS[carrier] } : {}) } }),
    });
    const json = (await res.json().catch(() => ({}))) as { id?: string; status?: string; est_delivery_date?: string | null; error?: { message?: string } };
    if (!res.ok) throw new Error(`EasyPost: ${json.error?.message ?? `HTTP ${res.status}`}`.slice(0, 200));
    return { providerId: json.id ?? null, status: mapProviderStatus(json.status), estimatedDelivery: json.est_delivery_date ? new Date(json.est_delivery_date) : null };
  },
};

let provider: TrackingProvider = easyPost;
export function setTrackingProvider(p: TrackingProvider | null) {
  provider = p ?? easyPost;
}
export function trackingProvider() {
  return provider;
}

/** Why trackers are not being created right now (null = they are). */
export function trackingOffReason(): string | null {
  if (!provider.configured()) return 'Tracking is off: EASYPOST_API_KEY is not set.';
  if (!outboundEnabled()) return 'Tracking is held: OUTBOUND_ENABLED is off.';
  return null;
}

export function normalizeTracking(n: string): string {
  return n.replace(/[\s-]+/g, '').toUpperCase();
}

export function detectCarrier(n: string, hint?: string | null): Carrier {
  const h = (hint ?? '').toLowerCase();
  if (/ups/.test(h)) return 'ups';
  if (/fed ?ex/.test(h)) return 'fedex';
  if (/usps|postal|post office/.test(h)) return 'usps';
  if (/amazon/.test(h)) return 'amazon';
  const t = normalizeTracking(n);
  if (/^1Z[0-9A-Z]{16}$/.test(t)) return 'ups';
  if (/^TBA\d{9,15}$/.test(t)) return 'amazon';
  if (/^9[2-5]\d{18,24}$/.test(t) || /^[A-Z]{2}\d{9}US$/.test(t)) return 'usps';
  if (/^\d{12}$/.test(t) || /^\d{15}$/.test(t) || /^96\d{20}$/.test(t)) return 'fedex';
  return 'other';
}

export function mapProviderStatus(s: string | null | undefined): ShipmentStatus {
  switch ((s ?? '').toLowerCase()) {
    case 'pre_transit': return 'pre_transit';
    case 'in_transit': return 'in_transit';
    case 'out_for_delivery': return 'out_for_delivery';
    case 'delivered': case 'available_for_pickup': return 'delivered';
    case 'failure': case 'return_to_sender': case 'error': case 'cancelled': return 'exception';
    default: return 'unknown';
  }
}

const PACKAGE_STATUS: Record<ShipmentStatus, PackageStatus> = {
  pre_transit: 'pending', in_transit: 'in_transit', out_for_delivery: 'out_for_delivery', delivered: 'delivered', exception: 'exception', unknown: 'unknown',
};
const PACKAGE_RANK: Partial<Record<PackageStatus, number>> = { unknown: 0, pending: 1, in_transit: 2, out_for_delivery: 3, exception: 3, delivered: 4 };
/** ProTrack statuses purchasing never changes: a person handled the package. */
const PACKAGE_DONE = new Set<string>(['processed', 'picked_up', 'canceled']);

/** Item-only package name (ProTrack rule): the item names, never the client's. */
export function packageName(lines: Array<{ itemName: string; quantity: number }>): string {
  const names = lines.map((l) => (l.quantity > 1 ? `${l.itemName} ×${l.quantity}` : l.itemName));
  const joined = names.join(', ');
  return joined.length <= 120 ? joined : `${names[0]} and ${names.length - 1} more`;
}

async function protrackOwner(db: Db, order: PurchaseOrder): Promise<string | null> {
  return protrackOwnerFor(db, order.createdById);
}

/** The ProTrack user who owns a package purchasing adds: the person behind it, else a ProTrack admin, else anyone. */
export async function protrackOwnerFor(db: Db, userId: string | null | undefined): Promise<string | null> {
  if (userId) {
    const p = await loadPrincipal(db, userId);
    if (p) return (await protrackUserFor(p)).id;
  }
  const [admin] = await db.select({ id: protrackUsers.id }).from(protrackUsers).where(eq(protrackUsers.role, 'admin')).limit(1);
  if (admin) return admin.id;
  const [anyone] = await db.select({ id: users.id }).from(users).where(eq(users.isActive, true)).limit(1);
  if (!anyone) return null;
  const p = await loadPrincipal(db, anyone.id);
  return p ? (await protrackUserFor(p)).id : null;
}

/** Links (or adds) the ProTrack package for a shipment. Searches by tracking number first; never processes it. */
export async function ensurePackage(db: Db, order: PurchaseOrder, shipment: PurchaseShipment): Promise<string | null> {
  const lines = await orderLines(db, order.id);
  const deliveryLocation = purchaseDeliveryLocation(order);
  const name = packageName(lines);
  let [pkg] = await db.select().from(packages).where(eq(packages.trackingNumber, shipment.trackingNumber)).limit(1);
  if (!pkg) {
    const owner = await protrackOwner(db, order);
    if (!owner) return null;
    [pkg] = await db.insert(packages).values({
      userId: owner, trackingNumber: shipment.trackingNumber, carrier: (['ups', 'fedex', 'usps', 'amazon'].includes(shipment.carrier) ? shipment.carrier : 'other') as Carrier,
      name, description: `${order.vendor} order${order.vendorOrderNumber ? ` ${order.vendorOrderNumber}` : ''}`,
      status: PACKAGE_STATUS[(shipment.status as ShipmentStatus) ?? 'pre_transit'] ?? 'pending', poNumber: order.poName, deliveryLocation, fromEmail: false,
    }).onConflictDoNothing().returning();
    if (!pkg) [pkg] = await db.select().from(packages).where(eq(packages.trackingNumber, shipment.trackingNumber)).limit(1);
  }
  if (!pkg || pkg.isReturn) return null;
  // A carrier email may have created the package before Purchasing got the same tracking
  // number. Fill only missing details, leaving manual and bot corrections in place.
  if (!pkg.isArchived && !PACKAGE_DONE.has(pkg.status)) {
    const changes = {
      ...(!pkg.deliveryLocation?.trim() && { deliveryLocation }),
      ...(!pkg.poNumber?.trim() && { poNumber: order.poName }),
      ...(!!name && !pkg.nameManuallyEdited && !cleanItemTitle(pkg.name, pkg) && { name }),
    };
    if (Object.keys(changes).length) {
      await db.update(packages).set({ ...changes, lastUpdated: new Date() }).where(and(
        eq(packages.id, pkg.id), eq(packages.isReturn, false), eq(packages.status, pkg.status),
        sql`${packages.isArchived} is not true`,
        sql`${packages.deliveryLocation} is not distinct from ${pkg.deliveryLocation}`,
        sql`${packages.poNumber} is not distinct from ${pkg.poNumber}`,
        sql`${packages.name} is not distinct from ${pkg.name}`,
        changes.name ? sql`${packages.nameManuallyEdited} is not true` : undefined,
      ));
    }
  }
  const itemIds = lines.map((l) => l.projectItemId).filter((x): x is string => !!x);
  if (itemIds.length) await db.insert(packageItemLinks).values(itemIds.map((projectItemId) => ({ packageId: pkg!.id, projectItemId, setBy: 'purchasing' }))).onConflictDoNothing();
  await db.update(purchaseShipments).set({ packageId: pkg.id, updatedAt: new Date() }).where(eq(purchaseShipments.id, shipment.id));
  return pkg.id;
}

/** Adds a tracking number to an order (GrokBot, a vendor email or a person). */
export async function addShipment(db: Db, orderId: string, rawNumber: string, carrierHint: string | null, source: 'grokbot' | 'email' | 'person' | 'webhook', actor: Actor): Promise<PurchaseShipment> {
  const trackingNumber = normalizeTracking(rawNumber);
  if (trackingNumber.length < 8 || trackingNumber.length > 40) throw new Error('That does not look like a tracking number.');
  const carrier = detectCarrier(trackingNumber, carrierHint);
  const [order] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, orderId));
  if (!order) throw new Error('Order not found.');
  let [shipment] = await db.select().from(purchaseShipments).where(eq(purchaseShipments.trackingNumber, trackingNumber));
  const isNew = !shipment;
  if (!shipment) {
    [shipment] = await db.insert(purchaseShipments).values({ orderId, trackingNumber, carrier, source }).onConflictDoNothing().returning();
    if (!shipment) [shipment] = await db.select().from(purchaseShipments).where(eq(purchaseShipments.trackingNumber, trackingNumber));
  } else if (!shipment.orderId) {
    [shipment] = await db.update(purchaseShipments).set({ orderId, updatedAt: new Date() }).where(eq(purchaseShipments.id, shipment.id)).returning();
  }
  if (shipment!.orderId !== orderId) return shipment!; // already belongs to another order: leave it
  if (!shipment!.packageId) await ensurePackage(db, order, shipment!);
  if (isNew) {
    await addEvent(db, orderId, 'tracking', actor, `Tracking ${trackingNumber} (${carrier.toUpperCase()}) added from ${source === 'grokbot' ? 'GrokBot' : source === 'email' ? 'a vendor email' : source === 'webhook' ? 'the tracking service' : actor.name}.`);
    if (!trackingOffReason() && !shipment!.providerId) {
      try {
        const t = await provider.createTracker(trackingNumber, carrier);
        [shipment] = await db.update(purchaseShipments).set({ providerId: t.providerId, status: t.status ?? shipment!.status, estimatedDelivery: t.estimatedDelivery ?? null, updatedAt: new Date() })
          .where(eq(purchaseShipments.id, shipment!.id)).returning();
      } catch (err) {
        await addEvent(db, orderId, 'tracking_error', { name: provider.name, kind: 'system' }, `Could not start tracking ${trackingNumber}: ${err instanceof Error ? err.message : 'error'}`);
      }
    }
    if (['placed', 'claimed', 'approved'].includes(order.status)) {
      await db.update(purchaseOrders).set({ status: 'shipped', updatedAt: new Date() }).where(eq(purchaseOrders.id, orderId));
    }
    const lines = await orderLines(db, orderId);
    await applyToProjectLines(db, order, lines.map((line) => ({ line, qty: line.placedQuantity ?? line.quantity })), 'In Transit', actor);
    await notifySlack(db, 'order_shipped', {
      customerName: order.customerName, jobName: order.jobName, orderLabel: `${order.vendor} order${order.vendorOrderNumber ? ` ${order.vendorOrderNumber}` : ''}`,
      carrier: carrier.toUpperCase(), trackingNumber, url: `/purchasing/orders/${orderId}`, dedupeKey: `purchase-order:${orderId}:shipped:${trackingNumber}`,
    });
  }
  const [fresh] = await db.select().from(purchaseShipments).where(eq(purchaseShipments.id, shipment!.id));
  return fresh ?? shipment!;
}

export interface TrackingUpdate { trackingNumber: string; status: ShipmentStatus; estimatedDelivery?: Date | null; description?: string | null; providerId?: string | null }

/** A tracking provider's update: moves the shipment, its ProTrack package (forward only) and the order. */
export async function applyTrackingUpdate(db: Db, u: TrackingUpdate): Promise<{ matched: boolean }> {
  const trackingNumber = normalizeTracking(u.trackingNumber);
  const [shipment] = await db.select().from(purchaseShipments).where(eq(purchaseShipments.trackingNumber, trackingNumber));
  if (!shipment) return { matched: false };
  const now = new Date();
  const changed = shipment.status !== u.status;
  await db.update(purchaseShipments).set({
    status: u.status, estimatedDelivery: u.estimatedDelivery ?? shipment.estimatedDelivery, lastEvent: u.description ?? shipment.lastEvent,
    deliveredAt: u.status === 'delivered' ? shipment.deliveredAt ?? now : shipment.deliveredAt, providerId: u.providerId ?? shipment.providerId, updatedAt: now,
  }).where(eq(purchaseShipments.id, shipment.id));
  if (shipment.packageId) {
    const [pkg] = await db.select().from(packages).where(eq(packages.id, shipment.packageId));
    const target = PACKAGE_STATUS[u.status];
    if (pkg && !pkg.isArchived && !PACKAGE_DONE.has(pkg.status) && (PACKAGE_RANK[target] ?? 0) > (PACKAGE_RANK[pkg.status] ?? 0)) {
      await db.update(packages).set({
        status: target, lastUpdated: now, ...(u.estimatedDelivery ? { estimatedDelivery: u.estimatedDelivery } : {}), ...(target === 'delivered' ? { actualDelivery: now } : {}),
      }).where(and(eq(packages.id, pkg.id), eq(packages.status, pkg.status), sql`${packages.isArchived} is not true`));
    }
  }
  if (!changed || !shipment.orderId) return { matched: true };
  const [order] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, shipment.orderId));
  if (!order) return { matched: true };
  const carrierActor: Actor = { name: 'Carrier tracking', kind: 'carrier' };
  await addEvent(db, order.id, 'tracking_update', carrierActor, `${trackingNumber}: ${u.status.replace(/_/g, ' ')}${u.description ? ` (${u.description})` : ''}.`);
  if (u.status === 'exception') {
    await notifySlack(db, 'package_exception', {
      customerName: order.customerName, jobName: order.jobName, orderLabel: `${order.vendor} order${order.vendorOrderNumber ? ` ${order.vendorOrderNumber}` : ''}`,
      carrier: shipment.carrier.toUpperCase(), trackingNumber, note: u.description ?? null, url: `/purchasing/orders/${order.id}`, dedupeKey: `purchase-order:${order.id}:exception:${trackingNumber}`,
    });
    await notify(db, {
      userIds: await purchasingRecipients(db, { editors: true }), module: 'purchasing', kind: 'package_problem',
      title: `Package problem: ${orderTitle(order)}`, body: `${trackingNumber}${u.description ? `: ${u.description}` : ''}`, url: `/purchasing/orders/${order.id}`, dedupeKey: `purchasing:exception:${trackingNumber}`,
    });
  }
  if (u.status === 'delivered') {
    const all = await db.select().from(purchaseShipments).where(eq(purchaseShipments.orderId, order.id));
    if (all.every((s) => s.status === 'delivered' || s.id === shipment.id)) {
      await notify(db, {
        userIds: await purchasingRecipients(db, { editors: true }), module: 'purchasing', kind: 'order_delivered',
        title: `Delivered to ${order.shipToLabel}: ${orderTitle(order)}`, body: 'Check it in on the order when it has been counted.', url: `/purchasing/orders/${order.id}`, dedupeKey: `purchasing:delivered:${order.id}`,
      });
    }
  }
  return { matched: true };
}

/** EasyPost signs webhooks with X-Hmac-Signature: "hmac-sha256-hex=<hex of HMAC-SHA256(secret, body)>". */
export function easyPostSignatureOk(raw: Buffer | undefined, header: string | undefined, secret: string): boolean {
  if (!raw || !header) return false;
  const expected = createHmac('sha256', secret.normalize('NFKD')).update(raw).digest('hex');
  return safeEqual(header.replace(/^hmac-sha256-hex=/i, '').trim().toLowerCase(), expected);
}

/** An EasyPost event ("tracker.updated" / "tracker.created") → our update. */
export function parseEasyPostEvent(body: unknown): TrackingUpdate | null {
  const b = body as { description?: string; result?: { id?: string; object?: string; tracking_code?: string; status?: string; est_delivery_date?: string | null; tracking_details?: Array<{ message?: string }> } };
  const r = b?.result;
  if (!r?.tracking_code || (r.object && r.object !== 'Tracker')) return null;
  const last = r.tracking_details?.[r.tracking_details.length - 1]?.message ?? null;
  return { trackingNumber: r.tracking_code, status: mapProviderStatus(r.status), estimatedDelivery: r.est_delivery_date ? new Date(r.est_delivery_date) : null, description: last, providerId: r.id ?? null };
}

export async function shipmentsFor(db: Db, orderIds: string[]) {
  if (!orderIds.length) return [];
  return db.select().from(purchaseShipments).where(and(inArray(purchaseShipments.orderId, orderIds)));
}
