// Pure status and formatting logic shared by actual deliveries and the private
// test. This module cannot access storage, look up recipients or contact carriers.
import type { Package } from '@shared/schema/protrack';

export function formatCarrierName(carrier: string): string {
  return carrier.charAt(0).toUpperCase() + carrier.slice(1).toLowerCase();
}

/** The Slack message's fields as lines ("P.O.: …", "Tracking #: …"). */
export function fields(rows: Array<[string, string | number | undefined | null]>): string {
  return rows.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}: ${v}`).join('\n');
}

export interface DeliveryNotification {
  packageName: string;
  trackingNumber: string;
  carrier: string;
  status: 'out_for_delivery' | 'delivered';
  deliveryTime?: string;
  poNumber?: string;
  packageId?: string;
}

type PackageEvent = Pick<Package, 'name'|'trackingNumber'|'carrier'|'status'|'actualDelivery'|'poNumber'|'isReturn'> & { id?: string };

export function deliveryTransition(pkg: PackageEvent, oldStatus?: string): DeliveryNotification | undefined {
  if (oldStatus !== undefined && oldStatus === pkg.status) return undefined;
  // A return going back to a vendor is not a delivery for receiving (Ben, Dec 13): no delivery message.
  if (pkg.isReturn) return undefined;
  if (pkg.status === 'out_for_delivery' || pkg.status === 'delivered') {
    return {
      packageName: pkg.name || `${pkg.carrier.charAt(0).toUpperCase() + pkg.carrier.slice(1).toLowerCase()} Package`,
      trackingNumber: pkg.trackingNumber,
      carrier: pkg.carrier,
      status: pkg.status,
      deliveryTime: pkg.status === 'delivered' && pkg.actualDelivery
        ? new Date(pkg.actualDelivery).toLocaleString('en-US', { timeZone: 'America/New_York' })
        : undefined,
      poNumber: pkg.poNumber || undefined,
      packageId: pkg.id,
    };
  }
}

export function deliveryMessage(notification: DeliveryNotification) {
  const statusEmoji = notification.status === 'delivered' ? '✅' : '🚚';
  const statusText = notification.status === 'delivered' ? 'Delivered' : 'Out for Delivery';
  const named = notification.packageName && notification.packageName !== 'Unnamed Package';
  const packageDisplayName = named ? notification.packageName : notification.trackingNumber;
  return { title: `${statusEmoji} ${statusText} - ${packageDisplayName}`, body: fields([
    ['P.O.', notification.poNumber],
    ['Tracking #', notification.trackingNumber],
    ['Carrier', formatCarrierName(notification.carrier)],
    ['Name', named ? notification.packageName : undefined],
    ['Time', notification.deliveryTime],
  ]) };
}

export function sampleDelivery(now: Date) {
  const event = deliveryTransition({
    name: '[TEST] UniFi U7 Pro', trackingNumber: 'TEST-PT-001', carrier: 'ups',
    status: 'delivered', actualDelivery: now, poNumber: 'TEST-001', isReturn: false,
  }, 'in_transit');
  if (!event) throw new Error('Sample did not trigger a delivery');
  return deliveryMessage(event);
}
