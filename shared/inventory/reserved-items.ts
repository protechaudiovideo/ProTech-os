import type { Item } from "@shared/schema/inventory";

export interface ReservationFields {
  isReserved: boolean;
  reservedProjectName: string | null;
  reservedProjectFolderId: string | null;
  reservedLink: string | null;
  availableQuantity: number | null;
  reservedQuantity: number | null;
  reservedStatus: "reserved" | "under_review_origin_unknown" | null;
  reservedOriginLocationId: string | null;
  reservedOriginLocationName: string | null;
  reservedLocationLabel: string | null;
}

export type ItemWithReservation = Item & ReservationFields;
export const isProjectsLocation = (name: string) => name.trim().toLowerCase() === "projects";

export function reservationFields(
  item: Pick<Item, "quantity" | "originFolderId">,
  folder: { id: string; name: string; slug?: string | null },
  location: { id: string; name: string; slug?: string | null },
  originLocation?: { id: string; name: string },
): ReservationFields {
  const isReserved = isProjectsLocation(location.name);
  return {
    isReserved,
    reservedProjectName: isReserved ? folder.name : null,
    reservedProjectFolderId: isReserved ? folder.id : null,
    reservedLink: isReserved
      ? `/location/${encodeURIComponent(location.slug || location.id)}/${encodeURIComponent(folder.slug || folder.id)}`
      : null,
    availableQuantity: isReserved ? 0 : item.quantity,
    reservedQuantity: isReserved ? item.quantity : 0,
    reservedStatus: isReserved ? (item.originFolderId === null ? "under_review_origin_unknown" : "reserved") : null,
    reservedOriginLocationId: isReserved && item.originFolderId ? originLocation?.id ?? null : null,
    reservedOriginLocationName: isReserved && item.originFolderId ? originLocation?.name ?? null : null,
    reservedLocationLabel: isReserved
      ? (item.originFolderId && originLocation ? originLocation.name : "Location unconfirmed")
      : null,
  };
}
