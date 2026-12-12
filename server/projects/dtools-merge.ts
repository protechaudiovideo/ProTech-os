// D-Tools import merge and difference report (plan 5.1, SPN-050..054).
// A D-Tools project is keyed on its D-Tools project id: importing it again MERGES into the job's existing
// materials list instead of creating a second one, and every import or merge stores a difference report:
// lines missing here, extra here, or with a different quantity, and units vs rows on both sides ("26 of 27
// rows imported", one line of 4 vs four lines of 1).
// What the merge does by itself, and only to lines nobody has touched yet (no status beyond Not Ordered,
// nothing ordered, taken, staged or installed):
//   - missing lines are added;
//   - a changed quantity is applied;
//   - a line that came from D-Tools and is no longer there drops to quantity 0 (hidden, never deleted).
// Everything else is listed "to review" and the report is not reconciled until a person marks it so.
// Purchasing (plan 5.4) requires the latest report to be reconciled: isProjectReconciled().
import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { dtoolsDiffReports, items, projects, type DToolsDiffReport, type Item, type Project } from "@shared/schema/projects";
import { db } from "./db";
import type { DToolsChangeOrder, DToolsItem, DToolsProject, DToolsProjectDetail } from "./dtools";
import { insertDToolsItems, selectImportableDToolsItems } from "./dtools-import";

type Transaction = any;

export type DiffKind = "same" | "missing" | "extra" | "changed";
export type DiffAction = "none" | "added" | "updated_qty" | "dropped" | "needs_review";

export interface DiffLine {
  key: string;
  label: string;
  kind: DiffKind;
  action: DiffAction;
  dtools: { rows: number; units: number };
  local: { rows: number; units: number; itemIds: string[] };
  note?: string;
}

export interface DiffSummary {
  dtoolsRows: number;
  dtoolsUnits: number;
  localRows: number;
  localUnits: number;
  missing: number;
  extra: number;
  changed: number;
  added: number;
  updated: number;
  dropped: number;
  needsReview: number;
}

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const dtoolsName = (i: DToolsItem) => (i.brand && i.model ? `${i.brand} ${i.model}` : i.name || "");
const dtoolsKey = (i: DToolsItem) => norm(i.partNumber) || norm(dtoolsName(i));
const localKey = (i: Pick<Item, "modelPartSku" | "itemName">) => norm(i.modelPartSku) || norm(i.itemName);

const UNTOUCHED_STATUSES = new Set(["", "-", "- -", "not ordered"]);
/** A line nobody has acted on: safe for the merge to change. */
export function isUntouched(i: Pick<Item, "lastUpdatedStatus1" | "qtyOrdered" | "qtyFromLocker" | "installed" | "inBinReady" | "qtyStaged" | "qtyInstalled">) {
  return UNTOUCHED_STATUSES.has(norm(i.lastUpdatedStatus1))
    && !Number(i.qtyOrdered || 0) && !Number(i.qtyFromLocker || 0)
    && norm(i.installed) !== "yes" && !["yes", "taken"].includes(norm(i.inBinReady))
    && !Number(i.qtyStaged || 0) && !Number(i.qtyInstalled || 0);
}

/** Local rows that count: not "[Add ..." placeholders and not Returned. */
function countedLocal(rows: Item[]) {
  return rows.filter((i) => !(i.itemName ?? "").startsWith("[Add ") && norm(i.lastUpdatedStatus1) !== "returned");
}

interface Group { key: string; nameKey: string; label: string; dtools: DToolsItem[]; local: Item[] }

/**
 * Pure comparison of D-Tools lines with local rows, grouped by product (part number, else brand + model / name),
 * so one line of 4 equals four lines of 1. A D-Tools group with no part-number match falls back to the name.
 */
export function compareDToolsLines(dtoolsLines: DToolsItem[], localRows: Item[]): Group[] {
  const groups = new Map<string, Group>();
  for (const d of dtoolsLines) {
    const key = dtoolsKey(d);
    const g = groups.get(key) ?? { key, nameKey: norm(dtoolsName(d)), label: dtoolsName(d) || d.partNumber || "Unnamed line", dtools: [], local: [] };
    g.dtools.push(d);
    groups.set(key, g);
  }
  const unmatched: Item[] = [];
  for (const l of countedLocal(localRows)) {
    const g = groups.get(localKey(l)) ?? groups.get(norm(l.itemName));
    if (g) g.local.push(l);
    else unmatched.push(l);
  }
  for (const l of unmatched) {
    // Same product under a different key (e.g. a hand-made row without the part number).
    const g = [...groups.values()].find((x) => x.dtools.length && x.nameKey && x.nameKey === norm(l.itemName));
    if (g) { g.local.push(l); continue; }
    const key = `local:${localKey(l)}`;
    const lg = groups.get(key) ?? { key, nameKey: norm(l.itemName), label: l.itemName || l.modelPartSku || "Unnamed line", dtools: [], local: [] };
    lg.local.push(l);
    groups.set(key, lg);
  }
  return [...groups.values()];
}

const units = (rows: Array<{ qtyRequired?: number | null; quantity?: number }>) => rows.reduce((t, r) => t + Number(("quantity" in r ? r.quantity : r.qtyRequired) ?? 0), 0);

/** Decides what the merge does with each group (pure). */
export function planMerge(groups: Group[]): DiffLine[] {
  return groups.map((g) => {
    const dUnits = g.dtools.reduce((t, d) => t + Number(d.quantity || 0), 0);
    const lUnits = units(g.local);
    const liveLocal = g.local.filter((l) => Number(l.qtyRequired ?? 0) > 0);
    const base = {
      key: g.key, label: g.label,
      dtools: { rows: g.dtools.length, units: dUnits },
      local: { rows: liveLocal.length, units: lUnits, itemIds: g.local.map((l) => l.id) },
    };
    const allUntouched = g.local.every(isUntouched);
    if (!g.dtools.length) {
      if (lUnits === 0) return { ...base, kind: "same", action: "none" } as DiffLine;
      const fromDTools = g.local.every((l) => l.dtoolsItemId);
      return allUntouched && fromDTools
        ? { ...base, kind: "extra", action: "dropped", note: "Removed in D-Tools; quantity set to 0 (the row is kept)." }
        : { ...base, kind: "extra", action: "needs_review", note: fromDTools ? "Removed in D-Tools but already in progress here." : "Not in D-Tools (added here)." };
    }
    if (!g.local.length) return { ...base, kind: "missing", action: "added", note: "Added from D-Tools." };
    if (dUnits === lUnits) return { ...base, kind: "same", action: "none" };
    return allUntouched
      ? { ...base, kind: "changed", action: "updated_qty", note: `Quantity changed in D-Tools (${lUnits} → ${dUnits}).` }
      : { ...base, kind: "changed", action: "needs_review", note: `D-Tools has ${dUnits}, this list has ${lUnits}, and the line is already in progress.` };
  });
}

export function summarize(lines: DiffLine[]): DiffSummary {
  const count = (f: (l: DiffLine) => boolean) => lines.filter(f).length;
  return {
    dtoolsRows: lines.reduce((t, l) => t + l.dtools.rows, 0),
    dtoolsUnits: lines.reduce((t, l) => t + l.dtools.units, 0),
    localRows: lines.reduce((t, l) => t + l.local.rows, 0),
    localUnits: lines.reduce((t, l) => t + l.local.units, 0),
    missing: count((l) => l.kind === "missing"),
    extra: count((l) => l.kind === "extra"),
    changed: count((l) => l.kind === "changed"),
    added: count((l) => l.action === "added"),
    updated: count((l) => l.action === "updated_qty"),
    dropped: count((l) => l.action === "dropped"),
    needsReview: count((l) => l.action === "needs_review"),
  };
}

function signatureOf(lines: DiffLine[]) {
  const review = lines.filter((l) => l.action === "needs_review").map((l) => [l.key, l.kind, l.dtools.units, l.local.units]).sort();
  return createHash("sha256").update(JSON.stringify(review)).digest("hex");
}

/** Spreads a new total over untouched rows: earlier rows keep theirs, later ones drop to 0, extra goes on the first. */
function redistribute(rows: Item[], target: number): Array<{ id: string; qty: number }> {
  let left = target;
  const out = rows.map((r) => {
    const q = Math.min(Number(r.qtyRequired ?? 0), left);
    left -= q;
    return { id: r.id, qty: q };
  });
  if (left > 0 && out.length) out[0]!.qty += left;
  return out.filter((o, i) => o.qty !== Number(rows[i]!.qtyRequired ?? 0));
}

/**
 * Stores the difference report for a project after an import or merge. The report is reconciled by itself
 * when nothing needs a person, or when the same differences were already reconciled before.
 */
export async function recordDToolsDiff(
  tx: Transaction,
  project: Pick<Project, "id" | "dtoolsProjectId">,
  dtoolsLines: DToolsItem[],
  opts: { trigger: "import" | "merge"; createdById: string | null; lines?: DiffLine[] },
): Promise<DToolsDiffReport> {
  const lines = opts.lines ?? planMerge(compareDToolsLines(dtoolsLines, await tx.select().from(items).where(eq(items.projectId, project.id))));
  const summary = summarize(lines);
  const signature = signatureOf(lines);
  const [previous] = await tx.select().from(dtoolsDiffReports).where(eq(dtoolsDiffReports.projectId, project.id)).orderBy(desc(dtoolsDiffReports.createdAt)).limit(1);
  let reconciled: { at: Date | null; byId: string | null; byName: string | null } = { at: null, byId: null, byName: null };
  if (summary.needsReview === 0) reconciled = { at: new Date(), byId: null, byName: "Nothing to review" };
  else if (previous?.reconciledAt && previous.signature === signature) {
    reconciled = { at: previous.reconciledAt, byId: previous.reconciledById, byName: previous.reconciledByName };
  }
  const [row] = await tx.insert(dtoolsDiffReports).values({
    projectId: project.id, dtoolsProjectId: project.dtoolsProjectId, trigger: opts.trigger, summary, lines,
    signature, needsReview: summary.needsReview, reconciledAt: reconciled.at, reconciledById: reconciled.byId, reconciledByName: reconciled.byName,
    createdById: opts.createdById,
  }).returning();
  return row;
}

/** Merges D-Tools lines into an existing project (in a transaction) and stores the report. */
export async function mergeDToolsIntoProject(
  tx: Transaction,
  project: Project,
  dtoolsProject: Pick<DToolsProject, "id" | "number">,
  detail: DToolsProjectDetail,
  changeOrders: DToolsChangeOrder[],
  createdById: string | null,
): Promise<DToolsDiffReport> {
  const selected = selectImportableDToolsItems(detail.items || [], changeOrders);
  const localRows: Item[] = await tx.select().from(items).where(eq(items.projectId, project.id));
  const groups = compareDToolsLines(selected, localRows);
  const lines = planMerge(groups);
  const now = new Date();
  for (const [i, line] of lines.entries()) {
    const g = groups[i]!;
    if (line.action === "added") await insertDToolsItems(tx, project.id, detail, g.dtools);
    else if (line.action === "updated_qty") {
      for (const change of redistribute(g.local, line.dtools.units)) {
        await tx.update(items).set({ qtyRequired: change.qty, updatedAt: now }).where(eq(items.id, change.id));
      }
    } else if (line.action === "dropped") {
      for (const l of g.local) await tx.update(items).set({ qtyRequired: 0, updatedAt: now }).where(eq(items.id, l.id));
    }
  }
  await tx.update(projects).set({
    dtoolsProjectId: dtoolsProject.id,
    dtoolsProjectNumber: typeof dtoolsProject.number === "string" ? dtoolsProject.number : project.dtoolsProjectNumber,
    dtoolsLastSyncAt: now,
    updatedAt: now,
  }).where(eq(projects.id, project.id));
  return recordDToolsDiff(tx, { id: project.id, dtoolsProjectId: dtoolsProject.id }, selected, { trigger: "merge", createdById, lines });
}

/**
 * The local project a D-Tools project should merge into when it was never imported by id: one linked to
 * the job (core project) that carries this D-Tools id (SPN-051: Emil/Olivia duplicates).
 */
export async function spineLinkedProjectFor(tx: Transaction, dtoolsProjectId: string): Promise<Project | null> {
  const rows = await tx.select({ p: projects }).from(projects)
    .innerJoin(sql`core.projects cp`, sql`cp.id = ${projects.coreProjectId}`)
    .where(and(sql`cp.dtools_id = ${dtoolsProjectId}`, sql`${projects.dtoolsProjectId} IS NULL`))
    .orderBy(projects.createdAt).limit(2);
  return rows.length === 1 ? rows[0].p : null;
}

export async function latestDToolsDiff(projectId: string, database: typeof db = db): Promise<DToolsDiffReport | null> {
  const [row] = await database.select().from(dtoolsDiffReports).where(eq(dtoolsDiffReports.projectId, projectId)).orderBy(desc(dtoolsDiffReports.createdAt)).limit(1);
  return row ?? null;
}

/** Purchasing gate (plan 5.4): the project's latest D-Tools difference report is reconciled. */
export async function isProjectReconciled(projectId: string, database: typeof db = db): Promise<boolean> {
  return !!(await latestDToolsDiff(projectId, database))?.reconciledAt;
}

/** A person marks the latest report reconciled. */
export async function reconcileDToolsDiff(projectId: string, by: { id: string; name: string }, database: typeof db = db) {
  const latest = await latestDToolsDiff(projectId, database);
  if (!latest) return null;
  const [row] = await database.update(dtoolsDiffReports).set({ reconciledAt: new Date(), reconciledById: by.id, reconciledByName: by.name })
    .where(eq(dtoolsDiffReports.id, latest.id)).returning();
  return row;
}
