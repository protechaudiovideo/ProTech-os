import { Router } from "express";
import { and, eq, ilike, or, desc } from "drizzle-orm";
import { z } from "zod";
import { db, projects, projectRacks, rackVersions, changeNotifications } from "../db";
import {
  CreateProjectBody, UpdateProjectBody, DuplicateProjectBody, SetProjectStatusBody,
  RestoreRackVersionBody, ApproveRackBody,
} from "../api-zod";
import { requireRole, type AuthedRequest } from "../lib/auth";
import { inspectDoc, type DeviceSnapshot } from "../lib/rack-snapshots";
import { inspectCapturedDoc } from "../lib/snapshot-validation";
import { saveInput, emptySummary, mergeSummary, nextVersion, afterRackChangeStatus, duplicatedProjectStatus, type Summary } from "../lib/version-policy";
import type { Finding } from "../lib/validation";

const router = Router();
const user = (req: unknown) => (req as AuthedRequest).localUser;
const uuid = z.string().guid();
const idOk = (id: unknown) => uuid.safeParse(id).success;
const bad = (res: any, parsed: z.ZodSafeParseResult<any>) =>
  res.status(400).json({ error: "Invalid input", details: parsed.success ? undefined : parsed.error.flatten() });
const conflict = { error: "Stale revision/version; reload before editing" };
const missing = { error: "Resource not found" };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Project = typeof projects.$inferSelect;
type Rack = typeof projectRacks.$inferSelect;
type Version = typeof rackVersions.$inferSelect;
const versionOut = (v: Version, _r: Rack) => ({ ...v, approved: v.approvedAt !== null });
async function rackOut(tx: Tx | typeof db, rack: Rack) {
  const [head] = await tx.select().from(rackVersions).where(and(eq(rackVersions.rackId, rack.id), eq(rackVersions.version, rack.currentVersion)));
  if (!head) throw new Error("Rack head missing");
  return { ...rack, current: versionOut(head, rack) };
}
async function projectOut(tx: Tx | typeof db, project: Project) {
  const racks = await tx.select().from(projectRacks).where(eq(projectRacks.projectId, project.id)).orderBy(projectRacks.id);
  const result = await Promise.all(racks.map(r => rackOut(tx, r)));
  const totals = result.reduce((acc, r) => mergeSummary(acc, r.current.totals as Summary), emptySummary());
  return { ...project, racks: result, totals };
}
async function getActiveProject(tx: Tx | typeof db, id: string, lock = false) {
  const query = tx.select().from(projects).where(and(eq(projects.id, id), eq(projects.archived, false)));
  const [row] = lock ? await query.for("update") : await query;
  return row;
}
async function getActiveRack(tx: Tx, id: string) {
  const [rack] = await tx.select().from(projectRacks).where(eq(projectRacks.id, id)).for("update");
  if (!rack) return undefined;
  const project = await getActiveProject(tx, rack.projectId, true);
  return project ? { rack, project } : undefined;
}
async function record(tx: Tx, rack: Rack, doc: z.infer<typeof saveInput>["doc"], actor: ReturnType<typeof user>,
  unverifiedDraft: boolean, previous: DeviceSnapshot[] = []) {
  const inspected = await inspectDoc(doc, previous);
  if (!inspected.valid && !unverifiedDraft) return { error: "Invalid placements require unverifiedDraft: true", findings: inspected.findings };
  const [v] = await tx.insert(rackVersions).values({
    rackId: rack.id, version: rack.currentVersion, doc, deviceSnapshots: inspected.snapshots,
    findings: inspected.findings, totals: inspected.totals, unverifiedDraft,
    actorId: actor.id, actorEmail: actor.email, source: "person",
  }).returning();
  return { value: v };
}

router.get("/projects", requireRole("view"), async (req, res) => {
  if (req.query.q !== undefined && (typeof req.query.q !== "string" || req.query.q.length > 100))
    return res.status(400).json({ error: "Invalid search" });
  if (req.query.archived !== undefined && !["true", "false"].includes(String(req.query.archived)))
    return res.status(400).json({ error: "Invalid archived filter" });
  const q = (req.query.q as string | undefined)?.trim();
  const rows = await db.select().from(projects).where(and(eq(projects.archived, req.query.archived === "true"),
    q ? or(ilike(projects.name, `%${q}%`), ilike(projects.clientName, `%${q}%`),
      ilike(projects.jobAddress, `%${q}%`), ilike(projects.dtoolsProjectNumber, `%${q}%`)) : undefined))
    .orderBy(desc(projects.updatedAt)).limit(200);
  return res.json(await Promise.all(rows.map(p => projectOut(db, p))));
});
router.post("/projects", requireRole("edit"), async (req, res) => {
  const parsed = CreateProjectBody.strict().safeParse(req.body);
  if (!parsed.success) return bad(res, parsed);
  const [p] = await db.insert(projects).values(parsed.data).returning();
  return res.status(201).json(await projectOut(db, p));
});
router.get("/projects/:id", requireRole("view"), async (req, res) => {
  if (!idOk(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const p = await getActiveProject(db, req.params.id as string);
  return p ? res.json(await projectOut(db, p)) : res.status(404).json(missing);
});
router.patch("/projects/:id", requireRole("edit"), async (req, res) => {
  if (!idOk(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const parsed = UpdateProjectBody.strict().safeParse(req.body);
  if (!parsed.success) return bad(res, parsed);
  const { expectedRevision, ...fields } = parsed.data;
  if (!Object.keys(fields).length) return res.status(400).json({ error: "Empty update" });
  const [p] = await db.update(projects).set({ ...fields, revision: expectedRevision + 1, updatedAt: new Date() })
    .where(and(eq(projects.id, req.params.id as string), eq(projects.archived, false), eq(projects.revision, expectedRevision))).returning();
  if (!p) return res.status(409).json(conflict);
  return res.json(await projectOut(db, p));
});
router.delete("/projects/:id", requireRole("manage"), async (req, res) => {
  const rev = z.coerce.number().int().min(1).safeParse(req.query.expectedRevision);
  if (!idOk(req.params.id) || !rev.success) return res.status(400).json({ error: "Invalid id or expectedRevision" });
  const [p] = await db.update(projects).set({ archived: true, revision: rev.data + 1, updatedAt: new Date() })
    .where(and(eq(projects.id, req.params.id as string), eq(projects.archived, false), eq(projects.revision, rev.data))).returning();
  return p ? res.status(204).end() : res.status(409).json(conflict);
});
router.post("/projects/:id/duplicate", requireRole("edit"), async (req, res) => {
  if (!idOk(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const parsed = DuplicateProjectBody.strict().safeParse(req.body);
  if (!parsed.success) return bad(res, parsed);
  const result = await db.transaction(async tx => {
    const original = await getActiveProject(tx, req.params.id as string, true);
    if (!original) return null;
    const [copy] = await tx.insert(projects).values({
      name: parsed.data.name, clientName: original.clientName, jobAddress: original.jobAddress,
      dtoolsProjectNumber: original.dtoolsProjectNumber, notes: original.notes,
      // A copy is a new design, never a legally approved/as-built continuation.
      status: duplicatedProjectStatus(original.status),
    }).returning();
    const racks = await tx.select().from(projectRacks).where(eq(projectRacks.projectId, original.id));
    for (const rack of racks) {
      const [v] = await tx.select().from(rackVersions).where(and(eq(rackVersions.rackId, rack.id), eq(rackVersions.version, rack.currentVersion)));
      if (!v) throw new Error("Rack head missing");
      const [newRack] = await tx.insert(projectRacks).values({ projectId: copy.id }).returning();
      await tx.insert(rackVersions).values({
        rackId: newRack.id, version: 1, doc: v.doc, deviceSnapshots: v.deviceSnapshots,
        findings: v.findings, totals: v.totals, unverifiedDraft: v.unverifiedDraft,
        actorId: user(req).id, actorEmail: user(req).email, source: "person",
      });
    }
    return projectOut(tx, copy);
  });
  return result ? res.status(201).json(result) : res.status(404).json(missing);
});
router.put("/projects/:id/status", requireRole("manage"), async (req, res) => {
  if (!idOk(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const parsed = SetProjectStatusBody.strict().safeParse(req.body);
  if (!parsed.success) return bad(res, parsed);
  const result = await db.transaction(async tx => {
    const p = await getActiveProject(tx, req.params.id as string, true);
    if (!p) return { status: 404, data: missing };
    if (p.revision !== parsed.data.expectedRevision) return { status: 409, data: conflict };
    const racks = await tx.select().from(projectRacks).where(eq(projectRacks.projectId, p.id));
    if (parsed.data.status === "approved") {
      if (!racks.length) return { status: 409, data: { error: "At least one approved rack is required" } };
      for (const rack of racks) {
        const [v] = await tx.select().from(rackVersions).where(and(eq(rackVersions.rackId, rack.id), eq(rackVersions.version, rack.currentVersion)));
        if (!v || rack.approvedVersion !== rack.currentVersion || v.unverifiedDraft ||
          (v.findings as Finding[]).some(f => f.severity === "error"))
          return { status: 409, data: { error: "Every rack must have its current error-free verified version approved" } };
      }
    }
    const [updated] = await tx.update(projects).set({ status: parsed.data.status, revision: p.revision + 1, updatedAt: new Date() })
      .where(eq(projects.id, p.id)).returning();
    return { status: 200, data: await projectOut(tx, updated) };
  });
  return res.status(result.status).json(result.data);
});
router.post("/projects/:id/racks", requireRole("edit"), async (req, res) => {
  if (!idOk(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const parsed = saveInput.safeParse(req.body);
  if (!parsed.success) return bad(res, parsed);
  if (parsed.data.expectedVersion !== 0) return res.status(409).json(conflict);
  const result = await db.transaction(async tx => {
    const p = await getActiveProject(tx, req.params.id as string, true);
    if (!p) return { status: 404, data: missing };
    const inspected = await inspectDoc(parsed.data.doc);
    if (!inspected.valid && !parsed.data.unverifiedDraft)
      return { status: 422, data: { error: "Invalid placements require unverifiedDraft: true", findings: inspected.findings } };
    const [rack] = await tx.insert(projectRacks).values({ projectId: p.id }).returning();
    await tx.insert(rackVersions).values({
      rackId: rack.id, version: 1, doc: parsed.data.doc, deviceSnapshots: inspected.snapshots,
      findings: inspected.findings, totals: inspected.totals, unverifiedDraft: parsed.data.unverifiedDraft,
      actorId: user(req).id, actorEmail: user(req).email, source: "person",
    });
    await tx.update(projects).set({ revision: p.revision + 1, status: afterRackChangeStatus(p.status), updatedAt: new Date() }).where(eq(projects.id, p.id));
    return { status: 201, data: await rackOut(tx, rack) };
  });
  return res.status(result.status).json(result.data);
});
router.get("/racks/:id", requireRole("view"), async (req, res) => {
  if (!idOk(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const [rack] = await db.select().from(projectRacks).innerJoin(projects, eq(projects.id, projectRacks.projectId))
    .where(and(eq(projectRacks.id, req.params.id as string), eq(projects.archived, false)));
  return rack ? res.json(await rackOut(db, rack.project_racks)) : res.status(404).json(missing);
});
router.put("/racks/:id", requireRole("edit"), async (req, res) => {
  if (!idOk(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const parsed = saveInput.safeParse(req.body);
  if (!parsed.success || (parsed.success && parsed.data.expectedVersion < 1)) return res.status(400).json({ error: "Invalid save input" });
  const result = await db.transaction(async tx => {
    const pair = await getActiveRack(tx, req.params.id as string);
    if (!pair) return { status: 404, data: missing };
    const { rack, project } = pair;
    const version = nextVersion(rack.currentVersion, parsed.data.expectedVersion);
    if (version === null) return { status: 409, data: conflict };
    const [head] = await tx.select().from(rackVersions).where(and(eq(rackVersions.rackId, rack.id), eq(rackVersions.version, rack.currentVersion)));
    const nextRack = { ...rack, currentVersion: version };
    const result = await record(tx, nextRack, parsed.data.doc, user(req), parsed.data.unverifiedDraft, head.deviceSnapshots as DeviceSnapshot[]);
    if (!result.value) return { status: 422, data: result };
    await tx.update(projectRacks).set({ currentVersion: nextRack.currentVersion }).where(eq(projectRacks.id, rack.id));
    await tx.update(projects).set({ revision: project.revision + 1, status: afterRackChangeStatus(project.status), updatedAt: new Date() }).where(eq(projects.id, project.id));
    if (rack.approvedVersion !== null) await tx.insert(changeNotifications).values({
      projectId: project.id, rackId: rack.id, version: nextRack.currentVersion, approvedVersion: rack.approvedVersion,
      actorId: user(req).id, actorEmail: user(req).email,
    });
    return { status: 200, data: await rackOut(tx, nextRack) };
  });
  return res.status(result.status).json(result.data);
});
router.get("/racks/:id/versions", requireRole("view"), async (req, res) => {
  if (!idOk(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const [pair] = await db.select().from(projectRacks).innerJoin(projects, eq(projects.id, projectRacks.projectId))
    .where(and(eq(projectRacks.id, req.params.id as string), eq(projects.archived, false)));
  if (!pair) return res.status(404).json(missing);
  const rows = await db.select().from(rackVersions).where(eq(rackVersions.rackId, pair.project_racks.id)).orderBy(desc(rackVersions.version));
  return res.json(rows.map(v => versionOut(v, pair.project_racks)));
});
router.get("/racks/:id/versions/:version", requireRole("view"), async (req, res) => {
  const number = z.coerce.number().int().min(1).safeParse(req.params.version);
  if (!idOk(req.params.id) || !number.success) return res.status(400).json({ error: "Invalid id/version" });
  const [pair] = await db.select().from(projectRacks).innerJoin(projects, eq(projects.id, projectRacks.projectId))
    .where(and(eq(projectRacks.id, req.params.id as string), eq(projects.archived, false)));
  if (!pair) return res.status(404).json(missing);
  const [v] = await db.select().from(rackVersions).where(and(eq(rackVersions.rackId, pair.project_racks.id), eq(rackVersions.version, number.data)));
  return v ? res.json(versionOut(v, pair.project_racks)) : res.status(404).json(missing);
});
router.post("/racks/:id/restore", requireRole("edit"), async (req, res) => {
  if (!idOk(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const parsed = RestoreRackVersionBody.strict().safeParse(req.body);
  if (!parsed.success) return bad(res, parsed);
  const result = await db.transaction(async tx => {
    const pair = await getActiveRack(tx, req.params.id as string);
    if (!pair) return { status: 404, data: missing };
    const { rack, project } = pair;
    const version = nextVersion(rack.currentVersion, parsed.data.expectedVersion);
    if (version === null) return { status: 409, data: conflict };
    const [v] = await tx.select().from(rackVersions).where(and(eq(rackVersions.rackId, rack.id), eq(rackVersions.version, parsed.data.version)));
    if (!v) return { status: 404, data: missing };
    const nextRack = { ...rack, currentVersion: version };
    // Historical bytes and findings are copied verbatim: restore never silently revalidates against a changed catalog.
    await tx.insert(rackVersions).values({
      rackId: rack.id, version: nextRack.currentVersion, doc: v.doc, deviceSnapshots: v.deviceSnapshots,
      findings: v.findings, totals: v.totals, unverifiedDraft: true,
      actorId: user(req).id, actorEmail: user(req).email, source: "person",
    });
    await tx.update(projectRacks).set({ currentVersion: nextRack.currentVersion }).where(eq(projectRacks.id, rack.id));
    await tx.update(projects).set({ revision: project.revision + 1, status: afterRackChangeStatus(project.status), updatedAt: new Date() }).where(eq(projects.id, project.id));
    if (rack.approvedVersion !== null) await tx.insert(changeNotifications).values({
      projectId: project.id, rackId: rack.id, version: nextRack.currentVersion, approvedVersion: rack.approvedVersion,
      actorId: user(req).id, actorEmail: user(req).email,
    });
    return { status: 200, data: await rackOut(tx, nextRack) };
  });
  return res.status(result.status).json(result.data);
});
router.post("/racks/:id/approve", requireRole("manage"), async (req, res) => {
  if (!idOk(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const parsed = ApproveRackBody.strict().safeParse(req.body);
  if (!parsed.success) return bad(res, parsed);
  const result = await db.transaction(async tx => {
    const pair = await getActiveRack(tx, req.params.id as string);
    if (!pair) return { status: 404, data: missing };
    const { rack, project } = pair;
    if (rack.currentVersion !== parsed.data.expectedVersion) return { status: 409, data: conflict };
    const [head] = await tx.select().from(rackVersions).where(and(eq(rackVersions.rackId, rack.id), eq(rackVersions.version, rack.currentVersion)));
    if (head.unverifiedDraft || (head.findings as Finding[]).some(f => f.severity === "error"))
      return { status: 409, data: { error: "Unverified or invalid drafts cannot be approved" } };
    // Approval applies to the saved geometry/specification, not today's possibly revised library.
    const inspected = inspectCapturedDoc(head.doc as z.infer<typeof saveInput>["doc"], head.deviceSnapshots as DeviceSnapshot[]);
    if (!inspected.valid) return { status: 409, data: { error: "Captured rack specification fails validation", findings: inspected.findings } };
    const [updated] = await tx.update(projectRacks).set({ approvedVersion: rack.currentVersion })
      .where(and(eq(projectRacks.id, rack.id), eq(projectRacks.currentVersion, parsed.data.expectedVersion))).returning();
    if (!updated) return { status: 409, data: conflict };
    if (!head.approvedAt) await tx.update(rackVersions).set({ approvedAt: new Date(), approvedById: user(req).id })
      .where(eq(rackVersions.id, head.id));
    await tx.update(projects).set({ revision: project.revision + 1, updatedAt: new Date() }).where(eq(projects.id, project.id));
    return { status: 200, data: await rackOut(tx, updated) };
  });
  return res.status(result.status).json(result.data);
});
router.get("/notifications", requireRole("manage"), async (_req, res) => {
  return res.json(await db.select().from(changeNotifications).orderBy(desc(changeNotifications.createdAt)).limit(500));
});
router.put("/notifications/:id/read", requireRole("manage"), async (req, res) => {
  if (!idOk(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const [n] = await db.update(changeNotifications).set({ readAt: new Date() })
    .where(eq(changeNotifications.id, req.params.id as string)).returning();
  return n ? res.json(n) : res.status(404).json(missing);
});
export default router;