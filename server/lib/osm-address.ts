import type { Db } from '../db';
import { HttpError } from './http';
import { rateLimit } from './rate-limit';

type Address = Record<string, string>;
const cache = new Map<string, { expires: number; value: Promise<Address> }>();

// One shared gate across Photos, Timeclock, and serverless instances. A user opening
// details just after someone else gets one chance to wait for the next slot.
async function requestAddress(db: Db, url: string): Promise<Address> {
  const reserve = () => rateLimit(db, 'osm-reverse', 1, 1100);
  try {
    await reserve();
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 429) throw error;
    await new Promise(resolve => setTimeout(resolve, 1200));
    await reserve();
  }
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'ProTechOS/1.0 (+https://protech-os-demo.vercel.app)' },
    signal: AbortSignal.timeout(5000), redirect: 'error',
  });
  if (!response.ok) throw new HttpError(502, 'Could not find a street address.');
  const data = await response.json() as { address?: Record<string, unknown> };
  return Object.fromEntries(Object.entries(data.address ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

/** On-demand only. No photo, job, account or customer identifiers go to the provider. */
export function osmAddress(db: Db, latitude: number, longitude: number) {
  const base = process.env.NOMINATIM_BASE_URL || 'https://nominatim.openstreetmap.org';
  const url = new URL('/reverse', base);
  if (url.protocol !== 'https:') throw new Error('Address lookup needs HTTPS.');
  url.search = new URLSearchParams({
    format: 'json', lat: String(latitude), lon: String(longitude), addressdetails: '1', zoom: '18',
  }).toString();
  const key = url.href;
  const saved = cache.get(key);
  if (saved && saved.expires > Date.now()) return saved.value;
  if (cache.size >= 512) cache.delete(cache.keys().next().value!);
  const value = requestAddress(db, key).catch(error => {
    cache.delete(key);
    throw error;
  });
  cache.set(key, { value, expires: Date.now() + 86_400_000 });
  return value;
}
