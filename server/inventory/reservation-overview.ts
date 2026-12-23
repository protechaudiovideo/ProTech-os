import { sql } from "drizzle-orm";
import type { ReservationOverview } from "@shared/inventory/reservation-overview";
import { openInventoryPromises } from "./availability";
import { db } from "./db";

type Folder = ReservationOverview["folders"][number];

/** Read-only. Folder names can be reused, so only a source line can establish a job link. */
export async function reservationOverview(
  canReadProjects: boolean,
  projectId?: string,
  database = db,
): Promise<ReservationOverview> {
  const connected = canReadProjects && (await database.execute(sql`
    select 1 from projects.feature_settings where id = 'inventory_app' and enabled = true
  `)).rows.length > 0;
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
      coalesce(sum(c.quantity) filter (where c.state='reserved'),0)::int as reserved,
      coalesce(sum(c.quantity) filter (where c.state<>'reserved'),0)::int as pulled
    from purchasing.room_requirements r
    join purchasing.custody c on c.requirement_id=r.id
    join projects.items i on i.id=r.item_id and i.project_id=r.project_id
    join projects.projects p on p.id=i.project_id
    where r.archived_at is null and lower(trim(coalesce(p.status,'Active'))) not in ('archived','completed','complete')
      and c.state in ('reserved','picked_up','received','usable','staged','loaded')
      ${projectId ? sql`and p.id=${projectId}` : sql``}
    group by p.id,p.name order by p.name,p.id`) : null;
  return { folders: [...folders.values()], connected, pending, ...(rooms?.rows.length ? {roomStock:rooms.rows} : {}) };
}
