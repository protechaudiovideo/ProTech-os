// Read-only Package Track carrier lookups. Only normalized events and safe failure
// categories leave this module. URLs, payloads and provider errors may contain personal data.
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Carrier, Package, PackageStatus } from "@shared/schema/protrack";
import { boundedRequestSignal } from './request-timeout';

export interface TrackingResult {
  status: PackageStatus;
  currentLocation?: string;
  estimatedDelivery?: Date;
  events: TrackingEventData[];
}

export interface TrackingEventData {
  status: PackageStatus;
  description: string;
  location?: string;
  timestamp: Date;
  latitude?: string;
  longitude?: string;
}

/** Manual and MCP refresh may encounter an older scan than the most recent delivery email. */
export function carrierUpdate(pkg: Pick<Package, 'status' | 'actualDelivery'>, data: TrackingResult) {
  const stale = ['delivered', 'canceled', 'picked_up', 'processed'].includes(pkg.status) ||
    (data.status === 'pending' && pkg.status !== 'unknown') ||
    (data.status === 'in_transit' && pkg.status === 'out_for_delivery');
  const status = stale ? pkg.status : data.status;
  const deliveredAt = data.events.find(event => event.status === 'delivered')?.timestamp;
  const actualDelivery = status === 'delivered' ? pkg.actualDelivery ?? deliveredAt ?? new Date() : pkg.actualDelivery;
  const notify = status !== pkg.status && !(status === 'delivered' && actualDelivery && Date.now() - actualDelivery.getTime() > 86_400_000);
  return {
    changes: { status, actualDelivery, currentLocation: data.currentLocation, estimatedDelivery: data.estimatedDelivery },
    notify,
  };
}

export function detectCarrierFromTrackingNumber(trackingNumber: string): Carrier {
  const cleaned = trackingNumber.replace(/\s/g, '').toUpperCase();

  // USPS patterns - check before FedEx since some overlap with digit-only patterns
  // USPS tracking numbers: 20-24 digits starting with 91–95
  // Also includes Express Mail (starts with E), Priority Mail (starts with 9), etc.
  if (/^(9[1-5]|82|70)\d{18,22}$/.test(cleaned)) {
    return 'usps';
  }
  // USPS 13-character format (2 letters + 9 digits + US)
  if (/^[A-Z]{2}\d{9}US$/.test(cleaned)) {
    return 'usps';
  }

  if (/^\d{12,22}$/.test(cleaned)) {
    return 'fedex';
  }

  if (/^1Z[A-Z0-9]{16}$/.test(cleaned)) {
    return 'ups';
  }

  if (/^TBA\d{12,}$/.test(cleaned)) {
    return 'amazon';
  }

  return 'other';
}

type DirectCarrier = 'ups' | 'fedex' | 'usps';
export type CarrierFailure = 'unsupported' | 'unconfigured' | 'authentication' | 'access_denied'
  | 'rate_limited' | 'unavailable' | 'not_found' | 'invalid_response';
export type CarrierLookup =
  | { result: TrackingResult; failure: null }
  | { result: null; failure: CarrierFailure };

class LookupError extends Error {
  constructor(readonly failure: CarrierFailure) { super(failure); }
}

const hosts = {
  ups: 'https://onlinetools.ups.com',
  fedex: 'https://apis.fedex.com',
  usps: 'https://apis.usps.com',
};
const form = 'application/x-www-form-urlencoded';
const json = 'application/json';
const tokens = new Map<DirectCarrier, { key: string; value: string; expires: number }>();
const throttledUntil = new Map<DirectCarrier, number>();

export function resetCarrierTokens() {
  tokens.clear();
  throttledUntil.clear();
}

function httpFailure(status: number, oauth = false): CarrierFailure {
  if (status === 401 || (oauth && status === 400)) return 'authentication';
  if (status === 403) return 'access_denied';
  if (status === 429) return 'rate_limited';
  if (status >= 500 || status === 408) return 'unavailable';
  if (status === 404 && !oauth) return 'not_found';
  return 'invalid_response';
}

async function request(carrier: DirectCarrier, path: string, init: RequestInit, oauth = false): Promise<unknown> {
  if ((throttledUntil.get(carrier) ?? 0) > Date.now()) throw new LookupError('rate_limited');
  const response = await fetch(hosts[carrier] + path, {
    ...init, redirect: 'error', signal: boundedRequestSignal(undefined, 10_000),
  });
  if (!response.ok) {
    if (response.status === 429) {
      const retry = response.headers.get('retry-after') ?? '';
      const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
      throttledUntil.set(carrier, Number.isFinite(until) && until > Date.now() ? until : Date.now() + 60_000);
    }
    await response.body?.cancel().catch(() => undefined);
    throw new LookupError(httpFailure(response.status, oauth));
  }
  return response.json();
}

async function accessToken(carrier: DirectCarrier): Promise<string> {
  const prefix = carrier.toUpperCase();
  const id = process.env[prefix + '_CLIENT_ID']?.trim();
  const secret = process.env[prefix + '_CLIENT_SECRET']?.trim();
  if (!id || !secret) throw new LookupError('unconfigured');
  const key = createHash('sha256').update(JSON.stringify([id, secret])).digest('hex');
  const cached = tokens.get(carrier);
  if (cached && cached.key === key && cached.expires > Date.now() + 60_000) return cached.value;

  const params = { grant_type: 'client_credentials', client_id: id, client_secret: secret };
  let raw: unknown;
  switch (carrier) {
    case 'usps':
      // Use the scope granted to the application. Hard-coding the old scope may reject v3r2.
      raw = await request(carrier, '/oauth2/v3/token', {
        method: 'POST', headers: { 'Content-Type': json }, body: JSON.stringify(params),
      }, true);
      break;
    case 'fedex':
      // FedEx child keys are issued separately. A billing account number isn't a child key.
      raw = await request(carrier, '/oauth/token', {
        method: 'POST', headers: { 'Content-Type': form }, body: new URLSearchParams(params).toString(),
      }, true);
      break;
    case 'ups':
      raw = await request(carrier, '/security/v1/oauth/token', {
        method: 'POST', headers: {
          'Content-Type': form, Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'),
        }, body: 'grant_type=client_credentials',
      }, true);
      break;
  }
  const token = z.object({ access_token: z.string().trim().min(1), expires_in: z.coerce.number().positive().optional() }).parse(raw);
  if (token.expires_in) tokens.set(carrier, { key, value: token.access_token, expires: Date.now() + token.expires_in * 1000 });
  return token.access_token;
}

// Used only by the explicit admin check when there is no inbound parcel to verify.
export async function verifyCarrierAccess(carrier: DirectCarrier) {
  try {
    await accessToken(carrier);
    return {ok:true,detail:'Sign-in succeeded. No recent parcel available to verify tracking access.'};
  } catch (error) {
    const reason = error instanceof LookupError ? error.failure.replaceAll('_',' ') : 'unavailable';
    return {ok:false,detail:'Carrier sign-in failed (' + reason + ').'};
  }
}

function query(carrier: DirectCarrier, number: string, token: string) {
  const headers = { Authorization: 'Bearer ' + token, Accept: json, 'Content-Type': json };
  switch (carrier) {
    case 'usps':
      // USPS Tracking 3.2 takes an array even when looking up a single package.
      return request(carrier, '/tracking/v3r2/tracking', {
        method: 'POST', headers, body: JSON.stringify([{ trackingNumber: number }]),
      });
    case 'ups':
      return request(carrier, '/api/track/v1/details/' + encodeURIComponent(number), {
        method: 'GET', headers: { ...headers, transId: randomUUID().replaceAll('-', ''), transactionSrc: 'ProTrack' },
      });
    case 'fedex':
      return request(carrier, '/track/v1/trackingnumbers', {
        method: 'POST', headers: { ...headers, 'X-locale': 'en_US' },
        body: JSON.stringify({ includeDetailedScans: true, trackingInfo: [{ trackingNumberInfo: { trackingNumber: number } }] }),
      });
  }
}

const field = z.string().nullish();
function date(value?: string | null): Date | undefined {
  if (!value) return;
  // Keep an ETA given as a calendar day on the same day when displayed in Eastern time.
  const d = new Date(/^\d{4}-\d\d-\d\d$/.test(value) ? value + 'T12:00:00Z' : value);
  return Number.isFinite(d.getTime()) ? d : undefined;
}

function location(city?: string | null, state?: string | null, country?: string | null) {
  return [city, state].filter(Boolean).join(', ') || country || undefined;
}

// Never use the first sibling of a multi-piece shipment or guess between reused IDs.
function match<T extends { trackingNumber?: string | null }>(records: T[], number: string): T {
  if (!records.length) throw new LookupError('not_found');
  const matching = records.filter(item => item.trackingNumber?.trim().toUpperCase() === number);
  if (matching.length === 1) return matching[0];
  if (records.length === 1 && records[0].trackingNumber == null) return records[0];
  throw new LookupError('invalid_response');
}

function result(status: PackageStatus | undefined, events: TrackingEventData[], estimatedDelivery?: Date): TrackingResult {
  // A missing current status must not reset an existing shipment to "pending".
  if (!status) throw new LookupError('invalid_response');
  events.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
  return { status, events, currentLocation: events[0]?.location, estimatedDelivery };
}

// "Not delivered", "will be delivered" and handoffs to the post office are not final scans.
const problem = /\b(?:not (?:yet |be )?delivered|unable to deliver|failed|delivery attempt\w*|undeliverable|exception|return(?:ed|ing)? to sender|delivered to (?:the )?sender|alert|delayed|delay|cancel(?:ed|led))\b/i;
const handoff = /\bdelivered to (?:the )?(?:post office|usps|local carrier)\b/i;
const delivery = /^delivered\b(?!\s+by\b)/i;

function postalStatus(value?: string | null): PackageStatus | undefined {
  const text = value?.trim().replace(/[-_]/g, ' ') ?? '';
  if (problem.test(text)) return 'exception';
  if (handoff.test(text)) return 'in_transit';
  if (delivery.test(text)) return 'delivered';
  if (/out for delivery/i.test(text)) return 'out_for_delivery';
  if (/pre shipment|label created|awaiting item|pending/i.test(text)) return 'pending';
  if (/in transit|accepted|processed|arrived|departed|moving through|in possession|picked up|available for pickup|preparing for delivery|forwarded/i.test(text)) return 'in_transit';
}

const postalItem = z.object({
  trackingNumber: field, statusCategory: field, status: field,
  error: z.object({ code: z.union([z.string(), z.number()]).optional() }).nullish(),
  deliveryDateExpectation: z.object({ expectedDeliveryDate: field, predictedDeliveryDate: field, guaranteedDeliveryDate: field }).nullish(),
  trackingEvents: z.array(z.object({
    eventType: field, eventCity: field, eventState: field, eventTimestamp: field, GMTTimestamp: field,
  })).nullish(),
});

function parseUSPS(raw: unknown, number: string) {
  const item = match(z.array(postalItem).parse(raw), number);
  // HTTP 207 can carry a failure for this item even though response.ok is true.
  if (item.error) throw new LookupError(httpFailure(Number(item.error.code)));
  if (!item.trackingNumber) throw new LookupError('invalid_response');
  const events: TrackingEventData[] = [];
  for (const scan of item.trackingEvents ?? []) {
    const timestamp = date(scan.GMTTimestamp) ?? date(scan.eventTimestamp);
    if (!timestamp || !scan.eventType) continue;
    events.push({ timestamp, status: postalStatus(scan.eventType) ?? 'unknown',
      description: scan.eventType, location: location(scan.eventCity, scan.eventState) });
  }
  const category = postalStatus(item.statusCategory);
  const detail = postalStatus(item.status);
  const status = detail === 'exception' || category === 'exception' ? 'exception' :
    handoff.test(item.status ?? '') ? 'in_transit' : category ?? detail;
  const eta = item.deliveryDateExpectation;
  return result(status, events, date(eta?.expectedDeliveryDate) ?? date(eta?.predictedDeliveryDate) ?? date(eta?.guaranteedDeliveryDate));
}

function upsStatus(code?: string, description = ''): PackageStatus | undefined {
  if (code === 'X' || code === 'E' || problem.test(description)) return 'exception';
  if (handoff.test(description)) return 'in_transit';
  if (code === 'D' || code === 'KB' || delivery.test(description)) return 'delivered';
  if (code === 'O' || /out for delivery/i.test(description)) return 'out_for_delivery';
  if (code === 'M' || code === 'MV' || /label created|order processed|shipper created/i.test(description)) return 'pending';
  if (code === 'I' || code === 'P' || /in transit|departed|arrived|processing|on the way|pickup scan/i.test(description)) return 'in_transit';
}

const upsState = z.object({ type: field, code: field, statusCode: field, description: field, simplifiedTextDescription: field });
function fromUPS(state?: z.infer<typeof upsState> | null) {
  if (!state) return;
  const description = state.description ?? state.simplifiedTextDescription ?? '';
  return upsStatus(state.type ?? state.code ?? state.statusCode ?? undefined, description.trim());
}

const upsParcel = z.object({
  trackingNumber: field, currentStatus: upsState.nullish(), deliveryDate: z.array(z.object({ date: field })).nullish(),
  activity: z.array(z.object({
    status: upsState.nullish(), date: field, time: field, gmtDate: field, gmtTime: field, gmtOffset: field,
    location: z.object({ address: z.object({ city: field, stateProvince: field, countryCode: field }).nullish() }).nullish(),
  })).nullish(),
});
const upsResponse = z.object({ trackResponse: z.object({ shipment: z.array(z.object({ package: z.array(upsParcel) })) }) });

function upsDate(day?: string | null, time?: string | null, offset?: string | null) {
  if (!day || !/^\d{8}$/.test(day)) return;
  const isoDay = day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6);
  if (!time) return date(isoDay);
  const t = time.padStart(6, '0');
  return date(isoDay + 'T' + t.slice(0, 2) + ':' + t.slice(2, 4) + ':' + t.slice(4) + (offset || 'Z'));
}

function parseUPS(raw: unknown, number: string) {
  const shipments = upsResponse.parse(raw).trackResponse.shipment;
  const parcel = match(shipments.flatMap(s => s.package), number);
  const events: TrackingEventData[] = [];
  for (const scan of parcel.activity ?? []) {
    const timestamp = (scan.gmtTime && upsDate(scan.gmtDate, scan.gmtTime, 'Z')) || upsDate(scan.date, scan.time, scan.gmtOffset);
    if (!timestamp || !scan.status) continue;
    const address = scan.location?.address;
    events.push({ timestamp, status: fromUPS(scan.status) ?? 'unknown',
      description: scan.status.description || scan.status.simplifiedTextDescription || 'Status update',
      location: location(address?.city, address?.stateProvince, address?.countryCode) });
  }
  const status = fromUPS(parcel.currentStatus) ?? fromUPS(parcel.activity?.[0]?.status);
  return result(status, events, upsDate(parcel.deliveryDate?.[0]?.date));
}

function fedExStatus(code?: string, description = ''): PackageStatus | undefined {
  if (['DE', 'CA', 'SE', 'RS'].includes(code ?? '') || problem.test(description)) return 'exception';
  if (handoff.test(description)) return 'in_transit';
  if (code === 'DL' || delivery.test(description)) return 'delivered';
  if (code === 'OD' || /out for delivery|on fedex vehicle/i.test(description)) return 'out_for_delivery';
  if (['PL', 'OL', 'LB'].includes(code ?? '') || /label|shipment information sent|created|initiated|information received/i.test(description)) return 'pending';
  if (['IT', 'AR', 'DP', 'PU', 'AF', 'FD', 'LO', 'AT'].includes(code ?? '') ||
    /in transit|arrived|departed|picked up|at fedex|at local|origin scan|destination scan/i.test(description)) return 'in_transit';
  if (code === 'OC') return /scan|facility/i.test(description) ? 'in_transit' : 'pending';
}

const fedExParcel = z.object({
  trackingNumber: field, trackingNumberInfo: z.object({ trackingNumber: field }).nullish(),
  error: z.object({ code: field }).nullish(),
  latestStatusDetail: z.object({ code: field, derivedCode: field, description: field, statusByLocale: field }).nullish(),
  dateAndTimes: z.array(z.object({ type: field, dateTime: field })).nullish(),
  scanEvents: z.array(z.object({
    date: field, eventType: field, eventDescription: field,
    scanLocation: z.object({ city: field, stateOrProvinceCode: field, countryCode: field }).nullish(),
  })).nullish(),
});
const fedExResponse = z.object({ output: z.object({ completeTrackResults: z.array(z.object({
  trackingNumber: field, trackResults: z.array(fedExParcel),
})) }) });

function parseFedEx(raw: unknown, number: string) {
  const groups = fedExResponse.parse(raw).output.completeTrackResults;
  const parcel = match(groups.flatMap(group => group.trackResults.map(input => ({
    ...input, trackingNumber: input.trackingNumberInfo?.trackingNumber ?? input.trackingNumber ?? group.trackingNumber,
  }))), number);
  if (parcel.error) throw new LookupError(/notfound|not_found/i.test(parcel.error.code ?? '') ? 'not_found' : 'invalid_response');
  const events: TrackingEventData[] = [];
  for (const scan of parcel.scanEvents ?? []) {
    const timestamp = date(scan.date);
    if (!timestamp) continue;
    const address = scan.scanLocation;
    events.push({ timestamp, status: fedExStatus(scan.eventType ?? undefined, scan.eventDescription ?? '') ?? 'unknown',
      description: scan.eventDescription || 'Status update',
      location: location(address?.city, address?.stateOrProvinceCode, address?.countryCode) });
  }
  const latest = parcel.latestStatusDetail;
  const status = fedExStatus(latest?.derivedCode || latest?.code || undefined, latest?.description || latest?.statusByLocale || '');
  return result(status, events, date(parcel.dateAndTimes?.find(d => d.type === 'ESTIMATED_DELIVERY')?.dateTime));
}

const parsers = { usps: parseUSPS, ups: parseUPS, fedex: parseFedEx };

/** Distinguish an unsuccessful lookup from carrier evidence. Never expose provider logs or response bodies. */
export async function lookupCarrier(trackingNumber: string, carrier: Carrier): Promise<CarrierLookup> {
  if (carrier !== 'ups' && carrier !== 'fedex' && carrier !== 'usps') return { result: null, failure: 'unsupported' };
  const number = trackingNumber.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z0-9]{4,34}$/.test(number)) return { result: null, failure: 'invalid_response' };
  try {
    let token = await accessToken(carrier);
    let raw: unknown;
    try {
      raw = await query(carrier, number, token);
    } catch (error) {
      // Invalidate an expired token once; never loop on bad credentials or replay a 403/429.
      if (!(error instanceof LookupError && error.failure === 'authentication')) throw error;
      if (tokens.get(carrier)?.value === token) tokens.delete(carrier);
      token = await accessToken(carrier);
      raw = await query(carrier, number, token);
    }
    return { result: parsers[carrier](raw, number), failure: null };
  } catch (error) {
    const failure = error instanceof LookupError ? error.failure :
      error instanceof z.ZodError || error instanceof SyntaxError ? 'invalid_response' : 'unavailable';
    return { result: null, failure };
  }
}

export async function fetchTrackingData(
  trackingNumber: string, carrier: Carrier, _amazonTrackingUrl?: string,
): Promise<TrackingResult | null> {
  return (await lookupCarrier(trackingNumber, carrier)).result;
}

export async function validateTrackingNumber(
  trackingNumber: string,
): Promise<{ carrier: Carrier; trackingResult: TrackingResult } | null> {
  const carrier = detectCarrierFromTrackingNumber(trackingNumber);
  if (carrier === 'other' || carrier === 'amazon') return null;
  const trackingResult = await fetchTrackingData(trackingNumber, carrier);
  return trackingResult ? { carrier, trackingResult } : null;
}

export const trackingTestHelpers = {
  mapUPSStatusToPackageStatus: upsStatus,
  mapFedExStatusToPackageStatus: fedExStatus,
};
