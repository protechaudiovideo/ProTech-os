import { randomUUID } from "node:crypto";
import type { Express } from "express4";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { FIELD_HISTORY, isFieldHistory } from "./field-history";
import { items, packageItemLinks, packageSyncLog } from "@shared/schema/projects";
import { isAuthenticated } from "./replit_integrations/auth";

const pair = z.object({
  packageId: z.string().trim().min(1).max(255),
  projectItemId: z.string().min(1).max(100),
}).strict();
const filters = z.object({
  projectId: z.string().min(1).max(100).optional(),
  decision: z.enum(["matched", "unmatched", "ambiguous", "applied", "skipped", "no_mapping"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

export function registerPackageSyncRoutes(app: Express, database = db) {
  for (const action of ["link", "unlink"] as const) {
    app.post(`/api/internal/package-item-links/${action}`, isAuthenticated, async (req, res) => {
      const parsed = pair.safeParse(req.body);
      const actorId = ((req as any).user as { id?: string } | undefined)?.id;
      if (!parsed.success) return void res.status(400).json({ message: "Invalid package/item pair" });
      if (!actorId) return void res.status(401).json({ message: "Authentication required" });
      try {
        const result = await database.transaction(async tx => {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('package-sync-links')::bigint)`);
          const [item] = await tx.select({ id: items.id, projectId: items.projectId }).from(items).where(eq(items.id, parsed.data.projectItemId));
          if (!item) return false;
          if (await isFieldHistory(tx, { projectId: item.projectId }, true)) return "history";
          if (action === "link") await tx.insert(packageItemLinks).values({ ...parsed.data, setBy: actorId }).onConflictDoNothing();
          else {
            const removed = await tx.delete(packageItemLinks).where(and(
              eq(packageItemLinks.packageId, parsed.data.packageId),
              eq(packageItemLinks.projectItemId, parsed.data.projectItemId))).returning();
            if (removed.length) await tx.insert(packageSyncLog).values({
              ...parsed.data, projectId: item.projectId, runId: randomUUID(), trigger: "manual-unlink",
              decision: "skipped", reason: "Link removed. Require a new explicit link before syncing this package.",
            });
          }
          return true;
        });
        if (result === "history") return void res.status(409).json({ message: FIELD_HISTORY });
        res.status(result ? 200 : 404).json({ success: result });
      } catch { res.status(500).json({ message: "Could not update package link" }); }
    });
  }
  app.get("/api/internal/package-item-links", isAuthenticated, async (req, res) => {
    const parsed = filters.safeParse(req.query);
    if (!parsed.success) return void res.status(400).json({ message: "Invalid filters" });
    try {
      const { projectId, limit, offset } = parsed.data;
      const rows = await database.select({ link: packageItemLinks }).from(packageItemLinks)
        .innerJoin(items, eq(items.id, packageItemLinks.projectItemId))
        .where(projectId ? eq(items.projectId, projectId) : undefined)
        .orderBy(packageItemLinks.packageId, packageItemLinks.projectItemId).limit(limit).offset(offset);
      res.json({ data: rows.map(row => row.link), limit, offset, hasMore: rows.length === limit });
    } catch { res.status(500).json({ message: "Could not read package links" }); }
  });
  app.get("/api/internal/package-sync-log", isAuthenticated, async (req, res) => {
    const parsed = filters.safeParse(req.query);
    if (!parsed.success) return void res.status(400).json({ message: "Invalid filters" });
    try {
      const { projectId, decision, limit, offset } = parsed.data;
      const rows = await database.select().from(packageSyncLog).where(and(
        projectId ? eq(packageSyncLog.projectId, projectId) : undefined,
        decision ? eq(packageSyncLog.decision, decision) : undefined))
        .orderBy(desc(packageSyncLog.createdAt), packageSyncLog.id).limit(limit).offset(offset);
      res.json({ data: rows, limit, offset, hasMore: rows.length === limit });
    } catch { res.status(500).json({ message: "Could not read package sync log" }); }
  });
}
