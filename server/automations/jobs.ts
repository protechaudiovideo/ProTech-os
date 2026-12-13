// The automations' scheduled runs (AUT-050). Vercel Cron calls /api/jobs/<name> with the CRON_SECRET bearer, like
// every other job (server/platform/jobs.ts); a lease stops two runs overlapping.
//   automations-daily     early morning ET: the timing reminders (courier, recheck, missing for tomorrow), plus
//                         everything the frequent run does.
//   automations-frequent  every 15 minutes: labor-hours warnings, the GrokBot push outbox, and retrying a job set-up
//                         that failed after an acceptance.
// Each rule checks its own switch; everything is idempotent, so a repeated run does nothing new.
import { registerJob, type JobContext } from '../platform/jobs';
import { retryFailedAcceptances } from './acceptance';
import { sendQueuedPushes } from './grokbot';
import { runLaborWarnings } from './labor';
import { runTimingReminders } from './timing';

async function frequent({ db }: JobContext): Promise<string> {
  const labor = await runLaborWarnings(db);
  const pushes = await sendQueuedPushes(db);
  const retried = await retryFailedAcceptances(db);
  return `Labor: ${labor.fired} warning(s) over ${labor.checked} job(s). GrokBot pushes: ${pushes.sent} sent, ${pushes.waiting} waiting, ${pushes.dropped} no longer needed. Acceptances set up on retry: ${retried}.`;
}

registerJob({
  name: 'automations-daily',
  // 11:07 UTC = 6:07 AM EST / 7:07 AM EDT.
  schedule: '7 11 * * *',
  leaseSeconds: 280,
  async run(ctx) {
    const timing = await runTimingReminders(ctx.db);
    const rest = await frequent(ctx);
    return `Timing: ${timing.checked} job(s) installing soon; courier ${timing.fired.courier_check ?? 0}, recheck ${timing.fired.recheck ?? 0}, missing for tomorrow ${timing.fired.missing_tomorrow ?? 0}. ${rest}`;
  },
});

registerJob({
  name: 'automations-frequent',
  schedule: '*/15 * * * *',
  leaseSeconds: 280,
  run: frequent,
});
