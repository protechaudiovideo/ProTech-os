// ProTrack's background work as a ProTech OS job (plan §5 "ProTrack email checks"; audit A-TRK-10/11). The app
// checked every 60 seconds with an in-process timer (TRK-094) and an outside keep-alive ping (TRK-096); here a
// Vercel cron calls the job every minute with the ProTech OS cron secret (a header, not a query string, A-TRK-15).
// Each run scans every mailbox whose interval is due (start-to-start, never two scans at once for one mailbox:
// scan.ts), then refreshes active packages from the carriers (TRK-095). Without a connected mailbox it skips.
import { eq, sql } from "drizzle-orm";
import { jobs } from "@shared/schema";
import type { Db } from "../db";
import { env } from "../env";
import { registerJob } from "../platform/jobs";
import { runDueScans } from "./scan";
import { scanInquiryMail } from "../crm/inquiries/mail";
import { backfillVendorLabels } from "./vendor-labels";

// TRK-090. The scan job already holds a cross-instance lease. Record the last
// complete pass separately so neither a cold start nor every minute of polling
// re-reads package history. New mail still gets vendor labels during its scan.
async function maintainVendorLabels(db: Db, deadline: number) {
  const name = `job:${env().VERCEL_ENV ?? 'local'}:protrack-vendor-labels`;
  const [prior] = await db.select({ finished: jobs.lastFinishedAt }).from(jobs).where(eq(jobs.name, name));
  if (prior?.finished && Date.now() - prior.finished.getTime() < 86_400_000) return;
  const started = new Date();
  if (!await backfillVendorLabels(deadline)) return;
  const run = { lastStartedAt: started, lastFinishedAt: new Date(), lastStatus: 'ok' };
  await db.insert(jobs).values({ name, ...run, runCount: 1 }).onConflictDoUpdate({
    target: jobs.name, set: { ...run, runCount: sql`${jobs.runCount} + 1` },
  });
}

registerJob({
  name: "protrack-email-checks",
  schedule: "* * * * *",
  leaseSeconds: 290,
  run: async ({ db }) => {
    const started = Date.now();
    const result = await runDueScans();
    // Prioritize scans and leave headroom in the 290s lease. A partial pass
    // is idempotent and retried on the next tick, without failing mail sync.
    const deadline = Math.min(started + 275_000, Date.now() + 20_000);
    if (Date.now() < deadline) {
      await maintainVendorLabels(db, deadline).catch(() => console.error("[protrack] vendor label backfill failed"));
    }
    // Independent opt-in, checkpoint and failure state. Keep package tracking
    // isolated if a CRM feed is unavailable or too little lease time remains.
    const intakeDeadline = Math.min(started + 278_000, Date.now() + 25_000);
    if (Date.now() < intakeDeadline) {
      await scanInquiryMail(db, intakeDeadline).catch(() => console.warn("[crm] Inquiry checks unavailable."));
    }
    return result;
  },
});
