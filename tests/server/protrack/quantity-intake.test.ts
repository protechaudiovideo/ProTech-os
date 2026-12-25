import { it, expect } from 'vitest';
import { bestAmazonItemName, gmailTestHelpers } from '../../../server/protrack/gmail';
import { extractHomeDepotItemName } from '../../../server/protrack/home-depot-email';
import { uniFiItems } from '../../../server/protrack/review-evidence';

it('keeps explicit unit counts outside product names on Amazon orders', () => {
  expect(bestAmazonItemName('Shipped: ⁦3⁩ "G6 Camera"', '')).toBe('(3) G6 Camera');
  expect(bestAmazonItemName('Delivered: 2x "20 ft Cable"', '')).toBe('(2) 20 ft Cable');
  expect(bestAmazonItemName('Shipped: "20 ft Cable"', '* 20 ft Cable\nQuantity: 2')).toBe('(2) 20 ft Cable');
  expect(bestAmazonItemName('Ordered: "20 ft Cable"', '')).toBe('20 ft Cable');
  expect(bestAmazonItemName('Ordered: "20 ft Cable"', '* Other product\nQuantity: 4')).toBe('20 ft Cable');
});

it('keeps UniFi quantities tied to their own rows and ignores the order total', () => {
  expect(uniFiItems('Order Details 4 items Camera G6 Pro Turret (Black) 3 $1,683.00 SuperLink Gateway 1 $142.00 Subtotal'))
    .toBe('(3) Camera G6 Pro Turret (Black), SuperLink Gateway');
});

it('uses each B&H table quantity only once, even if the link repeats the product title', () => {
  const body = '<a href="https://www.bhphotovideo.com/c/product/123/">UniFi PoE++ Adapter</a>\n' +
    'Tracking #1: 539922665327\nItem Qty Item Description\nUBUPOEPP 3 UniFi PoE++ Adapter\n' +
    'UBU7PROXGSUS 1 U7 Pro XGS Access Point\nUpon receipt of your order';
  const [pkg] = gmailTestHelpers.extractBhPhotoPackages(body, 'B&H Order Shipped', 'ord-status@bhphotovideo.com', new Date());
  expect(pkg.itemName).toBe('(3) UniFi PoE++ Adapter, U7 Pro XGS Access Point');
});

it('isolates Home Depot counts without treating dimensions as quantities', () => {
  const first = '1Z999AA10123456784', second = '1Z999AA10123456785';
  const body = 'Shipment 1 of 2\nTracking Number: ' + first + '\nItem: 2 x 4 Stud\nQuantity: 6\n' +
    'Shipment 2 of 2\nTracking Number: ' + second + '\nItem: 3x Steel Hammer';
  expect(extractHomeDepotItemName(body, first)).toBe('(6) 2 x 4 Stud');
  expect(extractHomeDepotItemName(body, second)).toBe('(3) Steel Hammer');
  expect(extractHomeDepotItemName('Item: Cordless Drill Qty: 2', first)).toBe('(2) Cordless Drill');
  expect(extractHomeDepotItemName('<td>Item</td><td>Steel Hammer</td><td>Qty:</td><td>4</td>', first)).toBe('(4) Steel Hammer');
});

it('keeps pack size distinct from the number of packages and avoids duplicate prefixes', () => {
  expect(bestAmazonItemName('Shipped: "2-Pack Combination Locks"', '* 2-Pack Combination Locks\nQuantity: 3'))
    .toBe('(3) Combination Locks (2-pack)');
  expect(bestAmazonItemName('Shipped: "Binary B3 RCA Cables (1 m)"', '* Binary B3 RCA Cables (1 m)\nQuantity: 10'))
    .toBe('(10) Binary B3 RCA Cables (1 m)');
});
