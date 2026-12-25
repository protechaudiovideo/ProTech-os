import { expect, it } from 'vitest';
import { gmailTestHelpers } from '../../../server/protrack/gmail';
import { amazonReportPackages } from '../../../server/protrack/amazon-reconciliation';
import { amazonBoxTitle, amazonItemName } from '../../../server/protrack/amazon-title';

const ink = '67XL Compatible for HP 67 67xl hp67xl Ink Cartridges Black Color Combo Pack | for HP Ink 67 67XL HP Printer Ink Works with DeskJet 2855e';
const lock = '2 Pack disecu 2.6 Inch Long Shackle Combination Lock, 4 Digit Outdoor Waterproof Padlock for School Gym Locker';
const cord = 'HUANCHAIN Indoor Outdoor Black Extension Cord 50 FT Waterproof 16/3 Gauge | 16 AWG 50 Foot 3 Prong Extension Cord with Hook';
const order = '112-1234567-1234567';
const date = new Date('2026-12-20T10:00:00Z');

function email(subject: string, lines: string[]) {
  const body = 'Order #' + order + lines.map(name => '\n* ' + name + '\r\n Quantity: 1').join('');
  return gmailTestHelpers.extractTrackingNumbers(body, subject, 'auto-confirm@amazon.com', date)[0]?.itemName;
}

it('matches the original subject before shortening a purchased listing', () => {
  expect(email('Ordered: "67XL Compatible for HP 67..."', [ink])).toBe('HP 67XL Ink (Black & Color)');
  expect(email('Ordered: "HUANCHAIN Indoor Outdoor..." and 1 more item', [lock, cord]))
    .toBe('(2) Combination Locks + 50 ft Extension Cord');
  expect(email('Ordered: "Other Item..."', [lock, cord])).toBe('Other Item');
});

it('uses the same names for the matching boxes in Amazon reports', () => {
  const rows = amazonReportPackages([{
    orderId: order, shipmentId: 'shipment', shipmentStatus: 'SHIPPED', shippedAt: date,
    deliveryStatus: null, expectedDelivery: null,
    packages: [[ink], [lock, cord]].map((titles, i) => ({ packageId: String(i), trackingId: null, carrierName: null, titles })),
  }]);
  expect(rows.map(row => row.itemName)).toEqual(['HP 67XL Ink (Black & Color)', '(2) Combination Locks + 50 ft Extension Cord']);
});

it.each([
  ['HP 63XL Ink Cartridge Black', 'HP 63XL Ink (Black)'],
  ['3-Pack Long Shackle Combination Padlocks', '(3) Combination Locks'],
  ['Outdoor Extension Cord 25 Feet Waterproof', '25 ft Extension Cord'],
  ['2 Pack Bike Combination Lock', '2 Pack Bike Combination Lock'],
  ['HP 67XL Ink Cartridge Refill Kit', 'HP 67XL Ink Cartridge Refill Kit'],
  ['HP 67 and 68 Ink Cartridges', 'HP 67 and 68 Ink Cartridges'],
  ['Outdoor Extension Cord 50 ft Reel', 'Outdoor Extension Cord 50 ft Reel'],
  ['RJ45 Crimp Tool Compatible with CAT6, CAT5 and CAT5e', 'RJ45 Crimp Tool'],
  ['K-Array KZ14RW I ×2', 'K-Array KZ14RW I ×2'],
])('keeps useful facts without guessing the product for %s', (title, expected) => {
  expect(amazonItemName(title)).toBe(expected);
});

it('reserves space for other items in long listings', () => {
  const box = amazonBoxTitle(['Wall Mount ' + 'Extra '.repeat(22), 'Cable', 'Switch', 'Rack', 'Amp']);
  expect(box).toMatch(/ \+ Cable \+ Switch \+ Rack \+1 more$/);
  expect(box!.length).toBeLessThanOrEqual(180);
});
