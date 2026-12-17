import { sql } from 'drizzle-orm';
import type { PurchaseOrder } from '@shared/schema/purchasing';
import { normAddress } from '../crm/matching';
import type { Db } from '../db';

export type DeliveryLocation = 'NextFab' | 'On site' | "Ben's house";
type Site = { address: string; zip?: string | null };

// The receiving address is written both ways in vendor mail.
const nextFab = /\b(?:next ?fab|1800 n american (?:ave|av|st))\b/;
const home = /\bben['’]s (?:house|home)\b/;
const site = /^(?:on[ -]?site|(?:the )?(?:job ?site|client(?:['’]s)? (?:address|home|house|site)))\b/;
const destination = /\b(?:(?:ship(?:ped|ping)?|deliver(?:ed|ing|y)?)[ -]to|(?:ship(?:ping)?|delivery|destination) address|destination)\b:?\s*/gi;
const end = /\b(?:bill(?:ing)? (?:to|address)|sold to|payment|ship(?:ping)? (?:from|method)|return (?:to|address)|tracking|order summary|subtotal|unsubscribe)\b/i;

function streetLine(address: string) {
  const street = normAddress(address.split(/[,\n]/)[0]);
  // A city, ZIP or house number alone is not a destination match.
  return street && /^\d+[a-z]? \S+ \S+/.test(street) ? street : undefined;
}

// A scan keeps the address index in memory. Only the three labels leave this function.
// Unknown or conflicting mail leaves the field blank for the next notice or a manual
// correction. The incoming queue displays NextFab by default.
export function deliveryLocator(sites: Site[], homeAddress = process.env.PROTRACK_BEN_HOME_ADDRESS) {
  const byNumber = new Map<string, Set<string>>();
  const zips = new Map<string, Set<string>>();
  for (const { address, zip } of sites) {
    const street = streetLine(address);
    if (!street) continue;
    const number = street.split(' ')[0];
    if (!byNumber.has(number)) byNumber.set(number, new Set());
    byNumber.get(number)!.add(street);
    const postal = /\b\d{5}\b/.exec(zip || address.slice(street.length))?.[0];
    if (postal) {
      if (!zips.has(street)) zips.set(street, new Set());
      zips.get(street)!.add(postal);
    }
  }
  const house = streetLine(homeAddress ?? '');

  function classify(block: string): DeliveryLocation | undefined {
    const address = normAddress(block.replace(/^[:\s-]+/, ''));
    if (!address) return;
    if (nextFab.test(address)) return 'NextFab';
    if (home.test(address) || (house && (' ' + address + ' ').includes(' ' + house + ' '))) return "Ben's house";
    if (site.test(address)) return 'On site';
    for (const match of address.matchAll(/\b\d+[a-z]?\b/g)) {
      const candidate = address.slice(match.index) + ' ';
      for (const street of byNumber.get(match[0]) ?? []) {
        if (!candidate.startsWith(street + ' ')) continue;
        const zip = /\b\d{5}\b/.exec(candidate.slice(street.length))?.[0];
        if (!zip || !zips.has(street) || zips.get(street)!.has(zip)) return 'On site';
      }
    }
  }

  return (body: string): DeliveryLocation | undefined => {
    const text = body.slice(0, 256_000).replace(/<[^<>]{0,4096}>/g, ' ')
      .replace(/&(?:nbsp|#160|#xa0);/gi, ' ').replace(/&(?:apos|rsquo|#39|#8217);/gi, "'")
      .replace(/\s+/g, ' ');
    const locations = new Set<DeliveryLocation>();
    for (const match of text.matchAll(destination)) {
      const start = match.index! + match[0].length;
      const block = text.slice(start, start + 180).split(end, 1)[0].split(destination, 1)[0];
      const label = classify(block);
      if (label) locations.add(label);
      if (locations.size > 1) return;
    }
    return locations.values().next().value;
  };
}

export async function loadDeliveryLocator(db: Db) {
  const result = await db.execute<Site>(sql`
    select p.address1 as address, p.postal_code as zip
    from core.properties p join core.customers c on c.id=p.customer_id
    where c.merged_into_id is null and c.removed_at is null and not p.is_billing
    union
    select site_address, null from projects.projects
    where site_address is not null and status='Active'`);
  return deliveryLocator(result.rows);
}

export function purchaseDeliveryLocation(order: Pick<PurchaseOrder, 'shipToKind' | 'shipToLabel' | 'shipToAddress'>): DeliveryLocation {
  if (nextFab.test(normAddress(order.shipToAddress?.line1) ?? '')) return 'NextFab';
  // Purchasing derives the site label from the customer's first name, which can also be Ben.
  if (order.shipToKind === 'site') return 'On site';
  return home.test(order.shipToLabel.toLowerCase()) ? "Ben's house" : 'NextFab';
}
