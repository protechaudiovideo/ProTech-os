import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db } from "./db";
import { dropdownOptions, featureSettings, items, projects, itemActivityLog,
  packageItemLinks, packageSyncState, packageSyncLog, PACKAGE_SYNC_SETTING_ID } from "@shared/schema/projects";
import { updateItemWithDeduction } from "./inventory-deduction";
import { folded, numberedPO, matchPackage, packageCollisionReason, targetStatus, type TrackerPackage } from "./package-sync-matching";

const automatic = 'system:package-sync';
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
// Replit app's address the ProTrack module registers its private 127.0.0.1 server and a per-process key here
// (server/protrack/projects-link.ts, loaded by server/app.ts). Nothing leaves the server. The app's fallback to
// protechtracker.replit.app with PACKAGE_TRACKER_API_KEY was removed (cut list A9): unregistered, sync fails closed.
export type TrackerEndpoint = { baseUrl: string; apiKey: string };
let trackerEndpoint: (() => Promise<TrackerEndpoint>) | undefined;
export function setTrackerEndpoint(fn: (() => Promise<TrackerEndpoint>) | undefined) {
  trackerEndpoint = fn;
}

export function createTrackerFetcher(apiKey: string | undefined, baseUrl: string, request: typeof fetch = fetch): Tracker {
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
  if (!trackerEndpoint) throw new Error("Package Track is not linked to Projects in this process");
  const linked = await trackerEndpoint();
  return createTrackerFetcher(linked.apiKey, linked.baseUrl)(name, links);
};

export async function syncProjectPackages(projectId: string, trigger: string,
  database: Database = db, tracker: Tracker = fetchTrackerPackages) {
  const empty = { matches: [] as any[], synced: 0 };
  if (!(await packageSyncEnabled(database))) return { ...empty, disabled: true };
  const [project] = await database.select().from(projects).where(eq(projects.id, projectId));
  if (!project) throw new Error("Project not found");
  if (project.historyOfId) return { ...empty, disabled: true };
  const links = await database.select().from(packageItemLinks);
  const projectItemIds = new Set((await database.select({ id: items.id }).from(items)
    .where(eq(items.projectId, projectId))).map(item => item.id));
  const packages = await tracker(project.name, !!project.coreProjectId ||
    links.some(link => link.setBy !== automatic && projectItemIds.has(link.projectItemId)));
  return database.transaction(async tx => {
    // Across workers, state, status change and activity log commit atomically.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('package-sync'), hashtext(${projectId}))`);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('package-sync-links')::bigint)`);
    if (!(await packageSyncEnabled(tx, true))) return { ...empty, disabled: true };
    const [currentProject] = await tx.select().from(projects).where(eq(projects.id, projectId)).for("share");
    if (!currentProject) throw new Error("Project not found");
    if (currentProject.historyOfId) return { ...empty, disabled: true };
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
    // A human link can override a stale PO. An inferred link must still
    // satisfy the original evidence on every run, including after a rename.
    const [identity] = (await tx.execute<{ uniqueName: boolean; number: string | null }>(sql`
      select not exists(select 1 from projects.projects other where other.id<>p.id
        and lower(trim(other.name))=lower(trim(p.name))) as "uniqueName",
        case when (nullif(trim(p.dtools_project_number),'') is null or lower(trim(p.dtools_project_number))=lower(trim(c.number)))
          and (nullif(trim(p.dtools_project_id),'') is null or c.dtools_id is null or p.dtools_project_id=c.dtools_id)
          and not exists(select 1 from core.projects cp where cp.id<>c.id and lower(trim(cp.number))=lower(trim(c.number)))
          and not exists(select 1 from projects.projects other where other.id<>p.id and other.core_project_id=c.id)
          then c.number end as number
      from projects.projects p left join core.projects c on c.id=p.core_project_id
      where p.id=${projectId}`)).rows;
    const excluded = new Set((await tx.select({ packageId: packageSyncLog.packageId }).from(packageSyncLog)
      .where(and(eq(packageSyncLog.projectId, projectId), eq(packageSyncLog.trigger, "manual-unlink"))))
      .map(link => link.packageId));
    const candidates = packages.flatMap(pkg => {
      if (pkg.isArchived || folded(pkg.status) === 'canceled') return [];
      const linked = currentLinks.filter(link => link.packageId === pkg.id);
      const explicit = linked.filter(link => linked.length > 1 || link.setBy !== automatic)
        .map(link => link.projectItemId);
      const po = pkg.poNumber ?? pkg.po ?? pkg.purchaseOrder;
      const numbered = numberedPO(po, identity?.number ?? null);
      const sameName = folded(po) === folded(currentProject.name);
      if (!explicit.length && (excluded.has(pkg.id) || (!numbered && sameName && !identity?.uniqueName))) return [];
      // Numbered jobs fetch the full feed. Avoid logging unrelated packages.
      if (project.coreProjectId && !numbered && !sameName && !explicit.some(id => projectItemIds.has(id))) return [];
      const match = matchPackage(pkg, numbered ? po! : currentProject.name, projectItems, explicit);
      if (!explicit.length && linked.some(link => link.projectItemId !== match.item?.id)) return [];
      return [{ pkg, ...match, infer: linked.length === 0 }];
    });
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
      if (tracker === fetchTrackerPackages && match.infer && folded(pkg.trackingNumber).length >= 8) {
        // Persist only the current local inbound record. An older tracker
        // response or an unrelated order cannot create a job relationship.
        const saved = await tx.execute(sql`
          insert into projects.package_item_links (package_id, project_item_id, set_by)
          select p.id, ${item.id}, ${automatic} from protrack.packages p
          where p.id=${pkg.id} and p.is_return=false and p.is_archived is not true
            and p.status<>'canceled' and p.tracking_number=${pkg.trackingNumber}
            and p.po_number=${pkg.poNumber ?? pkg.po ?? pkg.purchaseOrder}
            and not exists (select 1 from purchasing.shipments s join purchasing.orders o on o.id=s.order_id
              where (s.package_id=p.id or s.tracking_number=p.tracking_number)
                and o.project_id is distinct from ${projectId})
          on conflict do nothing returning package_id`);
        if (!saved.rows.length) {
          await log("skipped", "current package identity or purchasing link needs review");
          continue;
        }
      }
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
  const active = await database.select({ id: projects.id }).from(projects)
    .where(and(eq(projects.status, "Active"), isNull(projects.historyOfId)));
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
