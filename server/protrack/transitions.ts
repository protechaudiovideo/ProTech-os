// One lifecycle check for the app's REST routes and the bot tools (audit A-TRK-08). In the app only MCP enforced
// the "Require photos for processing" setting; the web app and REST routes ignored it. The rule is MCP's: at least
// one photo (open question 1 default; the Settings card and bulk toast that said "2 photos" now say 1).
import type { Package } from "@shared/schema/protrack";

export class TransitionError extends Error {
  constructor(public code: "LOCATION_REQUIRED" | "PHOTOS_REQUIRED", message: string) { super(message); }
}

/** Processing needs a real storage location and, when the setting is on, a photo; picking up needs a photo. */
export function assertPackageTransition(pkg: Pick<Package, "photos">, status: string, location: string | null | undefined, photoRequired: boolean) {
  if (status === "processed" && (!location?.trim() || location.trim() === "__custom")) {
    throw new TransitionError("LOCATION_REQUIRED", "Location required when processing package");
  }
  if (status === "processed" && photoRequired && !pkg.photos?.length) {
    throw new TransitionError("PHOTOS_REQUIRED", "At least 1 photo required before processing");
  }
  if (status === "picked_up" && !pkg.photos?.length) {
    throw new TransitionError("PHOTOS_REQUIRED", "At least 1 photo required before marking as picked up");
  }
}

// Keep legacy storage keys for the API, project matching and imported records.
export function storageLocationLabel(value: string) {
  switch (value.trim().toLowerCase()) {
    case 'locker': return 'NextFab';
    case 'on_site': return 'On-Site';
    case 'van': return 'Van';
    default: return value;
  }
}
