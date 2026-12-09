import { Router } from "express";
import { and, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import sharp from "sharp";
import { db, projects, projectRacks, rackVersions, assets, artworkJobs } from "../db";
import { requireRole } from "../lib/auth";
import { InputError } from "../lib/proposal-common";
import { logger } from "../lib/logger";
import { readAsset } from "../lib/private-assets";
import { renderExportPdf, type ExportRack } from "../lib/export-pdf";
import type { RackDoc } from "../lib/version-policy";
import type { DeviceSnapshot } from "../lib/snapshot-validation";
import type { Finding } from "../lib/validation";

const router = Router();
const inputSchema = z.object({
  audience: z.enum(["client", "technician"]),
  racks: z.array(z.object({ rackId: z.string().guid(), version: z.number().int().positive() }).strict()).min(1).max(100),
}).strict();
// Snapshots copied from the app point at /api/assets/<id>/content; new ones at /api/rackbuilder/assets/<id>/content.
const assetPath = /^\/api\/(?:rackbuilder\/)?assets\/([0-9a-f-]{36})\/content$/i;

router.post("/projects/:id/export.pdf", requireRole("view"), async (req, res) => {
  const projectId = z.string().guid().safeParse(req.params.id);
  const parsed = inputSchema.safeParse(req.body);
  if (!projectId.success || !parsed.success) throw new InputError("Select a valid project, audience and saved rack versions", 400);
  const input = parsed.data;
  if (new Set(input.racks.map(r => r.rackId)).size !== input.racks.length) throw new InputError("Select each rack only once", 400);
  const [project] = await db.select().from(projects).where(and(eq(projects.id, projectId.data), eq(projects.archived, false)));
  if (!project) throw new InputError("Project not found", 404);
  const owned = await db.select().from(projectRacks).where(and(eq(projectRacks.projectId, project.id),
    inArray(projectRacks.id, input.racks.map(r => r.rackId))));
  if (owned.length !== input.racks.length) throw new InputError("A selected rack does not belong to this project", 404);
  const saved = await db.select().from(rackVersions).where(or(...input.racks.map(r =>
    and(eq(rackVersions.rackId, r.rackId), eq(rackVersions.version, r.version)))));
  const racks: ExportRack[] = input.racks.map(selection => {
    const v = saved.find(row => row.rackId === selection.rackId && row.version === selection.version);
    if (!v) throw new InputError("A selected saved version was not found", 404);
    return {
      doc: v.doc as RackDoc, snapshots: v.deviceSnapshots as DeviceSnapshot[],
      findings: v.findings as Finding[], version: v.version, createdAt: v.createdAt,
      approvedAt: v.approvedAt, unverifiedDraft: v.unverifiedDraft,
      approvedVersion: owned.find(r => r.id === v.rackId)!.approvedVersion,
    };
  });

  // Artwork URLs are pinned to version snapshots. Never fetch arbitrary URLs or expose
  // unaccepted AI previews: only accepted output objects are eligible for embedding.
  const ids = [...new Set(racks.flatMap(r => r.snapshots.flatMap(s => {
    const match = s.artworkUrl?.match(assetPath);
    return match ? [match[1]] : [];
  })))];
  if (ids.length) {
    const approved = await db.select({ asset: assets, accepted: artworkJobs.accepted })
      .from(assets).innerJoin(artworkJobs, eq(artworkJobs.outputAssetId, assets.id))
      .where(inArray(assets.id, ids));
    const imageMap = new Map<string, Uint8Array>();
    for (const row of approved) {
      if (!row.accepted || row.asset.status !== "ready" || !row.asset.contentType.startsWith("image/")) continue;
      try {
        const bytes = await readAsset(row.asset);
        imageMap.set(row.asset.id, await sharp(bytes, { limitInputPixels: 25_000_000 })
          .resize({ width: 480, height: 120, fit: "inside", withoutEnlargement: true }).png().toBuffer());
      } catch (err) {
        logger.warn({ err, assetId: row.asset.id }, "Saved artwork unavailable; schematic face used");
      }
    }
    for (const r of racks) r.artwork = new Map(r.snapshots.flatMap(s => {
      const id = s.artworkUrl?.match(assetPath)?.[1];
      const image = id && imageMap.get(id);
      return image ? [[s.id, image] as const] : [];
    }));
  }
  const bytes = await renderExportPdf({
    name: project.name, clientName: project.clientName, status: project.status,
    revision: project.revision, notes: project.notes, racks,
  }, input.audience);
  const filename = `${project.name.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 70) || "project"}-${input.audience}-racks.pdf`;
  res.set({ "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}"`,
    "Content-Length": String(bytes.length), "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
  res.send(Buffer.from(bytes));
});

export default router;