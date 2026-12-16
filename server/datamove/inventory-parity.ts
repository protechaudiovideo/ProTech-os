// Codes contain only fingerprints. Display labels are confined to their own
// environment. Inputs to raw SQL are fixed here, never taken from requests.
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { withSource } from './freshness';

const inventory = [
  ['locations', 'Locations', 'locations', 'id, type, name, slug'],
  ['folders', 'Folder paths', 'folders', 'id, location_id, parent_folder_id, name, slug'],
  ['folder_groups', 'Groups', 'folder_groups', 'id, folder_id, name'],
  ['folder_sections', 'Sections', 'folder_sections', 'id, folder_id, name'],
  ['items', 'Stock identity', 'items', 'id, name, barcode, variant_label, condition, category, tags, sundry_tracking_mode'],
  ['quantities', 'Stock levels', 'items', 'id, quantity, wire_length_ft, consumable_status'],
  ['assignments', 'Stock locations', 'items', 'id, folder_id, group_id, origin_folder_id, source_item_id, project_status'],
  ['reorder', 'Reorder rules', 'items', 'id, low_stock_threshold, low_stock_length_ft, is_ordered, low_stock_dismissed'],
  ['project_inventory_deductions', 'Deductions', 'project_inventory_deductions',
    'id, project_item_id, deduct_cycle, project_id, requested_qty, inventory_item_id, qty_before, qty_after, result, source_event_id, restored_qty, restored_at is not null, restore_event_ids'],
  ['project_item_inventory_links', 'Item links', 'project_item_inventory_links', 'project_item_id, inventory_item_id'],
  ['project_deduction_flags', 'Review flags', 'project_deduction_flags', 'id, project_item_id, kind, ledger_id, source_event_id, resolved_at is not null'],
  ['outbox', 'Conflict alert states', 'alert_outbox', 'flag_id, status, attempts'],
] as const;

type Group = {key:string; label:string; rows:number; digest:string};
type Read = (query:string)=>Promise<Group[]>;

function summary(key:string, label:string, columns:string, from:string) {
  // Hash bytes in a stable order independent of database collation and row order.
  return `select '${key}' as key, '${label}' as label, count(*)::int as rows,
    encode(sha256(convert_to(coalesce(string_agg(h, '' order by h collate "C"), ''), 'UTF8')), 'hex') as digest
    from (select encode(sha256(convert_to(jsonb_build_array(${columns})::text, 'UTF8')), 'hex') as h
      from ${from} limit 25001) as parts`;
}

async function collect(read:Read, area:'inventory'|'projects', legacy:boolean) {
  const schema = legacy ? 'public' : area;
  const query = area === 'inventory'
    ? inventory.map(([key,label,table,columns])=>summary(key,label,columns,schema+'.'+table)).join(' union all ')
    : summary('promises','Active project demand','i.id, i.project_id, i.item_name, i.model_part_sku, i.qty_required, i.qty_from_locker',
      `${schema}.items i join ${schema}.projects p on p.id=i.project_id
       where lower(trim(i.last_updated_status_1))='inventory'
         and coalesce(p.status,'Active') not in ('Archived','Complete','Completed')`);
  const groups = await read(query);
  if (groups.length !== (area==='inventory'?inventory.length:1) ||
      groups.some(g=>g.rows>25000 || !/^[a-f0-9]{64}$/.test(g.digest))) throw Error('Incomplete stock check');
  return groups;
}

type ItemCheck = { label: string; fingerprint: string };

// A short identifier and four independent checks pinpoint which item changed.
// Full aggregate hashes above remain authoritative even if a prefix collides.
function detailsQuery(legacy:boolean) {
  const fields = ['id', ...inventory.filter(row => row[2]==='items').map(row => row[3])];
  const segments = fields.map(cols =>
    `left(encode(sha256(convert_to(jsonb_build_array(${cols})::text, 'UTF8')), 'hex'), 24)`);
  const schema = legacy ? 'public' : 'inventory';
  return `select ${legacy ? "''" : "left(name, 130)"} as label, concat(${segments.join(',')}) as fingerprint
    from ${schema}.items order by id limit 25001`;
}

export async function inventoryParity(db:Db, source:'legacy'|'os') {
  const groups:Group[] = [];
  let items:ItemCheck[] = [];
  if (source==='legacy') {
    // Replit stores these in two separate databases. Neither gets the other's data.
    for(const area of ['inventory','projects'] as const) {
      const url = (area==='inventory'?process.env.SRC_INVENTORY_DATABASE_URL:process.env.SRC_PROJECTS_DATABASE_URL)?.trim();
      if(!url) throw Error('Missing stock comparison source');
      groups.push(...await withSource(url, s=>s.read(async query=>{
        await query('set local statement_timeout = 5000');
        if(area==='inventory') items = await query<ItemCheck>(detailsQuery(true));
        return collect(q=>query<Group>(q),area,true);
      })));
    }
  } else {
    await db.transaction(async tx=>{
      await tx.execute(sql`set local statement_timeout = 5000`);
      items = (await tx.execute<ItemCheck>(sql.raw(detailsQuery(false)))).rows;
      for(const area of ['inventory','projects'] as const) {
        groups.push(...await collect(async q=>(await tx.execute<Group>(sql.raw(q))).rows,area,false));
      }
    },{accessMode:'read only',isolationLevel:'repeatable read'});
  }
  if(items.length !== groups.find(g=>g.key==='items')?.rows ||
    new Set(items.map(it=>it.fingerprint.slice(0,24))).size!==items.length) throw Error('Incomplete item comparison');
  return {source,checkedAt:new Date().toISOString(),groups,items};
}
