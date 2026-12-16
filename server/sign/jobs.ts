// Sign's background work, every minute: send queued email, poll delivery, expire and remind
// (A-SGN-02: Vercel Schedules instead of in-process timers that sleep when the app is idle).
import { registerJob } from '../platform/jobs';
import { processQueue, runReminders } from './mail';

registerJob({
  name: 'sign-worker',
  schedule: '* * * * *',
  leaseSeconds: 55,
  async run({ db }) {
    const reminders = await runReminders(db);
    const queue = await processQueue(db);
    return `expired ${reminders.expired}, reminded ${reminders.reminded}, sent ${queue.sent}, failed ${queue.failed}, waiting (email off) ${queue.held}, polled ${queue.polled}`;
  },
});
