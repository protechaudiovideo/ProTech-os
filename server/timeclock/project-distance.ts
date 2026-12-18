import { normAddress } from "../crm/matching";
import { osmAddress } from "../lib/osm-address";
import type { Coordinates } from "./address-geocoding";
import { db } from "./db";

type Entry = {
  latitude: number | null;
  longitude: number | null;
  address: string | null;
  project?: { address: string | null } | null;
  isManual?: boolean | null;
};
type Result = { address: string | null; status: "near" | "outside" | "unknown" };

export const PROJECT_RADIUS_MILES = 0.25;
const EARTH_RADIUS_MILES = 6371008.8 / 1609.344;
const cache = new Map<string, { expires: number; value: Promise<Coordinates | null> }>();

function valid(point: Partial<Coordinates> | null | undefined): point is Coordinates {
  return !!point && typeof point.latitude === "number" && Math.abs(point.latitude) <= 90
    && typeof point.longitude === "number" && Math.abs(point.longitude) <= 180
    && (point.latitude !== 0 || point.longitude !== 0);
}

function miles(a: Coordinates, b: Coordinates) {
  const rad = Math.PI / 180;
  const h = Math.sin((a.latitude - b.latitude) * rad / 2) ** 2
    + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad)
    * Math.sin((a.longitude - b.longitude) * rad / 2) ** 2;
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.sqrt(Math.min(1, h)));
}

const stateCodes: Record<string, string> = {
  pennsylvania: "pa", "new jersey": "nj", delaware: "de", maryland: "md",
};

function normalized(value: string) {
  return (normAddress(value) ?? "").replace(/ (usa|us|united states( of america)?)$/, "")
    .replace(/(\d{5})-\d{4}$/, "$1")
    .replace(/\b(pennsylvania|new jersey|delaware|maryland)(?=($| \d{5}$))/, name => stateCodes[name]);
}

type CensusMatch = { matchedAddress?: string; coordinates?: { x?: number; y?: number } };

async function search(address: string, key: string) {
  // Send only the project address. Never bias the lookup using the worker's GPS.
  const url = new URL("https://geocoding.geo.census.gov/geocoder/locations/onelineaddress");
  url.search = new URLSearchParams({ address, benchmark: "Public_AR_Current", format: "json" }).toString();
  const response = await fetch(url.href, {
    redirect: "error", signal: AbortSignal.timeout(3000), headers: { Accept: "application/json" },
  });
  if (!response.ok) return null;
  const data = await response.json() as { result?: { addressMatches?: CensusMatch[] } };
  const matches = data?.result?.addressMatches;
  if (!Array.isArray(matches) || matches.length !== 1) return null;
  const match = matches[0];
  if (typeof match?.matchedAddress !== "string") return null;
  const point = { latitude: match.coordinates?.y, longitude: match.coordinates?.x };
  if (!valid(point)) return null;

  // Census may silently correct a street or return a nearby town. Require the
  // numbered street and either city/state or ZIP, matching both when supplied.
  const [street, city, state, zip, ...extra] = match.matchedAddress.split(",").map(normalized);
  if (extra.length || !/^\d[\w-]* .+/.test(street) || !city || !/^[a-z]{2}$/.test(state)
      || !/^\d{5}$/.test(zip) || !key.startsWith(street + " ")) return null;
  const locality = key.slice(street.length + 1);
  return locality === zip || locality === city + " " + state || locality === [city, state, zip].join(" ")
    ? point : null;
}

function projectLocation(address: string) {
  if (address.length > 300) return null;
  const key = normalized(address);
  if (!/^\d[\w-]* .+ (?:[a-z]{2}|\d{5})$/.test(key)) return null;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  if (cache.size >= 256) cache.delete(cache.keys().next().value!);
  const value = search(address, key).catch(() => null);
  const item = { value, expires: Date.now() + 5 * 60_000 };
  cache.set(key, item);
  void value.then(point => { if (!point) item.expires = Date.now() + 30_000; });
  return value;
}

function sameStreet(a: string, b: string) {
  const street = (s: string) => normalized(s.split(",")[0]);
  return normalized(a) === normalized(b) || street(a) === street(b);
}

export async function checkProjectDistance(entry: Entry): Promise<Result> {
  const site = entry.project?.address?.trim();
  const unknown: Result = { address: entry.address, status: "unknown" };
  if (entry.isManual || !site || entry.latitude == null || entry.longitude == null) return unknown;
  const { latitude, longitude } = entry;
  const point = { latitude, longitude };
  if (!valid(point)) return unknown;
  const project = await projectLocation(site);
  if (!project) return unknown;
  if (miles(point, project) <= PROJECT_RADIUS_MILES + 1e-9) return { address: site, status: "near" };

  // Some historical GPS entries copied the selected project address. Never
  // present that address as the detected location when the coordinates disagree.
  const address = entry.address?.trim();
  if (address && !sameStreet(address, site)) return { address, status: "outside" };
  try {
    const parts = await osmAddress(db, latitude, longitude);
    const road = parts.road || parts.street || parts.pedestrian || parts.footway;
    if (road) {
      const detected = [
        [parts.house_number, road].filter(Boolean).join(" "),
        parts.city || parts.town || parts.village || parts.municipality,
        [parts.state || parts.region, parts.postcode].filter(Boolean).join(" "),
      ].filter(Boolean).join(", ");
      if (!sameStreet(detected, site)) return { address: detected, status: "outside" };
    }
  } catch { /* A failed reverse lookup doesn't change a verified distance. */ }
  return { address: latitude.toFixed(6) + ", " + longitude.toFixed(6), status: "outside" };
}
