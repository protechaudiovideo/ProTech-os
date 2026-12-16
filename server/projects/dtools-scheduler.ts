import {
  DTOOLS_IMPORT_INTERVAL_MS,
  runDToolsImport,
} from "./dtools-import";
import { isDToolsConfigured } from "./dtools";
import { isFeatureEnabled } from "./feature-settings";

// The timer is deliberately only a wake-up mechanism. The due time lives in
// Postgres, so a restart catches up and multiple processes cannot duplicate an
// import (the import service takes the database advisory lock).
const WAKE_INTERVAL_MS = 5 * 60 * 1000;
let timer: NodeJS.Timeout | undefined;
let runInThisProcess = false;

export function isDToolsSchedulerEnabled(): boolean {
  return process.env.NODE_ENV === "production" || process.env.DTOOLS_AUTO_IMPORT_DEV === "true";
}

export function isDToolsSchedulerRunning(): boolean {
  return runInThisProcess;
}

async function checkDToolsImport(): Promise<void> {
  if (!isDToolsSchedulerEnabled() || !isDToolsConfigured() || runInThisProcess) return;
  if (!(await isFeatureEnabled("dtools")) || !(await isFeatureEnabled("dtools_auto_import"))) return;
  runInThisProcess = true;
  try {
    await runDToolsImport({ trigger: "automatic" });
  } catch (error) {
    // runDToolsImport persists normal failures. This guard is for a failure
    // before it can create a run (for example, a database outage), and avoids
    // bringing down the web process.
    console.error("D-Tools automatic import scheduler failed:", error instanceof Error ? error.message : error);
  } finally {
    runInThisProcess = false;
  }
}

export async function startDToolsImportScheduler(): Promise<void> {
  if (!isDToolsSchedulerEnabled()) {
    console.log("D-Tools automatic import scheduler disabled outside production");
    return;
  }
  if (!isDToolsConfigured()) {
    console.log("D-Tools automatic import scheduler waiting for DTOOLS_API_KEY");
    return;
  }
  if (timer) return;

  // The first check is intentionally immediate. The persisted nextCheckAt
  // makes this a catch-up check after a process restart while still honoring
  // the 12-hour interval.
  await checkDToolsImport();
  timer = setInterval(() => {
    void checkDToolsImport();
  }, WAKE_INTERVAL_MS);
  // The HTTP server remains the owner of process lifetime. This prevents the
  // scheduler from keeping a standalone test process alive.
  timer.unref();
}

export function stopDToolsImportScheduler(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}

export function getDToolsSchedulerContract() {
  return {
    enabled: isDToolsSchedulerEnabled(),
    processLifetimeOnly: true as const,
    intervalHours: DTOOLS_IMPORT_INTERVAL_MS / (60 * 60 * 1000),
  };
}
