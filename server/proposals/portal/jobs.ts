// Scheduled: client-portal-reminders (daily, mid-morning Eastern). Off unless "remind after N days" is set.
import { registerJob } from '../../platform/jobs';
import { runReminders } from './reminders';

registerJob({
  name: 'client-portal-reminders',
  schedule: '37 14 * * *',
  leaseSeconds: 240,
  async run({ db }) {
    return JSON.stringify(await runReminders(db));
  },
});
