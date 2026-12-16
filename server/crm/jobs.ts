// The CRM's scheduled work. The hourly D-Tools sync ("dtools-sync") was switched off in D-51: ProTech OS no longer
// reads from D-Tools. Its code (./dtools-sync) stays for the data already copied; nothing schedules it.
import { registerJob } from '../platform/jobs';
import { remindFollowUps } from './pipeline';

registerJob({
  name: 'crm-follow-ups',
  schedule: '7 12 * * *', // about 7 AM Eastern
  leaseSeconds: 120,
  async run({ db }) {
    const sent = await remindFollowUps(db);
    return `${sent} reminder(s) sent.`;
  },
});
