// Parking tickets' scheduled runs (PKT-080..PKT-082), called by Vercel Cron with the cron secret like every job.
//   parking-tickets-daily     morning ET: due-date reminders to Ben (due within 3 days, then overdue; once each),
//                             Penny's claims that ran out go back to "ready to pay", tickets whose reading never ran.
//   parking-tickets-frequent  every 15 minutes: the GrokBot push outbox and readings that never ran (the phone left).
// Paid, disputed and dropped tickets get no reminders, so a ticket's reminders stop once it is paid.
import { registerJob } from '../platform/jobs';
import { readPending, releaseStaleClaims, sendDueReminders } from './service';
import { sendQueuedTicketPushes } from './grokbot';

registerJob({
  name: 'parking-tickets-daily',
  // 12:47 UTC = 7:47 AM EST / 8:47 AM EDT.
  schedule: '47 12 * * *',
  leaseSeconds: 280,
  async run({ db }) {
    const released = await releaseStaleClaims(db);
    const due = await sendDueReminders(db);
    const read = await readPending(db, 10);
    return `Reminders: ${due.sent} sent (${due.checked} ticket(s) due soon or overdue). Claims released: ${released}. Read: ${read}.`;
  },
});

registerJob({
  name: 'parking-tickets-frequent',
  schedule: '*/15 * * * *',
  leaseSeconds: 280,
  async run({ db }) {
    const pushes = await sendQueuedTicketPushes(db);
    const read = await readPending(db, 5);
    return `Penny pushes: ${pushes.sent} sent, ${pushes.waiting} waiting, ${pushes.dropped} no longer needed. Read: ${read}.`;
  },
});
