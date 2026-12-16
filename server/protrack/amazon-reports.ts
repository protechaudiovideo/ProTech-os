// Amazon Business Analytics only. Shipment status and package IDs live in two
// different reports. Neither endpoint requires the ability to place an order.
// https://docs.business.amazon.com/docs/reporting-api-v2025-06-09-reference
import { z } from 'zod';
import { boundedRequestSignal } from './request-timeout';

export type AmazonReportCredentials = { clientId: string; clientSecret: string; refreshToken: string };
type ReportWindow = { start: Date; end: Date; orderIds?: string[]; signal?: AbortSignal };

export type AmazonShipment = {
  orderId: string;
  shipmentId: string;
  shippedAt: Date | null;
  shipmentStatus: string | null;
  // Amazon reports this for the shipment, with no per-box delivery timestamp.
  deliveryStatus: 'DELIVERED' | 'NOT_DELIVERED' | 'NOT_AVAILABLE' | null;
  expectedDelivery: Date | null;
  packages: {
    packageId: string;
    trackingId: string | null;
    carrierName: string | null;
    titles: string[];
  }[];
};

type ReportError = 'configuration' | 'window' | 'access' | 'rate_limit' | 'upstream' | 'timeout' | 'invalid_report' | 'pagination';

export class AmazonReportError extends Error {
  constructor(readonly code: ReportError) {
    super('Amazon Business reporting failed (' + code + ')');
    this.name = 'AmazonReportError';
  }
}

const orderId = z.string().regex(/^\d{3}-\d{7}-\d{7}$/);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const iso = z.iso.datetime({ offset: true });
// Guides use a direct ISO timestamp, the published model also supports { date }.
const timestamp = z.union([iso, z.object({ date: iso }).transform(v => v.date)]).transform(value => new Date(value));
const metadata = z.object({
  orderMetadata: z.object({ orderId }),
  shipmentMetadata: z.object({ shipmentId: id, shipmentDate: timestamp.nullish() }),
});
const shipmentRow = metadata.extend({
  shipmentStatus: z.enum(['SHIPPED', 'PENDING_PAYMENT', 'SHIPPING_SOON', 'SHIPPED_PLANNED']),
  deliveryInfo: z.object({
    expectedDeliveryDate: timestamp.nullish(),
    status: z.enum(['DELIVERED', 'NOT_DELIVERED', 'NOT_AVAILABLE']),
  }).nullish(),
});
const itemRow = metadata.extend({
  carrierName: z.string().trim().max(128).nullish(),
  productDetails: z.object({ title: z.string().trim().max(2048) }),
  packages: z.array(z.object({
    packageId: id,
    trackingId: z.string().trim().max(128).nullish(),
  })).nullish(),
});

function queryFor({ start, end, orderIds }: ReportWindow) {
  const span = end.getTime() - start.getTime();
  if (!Number.isFinite(span) || span <= 0 || span > 366 * 86_400_000 || end.getTime() > Date.now()) {
    throw new AmazonReportError('window');
  }
  const query = new URLSearchParams({ orderStartDate: start.toISOString(), orderEndDate: end.toISOString(), region: 'US' });
  if (orderIds !== undefined) {
    if (!z.array(orderId).min(1).max(30).safeParse(orderIds).success) throw new AmazonReportError('window');
    query.set('orderIds', orderIds.join(','));
  }
  return query;
}

async function request(url: URL, init: RequestInit, signal: AbortSignal): Promise<unknown> {
  try {
    signal.throwIfAborted();
    const res = await fetch(url, { ...init, signal, redirect: 'error', cache: 'no-store' });
    if (!res.ok) {
      await res.body?.cancel();
      if ([401, 403].includes(res.status) || (init.method === 'POST' && res.status === 400)) throw new AmazonReportError('access');
      throw new AmazonReportError(res.status === 429 ? 'rate_limit' : 'upstream');
    }
    return await res.json();
  } catch (error) {
    if (error instanceof AmazonReportError) throw error;
    // Never propagate URLs, access tokens, report details or raw response errors.
    if (signal.aborted) throw new AmazonReportError('timeout');
    throw new AmazonReportError(error instanceof SyntaxError ? 'invalid_report' : 'upstream');
  }
}

async function accessToken(credentials: AmazonReportCredentials, signal: AbortSignal) {
  const { clientId, clientSecret, refreshToken } = credentials;
  if (!clientId?.trim() || !clientSecret?.trim() || !refreshToken?.trim()) throw new AmazonReportError('configuration');
  const response = await request(new URL('https://api.amazon.com/auth/o2/token'), {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken,
    }),
  }, signal);
  const parsed = z.object({ access_token: z.string().min(1) }).safeParse(response);
  if (!parsed.success) throw new AmazonReportError('access');
  return parsed.data.access_token;
}

export async function fetchAmazonShipments(credentials: AmazonReportCredentials, options: ReportWindow): Promise<AmazonShipment[]> {
  const query = queryFor(options);
  const signal = boundedRequestSignal(options.signal);
  const token = await accessToken(credentials, signal);
  const shipments = new Map<string, AmazonShipment>();

  async function pages<T>(path: string, field: string, schema: z.ZodType<T>, consume: (row: T) => void) {
    const url = new URL('https://na.business-api.amazon.com/reports/2025-06-09/' + path);
    url.search = query.toString();
    const seen = new Set<string>();
    const page = z.object({ rows: z.array(schema).max(100), nextPageToken: z.string().max(8192).nullish() });
    for (;;) {
      const result = await request(new URL(url), {
        method: 'GET',
        headers: {
          'x-amz-access-token': token,
          'x-amz-date': new Date().toISOString().replace(/[-:]|\.\d{3}/g, ''),
          'user-agent': 'ProTechOS/0.1 (Language=TypeScript;Platform=Node/' + process.versions.node + ')',
        },
      }, signal);
      if (!result || typeof result !== 'object') throw new AmazonReportError('invalid_report');
      const body = result as Record<string, unknown>;
      const parsed = page.safeParse({ rows: body[field], nextPageToken: body.nextPageToken });
      if (!parsed.success) throw new AmazonReportError('invalid_report');
      for (const row of parsed.data.rows) consume(row);
      const next = parsed.data.nextPageToken;
      if (!next) return;
      // Stay within Amazon's 10-request burst per operation. Never silently
      // return an apparently complete result if the caller needs a smaller window.
      if (seen.has(next) || seen.size >= 9) throw new AmazonReportError('pagination');
      seen.add(next);
      url.searchParams.set('nextPageToken', next);
    }
  }

  function shipmentFor({ orderMetadata: { orderId }, shipmentMetadata: { shipmentId, shipmentDate } }: z.infer<typeof metadata>) {
    if (options.orderIds && !options.orderIds.includes(orderId)) throw new AmazonReportError('invalid_report');
    const key = orderId + '/' + shipmentId;
    let shipment = shipments.get(key);
    if (!shipment) {
      shipment = { orderId, shipmentId, shippedAt: null, shipmentStatus: null, deliveryStatus: null, expectedDelivery: null, packages: [] };
      shipments.set(key, shipment);
    }
    if (shipmentDate) shipment.shippedAt ??= shipmentDate;
    return shipment;
  }

  await pages('shipmentReports', 'shipmentsReport', shipmentRow, row => {
    const shipment = shipmentFor(row);
    const delivery = row.deliveryInfo?.status ?? null;
    if (shipment.shipmentStatus && (shipment.shipmentStatus !== row.shipmentStatus || shipment.deliveryStatus !== delivery)) {
      throw new AmazonReportError('invalid_report');
    }
    shipment.shipmentStatus = row.shipmentStatus;
    shipment.deliveryStatus = delivery;
    shipment.expectedDelivery = row.deliveryInfo?.expectedDeliveryDate ?? null;
  });
  await pages('shipmentLineItemReports', 'shipmentLineItemsReport', itemRow, row => {
    const shipment = shipmentFor(row);
    for (const { packageId, trackingId } of row.packages ?? []) {
      let box = shipment.packages.find(p => p.packageId === packageId);
      if (!box) {
        box = { packageId, trackingId: null, carrierName: null, titles: [] };
        shipment.packages.push(box);
      }
      if (trackingId && box.trackingId && trackingId !== box.trackingId) throw new AmazonReportError('invalid_report');
      box.trackingId ??= trackingId || null;
      box.carrierName ??= row.carrierName || null;
      const title = row.productDetails.title;
      if (title && !box.titles.includes(title)) box.titles.push(title);
    }
  });
  return [...shipments.values()];
}
