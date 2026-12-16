import { and, eq, inArray, isNull } from "drizzle-orm";
import { folders, items, locations, projectDeductionFlags as flags } from "@shared/schema/inventory";
import { reservationFields } from "@shared/inventory/reserved-items";
import { db } from "../db";
import { originLocationsForItems } from "../reserved-inventory";
import { presentProjectDeductionFlags } from "./project-deduction-flags";
import { plainLabel } from "./reserved-conflict-presentation";

export function parseReservedNoteIds(input: unknown): string[] | null {
  if (typeof input !== "string" || input.length > 200 * 501) return null;
  const ids = input.split(",").map(id => id.trim());
  if (ids.length > 200 || ids.some(id => !id || id.length > 500 || id.includes("\0"))) return null;
  return Array.from(new Set(ids));
}

export async function readProjectReservedNotes(ids: string[]) {
  const matches = await db.select({
    item: { sourceItemId: items.sourceItemId, quantity: items.quantity, originFolderId: items.originFolderId },
    folder: { id: folders.id, name: folders.name },
    location: { id: locations.id, name: locations.name },
  }).from(items).innerJoin(folders, eq(items.folderId, folders.id))
    .innerJoin(locations, eq(folders.locationId, locations.id)).where(inArray(items.sourceItemId, ids));
  if (!matches.length) return {};

  const matchingIds = matches.map(({ item }) => item.sourceItemId!);
  const [origins, openFlags] = await Promise.all([
    originLocationsForItems(matches.map(({ item }) => item)),
    db.select().from(flags).where(and(
      inArray(flags.projectItemId, matchingIds), eq(flags.kind, "reserved_conflict"), isNull(flags.resolvedAt),
    )).then(presentProjectDeductionFlags),
  ]);
  const titles = new Map(openFlags.flatMap(flag => "title" in flag ? [[flag.projectItemId, flag.title] as const] : []));
  return Object.fromEntries(matches.map(({ item, folder, location }) => {
    const reservation = reservationFields(item, folder, location, origins.get(item.originFolderId ?? ""));
    const parts = reservation.isReserved
      ? [`Reserved for ${plainLabel(reservation.reservedProjectName ?? "") || "another project"}`, "Not available"]
      : ["Available"];
    if (reservation.reservedStatus === "under_review_origin_unknown") parts.push("Origin unknown");
    if (reservation.reservedLocationLabel === "Location unconfirmed") parts.push("Location unconfirmed");
    const title = titles.get(item.sourceItemId!);
    if (title) parts.push(`Open flag: ${title}`);
    return [item.sourceItemId!, parts.join(". ")];
  }));
}
