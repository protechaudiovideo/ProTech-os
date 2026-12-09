import { Router } from "express";
import { and, eq, gt, count, inArray, sql } from "drizzle-orm";
import { db, artworkJobs, assets, devices } from "../db";
import { CreateArtworkJobBody, FindArtworkCandidatesBody, CacheArtworkCandidateBody } from "../api-zod";
import { requireRole } from "../lib/auth";
import { actor, id, parse, InputError } from "../lib/proposal-common";
import { findCandidates, fetchOfficial } from "../lib/official-images";
import { assetOut, ownedAsset, makeAsset, assetUrl } from "../lib/private-assets";
import { reserveAiCall } from "../lib/ai-limits";
import { jobOut, initializeArtworkWorker, kickArtworkWorker } from "../lib/artwork-worker";

const router = Router();
// Bounded per-process public lookup budget; no paid work in this path.
const lookups = new Map<string, number>();
const lookupLimit = (owner: string) => {
  const now = Date.now();
  for (const [key, expiry] of lookups) if (expiry <= now) lookups.delete(key);
  if (lookups.has(owner)) throw new InputError("Wait 3 seconds between official image lookups", 429);
  lookups.set(owner, now + 3000);
};
router.post("/artwork/candidates", requireRole("manage"), async (req, res) => {
  lookupLimit(actor(req).id);
  const input = parse(FindArtworkCandidatesBody.strict(), req.body);
  res.json(await findCandidates(input.url));
});
router.post("/artwork/cache", requireRole("manage"), async (req, res) => {
  lookupLimit(actor(req).id);
  const input = parse(CacheArtworkCandidateBody.strict(), req.body);
  const found = await findCandidates(input.sourceUrl);
  if (!found.candidates.includes(input.imageUrl)) throw new InputError("Select an image returned from this official product page");
  const image = await fetchOfficial(input.imageUrl, 10 * 1024 * 1024);
  if (!["image/png", "image/jpeg", "image/webp"].includes(image.mime)) throw new InputError("Unsupported source image; upload PNG, JPEG or WebP");
  const [recent] = await db.select({ n: count() }).from(assets).where(and(eq(assets.ownerId, actor(req).id), gt(assets.createdAt, new Date(Date.now() - 86400000))));
  if (recent.n >= 100) throw new InputError("Daily asset limit reached", 429);
  res.json(assetOut(await makeAsset(actor(req).id, image.bytes, image.mime, "official-product-photo", found.sourceUrl)));
});
router.post("/devices/:id/artwork/jobs", requireRole("manage"), async (req, res) => {
  await initializeArtworkWorker();
  const deviceId = id(req.params.id);
  const input = parse(CreateArtworkJobBody.strict(), req.body);
  const result = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`artwork-${actor(req).id}`}))`);
    const [old] = await tx.select().from(artworkJobs).where(and(eq(artworkJobs.ownerId, actor(req).id), eq(artworkJobs.requestKey, input.requestKey)));
    if (old) {
      if (old.assetId !== input.assetId || old.deviceId !== deviceId) throw new InputError("Request key already used for different input", 409);
      return old;
    }
    const [device] = await tx.select().from(devices).where(and(eq(devices.id, deviceId), eq(devices.archived, false)));
    if (!device) throw new InputError("Active device not found", 404);
    const source = await ownedAsset(input.assetId, actor(req).id);
    if (source.status !== "ready" || !source.contentType.startsWith("image/")) throw new InputError("Select a verified uploaded photo");
    const [active] = await tx.select({ n: count() }).from(artworkJobs).where(and(eq(artworkJobs.ownerId, actor(req).id), inArray(artworkJobs.status, ["pending", "running"])));
    if (active.n >= 1) throw new InputError("One active artwork job per person; wait for it to finish", 429);
    // Same device/source already pending or succeeded: prevent accidental repeated spend even with a new key.
    const [same] = await tx.select().from(artworkJobs).where(and(eq(artworkJobs.ownerId, actor(req).id),
      eq(artworkJobs.deviceId, deviceId), eq(artworkJobs.assetId, input.assetId), inArray(artworkJobs.status, ["pending", "running", "succeeded"]))).limit(1);
    if (same) return same;
    const [queue] = await tx.select({ n: count() }).from(artworkJobs).where(inArray(artworkJobs.status, ["pending", "running"]));
    if (queue.n >= 10) throw new InputError("Artwork queue full; retry later", 429);
    await reserveAiCall(actor(req).id, "artwork");
    const [created] = await tx.insert(artworkJobs).values({ ownerId: actor(req).id, deviceId, assetId: input.assetId, requestKey: input.requestKey }).returning();
    return created;
  });
  kickArtworkWorker();
  res.json(await jobOut(result));
});
router.get("/artwork/jobs/:id", requireRole("view"), async (req, res) => {
  await initializeArtworkWorker();
  kickArtworkWorker();
  const [job] = await db.select().from(artworkJobs).where(eq(artworkJobs.id, id(req.params.id)));
  if (!job) throw new InputError("Artwork job not found", 404);
  res.json(await jobOut(job));
});
router.post("/artwork/jobs/:id/accept", requireRole("manage"), async (req, res) => {
  const result = await db.transaction(async tx => {
    const [job] = await tx.select().from(artworkJobs).where(eq(artworkJobs.id, id(req.params.id))).for("update");
    if (!job) throw new InputError("Artwork job not found", 404);
    if (job.status !== "succeeded" || !job.outputAssetId) throw new InputError("Only successful previewed artwork can be accepted", 409);
    if (job.accepted) return job;
    const [source] = await tx.select().from(assets).where(eq(assets.id, job.assetId));
    await tx.update(devices).set({ artworkUrl: assetUrl(job.outputAssetId),
      artworkProvenance: `AI front-panel illustration (approximate); source: ${source.sourceUrl ?? assetUrl(source.id)}; job: ${job.id}`, updatedAt: new Date() }).where(eq(devices.id, job.deviceId));
    await tx.update(assets).set({ shared: true }).where(eq(assets.id, source.id));
    await tx.update(assets).set({ shared: true }).where(eq(assets.id, job.outputAssetId));
    const [updated] = await tx.update(artworkJobs).set({ accepted: true, updatedAt: new Date() }).where(eq(artworkJobs.id, job.id)).returning();
    return updated;
  });
  res.json(await jobOut(result));
});
export default router;