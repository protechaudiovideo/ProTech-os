// The Projects ↔ ProTrack link inside ProTech OS (plan §3 step 9; how the Projects → Inventory link was done in
// server/inventory/projects-link.ts). Both apps' own code is kept: Projects' package sync still fetches the package
// list over HTTP, refuses incomplete answers, matches by P.O./name/explicit links and moves item statuses forward;
// ProTrack's GET /api/external/packages still answers with its fields. Only the address changes: Projects calls
// ProTrack's private 127.0.0.1 server with a per-process key, so nothing leaves the server and the live Replit app
// is never called.
//
// Package sync stays off by default (Projects → Settings → Features → Package sync); when switched on, opening a
// project, the truck button, the projects_sync_packages tool and the 30-minute sweep below all work. The sweep is the
// app's 30-minute timer (startPackageSyncSweep) as a ProTech OS job; it does nothing while package sync is off.
import { registerJob } from "../platform/jobs";
import { setTrackerEndpoint, sweepProjectPackages } from "../projects/package-sync";
import { projectsTracker } from "./index";

setTrackerEndpoint(projectsTracker);

registerJob({
  name: "projects-package-sync",
  schedule: "*/30 * * * *",
  leaseSeconds: 290,
  async run() {
    await sweepProjectPackages();
    return "package sync sweep done (skipped when package sync is off)";
  },
});
