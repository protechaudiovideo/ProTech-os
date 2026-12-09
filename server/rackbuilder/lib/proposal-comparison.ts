import type { ProposalRow } from "../api-zod";
import { InputError } from "./proposal-common";
import { checkQuantities, normalize } from "./proposal-planner";

export type ComparisonDecision = { rowId: string; sourceRowId: string | null };
export type ComparisonRowSnapshot = Pick<ProposalRow, "id" | "manufacturer" | "model" | "quantity" | "location">;
export const snapshotComparisonRows = (rows: ProposalRow[]): ComparisonRowSnapshot[] =>
  rows.map(({ id, manufacturer, model, quantity, location }) => ({ id, manufacturer, model, quantity, location }));
export function assertComparisonRows(rows: ProposalRow[], confirmed: ComparisonRowSnapshot[] | null) {
  if (!confirmed || rows.length !== confirmed.length || rows.some((row, index) =>
    row.id !== confirmed[index]?.id || row.manufacturer !== confirmed[index]?.manufacturer ||
    row.model !== confirmed[index]?.model || row.quantity !== confirmed[index]?.quantity ||
    row.location !== confirmed[index]?.location))
    throw new InputError("Compared rows changed after confirmation. Re-review additions, changes and removals before planning or saving.", 409);
}
export function minimumPlaced(rows: ProposalRow[], unplaced: { id: string; quantity: number }[], committed: boolean) {
  return Object.fromEntries(rows.map(row => [
    row.id, committed ? Math.max(0, row.quantity - (unplaced.find(u => u.id === row.id)?.quantity ?? 0)) : 0,
  ])) as Record<string, number>;
}

export function resolveComparison(
  source: ProposalRow[], incoming: ProposalRow[], minimums: Record<string, number>,
  decisions: ComparisonDecision[], removedIds: string[],
) {
  if (decisions.length !== incoming.length || new Set(decisions.map(d => d.rowId)).size !== incoming.length ||
    decisions.some(d => !incoming.some(r => r.id === d.rowId)))
    throw new InputError("Review every new row exactly once");
  const sourceIds = source.map(r => r.id);
  const chosen = decisions.flatMap(d => d.sourceRowId ? [d.sourceRowId] : []);
  if (new Set(chosen).size !== chosen.length || chosen.some(id => !sourceIds.includes(id)))
    throw new InputError("Each existing row may be paired only once");
  const remaining = sourceIds.filter(id => !chosen.includes(id));
  if (new Set(removedIds).size !== removedIds.length ||
    remaining.length !== removedIds.length || remaining.some(id => !removedIds.includes(id)))
    throw new InputError("Explicitly acknowledge each removed row");
  for (const id of removedIds) if ((minimums[id] ?? 0) > 0)
    throw new InputError(`Cannot remove ${id}: ${minimums[id]} units have already been placed in the prior rack`);
  const result = incoming.map(row => {
    const decision = decisions.find(d => d.rowId === row.id)!;
    const before = source.find(r => r.id === decision.sourceRowId);
    if (before && row.quantity < (minimums[before.id] ?? 0))
      throw new InputError(`${before.manufacturer} ${before.model}: quantity cannot fall below ${minimums[before.id]} placed units`);
    const unchanged = before && normalize(before.manufacturer) === normalize(row.manufacturer) && normalize(before.model) === normalize(row.model);
    return before && unchanged && before.deviceId
      ? { ...row, deviceId: before.deviceId, matchReason: "Carried from explicitly paired prior row — review required" }
      : row;
  });
  checkQuantities(result);
  return result;
}