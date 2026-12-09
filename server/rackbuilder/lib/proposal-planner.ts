import type { devices } from "../db";
import type { ProposalRow } from "../api-zod";
import type { RackDoc } from "./version-policy";
import { InputError } from "./proposal-common";

export type CatalogDevice = Pick<typeof devices.$inferSelect, "id" | "manufacturer" | "model" | "category" | "ru" | "depthIn" | "rackMountable" | "width" | "weightLb" | "aliases" | "archived">;
export const normalize = (v: string) => v.normalize("NFKC").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
export function suggestMatches(rows: ProposalRow[], catalog: CatalogDevice[]): ProposalRow[] {
  return rows.map(row => {
    const matches = catalog.filter(d => !d.archived && normalize(d.manufacturer) === normalize(row.manufacturer) &&
      [d.model, ...d.aliases].some(model => normalize(model) === normalize(row.model)));
    return { ...row, deviceId: matches.length === 1 ? matches[0].id : null,
      matchReason: matches.length === 1 ? "Exact normalized manufacturer and model/alias — review required" :
        matches.length > 1 ? "Ambiguous exact matches — select a device" : "No exact match — select a device" };
  });
}
export function checkQuantities(rows: ProposalRow[]) {
  if (rows.length > 500 || rows.some(r => !Number.isInteger(r.quantity) || r.quantity < 1) ||
      rows.reduce((n, r) => n + r.quantity, 0) > 500) throw new InputError("Maximum 500 rows and 500 total whole-unit quantities");
  if (new Set(rows.map(r => r.id)).size !== rows.length) throw new InputError("Row IDs must be unique");
}
function priority(d: CatalogDevice) {
  if (/ups|battery|power|pdu/i.test(d.category)) return 0;
  if ((d.weightLb ?? 0) >= 30 || /amplifier|amplification/i.test(d.category)) return 1;
  if (/network|switch|router|control/i.test(d.category)) return 3;
  return 2;
}
export function planRack(input: { name: string; heightU: number; depthIn: number; rows: ProposalRow[] }, catalog: CatalogDevice[], rackId: string) {
  checkQuantities(input.rows);
  if (!Number.isInteger(input.heightU) || input.heightU < 1 || input.heightU > 60 ||
      !Number.isFinite(input.depthIn) || input.depthIn < 1 || input.depthIn > 60) throw new InputError("Invalid rack dimensions");
  const lookup = new Map(catalog.map(d => [d.id, d]));
  const doc: RackDoc = { version: 1, rack: { id: rackId, name: input.name, heightU: input.heightU, depthIn: input.depthIn, type: "floor" }, devices: [] };
  const unplaced: (ProposalRow & { reason: string })[] = [];
  const eligible: { row: ProposalRow; d: CatalogDevice }[] = [];
  for (const row of input.rows) {
    const d = row.deviceId ? lookup.get(row.deviceId) : undefined;
    const reason = !d ? "No library device selected" : d.archived ? "Archived device" :
      d.rackMountable !== true ? "Not confirmed rack-mountable" :
      d.ru === null || !Number.isInteger(d.ru) || d.ru <= 0 ? "Unknown or unsupported RU; confirm in library" :
      d.depthIn === null || !Number.isFinite(d.depthIn) || d.depthIn <= 0 ? "Unknown depth; confirm in library" :
      d.width !== "full" ? "Half-width or unknown width requires manual shelf/kit placement" :
      d.depthIn > input.depthIn ? "Device exceeds rack depth" : null;
    if (reason) unplaced.push({ ...row, reason });
    else eligible.push({ row, d: d! });
  }
  eligible.sort((a, b) => priority(a.d) - priority(b.d) || (b.d.weightLb ?? 0) - (a.d.weightLb ?? 0) || a.row.id.localeCompare(b.row.id));
  let bottom = 1;
  for (const { row, d } of eligible) {
    let remaining = row.quantity;
    for (let i = 0; i < row.quantity; i++) {
      if (bottom + d.ru! - 1 > input.heightU) break;
      doc.devices.push({ id: `${row.id}-${i}`, modelId: d.id, name: `${d.manufacturer} ${d.model}`.slice(0, 200), uBottom: bottom });
      bottom += d.ru!;
      remaining--;
    }
    if (remaining) unplaced.push({ ...row, quantity: remaining, reason: "Rack capacity exceeded" });
  }
  return { doc, unplaced };
}