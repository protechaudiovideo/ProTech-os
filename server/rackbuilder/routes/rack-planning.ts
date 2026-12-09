import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Router } from "express";
import { and, desc, eq, gt, count, sql } from "drizzle-orm";
import { z } from "zod";
import { users } from "@shared/schema";
import { db, devices, projects, projectRacks, rackVersions, changeNotifications, rackStandards, rackTemplates, rackLayoutPlans, deviceEvidence, aiUsage, type LayoutTrayItem } from "../db";
import { openai, requireAi } from "../lib/openai";
import { requireRole } from "../lib/auth";
import { actor, id, parse, InputError } from "../lib/proposal-common";
import { standardsInput, templateInput, reviewLayout, eligibleReason, consumeLayoutTray, acceptedRackVersion, type Catalog } from "../lib/rack-layout";
import type { RackDoc } from "../lib/version-policy";
import { afterRackChangeStatus } from "../lib/version-policy";
import { inspectCapturedDoc } from "../lib/snapshot-validation";
import { snapshot, type DeviceSnapshot } from "../lib/rack-snapshots";

const router = Router();
const standardId = "00000000-0000-4000-8000-000000000002";
const getStandards = async () => {
  await db.insert(rackStandards).values({ id: standardId }).onConflictDoNothing();
  const [standard] = await db.select().from(rackStandards).where(eq(rackStandards.id, standardId));
  return standard;
};
const getCatalog = () => db.select().from(devices);

router.get("/rack-standards", requireRole("view"), async (_req, res): Promise<void> => {
  res.json(await getStandards());
});
router.put("/rack-standards", requireRole("manage"), async (req, res): Promise<void> => {
  const input = parse(standardsInput, req.body);
  await getStandards();
  const [updated] = await db.update(rackStandards).set({
    revision: input.expectedRevision + 1, ventilationGapU: input.ventilationGapU,
    reservedU: input.reservedU, groupOrder: input.groupOrder, heavyLow: input.heavyLow,
    updatedAt: new Date(),
  }).where(and(eq(rackStandards.id, standardId), eq(rackStandards.revision, input.expectedRevision))).returning();
  if (!updated) throw new InputError("Standards changed; reload before editing", 409);
  res.json(updated);
});
router.get("/rack-templates", requireRole("view"), async (_req, res): Promise<void> => {
  res.json(await db.select().from(rackTemplates).where(eq(rackTemplates.archived, false)).orderBy(desc(rackTemplates.createdAt)));
});
async function checkedTemplate(raw: unknown) {
  const input = parse(templateInput, raw);
  const catalog = await getCatalog();
  for (const placement of input.doc.devices) {
    const reason = eligibleReason(catalog.find(d => d.id === placement.modelId), input.doc.rack.depthIn);
    if (reason) throw new InputError(`${placement.name}: ${reason}`);
  }
  const review = reviewLayout(input.doc, catalog, await getStandards());
  if (!review.valid) throw new InputError("Template has invalid placements: " +
    review.findings.filter(f => f.severity === "error").map(f => f.message).join("; "));
  return { input, snapshots: review.snapshots };
}
router.post("/rack-templates", requireRole("manage"), async (req, res): Promise<void> => {
  const { input, snapshots } = await checkedTemplate(req.body);
  const [row] = await db.insert(rackTemplates).values({ ...input, deviceSnapshots: snapshots,
    createdById: actor(req).id }).returning();
  res.status(201).json(row);
});
router.patch("/rack-templates/:id", requireRole("manage"), async (req, res): Promise<void> => {
  const templateId = id(req.params.id);
  const { input, snapshots } = await checkedTemplate(req.body);
  const [row] = await db.update(rackTemplates).set({ ...input, deviceSnapshots: snapshots, updatedAt: new Date() })
    .where(and(eq(rackTemplates.id, templateId), eq(rackTemplates.archived, false))).returning();
  if (!row) throw new InputError("Template not found", 404);
  res.json(row);
});
router.delete("/rack-templates/:id", requireRole("manage"), async (req, res): Promise<void> => {
  const [row] = await db.update(rackTemplates).set({ archived: true, updatedAt: new Date() })
    .where(and(eq(rackTemplates.id, id(req.params.id)), eq(rackTemplates.archived, false))).returning();
  if (!row) throw new InputError("Template not found", 404);
  res.json({ deleted: true });
});
router.post("/rack-layout/template-preview", requireRole("edit"), async (req, res): Promise<void> => {
  const input = parse(z.object({ templateId: z.string().guid(),
    name: z.string().trim().min(1).max(200).optional() }).strict(), req.body);
  const [template] = await db.select().from(rackTemplates).where(and(eq(rackTemplates.id, input.templateId), eq(rackTemplates.archived, false)));
  if (!template) throw new InputError("Template not found", 404);
  if (!template.deviceSnapshots) throw new InputError("Template needs administrator re-save to capture its equipment specifications", 409);
  const source = parse(templateInput.shape.doc, template.doc);
  const doc = { ...source, rack: { ...source.rack, id: randomUUID(), name: input.name ?? source.rack.name },
    devices: source.devices.map(d => ({ ...d, id: randomUUID() })) };
  const standards = await getStandards();
  const retained = template.deviceSnapshots as DeviceSnapshot[];
  const review = reviewLayout(doc, await getCatalog(), standards, undefined, retained);
  const [plan] = await db.insert(rackLayoutPlans).values({
    ownerId: actor(req).id, doc, unplaced: [], source: "person", sourceSnapshots: retained,
  }).returning();
  res.json({ ...review, standards, unplaced: [], planId: plan.id });
});

const aiInput = z.object({
  doc: templateInput.shape.doc,
  quantities: z.array(z.object({ deviceId: z.string().guid(), quantity: z.number().int().min(1).max(100) }).strict()).max(100),
  instructions: z.string().max(1000).optional(),
  rackId: z.string().guid().optional(),
  expectedVersion: z.number().int().positive().optional(),
}).strict();
const assignmentSchema = z.object({
  placements: z.array(z.object({ id: z.string(), uBottom: z.number().int() }).strict()),
  unplacedIds: z.array(z.string()),
}).strict();
async function reserveLayoutCall(ownerId: string) {
  requireAi(); // ProTech OS: AI stays off until OPENAI_API_KEY is set, and nothing is counted.
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ai-${ownerId}`}))`);
    const [daily] = await tx.select({ n: count() }).from(aiUsage).where(and(eq(aiUsage.ownerId, ownerId),
      eq(aiUsage.kind, "layout"), gt(aiUsage.createdAt, new Date(Date.now() - 86400000))));
    const [recent] = await tx.select({ n: count() }).from(aiUsage).where(and(eq(aiUsage.ownerId, ownerId),
      gt(aiUsage.createdAt, new Date(Date.now() - 30000))));
    if (daily.n >= 10 || recent.n) throw new InputError(daily.n >= 10 ?
      "Daily layout AI limit reached" : "Wait 30 seconds between AI requests", 429);
    await tx.insert(aiUsage).values({ ownerId, kind: "layout" });
  });
}
router.post("/rack-layout/ai-preview", requireRole("edit"), async (req, res): Promise<void> => {
  const input = parse(aiInput, req.body);
  if (!!input.rackId !== (input.expectedVersion !== undefined))
    throw new InputError("rackId and expectedVersion must be provided together for an existing rack");
  let projectId: string | undefined;
  let sourceVersionId: string | undefined;
  let sourceSnapshots: DeviceSnapshot[] = [];
  if (input.rackId) {
    const [pair] = await db.select().from(projectRacks).innerJoin(projects, eq(projects.id, projectRacks.projectId))
      .where(and(eq(projectRacks.id, input.rackId), eq(projects.archived, false)));
    if (!pair) throw new InputError("Rack not found", 404);
    if (pair.project_racks.currentVersion !== input.expectedVersion) throw new InputError("Rack changed; reload before planning", 409);
    const [head] = await db.select().from(rackVersions).where(and(eq(rackVersions.rackId, input.rackId),
      eq(rackVersions.version, input.expectedVersion!)));
    if (!head || !isDeepStrictEqual(head.doc, input.doc))
      throw new InputError("Preview must start from the current saved rack", 409);
    projectId = pair.projects.id;
    sourceVersionId = head.id;
    sourceSnapshots = head.deviceSnapshots as DeviceSnapshot[];
  }
  if (new Set(input.doc.devices.map(d => d.id)).size !== input.doc.devices.length ||
    new Set(input.quantities.map(q => q.deviceId)).size !== input.quantities.length)
    throw new InputError("Duplicate placement or device quantity");
  const total = input.doc.devices.length + input.quantities.reduce((n, q) => n + q.quantity, 0);
  if (total > 100) throw new InputError("AI layout supports at most 100 pieces of equipment");
  const catalog = await getCatalog();
  const byId = new Map<string, Catalog | DeviceSnapshot>(catalog.map(d => [d.id, d]));
  for (const retained of sourceSnapshots) byId.set(retained.id, retained);
  const standards = await getStandards();
  const invalid: { deviceId: string; quantity: number; reason: string }[] = [];
  const candidates: { id: string; modelId: string; name: string; originalU: number | null; d: Catalog | DeviceSnapshot }[] = [];
  for (const placed of input.doc.devices) {
    const d = byId.get(placed.modelId);
    const reason = eligibleReason(d, input.doc.rack.depthIn);
    if (reason) throw new InputError(`Existing ${placed.name}: ${reason}; correct it before arranging`);
    candidates.push({ id: placed.id, modelId: d!.id, name: placed.name, originalU: placed.uBottom, d: d! });
  }
  for (const { deviceId, quantity } of input.quantities) {
    const d = byId.get(deviceId);
    const reason = eligibleReason(d, input.doc.rack.depthIn);
    if (reason) { invalid.push({ deviceId, quantity, reason }); continue; }
    for (let i = 0; i < quantity; i++) candidates.push({ id: randomUUID(), modelId: deviceId,
      name: `${d!.manufacturer} ${d!.model}`.slice(0, 200), originalU: null, d: d! });
  }
  if (!candidates.length) {
    const [plan] = await db.insert(rackLayoutPlans).values({ ownerId: actor(req).id, projectId,
      baseVersion: input.expectedVersion, sourceVersionId, sourceSnapshots,
      doc: input.doc, unplaced: invalid, source: "ai" }).returning();
    res.json({ ...reviewLayout(input.doc, catalog, standards, input.doc, sourceSnapshots),
      standards, unplaced: invalid, planId: plan.id }); return;
  }
  await reserveLayoutCall(actor(req).id);
  const response = await openai().chat.completions.create({
    model: "gpt-5.4-mini",
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: "Plan a physical rack. Return ONLY JSON {placements:[{id,uBottom}],unplacedIds:[id]}. Every candidate id must occur exactly once. No invented IDs. Positions are integer U from bottom (1). Keep existing devices if possible. Do not guess specifications. Avoid overlap, reserved U and keep ventilationGapU empty above amplification. Prioritize heavy units low, then groupOrder low to high. If no valid spot, return id in unplacedIds. Never change rack dimensions." },
      { role: "user", content: JSON.stringify({ rack: input.doc.rack, standards,
        candidates: candidates.map(c => ({ id: c.id, modelId: c.modelId, category: c.d.category,
          ru: c.d.ru, depthIn: c.d.depthIn, weightLb: c.d.weightLb, originalU: c.originalU })),
        instructions: input.instructions ?? "" }) },
    ],
  });
  const raw = response.choices[0]?.message?.content;
  if (!raw) throw new InputError("AI returned no arrangement; try again", 502);
  let parsed: z.infer<typeof assignmentSchema>;
  try { parsed = assignmentSchema.parse(JSON.parse(raw)); }
  catch { throw new InputError("AI returned an invalid arrangement; try again", 502); }
  const ids = [...parsed.placements.map(p => p.id), ...parsed.unplacedIds];
  const candidateIds = new Set(candidates.map(c => c.id));
  if (ids.length !== candidates.length || new Set(ids).size !== ids.length ||
    ids.some(candidate => !candidateIds.has(candidate)))
    throw new InputError("AI omitted or invented equipment; try again", 502);
  const positions = new Map(parsed.placements.map(p => [p.id, p.uBottom]));
  const unplaced = [...invalid];
  for (const c of candidates) if (!positions.has(c.id))
    unplaced.push({ deviceId: c.modelId, quantity: 1, reason: "AI could not find a valid position" });
  const doc: RackDoc = { ...input.doc, devices: candidates.filter(c => positions.has(c.id))
    .map(c => ({ id: c.id, modelId: c.modelId, name: c.name, uBottom: positions.get(c.id)! })) };
  const review = reviewLayout(doc, catalog, standards, input.doc, sourceSnapshots);
  if (review.findings.some(f => f.severity === "error" && f.code !== "unverified_device"))
    throw new InputError("AI proposed invalid positions: " +
      review.findings.filter(f => f.severity === "error" && f.code !== "unverified_device")
        .map(f => f.message).join("; ") + "; try again", 502);
  const [plan] = await db.insert(rackLayoutPlans).values({ ownerId: actor(req).id, projectId,
    baseVersion: input.expectedVersion, sourceVersionId, sourceSnapshots,
    doc, unplaced, source: "ai" }).returning();
  res.json({ ...review, standards, unplaced, planId: plan.id });
});

const acceptInput = z.object({
  projectId: z.string().guid(), rackId: z.string().guid().optional(),
  expectedVersion: z.number().int().min(0), unverifiedDraft: z.boolean(),
}).strict();
router.get("/rack-layout/plans/:id", requireRole("view"), async (req, res): Promise<void> => {
  const [plan] = await db.select().from(rackLayoutPlans).where(eq(rackLayoutPlans.id, id(req.params.id)));
  if (!plan || (plan.ownerId !== actor(req).id && !plan.acceptedAt))
    throw new InputError("Layout plan not found", 404);
  res.json(plan);
});
router.post("/rack-layout/plans/:id/accept", requireRole("edit"), async (req, res): Promise<void> => {
  const planId = id(req.params.id);
  const input = parse(acceptInput, req.body);
  const result = await db.transaction(async tx => {
    const [plan] = await tx.select().from(rackLayoutPlans).where(eq(rackLayoutPlans.id, planId)).for("update");
    if (!plan || plan.ownerId !== actor(req).id) throw new InputError("Layout plan not found", 404);
    if (plan.acceptedAt) throw new InputError("Plan already accepted", 409);
    if (input.rackId && plan.projectId !== input.projectId)
      throw new InputError("Plan belongs to another project", 409);
    if (input.rackId && (plan.baseVersion === null || plan.sourceVersionId === null))
      throw new InputError("Existing rack acceptance requires a version-bound preview", 409);
    if (!input.rackId && input.expectedVersion !== 0) throw new InputError("New rack expectedVersion must be zero", 409);
    const [project] = await tx.select().from(projects)
      .where(and(eq(projects.id, input.projectId), eq(projects.archived, false))).for("update");
    if (!project) throw new InputError("Active project not found", 404);
    let rack: typeof projectRacks.$inferSelect;
    let prior: DeviceSnapshot[] = [];
    if (input.rackId) {
      const [existing] = await tx.select().from(projectRacks).where(eq(projectRacks.id, input.rackId)).for("update");
      if (!existing || existing.projectId !== project.id) throw new InputError("Rack not found in project", 404);
      if (existing.currentVersion !== input.expectedVersion || plan.baseVersion !== input.expectedVersion)
        throw new InputError("Rack version changed; re-preview before accepting", 409);
      const [head] = await tx.select().from(rackVersions).where(and(eq(rackVersions.rackId, existing.id),
        eq(rackVersions.version, existing.currentVersion)));
      if (!head) throw new InputError("Rack head not found", 409);
      if (plan.sourceVersionId !== head.id || !isDeepStrictEqual(plan.sourceSnapshots, head.deviceSnapshots))
        throw new InputError("Captured equipment changed; re-preview before accepting", 409);
      prior = head.deviceSnapshots as DeviceSnapshot[];
      rack = existing;
    } else {
      if (plan.sourceVersionId !== null) {
        const [source] = await tx.select().from(rackVersions).where(eq(rackVersions.id, plan.sourceVersionId));
        if (!source || source.version !== plan.baseVersion || !isDeepStrictEqual(source.deviceSnapshots, plan.sourceSnapshots))
          throw new InputError("Source rack changed; re-preview before copying", 409);
        const [sourceRack] = await tx.select().from(projectRacks).where(eq(projectRacks.id, source.rackId)).for("update");
        if (!sourceRack || sourceRack.currentVersion !== source.version || sourceRack.projectId !== plan.projectId)
          throw new InputError("Source rack changed; re-preview before copying", 409);
      } else if (plan.baseVersion !== null)
        throw new InputError("Layout plan lacks its source rack version", 409);
      prior = plan.sourceSnapshots as DeviceSnapshot[];
      rack = { id: "", projectId: project.id, currentVersion: 0, approvedVersion: null };
    }
    const doc = parse(templateInput.shape.doc, plan.doc);
    const catalog = await tx.select().from(devices);
    const reviewed = reviewLayout(doc, catalog, await getStandards(), undefined, prior);
    if (reviewed.findings.some(f => f.severity === "error" && f.code !== "unverified_device"))
      throw new InputError("Layout is no longer valid under current equipment and standards; re-preview", 422);
    const captured = inspectCapturedDoc(doc, [...prior, ...reviewed.snapshots.filter(d =>
      !prior.some(old => old.id === d.id))]);
    if (!captured.valid && !input.unverifiedDraft)
      throw new InputError("Invalid or unverified equipment requires unverifiedDraft: true", 422);
    if (!input.rackId) [rack] = await tx.insert(projectRacks).values({ projectId: project.id }).returning();
    const version = acceptedRackVersion(rack.currentVersion, !input.rackId);
    await tx.insert(rackVersions).values({
      rackId: rack.id, version, doc, deviceSnapshots: captured.snapshots, totals: captured.totals,
      findings: [...captured.findings, ...reviewed.findings.filter(f => ["reserved_u", "ventilation_gap", "group_order"].includes(f.code))],
      unverifiedDraft: input.unverifiedDraft, actorId: actor(req).id, actorEmail: actor(req).email,
      source: plan.source,
    });
    if (input.rackId) await tx.update(projectRacks).set({ currentVersion: version }).where(eq(projectRacks.id, rack.id));
    await tx.update(projects).set({ revision: project.revision + 1, status: afterRackChangeStatus(project.status),
      updatedAt: new Date() }).where(eq(projects.id, project.id));
    if (rack.approvedVersion !== null) await tx.insert(changeNotifications).values({
      projectId: project.id, rackId: rack.id, version, approvedVersion: rack.approvedVersion,
      actorId: actor(req).id, actorEmail: actor(req).email,
    });
    const [accepted] = await tx.update(rackLayoutPlans).set({ projectId: project.id, rackId: rack.id,
      acceptedAt: new Date() }).where(eq(rackLayoutPlans.id, plan.id)).returning();
    return { rackId: rack.id, version, plan: accepted, current: {
      doc, findings: captured.findings, snapshots: captured.snapshots, totals: captured.totals,
      unverifiedDraft: input.unverifiedDraft } };
  });
  res.status(input.rackId ? 200 : 201).json(result);
});
router.get("/racks/:id/layout-tray", requireRole("view"), async (req, res): Promise<void> => {
  const rackId = id(req.params.id);
  const [rack] = await db.select().from(projectRacks).innerJoin(projects, eq(projects.id, projectRacks.projectId))
    .where(and(eq(projectRacks.id, rackId), eq(projects.archived, false)));
  if (!rack) throw new InputError("Rack not found", 404);
  res.json((await db.select().from(rackLayoutPlans).where(eq(rackLayoutPlans.rackId, rackId))
    .orderBy(desc(rackLayoutPlans.createdAt))).filter(plan => plan.acceptedAt !== null && plan.unplaced.length));
});
const placeInput = z.object({
  deviceId: z.string().guid(), quantity: z.number().int().min(1).max(100),
  uBottom: z.number().int().min(1).max(100), expectedVersion: z.number().int().min(1),
}).strict();
router.post("/rack-layout/plans/:id/place", requireRole("edit"), async (req, res): Promise<void> => {
  const planId = id(req.params.id);
  const input = parse(placeInput, req.body);
  const result = await db.transaction(async tx => {
    const [plan] = await tx.select().from(rackLayoutPlans).where(eq(rackLayoutPlans.id, planId)).for("update");
    if (!plan?.acceptedAt || !plan.rackId || !plan.projectId) throw new InputError("Accepted layout tray not found", 404);
    const [project] = await tx.select().from(projects).where(and(eq(projects.id, plan.projectId),
      eq(projects.archived, false))).for("update");
    if (!project) throw new InputError("Project not found", 404);
    const [rack] = await tx.select().from(projectRacks).where(eq(projectRacks.id, plan.rackId)).for("update");
    if (!rack || rack.currentVersion !== input.expectedVersion)
      throw new InputError("Rack changed; reload before placing equipment", 409);
    const tray = plan.unplaced as LayoutTrayItem[];
    const unplaced = consumeLayoutTray(tray, input.deviceId, input.quantity);
    const [head] = await tx.select().from(rackVersions).where(and(eq(rackVersions.rackId, rack.id),
      eq(rackVersions.version, rack.currentVersion)));
    if (!head) throw new InputError("Rack head not found", 409);
    const doc = parse(templateInput.shape.doc, head.doc);
    const old = head.deviceSnapshots as DeviceSnapshot[];
    const [item] = await tx.select().from(devices).where(eq(devices.id, input.deviceId));
    const saved = old.find(d => d.id === input.deviceId);
    const reason = eligibleReason(saved ?? item, doc.rack.depthIn);
    if (reason) throw new InputError(reason, 422);
    const model = saved ?? item!;
    const nextDoc: RackDoc = { ...doc, devices: [
      ...doc.devices,
      ...Array.from({ length: input.quantity }, (_, i) => ({
        id: randomUUID(), modelId: input.deviceId, name: `${model.manufacturer ?? ""} ${model.model}`.trim().slice(0, 200),
        uBottom: input.uBottom + i * model.ru!,
      })),
    ] };
    const catalog = await tx.select().from(devices);
    const reviewed = reviewLayout(nextDoc, catalog, await getStandards(), doc, old);
    if (reviewed.findings.some(f => f.severity === "error" && f.code !== "unverified_device"))
      throw new InputError("Placed devices violate rack constraints; choose another position", 422);
    const captured = inspectCapturedDoc(nextDoc, [...old, ...reviewed.snapshots.filter(d =>
      !old.some(previous => previous.id === d.id))]);
    if (!captured.valid && !head.unverifiedDraft)
      throw new InputError("Device is unverified; update evidence or enable unverified draft in rack editor", 422);
    const nextVersion = rack.currentVersion + 1;
    await tx.insert(rackVersions).values({ rackId: rack.id, version: nextVersion, doc: nextDoc,
      deviceSnapshots: captured.snapshots, findings: captured.findings, totals: captured.totals,
      unverifiedDraft: head.unverifiedDraft, actorId: actor(req).id, actorEmail: actor(req).email, source: "person" });
    await tx.update(projectRacks).set({ currentVersion: nextVersion }).where(eq(projectRacks.id, rack.id));
    await tx.update(projects).set({ revision: project.revision + 1, status: afterRackChangeStatus(project.status),
      updatedAt: new Date() }).where(eq(projects.id, project.id));
    if (rack.approvedVersion !== null) await tx.insert(changeNotifications).values({
      projectId: project.id, rackId: rack.id, version: nextVersion, approvedVersion: rack.approvedVersion,
      actorId: actor(req).id, actorEmail: actor(req).email,
    });
    const [updated] = await tx.update(rackLayoutPlans).set({ unplaced }).where(eq(rackLayoutPlans.id, plan.id)).returning();
    return { plan: updated, rackId: rack.id, version: nextVersion };
  });
  res.json(result);
});

router.get("/devices/:id/evidence", requireRole("view"), async (req, res): Promise<void> => {
  const deviceId = id(req.params.id);
  const [device] = await db.select({ id: devices.id }).from(devices).where(eq(devices.id, deviceId));
  if (!device) throw new InputError("Device not found", 404);
  const rows = await db.select({ evidence: deviceEvidence, actorEmail: users.email })
    .from(deviceEvidence).innerJoin(users, eq(users.id, deviceEvidence.actorId))
    .where(eq(deviceEvidence.deviceId, deviceId)).orderBy(desc(deviceEvidence.createdAt)).limit(100);
  res.json(rows.map(({ evidence, actorEmail }) => ({ ...evidence, actorEmail })));
});
router.post("/devices/:id/evidence", requireRole("manage"), async (req, res): Promise<void> => {
  const deviceId = id(req.params.id);
  const input = parse(z.object({
    sourceUrl: z.string().url().max(2000).refine(v => /^https?:\/\//i.test(v), "HTTP(S) evidence URL required"),
    checkedAt: z.coerce.date().refine(v => v <= new Date() && v >= new Date("2000-01-01"), "Invalid audit date"),
    notes: z.string().max(3000).default(""), verified: z.boolean(),
  }).strict(), req.body);
  const result = await db.transaction(async tx => {
    const [device] = await tx.select().from(devices).where(eq(devices.id, deviceId)).for("update");
    if (!device) throw new InputError("Device not found", 404);
    const [evidence] = await tx.insert(deviceEvidence).values({ ...input, deviceId, actorId: actor(req).id }).returning();
    const [updated] = await tx.update(devices).set({ verified: input.verified, updatedAt: new Date() })
      .where(eq(devices.id, deviceId)).returning();
    return { evidence: { ...evidence, actorEmail: actor(req).email }, device: updated };
  });
  res.status(201).json(result);
});
export default router;