import { and, eq } from 'drizzle-orm';
import { properties } from '@shared/schema';
import type { Db } from '../db';

type Site = {
  address1: string | null;
  address2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
};

function part(value: unknown) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  // Reject coordinate pairs even if they were saved in an address field.
  return /[+-]?\d{1,3}(?:\.\d+)?°?\s*[NS]?\s*[,;]\s*[+-]?\d{1,3}(?:\.\d+)?°?\s*[EW]?(?:$|\s)/i.test(text) ? '' : text;
}

function formatSite(site?: Site | null): string | null {
  const street = part(site?.address1);
  if (!street || !/\p{L}/u.test(street) || /^(?:unknown|n\/a|none|null|unavailable|no address)$/i.test(street)) return null;
  const line = [street, part(site?.address2)].filter(Boolean).join(', ');
  const stateZip = [part(site?.state), part(site?.postalCode)].filter(Boolean).join(' ');
  const locality = [part(site?.city), stateZip].filter(Boolean).join(', ');
  return [line, locality].filter(Boolean).join('\n');
}

export function photoAddress(site?: Site | null, imported?: Record<string, string | null> | null) {
  return formatSite(site) ?? formatSite({
    address1: imported?.street_address_1 ?? null,
    address2: imported?.street_address_2,
    city: imported?.city,
    state: imported?.state,
    postalCode: imported?.postal_code,
  });
}

/** No billing fallback or guess between sites. A linked property must belong to this client. */
export async function serviceAddress(db: Db, customerId: string | null, propertyId?: string | null) {
  if (!customerId) return null;
  const sites = await db.select({
    address1: properties.address1, address2: properties.address2, city: properties.city,
    state: properties.state, postalCode: properties.postalCode,
  }).from(properties).where(and(
    eq(properties.customerId, customerId), eq(properties.isBilling, false),
    propertyId ? eq(properties.id, propertyId) : undefined,
  )).limit(2);
  return sites.length === 1 ? photoAddress(sites[0])?.replace('\n', ', ') ?? null : null;
}

export function streetFields(address: Record<string, string>) {
  const road = address.road || address.street || address.pedestrian;
  const stateCode = address['ISO3166-2-lvl4'];
  return {
    address1: road ? [address.house_number, road].filter(Boolean).join(' ') : '',
    city: address.city || address.town || address.village || address.municipality || '',
    state: stateCode?.startsWith('US-') ? stateCode.slice(3) : address.state || '',
    postalCode: address.postcode || '',
  };
}
