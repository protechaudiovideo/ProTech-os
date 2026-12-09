import { timeclockFetch } from "@/pages/timeclock-app/lib/queryClient";

interface ReverseGeocodeResult {
  address: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
}

// US state name to abbreviation mapping
const stateAbbreviations: Record<string, string> = {
  "Alabama": "AL", "Alaska": "AK", "Arizona": "AZ", "Arkansas": "AR", "California": "CA",
  "Colorado": "CO", "Connecticut": "CT", "Delaware": "DE", "Florida": "FL", "Georgia": "GA",
  "Hawaii": "HI", "Idaho": "ID", "Illinois": "IL", "Indiana": "IN", "Iowa": "IA",
  "Kansas": "KS", "Kentucky": "KY", "Louisiana": "LA", "Maine": "ME", "Maryland": "MD",
  "Massachusetts": "MA", "Michigan": "MI", "Minnesota": "MN", "Mississippi": "MS", "Missouri": "MO",
  "Montana": "MT", "Nebraska": "NE", "Nevada": "NV", "New Hampshire": "NH", "New Jersey": "NJ",
  "New Mexico": "NM", "New York": "NY", "North Carolina": "NC", "North Dakota": "ND", "Ohio": "OH",
  "Oklahoma": "OK", "Oregon": "OR", "Pennsylvania": "PA", "Rhode Island": "RI", "South Carolina": "SC",
  "South Dakota": "SD", "Tennessee": "TN", "Texas": "TX", "Utah": "UT", "Vermont": "VT",
  "Virginia": "VA", "Washington": "WA", "West Virginia": "WV", "Wisconsin": "WI", "Wyoming": "WY",
  "District of Columbia": "DC", "Puerto Rico": "PR", "Guam": "GU", "Virgin Islands": "VI"
};

function getStateAbbreviation(state: string): string {
  // If already 2 letters, return as-is
  if (state.length === 2) return state.toUpperCase();
  // Look up in mapping
  return stateAbbreviations[state] || state;
}

export async function reverseGeocode(
  latitude: number,
  longitude: number
): Promise<ReverseGeocodeResult> {
  try {
    // OpenStreetMap Nominatim for detailed street-level addresses. ProTech OS: asked through the ProTech OS
    // server (/api/timeclock/geocode/reverse), which returns Nominatim's address parts unchanged.
    const response = await timeclockFetch(
      `/api/geocode/reverse?lat=${latitude}&lon=${longitude}`,
      { headers: { 'Accept': 'application/json' }, credentials: "include" }
    );

    if (!response.ok) {
      throw new Error("Geocoding request failed");
    }

    const data = await response.json();
    const addr = data.address || {};

    // Build street address from components
    const houseNumber = addr.house_number || "";
    const road = addr.road || addr.street || addr.pedestrian || addr.footway || "";
    const city = addr.city || addr.town || addr.village || addr.municipality || "";
    const state = addr.state || addr.region || "";
    const stateAbbr = getStateAbbreviation(state);
    const postcode = addr.postcode || "";
    const country = addr.country || "";

    let addressParts: string[] = [];
    
    // Street address (number + road)
    if (houseNumber && road) {
      addressParts.push(`${houseNumber} ${road}`);
    } else if (road) {
      addressParts.push(road);
    }
    
    // City
    if (city) {
      addressParts.push(city);
    }
    
    // State abbreviation with ZIP code
    if (stateAbbr && postcode) {
      addressParts.push(`${stateAbbr} ${postcode}`);
    } else if (stateAbbr) {
      addressParts.push(stateAbbr);
    } else if (postcode) {
      addressParts.push(postcode);
    }

    const address = addressParts.length > 0 ? addressParts.join(", ") : null;

    return {
      address,
      city: city || null,
      state: stateAbbr || null,
      country: country || null,
    };
  } catch (error) {
    console.error("Reverse geocoding error:", error);
    return {
      address: null,
      city: null,
      state: null,
      country: null,
    };
  }
}

export function formatAddress(address: string | null | undefined): string {
  if (!address) return "";
  return address;
}

export interface AddressSuggestion {
  displayName: string;
  formattedAddress: string;
  placeId?: string;
  latitude: number;
  longitude: number;
}

export class AddressSearchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AddressSearchError";
  }
}

export async function searchAddresses(
  query: string,
  coords?: { latitude: number; longitude: number } | null,
  signal?: AbortSignal,
): Promise<AddressSuggestion[]> {
  const trimmedQuery = query.trim();
  if (trimmedQuery.length < 3) return [];

  const params = new URLSearchParams({ q: trimmedQuery });
  if (
    coords &&
    Number.isFinite(coords.latitude) &&
    Number.isFinite(coords.longitude)
  ) {
    params.set("lat", String(coords.latitude));
    params.set("lon", String(coords.longitude));
  }

  let response: Response;
  try {
    response = await timeclockFetch(`/api/geocode/autocomplete?${params}`, { signal, credentials: "include" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }
    throw new AddressSearchError("Unable to reach address search. Try again.");
  }

  if (!response.ok) {
    let message = "Address search is temporarily unavailable.";
    try {
      const body = await response.json();
      if (typeof body?.message === "string" && body.message.trim()) {
        message = body.message;
      }
    } catch {
      // The status-specific fallback is more useful than an invalid response body.
    }
    throw new AddressSearchError(message);
  }

  const results: unknown = await response.json();
  if (!Array.isArray(results)) {
    throw new AddressSearchError("Address search returned an invalid response.");
  }

  return results.filter((result): result is AddressSuggestion => (
    typeof result === "object" &&
    result !== null &&
    typeof result.formattedAddress === "string" &&
    result.formattedAddress.length > 0 &&
    typeof result.displayName === "string"
  ));
}
