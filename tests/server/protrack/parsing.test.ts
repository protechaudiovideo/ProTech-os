// ProTrack's own rules, as unit tests written for the ProTech OS feature map (the app's own parser tests are in
// gmail.test.ts and home-depot-email.test.ts): carrier detection and the carrier status maps with recorded-shape
// responses (fetch is stubbed: no carrier is called), the Amazon, Snap One, ADI, Origin invoice and generic email
// rules, name ranking and P.O. repair, the tracking links on cards, and Eastern time.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { detectCarrierFromTrackingNumber, fetchTrackingData, resetCarrierTokens, trackingTestHelpers, validateTrackingNumber } from '../../../server/protrack/tracking';
import { amazonNameRank, gmailTestHelpers, isDirtyPoNumber } from '../../../server/protrack/gmail';
import { formatEastern, toEastern } from '@shared/protrack/eastern';
import { getCarrierTrackingLink, getCarrierTrackingUrl } from '@/pages/protrack-app/components/carrier-icon';
import { formatDateEST } from '@/pages/protrack-app/lib/date-utils';

const { extractTrackingNumbers } = gmailTestHelpers;
const KEYS = ['UPS_CLIENT_ID', 'UPS_CLIENT_SECRET', 'FEDEX_CLIENT_ID', 'FEDEX_CLIENT_SECRET', 'FEDEX_ACCOUNT_NUMBER', 'USPS_CLIENT_ID', 'USPS_CLIENT_SECRET'];
let calls: string[] = [];
beforeEach(() => {
  for (const k of KEYS) delete process.env[k];
  resetCarrierTokens();
  calls = [];
});
afterEach(() => vi.unstubAllGlobals());

function stubCarriers(answer: (url: string) => unknown) {
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    const body = answer(url);
    return new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 404 : 200, headers: { 'content-type': 'application/json' } });
  });
}

describe('Carrier tracking (TRK-052…057)', () => {
  test('TRK-052: carrier detection from the number', () => {
    const table: Array<[string, string]> = [
      ['9400111899223197428490', 'usps'], ['9205590164917312751089', 'usps'], ['EA123456789US', 'usps'],
      ['1Z999AA10123456784', 'ups'], ['123456789012', 'fedex'], ['96123456789012345678', 'fedex'],
      ['TBA123456789012', 'amazon'], ['ABC-123', 'other'],
    ];
    for (const [number, carrier] of table) assert.equal(detectCarrierFromTrackingNumber(number), carrier, number);
  });

  test('TRK-053: FedEx status map (label/created before in transit; unknown does not overwrite)', () => {
    const map = trackingTestHelpers.mapFedExStatusToPackageStatus;
    assert.equal(map('DL', 'Delivered'), 'delivered');
    assert.equal(map('OD', 'On FedEx vehicle for delivery'), 'out_for_delivery');
    assert.equal(map('OC', 'Shipment information sent to FedEx'), 'pending');
    assert.equal(map('IT', 'In transit'), 'in_transit');
    assert.equal(map('DE', 'Delivery exception'), 'exception');
    assert.equal(map(undefined, 'Something new'), undefined);
  });

  test('TRK-054: UPS status map and a live lookup with a recorded-shape answer', async () => {
    const map = trackingTestHelpers.mapUPSStatusToPackageStatus;
    assert.equal(map('D', 'Delivered'), 'delivered');
    assert.equal(map('O', 'Out For Delivery Today'), 'out_for_delivery');
    assert.equal(map('I', 'Departed from Facility'), 'in_transit');
    assert.equal(map('X', 'Exception'), 'exception');
    assert.equal(map('M', 'Shipper created a label'), 'pending');
    process.env.UPS_CLIENT_ID = 'id';
    process.env.UPS_CLIENT_SECRET = 'secret';
    stubCarriers((url) => url.includes('/oauth/token') ? { access_token: 't', expires_in: 3600 }
      : { trackResponse: { shipment: [{ package: [{ currentStatus: { code: 'I', description: 'In Transit' }, activity: [{ status: { type: 'I', code: 'DP', description: 'Departed from Facility' }, location: { address: { city: 'Philadelphia', stateProvince: 'PA' } }, date: '20261208', time: '220000' }] }] }] } });
    const result = await fetchTrackingData('1Z999AA10123456784', 'ups');
    assert.equal(result?.status, 'in_transit');
    assert.equal(result?.events[0]?.description, 'Departed from Facility');
    assert.ok(calls.every((u) => u.startsWith('https://onlinetools.ups.com/')));
  });

  test('TRK-055: USPS v3r2 lookup maps the status category', async () => {
    process.env.USPS_CLIENT_ID = 'id';
    process.env.USPS_CLIENT_SECRET = 'secret';
    stubCarriers((url) => url.includes('/oauth2/v3/token') ? { access_token: 't', expires_in: 3600 }
      : [{ trackingNumber: '9400111899223197428490', statusCategory: 'Out for Delivery', trackingEvents: [{ eventType: 'Out for Delivery', eventTimestamp: '2026-12-09T08:00:00', eventCity: 'BRYN MAWR', eventState: 'PA' }] }]);
    const result = await fetchTrackingData('9400111899223197428490', 'usps');
    assert.equal(result?.status, 'out_for_delivery');
    assert.ok(calls.includes('https://apis.usps.com/tracking/v3r2/tracking'));
  });

  test('TRK-056/057: Amazon never calls a carrier; no key → no call and no made-up data', async () => {
    stubCarriers(() => { throw new Error('no call expected'); });
    assert.equal(await fetchTrackingData('111-2222222-3333333', 'amazon'), null);
    assert.equal(await fetchTrackingData('1Z999AA10123456784', 'ups'), null);
    assert.equal(await fetchTrackingData('123456789012', 'fedex'), null);
    assert.equal(await validateTrackingNumber('123456789012'), null);
    assert.deepEqual(calls, []);
  });

  test('TRK-083: doubtful numbers are kept only when a carrier knows them', async () => {
    process.env.FEDEX_CLIENT_ID = 'id';
    process.env.FEDEX_CLIENT_SECRET = 'secret';
    stubCarriers((url) => url.includes('/oauth/token') ? { access_token: 't', expires_in: 3600 }
      : { output: { completeTrackResults: [{ trackResults: [{ latestStatusDetail: { code: 'IT', description: 'In transit' }, scanEvents: [] }] }] } });
    assert.equal((await validateTrackingNumber('123456789012'))?.carrier, 'fedex');
  });
});

describe('Email rules (TRK-067…085)', () => {
  const date = new Date('2026-12-28T15:00:00Z');

  test('TRK-067/068: Amazon order confirmation: order number as key, estimated date rolls into next year', () => {
    const [pkg] = extractTrackingNumbers('Order #112-1234567-7654321\nYour estimated delivery date is: January 3 - January 5', 'Your Amazon.com order of "Sonos Era 100"', 'auto-confirm@amazon.com', date);
    assert.equal(pkg!.trackingNumber, '112-1234567-7654321');
    assert.equal(pkg!.carrier, 'amazon');
    assert.equal(pkg!.status, 'ordered');
    assert.equal(pkg!.estimatedDelivery?.toISOString(), '2027-01-03T12:00:00.000Z');
    // Keep a unique carrier number and its parent order on one package.
    const only = extractTrackingNumbers('Order #112-1234567-7654321\nUPS 1Z999AA10123456784', 'Your Amazon.com order of "Cable"', 'auto-confirm@amazon.com', date);
    assert.deepEqual(only.map((p) => p.trackingNumber), ['1Z999AA10123456784']);
    assert.equal(only[0]!.amazonOrderRef, '112-1234567-7654321');
  });

  test('TRK-069/070: shipped, delay and delivered Amazon mail', () => {
    const shipped = extractTrackingNumbers('Order #112-1234567-7654321\nExpected Delivery Thursday, December 31', 'Shipped: "Sonos Era 100"', 'shipment-tracking@amazon.com', date)[0]!;
    assert.equal(shipped.status, 'shipped');
    assert.equal(shipped.estimatedDelivery?.toISOString(), '2026-12-31T12:00:00.000Z');
    const delivered = extractTrackingNumbers('Order #112-1234567-7654321\nYour package was delivered.', 'Delivered: "Sonos Era 100"', 'order-update@amazon.com', date)[0]!;
    assert.equal(delivered.status, 'delivered');
    const delay = extractTrackingNumbers('Order #112-1234567-7654321\nNew estimated delivery date: January 4, 2027', 'Delivery estimate update', 'order-update@amazon.com', date)[0];
    assert.equal(delay?.status, 'shipped');
  });

  test('TRK-071/072: Amazon names from subjects, "+N more", category-only rank; better names win', () => {
    const one = extractTrackingNumbers('Order #112-1234567-7654321', 'Shipped: "Sonos Era 100 Speaker" and 2 more items', 'shipment-tracking@amazon.com', date)[0]!;
    assert.match(one.itemName!, /^Sonos Era 100 Speaker/);
    assert.equal(amazonNameRank('Amazon Package'), 0);
    assert.equal(amazonNameRank('1 Essentials item'), 1);
    assert.equal(amazonNameRank('Sonos Era 100 Speaker'), 2);
    assert.ok(amazonNameRank('Sonos Era 100 Speaker') > amazonNameRank(null));
  });

  test('Amazon expands a cut-off product name from the purchased line only', () => {
    const from = 'shipment-tracking@amazon.com';
    const text = 'Order #112-1234567-7654321\n* Example Laptop Backpack, water resistant\r\n  Quantity: 1\n';
    const name = (subject: string, body = text) => extractTrackingNumbers(body, subject, from, date)[0]?.itemName;
    assert.equal(name('Shipped: "Example Laptop..."'), 'Example Laptop Backpack');
    assert.equal(name('Shipped: "Other Product..."'), 'Other Product');
    assert.equal(name('Shipped: "Example Laptop"'), 'Example Laptop');
    assert.equal(name('Shipped: "Example Laptop..."', text.replace('Quantity:', 'Recommended:')), 'Example Laptop');
    assert.equal(name('Shipped: 2 Essentials items', text + '* Network Patch Cable\n Quantity: 2'), 'Example Laptop Backpack + (2) Network Patch Cable');
  });

  test('TRK-073/074: Amazon Business P.O. and dirty P.O. repair', () => {
    const pkg = extractTrackingNumbers('<table><tr><td>Order #</td><td>112-1234567-7654321</td></tr><tr><td>P.O. Number</td><td>Smith Residence</td></tr></table>', 'Your Amazon.com order of "Cable"', 'auto-confirm@amazon.com', date)[0]!;
    assert.equal(pkg.poNumber, 'Smith Residence');
    assert.equal(isDirtyPoNumber('Smith View or edit order'), true);
    assert.equal(isDirtyPoNumber('https://amazon.com/x'), true);
    assert.equal(isDirtyPoNumber('Smith\nResidence'), true);
    assert.equal(isDirtyPoNumber('Smith Residence'), false);
  });

  test('TRK-080: Snap One shipments in FedEx mail: department number names it, P.O. from the order', () => {
    const text = 'FedEx shipment from Snap One\nTracking number: 123456789012\nDepartment number: Theater Rack\nPurchase order number: Smith Residence';
    const [pkg] = extractTrackingNumbers(text, 'Your FedEx shipment is on its way', 'TrackingUpdates@fedex.com', date);
    assert.equal(pkg?.isSnapOne, true);
    assert.equal(pkg?.itemName, 'Theater Rack');
    assert.equal(pkg?.poNumber, 'Smith Residence');
  });

  test('TRK-081: ADI shipments: UPS numbers, P.O. from the subject, carrier UPS', () => {
    const text = 'Your package is on the way\nTracking Number: 1Z999AA10123456784\nHDMI Cable 6ft\nQuantity: 2';
    const pkgs = extractTrackingNumbers(text, 'Your package is on the way - Order #123456 PO #: Smith Residence', 'no-reply@adiglobal.com', date);
    assert.equal(pkgs[0]?.trackingNumber, '1Z999AA10123456784');
    assert.equal(pkgs[0]?.carrier, 'ups');
    assert.equal(pkgs[0]?.isADI, true);
    assert.equal(pkgs[0]?.itemName, '(2) HDMI Cable 6ft');
    assert.equal(pkgs[0]?.poNumber, 'Smith Residence');
  });

  test('TRK-082: generic numbers: UPS 1Z trusted, FedEx candidates need validation, USPS', () => {
    const pkgs = extractTrackingNumbers('Your order shipped. UPS 1Z999AA10123456784. USPS 9400111899223197428490. Tracking number: 123456789012', 'Your order has shipped', 'orders@example-store.com', date);
    const by = Object.fromEntries(pkgs.map((p) => [p.trackingNumber, p]));
    assert.equal(by['1Z999AA10123456784']?.carrier, 'ups');
    assert.equal(by['9400111899223197428490']?.carrier, 'usps');
    assert.equal((by['123456789012'] as { needsValidation?: boolean } | undefined)?.needsValidation, true);
  });

  test('TRK-078: Origin Acoustics invoice PDF: P.O. and FedEx numbers from the text', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 400]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText('PO # SMITH THEATER Sales Order Sales Order', { x: 20, y: 350, size: 12, font });
    page.drawText('Tracking 123456789012 shipped 2026', { x: 20, y: 320, size: 12, font });
    const result = await gmailTestHelpers.parseOriginAcousticsPDF(Buffer.from(await doc.save()));
    assert.equal(result.success, true);
    assert.equal(result.poNumber, 'SMITH THEATER');
    assert.deepEqual(result.trackingNumbers, ['123456789012']);
  });
});

describe('Links and Eastern time (TRK-019, TRK-116)', () => {
  test('TRK-019: card tracking links per carrier', () => {
    assert.equal(getCarrierTrackingUrl('ups', '1Z999AA10123456784'), 'https://www.ups.com/track?tracknum=1Z999AA10123456784');
    assert.match(getCarrierTrackingUrl('fedex', '123456789012')!, /fedex\.com.*123456789012/);
    assert.match(getCarrierTrackingUrl('usps', '9400111899223197428490')!, /usps\.com.*9400111899223197428490/);
    assert.equal(getCarrierTrackingUrl('amazon', '112-1234567-7654321'), '/api/protrack/amazon-orders/112-1234567-7654321/open');
    assert.equal(getCarrierTrackingUrl('other', 'X'), null);
  });

  test('TRK-020: the iPhone shell hands off a direct order tap without opening an internal popup', () => {
    const order = '112-1234567-7654321';
    const split = order + ' · abcdef012345';
    const direct = { href: `https://www.amazon.com/gp/your-account/order-details?orderID=${order}&nodl=1`, target: '_self' };
    try {
      vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone) ProTechOS-iPhone/0.3 ProTechLock/12' });
      assert.deepEqual(getCarrierTrackingLink('amazon', order), direct);
      assert.deepEqual(getCarrierTrackingLink('amazon', split), direct);
      assert.deepEqual(getCarrierTrackingLink('amazon', order, '/orders'), direct);
      assert.deepEqual(getCarrierTrackingLink('amazon', order, 'https://amazon.com.example.org/track'), direct);
      assert.equal(getCarrierTrackingLink('amazon', order + '?extra=1'), null);
      const shipment = 'https://business.amazon.com/abredir/progress-tracker/package?orderId=' + order + '&shipmentId=box';
      assert.deepEqual(getCarrierTrackingLink('amazon', split, shipment.replace('&', '&amp;')), { href: shipment, target: '_self' });
      assert.deepEqual(getCarrierTrackingLink('amazon', 'TBA123'), { href: 'https://track.amazon.com/tracking/TBA123', target: '_self' });
      assert.equal(getCarrierTrackingLink('fedex', '123456789012')?.target, '_blank');
      vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone) Version/18.0 Mobile Safari/604.1' });
      assert.deepEqual(getCarrierTrackingLink('amazon', split), { href: `/api/protrack/amazon-orders/${order}/open`, target: '_blank' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('TRK-116: dates show in Eastern time whatever the server zone', () => {
    const utcMidnight = new Date('2026-12-10T03:30:00Z'); // 10:30 pm on the 9th in Philadelphia
    assert.equal(formatEastern(utcMidnight, 'MMM d, yyyy h:mm a'), 'Dec 9, 2026 10:30 PM');
    assert.equal(formatDateEST(utcMidnight, 'M/d h:mma').toLowerCase(), '12/9 10:30pm');
    assert.equal(toEastern(new Date('2026-07-04T16:00:00Z')).getHours(), 12); // summer time
  });
});
