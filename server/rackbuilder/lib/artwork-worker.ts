import { toFile } from "openai";
import sharp from "sharp";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { db, pool, artworkJobs, assets, devices } from "../db";
import { openai } from "./openai";
import { ownedAsset, readAsset, makeAsset, assetUrl } from "./private-assets";
import { logger } from "./logger";
import { withArtworkWorkerLock } from "./artwork-lock";

export async function jobOut(job: typeof artworkJobs.$inferSelect) {
  const [source] = await db.select().from(assets).where(eq(assets.id, job.assetId));
  return { id: job.id, deviceId: job.deviceId, assetId: job.assetId, status: job.status,
    accepted: job.accepted, error: job.error, artworkUrl: job.outputAssetId ? assetUrl(job.outputAssetId) : null,
    sourceUrl: source?.sourceUrl ?? assetUrl(job.assetId) };
}
export async function trimArtwork(bytes: Buffer) {
  const image = sharp(bytes, { limitInputPixels: 25_000_000 });
  const meta = await image.metadata();
  // Only trim transparency. Never stretch, infer RU, or crop away a solid photographed panel.
  if (meta.hasAlpha) {
    const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let left = info.width, top = info.height, right = -1, bottom = -1;
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * 4 + 3] > 8) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
    }
    if (right >= left && bottom >= top) return sharp(bytes).extract({ left, top, width: right - left + 1, height: bottom - top + 1 }).png().toBuffer();
  }
  return image.png().toBuffer();
}
let draining = false;
export function initializeArtworkWorker() {
  // Boot/poll must NEVER modify another process's running job.
  return Promise.resolve();
}
/** After job creation and on each status poll (RCK-077). On Vercel the function may freeze once the reply is
 * sent, so there the every-minute `rackbuilder-artwork` job (server/rackbuilder/jobs.ts) runs the worker instead. */
export function kickArtworkWorker() {
  // Tests run the worker explicitly (wakeArtworkWorker) so no background work races the test database.
  if (process.env.VERCEL || process.env.NODE_ENV === "test") return;
  void wakeArtworkWorker().catch(err => logger.error({ err }, "Artwork worker failed"));
}
export async function wakeArtworkWorker() {
  await initializeArtworkWorker();
  if (draining) return;
  draining = true;
  try {
    await withArtworkWorkerLock(() => pool.connect(), async (connection, signal) => {
      // All state transitions use this same locked session. A lost session aborts
      // the SDK request; that worker cannot finalize via an unrelated connection.
      const workerDb = drizzle(connection);
      await workerDb.update(artworkJobs).set({
        status: "failed", error: "Previous worker disconnected before completion. No automatic retry; explicitly request a new generation after review.",
        updatedAt: new Date(),
      }).where(eq(artworkJobs.status, "running"));
      while (!signal.aborted) {
      const job = await workerDb.transaction(async tx => {
        const [next] = await tx.select().from(artworkJobs).where(eq(artworkJobs.status, "pending")).orderBy(artworkJobs.createdAt).limit(1).for("update");
        if (!next) return null;
        const [claimed] = await tx.update(artworkJobs).set({ status: "running", updatedAt: new Date() }).where(eq(artworkJobs.id, next.id)).returning();
        return claimed;
      });
      if (!job) break;
      try {
        const source = await ownedAsset(job.assetId, job.ownerId);
        const bytes = await readAsset(source);
        const [device] = await db.select().from(devices).where(eq(devices.id, job.deviceId));
        if (!device) throw new Error("Device no longer exists");
        const result = await openai().images.edit({
          model: "gpt-image-1", image: await toFile(bytes, source.name, { type: source.contentType }),
          size: "1536x1024", quality: "medium", background: "transparent",
          prompt: `Create an approximate straight-on orthographic technical illustration of exactly ONE FRONT PANEL of ONE ${device.manufacturer} ${device.model} device from this reference. If the photo contains stacked devices, duplicated chassis, front and rear views, or a collage, select only a single FRONT view and discard every other view. Never combine front and rear connectors. Output one chassis only, never stacked or duplicated. Isolate its front and visible rack ears, centered horizontally on transparent background, with no surrounding rack, props, perspective or shadows. Preserve only ports, connector counts, spacing, knobs and displays actually visible on that selected front. Reproduce a printed label or logo only if it is clearly legible, copying the literal characters exactly; otherwise OMIT that text and leave the area blank. Never invent branding, gibberish lettering, labels, dimensions, features, or extra devices. Make the panel span the available width with minimal transparent padding; no dimensional annotations. This is an approximate illustration requiring human review, not engineering CAD or a guarantee of exact detail.`,
        }, { timeout: 180000, maxRetries: 0, signal });
        const b64 = result.data?.[0]?.b64_json;
        if (!b64) throw new Error("Image service returned no image");
        const output = await trimArtwork(Buffer.from(b64, "base64"));
        if (signal.aborted) throw new Error("Artwork worker session disconnected");
        const a = await makeAsset(job.ownerId, output, "image/png", `front-${job.id}.png`, source.sourceUrl ?? assetUrl(source.id), false);
        await workerDb.update(artworkJobs).set({ status: "succeeded", outputAssetId: a.id, updatedAt: new Date() })
          .where(and(eq(artworkJobs.id, job.id), eq(artworkJobs.status, "running")));
      } catch (err) {
        logger.error({ err, jobId: job.id }, "Artwork generation failed");
        if (signal.aborted) throw err;
        await workerDb.update(artworkJobs).set({ status: "failed",
          error: "Image generation failed or timed out. No artwork applied. Review your source photo and explicitly retry; generation may have incurred credits.",
          updatedAt: new Date() }).where(eq(artworkJobs.id, job.id));
      }
      }
    });
  } finally { draining = false; }
}