// ProTrack carrier tracking (FedEx, UPS, USPS): read-only lookups. Ported from the app's server/tracking.ts.
// ProTech OS changes: keys are read at call time; the never-called helpers (simulated data, Amazon page scraping,
// tracking-URL and "is configured" helpers) are not carried over (audit A-TRK-12); logs carry no carrier responses
// or addresses (audit A-TRK-13, see ./log.ts).
import type { Carrier, PackageStatus } from "@shared/schema/protrack";
import { privateConsole as console } from "./log";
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



export function detectCarrierFromTrackingNumber(trackingNumber: string): Carrier {
  const cleaned = trackingNumber.replace(/\s/g, '').toUpperCase();
  
  // USPS patterns - check before FedEx since some overlap with digit-only patterns
  // USPS tracking numbers: 20-22 digits starting with 94, 93, 92, or 91
  // Also includes Express Mail (starts with E), Priority Mail (starts with 9), etc.
  if (/^(94|93|92|91|82|70)\d{18,22}$/.test(cleaned)) {
    return 'usps';
  }
  // USPS 13-character format (2 letters + 9 digits + US)
  if (/^[A-Z]{2}\d{9}US$/.test(cleaned)) {
    return 'usps';
  }
  
  if (/^\d{12,22}$/.test(cleaned) || /^\d{15}$/.test(cleaned)) {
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

// Carrier keys are read when used (the app's variable names), so a key added in Vercel applies at once and
// tests can switch them on and off. No key → no call (TRK-057).
const env = {
  get UPS_CLIENT_ID() { return process.env.UPS_CLIENT_ID; },
  get UPS_CLIENT_SECRET() { return process.env.UPS_CLIENT_SECRET; },
  get FEDEX_CLIENT_ID() { return process.env.FEDEX_CLIENT_ID; },
  get FEDEX_CLIENT_SECRET() { return process.env.FEDEX_CLIENT_SECRET; },
  get FEDEX_ACCOUNT_NUMBER() { return process.env.FEDEX_ACCOUNT_NUMBER; },
  get USPS_CLIENT_ID() { return process.env.USPS_CLIENT_ID; },
  get USPS_CLIENT_SECRET() { return process.env.USPS_CLIENT_SECRET; },
};

/** Test hook: forget cached carrier tokens. */
export function resetCarrierTokens() {
  upsAccessToken = null; upsTokenExpiry = 0;
  fedexAccessToken = null; fedexTokenExpiry = 0;
  uspsAccessToken = null; uspsTokenExpiry = 0;
}

// UPS API Configuration
const UPS_BASE_URL = 'https://onlinetools.ups.com';

let upsAccessToken: string | null = null;
let upsTokenExpiry: number = 0;

// FedEx API Configuration
const FEDEX_BASE_URL = 'https://apis.fedex.com';

let fedexAccessToken: string | null = null;
let fedexTokenExpiry: number = 0;

// USPS API Configuration
const USPS_BASE_URL = 'https://apis.usps.com';

let uspsAccessToken: string | null = null;
let uspsTokenExpiry: number = 0;

async function getUSPSAccessToken(): Promise<string | null> {
  if (!env.USPS_CLIENT_ID || !env.USPS_CLIENT_SECRET) {
    console.log('[tracking] USPS credentials not configured - env.USPS_CLIENT_ID:', !!env.USPS_CLIENT_ID, 'env.USPS_CLIENT_SECRET:', !!env.USPS_CLIENT_SECRET);
    return null;
  }

  console.log('[tracking] USPS credentials found, attempting OAuth...');

  // Return cached token if still valid
  if (uspsAccessToken && Date.now() < uspsTokenExpiry - 60000) {
    console.log('[tracking] Using cached USPS token');
    return uspsAccessToken;
  }

  try {
    // Clear cached token to force new request
    uspsAccessToken = null;
    uspsTokenExpiry = 0;
    
    console.log('[tracking] Requesting new USPS access token...');
    
    // USPS OAuth v3 requires JSON body with credentials and scope included
    const response = await fetch(`${USPS_BASE_URL}/oauth2/v3/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: env.USPS_CLIENT_ID,
        client_secret: env.USPS_CLIENT_SECRET,
        scope: 'tracking',
      }),
      signal: boundedRequestSignal(),
    });

    if (!response.ok) {
      console.error('[tracking] USPS OAuth error:', response.status, await response.text());
      return null;
    }

    const data = await response.json();
    uspsAccessToken = data.access_token;
    uspsTokenExpiry = Date.now() + (data.expires_in * 1000);
    
    console.log('[tracking] USPS access token obtained successfully');
    return uspsAccessToken;
  } catch (error) {
    console.error('[tracking] Error getting USPS access token:', error);
    return null;
  }
}

async function fetchUSPSTrackingData(trackingNumber: string): Promise<TrackingResult | null> {
  console.log(`[tracking] fetchUSPSTrackingData called for: ${trackingNumber}`);
  const token = await getUSPSAccessToken();
  if (!token) {
    console.log('[tracking] No USPS token available, returning null');
    return null;
  }

  try {
    console.log(`[tracking] Fetching USPS tracking for: ${trackingNumber}`);
    const response = await fetch(`${USPS_BASE_URL}/tracking/v3/tracking/${trackingNumber}?expand=DETAIL`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/json',
      },
      signal: boundedRequestSignal(),
    });

    if (!response.ok) {
      console.error('[tracking] USPS tracking error:', response.status, await response.text());
      return null;
    }

    const data = await response.json();
    console.log('[tracking] USPS response:', JSON.stringify(data, null, 2));
    
    // Parse USPS response
    const trackingInfo = data.trackingNumber ? data : data.trackingInfo?.[0];
    if (!trackingInfo) {
      console.log('[tracking] No USPS tracking info found');
      return null;
    }

    // Map USPS status to our status
    const statusCategory = (trackingInfo.statusCategory || trackingInfo.status || '').toLowerCase();
    let status: PackageStatus = 'pending';
    
    if (statusCategory.includes('delivered')) {
      status = 'delivered';
    } else if (statusCategory.includes('out for delivery') || statusCategory.includes('out-for-delivery')) {
      status = 'out_for_delivery';
    } else if (statusCategory.includes('in transit') || statusCategory.includes('in-transit') || 
               statusCategory.includes('accepted') || statusCategory.includes('processed') ||
               statusCategory.includes('arrived') || statusCategory.includes('departed')) {
      status = 'in_transit';
    } else if (statusCategory.includes('exception') || statusCategory.includes('alert') ||
               statusCategory.includes('undeliverable') || statusCategory.includes('returned')) {
      status = 'exception';
    }

    // Get current location
    const currentLocation = trackingInfo.destinationCity && trackingInfo.destinationState
      ? `${trackingInfo.destinationCity}, ${trackingInfo.destinationState}`
      : undefined;

    // Parse estimated delivery
    let estimatedDelivery: Date | undefined;
    if (trackingInfo.expectedDeliveryDate || trackingInfo.predictedDeliveryDate) {
      const deliveryDate = trackingInfo.expectedDeliveryDate || trackingInfo.predictedDeliveryDate;
      estimatedDelivery = new Date(deliveryDate);
    }

    // Parse tracking events
    const events: TrackingEventData[] = [];
    const scanEvents = trackingInfo.trackingEvents || trackingInfo.scanEvents || [];
    
    for (const event of scanEvents) {
      const eventType = (event.eventType || event.event || '').toLowerCase();
      let eventStatus: PackageStatus = 'in_transit';
      
      if (eventType.includes('delivered')) {
        eventStatus = 'delivered';
      } else if (eventType.includes('out for delivery')) {
        eventStatus = 'out_for_delivery';
      } else if (eventType.includes('exception') || eventType.includes('alert')) {
        eventStatus = 'exception';
      }

      const location = event.eventCity && event.eventState
        ? `${event.eventCity}, ${event.eventState}`
        : event.facilityCity && event.facilityState
        ? `${event.facilityCity}, ${event.facilityState}`
        : undefined;

      events.push({
        status: eventStatus,
        description: event.eventType || event.event || 'Package scanned',
        location,
        timestamp: new Date(event.eventTimestamp || event.eventDate || Date.now()),
      });
    }

    console.log(`[tracking] USPS result: status=${status}, location=${currentLocation}`);
    
    return {
      status,
      currentLocation,
      estimatedDelivery,
      events,
    };
  } catch (error) {
    console.error('[tracking] Error fetching USPS tracking:', error);
    return null;
  }
}

async function getUPSAccessToken(): Promise<string | null> {
  if (!env.UPS_CLIENT_ID || !env.UPS_CLIENT_SECRET) {
    console.log('[tracking] UPS credentials not configured');
    return null;
  }

  // Return cached token if still valid
  if (upsAccessToken && Date.now() < upsTokenExpiry - 60000) {
    return upsAccessToken;
  }

  try {
    const credentials = Buffer.from(`${env.UPS_CLIENT_ID}:${env.UPS_CLIENT_SECRET}`).toString('base64');
    
    const response = await fetch(`${UPS_BASE_URL}/security/v1/oauth/token`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${credentials}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
      signal: boundedRequestSignal(),
    });

    if (!response.ok) {
      console.error('[tracking] UPS OAuth error:', response.status, await response.text());
      return null;
    }

    const data = await response.json();
    upsAccessToken = data.access_token;
    upsTokenExpiry = Date.now() + (data.expires_in * 1000);
    
    console.log('[tracking] UPS access token obtained successfully');
    return upsAccessToken;
  } catch (error) {
    console.error('[tracking] Error getting UPS access token:', error);
    return null;
  }
}

interface UPSActivity {
  status?: {
    type?: string;
    description?: string;
    code?: string;
    statusCode?: string;
  };
  location?: {
    address?: {
      city?: string;
      stateProvince?: string;
      countryCode?: string;
      postalCode?: string;
    };
  };
  date?: string;
  time?: string;
}

interface UPSPackage {
  trackingNumber?: string;
  deliveryDate?: Array<{ date?: string }>;
  currentStatus?: {
    description?: string;
    code?: string;
  };
  activity?: UPSActivity[];
}

interface UPSTrackResponse {
  trackResponse?: {
    shipment?: Array<{
      package?: UPSPackage[];
    }>;
  };
}

function mapUPSStatusToPackageStatus(statusCode?: string, description?: string): PackageStatus {
  if (!statusCode && !description) return 'pending';
  
  const code = (statusCode || '').toUpperCase();
  const desc = (description || '').toLowerCase();
  
  // Delivered statuses
  if (code === 'D' || code === 'KB' || desc.includes('delivered')) {
    return 'delivered';
  }
  
  // Out for delivery
  if (code === 'O' || desc.includes('out for delivery')) {
    return 'out_for_delivery';
  }
  
  // In transit statuses
  if (code === 'I' || code === 'P' || code === 'X' || 
      desc.includes('in transit') || desc.includes('departed') || 
      desc.includes('arrived') || desc.includes('processing')) {
    return 'in_transit';
  }
  
  // Exception statuses
  if (code === 'E' || code === 'X' || desc.includes('exception') || 
      desc.includes('delay') || desc.includes('failed')) {
    return 'exception';
  }
  
  // Manifest/pending
  if (code === 'M' || code === 'MV' || desc.includes('label created') || 
      desc.includes('order processed') || desc.includes('shipper created')) {
    return 'pending';
  }
  
  return 'in_transit';
}

function formatUPSLocation(location?: UPSActivity['location']): string | undefined {
  if (!location?.address) return undefined;
  
  const addr = location.address;
  const parts: string[] = [];
  
  if (addr.city) parts.push(addr.city);
  if (addr.stateProvince) parts.push(addr.stateProvince);
  if (parts.length === 0 && addr.countryCode) parts.push(addr.countryCode);
  
  return parts.length > 0 ? parts.join(', ') : undefined;
}

// FedEx API Functions
async function getFedExAccessToken(): Promise<string | null> {
  if (!env.FEDEX_CLIENT_ID || !env.FEDEX_CLIENT_SECRET) {
    console.log('[tracking] FedEx credentials not configured');
    return null;
  }

  // Return cached token if still valid
  if (fedexAccessToken && Date.now() < fedexTokenExpiry - 60000) {
    return fedexAccessToken;
  }

  try {
    // Build OAuth parameters - include account number for compatible accounts
    const oauthParams: Record<string, string> = {
      grant_type: 'client_credentials',
      client_id: env.FEDEX_CLIENT_ID,
      client_secret: env.FEDEX_CLIENT_SECRET,
    };
    
    // Add account number (child_key) for compatible/proprietary accounts
    if (env.FEDEX_ACCOUNT_NUMBER) {
      oauthParams.child_key = env.FEDEX_ACCOUNT_NUMBER;
      oauthParams.child_secret = env.FEDEX_CLIENT_SECRET;
      console.log('[tracking] FedEx using account number for OAuth');
    }

    const response = await fetch(`${FEDEX_BASE_URL}/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(oauthParams).toString(),
      signal: boundedRequestSignal(),
    });

    if (!response.ok) {
      console.error('[tracking] FedEx OAuth error:', response.status, await response.text());
      return null;
    }

    const data = await response.json();
    fedexAccessToken = data.access_token;
    fedexTokenExpiry = Date.now() + (data.expires_in * 1000);
    
    console.log('[tracking] FedEx access token obtained successfully');
    return fedexAccessToken;
  } catch (error) {
    console.error('[tracking] Error getting FedEx access token:', error);
    return null;
  }
}

interface FedExScanEvent {
  date?: string;
  eventType?: string;
  eventDescription?: string;
  scanLocation?: {
    city?: string;
    stateOrProvinceCode?: string;
    countryCode?: string;
  };
}

interface FedExTrackResult {
  trackingNumber?: string;
  latestStatusDetail?: {
    code?: string;
    description?: string;
    statusByLocale?: string;
  };
  dateAndTimes?: Array<{
    type?: string;
    dateTime?: string;
  }>;
  scanEvents?: FedExScanEvent[];
}

interface FedExTrackResponse {
  output?: {
    completeTrackResults?: Array<{
      trackResults?: FedExTrackResult[];
    }>;
  };
}

function mapFedExStatusToPackageStatus(code?: string, description?: string): PackageStatus {
  if (!code && !description) return 'pending';
  
  const statusCode = (code || '').toUpperCase();
  const desc = (description || '').toLowerCase();
  
  console.log(`[tracking] Mapping FedEx status - code: "${statusCode}", description: "${desc}"`);
  
  // Delivered
  if (statusCode === 'DL' || desc.includes('delivered')) {
    return 'delivered';
  }
  
  // Out for delivery
  if (statusCode === 'OD' || desc.includes('out for delivery') || desc.includes('on fedex vehicle')) {
    return 'out_for_delivery';
  }
  
  // Pending/label created - CHECK BEFORE in_transit since "OC" can mean label created when no scans exist
  // FedEx uses various descriptions for label created status
  if (statusCode === 'PL' || statusCode === 'OL' || statusCode === 'LB' ||
      desc.includes('label') || 
      desc.includes('shipment information sent') ||
      desc.includes('created') ||
      desc.includes('initiated') ||
      desc.includes('information received') ||
      desc.includes('shipping label has been created') ||
      desc.includes('tendered')) {
    return 'pending';
  }
  
  // In transit - actual movement indicators
  if (statusCode === 'IT' || statusCode === 'AR' || statusCode === 'DP' || 
      statusCode === 'PU' || 
      desc.includes('in transit') || desc.includes('arrived') || 
      desc.includes('departed') || desc.includes('picked up') ||
      desc.includes('at fedex') || desc.includes('at local') ||
      desc.includes('origin scan') || desc.includes('destination scan')) {
    return 'in_transit';
  }
  
  // OC (Origin Confirmation) - could be label or in transit, check description
  if (statusCode === 'OC') {
    // If no movement-related keywords, treat as pending
    if (!desc.includes('picked up') && !desc.includes('scan') && !desc.includes('facility')) {
      return 'pending';
    }
    return 'in_transit';
  }
  
  // Exception
  if (statusCode === 'DE' || statusCode === 'CA' || statusCode === 'SE' ||
      desc.includes('exception') || desc.includes('delay') || desc.includes('failed')) {
    return 'exception';
  }
  
  // Default to pending (safer than in_transit for label-only packages)
  console.log(`[tracking] Unknown FedEx status, defaulting to pending - code: "${statusCode}", desc: "${desc}"`);
  return 'pending';
}

function formatFedExLocation(location?: FedExScanEvent['scanLocation']): string | undefined {
  if (!location) return undefined;
  
  const parts: string[] = [];
  if (location.city) parts.push(location.city);
  if (location.stateOrProvinceCode) parts.push(location.stateOrProvinceCode);
  if (parts.length === 0 && location.countryCode) parts.push(location.countryCode);
  
  return parts.length > 0 ? parts.join(', ') : undefined;
}

async function fetchFedExTrackingData(trackingNumber: string): Promise<TrackingResult | null> {
  const accessToken = await getFedExAccessToken();
  
  if (!accessToken) {
    console.log('[tracking] No FedEx access token, falling back to simulated data');
    return null;
  }

  try {
    const response = await fetch(`${FEDEX_BASE_URL}/track/v1/trackingnumbers`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-locale': 'en_US',
      },
      body: JSON.stringify({
        includeDetailedScans: true,
        trackingInfo: [
          {
            trackingNumberInfo: {
              trackingNumber: trackingNumber.trim(),
            },
          },
        ],
      }),
      signal: boundedRequestSignal(),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[tracking] FedEx Track API error:', response.status, errorText);
      return null;
    }

    const data: FedExTrackResponse = await response.json();
    
    const trackResult = data.output?.completeTrackResults?.[0]?.trackResults?.[0];
    
    if (!trackResult) {
      console.log('[tracking] No FedEx tracking data found for:', trackingNumber);
      return null;
    }

    const scanEvents = trackResult.scanEvents || [];
    
    // Map scan events to tracking events
    const events: TrackingEventData[] = scanEvents.map((event) => {
      let timestamp = new Date();
      if (event.date) {
        timestamp = new Date(event.date);
      }
      
      return {
        status: mapFedExStatusToPackageStatus(event.eventType, event.eventDescription),
        description: event.eventDescription || 'Status update',
        location: formatFedExLocation(event.scanLocation),
        timestamp,
      };
    });

    if (events.length === 0) {
      events.push({
        status: 'pending',
        description: 'Tracking information received',
        timestamp: new Date(),
      });
    }

    // Determine overall status from latest status
    const latestStatus = trackResult.latestStatusDetail;
    const status = mapFedExStatusToPackageStatus(latestStatus?.code, latestStatus?.description);

    const currentLocation = events[0]?.location;
    
    // Get estimated delivery date
    let estimatedDelivery: Date | undefined;
    const deliveryDate = trackResult.dateAndTimes?.find(dt => 
      dt.type === 'ESTIMATED_DELIVERY' || dt.type === 'ACTUAL_DELIVERY'
    );
    if (deliveryDate?.dateTime) {
      estimatedDelivery = new Date(deliveryDate.dateTime);
    }

    return {
      status,
      currentLocation,
      estimatedDelivery,
      events,
    };
  } catch (error) {
    console.error('[tracking] Error fetching from FedEx:', error);
    return null;
  }
}

async function fetchUPSTrackingData(trackingNumber: string): Promise<TrackingResult | null> {
  console.log(`[tracking] Fetching UPS data for: ${trackingNumber}`);
  const accessToken = await getUPSAccessToken();
  
  if (!accessToken) {
    console.log('[tracking] No UPS access token, falling back to simulated data');
    return null;
  }

  try {
    const response = await fetch(
      `${UPS_BASE_URL}/api/track/v1/details/${encodeURIComponent(trackingNumber)}`,
      {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'transId': `track-${Date.now()}`,
          'transactionSrc': 'ProTrack',
        },
        signal: boundedRequestSignal(),
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`[tracking] UPS Track API error for ${trackingNumber}:`, response.status, errorText.substring(0, 200));
      return null;
    }

    const data: UPSTrackResponse = await response.json();
    
    const shipment = data.trackResponse?.shipment?.[0];
    const pkg = shipment?.package?.[0];
    
    if (!pkg) {
      console.log('[tracking] No UPS package data found for:', trackingNumber);
      return null;
    }

    const activities = pkg.activity || [];
    
    // Map activities to tracking events
    const events: TrackingEventData[] = activities.map((activity) => {
      const statusCode = activity.status?.statusCode || activity.status?.code;
      const description = activity.status?.description || 'Status update';
      
      // Parse date and time
      let timestamp = new Date();
      if (activity.date) {
        const dateStr = activity.date;
        const timeStr = activity.time || '000000';
        // Format: YYYYMMDD and HHMMSS
        const year = dateStr.substring(0, 4);
        const month = dateStr.substring(4, 6);
        const day = dateStr.substring(6, 8);
        const hour = timeStr.substring(0, 2);
        const minute = timeStr.substring(2, 4);
        const second = timeStr.substring(4, 6);
        timestamp = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}`);
      }
      
      return {
        status: mapUPSStatusToPackageStatus(statusCode, description),
        description,
        location: formatUPSLocation(activity.location),
        timestamp,
      };
    });

    if (events.length === 0) {
      events.push({
        status: 'pending',
        description: 'Tracking information received',
        timestamp: new Date(),
      });
    }

    // Determine overall status from most recent activity
    const latestActivity = activities[0];
    const status = mapUPSStatusToPackageStatus(
      latestActivity?.status?.statusCode || latestActivity?.status?.code,
      latestActivity?.status?.description
    );

    const currentLocation = events[0]?.location;
    
    // Get estimated delivery date
    let estimatedDelivery: Date | undefined;
    if (pkg.deliveryDate?.[0]?.date) {
      const dateStr = pkg.deliveryDate[0].date;
      const year = dateStr.substring(0, 4);
      const month = dateStr.substring(4, 6);
      const day = dateStr.substring(6, 8);
      estimatedDelivery = new Date(`${year}-${month}-${day}`);
    }

    return {
      status,
      currentLocation,
      estimatedDelivery,
      events,
    };
  } catch (error) {
    console.error('[tracking] Error fetching from UPS:', error);
    return null;
  }
}



export async function fetchTrackingData(
  trackingNumber: string, 
  carrier: Carrier,
  _amazonTrackingUrl?: string
): Promise<TrackingResult | null> {
  // Amazon packages are tracked via email parsing, not API/URL scraping
  // The status is updated when new emails arrive, so we skip real-time tracking here
  if (carrier === 'amazon') {
    console.log(`[tracking] Amazon package ${trackingNumber} - status from email, no live tracking`);
    return null;
  }

  // Try FedEx API for FedEx packages
  if (carrier === 'fedex' && env.FEDEX_CLIENT_ID && env.FEDEX_CLIENT_SECRET) {
    const fedexResult = await fetchFedExTrackingData(trackingNumber);
    if (fedexResult) {
      return fedexResult;
    }
  }

  // Try UPS API for UPS packages
  if (carrier === 'ups' && env.UPS_CLIENT_ID && env.UPS_CLIENT_SECRET) {
    const upsResult = await fetchUPSTrackingData(trackingNumber);
    if (upsResult) {
      return upsResult;
    }
  }

  // Try USPS API for USPS packages
  if (carrier === 'usps') {
    console.log(`[tracking] USPS package detected, credentials configured: ${!!(env.USPS_CLIENT_ID && env.USPS_CLIENT_SECRET)}`);
    if (env.USPS_CLIENT_ID && env.USPS_CLIENT_SECRET) {
      const uspsResult = await fetchUSPSTrackingData(trackingNumber);
      if (uspsResult) {
        return uspsResult;
      }
    }
  }

  // No simulated data - if carrier API fails or returns nothing, package stays pending
  // This prevents fake tracking data from being shown to users
  console.log(`[tracking] No tracking data available for ${carrier} package:`, trackingNumber);
  return null;
}






// Validate a tracking number against carrier APIs
// Returns the carrier if valid, null if not a valid tracking number
export async function validateTrackingNumber(
  trackingNumber: string
): Promise<{ carrier: Carrier; trackingResult: TrackingResult } | null> {
  const cleaned = trackingNumber.replace(/\s/g, '').toUpperCase();
  
  // Check UPS format first (1Z...)
  if (/^1Z[A-Z0-9]{16}$/.test(cleaned)) {
    console.log(`[validation] Checking UPS API for: ${cleaned}`);
    if (env.UPS_CLIENT_ID && env.UPS_CLIENT_SECRET) {
      const result = await fetchUPSTrackingData(cleaned);
      if (result) {
        console.log(`[validation] Valid UPS tracking number: ${cleaned}`);
        return { carrier: 'ups', trackingResult: result };
      }
    }
    console.log(`[validation] Invalid UPS tracking number: ${cleaned}`);
    return null;
  }
  
  // Check FedEx format (12-22 digits)
  if (/^\d{12,22}$/.test(cleaned)) {
    console.log(`[validation] Checking FedEx API for: ${cleaned}`);
    if (env.FEDEX_CLIENT_ID && env.FEDEX_CLIENT_SECRET) {
      const result = await fetchFedExTrackingData(cleaned);
      if (result) {
        console.log(`[validation] Valid FedEx tracking number: ${cleaned}`);
        return { carrier: 'fedex', trackingResult: result };
      }
    }
    console.log(`[validation] Invalid FedEx tracking number: ${cleaned}`);
    return null;
  }
  
  // Try both carriers for unknown formats
  console.log(`[validation] Trying both carriers for: ${cleaned}`);
  
  // Try UPS first
  if (env.UPS_CLIENT_ID && env.UPS_CLIENT_SECRET) {
    const upsResult = await fetchUPSTrackingData(cleaned);
    if (upsResult) {
      console.log(`[validation] Valid UPS tracking number: ${cleaned}`);
      return { carrier: 'ups', trackingResult: upsResult };
    }
  }
  
  // Try FedEx
  if (env.FEDEX_CLIENT_ID && env.FEDEX_CLIENT_SECRET) {
    const fedexResult = await fetchFedExTrackingData(cleaned);
    if (fedexResult) {
      console.log(`[validation] Valid FedEx tracking number: ${cleaned}`);
      return { carrier: 'fedex', trackingResult: fedexResult };
    }
  }
  
  console.log(`[validation] No valid carrier found for: ${cleaned}`);
  return null;
}

export const trackingTestHelpers = { mapUPSStatusToPackageStatus, mapFedExStatusToPackageStatus };
