// Scheduled work for money and service (MNY-030, MNY-042, SVC-044, MNY-060):
//  - money-daily (daily, about 9 AM Eastern): progress invoices whose milestone is due (PAY-040), private progress follow-up and eligible invoice reminders; service-plan renewal
//    reminders 30 days out and renewals on the day.
//  - money-qbo-sync (hourly): read QuickBooks invoices and payments (only when keys are set and connected).
//  - timeclock-open-clocks (hourly): anyone clocked in for more than 12 hours gets a notification, and so do the
//    admins (one per open entry).
import { registerJob } from '../platform/jobs';
import { runServiceBilling } from '../service/billing';
import { followUp } from '../service/operations';
import { runPlanRenewals } from '../service/plans';
import { alertOpenClocks } from './today';
import { syncQbo } from './qbo';
import { runInvoiceReminders } from './reminders';
import { runInvoiceAutomation } from './automation';

registerJob({
  name: 'money-daily',
  schedule: '43 13 * * *',
  leaseSeconds: 240,
  async run({ db }) {
    const automation = await runInvoiceAutomation(db);
    const reminders = await runInvoiceReminders(db);
    const renewals = await runPlanRenewals(db);
    await followUp(db);
    return JSON.stringify({ invoicesIssued: automation.issued.length, reminders, renewals });
  },
});

registerJob({
  name: 'money-qbo-sync',
  schedule: '27 * * * *',
  leaseSeconds: 240,
  async run({ db }) {
    return JSON.stringify(await syncQbo(db));
  },
});

registerJob({
  name: 'timeclock-open-clocks',
  schedule: '51 * * * *',
  leaseSeconds: 120,
  async run({ db }) {
    const n = await alertOpenClocks(db);
    return `${n} open clock alert(s).`;
  },
});

registerJob({name:'service-reconcile',schedule:'*/10 * * * *',leaseSeconds:240,async run({db}){return JSON.stringify(await runServiceBilling(db));}});
