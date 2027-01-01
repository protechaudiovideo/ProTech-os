import { sql } from "drizzle-orm";
import type { ProjectStockLine, ReservationOverview } from "@shared/inventory/reservation-overview";
import { openInventoryPromises, projectStockAllocations } from "./availability";
import { countableShelf } from "./countable-shelf";
import { db } from "./db";

type Folder = ReservationOverview["folders"][number];

/** Read-only. Folder names can be reused, so only a source line can establish a job link. */
export async function reservationOverview(
  canReadProjects: boolean,
  projectId?: string,
  database = db,
  canEditProjects = false,
): Promise<ReservationOverview> {
  const settings = canReadProjects ? (await database.execute<{ deductions: boolean }>(sql`
    select exists(select 1 from projects.feature_settings where id='inventory_webhook' and enabled) as deductions
    from projects.feature_settings where id='inventory_app' and enabled
  `)).rows[0] : undefined;
  const connected = !!settings;
  if (projectId !== undefined && !connected) return { connected, folders: [], pending: [] };

  // With the connection off, don't read Projects at all. With it on, retain rows with
  // missing or retired jobs in physical totals but don't offer links to those jobs.
  const rows = await database.execute<{
    id: string; name: string; location_id: string; location_slug: string | null; slug: string | null;
    project_id: string | null; project_name: string | null;
    line_count: string; unit_count: string; unknown_count: string;
  }>(sql`
    select f.id, f.name, f.location_id, loc.slug as location_slug, f.slug,
      ${connected ? sql`p.id as project_id, p.name as project_name` : sql`null as project_id, null as project_name`},
      count(i.id) as line_count, coalesce(sum(i.quantity), 0) as unit_count,
      count(i.id) filter (where origin.id is null) as unknown_count
    from inventory.locations loc
    join inventory.folders f on f.location_id = loc.id
    left join inventory.items i on i.folder_id = f.id
    left join inventory.folders origin on origin.id = i.origin_folder_id
    ${connected ? sql`
      left join projects.items line on line.id = i.source_item_id
      left join projects.projects p on p.id = line.project_id
        and lower(trim(coalesce(p.status, 'Active'))) not in ('archived', 'complete', 'completed')
    ` : sql``}
    where lower(trim(loc.name)) = 'projects'
      ${projectId !== undefined ? sql`and p.id = ${projectId}` : sql``}
    group by loc.id, loc.slug, loc.sort_order, f.id, f.name, f.location_id, f.slug, f.sort_order
      ${connected ? sql`, p.id, p.name` : sql``}
    order by loc.sort_order, loc.id, f.sort_order, f.name, f.id, project_name, project_id
  `);
  const folders = new Map<string, Folder>();
  for (const row of rows.rows) {
    let folder = folders.get(row.id);
    if (!folder) {
      folder = {
        id: row.id, name: row.name, locationId: row.location_id, locationSlug: row.location_slug,
        slug: row.slug, lineCount: 0, unitCount: 0, unknownCount: 0, links: [],
      };
      folders.set(row.id, folder);
    }
    const lineCount = Number(row.line_count);
    folder.lineCount += lineCount;
    folder.unitCount += Number(row.unit_count);
    folder.unknownCount += Number(row.unknown_count);
    if (row.project_id && row.project_name != null) {
      folder.links.push({ projectId: row.project_id, projectName: row.project_name, lineCount });
    }
  }

  // Demand is per project line, before it is allocated to any available stock.
  const pending = connected ? (await openInventoryPromises(database, { projectId }))
    .filter(line => projectId === undefined || line.projectId === projectId)
    .map(({ projectId, projectName, projectItemId, itemName, quantity }) =>
      ({ projectId, projectName, projectItemId, itemName, quantity })) : [];
  const rooms = connected ? await database.execute<{ projectId:string; projectName:string; reserved:number; pulled:number }>(sql`
    select p.id as "projectId", p.name as "projectName",
      coalesce(sum(c.quantity) filter (where not c.stock_deducted),0)::int as reserved,
      coalesce(sum(c.quantity) filter (where c.stock_deducted),0)::int as pulled
    from purchasing.room_requirements r
    join purchasing.custody c on c.requirement_id=r.id
    join projects.items i on i.id=r.item_id and i.project_id=r.project_id
    join projects.projects p on p.id=i.project_id
    where r.archived_at is null and lower(trim(coalesce(p.status,'Active'))) not in ('archived','completed','complete')
      and c.inventory_id is not null and lower(trim(i.last_updated_status_1)) = 'inventory'
      and ((not c.stock_deducted and c.state in ('reserved','received','usable','damaged'))
        or (c.stock_deducted and c.state in ('received','usable','staged','loaded','installed')))
      ${projectId ? sql`and p.id=${projectId}` : sql``}
    group by p.id,p.name order by p.name,p.id`) : null;
  const overview: ReservationOverview = { folders: [...folders.values()], connected, pending };
  if (rooms?.rows.length) overview.roomStock = rooms.rows;
  if (settings) {
    overview.stockLines = await stockLines(database, pending, projectId, canEditProjects, settings.deductions);
  }
  return overview;
}

type LineState = Pick<ProjectStockLine, "projectId" | "projectName" | "projectItemId" | "itemName" |
  "room" | "sku" | "inBinReady" | "pickupLocation1" | "updatedAt" | "stagedAt" | "inventoryItemId" |
  "locationName" | "onHand"> & {
  deducted: number | null;
  active: boolean;
  inventory: boolean;
  installed: boolean;
  required: number;
  requested: number;
  stagedCount: number;
  countable: boolean;
  roomHold: boolean;
  productCheck: boolean;
  stockFlag: boolean;
};

function reviewReason(row: LineState, requested: number, allocated: number | undefined, enabled: boolean) {
  if (["yes", "taken"].includes(row.inBinReady?.trim().toLowerCase() ?? "")) {
    return "Already marked staged or taken. Verify stock before correcting the line.";
  }
  if (row.roomHold) return "Stage this item through its room assignment.";
  if (row.installed || row.requested > row.required || row.requested !== requested || (row.stagedCount && row.stagedCount !== requested)) {
    return "Check partial quantities in Projects.";
  }
  if (row.stockFlag) return "Resolve the existing stock conflict before staging.";
  if (row.productCheck) return "Resolve the product check before staging.";
  if (!enabled) return "Stock deductions are turned off in Projects.";
  if (allocated === undefined) return "Confirm the stock match and quantity.";
  if (allocated < requested) return "Not enough available stock for this line.";
  return null;
}

/**
 * Only the deduction ledger proves a stage removed stock. Never infer one from
 * an older Yes flag, a name, a location change or a supplier's delivery.
 */
async function stockLines(
  database: typeof db, pending: ReservationOverview["pending"], projectId: string | undefined,
  canEdit: boolean, enabled: boolean,
): Promise<ProjectStockLine[]> {
  const requests = new Map(pending.map(line => [line.projectItemId, line]));
  const details = database.execute<LineState>(sql`
    select i.id as "projectItemId", p.id as "projectId", p.name as "projectName",
      coalesce(nullif(d.item_name, ''), i.item_name, '') as "itemName", i.location as room,
      coalesce(nullif(d.model_part_sku, ''), i.model_part_sku) as sku, i.in_bin_ready as "inBinReady",
      i.pickup_location_1 as "pickupLocation1", to_char(i.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt",
      lower(trim(coalesce(p.status,'Active'))) not in ('archived','completed','complete') as active,
      lower(trim(coalesce(i.last_updated_status_1,''))) = 'inventory' as inventory,
      (lower(trim(coalesce(i.installed,''))) = 'yes' or coalesce(i.qty_installed,0)>0) as installed,
      coalesce(i.qty_staged,0) as "stagedCount", coalesce(i.qty_required,0) as required,
      coalesce(nullif(i.qty_from_locker,0),i.qty_required,0) as requested,
      coalesce(${countableShelf},false) as countable,
      exists(select 1 from inventory.project_deduction_flags flag
        where flag.project_item_id=i.id and flag.resolved_at is null) as "stockFlag",
      exists(select 1 from purchasing.product_checks pc where pc.item_id=i.id and pc.resolved_at is null) as "productCheck",
      exists(select 1 from purchasing.room_requirements r join purchasing.custody c on c.requirement_id=r.id
        where r.item_id=i.id and c.inventory_id is not null and c.state not in ('released','restocked','returned')) as "roomHold",
      d.requested_qty as deducted, to_char(d.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "stagedAt",
      d.inventory_item_id as "inventoryItemId", loc.name as "locationName", it.quantity as "onHand"
    from projects.items i join projects.projects p on p.id=i.project_id
    left join inventory.project_inventory_deductions d on d.project_item_id=i.id and d.project_id=i.project_id
      and d.result='applied' and d.restored_at is null and d.from_status='Inventory' and d.to_status='Staged'
    left join inventory.items it on it.id=d.inventory_item_id
    left join inventory.folders f on f.id=it.folder_id
    left join inventory.locations loc on loc.id=f.location_id
    where p.history_of_id is null and (d.id is not null or i.id=any(${sql.param([...requests.keys()])}::text[]))
      ${projectId !== undefined ? sql`and i.project_id=${projectId}` : sql``}
    order by d.created_at desc nulls first, i.id`);
  // Allocate across all projects first, even on a project-filtered read.
  const [{ rows }, allocations] = await Promise.all([details, pending.length ? projectStockAllocations(database) : undefined]);
  const lines: ProjectStockLine[] = [];
  for (const row of rows) {
    const { projectId, projectName, projectItemId, itemName, room, sku, inBinReady, pickupLocation1, updatedAt, stagedAt } = row;
    const base = { projectId, projectName, projectItemId, itemName, room, sku, inBinReady, pickupLocation1, updatedAt, stagedAt };
    if (row.deducted !== null) {
      const canUndo = canEdit && enabled && row.active && row.inventory && !row.installed && !row.roomHold &&
        inBinReady?.trim().toLowerCase() === "yes" && row.countable && row.onHand !== null && row.onHand >= 0 &&
        row.deducted <= row.required && (!row.stagedCount || row.stagedCount === row.deducted);
      lines.push({ ...base, quantity: row.deducted, status: "staged", inventoryItemId: row.inventoryItemId,
        locationName: row.locationName, onHand: row.onHand, available: null, canStage: false, canUndo, reason: null });
      continue;
    }
    const request = requests.get(projectItemId);
    if (!request || !row.active || !row.inventory) continue;
    const match = allocations?.get(projectItemId);
    const reason = reviewReason(row, request.quantity, match?.quantity, enabled);
    lines.push({ ...base, quantity: request.quantity, status: reason ? "review" : "reserved",
      inventoryItemId: match?.inventoryItemId ?? null, locationName: match?.locationName ?? null,
      onHand: match?.onHand ?? null, available: match?.available ?? null, canStage: canEdit && !reason, canUndo: false, reason });
  }
  return lines;
}
