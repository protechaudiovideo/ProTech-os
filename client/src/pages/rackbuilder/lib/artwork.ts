import type { Device, DeviceSnapshot } from '@/pages/rackbuilder/api';
import { rackApiPath } from '@/pages/rackbuilder/api';

/** Accepted photo-derived artwork on a live library record or a pinned rack-version snapshot. */
export interface ArtworkInfo {
  url: string | null;
  provenance: string | null;
}

// ProTech OS: snapshots copied from the app keep /api/assets/<id>/content; the module serves /api/rackbuilder/...
export function artworkOf(rec: Pick<Device | DeviceSnapshot, 'artworkUrl' | 'artworkProvenance'>): ArtworkInfo {
  return { url: rec.artworkUrl ? rackApiPath(rec.artworkUrl) : null, provenance: rec.artworkProvenance || null };
}
