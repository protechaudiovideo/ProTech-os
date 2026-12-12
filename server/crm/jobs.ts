import { registerJob } from '../platform/jobs';
import { dtoolsConfigured } from '../integrations/dtools';
import { runDToolsSync } from './dtools-sync';
import { isDToolsCutOver } from '../datamove/dtools/cutover';
import { remindFollowUps } from './pipeline';

registerJob({
  name: 'dtools-sync',
  schedule: '41 * * * *', // hourly; each run reads only what changed
  leaseSeconds: 290,
  async run({ db }) {
    if (!dtoolsConfigured()) return 'Skipped: D-Tools is not set up yet.';
    if (await isDToolsCutOver(db)) return 'Skipped: D-Tools was cut over (D-43); ProTech OS is the master.';
    const { counts } = await runDToolsSync(db, { trigger: 'schedule', budgetMs: 240_000 });
    return JSON.stringify(counts);
  },
});

registerJob({
  name: 'crm-follow-ups',
  schedule: '7 12 * * *', // about 7 AM Eastern
  leaseSeconds: 120,
  async run({ db }) {
    const sent = await remindFollowUps(db);
    return `${sent} reminder(s) sent.`;
  },
});
