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

export function materialsConflict(list: Evidence, job: Evidence) {
  if (disagree(list.dtoolsId?.trim(), job.dtoolsId?.trim())) return 'dtools_id';
  if (disagree(norm(list.number), norm(job.number))) return 'dtools_number';
  if (disagree(norm(list.customerName), norm(job.customerName))) return 'customer';
  if (disagree(site(list.address), site(job.address))) return 'site';
  return null;
}
