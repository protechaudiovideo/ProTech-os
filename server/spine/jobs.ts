// The job spine's scheduled work (SPN-003, SPN-022): link new module records to their jobs and fill empty
// catalog rack fields from Rack Builder. Both are idempotent and only read other modules' data.
import { registerJob } from '../platform/jobs';
import { autoLinkJobs } from './links';
import { prefillRackFieldsFromRackBuilder } from './catalog';

registerJob({
  name: 'spine-auto-link',
  schedule: '53 9 * * *', // daily, about 5 AM Eastern
  leaseSeconds: 240,
  async run({ db }) {
    const links = await autoLinkJobs(db);
    const rack = await prefillRackFieldsFromRackBuilder(db);
    return JSON.stringify({ links, rack });
  },
});
