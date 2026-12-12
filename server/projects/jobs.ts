// Projects' background work as a ProTech OS job (A-*: Vercel Schedules instead of in-process timers).
// The app's D-Tools automatic import kept its due time in Postgres and woke every 5 minutes; here a cron
// wakes it hourly and the import itself still honours its 12-hour interval and advisory lock. It only reads
// D-Tools. Inventory stock deductions run in server/inventory/projects-link.ts. ProTrack package sync is not
// scheduled yet: ProTrack joins ProTech OS later (docs/attention.md).
import { registerJob } from "../platform/jobs";
import { runDToolsImport } from "./dtools-import";
import { isDToolsConfigured } from "./dtools";
import { isFeatureEnabled } from "./feature-settings";
import { isDToolsCutOver } from "../datamove/dtools/cutover";

registerJob({
  name: "projects-dtools-import",
  schedule: "29 * * * *",
  leaseSeconds: 290,
  async run({ db }) {
    if (!isDToolsConfigured()) return "D-Tools is not configured";
    if (!(await isFeatureEnabled("dtools")) || !(await isFeatureEnabled("dtools_auto_import"))) return "automatic import is switched off";
    if (await isDToolsCutOver(db)) return "D-Tools was cut over (D-43): automatic import is off";
    const result = await runDToolsImport({ trigger: "automatic" });
    return JSON.stringify(result).slice(0, 500);
  },
});
