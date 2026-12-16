import { ON_SITE_PICKUP } from "./pickup-locations";

/**
 * Apply a default on creation/status transition, never on unrelated edits.
 * Pickup 1 is filled with the official "On-site" only when it would otherwise
 * be empty: neither the update nor the stored item (`storedPickup1`) has one.
 */
export function withPickupDefault<T extends {
  lastUpdatedStatus1?: string | null;
  pickupLocation1?: string | null;
}>(
  updates: T,
  previousStatus?: string | null,
  storedPickup1?: string | null,
  onSiteSpelling: string = ON_SITE_PICKUP,
): T & { pickupLocation1?: string | null } {
  const status = updates.lastUpdatedStatus1?.trim().toLowerCase();
  const effectivePickup = updates.pickupLocation1 !== undefined ? updates.pickupLocation1 : storedPickup1;
  if (status === "couriered" &&
      previousStatus?.trim().toLowerCase() !== status &&
      !effectivePickup?.trim()) {
    return { ...updates, pickupLocation1: onSiteSpelling };
  }
  return updates;
}
