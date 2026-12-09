import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, assets, artworkJobs } from "../db";
import sharp from "sharp";
import { getStorage } from "../../platform/files";
import { InputError } from "./proposal-common";

// Replit object storage is replaced by ProTech OS file storage (private Vercel Blob in production, a local
// folder in development and tests). `objectPath` now holds the storage key. Pending uploads are written to
// rackbuilder/uploads/<uuid> through PUT /api/rackbuilder/assets/:id/bytes (the stand-in for Replit's signed
// PUT URL); verified bytes are copied to a new server-only key rackbuilder/verified/<uuid>.
export const uploadKey = () => `rackbuilder/uploads/${randomUUID()}`;
export const MAX_BYTES = 10 * 1024 * 1024;
// The app served files at /api/assets/:id/content; the module is mounted at /api/rackbuilder.
export const assetUrl = (id: string) => `/api/rackbuilder/assets/${id}/content`;
export function canReadAsset(a: { ownerId: string; shared: boolean }, ownerId: string, allowShared: boolean, acceptedArtwork?: boolean) {
  return a.ownerId === ownerId || (allowShared && a.shared && acceptedArtwork !== false);
}
export const assetOut = (a: typeof assets.$inferSelect) => ({
  id: a.id, name: a.name, size: a.size, contentType: a.contentType,
  status: a.status, sourceUrl: a.sourceUrl, url: assetUrl(a.id),
});
export async function ownedAsset(id: string, ownerId: string, allowShared = false) {
  const [a] = await db.select().from(assets).where(eq(assets.id, id));
  if (!a) throw new InputError("Asset not found", 404);
  let acceptedArtwork: boolean | undefined;
  if (a.ownerId !== ownerId && a.shared && allowShared) {
    // Also protects previews made by older workers that marked output shared too
    // early. Shared team metadata does not grant access to private draft images.
    const [job] = await db.select({ accepted: artworkJobs.accepted }).from(artworkJobs).where(eq(artworkJobs.outputAssetId, a.id)).limit(1);
    acceptedArtwork = job?.accepted;
  }
  if (!canReadAsset(a, ownerId, allowShared, acceptedArtwork)) throw new InputError("Asset not found", 404);
  return a;
}
export async function readAsset(a: typeof assets.$inferSelect) {
  const bytes = await getStorage().get(a.objectPath);
  if (!bytes) throw new InputError("Incomplete upload");
  if (!bytes.length || bytes.length > MAX_BYTES || bytes.length !== a.size) throw new InputError("Uploaded size differs from declared size or exceeds 10 MB");
  return bytes;
}
export async function verifyBytes(bytes: Buffer, mime: string) {
  if (!bytes.length || bytes.length > MAX_BYTES) throw new InputError("File must be between 1 byte and 10 MB");
  if (mime.startsWith("image/")) {
    let meta;
    try { meta = await sharp(bytes, { limitInputPixels: 25_000_000, animated: false }).metadata(); }
    catch { throw new InputError("Invalid image; use PNG, JPEG or WebP under 25 megapixels"); }
    const actual = ({ png: "image/png", jpeg: "image/jpeg", webp: "image/webp" } as Record<string, string>)[meta.format ?? ""];
    if (actual !== mime || (meta.pages ?? 1) > 1) throw new InputError("Image type mismatch or animated image not supported");
  } else if (mime === "application/pdf") {
    if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new InputError("Invalid PDF signature");
  } else if (mime.includes("spreadsheetml")) {
    if (!bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))) throw new InputError("Invalid XLSX signature");
  } else if (mime === "text/csv") {
    try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new InputError("CSV must be UTF-8 encoded"); }
    if (bytes.includes(0)) throw new InputError("CSV contains binary data");
    if (/^\s*[<{]/.test(bytes.toString("utf8").slice(0, 100))) throw new InputError("Expected CSV, not HTML/XML/JSON");
  } else throw new InputError("Unsupported content type");
}
// New server-only object names are never exposed as PUT URLs: verified bytes stay immutable.
export async function persistBytes(bytes: Buffer, mime: string) {
  const key = `rackbuilder/verified/${randomUUID()}`;
  await getStorage().put(key, bytes, mime);
  return key;
}
export async function makeAsset(ownerId: string, bytes: Buffer, mime: string, name: string, sourceUrl: string | null = null, shared = false) {
  await verifyBytes(bytes, mime);
  const objectPath = await persistBytes(bytes, mime);
  const [a] = await db.insert(assets).values({ ownerId, objectPath, contentType: mime, name, size: bytes.length, status: "ready", sourceUrl, shared }).returning();
  return a!;
}
