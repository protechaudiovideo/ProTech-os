import { Router } from "express";
import { db, devices, favorites, deviceRequests } from "../db";
import { and, eq, ilike, or, sql, inArray } from "drizzle-orm";
import { z } from "zod";
import { CreateDeviceBody, ValidateRackBody, CreateDeviceRequestBody, ResolveDeviceRequestBody } from "../api-zod";
import { requireRole, type AuthedRequest, type LocalUser } from "../lib/auth";
import { validateRack } from "../lib/validation";

const router = Router();
const uuid = z.string().guid();
const validId = (raw: unknown) => uuid.safeParse(raw).success;
const deviceInput = CreateDeviceBody.strict();
const patchInput = deviceInput.partial();
const user = (req: unknown) => (req as AuthedRequest).localUser;
const publicUser = (u: LocalUser) => ({ id: u.id, email: u.email, role: u.role });
const output = (d: typeof devices.$inferSelect, favorite: boolean, admin: boolean) => {
  const { createdAt, updatedAt, msrp, dealerCost, ...fields } = d;
  return {
    ...fields, favorite,
    ...(admin ? { msrp, dealerCost } : {}),
    btu: d.btuOverride ?? (d.watts === null ? null : d.watts * 3.412141633),
  };
};
// ProTech OS (D-41): manufacturer + model is unique in the library (devices_manufacturer_model_unique). A repeat
// was a 500 with the generic reply; it is a 409 with a clear message now. Drizzle wraps the Postgres error, so the
// unique-violation code (23505) may be on the error or on its cause.
const DUPLICATE_DEVICE = "A device with this manufacturer and model is already in the library.";
const isDuplicateDevice = (err: unknown) => [err, (err as { cause?: unknown } | null)?.cause].some((e) => {
  const pg = e as { code?: unknown; constraint?: unknown } | null;
  return pg?.code === "23505" && pg.constraint === "devices_manufacturer_model_unique";
});
const fail = (res: any, parsed: z.ZodSafeParseResult<any>) => res.status(400).json({ error: "Invalid input", details: parsed.success ? undefined : parsed.error.flatten() });

router.get("/me", requireRole("view"), (req, res) => res.json(publicUser(user(req))));
// GET /users and PUT /users/:id/role (RCK-005, RCK-006) are replaced by ProTech OS user and role admin (D-07).

router.get("/devices", requireRole("view"), async (req, res) => {
  const { q, category, manufacturer } = req.query;
  if ([q, category, manufacturer].some(v => v !== undefined && typeof v !== "string"))
    return res.status(400).json({ error: "Invalid filters" });
  if (req.query.favorite !== undefined && !["true", "false"].includes(String(req.query.favorite)))
    return res.status(400).json({ error: "Invalid favorite filter" });
  if (req.query.archived !== undefined && !["true", "false"].includes(String(req.query.archived)))
    return res.status(400).json({ error: "Invalid archived filter" });
  if (req.query.archived === "true" && user(req).role !== "admin") return res.status(403).json({ error: "Admin only" });
  const clauses = [
    eq(devices.archived, req.query.archived === "true"),
    category ? eq(devices.category, category as string) : undefined,
    manufacturer ? ilike(devices.manufacturer, manufacturer as string) : undefined,
    q ? or(ilike(devices.manufacturer, `%${q}%`), ilike(devices.model, `%${q}%`), sql`${q} ILIKE ANY(${devices.aliases})`) : undefined,
  ];
  const rows = await db.select().from(devices).where(and(...clauses)).orderBy(sql`${devices.manufacturer} collate "C"`, sql`${devices.model} collate "C"`).limit(500);
  // ProTech OS: byte-order sort (collate "C") so the list order is the same on every Postgres (Replit/Neon use C.UTF-8).
  const fav = await db.select({ deviceId: favorites.deviceId }).from(favorites).where(eq(favorites.userId, user(req).id));
  const selected = new Set(fav.map(f => f.deviceId));
  return res.json(rows.filter(d => req.query.favorite !== "true" || selected.has(d.id)).map(d => output(d, selected.has(d.id), user(req).role === "admin")));
});
router.post("/devices", requireRole("manage"), async (req, res) => {
  const parsed = deviceInput.safeParse(req.body);
  if (!parsed.success) return fail(res, parsed);
  try {
    const [d] = await db.insert(devices).values(parsed.data).returning();
    return res.status(201).json(output(d, false, true));
  } catch (err) {
    if (isDuplicateDevice(err)) return res.status(409).json({ error: DUPLICATE_DEVICE });
    throw err;
  }
});
router.get("/devices/:id", requireRole("view"), async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const [d] = await db.select().from(devices).where(eq(devices.id, req.params.id as string));
  if (!d || (d.archived && user(req).role !== "admin")) return res.status(404).json({ error: "Device not found" });
  const [f] = await db.select().from(favorites).where(and(eq(favorites.userId, user(req).id), eq(favorites.deviceId, d.id)));
  return res.json(output(d, !!f, user(req).role === "admin"));
});
router.patch("/devices/:id", requireRole("manage"), async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const parsed = patchInput.safeParse(req.body);
  if (!parsed.success || !Object.keys(parsed.data).length) return res.status(400).json({ error: "Invalid or empty patch" });
  let d: typeof devices.$inferSelect | undefined;
  try {
    [d] = await db.update(devices).set({ ...parsed.data, updatedAt: new Date() }).where(eq(devices.id, req.params.id as string)).returning();
  } catch (err) {
    if (isDuplicateDevice(err)) return res.status(409).json({ error: DUPLICATE_DEVICE });
    throw err;
  }
  if (!d) return res.status(404).json({ error: "Device not found" });
  return res.json(output(d, false, true));
});
router.delete("/devices/:id", requireRole("manage"), async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const [d] = await db.update(devices).set({ archived: true, updatedAt: new Date() }).where(eq(devices.id, req.params.id as string)).returning();
  if (!d) return res.status(404).json({ error: "Device not found" });
  return res.status(204).end();
});
router.put("/devices/:id/favorite", requireRole("edit"), async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const [d] = await db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, req.params.id as string), eq(devices.archived, false)));
  if (!d) return res.status(404).json({ error: "Device not found" });
  await db.insert(favorites).values({ userId: user(req).id, deviceId: d.id }).onConflictDoNothing();
  return res.status(204).end();
});
router.delete("/devices/:id/favorite", requireRole("edit"), async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  await db.delete(favorites).where(and(eq(favorites.userId, user(req).id), eq(favorites.deviceId, req.params.id as string)));
  return res.status(204).end();
});
router.get("/device-requests", requireRole("view"), async (req, res) => {
  const rows = await db.select().from(deviceRequests)
    .where(user(req).role === "admin" ? undefined : eq(deviceRequests.userId, user(req).id))
    .orderBy(deviceRequests.createdAt);
  res.json(rows);
});
router.post("/device-requests", requireRole("edit"), async (req, res) => {
  const parsed = CreateDeviceRequestBody.safeParse(req.body);
  if (!parsed.success) return fail(res, parsed);
  const [row] = await db.insert(deviceRequests).values({ ...parsed.data, userId: user(req).id }).returning();
  res.status(201).json(row);
});
router.post("/device-requests/:id/resolve", requireRole("manage"), async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid id" });
  const parsed = ResolveDeviceRequestBody.safeParse(req.body);
  if (!parsed.success) return fail(res, parsed);
  if (parsed.data.deviceId) {
    const [device] = await db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, parsed.data.deviceId), eq(devices.archived, false)));
    if (!device) return res.status(400).json({ error: "Linked device must exist and be active" });
  }
  const [row] = await db.update(deviceRequests).set(parsed.data)
    .where(and(eq(deviceRequests.id, req.params.id as string), eq(deviceRequests.status, "open"))).returning();
  if (!row) return res.status(404).json({ error: "Open request not found" });
  res.json(row);
});
router.post("/racks/validate", requireRole("view"), async (req, res) => {
  const parsed = ValidateRackBody.safeParse(req.body);
  if (!parsed.success) return fail(res, parsed);
  if (new Set(parsed.data.placements.map(p => p.deviceId)).size > 500 || parsed.data.placements.length > 500)
    return res.status(400).json({ error: "Maximum 500 placements" });
  const ids = [...new Set(parsed.data.placements.map(p => p.deviceId))];
  const rows = ids.length ? await db.select().from(devices).where(and(inArray(devices.id, ids), eq(devices.archived, false))) : [];
  res.json(validateRack(parsed.data, new Map(rows.map(d => [d.id, d]))));
});
export default router;