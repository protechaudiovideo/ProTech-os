import type { devices } from "../db";
import { validateRack, type Equipment, type Finding } from "./validation";
import type { RackDoc } from "./version-policy";
import { emptySummary } from "./version-policy";

export type DeviceSnapshot = Omit<typeof devices.$inferSelect, "createdAt" | "updatedAt" | "msrp" | "dealerCost" | "aliases" | "manufacturer" | "category" | "artworkUrl" | "artworkProvenance"> &
  { manufacturer: string | null; category: string | null; missing: boolean; artworkUrl?: string | null; artworkProvenance?: string | null };

/** Existing IDs retain their captured specs. Only genuinely new IDs use the current catalog. */
export function selectSnapshots(doc: RackDoc, previous: DeviceSnapshot[], current: DeviceSnapshot[]) {
  const old = new Map(previous.map(d => [d.id, d]));
  const live = new Map(current.map(d => [d.id, d]));
  return [...new Set(doc.devices.map(d => d.modelId))].map(id => {
    if (old.has(id)) return old.get(id)!;
    if (live.has(id)) return live.get(id)!;
    // Unknown legacy IDs retain their visible label; unknown specifications stay null.
    return { id, manufacturer: null, model: doc.devices.find(d => d.modelId === id)!.name,
      category: null, missing: true, ru: null, width: null, depthIn: null, weightLb: null, watts: null,
      btuOverride: null, poeDrawW: null, poeBudgetW: null, networkPorts: null, powerCapacityW: null,
      outletCount: null, rackMountable: null, requiredRackKit: null, productUrl: null, notes: null,
      verified: false, archived: true } satisfies DeviceSnapshot;
  });
}

/** Validate exactly the saved historical specification, never a revised library row. */
export function inspectCapturedDoc(doc: RackDoc, snapshots: DeviceSnapshot[]) {
  const lookup = new Map(snapshots.map(d => [d.id, d]));
  const catalog = new Map<string, Equipment>();
  for (const item of snapshots) {
    if (!item.missing && !item.archived && item.category !== null)
      catalog.set(item.id, { ...item, category: item.category });
  }
  const validation = validateRack({
    heightU: doc.rack.heightU, depthIn: doc.rack.depthIn,
    placements: doc.devices.map(d => ({ id: d.id, deviceId: d.modelId, uBottom: d.uBottom })),
  }, catalog);
  const findings: Finding[] = [...validation.findings];
  const totals = emptySummary();
  for (const placed of doc.devices) {
    const item = lookup.get(placed.modelId);
    if (!item || item.missing || !item.verified || item.archived) findings.push({
      severity: "error", code: "unverified_device",
      message: "Device has no captured specification, is missing, archived, or was unverified when saved",
      placementIds: [placed.id],
    });
    if (item?.ru == null) totals.unknownRu++; else totals.knownRu += item.ru;
    if (item?.watts == null) totals.unknownWatts++; else totals.knownWatts += item.watts;
    if (item?.btuOverride != null) totals.knownBtu += item.btuOverride;
    else if (item?.watts == null) totals.unknownBtu++;
    else totals.knownBtu += item.watts * 3.412141633;
    if (item?.weightLb == null) totals.unknownWeight++; else totals.knownWeightLb += item.weightLb;
    if (item?.poeDrawW == null) totals.unknownPoeDraw++; else totals.knownPoeDrawW += item.poeDrawW;
  }
  return { snapshots, findings, totals, valid: !findings.some(f => f.severity === "error") };
}