import { describe, expect, it } from 'vitest';
import { cleanItemTitle } from '@shared/protrack-titles';

describe('Package Track item titles', () => {
  it.each([
    'Amazon Package', 'Amazon Order #113-2345678-3456789', 'Amazon.com: Your Order #112-1234567-1234567',
    'Amazon Order #112-1234567-1234567 shipped', 'Your package has shipped!', 'Package from Amazon',
    'UniFi Store US1234567', 'K-Array tracking', 'K-Array Package', 'K-Array shipment', 'K-Array',
    'Tracking #1Z999AA10123456784', 'FedEx • 123456789012', 'TBA987654321000',
    'Order US1234567 confirmed', 'The Home Depot Order #12345678', 'View your order',
    'Shipped: 3 Electrical & Heating items', 'Amazon - 1 Essentials item', 'info icon', 'Out for delivery',
    'Amazon Business · Order 112-1234567-1234567', 'Track package', 'https://amazon.com/gp/your-account',
    '3 K-Array Tracking', 'Another Vendor Package', 'Your order #123456 has shipped',
    'Amazon.com Order #111-2222222-3333333 Shipped!',
  ])('rejects notices without a product: %s', value => {
    expect(cleanItemTitle(value)).toBeUndefined();
  });

  it.each([
    ['Your Amazon.com order of “Sonos Era 100” has shipped', 'Sonos Era 100'],
    ['Shipped: ⁦2⁩ "Sonos Era 100..." and 2 more items', 'Sonos Era 100'],
    ['Delivered: &quot;Samsung 65" Class QN90D&quot;', 'Samsung 65" Class QN90D'],
    ['Return: Sonos Arc (Order #112233)', 'Sonos Arc'],
    ['Order #111-1111111-1234567: UniFi U7 Pro', 'UniFi U7 Pro'],
    ['Amazon Order #112-1234567-1234567 — Sonos Era 100 (White)', 'Sonos Era 100 (White)'],
    ['Sonos Era 100 (P.O. #12345)', 'Sonos Era 100'],
    ['Rack shelf | tracking number: 1Z999AA10123456784', 'Rack shelf'],
    ['USB-C adapter +2 more', 'USB-C adapter'],
    ['Milwaukee Staples MNM1-600 (Home Depot WK44549782)', 'Milwaukee Staples MNM1-600'],
    ['RETURN PENDING - REFUSE AT FEDEX - 12U Wall Rack (Snap SO-1335032)', '12U Wall Rack'],
    ['RETURN - UniFi Mobile Router UMR-US (B&H RMA 921105880 / UI RMA WRJKQ7VM26)', 'UniFi Mobile Router UMR-US'],
    ['G3 Reader, Door Hub · RMA #AB-123', 'G3 Reader, Door Hub'],
    ['Amazon Order #123456789: Sonos Amp', 'Sonos Amp'],
    ['Sonos Amp (B&H 121121212) — PO: Jones', 'Sonos Amp'],
  ])('extracts product names from %s', (value, expected) => {
    expect(cleanItemTitle(value)).toBe(expected);
  });

  it.each([
    'UniFi PoE++ Adapter', 'Ubiquiti - G3 Reader Pro Black', 'K-Array - KAN8 ×3',
    'Sonos Era 100 ×2, 6 ft. HDMI cable', '65" QN90D', '12V / 24V power supply', 'U7-Pro', 'Amazon Basics USB-C cable',
  ])('keeps model numbers, dimensions and quantities in %s', value => {
    expect(cleanItemTitle(value)).toBe(value);
  });

  it('uses saved identifiers literally and only for the matching package', () => {
    const pkg = { order: 'AA-778', trackingNumber: 'LOCAL.X+1', poNumber: 'Smith (A)' };
    expect(cleanItemTitle('LOCAL.X+1 | Amplifier | AA-778', pkg)).toBe('Amplifier');
    expect(cleanItemTitle('Sonos Era 100 – Order #34567 (PO: Smith (A))', pkg)).toBe('Sonos Era 100');
    expect(cleanItemTitle('AA-778', pkg)).toBeUndefined();
    expect(cleanItemTitle('AA-7780', pkg)).toBe('AA-7780');
    expect(cleanItemTitle('Sonos Era 100', { poNumber: '100' })).toBe('Sonos Era 100');
    expect(cleanItemTitle('Some Vendor package', { source: 'Some Vendor' })).toBeUndefined();
  });
});
