// The CompanyCam move worker (CCM-005): every minute, continue a running run for about 45 s. With nothing running it
// does one query and returns. Admins can read status counts and check individual archived files.
import { canDeletePhotos } from '../../photos/service';
import { archiveInput, checkArchive } from './archive-check';
import './repair-thumbnail';
import { registerJob } from '../../platform/jobs';
import { registerTool } from '../../platform/mcp';
import { forbidden } from '../../lib/http';
import { registerFakeLoader } from './client';
import { demoData, FakeCompanyCam } from './fake';
import { overview, tickWithLease, TICK_BUDGET_MS } from './move';

import { originalAuditStatus, tickOriginalAudit } from './original-audit';

registerJob({
  name: 'companycam-move',
  schedule: '* * * * *',
  leaseSeconds: 180,
  async run({ db }) {
    const started = Date.now();
    const move = await tickWithLease(db, { budgetMs: TICK_BUDGET_MS });
    if (move.run?.status === 'running' || Date.now() - started > 3000) return move.message;
    // Only an explicit admin start can create a running check. Resume even after the tab closes.
    let check = await originalAuditStatus(db);
    while (check.status === 'running' && Date.now() - started < 20_000) {
      const previous = check;
      check = await tickOriginalAudit(db);
      if (check.error || check.updatedAt === previous.updatedAt) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    return move.message;
  },
});

// Local runs and the browser tests only (COMPANYCAM_FAKE=1, ignored in production): one fake CompanyCam per server.
let fake: FakeCompanyCam | null = null;
registerFakeLoader(() => (fake ??= new FakeCompanyCam(demoData())).fetch);

registerTool({
  name: 'companycam_move_status', module: 'crm', prefix: 'companycam', access: 'read',
  description: 'Admins only. Status of the CompanyCam move (CompanyCam → ProTech OS photos): whether CompanyCam is connected, the latest run (dry run, import or check) with its counts, projects matched / waiting for Ben / skipped / done / checked, photos copied / skipped / failed, bytes, rate and time left. Counts only: no names.',
  input: {},
  async handler(_args, { db, principal }) {
    if (!principal.isAdmin) throw forbidden('Only an admin can read the CompanyCam move status.');
    const o = await overview(db);
    const run = o.run && { mode: o.run.mode, status: o.run.status, phase: o.run.phaseLabel, counts: o.run.counts, error: o.run.error, startedAt: o.run.startedAt, finishedAt: o.run.finishedAt };
    const dry = o.lastDryRun?.report;
    return {
      connected: o.connection.connected, run,
      dryRun: dry ? { projects: dry.projects, photos: dry.photos, users: dry.users, estimatedBytes: dry.estimatedBytes, match: dry.match } : null,
      projects: o.projects, photos: o.photos, progress: o.progress,
    };
  },
});

// Trashed photos are intentionally included. Enforce the same access as the
// admin trash view in addition to the CRM module's read scope.
registerTool({
  name: 'companycam_archive_check', module: 'crm', prefix: 'companycam', access: 'read',
  strictInput: true, permitted: canDeletePhotos, input: archiveInput,
  description: 'Admin, CRM read and Photos edit required. Inventory CompanyCam copies including trash, or verify their stored originals and annotations by length and SHA-256. Filter by sourceIds or search sha256s across imported and app photos. For storedAs=alternate, original and sha256 refer to the CompanyCam copy. Check nativeOriginal and nativeSha256 independently for the app photo. Follow nextAfter until null. No source calls, repairs or imports. Historical receipt is not a current source comparison.',
  handler: (args, { db }) => checkArchive(db, args),
});
