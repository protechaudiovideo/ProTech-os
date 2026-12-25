import { expect, it } from 'vitest';
import { invoiceItems } from '../../../server/protrack/invoice-items';

const header = 'ITEM # DESCRIPTION QTY UNITS SHIPPED BACK UNIT EXTENSION\nORDER PRICE';
const amp = 'TS-SA1-200 Triad Ryff-Enabled 200W X 2 Streaming Amplifier SA1 2.000000\nEach 2.000000 0.000000 $123.45 $246.90';
const kit = 'PCNA-AN- Professional Certified Network Administrator Network 1.000000\nEach 1.000000 0.000000 $123.45 $123.45\nKIT Kit, Araknis';

it('reads multiple shipped products, including split SKUs and descriptions', () => {
  expect(invoiceItems([header, amp, kit, 'If you have questions, please contact us.'].join('\n'))).toEqual([
    { sku: 'TS-SA1-200', name: 'Triad Ryff-Enabled 200W X 2 Streaming Amplifier SA1', quantity: 2 },
    { sku: 'PCNA-AN-KIT', name: 'Professional Certified Network Administrator Network Kit, Araknis', quantity: 1 },
  ]);
});

it('uses shipped quantities, including when PDF text squashes the columns', () => {
  const row = 'AMP-200\tNetwork Amplifier\t3.000000Each1.0000002.000000$200.00$200.00';
  expect(invoiceItems([header.replaceAll(' ', ''), row, 'Subtotal'].join('\n'))).toEqual([
    { sku: 'AMP-200', name: 'Network Amplifier', quantity: 1 },
  ]);
  expect(invoiceItems(header + ' ' + row.replace('Each1', 'Each0'))).toEqual([]);
});

it('keeps model, description, pair units and extras under a model header', () => {
  const table = 'Qty Model # U/M Unit Price Amount\n1 OS60B pr $120.00 $120.00\nSeasons On-Wall Loudspeaker\n1 Non-Inventory Parts for Sale $0.00 $0.00 2x hats\n2 ProA125.4 ea $50.00 $100.00\nPro Ampliﬁer ProA125.4\nSubtotal $220.00';
  expect(invoiceItems(table)).toEqual([
    { sku: 'OS60B', name: 'OS60B Seasons On-Wall Loudspeaker (pair)', quantity: 1 },
    { name: 'hats', quantity: 2 },
    { sku: 'ProA125.4', name: 'Pro Amplifier ProA125.4', quantity: 2 },
  ]);
});

it('handles item tables in B&H email and another vendor’s priced table', () => {
  expect(invoiceItems('Item Qty Item Description 1234567 1 APPLE STUDIO/M5 MAX/18C/40G/64GB/1TB\nUBUPOEPP 3 UniFi PoE++ Adapter Upon receipt of your order')).toEqual([
    { sku: '1234567', name: 'APPLE STUDIO/M5 MAX/18C/40G/64GB/1TB', quantity: 1 },
    { sku: 'UBUPOEPP', name: 'UniFi PoE++ Adapter', quantity: 3 },
  ]);
  expect(invoiceItems('SKU Description Quantity Unit Price Amount\nT-1234 Wireless Receiver 2 $15.00 $30.00\nT-5432 Power Cable 1 $2.00 $2.00\nSubtotal $32.00')).toEqual([
    { sku: 'T-1234', name: 'Wireless Receiver', quantity: 2 },
    { sku: 'T-5432', name: 'Power Cable', quantity: 1 },
  ]);
});

it('reads explicitly labeled product lines without borrowing the next item’s metadata', () => {
  expect(invoiceItems('Item: Black Patch Cable\nProduct name: Outdoor Speaker\nSKU: OSP-2\nQty: 2\nItem description: Power Cord Quantity: 4')).toEqual([
    { name: 'Black Patch Cable', quantity: 1 },
    { name: 'Outdoor Speaker', sku: 'OSP-2', quantity: 2 },
    { name: 'Power Cord', quantity: 4 },
  ]);
});

it.each([
  'Invoice #123456\nShipping Address\n123 Main St\nTotal Due $19.99',
  'Item: Total Due $123.45',
  'Product: 1234 N American Street',
  'Item: Tracking number 123456789123',
  'Product: alice@example.com',
  'Item: 0/TS-SA1-200',
  'Item: Wireless Receiver\nQty: 0',
  'Department number: 1/PCNA-AN-KIT',
  'Item Qty Item Description 1234567 1 Shipping Address: Here',
  'Order Notes: Product: Unrelated Thing',
])('ignores absent or unsafe product evidence (%s)', text => {
  expect(invoiceItems(text)).toEqual([]);
});

it('supports leading quantities and rejects partial tables', () => {
  const table = 'Qty SKU Description Rate Amount\n4 SPC-1 Speaker Cable $5.00 $20.00';
  expect(invoiceItems(table)).toEqual([{ sku: 'SPC-1', quantity: 4, name: 'Speaker Cable' }]);
  expect(invoiceItems(table + '\n2 A-400 Missing Columns')).toEqual([]);
  expect(invoiceItems('Item: Wireless Receiver\nQty: -3')).toEqual([]);
});
