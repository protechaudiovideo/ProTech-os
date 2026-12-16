import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  carrierUpdate, detectCarrierFromTrackingNumber, fetchTrackingData, lookupCarrier, resetCarrierTokens, validateTrackingNumber,
} from '../../../server/protrack/tracking';

const ups = '1Z999AA10123456784';
const usps = '9500111899223197428490';
const fedex = '123456789012';
const token = () => Response.json({ access_token: 'abc', expires_in: '3600' });
const mock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  resetCarrierTokens();
  mock.mockReset();
  vi.stubGlobal('fetch', mock);
  for (const carrier of ['UPS', 'USPS', 'FEDEX']) {
    vi.stubEnv(carrier + '_CLIENT_ID', 'client');
    vi.stubEnv(carrier + '_CLIENT_SECRET', 'secret');
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('USPS Tracking v3r2', () => {
  it('posts the tracking ID only, reads the ETA and uses the most recent scan location and GMT time', async () => {
    expect(detectCarrierFromTrackingNumber(usps)).toBe('usps');
    mock.mockResolvedValueOnce(token()).mockResolvedValueOnce(Response.json([{
      trackingNumber: usps, statusCategory: 'In Transit', destinationCity: 'MIAMI', destinationState: 'FL',
      deliveryDateExpectation: { expectedDeliveryDate: '2026-12-18' },
      trackingEvents: [
        { eventType: 'Accepted', eventTimestamp: '2026-12-15T09:16:00Z', eventCity: 'NEW YORK', eventState: 'NY' },
        { eventType: 'Arrived at USPS Facility', eventTimestamp: '2026-12-16T04:16:00', GMTTimestamp: '2026-12-16T09:16:00Z', eventCity: 'ATLANTA', eventState: 'GA' },
        { eventType: 'Accepted', eventTimestamp: 'bad date' },
      ],
    }]));
    const answer = await validateTrackingNumber(usps);
    expect(answer?.carrier).toBe('usps');
    expect(answer?.trackingResult).toMatchObject({
      estimatedDelivery: new Date('2026-12-18T12:00:00Z'), status: 'in_transit', currentLocation: 'ATLANTA, GA',
    });
    expect(answer?.trackingResult.events).toHaveLength(2);
    expect(answer?.trackingResult.events[0].timestamp.toISOString()).toBe('2026-12-16T09:16:00.000Z');
    expect(mock.mock.calls[0][0]).toBe('https://apis.usps.com/oauth2/v3/token');
    expect(mock.mock.calls[1]).toMatchObject(['https://apis.usps.com/tracking/v3r2/tracking', {
      method: 'POST', headers: { Authorization: 'Bearer abc', 'Content-Type': 'application/json' },
      body: JSON.stringify([{ trackingNumber: usps }]), redirect: 'error',
    }]);
  });

  it('rejects multi-status item errors, duplicate IDs, wrong numbers and unknown status', async () => {
    const row = { trackingNumber: usps, statusCategory: 'Delivered' };
    mock.mockResolvedValueOnce(token())
      .mockResolvedValueOnce(Response.json([{ trackingNumber: usps, error: { code: '403' } }], { status: 207 }))
      .mockResolvedValueOnce(Response.json([row, row]))
      .mockResolvedValueOnce(Response.json([{ ...row, trackingNumber: '12345678' }]))
      .mockResolvedValueOnce(Response.json([{ trackingNumber: usps, status: 'Will be delivered tomorrow' }]));
    expect((await lookupCarrier(usps, 'usps')).failure).toBe('access_denied');
    for (let i = 0; i < 3; i++) expect((await lookupCarrier(usps, 'usps')).failure).toBe('invalid_response');
    expect(mock).toHaveBeenCalledTimes(5);
  });

  it('separates a failed attempt from a confirmed delivery, including when category conflicts', async () => {
    mock.mockResolvedValueOnce(token())
      .mockResolvedValueOnce(Response.json([{ trackingNumber: usps, statusCategory: 'Delivered', status: 'Not Delivered' }]))
      .mockResolvedValueOnce(Response.json([{ trackingNumber: usps, statusCategory: 'Delivered', status: 'Delivered, In/At Mailbox' }]));
    expect((await fetchTrackingData(usps, 'usps'))?.status).toBe('exception');
    expect((await fetchTrackingData(usps, 'usps'))?.status).toBe('delivered');
  });
});

describe('Direct parcel lookup', () => {
  it('preserves later statuses and timestamps without alerting staff about historical deliveries', () => {
    const deliveredAt = new Date('2024-01-01T00:00:00Z');
    const shipment = { status: 'out_for_delivery' as const, actualDelivery: null };
    expect(carrierUpdate(shipment, { status: 'in_transit', events: [] })).toMatchObject({
      changes: { status: shipment.status }, notify: false,
    });
    const event = { status: 'delivered' as const, timestamp: deliveredAt, description: 'Delivered' };
    const update = carrierUpdate(shipment, { status: 'delivered', events: [event] });
    expect(update).toMatchObject({ changes: { status: 'delivered', actualDelivery: deliveredAt }, notify: false });
    expect(carrierUpdate(update.changes, { status: 'out_for_delivery', events: [] })).toMatchObject({
      changes: { status: 'delivered', actualDelivery: deliveredAt }, notify: false,
    });
  });

  it('does not turn a post-office handoff into a delivered alert', async () => {
    mock.mockResolvedValueOnce(token()).mockResolvedValueOnce(Response.json({ trackResponse: { shipment: [{ package: [{
      trackingNumber: ups, currentStatus: { type: 'D', description: 'Delivered to the post office for final delivery' },
    }] }] } }));
    expect((await fetchTrackingData(ups, 'ups'))?.status).toBe('in_transit');
  });

  it('uses UPS current status for the requested parcel even when a different box arrived', async () => {
    mock.mockResolvedValueOnce(token()).mockResolvedValueOnce(Response.json({ trackResponse: { shipment: [{ package: [
      { trackingNumber: '1Z999AA10123456785', currentStatus: { type: 'D' } },
      { trackingNumber: ups, currentStatus: { type: 'X', description: 'Delivery attempt. Package could not be delivered.' },
        activity: [{ status: { type: 'I', description: 'Departed' }, gmtDate: '20261216', gmtTime: '74700' }] },
    ] }] } }));
    const result = await fetchTrackingData(ups, 'ups');
    expect(result?.status).toBe('exception');
    expect(result?.events[0].timestamp.toISOString()).toBe('2026-12-16T07:47:00.000Z');
  });

  it('uses FedEx project credentials only and rejects a 200 response with a package error', async () => {
    vi.stubEnv('FEDEX_ACCOUNT_NUMBER', 'billing');
    const body = (item: object) => Response.json({ output: { completeTrackResults: [{ trackingNumber: fedex, trackResults: [item] }] } });
    mock.mockResolvedValueOnce(token())
      .mockResolvedValueOnce(body({ error: { code: 'TRACKING.TRACKINGNUMBER.NOTFOUND' } }))
      .mockResolvedValueOnce(body({ latestStatusDetail: { derivedCode: 'DL' } }))
      .mockResolvedValueOnce(body({ latestStatusDetail: { code: 'DE', description: 'Package not delivered' } }));
    expect(await validateTrackingNumber(fedex)).toBeNull();
    expect(mock.mock.calls[0][1].body).toBe('grant_type=client_credentials&client_id=client&client_secret=secret');
    expect((await lookupCarrier(fedex, 'fedex')).result).toMatchObject({ status: 'delivered', events: [] });
    expect((await fetchTrackingData(fedex, 'fedex'))?.status).toBe('exception');
  });

  it('handles token expiration once and stops after a repeated 401', async () => {
    mock.mockResolvedValueOnce(token()).mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(Response.json({ access_token: 'fresh', expires_in: 3600 }))
      .mockResolvedValueOnce(new Response('', { status: 401 }));
    expect(await lookupCarrier(ups, 'ups')).toEqual({ result: null, failure: 'authentication' });
    expect(mock).toHaveBeenCalledTimes(4);
    expect(mock.mock.calls[3][1].headers).toMatchObject({ Authorization: 'Bearer fresh' });
  });

  it('respects carrier-specific retry deadlines and does not log sensitive response data', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mock.mockResolvedValueOnce(token())
      .mockResolvedValueOnce(new Response('private shipment details', { status: 429, headers: { 'Retry-After': '30' } }))
      .mockResolvedValueOnce(new Response('private token details', { status: 403 }));
    expect((await lookupCarrier(ups, 'ups')).failure).toBe('rate_limited');
    expect((await lookupCarrier(ups, 'ups')).failure).toBe('rate_limited');
    expect((await lookupCarrier(fedex, 'fedex')).failure).toBe('access_denied');
    expect(mock).toHaveBeenCalledTimes(3);
    expect(log).not.toHaveBeenCalled();
  });

  it('returns no tracking evidence on missing credentials, unrecognized carriers or malformed responses', async () => {
    vi.stubEnv('UPS_CLIENT_SECRET', ' ');
    expect((await lookupCarrier(ups, 'ups')).failure).toBe('unconfigured');
    expect((await lookupCarrier('TBA123456789012', 'amazon')).failure).toBe('unsupported');
    expect(await validateTrackingNumber('123-4567890-1234567')).toBeNull();
    expect(mock).not.toHaveBeenCalled();
    mock.mockResolvedValueOnce(token()).mockResolvedValueOnce(new Response('not JSON'))
      .mockResolvedValueOnce(Response.json({})).mockRejectedValueOnce(new Error('network down'));
    expect((await lookupCarrier(fedex, 'fedex')).failure).toBe('invalid_response');
    expect(await fetchTrackingData(fedex, 'fedex')).toBeNull();
    expect((await lookupCarrier(fedex, 'fedex')).failure).toBe('unavailable');
  });
});
