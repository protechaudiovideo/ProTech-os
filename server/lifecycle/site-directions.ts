import { isFieldUser, runsJobs } from '@shared/lifecycle';
import type { Principal } from '../access/permissions';
import { canRead } from '../crm/hub';
import type { Db } from '../db';
import { canSeeKickoff, verifiedKickoffSites } from './kickoff';
import { clean } from './kickoff-plans';

type Site = { jobId: string; propertyId: string | null; address: string | null; hasContract: boolean };

export async function scheduleDirections(db: Db, p: Principal, sites: Site[]) {
  const signed = sites.filter(s => s.hasContract && s.address).map(s => s.jobId);
  const reviewed = await verifiedKickoffSites(db, signed);
  return new Map(sites.map(s => {
    const site = reviewed.get(s.jobId);
    const current = !s.hasContract || (site?.propertyId === s.propertyId && site.address === clean(s.address));
    return [s.jobId, siteDirections(p, s.jobId, current ? s.address : null, s.hasContract)];
  }));
}

// Both callers resolve the installation site through intake.job_sites. An
// equipment list or a second property on the customer cannot supply a route.
function siteDirections(p: Principal, jobId: string, address: string | null, hasContract: boolean) {
  if (address) return {
    address,
    mapsUrl: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(address),
    siteReview: null,
  };
  const job = '/projects/' + jobId;
  const field = isFieldUser(p) && canRead(p, 'projects');
  const manager = runsJobs(p) && field;
  const siteReview = hasContract && canSeeKickoff(p)
    ? { title: 'Review installation site', subtitle: 'Confirm the property in Kickoff before dispatch.', href: job + '?tab=kickoff' }
    : !hasContract && manager && canRead(p, 'intake')
      ? { title: 'Review installation site', subtitle: 'Check the site intake before dispatch.', href: job + '?tab=documents' }
      : {
        title: 'Site needs confirmation',
        subtitle: manager ? 'Verify the address with the office before dispatch.' : 'Ask the project manager before traveling.',
        href: field ? job + '?tab=readiness' : job,
      };
  return { address: null, mapsUrl: null, siteReview };
}
