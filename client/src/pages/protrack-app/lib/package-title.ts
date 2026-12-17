import type { Package } from "@shared/schema/protrack";
import { cleanItemTitle } from "@shared/protrack-titles";

export function packageTitle(pkg: Package, name = pkg.name) {
  return cleanItemTitle(name, {
    trackingNumber: pkg.trackingNumber,
    order: pkg.amazonOrderRef,
    poNumber: pkg.poNumber,
  }) ?? "Item name unavailable";
}
