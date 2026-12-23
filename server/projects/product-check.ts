import { sql } from "drizzle-orm";
import { productCheckHold } from "@shared/product-checks";
import type { Item } from "@shared/schema/projects";
import type { Db } from "../db";
import { conflict } from "../lib/http";
import { openProductChecks } from "../purchasing/product-check-data";

const key = (value: string | null) => (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const yes = (value: string | null) => key(value) === "yes";

// Legacy Yes means every required unit only when there is no explicit count.
// Clearing a partial count or raising the requirement can therefore add units.
function progress(item: Item) {
  const required = item.qtyRequired ?? 0;
  return {
    staged: item.qtyStaged ?? (yes(item.inBinReady) ? required : 0),
    installed: item.qtyInstalled ?? (yes(item.installed) ? required : 0),
  };
}

function advances(before: Item, after: Item) {
  const old = progress(before);
  const next = progress(after);
  if (next.staged > old.staged || next.installed > old.installed ||
      (after.qtyFromLocker ?? 0) > (before.qtyFromLocker ?? 0)) return true;
  for (const field of ["inBinReady", "installed", "testedProvisioned"] as const) {
    if (yes(after[field]) && !yes(before[field])) return true;
  }
  if (key(after.inBinReady) === "taken" && key(before.inBinReady) !== "taken") return true;
  for (const field of ["lastUpdatedStatus1", "lastUpdatedStatus2"] as const) {
    const status = key(after[field]);
    if (status !== key(before[field]) && ["staged", "van", "taken", "installed"].includes(status)) return true;
  }
  return (["itemName", "brand", "modelPartSku"] as const).some(field => key(after[field]) !== key(before[field]));
}

// The caller holds the same item row lock used when opening/resolving a check.
// Check by line ID even after a room or list correction invalidates its evidence.
export async function guardProductCheck(tx: Db, before: Item, after: Item, deduct: boolean) {
  if (!deduct && !advances(before, after)) return;
  // Pre-0108 databases have no holds. Never suppress a failed lookup once installed.
  const [schema] = (await tx.execute(sql`select to_regclass('purchasing.product_checks') is not null as available`)).rows;
  if (schema?.available === false) return;
  if ((await openProductChecks(tx, [before.id])).has(before.id)) throw conflict(productCheckHold, "product_check");
}
