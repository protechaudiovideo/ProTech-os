import { inArray } from "drizzle-orm";
import { db, devices } from "../db";
import { z } from "zod";
import type { RackDoc } from "./version-policy";
import { inspectCapturedDoc, selectSnapshots, type DeviceSnapshot } from "./snapshot-validation";

export type { DeviceSnapshot } from "./snapshot-validation";
export const snapshot = (d: typeof devices.$inferSelect): DeviceSnapshot => {
  const { createdAt, updatedAt, msrp, dealerCost, aliases, ...fields } = d;
  return { ...fields, missing: false };
};
export async function inspectDoc(doc: RackDoc, previous: DeviceSnapshot[] = []) {
  const oldIds = new Set(previous.map(d => d.id));
  const ids = [...new Set(doc.devices.map(d => d.modelId))].filter(id => !oldIds.has(id) && z.string().guid().safeParse(id).success);
  const records = ids.length ? await db.select().from(devices).where(inArray(devices.id, ids)) : [];
  return inspectCapturedDoc(doc, selectSnapshots(doc, previous, records.map(snapshot)));
}