// Narrow bot lookups. Do not call the UI routes or their MCP adapters here:
// those can initialize accounts, load files or return private notes and costs.
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { atLeast } from '@shared/modules';
import { COUNTED_ITEM_SQL } from '@shared/projects/item-visibility';
import { carrierEnum, packageStatusEnum, packages } from '@shared/schema/protrack';
import { promisedStock } from '../inventory/availability';
import { forbidden } from '../lib/http';
import { registerTool, type ToolContext } from './mcp';

const name = z.string().trim().min(1).max(255).regex(/^[^\u0000-\u001f]+$/u);
const projectStates = z.enum(['Active', 'Complete', 'Completed', 'On Hold', 'Archived']);

async function lookup(ctx: ToolContext, module: 'projects' | 'inventory' | 'protrack', read: () => Promise<unknown>) {
  if (!atLeast(ctx.principal.access[module] ?? 'none', 'view')) throw forbidden();
  try {
    return await read();
  } catch {
    // Database errors may include SQL, query parameters or contents of a row.
    return { result: 'unavailable' };
  }
}

registerTool({
  name: 'protrack_delivery_status', module: 'protrack', access: 'read',
  description: 'Check one inbound package by exact tracking number. Returns stored carrier, status and dates only. Use Eastern delivery time. A midnight UTC estimate is a calendar date. A delivery scan alone cannot confirm physical receipt. No carrier refresh.',
  input: { trackingNumber: z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9 -]+$/) },
  handler: ({ trackingNumber }, ctx) => lookup(ctx, 'protrack', async () => {
    const matches = await ctx.db.select({
      carrier: packages.carrier, status: packages.status, estimated: packages.estimatedDelivery,
      delivered: packages.actualDelivery, updated: packages.lastUpdated,
    }).from(packages).where(sql`not ${packages.isReturn} and upper(trim(${packages.trackingNumber})) = upper(${trackingNumber})`).limit(2);
    const row = matches[0];
    if (!row) return { result: 'missing' };
    if (matches.length > 1) return { result: 'ambiguous' };
    return {
      result: 'found',
      carrier: z.enum(carrierEnum).catch('other').parse(row.carrier),
      status: z.enum(packageStatusEnum).catch('unknown').parse(row.status),
      estimatedDelivery: row.estimated?.toISOString() ?? null,
      actualDelivery: row.delivered?.toISOString() ?? null,
      lastUpdated: row.updated?.toISOString() ?? null,
    };
  }),
});

registerTool({
  name: 'projects_readiness_status', module: 'projects', access: 'read',
  description: 'Read job status, project date and equipment line counts using a Projects ID or an exact project name. Supply exactly one. Never guess between matches.',
  input: { projectId: z.string().trim().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/).optional(), projectName: name.optional() },
  handler: ({ projectId, projectName }, ctx) => lookup(ctx, 'projects', async () => {
    if (!!projectId === !!projectName) return { result: 'invalid' };
    const match = projectId ? sql`p.id = ${projectId}` : sql`lower(trim(p.name)) = lower(${projectName})`;
    const { rows } = await ctx.db.execute<{
      status: string | null; day: string | null; total: number; ready: number; installed: number; missing: number;
    }>(sql`
      select p.status, to_char(p.project_date, 'YYYY-MM-DD') as day,
        count(i.id)::int as total,
        count(i.id) filter (where i.in_bin_ready = 'Yes')::int as ready,
        count(i.id) filter (where i.installed = 'Yes')::int as installed,
        count(i.id) filter (where i.in_bin_ready = 'No')::int as missing
      from projects.projects p
      left join projects.items i on i.project_id = p.id and ${sql.raw(COUNTED_ITEM_SQL)}
      where ${match} group by p.id limit 2`);
    const row = rows[0];
    if (!row) return { result: 'missing' };
    if (rows.length > 1) return { result: 'ambiguous' };
    return {
      result: 'found', status: projectStates.safeParse(row.status).data ?? 'Unknown', projectDate: row.day,
      totalItems: row.total, readyItems: row.ready, installedItems: row.installed, missingItems: row.missing,
    };
  }),
});

registerTool({
  name: 'inventory_stock_status', module: 'inventory', access: 'read',
  description: 'Read counts by exact product name, aggregated across stock locations. Available already excludes promises and project folders. No counts for wire or status-only items.',
  input: { productName: name },
  handler: ({ productName }, ctx) => lookup(ctx, 'inventory', () => ctx.db.transaction(async tx => {
    // An exact query avoids the search screen’s tag matches and 500-row cutoff.
    const { rows } = await tx.execute<{
      id: string; quantity: number | null; reserved: boolean; countable: boolean; category: string;
      barcode: string | null; variant: string | null;
    }>(sql`
      select it.id, it.quantity, lower(trim(loc.name)) = 'projects' as reserved,
        it.category, lower(trim(it.barcode)) as barcode, lower(trim(it.variant_label)) as variant,
        (it.category in ('device', 'equipment') or
         (it.category = 'consumable' and it.sundry_tracking_mode = 'quantity')) as countable
      from inventory.items it join inventory.folders f on f.id = it.folder_id
      join inventory.locations loc on loc.id = f.location_id
      where lower(trim(it.name)) = lower(${productName})`);
    if (!rows.length) return { result: 'missing' };
    for (const key of ['category', 'barcode', 'variant'] as const) {
      if (new Set(rows.map(r => r[key]).filter(Boolean)).size > 1) return { result: 'ambiguous' };
    }
    const allocations = await promisedStock(tx);
    let onHand = 0, inProjectFolders = 0, promised = 0;
    for (const row of rows) {
      if (!row.countable || row.quantity === null || row.quantity < 0) return { result: 'unavailable' };
      if (row.reserved) inProjectFolders += row.quantity;
      else {
        onHand += row.quantity;
        promised += allocations.get(row.id)?.promisedQuantity ?? 0;
      }
    }
    return { result: 'found', onHand, inProjectFolders, promised, available: Math.max(0, onHand - promised) };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })),
});
