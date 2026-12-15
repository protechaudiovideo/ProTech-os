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
