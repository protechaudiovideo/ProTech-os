import type { Express, RequestHandler, Request, Response } from "express4";
import type { User } from "@shared/schema/inventory";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { db } from "../db";
import { projectInventoryDeductions as deductions, projectDeductionFlags, items, folders, locations, projectWebhookSchema } from "@shared/schema/inventory";
import { projectDeductionSchema, deductionLinkSchema, deductionListSchema, deductionFlagListSchema } from "@shared/inventory/project-deductions";
import { DeductionNotFound, receiveProjectDeduction, retryProjectDeduction, linkProjectItem, lockProjectItem, reservedConflictBlock } from "./project-deductions";
import { ProjectFlagNotFound, ProjectEventConflict, listProjectDeductionFlags, resolveProjectDeductionFlag } from "./project-deduction-flags";
import { projectDeductionRevertMode } from "./project-deduction-mode";
import { conflictTitle, mountEvidence } from "./reserved-conflict-presentation";
import { parseReservedNoteIds, readProjectReservedNotes } from "./project-reserved-notes";
import { sendTestGavinAlert } from "./gavin-alert-outbox";
import { isInternalProjectsKey } from "../projects-key";
import { FIELD_HISTORY, isFieldHistory } from "../../projects/field-history";

function failure(res: Response, error: unknown) {
  if (error instanceof DeductionNotFound || error instanceof ProjectFlagNotFound) return res.status(404).json({ message: error.message });
  if (error instanceof ProjectEventConflict) return res.status(409).json({ message: error.message });
  // Never log API keys, request bodies or integration secrets.
  console.error("Projects deduction failed", error instanceof Error ? error.name : "UnknownError");
  return res.status(500).json({ message: "Projects deduction failed; retry the same projectItemId safely." });
}
const writer: RequestHandler = (req, res, next) => {
  if ((req as Request & { user: User }).user.role === "viewer") return res.status(403).json({ message: "Write access required" });
  next();
};
const requireProjectsKey: RequestHandler = (req, res, next) => {
  const expected = process.env.PROJECTS_API_KEY;
  // ProTech OS: the Projects module's in-process key (projects-key.ts) is accepted too.
  if (isInternalProjectsKey(req.headers["x-api-key"])) return next();
  if (!expected || req.headers["x-api-key"] !== expected) {
    return res.status(401).json({ message: "Unauthorized: Invalid or missing API key" });
  }
  next();
};

export function registerProjectDeductionRoutes(app: Express, requireAuth: RequestHandler) {
  app.post("/api/integrations/projects/alerts/test", requireProjectsKey, async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const result = await sendTestGavinAlert();
      return res.status(result.status === "failed" ? 502 : 200).json(result);
    } catch {
      return res.status(502).json({ status: "failed", error: "Test webhook request failed" });
    }
  });

  // @mcp inventory_project_reserved_notes
  app.get("/api/integrations/projects/reserved-notes", requireProjectsKey, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const ids = parseReservedNoteIds(req.query.itemIds);
    if (!ids) return res.status(400).json({ message: "itemIds must be a comma-separated list of 1 to 200 Projects item IDs." });
    try { return res.json({ notes: await readProjectReservedNotes(ids) }); }
    catch {
      console.error("Could not read Projects reserved notes");
      return res.status(500).json({ message: "Could not read Projects reserved notes." });
    }
  });

  // Legacy status deliveries can be delayed or replayed and cannot establish
  // a line's source or staging state. Keep the review signals for older clients.
  // @mcp inventory_sync_project_item
  app.post("/api/integrations/projects/webhook", async (req, res) => {
    if (!process.env.PROJECTS_API_KEY || req.headers["x-api-key"] !== process.env.PROJECTS_API_KEY) {
      return res.status(401).json({ success: false, message: "Unauthorized: Invalid or missing API key" });
    }
    const parsed = projectWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: "Invalid request body",
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const input = parsed.data;
    const acknowledge = () => res.json({
      success: true,
      action: "no_action",
      stockChanged: false,
      reason: "managed_in_projects",
      details: { projectName: input.projectName, itemName: input.itemName },
    });
    try {
      const blocked = await db.transaction(async tx => {
        if (input.projectId && await isFieldHistory(tx, { projectId: input.projectId }, true))
          throw new ProjectEventConflict(FIELD_HISTORY);
        // This older route also accepts a name-only event. Do not let that
        // fallback replay a historical line against today's stock.
        if (!input.itemId && (await tx.execute(sql`
          select 1 from projects.projects p join projects.items i on i.project_id=p.id
          where p.history_of_id is not null and lower(trim(p.name))=lower(trim(${input.projectName}))
            and lower(trim(i.item_name))=lower(trim(${input.itemName})) limit 1`)).rowCount)
          throw new ProjectEventConflict(FIELD_HISTORY);
        const pending = input.itemId ? [{ projectItemId: input.itemId }] : await tx.select({
          projectItemId: projectDeductionFlags.projectItemId,
        }).from(projectDeductionFlags).where(and(
          eq(projectDeductionFlags.kind, "reserved_conflict"), sql`${projectDeductionFlags.resolvedAt} IS NULL`,
          sql`LOWER(${projectDeductionFlags.details}->>'projectName') = LOWER(${input.projectName})`,
          sql`LOWER(${projectDeductionFlags.details}->>'itemName') = LOWER(${input.itemName})`,
        )).orderBy(projectDeductionFlags.projectItemId);
        for (const line of pending) {
          await lockProjectItem(tx, line.projectItemId);
          const conflict = await reservedConflictBlock(tx, line.projectItemId);
          if (conflict) return conflict;
        }
      });
      if (blocked) return res.json({ success: true, action: "needs_review", ...blocked, stockChanged: false });
      const [target] = await db.select({ item: items, folderName: folders.name, locationName: locations.name }).from(items)
        .innerJoin(folders, eq(items.folderId, folders.id))
        .innerJoin(locations, eq(folders.locationId, locations.id))
        .where(input.itemId ? eq(items.sourceItemId, input.itemId) : and(
          sql`LOWER(TRIM(${locations.name})) = 'projects'`,
          sql`LOWER(${folders.name}) = LOWER(${input.projectName})`,
          sql`LOWER(${items.name}) = LOWER(${input.itemName})`,
        )).limit(1);
      if (!target || target.locationName.trim().toLowerCase() !== "projects") return acknowledge();
      const otherProject = target.folderName.trim().toLowerCase() !== input.projectName.trim().toLowerCase();
      const consumesUnknown = target.item.originFolderId === null &&
        (["Van", "On-Site"].includes(input.status) ||
          (typeof target.item.quantity === "number" && input.quantity < target.item.quantity));
      if (!otherProject && !consumesUnknown) return acknowledge();
      return res.json({
        success: true, action: "needs_review", stockChanged: false,
        title: otherProject ? conflictTitle([mountEvidence(target.item)]) : "Under review: origin unknown",
        reason: otherProject ? "reserved for another project" : "under_review_origin_unknown",
        details: {
          itemId: target.item.id, reservedProjectName: target.folderName,
          requestingProject: input.projectName, description: `reserved for ${target.folderName}`,
          stockChanged: false, reassigned: false,
        },
      });
    } catch (error) { return failure(res, error); }
  });

  // This is independent of the legacy /webhook handler.
  app.post("/api/integrations/projects/deduct", requireProjectsKey, async (req, res) => {
    const parsed = projectDeductionSchema.safeParse(req.body);
    if (!parsed.success) {
      const issues = parsed.error.issues.flatMap(issue => {
        const fields = issue.code === "unrecognized_keys" ? issue.keys : [issue.path.join(".") || "$body"];
        return fields.map(field => ({ field, message: issue.message }));
      });
      return res.status(400).json({
        message: `Invalid request body: ${issues.map(issue => `${issue.field}: ${issue.message}`).join("; ")}`,
        errors: parsed.error.flatten().fieldErrors,
        issues,
      });
    }
    try { return res.json(await receiveProjectDeduction(parsed.data)); }
    catch (error) { return failure(res, error); }
  });

  app.get("/api/integrations/projects/deductions", requireAuth, async (req, res) => {
    const parsed = deductionListSchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ message: "Invalid filters" });
    const filters = parsed.data;
    const conditions = [];
    if (filters.result) conditions.push(eq(deductions.result, filters.result));
    if (filters.projectId) conditions.push(eq(deductions.projectId, filters.projectId));
    if (filters.projectName) conditions.push(sql`LOWER(${deductions.projectName}) = LOWER(${filters.projectName})`);
    if (filters.project) conditions.push(or(
      eq(deductions.projectId, filters.project),
      sql`LOWER(${deductions.projectName}) = LOWER(${filters.project})`,
    )!);
    try {
      const rows = await db.select().from(deductions).where(and(...conditions))
        .orderBy(desc(deductions.createdAt), desc(deductions.id)).limit(filters.limit).offset(filters.offset);
      return res.json({ deductions: rows, limit: filters.limit, offset: filters.offset, revertMode: projectDeductionRevertMode() });
    } catch (error) { return failure(res, error); }
  });

  app.post("/api/integrations/projects/deductions/:projectItemId/retry", requireAuth, writer, async (req, res) => {
    const id = req.params.projectItemId;
    if (!id || id.length > 500) return res.status(400).json({ message: "Invalid projectItemId" });
    try {
      return res.json(await retryProjectDeduction(id));
    } catch (error) { return failure(res, error); }
  });

  app.post("/api/integrations/projects/links", requireAuth, writer, async (req, res) => {
    const parsed = deductionLinkSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid link" });
    const user = (req as Request & { user: User }).user;
    try {
      return res.json(await linkProjectItem(parsed.data.projectItemId, parsed.data.inventoryItemId, user.name, user.id));
    } catch (error) { return failure(res, error); }
  });

  app.get("/api/integrations/projects/deduction-flags", requireAuth, async (req, res) => {
    const parsed = deductionFlagListSchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ message: "Invalid flag filters" });
    try { return res.json({ flags: await listProjectDeductionFlags(parsed.data), ...parsed.data }); }
    catch (error) { return failure(res, error); }
  });
  app.post("/api/integrations/projects/deduction-flags/:flagId/resolve", requireAuth, writer, async (req, res) => {
    if (!req.params.flagId || req.params.flagId.length > 200) return res.status(400).json({ message: "Invalid flagId" });
    try {
      return res.json(await resolveProjectDeductionFlag(req.params.flagId, (req as Request & { user: User }).user.id));
    } catch (error) { return failure(res, error); }
  });
}
