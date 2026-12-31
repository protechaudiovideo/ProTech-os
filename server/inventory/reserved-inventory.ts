import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "./db";
import { items, folders, locations, type Item } from "@shared/schema/inventory";
import { reservationFields } from "@shared/inventory/reserved-items";

export async function originLocationsForItems(rows: Pick<Item, "originFolderId">[]) {
  const ids = Array.from(new Set(rows.map(row => row.originFolderId).filter((id): id is string => !!id)));
  if (!ids.length) return new Map<string, { id: string; name: string }>();
  const contexts = await db.select({ folderId: folders.id, id: locations.id, name: locations.name }).from(folders)
    .innerJoin(locations, eq(folders.locationId, locations.id)).where(inArray(folders.id, ids));
  return new Map(contexts.map(row => [row.folderId, { id: row.id, name: row.name }]));
}

export async function itemWithReservation(item: Item) {
  const [context] = await db.select({ folder: folders, location: locations }).from(folders)
    .innerJoin(locations, eq(folders.locationId, locations.id)).where(eq(folders.id, item.folderId));
  if (!context) throw new Error("Item folder context is missing");
  const origins = await originLocationsForItems([item]);
  return { ...item, folderName: context.folder.name, locationName: context.location.name,
    ...reservationFields(item, context.folder, context.location, origins.get(item.originFolderId ?? "")) };
}

export async function reservedLocationData(locationId: string, currentFolderId?: string) {
  const originFolders = await db.select().from(folders).where(eq(folders.locationId, locationId));
  const ids = originFolders.map(folder => folder.id);
  if (!ids.length) return { reservedItems: [], folderAvailability: {} };
  const contexts = await db.select({ item: items, folder: folders, location: locations }).from(items)
    .innerJoin(folders, eq(items.folderId, folders.id))
    .innerJoin(locations, eq(folders.locationId, locations.id))
    .where(and(sql`LOWER(TRIM(${locations.name})) = 'projects'`, inArray(items.originFolderId, ids)));
  const available = await db.select({ folderId: items.folderId, quantity: sql<number>`coalesce(sum(${items.quantity}), 0)::int` })
    .from(items).where(inArray(items.folderId, ids)).groupBy(items.folderId);
  const origins = await originLocationsForItems(contexts.map(context => context.item));
  const folderAvailability: Record<string, { availableQuantity: number; reservedQuantity: number }> = {};
  for (const folder of originFolders) folderAvailability[folder.id] = {
    availableQuantity: available.find(row => row.folderId === folder.id)?.quantity ?? 0,
    reservedQuantity: 0,
  };
  for (const { item } of contexts) folderAvailability[item.originFolderId!].reservedQuantity += item.quantity ?? 0;
  return {
    reservedItems: contexts.filter(({ item }) => !currentFolderId || item.originFolderId === currentFolderId)
      .map(({ item, folder, location }) => ({
        ...item, ...reservationFields(item, folder, location, origins.get(item.originFolderId ?? "")),
      })),
    folderAvailability,
  };
}
