import { eq } from 'drizzle-orm';
import { properties } from '@shared/schema';
import { normAddress } from '../crm/matching';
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

type PhotoSite = { address: string; isBilling: boolean };

/** A linked job site must belong to this client. Offer other valid sites for explicit selection. */
export async function photoSites(db: Db, customerId: string | null, job?: { propertyId: string | null }) {
  const propertyId = job?.propertyId;
  if (!customerId) return { address: null, addresses: [] };
  const sites = await db.select({
    id: properties.id, isBilling: properties.isBilling,
    address1: properties.address1, address2: properties.address2, city: properties.city,
    state: properties.state, postalCode: properties.postalCode,
  }).from(properties).where(eq(properties.customerId, customerId))
    .orderBy(properties.isBilling, properties.createdAt, properties.id);

  const choices = new Map<string, PhotoSite>();
  let linked: string | null = null;
  for (const site of sites) {
    const address = photoAddress(site)?.replace('\n', ', ');
    if (!address) continue;
    const key = normAddress(address) ?? address;
    // Service addresses sort first. An explicit link wins even when duplicated as billing.
    if (site.id === propertyId) linked = address;
    else if (choices.has(key)) continue;
    choices.set(key, { address, isBilling: site.isBilling });
  }
  const addresses = [...choices.values()];
  const services = addresses.filter((site) => !site.isBilling);
  // A client folder can suggest its sole billing address. For a job,
  // billing addresses remain choices unless explicitly assigned.
  const candidates = job || services.length ? services : addresses;
  // Never silently substitute a different address for an invalid or foreign link.
  const address = propertyId ? linked : candidates.length === 1 ? candidates[0]!.address : null;
  return { address, addresses };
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
