// SMS-027 / A-SMS-23: the app's node-cron timer (calendar sync, then the scheduler, every 10 minutes) becomes a
// ProTech OS job that Vercel Cron calls every 10 minutes. The job lease means two runs never overlap. As in the
// app, a failing step does not stop the other. (The app's extra run 5 seconds after start-up has no equivalent:
// a Vercel function has no start-up; the next 10-minute run covers it.)
import { registerJob } from '../platform/jobs';
import { syncCalendarEvents } from './calendar';
import { runScheduler } from './scheduler';

export const AUTOSMS_JOB = 'autosms-scheduler';

registerJob({
  name: AUTOSMS_JOB,
  schedule: '*/10 * * * *',
  leaseSeconds: 300,
  async run({ db }) {
    const lines: string[] = [];
    try {
      const s = await syncCalendarEvents(db);
      lines.push(`calendar: ${s.created} new, ${s.updated} updated, ${s.deleted} removed, ${s.skippedByFilter} filtered out, ${s.total} total`);
    } catch (err) {
      lines.push(`calendar sync error: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      const r = await runScheduler(db);
      lines.push(`scheduler: ${r.processed} events, ${r.sent} sent, ${r.errors} errors, ${r.held} held, ${r.missed} missed`);
    } catch (err) {
      lines.push(`scheduler error: ${err instanceof Error ? err.message : String(err)}`);
    }
    return lines.join('\n');
  },
});
