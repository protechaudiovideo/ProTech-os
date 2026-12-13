// accounting-qbo-sync (every 10 minutes): sends queued invoices, payments, fees and refunds to QuickBooks (only with
// "Send to QuickBooks" on and OUTBOUND_ENABLED=true) and reads back payments and voids entered in QuickBooks.
import { registerJob } from '../platform/jobs';
import { runAccountingSync } from './sync';

registerJob({
  name: 'accounting-qbo-sync',
  schedule: '*/10 * * * *',
  leaseSeconds: 280,
  async run({ db }) {
    return JSON.stringify(await runAccountingSync(db));
  },
});
