import { expect, it, vi } from 'vitest';
import { deliveryMessage, deliveryTransition, sampleDelivery } from '../../../server/protrack/delivery-message';

const pkg = {
  status: 'delivered', name: 'Sonos Amp - Order #123-1234567-1234567', carrier: 'ups',
  trackingNumber: '1Z999AA10123456784', actualDelivery: new Date('2026-07-19T01:05:28Z'),
  poNumber: 'PO-995566', deliveryLocation: 'NextFab', isReturn: false,
} as const;

it.each([
  [null, 'NextFab'], ['Locker', 'NextFab'], ['Next Fab', 'NextFab'],
  ['On site', "Client's House"], ["Ben's house", "Ben's House"], ['Staples', 'Staples'],
])('shows only the item, destination and Eastern delivery time for %s', (deliveryLocation, expected) => {
  const event = deliveryTransition({ ...pkg, deliveryLocation }, 'in_transit')!;
  expect(deliveryMessage(event)).toEqual({
    title: '📦 Package Tracking - Delivered',
    body: 'Sonos Amp\n' + expected + ' - Jul 18, 9:05 PM',
  });
});

it('keeps a long item name intact below the delivery status', () => {
  const name = 'HiLIFE Steamer for Clothes, Portable Handheld Clothing Steamer, 240ml Big Capacity, 700W';
  const event = deliveryTransition({ ...pkg, name }, 'out_for_delivery')!;
  expect(deliveryMessage(event)).toEqual({
    title: '📦 Package Tracking - Delivered', body: name + '\nNextFab - Jul 18, 9:05 PM',
  });
});

it('uses the same format in winter for the private test', () => {
  expect(sampleDelivery(new Date('2026-12-20T17:14:15Z'))).toEqual({
    title: '📦 Package Tracking - Delivered', body: '[TEST] UniFi U7 Pro Wi-Fi 7 Access Point with Ceiling Mount\nNextFab - Dec 20, 12:14 PM',
  });
});

it('uses the report time and never substitutes a tracking number for a missing name', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-01-01T05:04:00Z'));
    const event = deliveryTransition({ ...pkg, name: pkg.trackingNumber, actualDelivery: null })!;
    expect(deliveryMessage(event)).toEqual({ title: '📦 Package Tracking - Delivered', body: 'Item name unavailable\nNextFab - Jan 1, 12:04 AM' });
  } finally {
    vi.useRealTimers();
  }
});

it('keeps returns and repeated statuses silent and preserves out-for-delivery alerts', () => {
  expect(deliveryTransition({ ...pkg, isReturn: true })).toBeUndefined();
  expect(deliveryTransition(pkg, 'delivered')).toBeUndefined();
  const event = deliveryTransition({ ...pkg, name: 'Sonos Amp', status: 'out_for_delivery' })!;
  expect(deliveryMessage(event)).toEqual({
    title: '🚚 Out for Delivery - Sonos Amp',
    body: 'P.O.: PO-995566\nTracking #: 1Z999AA10123456784\nCarrier: Ups\nName: Sonos Amp',
  });
});
