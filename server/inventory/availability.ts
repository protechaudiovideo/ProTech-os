// Stock can't be promised twice (plan 5.1, SPN-060; the "Sanus mount" bug).
// Two kinds of reservation exist:
//  1. stock moved into a job's folder under the "Projects" location (already in Inventory's reservation fields:
//     availableQuantity 0, reservedQuantity n);
//  2. a Projects (job) line set to the "Inventory" status: the job will pull it from stock, but nothing has
//     moved yet. Before this change that stock still showed as fully available, so a second job could
//     promise the same unit.
// This file subtracts (2) from the stock it will come from: the inventory item the line is linked to
// (project_item_inventory_links), else the item with the same name, or with the line's part number as
// barcode (the same rule the deductions use), outside the Projects location. A line stops counting once its
// stock moved into a project folder or was deducted.
import { sql } from "drizzle-orm";
import { isProjectsLocation } from "@shared/inventory/reserved-items";
import { db } from "./db";
import { countableShelf } from "./countable-shelf";

export interface PromiseLine {
  projectItemId: string;
  projectId: string;
  projectName: string;
  itemName: string;
  quantity: number;
}

export interface Promised {
  promisedQuantity: number;
  promisedTo: Array<{ projectName: string; quantity: number }>;
}

type Reader = Pick<typeof db, 'execute'>;
type Row = Record<string, unknown>;

/** Projects lines waiting to be pulled from stock ("Inventory" status), with their explicit inventory link if any. */
export async function openInventoryPromises(database: Reader = db, overview?: { projectId?: string }): Promise<Array<PromiseLine & { linkedItemId: string | null; sku: string | null }>> {
  // Suppress stale pull tasks without releasing a still-unreconciled hold.
  // Physical availability keeps protecting promised stock until a deduction,
  // transfer or reviewed correction actually clears it.
  const rows = (await database.execute(sql`
    select i.id, i.project_id, p.name as project_name, coalesce(i.item_name, '') as item_name, i.model_part_sku,
      greatest(coalesce(nullif(i.qty_from_locker, 0), i.qty_required, 0) - coalesce((
        select sum(c.quantity) from purchasing.room_requirements rr join purchasing.custody c on c.requirement_id=rr.id
        where rr.item_id=i.id and rr.archived_at is null and c.inventory_id is not null
          and c.state not in ('released','restocked','returned')
      ), 0), 0) as qty, l.inventory_item_id,
      greatest(coalesce(i.qty_required,0)-coalesce(i.qty_installed,0),0) as outstanding
    from projects.items i
    join projects.projects p on p.id = i.project_id
    left join inventory.project_item_inventory_links l on l.project_item_id = i.id
    where lower(trim(coalesce(i.last_updated_status_1, ''))) = 'inventory'
      and lower(trim(coalesce(p.status, 'Active'))) not in ('archived', 'complete', 'completed')
      and lower(trim(coalesce(i."group",''))) not in ('return','returns')
      and lower(coalesce(i.who_supplies_item,'')) !~ '(client|customer)'
      ${overview ? sql`
        and lower(trim(coalesce(i.installed,''))) <> 'yes'
        and coalesce(i.qty_required,0) > coalesce(i.qty_installed,0)` : sql``}
      ${overview?.projectId ? sql`and i.project_id = ${overview.projectId}` : sql``}
      and not exists (select 1 from inventory.items r where r.source_item_id = i.id)
      and not exists (select 1 from inventory.project_inventory_deductions d where d.project_item_id = i.id and d.result = 'applied' and d.restored_at is null)
    order by i.created_at, i.id`)).rows as Row[];
  return rows
    .map((r) => ({
      projectItemId: String(r.id), projectId: String(r.project_id), projectName: String(r.project_name), itemName: String(r.item_name),
      quantity: overview ? Math.min(Number(r.qty ?? 0), Number(r.outstanding ?? r.qty)) : Number(r.qty ?? 0),
      linkedItemId: r.inventory_item_id ? String(r.inventory_item_id) : null, sku: r.model_part_sku ? String(r.model_part_sku) : null,
    }))
    .filter((r) => r.quantity > 0);
}

/** Legacy name-based holds, indexed by source line and counted stock ID. */
export type HoldCredits = Map<string,Map<string,number>>;
interface StockRow {
  id: string;
  name: string;
  barcode?: string | null;
  quantity?: number | null;
  locationName?: string | null;
  isReserved?: boolean;
  canDeduct?: boolean;
}

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Count existing room holds and links first, then exact barcodes, then older name-based promises.
 * Preserve the supplied order within each group. A promise alone does not verify model compatibility.
 * `candidates` must include every stock row a line could come from (not only the rows on screen).
 */
export function allocatePromises(candidates: StockRow[], promises: Awaited<ReturnType<typeof openInventoryPromises>>, credits?:HoldCredits): Map<string, Promised> {
  const out = new Map<string, Promised>();
  const free = new Map(candidates.map((c) => [c.id, Math.max(0, Number(c.quantity ?? 0))]));
  const take = (row: StockRow, line: PromiseLine, want: number) => {
    const q = Math.min(want, free.get(row.id) ?? 0);
    if (q <= 0) return 0;
    free.set(row.id, (free.get(row.id) ?? 0) - q);
    const p = out.get(row.id) ?? { promisedQuantity: 0, promisedTo: [] };
    if (credits && line.projectItemId) {
      const byRow=credits.get(line.projectItemId) ?? new Map<string,number>();
      byRow.set(row.id,(byRow.get(row.id)??0)+q);
      credits.set(line.projectItemId,byRow);
    }
    p.promisedQuantity += q;
    const existing = p.promisedTo.find((x) => x.projectName === line.projectName);
    if (existing) existing.quantity += q;
    else p.promisedTo.push({ projectName: line.projectName, quantity: q });
    out.set(row.id, p);
    return q;
  };
  const stock = candidates.filter((c) => !c.isReserved && !isProjectsLocation(c.locationName ?? ""));
  const byId = new Map(stock.map(row => [row.id, row]));
  const byName = new Map<string, StockRow[]>();
  const byCode = new Map<string, StockRow[]>();
  for (const row of stock) {
    for (const [index, key] of [[byName, norm(row.name)], [byCode, norm(row.barcode)]] as const) {
      if (!key) continue;
      const group = index.get(key) ?? [];
      group.push(row);
      index.set(key, group);
    }
  }
  for (const line of promises) {
    if (!line.linkedItemId) continue;
    const row = byId.get(line.linkedItemId);
    if (row) take(row, line, line.quantity);
  }
  const remaining = promises.filter(line => !line.linkedItemId).map(line => {
    let want = line.quantity;
    for (const row of byCode.get(norm(line.sku)) ?? []) {
      want -= take(row, line, want);
      if (!want) break;
    }
    return { line, want };
  });
  for (const { line, want } of remaining) {
    let left = want;
    for (const row of byName.get(norm(line.itemName)) ?? []) {
      if (left <= 0) break;
      left -= take(row, line, left);
    }
  }
  return out;
}

/** Every stock row a promise could draw from, for rows matching these names/barcodes (or linked ids). */
async function stockFor(names: string[], ids: string[], database: Reader = db): Promise<StockRow[]> {
  if (!names.length && !ids.length) return [];
  const list = (v: string[]) => (v.length ? sql.join(v.map((x) => sql`${x}`), sql`, `) : sql`null`);
  const rows = (await database.execute(sql`
    select it.id, it.name, it.barcode, it.quantity, loc.name as location_name,
      ${countableShelf} as can_deduct
    from inventory.items it join inventory.folders f on f.id = it.folder_id join inventory.locations loc on loc.id = f.location_id
    where lower(trim(loc.name)) <> 'projects' and (
      lower(trim(regexp_replace(it.name, '[[:space:]]+', ' ', 'g'))) in (${list(names)})
      or lower(trim(regexp_replace(it.barcode, '[[:space:]]+', ' ', 'g'))) in (${list(names)})
      or it.id in (${list(ids)}))
    order by loc.sort_order, loc.name, f.sort_order, f.name, it.sort_order, it.created_at, it.id`)).rows as Row[];
  return rows.map((r) => ({ id: String(r.id), name: String(r.name), barcode: (r.barcode as string | null) ?? null, quantity: Number(r.quantity ?? 0), locationName: String(r.location_name), canDeduct: r.can_deduct === true }));
}

/** Promised quantities for every stock row that open promises could draw from. */
async function allocations(database: Reader, credits?: HoldCredits) {
  const promises = await openInventoryPromises(database);
  // Pulled and inspected units remain on hand until their room is staged.
  const held = await database.execute<{ id:string; quantity:number; project:string }>(sql`
    select c.inventory_id as id,sum(c.quantity)::int as quantity,coalesce(p.name,'Reserved project') as project
    from purchasing.custody c join purchasing.room_requirements r on r.id=c.requirement_id
    left join projects.projects p on p.id=r.project_id
    join projects.items i on i.id=r.item_id and i.project_id=r.project_id
    where lower(trim(i.last_updated_status_1))='inventory' and not c.stock_deducted
      and lower(trim(coalesce(i."group",''))) not in ('return','returns')
      and lower(coalesce(i.who_supplies_item,'')) !~ '(client|customer)'
      and c.state in ('reserved','received','usable','damaged') and c.inventory_id is not null group by c.inventory_id,p.id,p.name`);
  const names = [...new Set(promises.flatMap((p) => [norm(p.itemName), norm(p.sku)]).filter(Boolean))];
  const ids = promises.map((p) => p.linkedItemId).filter((x): x is string => !!x);
  const fixed = held.rows.map(r => ({projectItemId:'',projectId:'',projectName:r.project,itemName:'',quantity:r.quantity,linkedItemId:r.id,sku:null}));
  const stock = await stockFor(names, [...ids, ...fixed.map(h=>h.linkedItemId)], database);
  return { stock, promises, totals: allocatePromises(stock, [...fixed,...promises], credits) };
}

export async function promisedStock(database: Reader = db, credits?: HoldCredits): Promise<Map<string, Promised>> {
  return (await allocations(database, credits)).totals;
}

// The broad hold protects stock from being promised twice. A physical movement
// needs one unambiguous, countable source and the entire quantity on that row.
// Never silently pick a different row because another project used the first.
export async function projectStockAllocations(database: Reader = db) {
  const credits: HoldCredits = new Map();
  const { stock, promises, totals } = await allocations(database, credits);
  const result = new Map<string, {
    inventoryItemId: string; locationName: string; onHand: number; available: number; quantity: number;
  }>();
  for (const line of promises) {
    const sku = norm(line.sku);
    let matches = line.linkedItemId
      ? stock.filter(row => row.id === line.linkedItemId)
      : stock.filter(row => sku && norm(row.barcode) === sku);
    if (!line.linkedItemId && !matches.length && norm(line.itemName)) {
      matches = stock.filter(row => norm(row.name) === norm(line.itemName) &&
        (!sku || !norm(row.barcode) || sku === norm(row.barcode)));
    }
    const row = matches[0];
    if (matches.length !== 1 || !row?.canDeduct) continue;
    const onHand = Number(row.quantity ?? 0);
    result.set(line.projectItemId, {
      inventoryItemId: row.id, locationName: row.locationName ?? '', onHand,
      available: Math.max(0, onHand - (totals.get(row.id)?.promisedQuantity ?? 0)),
      quantity: credits.get(line.projectItemId)?.get(row.id) ?? 0,
    });
  }
  return result;
}

/**
 * Adds promisedQuantity / promisedTo to search rows and lowers availableQuantity by what is promised, so a
 * search (people and bots) never offers the same unit twice. Rows in project folders keep their reserved fields.
 */
export async function withPromises<T extends { id: string; availableQuantity: number | null; isReserved: boolean }>(rows: T[], database = db): Promise<Array<T & Promised>> {
  const promised = rows.length ? await promisedStock(database) : new Map<string, Promised>();
  return rows.map((r) => {
    const p = promised.get(r.id) ?? { promisedQuantity: 0, promisedTo: [] };
    return { ...r, ...p, availableQuantity: r.isReserved || r.availableQuantity === null ? r.availableQuantity : Math.max(0, r.availableQuantity - p.promisedQuantity) };
  });
}

export interface ProductAvailability {
  name: string;
  onHand: number;
  inProjectFolders: number;
  promised: number;
  available: number;
  locations: Array<{ itemId: string; location: string; folder: string; quantity: number; reserved: boolean; projectName: string | null; promised: number }>;
  promisedTo: Array<{ projectName: string; quantity: number }>;
}

/**
 * Availability by product name for a search: stock outside project folders, stock already in project folders
 * (reserved), stock promised to jobs, and what is truly free.
 */
export async function availabilityFor(query: string, database = db): Promise<ProductAvailability[]> {
  const like = `%${query.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const rows = (await database.execute(sql`
    select it.id, it.name, it.barcode, it.quantity, loc.name as location_name, f.name as folder_name
    from inventory.items it join inventory.folders f on f.id = it.folder_id join inventory.locations loc on loc.id = f.location_id
    where it.name ilike ${like} or it.barcode ilike ${like} or ${it_tags(like)}
    order by loc.sort_order, loc.name, f.sort_order, f.name, it.sort_order, it.created_at limit 500`)).rows as Row[];
  const promised = await promisedStock(database);
  const byName = new Map<string, ProductAvailability>();
  for (const r of rows) {
    const key = norm(r.name);
    const reserved = isProjectsLocation(String(r.location_name));
    const qty = Number(r.quantity ?? 0);
    const p = promised.get(String(r.id));
    const a = byName.get(key) ?? { name: String(r.name), onHand: 0, inProjectFolders: 0, promised: 0, available: 0, locations: [], promisedTo: [] };
    if (reserved) a.inProjectFolders += qty;
    else a.onHand += qty;
    a.promised += p?.promisedQuantity ?? 0;
    for (const t of p?.promisedTo ?? []) {
      const e = a.promisedTo.find((x) => x.projectName === t.projectName);
      if (e) e.quantity += t.quantity;
      else a.promisedTo.push({ ...t });
    }
    a.locations.push({ itemId: String(r.id), location: String(r.location_name), folder: String(r.folder_name), quantity: qty, reserved, projectName: reserved ? String(r.folder_name) : null, promised: p?.promisedQuantity ?? 0 });
    byName.set(key, a);
  }
  return [...byName.values()].map((a) => ({ ...a, available: Math.max(0, a.onHand - a.promised) }));
}

function it_tags(like: string) {
  return sql`it.tags::text ilike ${like}`;
}
