// Ported unchanged from the Replit app's server/gmail.test.ts (node:test → vitest; imports point at server/protrack/).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'vitest';
import { gmailTestHelpers } from '../../../server/protrack/gmail';
import { getVendorLabelNames } from '../../../server/protrack/vendor-labels';

const fixture = await readFile(
  new URL('./fixtures/origin-fulfillment-plural.html', import.meta.url),
  'utf8',
);

test('dedicated vendor discovery recovers mail omitted by the capped broad search', async () => {
  const broadMessages = Array.from({ length: 100 }, (_, index) => ({ id: `broad-${index}` }));
  const calls: any[] = [];
  const gmail = {
    users: {
      messages: {
        list: async (request: any) => {
          calls.push(request);
          return { data: { messages: [{ id: 'broad-20' }, { id: 'vendor-missed-by-cap' }] } };
        },
      },
    },
  };

  const messages = [...broadMessages];
  await gmailTestHelpers.mergeOriginCandidateMessages(gmail, 123456, messages);

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    userId: 'me',
    q: 'in:anywhere after:123456 from:originacoustics.com',
    maxResults: 100,
    includeSpamTrash: true,
  });
  assert.equal(messages.length, 101);
  assert.equal(messages.at(-1)?.id, 'vendor-missed-by-cap');
});

test('dedicated B&H discovery covers both sender domains and paginates', async () => {
  const queries: string[] = [];
  const gmail = {
    users: {
      messages: {
        list: async ({ q, pageToken }: { q: string; pageToken?: string }) => {
          queries.push(q);
          if (!pageToken) {
            return {
              data: {
                messages: [{ id: 'already-present' }, { id: 'bh-shipped-1' }],
                nextPageToken: 'next',
              },
            };
          }
          return { data: { messages: [{ id: 'bh-shipped-2' }] } };
        },
      },
    },
  };
  const messages = [{ id: 'already-present' }];
  const existingIds = new Set<string | null | undefined>(['already-present']);

  await gmailTestHelpers.mergeBhPhotoCandidateMessages(
    gmail,
    12345,
    messages,
    existingIds,
  );

  assert.equal(queries.length, 2);
  assert.match(queries[0], /from:bhphoto\.com/);
  assert.match(queries[0], /from:bhphotovideo\.com/);
  assert.deepEqual(messages.map(message => message.id), [
    'already-present',
    'bh-shipped-1',
    'bh-shipped-2',
  ]);
});

test('B&H shipped email extracts the FedEx number and item description', () => {
  const body = `
    Boxes: 2
    Tracking #1: 539922665327
    Shipping Method: Fdx Home Delivery
    Box #2:
    Shipping Method:
    Item Qty Item Description
    UBU7PROXGSUS 1 U7 Pro XGS Wi-Fi 7 Access Point (White)
    Upon receipt of your order, please check all contents.
  `;

  assert.deepEqual(
    gmailTestHelpers.extractBhPhotoPackages(
      body,
      'B&H Photo Order #1131735510 Shipped',
      'B&H Photo <ord-status@bhphotovideo.com>',
      new Date('2026-09-10T12:00:00Z'),
    ),
    [{
      trackingNumber: '539922665327',
      carrier: 'fedex',
      emailSubject: 'B&H Photo Order #1131735510 Shipped',
      emailDate: new Date('2026-09-10T12:00:00Z'),
      itemName: 'U7 Pro XGS Wi-Fi 7 Access Point (White)',
      status: 'shipped',
      isBhPhoto: true,
    }],
  );
});

test('B&H delivered email extracts tracking from its package link', () => {
  const body = `
    <a href="https://www.bhphotovideo.com/c/product/1875502-REG/">
      Ubiquiti Flex 2.5G PoE 8-Port PoE++ Compliant Managed Network Switch
    </a>
    Delivered on: 08/25/26, 12:54 PM
    Track Package
    https://www.bhphotovideo.com/find/trackPackage.jsp?orderRef=abc123&amp;trackingNumber=539922348988
  `;

  const packages = gmailTestHelpers.extractBhPhotoPackages(
    body,
    'Your Package from Order #1131691858 Has Been Delivered!',
    'B&H Photo <noreply@bhphoto.com>',
    new Date('2026-08-25T17:00:00Z'),
  );

  assert.equal(packages.length, 1);
  assert.equal(packages[0].trackingNumber, '539922348988');
  assert.equal(packages[0].carrier, 'fedex');
  assert.equal(packages[0].status, 'delivered');
  assert.equal(
    packages[0].itemName,
    'Ubiquiti Flex 2.5G PoE 8-Port PoE++ Compliant Managed Network Switch',
  );
});

test('B&H shipped email accepts explicitly labeled OnTrac numbers', () => {
  const body = `
    Boxes: 2
    Tracking #1: D10017671217389
    Shipping Method: Ontrac
    Box #2:
    Shipping Method:
    Item Qty Item Description
    UBUPOEPP 1 UniFi PoE++ Adapter
    Upon receipt of your order, please check all contents.
  `;

  const packages = gmailTestHelpers.extractBhPhotoPackages(
    body,
    'B&H Photo Order #1132008067 Shipped',
    'B&H Photo <ord-status@bhphotovideo.com>',
    new Date('2026-09-10T12:00:00Z'),
  );

  assert.equal(packages.length, 1);
  assert.equal(packages[0].trackingNumber, 'D10017671217389');
  assert.equal(packages[0].carrier, 'other');
  assert.equal(packages[0].itemName, 'UniFi PoE++ Adapter');
  assert.equal(packages[0].status, 'shipped');
});

test('plural tracking label yields every tracking number in the fixture', () => {
  assert.deepEqual(
    gmailTestHelpers.extractOriginFulfillmentTrackingNumbers(fixture),
    ['784612345678', '784612345679'],
  );
});

test('HTML-flattened PO field stops before the next table label', () => {
  assert.equal(
    gmailTestHelpers.extractOriginFulfillmentPO(fixture),
    'Conference Room Upgrade',
  );
});

test('fulfillment detection accepts any Origin sender with plural tracking text', () => {
  assert.equal(
    gmailTestHelpers.isOriginAcousticsFulfillmentEmail(
      'Sales Team <notifications@originacoustics.com>',
      'Your order is ready',
      fixture,
    ),
    true,
  );
});

test('vendor labels retain other vendors but no longer auto-label UniFi', () => {
  assert.deepEqual(
    getVendorLabelNames({ isOriginAcoustics: true, itemName: 'Ambisonic LSR80' }),
    ['Origin Acoustics'],
  );
  assert.deepEqual(
    getVendorLabelNames({
      name: 'Ubiquiti U7 Outdoor',
      emailSubject: 'B&H Photo Order #1132008067 Shipped',
    }),
    ['B&H Photo'],
  );
  assert.deepEqual(
    getVendorLabelNames({ name: 'Access Door Hub Mini', emailSubject: 'Order US6134770 shipped' }),
    [],
  );
  assert.deepEqual(
    getVendorLabelNames({
      isBhPhoto: true,
      itemName: 'UniFi PoE++ Adapter',
      emailSubject: 'B&amp;H Photo Order #1132008067 Shipped',
    }),
    ['B&H Photo'],
  );
});

test('generic shipment context extracts product names without a vendor-specific rule', () => {
  const triStateHtml = `
    <h2>📦 Items Shipped</h2>
    <div>Package shipped on Sep 4, 2026</div>
    <table><tr><td>
      <a href="https://example.com/products/ua-g3-pro-b">
        Ubiquiti - G3 Reader Pro Black
      </a>
      <div>SKU: UA-G3-Pro-B</div>
      <div>Brand: Ubiquiti</div>
      <div>1 units</div>
      <div>$389.38 each</div>
    </td></tr></table>
    <h2>FAQ — Questions About Your Shipment</h2>
  `;

  assert.equal(
    gmailTestHelpers.extractGenericShipmentItemNames(triStateHtml),
    'Ubiquiti - G3 Reader Pro Black',
  );
});

test('generic shipment context rejects shipping boilerplate without product metadata', () => {
  const boilerplateOnly = `
    <h2>Items Shipped</h2>
    <p>Package shipped on Sep 4, 2026</p>
    <p>Track your package</p>
    <p>Shipping Address</p>
    <p>FAQ — Questions About Your Shipment</p>
  `;

  assert.equal(gmailTestHelpers.extractGenericShipmentItemNames(boilerplateOnly), undefined);
});

test('generic tracking extraction attaches shipment item context to the package', () => {
  const triStateHtml = `
    <h2>Items Shipped</h2>
    <div>Package shipped on Sep 4, 2026</div>
    <a href="https://example.com/products/ua-g3-pro-b">Ubiquiti - G3 Reader Pro Black</a>
    <div>SKU: UA-G3-Pro-B</div>
    <div>Brand: Ubiquiti</div>
    <div>1 units</div>
    <a href="https://www.ups.com/track?tracknum=1Z12X44J0335475237">Track your package</a>
  `;

  const packages = gmailTestHelpers.extractTrackingNumbers(
    triStateHtml,
    'Your Tri-State order has shipped',
    'orders@tristatelvsupply.com',
    new Date('2026-09-04T12:00:00Z'),
  );

  assert.equal(packages.length, 1);
  assert.equal(packages[0].trackingNumber, '1Z12X44J0335475237');
  assert.equal(packages[0].itemName, 'Ubiquiti - G3 Reader Pro Black');
});

test('generic shipment context excludes split SKU values and order totals', () => {
  const splitMetadataHtml = `
    <h2>Items Shipped</h2>
    <div>Ubiquiti - G3 Reader Pro Black</div>
    <div>SKU:</div>
    <div>UA-G3-Pro-B</div>
    <div>Brand:</div>
    <div>Ubiquiti</div>
    <div>1 units</div>
    <div>Order Total</div>
    <div>$389.38</div>
  `;

  assert.equal(
    gmailTestHelpers.extractGenericShipmentItemNames(splitMetadataHtml),
    'Ubiquiti - G3 Reader Pro Black',
  );
});