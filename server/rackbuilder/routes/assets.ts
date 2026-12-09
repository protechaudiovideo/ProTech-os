import { Router, raw } from "express";
import { and, eq, gt, count } from "drizzle-orm";
import { db, assets } from "../db";
import { RequestAssetUploadBody } from "../api-zod";
import { requireRole } from "../lib/auth";
import { actor, id, parse, InputError } from "../lib/proposal-common";
import { assetOut, ownedAsset, readAsset, verifyBytes, persistBytes, uploadKey, MAX_BYTES } from "../lib/private-assets";
import { getStorage } from "../../platform/files";

const router = Router();
// RCK-095 step 1: record a pending asset and hand back where to PUT the bytes. The app returned a signed
// Replit object-storage URL; ProTech OS returns this module's own PUT endpoint for the pending asset.
router.post("/assets/uploads", requireRole("edit"), async (req, res) => {
  const input = parse(RequestAssetUploadBody.strict(), req.body);
  const [recent] = await db.select({ n: count() }).from(assets).where(and(eq(assets.ownerId, actor(req).id), gt(assets.createdAt, new Date(Date.now() - 86400000))));
  if (recent!.n >= 100) throw new InputError("Daily upload limit reached", 429);
  const [a] = await db.insert(assets).values({ ...input, ownerId: actor(req).id, objectPath: uploadKey() }).returning();
  res.json({ asset: assetOut(a!), uploadURL: `/api/rackbuilder/assets/${a!.id}/bytes` });
});
// RCK-095 step 2: the browser PUTs the file bytes (owner only, pending only, written once).
router.put("/assets/:id/bytes", requireRole("edit"), raw({ type: () => true, limit: MAX_BYTES }), async (req, res) => {
  const a = await ownedAsset(id(req.params.id), actor(req).id);
  if (a.status !== "pending") throw new InputError("Upload already verified", 409);
  const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!bytes.length) throw new InputError("File must be between 1 byte and 10 MB");
  try { await getStorage().put(a.objectPath, bytes, a.contentType); }
  catch { throw new InputError("Upload already received; request a new upload", 409); }
  res.status(200).end();
});
// RCK-095 step 3: verify the stored bytes and copy them to a new server-only object.
router.post("/assets/:id/complete", requireRole("edit"), async (req, res) => {
  const a = await ownedAsset(id(req.params.id), actor(req).id);
  if (a.status === "ready") return res.json(assetOut(a));
  const bytes = await readAsset(a);
  await verifyBytes(bytes, a.contentType);
  const objectPath = await persistBytes(bytes, a.contentType);
  const [updated] = await db.update(assets).set({ objectPath, status: "ready" })
    .where(and(eq(assets.id, a.id), eq(assets.status, "pending"))).returning();
  return res.json(assetOut(updated ?? await ownedAsset(a.id, actor(req).id)));
});
router.get("/assets/:id/content", requireRole("view"), async (req, res) => {
  const a = await ownedAsset(id(req.params.id), actor(req).id, true);
  if (a.status !== "ready") throw new InputError("Complete verification before viewing");
  const bytes = await readAsset(a);
  res.set({ "Content-Type": a.contentType, "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store", "Content-Disposition": a.contentType.startsWith("image/") ? "inline" : "attachment" });
  res.send(bytes);
});
export default router;
