// Missing fields do not establish identity. Use this only to veto a proposed match.
// Job addresses must come from intake.job_sites, never a customer's billing address.
type Evidence = {
  dtoolsId: string | null;
  number: string | null;
  customerName: string | null;
  address: string | null;
};

export const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
// Same separators as intake.address_key. Keep street numbers, units and postal codes intact.
const site = (s: string | null) => (s ?? '').toLowerCase().replace(/[.,\s]+/g, ' ').trim();
const disagree = (a: string | undefined, b: string | undefined) => a && b && a !== b;

// Older lists use postal abbreviations where D-Tools spells out the street
// suffix or state. Compare only these positions in a complete local address.
// Never shorten a street name, remove a unit, infer a ZIP or discard a note.
const suffixes = new Map(Object.entries({
  avenue: 'ave', boulevard: 'blvd', circle: 'cir', court: 'ct', drive: 'dr', highway: 'hwy',
  lane: 'ln', parkway: 'pkwy', place: 'pl', road: 'rd', street: 'st', terrace: 'ter',
}));
const states = new Map([['pennsylvania', 'pa'], ['new jersey', 'nj'], ['delaware', 'de']]);
function postalSite(address: string | null) {
  if (!address) return null;
  const split = address.search(/[,\r\n]/);
  if (split < 0) return null;
  const street = site(address.slice(0, split));
  const rest = site(address.slice(split + 1));
  if (!/^\d+[a-z]? \S+ /.test(street)) return null;
  const region = / (pennsylvania|new jersey|delaware|pa|nj|de) (\d{5}(?:-\d{4})?)(?: usa| united states)?$/.exec(rest);
  if (!region || !region.index) return null;
  const line = /#|\b(?:apt|apartment|unit|suite|ste|floor)\b/.test(street)
    ? street : street.replace(/ ([a-z]+)$/, (_, word: string) => ' ' + (suffixes.get(word) ?? word));
  return [line, rest.slice(0, region.index), states.get(region[1]!) ?? region[1], region[2]].join(',');
}

export function materialsConflict(list: Evidence, job: Evidence) {
  if (disagree(list.dtoolsId?.trim(), job.dtoolsId?.trim())) return 'dtools_id';
  if (disagree(norm(list.number), norm(job.number))) return 'dtools_number';
  if (disagree(norm(list.customerName), norm(job.customerName))) return 'customer';
  if (disagree(site(list.address), site(job.address))) {
    const a = postalSite(list.address);
    if (!a || a !== postalSite(job.address)) return 'site';
  }
  return null;
}
