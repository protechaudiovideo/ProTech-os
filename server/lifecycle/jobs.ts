// The lifecycle's scheduled work (LIF-052, LIF-048):
//  - lifecycle-comms (hourly): prepare each job's client messages from its dates, then hand the due ones whose
//    kind is switched on to Auto SMS / email (held unless OUTBOUND_ENABLED=true). Every kind is off by default.
//  - lifecycle-weekly (Mondays): the "unsent change orders" nudge for admins (one per week).
import { purgeTemporaryLogins } from './job-access';
import type { Db } from '../db';
import { registerJob } from '../platform/jobs';
import { notify } from '../platform/notifications';
import { adminIds } from './approvals';
import { unsentChangeOrders } from './change-orders';
import { dispatchComms, prepareComms, reconcileComms } from './comms';
import { localDate } from './store';

registerJob({
  name: 'lifecycle-comms',
  schedule: '19 * * * *',
  leaseSeconds: 240,
  async run({ db }) {
    await purgeTemporaryLogins(db);
    const prepared = await prepareComms(db);
    const sent = await dispatchComms(db);
    await reconcileComms(db);
    return JSON.stringify({ prepared, sent });
  },
});

const money = (c: number) => `$${Math.round(c / 100).toLocaleString('en-US')}`;

/** "3 jobs have unsent change orders ($4,250)", once per day it runs (weekly). Returns the people notified. */
export async function weeklyUnsentChangeOrders(db: Db, today = localDate()) {
  const list = await unsentChangeOrders(db);
  if (!list.length) return 0;
  const jobs = new Set(list.map((c) => c.jobId)).size;
  const total = list.reduce((t, c) => t + c.totalCents, 0);
  const state = (s: string) => (s === 'ready' ? 'waiting for you' : s === 'approved' ? 'approved, not sent' : 'draft');
  return notify(db, {
    userIds: await adminIds(db), module: 'crm', kind: 'change_orders_unsent',
    title: `${jobs} job${jobs === 1 ? ' has' : 's have'} unsent change orders (${money(total)})`,
    body: list.slice(0, 6).map((c) => `${c.customerName ? `${c.customerName}: ` : ''}${c.jobName}, change order ${c.seq} (${state(c.status)})`).join('\n'),
    url: `/projects/${list[0]!.jobId}?tab=change-orders`, dedupeKey: `change-orders-unsent:${today}`,
  });
}

registerJob({
  name: 'lifecycle-weekly',
  schedule: '37 13 * * 1', // Mondays, about 9 AM Eastern
  leaseSeconds: 120,
  async run({ db }) {
    const n = await weeklyUnsentChangeOrders(db);
    return `Unsent change-order nudge sent to ${n} admin(s).`;
  },
});
