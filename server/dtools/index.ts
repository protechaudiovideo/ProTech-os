import './labor-records';
import './quote-equipment';
import './device-labor';
import { z } from 'zod';
import { registerTool } from '../platform/mcp';
import { registerJob } from '../platform/jobs';
import { audit } from '../core/audit';
import { canSync } from './access';
import { advance, jobName, scheduledRefresh, setAutomatic, startSync, syncStatus } from './refresh';

registerJob({ name: jobName, schedule: '*/2 * * * *', leaseSeconds: 330, run: ({ db }) => scheduledRefresh(db) });
const common = { module: 'proposals', prefix: 'dtools', strictInput: true, permitted: canSync };
registerTool({
  ...common,
  name: 'dtools_sync_status',
  access: 'read',
  description:
    'Administrator. Read D-Tools daily schedule, equipmentSince cutover for new accepted equipment, current refresh, counts, source amounts and exceptions. Financial archive counts are historical. Check dtools_sync_records for individual rows.',
  input: {},
  handler: (_, ctx) => syncStatus(ctx.db),
});
registerTool({
  ...common,
  name: 'dtools_sync',
  access: 'write',
  description:
    'Administrator. Start a one-way D-Tools Cloud refresh into ProTech OS or continue an existing run. First start schedules daily refresh. Pause/resume affects future runs only. New verified acceptances with converted jobs create one Projects equipment list with planned labor. Review exceptions in sync status. Preserves native contracts and payment records. No external writes, purchases, billing or messages. Use dtools_sync_status for progress.',
  input: { action: z.enum(['start', 'continue', 'pause', 'resume']) },
  async handler({ action }, { db, principal, req }) {
    if (action === 'start') await startSync(db, principal.userId);
    else if (action === 'continue') await advance(db);
    else await setAutomatic(db, action === 'resume');
    if (action !== 'continue')
      await audit(db, req, { module: 'proposals', action: 'dtools.refresh.' + action, entity: 'sync' });
    return syncStatus(db);
  },
});
