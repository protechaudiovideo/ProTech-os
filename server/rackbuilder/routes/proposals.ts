import { randomUUID } from "node:crypto";
import { Router } from "express";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, devices, projects, projectRacks, rackVersions, proposalImports, dtoolsCloudImports, changeNotifications, proposalMappingPresets, proposalImportComparisons } from "../db";
import { z } from "zod";
import { CreateProposalImportBody, PlanProposalRackBody, CommitProposalRackBody, PlaceProposalTrayItemBody, type ProposalRow } from "../api-zod";
import { requireRole } from "../lib/auth";
import { actor, id, parse, InputError } from "../lib/proposal-common";
import { ownedAsset, readAsset } from "../lib/private-assets";
import { parseSpreadsheetWithHeaders, pdfText, extractPdfRows } from "../lib/proposal-parsing";
import { suggestMatches, planRack } from "../lib/proposal-planner";
import { inspectDoc, snapshot, type DeviceSnapshot } from "../lib/rack-snapshots";
import { inspectCapturedDoc } from "../lib/snapshot-validation";
import { afterRackChangeStatus, type RackDoc } from "../lib/version-policy";
import { reserveAiCall } from "../lib/ai-limits";
import { assertComparisonRows, minimumPlaced, resolveComparison, snapshotComparisonRows } from "../lib/proposal-comparison";

const router = Router();
const mappingSchema = z.object({
  manufacturer: z.string().min(1).max(200).optional(), model: z.string().min(1).max(200).optional(),
  quantity: z.string().min(1).max(200).optional(), location: z.string().min(1).max(200).optional(),
}).strict().refine(m => !!m.model, "Map the required Model column")
  .refine(m => new Set(Object.values(m)).size === Object.values(m).length, "Columns must be distinct");
const presetInput = z.object({ name: z.string().trim().min(1).max(100), mapping: mappingSchema }).strict();
const comparisonDecision = z.object({ rowId: z.string().min(1).max(200), sourceRowId: z.string().min(1).max(200).nullable() }).strict();
const comparedRowInput = z.object({
  id: z.string().min(1).max(200), manufacturer: z.string().max(200), model: z.string().trim().min(1).max(200),
  quantity: z.number().int().min(1).max(500), location: z.string().max(200),
}).strict();
const comparisonOut = async (candidateId: string) => {
  const [comparison] = await db.select().from(proposalImportComparisons).where(eq(proposalImportComparisons.candidateImportId, candidateId));
  if (!comparison) throw new InputError("Comparison not found", 404);
  const [source] = await db.select().from(proposalImports).where(eq(proposalImports.id, comparison.sourceImportId));
  const [candidate] = await db.select().from(proposalImports).where(eq(proposalImports.id, comparison.candidateImportId));
  if (!source || !candidate) throw new InputError("Comparison imports not found", 404);
  return { source: out(source), candidate: out(candidate), status: comparison.status, decisions: comparison.decisions,
    minimums: minimumPlaced(source.rows as ProposalRow[], source.unplaced as { id: string; quantity: number }[], !!source.rackId) };
};
router.get("/proposal-mapping-presets", requireRole("view"), async (req, res) => {
  res.json(await db.select().from(proposalMappingPresets).where(eq(proposalMappingPresets.ownerId, actor(req).id)));
});
router.post("/proposal-mapping-presets", requireRole("edit"), async (req, res) => {
  const input = parse(presetInput, req.body);
  const [existing] = await db.select().from(proposalMappingPresets).where(and(eq(proposalMappingPresets.ownerId, actor(req).id), eq(proposalMappingPresets.name, input.name)));
  if (existing) throw new InputError("A preset already has this name", 409);
  const [result] = await db.insert(proposalMappingPresets).values({ ...input, ownerId: actor(req).id }).returning();
  res.json(result);
});
router.put("/proposal-mapping-presets/:id", requireRole("edit"), async (req, res) => {
  const input = parse(presetInput, req.body);
  const [existing] = await db.select().from(proposalMappingPresets).where(and(eq(proposalMappingPresets.id, id(req.params.id)), eq(proposalMappingPresets.ownerId, actor(req).id)));
  if (!existing) throw new InputError("Preset not found", 404);
  const [conflict] = await db.select().from(proposalMappingPresets).where(and(eq(proposalMappingPresets.ownerId, actor(req).id), eq(proposalMappingPresets.name, input.name)));
  if (conflict && conflict.id !== existing.id) throw new InputError("A preset already has this name", 409);
  const [result] = await db.update(proposalMappingPresets).set({ ...input, updatedAt: new Date() }).where(eq(proposalMappingPresets.id, existing.id)).returning();
  res.json(result);
});
router.delete("/proposal-mapping-presets/:id", requireRole("edit"), async (req, res) => {
  const deleted = await db.delete(proposalMappingPresets).where(and(eq(proposalMappingPresets.id, id(req.params.id)), eq(proposalMappingPresets.ownerId, actor(req).id))).returning();
  if (!deleted.length) throw new InputError("Preset not found", 404);
  res.sendStatus(204);
});
const out = (r: typeof proposalImports.$inferSelect, cloud?: typeof dtoolsCloudImports.$inferSelect) => ({
  id: r.id, projectId: r.projectId, assetId: r.assetId, rows: r.rows, headers: r.headers, warnings: r.warnings,
  planRevision: r.planRevision, ...(r.doc ? { doc: r.doc } : {}), unplaced: r.unplaced, rackId: r.rackId,
  ...(cloud ? { source: { provider: "dtools-cloud", projectId: cloud.cloudProjectId, modifiedDate: cloud.modifiedDate } } : {}),
});
let pdfBusy = false;
router.post("/proposal-imports", requireRole("edit"), async (req, res) => {
  const input = parse(CreateProposalImportBody.strict(), req.body);
  const a = await ownedAsset(input.assetId, actor(req).id);
  if (a.status !== "ready") throw new InputError("Complete upload verification first");
  if (!["text/csv", "application/pdf", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"].includes(a.contentType))
    throw new InputError("Proposal must be CSV, XLSX or text PDF");
  const [project] = await db.select().from(projects).where(and(eq(projects.id, input.projectId), eq(projects.archived, false)));
  if (!project) throw new InputError("Project not found", 404);
  const result = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`import-${actor(req).id}-${input.assetId}-${input.projectId}`}))`);
    const [old] = await tx.select().from(proposalImports).where(and(eq(proposalImports.ownerId, actor(req).id),
      eq(proposalImports.assetId, input.assetId), eq(proposalImports.projectId, input.projectId)));
    if (old) return old;
    const bytes = await readAsset(a);
    let rows: ProposalRow[];
    let headers: string[] = [];
    if (a.contentType === "application/pdf") {
      if (pdfBusy) throw new InputError("PDF extraction busy; retry shortly", 429);
      pdfBusy = true;
      try {
        const text = await pdfText(bytes);
        await reserveAiCall(actor(req).id, "pdf");
        rows = await extractPdfRows(text);
      } finally { pdfBusy = false; }
    } else {
      const parsed = await parseSpreadsheetWithHeaders(bytes, a.contentType, input.mapping);
      rows = parsed.rows;
      headers = parsed.headers;
    }
    if (!rows.length) throw new InputError("No equipment found; use an equipment-only CSV/XLSX export");
    const catalog = await db.select().from(devices).where(eq(devices.archived, false));
    const [created] = await tx.insert(proposalImports).values({
      ownerId: actor(req).id, projectId: input.projectId, assetId: a.id, rows: suggestMatches(rows, catalog), headers,
      warnings: a.contentType === "application/pdf" ? ["AI-extracted PDF: verify every model and quantity against the original. Prices ignored."] : ["Prices ignored. Review exact matches, quantities and locations before planning."],
    }).returning();
    return created;
  });
  res.json(out(result));
});
router.get("/proposal-imports/:id", requireRole("view"), async (req, res) => {
  const [r] = await db.select().from(proposalImports).where(eq(proposalImports.id, id(req.params.id)));
  if (!r) throw new InputError("Import not found", 404);
  const [cloud] = await db.select().from(dtoolsCloudImports).where(eq(dtoolsCloudImports.importId, r.id));
  res.json(out(r, cloud));
});
router.get("/projects/:id/proposal-imports", requireRole("view"), async (req, res) => {
  const imports = await db.select().from(proposalImports).where(eq(proposalImports.projectId, id(req.params.id))).limit(100);
  const cloud = imports.length ? await db.select().from(dtoolsCloudImports)
    .where(inArray(dtoolsCloudImports.importId, imports.map(r => r.id))) : [];
  const byId = new Map(cloud.map(row => [row.importId, row]));
  res.json(imports.map(r => out(r, byId.get(r.id))));
});
router.post("/proposal-imports/:id/reimport", requireRole("edit"), async (req, res) => {
  const sourceId = id(req.params.id);
  const input = parse(z.object({ assetId: z.string().guid(), mapping: mappingSchema.optional() }).strict(), req.body);
  const [source] = await db.select().from(proposalImports).where(eq(proposalImports.id, sourceId));
  if (!source) throw new InputError("Prior import not found", 404);
  const [sourceComparison] = await db.select().from(proposalImportComparisons).where(eq(proposalImportComparisons.candidateImportId, sourceId));
  if (sourceComparison?.status === "pending") throw new InputError("Review the prior import's comparison first", 409);
  const [project] = await db.select().from(projects).where(and(eq(projects.id, source.projectId), eq(projects.archived, false)));
  if (!project) throw new InputError("Active project not found", 404);
  if (source.assetId === input.assetId) throw new InputError("Choose a new file to compare");
  const asset = await ownedAsset(input.assetId, actor(req).id);
  if (asset.status !== "ready") throw new InputError("Complete upload verification first");
  if (!["text/csv", "application/pdf", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"].includes(asset.contentType))
    throw new InputError("Proposal must be CSV, XLSX or text PDF");
  const result = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`import-${actor(req).id}-${input.assetId}-${source.projectId}`}))`);
    const [existing] = await tx.select().from(proposalImports).where(and(eq(proposalImports.assetId, input.assetId),
      eq(proposalImports.ownerId, actor(req).id), eq(proposalImports.projectId, source.projectId)));
    if (existing) {
      const [comparison] = await tx.select().from(proposalImportComparisons).where(and(eq(proposalImportComparisons.candidateImportId, existing.id), eq(proposalImportComparisons.sourceImportId, sourceId)));
      if (!comparison) throw new InputError("This file was already imported outside this comparison", 409);
      return existing.id;
    }
    const bytes = await readAsset(asset);
    let rows: ProposalRow[], headers: string[] = [];
    if (asset.contentType === "application/pdf") {
      if (pdfBusy) throw new InputError("PDF extraction busy; retry shortly", 429);
      pdfBusy = true;
      try { const text = await pdfText(bytes); await reserveAiCall(actor(req).id, "pdf"); rows = await extractPdfRows(text); }
      finally { pdfBusy = false; }
    } else {
      const parsed = await parseSpreadsheetWithHeaders(bytes, asset.contentType, input.mapping, true);
      rows = parsed.rows; headers = parsed.headers;
    }
    const catalog = await tx.select().from(devices).where(eq(devices.archived, false));
    const [candidate] = await tx.insert(proposalImports).values({
      ownerId: actor(req).id, projectId: source.projectId, assetId: asset.id, rows: suggestMatches(rows, catalog), headers,
      warnings: ["Re-import comparison pending: review every addition, change and removal before planning a new rack."],
    }).returning();
    await tx.insert(proposalImportComparisons).values({ sourceImportId: sourceId, candidateImportId: candidate.id });
    return candidate.id;
  });
  res.json(await comparisonOut(result));
});
router.get("/proposal-imports/:id/comparison", requireRole("view"), async (req, res) => {
  const candidateId = id(req.params.id);
  const [comparison] = await db.select().from(proposalImportComparisons).where(eq(proposalImportComparisons.candidateImportId, candidateId));
  res.json(comparison ? await comparisonOut(candidateId) : null);
});
router.post("/proposal-imports/:id/comparison/resolve", requireRole("edit"), async (req, res) => {
  const candidateId = id(req.params.id);
  const input = parse(z.object({ decisions: comparisonDecision.array().max(500), removedIds: z.string().min(1).max(200).array().max(500),
    rows: comparedRowInput.array().max(500).optional() }).strict(), req.body);
  await db.transaction(async tx => {
    const [comparison] = await tx.select().from(proposalImportComparisons).where(eq(proposalImportComparisons.candidateImportId, candidateId)).for("update");
    if (!comparison) throw new InputError("Comparison not found", 404);
    if (comparison.status === "resolved") throw new InputError("Comparison was already resolved", 409);
    const [source] = await tx.select().from(proposalImports).where(eq(proposalImports.id, comparison.sourceImportId));
    const [candidate] = await tx.select().from(proposalImports).where(eq(proposalImports.id, candidateId)).for("update");
    if (!source || !candidate || candidate.rackId || candidate.planRevision) throw new InputError("Comparison changed; reload", 409);
    const original = candidate.rows as ProposalRow[];
    if (input.rows && (input.rows.length !== original.length || new Set(input.rows.map(row => row.id)).size !== original.length ||
      input.rows.some(row => !original.some(prior => prior.id === row.id))))
      throw new InputError("Compared row IDs changed; upload a new file", 409);
    const submitted = original.map(row => {
      const updated = input.rows?.find(item => item.id === row.id);
      if (!updated) return row;
      const sameModel = row.manufacturer === updated.manufacturer && row.model === updated.model;
      return { ...row, ...updated, deviceId: sameModel ? row.deviceId : null,
        matchReason: sameModel ? row.matchReason : "Edited model — select a library match" };
    });
    const rows = resolveComparison(source.rows as ProposalRow[], submitted,
      minimumPlaced(source.rows as ProposalRow[], source.unplaced as { id: string; quantity: number }[], !!source.rackId),
      input.decisions, input.removedIds);
    await tx.update(proposalImports).set({ rows, warnings: ["Re-import differences explicitly reviewed. Prior rack and its versions remain untouched."] }).where(eq(proposalImports.id, candidate.id));
    await tx.update(proposalImportComparisons).set({ status: "resolved", decisions: input.decisions, confirmedRows: snapshotComparisonRows(rows) }).where(eq(proposalImportComparisons.id, comparison.id));
  });
  res.json(await comparisonOut(candidateId));
});
router.post("/proposal-imports/:id/comparison/reopen", requireRole("edit"), async (req, res) => {
  const candidateId = id(req.params.id);
  await db.transaction(async tx => {
    const [comparison] = await tx.select().from(proposalImportComparisons).where(eq(proposalImportComparisons.candidateImportId, candidateId)).for("update");
    if (!comparison) throw new InputError("Comparison not found", 404);
    const [candidate] = await tx.select().from(proposalImports).where(eq(proposalImports.id, candidateId)).for("update");
    if (!candidate || candidate.rackId) throw new InputError("A saved rack cannot be re-reviewed; compare another file", 409);
    await tx.update(proposalImports).set({ doc: null, snapshots: null, unplaced: [], planRevision: candidate.planRevision + 1 })
      .where(eq(proposalImports.id, candidateId));
    await tx.update(proposalImportComparisons).set({ status: "pending", decisions: null, confirmedRows: null })
      .where(eq(proposalImportComparisons.id, comparison.id));
  });
  res.json(await comparisonOut(candidateId));
});
router.post("/proposal-imports/:id/plan", requireRole("edit"), async (req, res) => {
  const input = parse(PlanProposalRackBody.strict(), req.body);
  const importId = id(req.params.id);
  const result = await db.transaction(async tx => {
    const [r] = await tx.select().from(proposalImports).where(eq(proposalImports.id, importId)).for("update");
    if (!r) throw new InputError("Import not found", 404);
    const [cloud] = await tx.select().from(dtoolsCloudImports).where(eq(dtoolsCloudImports.importId, importId));
    if (cloud) {
      const sourceIds = (r.rows as ProposalRow[]).map(row => row.id);
      if (input.rows.length !== sourceIds.length ||
        new Set(input.rows.map(row => row.id)).size !== sourceIds.length ||
        input.rows.some(row => !sourceIds.includes(row.id)))
        throw new InputError("Cloud line identities changed; refresh the import before planning", 409);
    }
    const [comparison] = await tx.select().from(proposalImportComparisons).where(eq(proposalImportComparisons.candidateImportId, importId));
    if (comparison?.status === "pending") throw new InputError("Review re-import changes before generating a rack", 409);
    if (comparison?.status === "resolved") {
      assertComparisonRows(input.rows, comparison.confirmedRows);
      const [source] = await tx.select().from(proposalImports).where(eq(proposalImports.id, comparison.sourceImportId));
      if (!source || !comparison.decisions) throw new InputError("Comparison source unavailable", 409);
      const sourceRows = source.rows as ProposalRow[];
      const paired = comparison.decisions.flatMap(d => d.sourceRowId ? [d.sourceRowId] : []);
      resolveComparison(sourceRows, input.rows,
        minimumPlaced(sourceRows, source.unplaced as { id: string; quantity: number }[], !!source.rackId),
        comparison.decisions, sourceRows.map(row => row.id).filter(rowId => !paired.includes(rowId)));
    }
    if (r.rackId) throw new InputError("Already committed; edit the saved rack instead", 409);
    const catalog = await db.select().from(devices);
    const plan = planRack(input, catalog, randomUUID());
    const used = new Set(plan.doc.devices.map(d => d.modelId));
    const captured = inspectCapturedDoc(plan.doc, catalog.filter(d => used.has(d.id)).map(snapshot));
    const [updated] = await tx.update(proposalImports).set({
      rows: input.rows, doc: plan.doc, unplaced: plan.unplaced, snapshots: captured.snapshots, planRevision: r.planRevision + 1,
    }).where(eq(proposalImports.id, r.id)).returning();
    return updated;
  });
  res.json(out(result));
});
router.post("/proposal-imports/:id/commit", requireRole("edit"), async (req, res) => {
  const input = parse(CommitProposalRackBody.strict(), req.body);
  const importId = id(req.params.id);
  const result = await db.transaction(async tx => {
    const [r] = await tx.select().from(proposalImports).where(eq(proposalImports.id, importId)).for("update");
    if (!r) throw new InputError("Import not found", 404);
    if (r.rackId) return r; // transport retries cannot create a second rack
    const [comparison] = await tx.select().from(proposalImportComparisons).where(eq(proposalImportComparisons.candidateImportId, importId));
    if (comparison) {
      if (comparison.status !== "resolved" || !comparison.decisions) throw new InputError("Review re-import changes before saving", 409);
      assertComparisonRows(r.rows as ProposalRow[], comparison.confirmedRows);
      const [source] = await tx.select().from(proposalImports).where(eq(proposalImports.id, comparison.sourceImportId)).for("update");
      if (!source) throw new InputError("Comparison source unavailable", 409);
      const sourceRows = source.rows as ProposalRow[];
      const paired = comparison.decisions.flatMap(d => d.sourceRowId ? [d.sourceRowId] : []);
      resolveComparison(sourceRows, r.rows as ProposalRow[],
        minimumPlaced(sourceRows, source.unplaced as { id: string; quantity: number }[], !!source.rackId),
        comparison.decisions, sourceRows.map(row => row.id).filter(rowId => !paired.includes(rowId)));
    }
    if (r.planRevision !== input.planRevision || !r.doc || !r.snapshots) throw new InputError("Plan changed; review latest preview", 409);
    const [p] = await tx.select().from(projects).where(and(eq(projects.id, r.projectId), eq(projects.archived, false))).for("update");
    if (!p) throw new InputError("Active project not found", 404);
    const doc = r.doc as RackDoc;
    const inspected = inspectCapturedDoc(doc, r.snapshots as DeviceSnapshot[]);
    const [rack] = await tx.insert(projectRacks).values({ projectId: p.id }).returning();
    await tx.insert(rackVersions).values({
      rackId: rack.id, version: 1, doc, deviceSnapshots: inspected.snapshots,
      totals: inspected.totals, findings: inspected.findings, unverifiedDraft: !inspected.valid,
      actorId: actor(req).id, actorEmail: actor(req).email, source: "person",
    });
    await tx.update(projects).set({ revision: p.revision + 1, status: afterRackChangeStatus(p.status), updatedAt: new Date() }).where(eq(projects.id, p.id));
    const [updated] = await tx.update(proposalImports).set({ rackId: rack.id }).where(eq(proposalImports.id, r.id)).returning();
    return updated;
  });
  res.json(out(result));
});
router.post("/proposal-imports/:id/place", requireRole("edit"), async (req, res) => {
  const input = parse(PlaceProposalTrayItemBody.strict(), req.body);
  const importId = id(req.params.id);
  const result = await db.transaction(async tx => {
    const [r] = await tx.select().from(proposalImports).where(eq(proposalImports.id, importId)).for("update");
    if (!r?.rackId) throw new InputError("Commit the imported rack before placing tray equipment", 409);
    const [rack] = await tx.select().from(projectRacks).where(eq(projectRacks.id, r.rackId)).for("update");
    if (!rack || rack.currentVersion !== input.expectedVersion) throw new InputError("Rack changed; reload before placing", 409);
    const [project] = await tx.select().from(projects).where(and(eq(projects.id, r.projectId), eq(projects.archived, false))).for("update");
    if (!project) throw new InputError("Active project not found", 404);
    const tray = r.unplaced as (ProposalRow & { reason: string })[];
    const row = tray.find(item => item.id === input.rowId);
    if (!row || row.quantity < input.quantity) throw new InputError("Tray quantity is no longer available", 409);
    const [device] = await tx.select().from(devices).where(and(eq(devices.id, input.deviceId), eq(devices.archived, false)));
    if (!device || device.rackMountable !== true || device.ru === null || !Number.isInteger(device.ru) ||
      device.ru <= 0 || device.depthIn === null || device.depthIn <= 0 || device.width !== "full")
      throw new InputError("Choose a rack-mountable full-width library device with confirmed whole RU and depth");
    const [head] = await tx.select().from(rackVersions).where(and(eq(rackVersions.rackId, rack.id), eq(rackVersions.version, rack.currentVersion)));
    const doc = structuredClone(head.doc) as RackDoc;
    const addedIds = new Set<string>();
    for (let n = 0; n < input.quantity; n++) {
      const placementId = randomUUID(); addedIds.add(placementId);
      doc.devices.push({ id: placementId, modelId: device.id, name: `${device.manufacturer} ${device.model}`.slice(0, 200), uBottom: input.uBottom + n * device.ru });
    }
    if (doc.devices.length > 500) throw new InputError("Rack maximum 500 placements");
    const inspected = await inspectDoc(doc, head.deviceSnapshots as DeviceSnapshot[]);
    if (inspected.findings.some(f => f.severity === "error" && f.code !== "unverified_device" && f.placementIds.some(p => addedIds.has(p))))
      throw new InputError("Placement overlaps, exceeds rack dimensions, or fails rack validation");
    const nextVersion = rack.currentVersion + 1;
    await tx.insert(rackVersions).values({
      rackId: rack.id, version: nextVersion, doc, deviceSnapshots: inspected.snapshots, totals: inspected.totals,
      findings: inspected.findings, unverifiedDraft: !inspected.valid,
      actorId: actor(req).id, actorEmail: actor(req).email, source: "person",
    });
    await tx.update(projectRacks).set({ currentVersion: nextVersion }).where(eq(projectRacks.id, rack.id));
    await tx.update(projects).set({ revision: project.revision + 1, status: afterRackChangeStatus(project.status), updatedAt: new Date() }).where(eq(projects.id, project.id));
    if (rack.approvedVersion !== null) await tx.insert(changeNotifications).values({
      projectId: project.id, rackId: rack.id, version: nextVersion, approvedVersion: rack.approvedVersion,
      actorId: actor(req).id, actorEmail: actor(req).email,
    });
    const remaining = tray.flatMap(item => item.id !== row.id ? [item] : item.quantity > input.quantity ? [{ ...item, quantity: item.quantity - input.quantity }] : []);
    const [updated] = await tx.update(proposalImports).set({ unplaced: remaining }).where(eq(proposalImports.id, r.id)).returning();
    return updated;
  });
  res.json(out(result));
});
export default router;