// The December gallery is a fixed list of path fingerprints. Page through that list,
// not mutable package rows. Removed references must stay missing, never be recreated.
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest } from '../lib/http';
import { getStorage } from '../platform/files';
import { legacyPhotos } from './legacy-photo-manifest';
import { isPhotoPath, readPackagePhoto, storageKeyFor } from './photo-files';

export type GalleryBatch = { offset: number; limit: number; repair: boolean };

export async function verifyGallery(db: Db, { offset, limit, repair }: GalleryBatch) {
  const total = legacyPhotos.size;
  if (offset >= total) throw badRequest('Outside the original gallery.');
  const pins = [...legacyPhotos.entries()].slice(offset, offset + limit);
  const keys = sql.join(pins.map(([key]) => sql`${key}`), sql`, `);
  const { rows } = await db.execute<{ path: string }>(sql`
    with refs(path) as (
      select unnest(photos) from protrack.packages
      union select photo_url from protrack.unassigned_photos
    )
    select path from refs where encode(sha256(convert_to(path, 'UTF8')), 'hex') in (${keys})
  `);
  const paths = new Map(rows.filter(r => isPhotoPath(r.path)).map(r => [sha256(r.path), r.path]));
  const storage = getStorage();

  async function check(index: number) {
    const [fingerprint, pin] = pins[index];
    const path = paths.get(fingerprint);
    if (!path) return 'unreferenced';
    const key = storageKeyFor(path);
    try {
      const original = await storage.get(key);
      if (original) {
        return original.length === pin.size && sha256(original) === pin.digest ? 'verified' : 'mismatch';
      }
      if (!repair) return 'missing';
      // The ordinary image reader rechecks the reference and enforces pinned
      // downloads and exclusive creation. Its response is not proof of storage.
      await readPackagePhoto(storage, path);
      const stored = await storage.get(key);
      if (!stored) return 'unavailable';
      return stored.length === pin.size && sha256(stored) === pin.digest ? 'recovered' : 'mismatch';
    } catch {
      // Provider errors can contain private file names or signed URLs.
      return 'unavailable';
    }
  }

  const outcomes: Awaited<ReturnType<typeof check>>[] = [];
  // Bound full-size private reads as well as downloads.
  for (let i = 0; i < pins.length; i += 2) {
    outcomes.push(...await Promise.all(pins.slice(i, i + 2).map((_, index) => check(i + index))));
  }
  const failed = outcomes.flatMap((reason, i) =>
    reason === 'verified' || reason === 'recovered' ? [] : [{ offset: offset + i, reason }]);
  const end = offset + pins.length;
  return {
    total, offset, checked: pins.length, nextOffset: end < total ? end : null,
    verified: pins.length - failed.length, recovered: outcomes.filter(r => r === 'recovered').length, failed,
  };
}
