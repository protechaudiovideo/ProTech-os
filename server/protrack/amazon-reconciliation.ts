import { createHash } from 'node:crypto';
import { eq, or } from 'drizzle-orm';
import { packages, type Package } from '@shared/schema/protrack';
import { cleanItemTitle } from '@shared/protrack-titles';
import { amazonBoxTitle, amazonItemName } from './amazon-title';
import type { AmazonShipment } from './amazon-reports';
import type { ExtractedPackage } from './gmail';
import { db } from './db';
import { storage } from './storage';
import { isScanProtectedStatus } from './package-reconciliation';

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function reportedCarrier(box: AmazonShipment['packages'][number]) {
  const id = box.trackingId?.trim().toUpperCase();
  if (!id) return;
  if (/^TBA\d{12}$/.test(id)) return { trackingNumber: id, carrier: 'amazon' as const };
  if (/^1Z[A-Z0-9]{16}$/.test(id)) return { trackingNumber: id, carrier: 'ups' as const };
  if (/fed\s*ex/i.test(box.carrierName ?? '') && /^(?:\d{12}|\d{15}|\d{20}|96\d{20})$/.test(id)) {
    return { trackingNumber: id, carrier: 'fedex' as const };
  }
  if (/^(?:9[1-5]\d{18}(?:\d{2})?|[A-Z]{2}\d{9}US)$/.test(id)) {
    return { trackingNumber: id, carrier: 'usps' as const };
  }
}

/** Reporting is delayed and has no per-box delivery timestamp. Use the report
 * for identification, carrier lookup and shipped status. An authenticated
 * delivery message or a carrier scan advances a specific box to delivered. */
export function amazonReportPackages(rows: AmazonShipment[]): ExtractedPackage[] {
  const result: ExtractedPackage[] = [];
  for (const row of rows) {
    if (row.shipmentStatus !== 'SHIPPED' && (row.shipmentStatus || !row.shippedAt)) continue;
    const boxes = row.packages.length ? row.packages : [null];
    for (const box of boxes) {
      const titles = amazonBoxTitle((box?.titles ?? []).flatMap(raw => {
        const title = cleanItemTitle(raw);
        return title ? [amazonItemName(title)] : [];
      }));
      result.push({
        amazonReport: true,
        amazonMultipleBoxes: boxes.length > 1,
        amazonOrderRef: row.orderId,
        amazonShipmentHash: digest(row.shipmentId),
        amazonPackageRef: box?.packageId,
        trackingNumber: row.orderId,
        carrier: 'amazon',
        ...(box && reportedCarrier(box)),
        status: 'shipped',
        itemName: titles || 'Amazon Package',
        estimatedDelivery: row.expectedDelivery ?? undefined,
        emailSubject: 'Amazon Business shipment report',
        emailDate: row.shippedAt ?? new Date(),
      });
    }
  }
  return result;
}

function isPlaceholder(value: string, order: string) {
  return value === order || value.startsWith(order + ' · ');
}

type Match = { existing?: Package } | 'skip';

/** Reconcile by a confirmed box first, then by a single shipment, then a
 * pending order. Never assign one box's delivery to another on order ID alone.
 * A conflicting association stays in review with both original records intact. */
export async function matchAmazonParcel(item: ExtractedPackage): Promise<Match> {
  const order = item.amazonOrderRef!;
  const shipment = item.amazonShipmentHash;
  const box = item.amazonPackageRef;
  const physical = !isPlaceholder(item.trackingNumber, order);
  const review = (): Match => {
    if (item.amazonReceipt) item.amazonReceipt.state = 'split';
    return 'skip';
  };
  const rows = await db.select().from(packages).where(or(
    eq(packages.amazonOrderRef, order),
    eq(packages.trackingNumber, order),
    physical ? eq(packages.trackingNumber, item.trackingNumber) : undefined,
  ));
  const byNumber = physical ? rows.find(p => p.trackingNumber === item.trackingNumber) : undefined;
  if (byNumber && (byNumber.isReturn || (byNumber.amazonOrderRef && byNumber.amazonOrderRef !== order) ||
      (shipment && byNumber.amazonShipmentHash && byNumber.amazonShipmentHash !== shipment) ||
      (box && byNumber.amazonPackageRef && byNumber.amazonPackageRef !== box &&
        byNumber.amazonPackageRef.startsWith('email:') === box.startsWith('email:')))) return review();

  const related = rows.filter(p => p.amazonOrderRef === order ||
    (p.carrier === 'amazon' && p.trackingNumber === order && !p.isReturn));
  const placeholder = related.find(p => !p.amazonShipmentHash && p.trackingNumber === order);
  const siblings = shipment ? related.filter(p => p.amazonShipmentHash === shipment) : [];
  let existing = byNumber;
  if (box) {
    const exact = siblings.find(p => p.amazonPackageRef === box);
    if (exact && existing && exact.id !== existing.id) return review();
    existing ??= exact;
    // A different namespace (mail index vs API package ID) cannot disambiguate
    // multiple boxes. A physical tracking number can, even when names repeat.
    const otherKind = siblings.filter(p => !p.amazonPackageRef ||
      p.amazonPackageRef.startsWith('email:') !== box.startsWith('email:'));
    if (!existing && otherKind.length) {
      if (siblings.length !== 1 || item.amazonMultipleBoxes) return review();
      existing = otherKind[0];
    }
  } else if (siblings.length) {
    if (!existing && siblings.length !== 1) return review();
    if (existing && !siblings.some(p => p.id === existing?.id)) return review();
    existing ??= siblings[0];
  }
  if (byNumber && placeholder && placeholder.id !== byNumber.id) return review();
  if (!physical && !shipment) {
    if (item.status !== 'ordered') return review();
    // A late order confirmation is not an additional box.
    if (related.length && !placeholder) return 'skip';
  }
  if (!existing && placeholder && !siblings.length) {
    // Pre-upgrade deliveries and staff-processed packages cannot be assigned
    // to whichever shipment happened to arrive first in the backfill.
    if (isScanProtectedStatus(placeholder.status) || placeholder.isArchived ||
        placeholder.status === 'delivered' || placeholder.status === 'picked_up') return review();
    existing = placeholder;
  }
  if (!existing && physical && !shipment && related.some(p => isPlaceholder(p.trackingNumber, order))) return review();
  if (!existing && !physical && related.length && shipment) {
    if (related.some(p => !p.amazonShipmentHash)) return review();
    // An internal reference for the second and later boxes. The order link
    // uses the original order number and only real IDs reach carrier APIs.
    item.trackingNumber = order + ' · ' + digest(shipment + '/' + (box ?? '')).slice(0, 12);
  }
  if (!existing) return {};
  if (existing.isReturn || isScanProtectedStatus(existing.status) || existing.status === 'picked_up') return 'skip';
  if (physical && existing.trackingNumber !== item.trackingNumber && !isPlaceholder(existing.trackingNumber, order)) return review();
  const updates: Partial<Package> = {};
  if (!existing.amazonOrderRef) updates.amazonOrderRef = order;
  if (!existing.amazonShipmentHash && shipment) updates.amazonShipmentHash = shipment;
  if (box && (!existing.amazonPackageRef ||
      (existing.amazonPackageRef.startsWith('email:') && item.amazonReport))) updates.amazonPackageRef = box;
  if (physical && existing.trackingNumber !== item.trackingNumber) {
    updates.trackingNumber = item.trackingNumber;
    updates.carrier = item.carrier as Package['carrier'];
  }
  if (Object.keys(updates).length) {
    const updated = await storage.updatePackage(existing.id, updates, existing);
    if (!updated) return review();
    existing = updated;
  }
  return { existing };
}
