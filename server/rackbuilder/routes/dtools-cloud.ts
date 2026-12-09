import { Router } from "express";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, devices, dtoolsCloudImports, projects, proposalImports, proposalImportComparisons } from "../db";
import { requireRole } from "../lib/auth";
import { actor, id, InputError, parse } from "../lib/proposal-common";
import { listCloudProjects, previewCloudProject } from "../lib/dtools-cloud";
import { suggestMatches } from "../lib/proposal-planner";

const router = Router();
const cloudId = (value: unknown) => id(value);
const query = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
  search: z.string().trim().max(100).optional(),
});
const importInput = z.object({
  projectId: z.string().guid(),
  expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  expectedModifiedDate: z.string().max(100).optional(),
  reimportOf: z.string().guid().optional(),
}).strict();
const output = (r: typeof proposalImports.$inferSelect, cloudProjectId: string, modifiedDate: string | null) => ({
  id: r.id, projectId: r.projectId, assetId: null, rows: r.rows, headers: r.headers, warnings: r.warnings,
  planRevision: r.planRevision, ...(r.doc ? { doc: r.doc } : {}), unplaced: r.unplaced, rackId: r.rackId,
  source: { provider: "dtools-cloud" as const, projectId: cloudProjectId, modifiedDate },
});

router.post("/dtools-cloud/connection-test", requireRole("manage"), async (_req, res) => {
  try {
    await listCloudProjects(1, 1);
    res.json({ connected: true });
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    res.json({ connected: false, error: e.message });
  }
});
router.get("/dtools-cloud/projects", requireRole("view"), async (req, res) => {
  const input = parse(query, req.query);
  res.json(await listCloudProjects(input.page, input.pageSize, input.search));
});
router.get("/dtools-cloud/projects/:id/preview", requireRole("view"), async (req, res) => {
  const preview = await previewCloudProject(cloudId(req.params.id));
  res.json({ project: preview.project, rows: preview.rows, warnings: preview.warnings,
    modifiedDate: preview.modifiedDate, fingerprint: preview.fingerprint });
});
router.post("/dtools-cloud/projects/:id/import", requireRole("edit"), async (req, res) => {
  const remoteId = cloudId(req.params.id);
  const input = parse(importInput, req.body);
  const [localProject] = await db.select().from(projects)
    .where(and(eq(projects.id, input.projectId), eq(projects.archived, false)));
  if (!localProject) throw new InputError("Active local project not found", 404);
  const preview = await previewCloudProject(remoteId);
  if (input.expectedFingerprint !== preview.fingerprint)
    throw new InputError("Cloud equipment changed; refresh and review the preview before importing", 409);
  if (!preview.rows.length && !input.reimportOf)
    throw new InputError("No importable equipment found in this Cloud project; use explicit re-import to review removals", 422);
  if (input.expectedModifiedDate !== undefined && input.expectedModifiedDate !== preview.modifiedDate)
    throw new InputError("Cloud project changed; refresh the preview before importing", 409);
  const result = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`cloud-${input.projectId}-${remoteId}`}))`);
    const [existing] = await tx.select().from(dtoolsCloudImports).where(and(
      eq(dtoolsCloudImports.projectId, input.projectId),
      eq(dtoolsCloudImports.cloudProjectId, remoteId),
      eq(dtoolsCloudImports.fingerprint, preview.fingerprint)));
    if (existing) {
      const [same] = await tx.select().from(proposalImports).where(eq(proposalImports.id, existing.importId));
      if (!same) throw new InputError("Prior Cloud import unavailable", 409);
      return same;
    }
    const [prior] = await tx.select().from(dtoolsCloudImports).where(and(
      eq(dtoolsCloudImports.projectId, input.projectId),
      eq(dtoolsCloudImports.cloudProjectId, remoteId))).limit(1);
    if (prior && !input.reimportOf) throw new InputError("Cloud project was imported before. Select the existing import for explicit re-import comparison.", 409);
    if (!prior && input.reimportOf) throw new InputError("No previous Cloud import to compare", 409);
    if (input.reimportOf) {
      const [source] = await tx.select().from(dtoolsCloudImports).where(and(
        eq(dtoolsCloudImports.importId, input.reimportOf),
        eq(dtoolsCloudImports.projectId, input.projectId),
        eq(dtoolsCloudImports.cloudProjectId, remoteId)));
      if (!source) throw new InputError("Prior import does not belong to this Cloud project", 409);
      const [pending] = await tx.select().from(proposalImportComparisons)
        .where(eq(proposalImportComparisons.candidateImportId, source.importId));
      if (pending?.status === "pending") throw new InputError("Resolve the previous import comparison first", 409);
    }
    const catalog = await tx.select().from(devices).where(eq(devices.archived, false));
    const [created] = await tx.insert(proposalImports).values({
      ownerId: actor(req).id, projectId: input.projectId, assetId: null,
      rows: suggestMatches(preview.rows, catalog), headers: [],
      warnings: input.reimportOf
        ? [...preview.warnings, "Cloud re-import differences require explicit review; previous rack/layout remains untouched."]
        : preview.warnings,
    }).returning();
    await tx.insert(dtoolsCloudImports).values({
      importId: created.id, projectId: input.projectId, cloudProjectId: remoteId,
      fingerprint: preview.fingerprint, modifiedDate: preview.modifiedDate,
    });
    if (input.reimportOf)
      await tx.insert(proposalImportComparisons).values({
        sourceImportId: input.reimportOf, candidateImportId: created.id,
      });
    return created;
  });
  const [source] = await db.select().from(dtoolsCloudImports).where(eq(dtoolsCloudImports.importId, result.id));
  if (!source) throw new InputError("Cloud import source unavailable", 409);
  res.json(output(result, remoteId, source.modifiedDate));
});
export default router;