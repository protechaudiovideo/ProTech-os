// ProTrack's background work as a ProTech OS job (plan §5 "ProTrack email checks"; audit A-TRK-10/11). The app
// checked every 60 seconds with an in-process timer (TRK-094) and an outside keep-alive ping (TRK-096); here a
// Vercel cron calls the job every minute with the ProTech OS cron secret (a header, not a query string, A-TRK-15).
// Each run scans every mailbox whose interval is due (start-to-start, never two scans at once for one mailbox:
// scan.ts), then refreshes active packages from the carriers (TRK-095). Without a connected mailbox it skips.
import { registerJob } from "../platform/jobs";
import { runDueScans } from "./scan";

registerJob({
  name: "protrack-email-checks",
  schedule: "* * * * *",
  leaseSeconds: 290,
  run: () => runDueScans(),
});
