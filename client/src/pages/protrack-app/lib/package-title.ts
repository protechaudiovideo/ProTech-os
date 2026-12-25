import type { Package } from "@shared/schema/protrack";
import { cleanItemTitle } from "@shared/protrack-titles";

const unavailable = "Item name unavailable";

export function packageTitle(pkg: Package, name = pkg.name) {
  return cleanItemTitle(name, {
    trackingNumber: pkg.trackingNumber,
    order: pkg.amazonOrderRef,
    poNumber: pkg.poNumber,
  }) ?? unavailable;
}

/** Distinguish actions on unnamed shipments without reading the full tracking number. */
export function packageActionTarget(displayName: string, trackingNumber: string | null | undefined) {
  if (displayName !== unavailable) return displayName;
  const suffix = trackingNumber?.trim().slice(-4);
  return suffix ? `package ending in ${suffix}` : "this package";
}
