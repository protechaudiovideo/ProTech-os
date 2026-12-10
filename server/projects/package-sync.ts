import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "./db";
import { dropdownOptions, featureSettings, items, projects, itemActivityLog,
  packageItemLinks, packageSyncState, packageSyncLog, PACKAGE_SYNC_SETTING_ID } from "@shared/schema/projects";
import { updateItemWithDeduction } from "./inventory-deduction";
import { folded, matchPackage, packageCollisionReason, targetStatus, type TrackerPackage } from "./package-sync-matching";

type Database = typeof db;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type Tracker = (projectName: string, includeExplicitLinks: boolean) => Promise<TrackerPackage[]>;

// No schema creation or preference seeding in automation. Missing gates fail closed.
export async function packageSyncEnabled(database: Database | Tx, lock = false) {
  const optionQuery = database.select().from(dropdownOptions).where(eq(dropdownOptions.id, PACKAGE_SYNC_SETTING_ID));
  const parentQuery = database.select().from(featureSettings).where(eq(featureSettings.id, "package_tracker_app"));
  const [option] = await (lock ? optionQuery.for("share") : optionQuery);
  const [parent] = await (lock ? parentQuery.for("share") : parentQuery);
  return option?.isActive === true && parent?.enabled === true;
}

// ProTech OS: where Projects reaches ProTrack. In ProTech OS both are modules of one codebase, so instead of the
// Replit app's address (protechtracker.replit.app with PACKAGE_TRACKER_API_KEY) the ProTrack module registers its
// private 127.0.0.1 server and a per-process key here (server/protrack/projects-link.ts). Nothing leaves the
// server. Unset (as in the app's own tests), the app's original address and key apply unchanged.
export type TrackerEndpoint = { baseUrl: string; apiKey: string };
let trackerEndpoint: (() => Promise<TrackerEndpoint>) | undefined;
export function setTrackerEndpoint(fn: (() => Promise<TrackerEndpoint>) | undefined) {
  trackerEndpoint = fn;
}

export function createTrackerFetcher(apiKey: string | undefined, request: typeof fetch = fetch, baseUrl = "https://protechtracker.replit.app"): Tracker {
  return async (name, includeExplicitLinks) => {
  if (!apiKey) throw new Error("Package tracker credential is not configured");
  // Explicit links can override the PO; include the full result set in that case.
  const url = new URL("/api/external/packages", baseUrl);
  if (!includeExplicitLinks) url.searchParams.set("po", name);
  const response = await request(url, {
    headers: { "X-API-Key": apiKey, Accept: "application/json" },
    signal: AbortSignal.timeout(10000), redirect: "error",
  });
  if (!response.ok) throw new Error(`Package tracker returned HTTP ${response.status}`);
  const data = await response.json();
  if (!Array.isArray(data.packages) || data.hasMore || data.nextCursor || data.pagination?.hasMore || data.pagination?.nextCursor ||
      (typeof data.total === "number" && data.total > data.packages.length)) {
    throw new Error("Package tracker returned an incomplete package list; refusing partial matching");
  }
  return data.packages.map((pkg: TrackerPackage) => {
    if (!pkg || !["string", "number"].includes(typeof pkg.id) || !String(pkg.id).trim()) {
      throw new Error("Package tracker returned a package without a stable id");
    }
    return { ...pkg, id: String(pkg.id) };
  });
  };
}
export const fetchTrackerPackages: Tracker = async (name, links) => {
  if (trackerEndpoint) {
    const linked = await trackerEndpoint();
    return createTrackerFetcher(linked.apiKey, fetch, linked.baseUrl)(name, links);
  }
  return createTrackerFetcher(process.env.PACKAGE_TRACKER_API_KEY)(name, links);
};

export async function syncProjectPackages(projectId: string, trigger: string,
  database: Database = db, tracker: Tracker = fetchTrackerPackages) {
  const empty = { matches: [] as any[], synced: 0 };
  if (!(await packageSyncEnabled(database))) return { ...empty, disabled: true };
  const [project] = await database.select().from(projects).where(eq(projects.id, projectId));
  if (!project) throw new Error("Project not found");
  const links = await database.select().from(packageItemLinks);
  const projectItemIds = new Set((await database.select({ id: items.id }).from(items)
    .where(eq(items.projectId, projectId))).map(item => item.id));
  const packages = await tracker(project.name, links.some(link => projectItemIds.has(link.projectItemId)));
  return database.transaction(async tx => {
    // Across workers, state, status change and activity log commit atomically.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('package-sync'), hashtext(${projectId}))`);
    await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext('package-sync-links')::bigint)`);
    if (!(await packageSyncEnabled(tx, true))) return { ...empty, disabled: true };
    const [currentProject] = await tx.select().from(projects).where(eq(projects.id, projectId)).for("share");
    if (!currentProject) throw new Error("Project not found");
    const projectItems = await tx.select().from(items).where(eq(items.projectId, projectId)).orderBy(asc(items.id)).for("update");
    const currentLinks = await tx.select().from(packageItemLinks);
    const options = await tx.select().from(dropdownOptions).where(eq(dropdownOptions.type, "status"));
    const ranks = new Map<string, number | null>();
    for (const option of options) {
      const key = folded(option.value);
      // Conflicting duplicate status definitions must not make ordering depend
      // on the database's unspecified row order.
      ranks.set(key, ranks.has(key) && ranks.get(key) !== option.sortOrder ? null : option.sortOrder);
    }
    const runId = randomUUID();
    const matches: any[] = [];
    let synced = 0;
    const candidates = packages.map(pkg => ({ pkg, ...matchPackage(pkg, currentProject.name, projectItems,
      currentLinks.filter(link => link.packageId === pkg.id).map(link => link.projectItemId)) }));
    const claims = new Map<string, number>();
    const packageCounts = new Map<string, number>();
    for (const match of candidates) {
      packageCounts.set(match.pkg.id, (packageCounts.get(match.pkg.id) || 0) + 1);
      if (match.item) claims.set(match.item.id, (claims.get(match.item.id) || 0) + 1);
    }
    for (const match of candidates) {
      const { pkg, item } = match;
      const target = targetStatus(pkg);
      const log = (decision: string, reason: string) => tx.insert(packageSyncLog).values({
        runId, trigger, projectId, packageId: pkg.id, projectItemId: item?.id,
        decision, reason, fromStatus: item?.lastUpdatedStatus1, toStatus: target,
      });
      if ((packageCounts.get(pkg.id) || 0) > 1 || (item && (claims.get(item.id) || 0) > 1)) {
        await log("ambiguous", packageCollisionReason(packageCounts.get(pkg.id) || 0, item ? claims.get(item.id) || 0 : 0, match.reason)); continue;
      }
      if (!item) { await log(match.decision, match.reason); continue; }
      await log("matched", match.reason);
      const status = folded(pkg.status);
      const [prior] = await tx.select().from(packageSyncState).where(and(
        eq(packageSyncState.packageId, pkg.id), eq(packageSyncState.projectItemId, item.id)));
      let updated = false;
      if (prior?.lastPackageStatus === status) {
        await log("skipped", "package status already processed");
      } else {
        const from = folded(item.lastUpdatedStatus1);
        const targetRank = target ? ranks.get(folded(target)) : undefined;
        const fromRank = from ? ranks.get(from) : -1;
        const staplesRank = ranks.get("staples");
        if (!target || targetRank == null) {
          await log("no_mapping", target ? "target status is not configured" : "package status/location has no mapping");
        } else if (!["", "not ordered", "ordered", "couriered", "in transit"].includes(from) ||
            (staplesRank != null && fromRank != null && fromRank >= staplesRank)) {
          await log("skipped", "protected item status");
        } else if (fromRank == null || targetRank <= fromRank) {
          await log("skipped", "target is not a strictly higher configured status");
        } else {
          // Reuse the existing shared path without altering inventory behavior.
          // Its transaction callback joins this transaction, rather than committing
          // an item write separately from idempotency state and attribution.
          const joined = { transaction: (callback: (transaction: Tx) => Promise<unknown>) => callback(tx) } as unknown as Database;
          await updateItemWithDeduction(joined, item.id, { lastUpdatedStatus1: target });
          await tx.insert(itemActivityLog).values({
            itemId: item.id, userName: "Package sync", fieldName: "lastUpdatedStatus1",
            oldValue: item.lastUpdatedStatus1, newValue: target, changeType: "update",
          });
          await log("applied", "exact match and forward status progression");
          synced++; updated = true;
        }
        await tx.insert(packageSyncState).values({
          packageId: pkg.id, projectItemId: item.id, lastPackageStatus: status,
          lastTargetStatus: target ?? null, appliedAt: updated ? new Date() : prior?.appliedAt ?? null,
        }).onConflictDoUpdate({
          target: [packageSyncState.packageId, packageSyncState.projectItemId],
          set: { lastPackageStatus: status, lastTargetStatus: target ?? null,
            appliedAt: updated ? new Date() : prior?.appliedAt ?? null },
        });
      }
      matches.push({
        itemId: item.id, itemName: item.itemName || "", packageName: pkg.name || "",
        trackingNumber: pkg.trackingNumber || "", carrier: pkg.carrier || "",
        packageStatus: status, mappedStatus: target || "", updated, score: 1,
      });
    }
    return { matches, synced, runId };
  });
}

export async function sweepProjectPackages(database: Database = db, tracker: Tracker = fetchTrackerPackages) {
  if (!(await packageSyncEnabled(database))) return;
  const active = await database.select({ id: projects.id }).from(projects).where(eq(projects.status, "Active"));
  for (const project of active) {
    if (!(await packageSyncEnabled(database))) return;
    try { await syncProjectPackages(project.id, "background", database, tracker); }
    catch { console.error("Package sync skipped an unavailable project; remaining projects will still be checked"); }
  }
}

export function startPackageSyncSweep() {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await sweepProjectPackages(); }
    catch { console.error("Package sync sweep failed; no unsafe matching fallback was attempted"); }
    finally { running = false; }
  }, 30 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
