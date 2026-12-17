// Account Balances jobs (D-33). One job per site, so each Vercel run reads one site and fits well inside the
// 300-second limit. Each job wakes every 15 minutes (the three are staggered) and runs its site only when:
//  - Refresh All queued it and no open page started it, or
//  - its 3-hour slot (± up to 10 minutes, BAL-008) has come round, or
//  - the last run failed for a reason worth retrying and the slot still has a retry left (BAL-009: 2 retries).
// Otherwise it returns at once. Leases (the job's own and the site's) mean two runs never overlap.
// The 3-day summary (BAL-045) is its own daily job.
import { registerJob } from '../platform/jobs';
import type { SiteId } from '@shared/balances/types';
import { dueTrigger, runSite } from './runner';
import { sendSummaryIfDue } from './notify';

const SCHEDULES: Record<SiteId, string> = {
  snapav: '2,17,32,47 * * * *',
  snapone: '7,22,37,52 * * * *',
  origin: '12,27,42,57 * * * *',
};

for (const site of Object.keys(SCHEDULES) as SiteId[]) {
  registerJob({
    name: `balances-${site}`,
    schedule: SCHEDULES[site],
    leaseSeconds: 290,
    async run({ db }) {
      const trigger = await dueTrigger(db, site);
      if (!trigger) return 'Not due.';
      const out = await runSite(db, site, { trigger });
      if (site === 'snapone' && out.status === 'error') throw new Error('Partner Store Gmail scan failed. Review Account Balances.');
      return `${trigger}: ${out.status} — ${out.detail}`;
    },
  });
}

registerJob({
  name: 'balances-summary',
  schedule: '47 13 * * *',
  leaseSeconds: 120,
  run: ({ db }) => sendSummaryIfDue(db),
});
