import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AmazonReportError, fetchAmazonShipments } from '../../../server/protrack/amazon-reports';

const credentials = { clientId: 'client', clientSecret: 'private key', refreshToken: 'refresh&test' };
const window = { start: new Date('2025-01-01'), end: new Date('2025-02-01') };
const orderId = '112-1234567-1234567';
const order2 = '112-1234567-1234568';
const shipped = '2025-01-02T03:04:05Z';
const metadata = {
  orderMetadata: { orderId },
  shipmentMetadata: { shipmentId: '12345', shipmentDate: shipped },
};
const shipment = {
  ...metadata, shipmentStatus: 'SHIPPED',
  shippingAddress: { addressLine1: 'private address' },
  deliveryInfo: { status: 'DELIVERED', expectedDeliveryDate: { date: shipped } },
};
const item = {
  ...metadata,
  carrierName: 'Amazon Logistics',
  productDetails: { title: 'Cable' },
  packages: [{ packageId: '1', trackingId: 'TBA123456789012' }],
};
const token = { access_token: 'access-test' };
const headers = { shipmentsReport: [shipment] };
const network = vi.fn<typeof fetch>();
beforeEach(() => { network.mockReset(); vi.stubGlobal('fetch', network); });
afterEach(() => { vi.unstubAllGlobals(); });

function queue(...pages: unknown[]) {
  for (const page of pages) network.mockResolvedValueOnce(page instanceof Response ? page : Response.json(page));
}

test('reads reports only and joins both paginated result sets by order, shipment and package', async () => {
  const anotherShipment = { shipmentId: '67890', shipmentDate: { date: shipped } };
  queue(token,
    { ...headers, nextPageToken: 'more+shipments=' },
    { shipmentsReport: [{ ...shipment, shipmentMetadata: anotherShipment, deliveryInfo: null }] },
    { shipmentLineItemsReport: [item, item], nextPageToken: 'more/items' },
    { shipmentLineItemsReport: [
      { ...item, productDetails: { title: 'Switch' }, packages: [...item.packages, { packageId: '2', trackingId: 'TBA123456789013' }] },
      { ...item, shipmentMetadata: anotherShipment, packages: [{ packageId: '1' }] },
      { ...item, orderMetadata: { orderId: order2 }, packages: null },
    ], nextPageToken: null },
  );
  const shipments = await fetchAmazonShipments(credentials, { ...window, orderIds: [orderId, order2] });
  expect(shipments).toHaveLength(3);
  expect(shipments[0]).toEqual({
    orderId, shipmentId: '12345', shippedAt: new Date(shipped), shipmentStatus: 'SHIPPED',
    deliveryStatus: 'DELIVERED', expectedDelivery: new Date(shipped), packages: [
      { ...item.packages[0], carrierName: 'Amazon Logistics', titles: ['Cable', 'Switch'] },
      { packageId: '2', trackingId: 'TBA123456789013', carrierName: 'Amazon Logistics', titles: ['Switch'] },
    ],
  });
  expect(shipments[1]).toMatchObject({ shipmentId: '67890', deliveryStatus: null, packages: [{ packageId: '1', trackingId: null }] });
  expect(shipments[2]).toMatchObject({ orderId: order2, shipmentId: '12345', shipmentStatus: null, deliveryStatus: null, packages: [] });
  const [[auth, options], ...reads] = network.mock.calls;
  expect(String(auth)).toBe('https://api.amazon.com/auth/o2/token');
  expect(options).toMatchObject({ method: 'POST', redirect: 'error' });
  expect(Object.fromEntries(options!.body as URLSearchParams)).toEqual({
    client_id: credentials.clientId, client_secret: credentials.clientSecret,
    grant_type: 'refresh_token', refresh_token: credentials.refreshToken,
  });
  expect(readRequestPaths(reads)).toEqual(['shipmentReports', 'shipmentReports', 'shipmentLineItemReports', 'shipmentLineItemReports']);
  expect(reads.map(([url]) => (url as URL).searchParams.get('nextPageToken'))).toEqual([null, 'more+shipments=', null, 'more/items']);
  for (const [input, init] of reads) {
    const url = input as URL;
    expect(url.origin).toBe('https://na.business-api.amazon.com');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      orderStartDate: window.start.toISOString(), orderEndDate: window.end.toISOString(), region: 'US', orderIds: orderId + ',' + order2,
    });
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store', headers: { 'x-amz-access-token': token.access_token } });
    expect(init?.signal).toBe(options?.signal);
    expect(String(input)).not.toContain('access-test');
  }
});

function readRequestPaths(reads: Parameters<typeof fetch>[]) {
  return reads.map(([url]) => (url as URL).pathname.replace('/reports/2025-06-09/', ''));
}

test('refuses missing credentials, invalid time ranges and empty or oversized order filters before invoking Amazon', async () => {
  await expect(fetchAmazonShipments({ ...credentials, refreshToken: '' }, window)).rejects.toMatchObject({ code: 'configuration' });
  for (const partial of [
    { end: new Date(NaN) }, { start: window.end }, { end: new Date(Date.now() + 86400000) },
    { start: new Date('2020-01-01') }, { orderIds: [] }, { orderIds: [orderId + ','] }, { orderIds: Array(31).fill(orderId) },
  ]) {
    await expect(fetchAmazonShipments(credentials, { ...window, ...partial })).rejects.toMatchObject({ code: 'window' });
  }
  await expect(fetchAmazonShipments(credentials, { ...window, signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'timeout' });
  expect(network).not.toHaveBeenCalled();
});

test('rejects conflicting package numbers instead of conflating distinct boxes', async () => {
  queue(token, headers, { shipmentLineItemsReport: [item, { ...item, packages: [{ packageId: '1', trackingId: 'different' }] }] });
  await expect(fetchAmazonShipments(credentials, window)).rejects.toMatchObject({ code: 'invalid_report' });
});

test('incomplete or repeated pages never masquerade as successful lookups', async () => {
  const page = { ...headers, nextPageToken: 'repeated' };
  queue(token, page, page);
  await expect(fetchAmazonShipments(credentials, window)).rejects.toMatchObject({ code: 'pagination' });
  queue(token, headers, {});
  await expect(fetchAmazonShipments(credentials, window)).rejects.toMatchObject({ code: 'invalid_report' });
  queue(token, ...Array.from({ length: 10 }, (_, i) => ({ ...headers, nextPageToken: String(i) })));
  await expect(fetchAmazonShipments(credentials, window)).rejects.toMatchObject({ code: 'pagination' });
});

test('only returns empty results for valid empty reports', async () => {
  queue(token, { shipmentsReport: [] }, { shipmentLineItemsReport: [] });
  await expect(fetchAmazonShipments(credentials, window)).resolves.toEqual([]);
});

test('redacts credential errors, network failures, throttling and malformed responses', async () => {
  for (const [status, code] of [[401, 'access'], [403, 'access'], [429, 'rate_limit'], [503, 'upstream']] as const) {
    queue(token, new Response('private address', { status }));
    await expect(fetchAmazonShipments(credentials, window)).rejects.toEqual(new AmazonReportError(code));
  }
  queue(new Response('private key', { status: 400 }));
  await expect(fetchAmazonShipments(credentials, window)).rejects.toEqual(new AmazonReportError('access'));
  queue(token, new Response('private address'));
  await expect(fetchAmazonShipments(credentials, window)).rejects.toEqual(new AmazonReportError('invalid_report'));
  network.mockRejectedValueOnce(new Error('private key'));
  await expect(fetchAmazonShipments(credentials, window)).rejects.toEqual(new AmazonReportError('upstream'));
});
