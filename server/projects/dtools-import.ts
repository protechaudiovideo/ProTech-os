import { randomUUID } from "crypto";
import { desc, eq, sql } from "drizzle-orm";
import {
  dtoolsImportBaseline,
  dtoolsImportRuns,
  dtoolsImportSettings,
  dropdownOptions,
  items,
  projects,
  type DToolsImportRun,
  type Project,
} from "@shared/schema/projects";
import { db } from "./db";
import { verifiedEquipmentLabor } from "../dtools/labor-records";
import { autoMatchImportedProjects } from "./manual-matching";
import {
  fetchDToolsChangeOrders,
  fetchDToolsProjectDetail,
  fetchDToolsProjects,
  formatDToolsAddress,
  isDToolsConfigured,
  stripHtml,
  type DToolsChangeOrder,
  type DToolsItem,
  type DToolsProject,
  type DToolsProjectDetail,
} from "./dtools";
import { ensureTechnicianChecklistForProject } from "./technician-checklist";
import { ensureFeatureSettingsSchema, isFeatureEnabled } from "./feature-settings";
import { formatDToolsScope } from "@shared/projects/dtools-scope-format";
import { mergeDToolsIntoProject, recordDToolsDiff, spineLinkedProjectFor } from "./dtools-merge";

export const DTOOLS_IMPORT_SETTINGS_ID = "dtools-auto-import";
export const DTOOLS_IMPORT_INTERVAL_MS = 12 * 60 * 60 * 1000;

type ImportTrigger = "automatic" | "manual";

export interface DToolsImportResult {
  status: "succeeded" | "failed" | "skipped";
  trigger: ImportTrigger;
  runId: string | null;
  imported: Project[];
  count: number;
  /** SPN-050: already-imported projects merged again (manual import), with their difference reports. */
  merged?: Array<{ projectId: string; reportId: string; needsReview: number }>;
  projectsSeen: number;
  candidates: number;
  skipped: number;
  errors: string[];
  baselineEstablished: boolean;
}

export interface DToolsImportStatus {
  configured: boolean;
  enabled: boolean;
  baselineEstablishedAt: Date | null;
  nextCheckAt: Date | null;
  lastCheckedAt: Date | null;
  lastSuccessfulAt: Date | null;
  lastError: string | null;
  schedulerEnabled: boolean;
  schedulerProcessLifetimeOnly: true;
  schedulerReason: string;
  history: DToolsImportRun[];
}

type Transaction = any;

/**
 * The project already uses Drizzle Kit for normal schema management, but
 * deployments of this app do not run a migration command during startup.
 * Keep this additive guard here so a production process cannot start with
 * missing import state tables. It intentionally never deletes or deduplicates
 * historical rows: creating the unique index fails loudly if old duplicate
 * links need operator review.
 */
export async function ensureDToolsImportSchema(): Promise<void> {
  await ensureFeatureSettingsSchema();
  await db.execute(sql`
    ALTER TABLE projects.projects
      ADD COLUMN IF NOT EXISTS dtools_project_id varchar(255),
      ADD COLUMN IF NOT EXISTS dtools_project_number varchar(50),
      ADD COLUMN IF NOT EXISTS dtools_last_sync_at timestamp
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS projects_dtools_project_id_unique
      ON projects.projects (dtools_project_id)
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS projects.dtools_import_settings (
      id varchar(100) PRIMARY KEY,
      enabled boolean NOT NULL DEFAULT true,
      baseline_established_at timestamp,
      next_check_at timestamp,
      last_checked_at timestamp,
      last_successful_at timestamp,
      last_error text,
      updated_at timestamp DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS projects.dtools_import_baseline (
      dtools_project_id varchar(255) PRIMARY KEY,
      last_seen_at timestamp NOT NULL DEFAULT now(),
      baseline_at timestamp NOT NULL DEFAULT now(),
      last_system_state varchar(100),
      last_stage_group varchar(100),
      last_stage varchar(100),
      last_is_archived boolean,
      last_is_actual_project boolean NOT NULL DEFAULT false,
      auto_import_eligible boolean NOT NULL DEFAULT false,
      import_consumed boolean NOT NULL DEFAULT false
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS projects.dtools_import_runs (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
      trigger varchar(30) NOT NULL,
      status varchar(30) NOT NULL,
      started_at timestamp NOT NULL DEFAULT now(),
      completed_at timestamp,
      projects_seen integer NOT NULL DEFAULT 0,
      candidates integer NOT NULL DEFAULT 0,
      imported integer NOT NULL DEFAULT 0,
      skipped integer NOT NULL DEFAULT 0,
      error text,
      details jsonb
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS idx_dtools_import_runs_started_at
      ON projects.dtools_import_runs (started_at)
  `);
  await db.execute(sql`
    ALTER TABLE projects.dtools_import_baseline
      ADD COLUMN IF NOT EXISTS auto_import_eligible boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS import_consumed boolean NOT NULL DEFAULT false
  `);
  // Technician checklists are additive and independent from imported project
  // fields. Existing content is never rewritten; only missing concurrency
  // metadata is backfilled below.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS projects.technician_checklists (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id varchar NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      sections jsonb NOT NULL DEFAULT '[]'::jsonb,
      source_scope text,
      source_hash varchar(64),
      status varchar(30) NOT NULL DEFAULT 'draft',
      generation_version varchar(100),
      revision varchar(100) DEFAULT gen_random_uuid(),
      generation_error text,
      generated_at timestamp,
      updated_by varchar,
      created_at timestamp DEFAULT now(),
      updated_at timestamp DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS technician_checklists_project_id_unique
      ON projects.technician_checklists (project_id)
  `);
  await db.execute(sql`
    ALTER TABLE projects.technician_checklists
      ADD COLUMN IF NOT EXISTS generation_version varchar(100),
      ADD COLUMN IF NOT EXISTS revision varchar(100)
  `);
  await db.execute(sql`
    UPDATE projects.technician_checklists
      SET revision = gen_random_uuid()
      WHERE revision IS NULL
  `);
  await db.execute(sql`
    ALTER TABLE projects.technician_checklists
      ALTER COLUMN revision SET DEFAULT gen_random_uuid()
  `);
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(
    /(authorization|api[_-]?key|password|secret|token)\s*[:=]\s*[^\s,};]+/gi,
    "$1=[redacted]",
  );
}

function isDuplicateDToolsProject(error: any): boolean {
  // PostgreSQL's unique_violation is the final concurrency guard. Never use
  // the constraint error text in an API response because it can contain SQL.
  return error?.code === "23505" &&
    (error?.constraint === "projects_dtools_project_id_unique" ||
      error?.constraint === "projects_dtools_project_id_unique_idx" ||
      String(error?.detail || "").includes("dtools_project_id"));
}

function projectStatus(project: DToolsProject): string {
  const dtoolsStatus = typeof project.systemState === "string"
    ? project.systemState.toLowerCase()
    : "";
  if (dtoolsStatus === "completed") return "Complete";
  if (project.isArchived === true) return "Archived";
  return "Active";
}

function itemCost(item: DToolsProjectDetail["items"][number]): string {
  const cost = item.unitCost ?? item.msrp ?? item.unitPrice ?? 0;
  const discount = item.discount ?? 0;
  return String(Number(cost) * item.quantity - Number(discount));
}

/**
 * Pure selection of the D-Tools project items that should become local items.
 * - Labor lines are skipped.
 * - Quantities that are not finite or are <= 0 are skipped.
 * - Removed / negative lines of Accepted* change orders reduce the matching
 *   project item (same id); the item is dropped when nothing remains.
 * - Draft and other change-order states are ignored; Added lines are never
 *   imported. Inputs are never mutated.
 */
export function selectImportableDToolsItems(
  items: DToolsItem[],
  changeOrders: DToolsChangeOrder[],
): DToolsItem[] {
  const removedById = new Map<string, number>();
  for (const changeOrder of changeOrders || []) {
    const state = typeof changeOrder?.state === "string" ? changeOrder.state.trim().toLowerCase() : "";
    if (!state.startsWith("accepted")) continue;
    for (const line of changeOrder.items || []) {
      if (!line || line.type === "Labor") continue;
      const quantity = Number(line.quantity);
      if (!Number.isFinite(quantity)) continue;
      const isRemoved = typeof line.changeType === "string" && line.changeType.trim().toLowerCase() === "removed";
      if (!isRemoved && quantity >= 0) continue;
      const key = String(line.id);
      removedById.set(key, (removedById.get(key) || 0) + Math.abs(quantity));
    }
  }

  const selected: DToolsItem[] = [];
  for (const item of items || []) {
    if (!item || item.type === "Labor") continue;
    if (typeof item.quantity !== "number" || !Number.isFinite(item.quantity) || item.quantity <= 0) continue;
    const removed = removedById.get(String(item.id));
    if (removed === undefined || removed === 0) {
      selected.push(item);
      continue;
    }
    const remaining = item.quantity - removed;
    if (remaining <= 0) continue;
    selected.push({ ...item, quantity: remaining });
  }
  return selected;
}

/**
 * Inserts one D-Tools project and all of its items in one transaction.
 * `tx` is either the import transaction or a nested savepoint transaction.
 * The detail must be present: a project shell is never created when detail
 * retrieval fails.
 */
async function insertDToolsProject(
  tx: Transaction,
  dtoolsProject: DToolsProject,
  detail: DToolsProjectDetail,
  createdById?: string | null,
  changeOrders: DToolsChangeOrder[] = [],
): Promise<Project> {
  // SPN-001: attach the new materials list to its job (the CRM project with the same D-Tools id), if known.
  const coreJob = await tx.execute(sql`SELECT id FROM core.projects WHERE dtools_id = ${dtoolsProject.id} LIMIT 1`);
  const [project] = await tx.insert(projects).values({
    name: String(dtoolsProject.name || dtoolsProject.number || dtoolsProject.id),
    clientName: dtoolsProject.clientName ? String(dtoolsProject.clientName) : null,
    siteAddress: formatDToolsAddress(detail.siteAddress),
    notes: null,
    scopeOfWork: formatDToolsScope(detail.scopeOfWork),
    projectDate: typeof dtoolsProject.createdDate === "string"
      ? dtoolsProject.createdDate.split("T")[0]
      : null,
    status: projectStatus(dtoolsProject),
    createdById: createdById || null,
    dtoolsProjectId: dtoolsProject.id,
    dtoolsProjectNumber: typeof dtoolsProject.number === "string"
      ? dtoolsProject.number
      : null,
    dtoolsLastSyncAt: new Date(),
    coreProjectId: (coreJob.rows[0] as { id?: string } | undefined)?.id ?? null,
  }).returning();

  // An empty but successfully retrieved detail is valid. It simply creates a
  // project with no materials; placeholder rows would be incomplete data.
  const selected = selectImportableDToolsItems(detail.items || [], changeOrders);
  await insertDToolsItems(tx, project.id, detail, selected);

  // Ben 12/7: never add parts or materials that are not D-Tools proposal or change-order lines. An empty D-Tools item list imports with no items.

  // SPN-050: the first import is its own difference report (nothing missing; reconciled by itself).
  await recordDToolsDiff(tx, project, selected, { trigger: "import", createdById: createdById ?? null });
  return project;
}

/**
 * Inserts D-Tools lines as Projects items (the import's mapping), adding any new system to the dropdown.
 * Used by the first import and by a merge for lines that are missing locally (SPN-050).
 */
export async function insertDToolsItems(
  tx: Transaction,
  projectId: string,
  detail: Pick<DToolsProjectDetail, "systems" | "locations"> & Partial<Pick<DToolsProjectDetail, "items">>,
  lines: DToolsItem[],
): Promise<void> {
  const SYSTEM_MAP: Record<string, string> = {
    entertainment: "Audio & Video",
    "extra parts & materials": "Sundries",
  };
  const systemLookup = new Map<number, string>();
  for (const system of detail.systems || []) systemLookup.set(system.id, system.name);
  const locationLookup = new Map<number, string>();
  for (const location of detail.locations || []) {
    locationLookup.set(location.id, location.fullName || location.name);
  }

  const labor = verifiedEquipmentLabor(detail);
  // Partial removals produce a new object. Use the original, unique source
  // line in this project, never a product name, quantity or catalog default.
  const source = new Map<number, DToolsItem | null>();
  for (const item of detail.items ?? []) {
    if (Number.isSafeInteger(item.id)) source.set(item.id, source.has(item.id) ? null : item);
  }

  const existingSystems = await tx
    .select()
    .from(dropdownOptions)
    .where(eq(dropdownOptions.type, "system"));
  const existingSystemValues = new Set(existingSystems.map((system: any) => String(system.value).toLowerCase()));
  let nextSortOrder = existingSystems.length + 1;

  for (const dtoolsItem of lines) {
    const original = source.get(dtoolsItem.id);
    let systemName = dtoolsItem.systemId
      ? (systemLookup.get(dtoolsItem.systemId) || null)
      : null;
    if (systemName) systemName = SYSTEM_MAP[systemName.toLowerCase()] || systemName;

    if (systemName && !existingSystemValues.has(systemName.toLowerCase())) {
      await tx.insert(dropdownOptions).values({
        type: "system",
        value: systemName,
        sortOrder: nextSortOrder++,
        isActive: true,
      });
      existingSystemValues.add(systemName.toLowerCase());
    }

    const categoryParts = (dtoolsItem.category || "").split(">");
    const itemName = dtoolsItem.brand && dtoolsItem.model
      ? `${dtoolsItem.brand} ${dtoolsItem.model}`
      : dtoolsItem.name || "";
    const statusValue = dtoolsItem.isClientSupplied ? "Client Supplied" : null;

    const [createdItem] = await tx.insert(items).values({
      projectId,
      system: systemName,
      location: dtoolsItem.locationId ? (locationLookup.get(dtoolsItem.locationId) || null) : null,
      itemType: "Equipment",
      itemName,
      itemDescription: dtoolsItem.shortDescription || null,
      modelPartSku: dtoolsItem.partNumber || null,
      brand: dtoolsItem.brand || null,
      category: categoryParts.length > 0 ? categoryParts[0].trim() || null : null,
      vendor: dtoolsItem.supplier || null,
      whoSuppliesItem: dtoolsItem.isClientSupplied ? "Client" : null,
      qtyRequired: dtoolsItem.quantity,
      ...(original && labor.get(original)),
      costPerUnit: String(dtoolsItem.unitCost ?? dtoolsItem.msrp ?? dtoolsItem.unitPrice ?? 0),
      discount: dtoolsItem.discount ? String(dtoolsItem.discount) : null,
      extendedCost: itemCost(dtoolsItem),
      lastUpdatedStatus1: statusValue,
      inBinReady: dtoolsItem.isClientSupplied ? "N/A" : "- -",
      comments: stripHtml(dtoolsItem.description) || null,
      dtoolsItemId: dtoolsItem.id === undefined || dtoolsItem.id === null ? null : String(dtoolsItem.id),
    }).returning();
    // Keep the value referenced so type-checking catches a future schema
    // change that removes the returning clause.
    if (!createdItem) throw new Error("D-Tools item insert did not return a row");
  }
}

function snapshotValues(project: DToolsProject, baselineAt: Date) {
  return {
    dtoolsProjectId: project.id,
    baselineAt,
    lastSeenAt: new Date(),
    lastSystemState: typeof project.systemState === "string" ? project.systemState : null,
    lastStageGroup: typeof project.stageGroup === "string" ? project.stageGroup : null,
    lastStage: typeof project.stage === "string" ? project.stage : null,
    lastIsArchived: typeof project.isArchived === "boolean" ? project.isArchived : null,
    lastIsActualProject: true,
    autoImportEligible: false,
    importConsumed: false,
  };
}

async function upsertBaselineSnapshot(tx: Transaction, project: DToolsProject, baselineAt: Date): Promise<void> {
  await tx.insert(dtoolsImportBaseline)
    .values(snapshotValues(project, baselineAt))
    .onConflictDoUpdate({
      target: dtoolsImportBaseline.dtoolsProjectId,
      set: {
        lastSeenAt: new Date(),
        lastSystemState: typeof project.systemState === "string" ? project.systemState : null,
        lastStageGroup: typeof project.stageGroup === "string" ? project.stageGroup : null,
        lastStage: typeof project.stage === "string" ? project.stage : null,
        lastIsArchived: typeof project.isArchived === "boolean" ? project.isArchived : null,
        lastIsActualProject: true,
      },
    });
}

async function readSettings(tx: Transaction): Promise<any | undefined> {
  const [setting] = await tx.select()
    .from(dtoolsImportSettings)
    .where(eq(dtoolsImportSettings.id, DTOOLS_IMPORT_SETTINGS_ID));
  return setting;
}

async function ensureSettings(): Promise<any> {
  const [setting] = await db.insert(dtoolsImportSettings)
    .values({ id: DTOOLS_IMPORT_SETTINGS_ID, enabled: true })
    .onConflictDoNothing()
    .returning();
  if (setting) return setting;
  const [existing] = await db.select()
    .from(dtoolsImportSettings)
    .where(eq(dtoolsImportSettings.id, DTOOLS_IMPORT_SETTINGS_ID));
  return existing;
}

async function persistFailedRun(
  trigger: ImportTrigger,
  startedAt: Date,
  message: string,
): Promise<DToolsImportResult> {
  const completedAt = new Date();
  const [run] = await db.insert(dtoolsImportRuns).values({
    id: randomUUID(),
    trigger,
    status: "failed",
    startedAt,
    completedAt,
    error: message.slice(0, 4000),
    details: { errors: [message.slice(0, 1000)] },
  }).returning();

  if (trigger === "automatic") {
    const nextCheckAt = new Date(completedAt.getTime() + DTOOLS_IMPORT_INTERVAL_MS);
    await db.insert(dtoolsImportSettings)
      .values({
        id: DTOOLS_IMPORT_SETTINGS_ID,
        enabled: true,
        nextCheckAt,
        lastCheckedAt: completedAt,
        lastError: message.slice(0, 4000),
      })
      .onConflictDoUpdate({
        target: dtoolsImportSettings.id,
        set: {
          nextCheckAt,
          lastCheckedAt: completedAt,
          lastError: message.slice(0, 4000),
          updatedAt: completedAt,
        },
      });
  }

  return {
    status: "failed",
    trigger,
    runId: run?.id || null,
    imported: [],
    count: 0,
    projectsSeen: 0,
    candidates: 0,
    skipped: 0,
    errors: [message],
    baselineEstablished: false,
  };
}

/**
 * Shared import entry point for the manual endpoint and the automatic
 * scheduler. The advisory transaction lock prevents two server processes
 * from racing the baseline or importing the same project. Each project is a
 * nested transaction so one bad detail does not leave other projects in a
 * partially committed state.
 */
export async function runDToolsImport(options: {
  trigger: ImportTrigger;
  force?: boolean;
  dtoolsProjectIds?: string[];
  createdById?: string | null;
}): Promise<DToolsImportResult> {
  const trigger = options.trigger;
  const startedAt = new Date();
  // Feature gates are checked before configuration and, most importantly,
  // before any outbound D-Tools request. Manual imports require the D-Tools
  // master toggle; automatic imports also require its child toggle.
  if (!(await isFeatureEnabled("dtools")) ||
      (trigger === "automatic" && !options.force && !(await isFeatureEnabled("dtools_auto_import")))) {
    return {
      status: "skipped",
      trigger,
      runId: null,
      imported: [],
      count: 0,
      projectsSeen: 0,
      candidates: 0,
      skipped: 0,
      errors: [],
      baselineEstablished: false,
    };
  }
  if (!isDToolsConfigured()) {
    return persistFailedRun(trigger, startedAt, "D-Tools API key is not configured");
  }

  try {
    const result = await db.transaction(async (tx): Promise<DToolsImportResult> => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('dtools-automatic-import', 0))`);

      const settings = await readSettings(tx);
      const now = new Date();
      if (trigger === "automatic" && settings && !options.force) {
        if (!settings.enabled) {
          return {
            status: "skipped",
            trigger,
            runId: null,
            imported: [],
            count: 0,
            projectsSeen: 0,
            candidates: 0,
            skipped: 0,
            errors: [],
            baselineEstablished: Boolean(settings.baselineEstablishedAt),
          };
        }
        if (settings.nextCheckAt && new Date(settings.nextCheckAt) > now) {
          return {
            status: "skipped",
            trigger,
            runId: null,
            imported: [],
            count: 0,
            projectsSeen: 0,
            candidates: 0,
            skipped: 0,
            errors: [],
            baselineEstablished: Boolean(settings.baselineEstablishedAt),
          };
        }
      }

      const [run] = await tx.insert(dtoolsImportRuns).values({
        id: randomUUID(),
        trigger: options.force ? "manual" : trigger,
        status: "running",
        startedAt,
      }).returning();
      const dtoolsProjects = await fetchDToolsProjects();
      const projectsSeen = dtoolsProjects.length;
      const existingProjects = await tx
        .select({ dtoolsProjectId: projects.dtoolsProjectId })
        .from(projects)
        .where(sql`${projects.dtoolsProjectId} IS NOT NULL`);
      const linkedDToolsIds = new Set(
        existingProjects.map((project: any) => project.dtoolsProjectId).filter(Boolean),
      );

      const baselineRows = await tx.select().from(dtoolsImportBaseline);
      const baselineById = new Map(
        baselineRows.map((row: any) => [row.dtoolsProjectId, row]),
      );
      // Rows created by a successful manual import are consumed markers, not
      // the automatic baseline. The first automatic list must still establish
      // a complete baseline even when manual imports happened beforehand.
      const baselineEstablished = Boolean(settings?.baselineEstablishedAt);

      // The first successful list is only a baseline. This prevents turning
      // every pre-existing D-Tools record into a new local project.
      if (trigger === "automatic" && !baselineEstablished) {
        const baselineAt = new Date();
        for (const dtoolsProject of dtoolsProjects) {
          await upsertBaselineSnapshot(tx, dtoolsProject, baselineAt);
        }
        await tx.insert(dtoolsImportSettings)
          .values({
            id: DTOOLS_IMPORT_SETTINGS_ID,
            enabled: true,
            baselineEstablishedAt: baselineAt,
            lastCheckedAt: now,
            lastSuccessfulAt: now,
            nextCheckAt: new Date(now.getTime() + DTOOLS_IMPORT_INTERVAL_MS),
            lastError: null,
          })
          .onConflictDoUpdate({
            target: dtoolsImportSettings.id,
            set: {
              baselineEstablishedAt: baselineAt,
              lastCheckedAt: now,
              lastSuccessfulAt: now,
              nextCheckAt: new Date(now.getTime() + DTOOLS_IMPORT_INTERVAL_MS),
              lastError: null,
              updatedAt: now,
            },
          });
        await tx.update(dtoolsImportRuns)
          .set({
            status: "succeeded",
            completedAt: new Date(),
            projectsSeen,
            candidates: 0,
            imported: 0,
            skipped: 0,
            details: { baselineEstablished: true },
          })
          .where(eq(dtoolsImportRuns.id, run.id));
        return {
          status: "succeeded",
          trigger,
          runId: run.id,
          imported: [],
          count: 0,
          projectsSeen,
          candidates: 0,
          skipped: 0,
          errors: [],
          baselineEstablished: true,
        };
      }

      const selectedIds = options.dtoolsProjectIds
        ? new Set(options.dtoolsProjectIds)
        : null;
      const candidates = dtoolsProjects.filter((dtoolsProject) => {
        if (selectedIds && !selectedIds.has(dtoolsProject.id)) return false;
        if (linkedDToolsIds.has(dtoolsProject.id)) return false;
        if (trigger === "manual") return true;

        const prior = baselineById.get(dtoolsProject.id);
        if (prior?.importConsumed) return false;
        return !prior || prior.autoImportEligible;
      });

      const imported: Project[] = [];
      const merged: NonNullable<DToolsImportResult["merged"]> = [];
      const errors: string[] = [];
      let skipped = 0;
      const skippedProjectIds = new Set<string>();
      // SPN-050: a manual import of a project that is already here merges into it (never a duplicate).
      const mergeTargets = trigger === "manual" && selectedIds
        ? dtoolsProjects.filter((dtoolsProject) => selectedIds.has(dtoolsProject.id) && linkedDToolsIds.has(dtoolsProject.id))
        : [];
      const fetchDetail = async (dtoolsProject: DToolsProject) => {
        const detail = await fetchDToolsProjectDetail(dtoolsProject.id);
        if (!detail) {
          throw new Error(`D-Tools detail was not found for project ${dtoolsProject.id}`);
        }
        let changeOrders: DToolsChangeOrder[] = [];
        try {
          changeOrders = await fetchDToolsChangeOrders(dtoolsProject.id);
        } catch {
          console.warn(`D-Tools import: change orders unavailable for project ${dtoolsProject.id}; importing without change-order adjustments`);
        }
        return { detail, changeOrders };
      };
      for (const dtoolsProject of mergeTargets) {
        try {
          const { detail, changeOrders } = await fetchDetail(dtoolsProject);
          const [local] = await tx.select().from(projects).where(eq(projects.dtoolsProjectId, dtoolsProject.id));
          if (!local) continue;
          const report = await tx.transaction((projectTx: Transaction) =>
            mergeDToolsIntoProject(projectTx, local, dtoolsProject, detail, changeOrders, options.createdById ?? null));
          merged.push({ projectId: local.id, reportId: report.id, needsReview: report.needsReview });
        } catch (error: any) {
          errors.push(`${String(dtoolsProject.name || dtoolsProject.id)}: ${errorMessage(error)}`);
        }
      }
      for (const dtoolsProject of candidates) {
        try {
          const { detail, changeOrders } = await fetchDetail(dtoolsProject);
          // SPN-051: a materials list already attached to this job (by the job spine) takes the D-Tools lines.
          const spineTarget = await spineLinkedProjectFor(tx, dtoolsProject.id);
          if (spineTarget) {
            const report = await tx.transaction((projectTx: Transaction) =>
              mergeDToolsIntoProject(projectTx, spineTarget, dtoolsProject, detail, changeOrders, options.createdById ?? null));
            merged.push({ projectId: spineTarget.id, reportId: report.id, needsReview: report.needsReview });
            skippedProjectIds.add(dtoolsProject.id);
            continue;
          }
          const importedProject = await tx.transaction((projectTx: Transaction) =>
            insertDToolsProject(projectTx, dtoolsProject, detail, options.createdById, changeOrders),
          );
          imported.push(importedProject);
        } catch (error: any) {
          if (isDuplicateDToolsProject(error)) {
            skipped++;
            skippedProjectIds.add(dtoolsProject.id);
            continue;
          }
          errors.push(`${String(dtoolsProject.name || dtoolsProject.id)}: ${errorMessage(error)}`);
        }
      }

      const baselineAt = settings?.baselineEstablishedAt
        ? new Date(settings.baselineEstablishedAt)
        : new Date();
      if (trigger === "automatic" || imported.length > 0 || skippedProjectIds.size > 0) {
        for (const dtoolsProject of dtoolsProjects) {
          await upsertBaselineSnapshot(tx, dtoolsProject, baselineAt);
        }
      }
      if (trigger === "automatic") {
        // Mark only newly discovered/converted projects as pending. Existing
        // baseline projects remain ignored, while a detail failure stays
        // eligible for the next persisted 12-hour retry.
        const importedIds = new Set(imported.map((project) => project.dtoolsProjectId));
        for (const dtoolsProject of candidates) {
          await tx.update(dtoolsImportBaseline)
            .set({
              autoImportEligible: !importedIds.has(dtoolsProject.id) && !skippedProjectIds.has(dtoolsProject.id),
              importConsumed: importedIds.has(dtoolsProject.id) || skippedProjectIds.has(dtoolsProject.id),
            })
            .where(eq(dtoolsImportBaseline.dtoolsProjectId, dtoolsProject.id));
        }
      } else {
        const importedIds = new Set(imported.map((project) => project.dtoolsProjectId));
        for (const dtoolsProject of candidates) {
          if (!importedIds.has(dtoolsProject.id) && !skippedProjectIds.has(dtoolsProject.id)) continue;
          await tx.update(dtoolsImportBaseline)
            .set({ autoImportEligible: false, importConsumed: true })
            .where(eq(dtoolsImportBaseline.dtoolsProjectId, dtoolsProject.id));
        }
      }

      const completedAt = new Date();
      const failed = errors.length > 0;
      await tx.update(dtoolsImportRuns)
        .set({
          status: failed ? "failed" : "succeeded",
          completedAt,
          projectsSeen,
          candidates: candidates.length,
          imported: imported.length,
          skipped,
          error: failed ? errors.join("\n").slice(0, 4000) : null,
          details: { errors: errors.slice(0, 50), merged },
        })
        .where(eq(dtoolsImportRuns.id, run.id));

      if (trigger === "automatic") {
        await tx.insert(dtoolsImportSettings)
          .values({
            id: DTOOLS_IMPORT_SETTINGS_ID,
            enabled: true,
            baselineEstablishedAt: baselineAt,
            lastCheckedAt: completedAt,
            lastSuccessfulAt: failed ? null : completedAt,
            nextCheckAt: new Date(completedAt.getTime() + DTOOLS_IMPORT_INTERVAL_MS),
            lastError: failed ? errors.join("\n").slice(0, 4000) : null,
          })
          .onConflictDoUpdate({
            target: dtoolsImportSettings.id,
            set: {
              baselineEstablishedAt: baselineAt,
              lastCheckedAt: completedAt,
              ...(failed ? {} : { lastSuccessfulAt: completedAt }),
              nextCheckAt: new Date(completedAt.getTime() + DTOOLS_IMPORT_INTERVAL_MS),
              lastError: failed ? errors.join("\n").slice(0, 4000) : null,
              updatedAt: completedAt,
            },
          });
      }

      return {
        status: failed ? ("failed" as const) : ("succeeded" as const),
        trigger,
        runId: run.id,
        imported,
        count: imported.length,
        merged,
        projectsSeen,
        candidates: candidates.length,
        skipped,
        errors,
        baselineEstablished: trigger === "automatic" ? true : baselineEstablished,
      };
    });
    if (result.imported.length > 0) {
      // Checklist generation is post-commit so an AI timeout can never roll
      // back an otherwise valid D-Tools project import. The persisted failed
      // row prevents automatic retries; an editor can explicitly regenerate.
      for (const importedProject of result.imported) {
        await ensureTechnicianChecklistForProject(importedProject).catch((error) => {
          console.error(
            `D-Tools checklist generation failed for ${importedProject.id}:`,
            error instanceof Error ? error.message : error,
          );
        });
      }
      await autoMatchImportedProjects(result.imported).catch((error) => {
        // Matching is a post-commit convenience; it must never turn a
        // successfully committed project import into a retrying import.
        console.error("D-Tools import auto-match failed:", error instanceof Error ? error.message : error);
      });
    }
    return result;
  } catch (error: any) {
    return persistFailedRun(trigger, startedAt, errorMessage(error));
  }
}

export async function getDToolsImportStatus(
  schedulerEnabled: boolean,
): Promise<DToolsImportStatus> {
  const setting = await ensureSettings();
  const history = await db.select()
    .from(dtoolsImportRuns)
    .orderBy(desc(dtoolsImportRuns.startedAt))
    .limit(50);
  return {
    configured: isDToolsConfigured(),
    enabled: setting?.enabled ?? true,
    baselineEstablishedAt: setting?.baselineEstablishedAt || null,
    nextCheckAt: setting?.nextCheckAt || null,
    lastCheckedAt: setting?.lastCheckedAt || null,
    lastSuccessfulAt: setting?.lastSuccessfulAt || null,
    lastError: setting?.lastError || null,
    schedulerEnabled,
    schedulerProcessLifetimeOnly: true,
    schedulerReason: schedulerEnabled
      ? "Checks run while this production process is alive; persistent nextCheckAt enables catch-up on restart."
      : "Automatic execution is disabled outside production by default (set DTOOLS_AUTO_IMPORT_DEV=true only for deliberate development testing).",
    history,
  };
}

export async function setDToolsImportEnabled(enabled: boolean): Promise<DToolsImportStatus> {
  const now = new Date();
  await db.insert(dtoolsImportSettings)
    .values({
      id: DTOOLS_IMPORT_SETTINGS_ID,
      enabled,
      updatedAt: now,
      nextCheckAt: enabled ? now : null,
      lastError: null,
    })
    .onConflictDoUpdate({
      target: dtoolsImportSettings.id,
      set: {
        enabled,
        ...(enabled ? { nextCheckAt: now } : {}),
        updatedAt: now,
      },
    });
  return getDToolsImportStatus(
    process.env.NODE_ENV === "production" || process.env.DTOOLS_AUTO_IMPORT_DEV === "true",
  );
}
