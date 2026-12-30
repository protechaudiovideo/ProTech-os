// SMS-027 / A-SMS-23: the app's node-cron timer (calendar sync, then the scheduler, every 10 minutes) becomes a
// ProTech OS job that Vercel Cron calls every 10 minutes. Manual appointments
// can run without Calendar. Calendar reminders require a complete read.
import { env, outboundEnabled } from '../env';
import { appointmentRelease } from './appointments';
import { registerJob } from '../platform/jobs';
import { refreshCalendar } from './calendar';
import { runScheduler, schedulerSummary } from './scheduler';

export const AUTOSMS_JOB = 'autosms-scheduler';

registerJob({
  name: AUTOSMS_JOB,
  schedule: '*/10 * * * *',
  leaseSeconds: 300,
  async run({ db }) {
    const lines: string[] = [];
    let refreshedIds: ReadonlySet<string> | undefined;
    try {
      const { result: s, eligibleIds } = await refreshCalendar(db);
      refreshedIds = eligibleIds;
      if (s.partial) lines.push('Calendar refresh incomplete. Calendar reminders held.');
      lines.push(`calendar: ${s.created} new, ${s.updated} updated, ${s.deleted} removed, ${s.skippedByFilter} filtered out, ${s.total} total`);
    } catch (err) {
      lines.push(`calendar sync error: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (env().VERCEL_ENV === 'production' && !outboundEnabled() && !(await appointmentRelease(db,new Date())).active) {
      return [...lines,'Calendar only. Appointment delivery paused.'].join('\n');
    }
    try {
      const r = await runScheduler(db, refreshedIds);
      lines.push(`scheduler: ${schedulerSummary(r)}`);
    } catch (err) {
      lines.push(`scheduler error: ${err instanceof Error ? err.message : String(err)}`);
    }
    return lines.join('\n');
  },
});
