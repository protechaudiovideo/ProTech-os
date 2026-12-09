import { z } from "zod";
import type { devices, LayoutTrayItem } from "../db";
import type { RackDoc } from "./version-policy";
import type { DeviceSnapshot } from "./rack-snapshots";
import { inspectCapturedDoc, selectSnapshots } from "./snapshot-validation";
import { snapshot } from "./rack-snapshots";
import { InputError } from "./proposal-common";

export const templateInput = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).default(""),
  doc: z.object({
    version: z.literal(1),
    rack: z.object({ id: z.string().min(1).max(100), name: z.string().min(1).max(200),
      heightU: z.number().int().min(1).max(100), depthIn: z.number().positive().max(100),
      type: z.enum(["floor", "wall", "swing"]) }).strict(),
    devices: z.array(z.object({ id: z.string().min(1).max(100), modelId: z.string().guid(),
      name: z.string().min(1).max(200), uBottom: z.number().int().min(1) }).strict()).max(500),
  }).strict(),
}).strict();

export const standardsInput = z.object({
  expectedRevision: z.number().int().positive(),
  ventilationGapU: z.number().int().min(0).max(10),
  reservedU: z.array(z.number().int().min(1).max(100)).max(100),
  groupOrder: z.array(z.string().trim().min(1).max(100)).max(50),
  heavyLow: z.boolean(),
}).strict().refine(x => new Set(x.reservedU).size === x.reservedU.length &&
  new Set(x.groupOrder.map(v => v.toLowerCase())).size === x.groupOrder.length,
  "Duplicate reserved U or equipment group");

export type Standards = { ventilationGapU: number; reservedU: number[]; groupOrder: string[]; heavyLow: boolean };
export type Catalog = typeof devices.$inferSelect;
export const diffDocs = (before: RackDoc, after: RackDoc) => {
  const old = new Map(before.devices.map(d => [d.id, d]));
  const next = new Map(after.devices.map(d => [d.id, d]));
  return {
    added: after.devices.filter(d => !old.has(d.id)),
    removed: before.devices.filter(d => !next.has(d.id)),
    moved: after.devices.filter(d => old.has(d.id) && old.get(d.id)!.uBottom !== d.uBottom)
      .map(d => ({ id: d.id, from: old.get(d.id)!.uBottom, to: d.uBottom })),
  };
};
export function reviewLayout(doc: RackDoc, catalog: Catalog[], standards: Standards,
  previous?: RackDoc, retained: DeviceSnapshot[] = []) {
  // A saved rack/template's historical specs take precedence over today's library.
  // Only genuinely new model IDs may use live catalog rows.
  const live = catalog.map(snapshot);
  const selected = selectSnapshots(doc, retained, live);
  const lookup = new Map(selected.map(d => [d.id, d]));
  const seen = new Set<string>();
  for (const p of doc.devices) {
    if (seen.has(p.id)) throw new InputError("Duplicate placement ID");
    seen.add(p.id);
  }
  const inspected = inspectCapturedDoc(doc, selected);
  const findings = [...inspected.findings];
  const add = (code: string, message: string, ids: string[]) =>
    findings.push({ severity: "error" as const, code, message, placementIds: ids });
  for (const p of doc.devices) {
    const d = lookup.get(p.modelId);
    if (!d || d.archived || !Number.isInteger(d.ru) || d.ru === null || d.ru < 1) {
      add("unknown_dimensions", "Equipment RU is unknown; manual review required", [p.id]); continue;
    }
    const occupied = Array.from({ length: d.ru }, (_, i) => p.uBottom + i);
    if (occupied.some(u => standards.reservedU.includes(u)))
      add("reserved_u", "Placement occupies an administrator-reserved U", [p.id]);
    if (standards.heavyLow && d.weightLb !== null && d.weightLb >= 30 &&
      p.uBottom + d.ru - 1 > Math.ceil(doc.rack.heightU / 2))
      findings.push({ severity: "warning" as const, code: "heavy_high", message: "Heavy equipment should be low in the rack", placementIds: [p.id] });
    if (standards.ventilationGapU && /amplif/i.test(d.category ?? "")) {
      const top = p.uBottom + d.ru;
      if (doc.devices.some(other => other.id !== p.id && lookup.get(other.modelId)?.ru &&
        other.uBottom < top + standards.ventilationGapU &&
        other.uBottom + (lookup.get(other.modelId)?.ru ?? 0) > top))
        add("ventilation_gap", "Amplifier requires the configured free-U gap above it", [p.id]);
    }
  }
  const ordered = doc.devices.map(p => ({ p, d: lookup.get(p.modelId) })).filter(x => x.d);
  for (let i = 0; i < ordered.length; i++) for (let j = i + 1; j < ordered.length; j++) {
    const a = standards.groupOrder.findIndex(g => g.toLowerCase() === ordered[i].d!.category?.toLowerCase());
    const b = standards.groupOrder.findIndex(g => g.toLowerCase() === ordered[j].d!.category?.toLowerCase());
    if (a >= 0 && b >= 0 && a < b && ordered[i].p.uBottom > ordered[j].p.uBottom)
      findings.push({ severity: "warning" as const, code: "group_order", message: "Equipment group order differs from team standard",
        placementIds: [ordered[i].p.id, ordered[j].p.id] });
  }
  return { doc, snapshots: inspected.snapshots, totals: inspected.totals, findings,
    valid: !findings.some(f => f.severity === "error"),
    diff: diffDocs(previous ?? { ...doc, devices: [] }, doc) };
}

export function eligibleReason(d: Catalog | DeviceSnapshot | undefined, depth: number): string | null {
  return !d ? "Device not in library" : d.archived ? "Archived library device" :
    d.rackMountable !== true ? "Rack mounting not confirmed" :
    d.ru === null || !Number.isInteger(d.ru) || d.ru < 1 ? "Unknown or unsupported RU" :
    d.depthIn === null || d.depthIn <= 0 ? "Unknown device depth" :
    d.width !== "full" ? "Width unknown or half-width; manual shelf review needed" :
    d.depthIn > depth ? "Device exceeds rack depth" : null;
}

/** Preserve all other rows and decrement exactly the quantity committed to a new rack version. */
export function consumeLayoutTray(tray: LayoutTrayItem[], deviceId: string, quantity: number) {
  if (!Number.isSafeInteger(quantity) || quantity < 1 ||
    tray.filter(item => item.deviceId === deviceId).reduce((n, item) => n + item.quantity, 0) < quantity)
    throw new InputError("Requested quantity exceeds remaining tray", 409);
  let remaining = quantity;
  return tray.flatMap(row => {
    if (row.deviceId !== deviceId || remaining === 0) return [row];
    const take = Math.min(row.quantity, remaining); remaining -= take;
    return row.quantity > take ? [{ ...row, quantity: row.quantity - take }] : [];
  });
}

/** project_racks initializes currentVersion to 1, matching its first inserted rack_versions row. */
export function acceptedRackVersion(rackCurrentVersion: number, newRack: boolean) {
  if (!Number.isSafeInteger(rackCurrentVersion) || rackCurrentVersion < 1)
    throw new InputError("Invalid rack head version", 409);
  return newRack ? rackCurrentVersion : rackCurrentVersion + 1;
}