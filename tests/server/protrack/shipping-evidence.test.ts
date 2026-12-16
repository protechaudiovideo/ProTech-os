import { describe, expect, it } from 'vitest';
import { shippingEvidence } from '../../../server/protrack/shipping-evidence';

const ups = '1Z999AA10123456784';
const fedex = '123456789012';
const usps = '9400111899223856928499';
const auth = (domain: string) => 'mx.google.com;\r\n dkim=pass header.i=@' + domain +
  ';\r\n spf=pass;\r\n dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=' + domain;
const vendor = { from: 'Vendor <orders@example.com>', subject: 'Your order shipped', auth: '' };
const delivery = { from: 'UPS <no-reply@notifications.ups.com>', subject: 'UPS Update: Your package was delivered',
  auth: auth('notifications.ups.com'), body: '<div>' + ups + '</div>' };

describe('order and shipping evidence', () => {
  it.each(['store@ui.com', 'UniFi <orders@email.ui.com>', 'sales@ubnt.com'])('keeps %s store orders without inventing a parcel', from => {
    expect(shippingEvidence({ from, subject: 'Order US1234567 shipped', body: 'View your order', auth: '' }))
      .toEqual({ unifi: true, actionable: true, order: 'US1234567', candidates: [] });
    expect(shippingEvidence({ from, subject: 'Order #us1234567 confirmed', body: '', auth: '' }).order).toBe('US1234567');
    expect(shippingEvidence({ from, subject: 'Shipping confirmation', body: 'Order&nbsp;number: <b>US1234567</b>', auth: '' }).order).toBe('US1234567');
    expect(shippingEvidence({ from, subject: 'Order US12345678 shipped', body: '', auth: '' }).order).toBeUndefined();
  });
  it('preserves direct store tracking, without taking the store as proof of delivery', () => {
    const mail = { from: 'store@ui.com', subject: 'Order US1234567 delivered', body: 'Tracking: ' + ups, auth: auth('ui.com') };
    expect(shippingEvidence(mail)).toEqual({ unifi: true, actionable: true, order: 'US1234567', candidates: [{ carrier: 'ups', trackingNumber: ups }] });
  });
  it.each(['store@ui.com.example.org', 'store@notui.com', '"store@ui.com" <other@example.com>', 'support@ubnt.com'])('does not trust %s as the store', from => {
    expect(shippingEvidence({ from, subject: 'Order US1234567 confirmed', body: '', auth: '' }).unifi).toBe(false);
  });
  it.each(['Free shipping today!', 'Your return has shipped', 'Return label', '20% off your next shipment', 'Your refund', 'Shipping sale'])('excludes %s', subject => {
    expect(shippingEvidence({ ...delivery, subject })).toMatchObject({ actionable: false, candidates: [] });
  });
  it('retains unresolved shipments for review and ignores plain order numbers', () => {
    expect(shippingEvidence({ ...vendor, body: '<a href="https://example.org/login">Track your order</a>' }))
      .toMatchObject({ actionable: true, candidates: [] });
    expect(shippingEvidence({ ...vendor, subject: 'Update', body: 'Order #' + fedex })).toMatchObject({ actionable: false, candidates: [] });
  });
});

describe('offline tracking links', () => {
  const link = 'https://www.ups.com/track?loc=en_US&tracknum=' + ups;
  it.each([link, link.replace('&', '&amp;'), encodeURIComponent(link),
    'https://click.example.org/?target=' + encodeURIComponent(encodeURIComponent(link)),
    'https://click.example.org/click/' + encodeURIComponent(link) + '/xyz'])('reads the final carrier destination from %s', href => {
    const mail = shippingEvidence({ ...vendor, subject: 'Envío', body: '<a href="' + href + '">Rastrear</a>' });
    expect(mail.candidates).toEqual([{ carrier: 'ups', trackingNumber: ups }]);
  });
  it('extracts supported direct carrier links and deduplicates repeated text and HTML versions', () => {
    const body = 'https://www.fedex.com/fedextrack/?trknbr&#x3D;' + fedex + '\n' +
      'https://tools.usps.com/go/TrackConfirmAction?tLabels=' + usps + '\nFedEx Tracking #: ' + fedex;
    expect(shippingEvidence({ ...vendor, body }).candidates).toEqual([
      { carrier: 'fedex', trackingNumber: fedex }, { carrier: 'usps', trackingNumber: usps },
    ]);
  });
  it('distinguishes labeled tracking fields from UPCs and invoice numbers', () => {
    const body = 'UPC: 123456789010 <b>FedEx Tracking #:</b> ' + fedex + '\nUSPS Tracking® No. ' + usps;
    expect(shippingEvidence({ ...vendor, body }).candidates).toEqual([
      { carrier: 'fedex', trackingNumber: fedex }, { carrier: 'usps', trackingNumber: usps },
    ]);
  });
  it.each(['https://www.ups.com.evil.org/?tracknum=', 'https://evilups.com/?tracknum=',
    'https://evil@ups.com/?tracknum=', 'https://ups.com/?ticket=', 'https://ups.com:123/?tracknum=',
    'https://example.com/?tracknum=', 'https://www.fedex.com/?trknbr='])('ignores unrelated or malformed URLs %s', prefix => {
    expect(shippingEvidence({ ...vendor, body: '<a href="' + prefix + ups + '">Track</a>' }).candidates).toEqual([]);
  });
  it('rejects invalid IDs, ambiguous references, and malformed escapes without losing the next parcel', () => {
    const body = ['https://ups.com/?tracknum=' + ups + 'X', 'https%3A%2F%2Fbad%ZZ', 'Tracking ID: ' + fedex,
      'FedEx Tracking: 12345', 'USPS Tracking Number: ' + usps].join('\n');
    expect(shippingEvidence({ ...vendor, body }).candidates).toEqual([{ carrier: 'usps', trackingNumber: usps }]);
  });
  it('bounds the body and link count', () => {
    const body = 'https://example.org/ '.repeat(130) + link + '\n' + '字'.repeat(260_000) + ' ' + ups;
    expect(shippingEvidence({ ...vendor, body }).candidates).toEqual([]);
  });
});

describe('delivery transitions', () => {
  it('accepts a single matching UPS parcel and an authenticated carrier subject', () => {
    expect(shippingEvidence(delivery)).toMatchObject({ status: 'delivered', candidates: [{ carrier: 'ups', trackingNumber: ups }] });
    expect(shippingEvidence({ ...delivery, subject: 'Your package is out for delivery' }).status).toBe('out_for_delivery');
    expect(shippingEvidence({ ...delivery, subject: 'Your package has shipped' }).status).toBe('shipped');
  });
  it.each([['fedex.com', fedex], ['usps.com', usps]])('accepts labeled IDs from %s', (domain, id) => {
    const mail = { ...delivery, from: 'noreply@' + domain, auth: auth(domain), body: '<strong>Tracking number:</strong> ' + id };
    expect(shippingEvidence(mail).status).toBe('delivered');
  });
  it.each(['', auth('ups.com'), auth('notifications.ups.com.example.org'),
    delivery.auth.replace('pass (p=', 'fail (p='), delivery.auth.replace('mx.google.com', 'other.example.org'),
    delivery.auth + '; dmarc=fail header.from=notifications.ups.com'])('withholds delivery for unauthenticated or mismatched results %s', header => {
    expect(shippingEvidence({ ...delivery, auth: header, body: delivery.auth + '\n' + ups }).status).toBeUndefined();
  });
  it.each(['Package not delivered', 'Delivery attempted', 'Your package will be delivered today', 'Scheduled to be delivered',
    'Your package should have been delivered', 'Your package cannot be delivered', 'Delivery confirmation expected by May 12',
    'Your package couldn’t be delivered', 'Has your package been delivered?', 'Fwd: Delivered', 'Shipment delayed'])('does not infer delivery from %s', subject => {
    expect(shippingEvidence({ ...delivery, subject }).status).toBeUndefined();
  });
  it('does not broadcast a status to another carrier, no parcel, or multiple parcels', () => {
    for (const body of ['FedEx Tracking: ' + fedex, 'View shipment', ups + ' 1Z999AA10123456785', ups + ' ' + '字'.repeat(260_000)]) {
      expect(shippingEvidence({ ...delivery, body }).status).toBeUndefined();
    }
  });
});
