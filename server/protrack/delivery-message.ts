// Pure status and formatting logic shared by actual deliveries and the private
// test. This module cannot access storage, look up recipients or contact carriers.
import { cleanItemTitle } from '@shared/protrack-titles';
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
  deliveryTime?: Date;
  deliveryLocation?: string | null;
  amazonOrderRef?: string | null;
  poNumber?: string;
  packageId?: string;
}

type PackageEvent = Pick<Package, 'name'|'trackingNumber'|'carrier'|'status'|'actualDelivery'|'deliveryLocation'|'poNumber'|'isReturn'> & { id?: string; amazonOrderRef?: string | null };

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
      deliveryTime: pkg.actualDelivery ?? undefined,
      deliveryLocation: pkg.deliveryLocation,
      amazonOrderRef: pkg.amazonOrderRef,
      poNumber: pkg.poNumber || undefined,
      packageId: pkg.id,
    };
  }
}

const deliveryDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

function deliveryPlace(value?: string | null) {
  const place = value?.replace(/\s+/g, ' ').trim();
  if (!place || /^(next ?fab|locker)$/i.test(place)) return 'NextFab';
  if (/^ben['’]?s house$/i.test(place)) return "Ben's House";
  if (/^(?:(?:on|job)[ -]?site|client(?:['’]?s)? (?:house|home|address)|.+['’]s house)$/i.test(place)) return "Client's House";
  return place;
}

export function deliveryMessage(notification: DeliveryNotification) {
  if (notification.status === 'delivered') {
    const item = cleanItemTitle(notification.packageName, {
      trackingNumber: notification.trackingNumber, order: notification.amazonOrderRef, poNumber: notification.poNumber,
    }) ?? 'Item name unavailable';
    // A manual delivery may have no carrier timestamp. Use the time it was reported.
    const time = deliveryDate.format(notification.deliveryTime ?? new Date());
    return {
      title: 'Package Tracking',
      body: ['📦 Delivered', item, deliveryPlace(notification.deliveryLocation), time].join('\n'),
    };
  }
  const named = notification.packageName && notification.packageName !== 'Unnamed Package';
  const packageDisplayName = named ? notification.packageName : notification.trackingNumber;
  return { title: `🚚 Out for Delivery - ${packageDisplayName}`, body: fields([
    ['P.O.', notification.poNumber],
    ['Tracking #', notification.trackingNumber],
    ['Carrier', formatCarrierName(notification.carrier)],
    ['Name', named ? notification.packageName : undefined],
  ]) };
}

export function sampleDelivery(now: Date) {
  const event = deliveryTransition({
    name: '[TEST] UniFi U7 Pro Wi-Fi 7 Access Point with Ceiling Mount', trackingNumber: 'TEST-PT-001', carrier: 'ups',
    status: 'delivered', actualDelivery: now, deliveryLocation: 'NextFab', poNumber: 'TEST-001', isReturn: false,
  }, 'in_transit');
  if (!event) throw new Error('Sample did not trigger a delivery');
  return deliveryMessage(event);
}
