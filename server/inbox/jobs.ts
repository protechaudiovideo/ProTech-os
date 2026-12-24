// Scheduled work for the inbox and the notification feed (TOD-016, TOD-030).
import { registerJob } from '../platform/jobs';
import { sendInboxReminders } from './store';
import { scanModuleAlerts } from '../today/alerts';

registerJob({
  name: 'inbox-reminders',
  schedule: '31 12 * * *', // daily, about 7:30 AM Eastern: one reminder, not repeated pings
  leaseSeconds: 120,
  async run({ db }) {
    return JSON.stringify(await sendInboxReminders(db));
  },
});

registerJob({
  name: 'module-alerts',
  schedule: '11,41 * * * *',
  leaseSeconds: 240,
  async run({ db }) {
    return JSON.stringify(await scanModuleAlerts(db));
  },
});

registerJob({
  name: 'meeting-follow-through',
  schedule: '*/5 * * * *',
  leaseSeconds: 300,
  async run({db}) {
    const { runMeetingQueue } = await import('./meeting-flow');
    return JSON.stringify(await runMeetingQueue(db));
  }
});
