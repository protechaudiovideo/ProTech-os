// Only use the exact linked project's detail. A partial refresh can still
// contain a complete individual project. Never mix refreshes or quote versions.
import { sql } from 'drizzle-orm';
import type { Item } from '@shared/schema/projects';
import type { Db } from '../db';
import { unseal } from '../lib/seal';

type Detail = Record<string, unknown>;
const object = (v: unknown): v is Detail => !!v && typeof v === 'object' && !Array.isArray(v);
const clean = (s: unknown) => typeof s === 'string' ? s.trim().toLowerCase().replace(/\s+/g, ' ') : '';

export async function archivedProject(db: Pick<Db,'execute'>, projectId: string) {
  const [row] = (await db.execute<{ id: number; source: string; number: string; sealed: string }>(sql`
    select r.id, p.dtools_project_id as source, p.dtools_project_number as number, d.sealed
    from projects.projects p
    join core.dt_sync_records d on d.kind='project' and d.outcome in ('created','updated','unchanged') and d.source_id=p.dtools_project_id
    join core.dt_sync_runs r on r.id=d.run_id
    where p.id=${projectId} and r.id=(select max(id) from core.dt_sync_runs where status in ('complete','partial'))
      and (p.core_project_id is null or exists (select 1 from core.projects j where j.id=p.core_project_id
        and j.dtools_id=p.dtools_project_id))`)).rows;
  if (!row?.sealed) return;
  let raw: unknown;
  try { raw = unseal<unknown>(row.sealed, null); } catch { return; }
  if (!object(raw) || raw.id !== row.source || (row.number && clean(raw.number) !== clean(row.number)) ||
      !Array.isArray(raw.items) || !raw.items.every(object)) return;
  const locations = new Map<unknown, string>();
  for (const room of Array.isArray(raw.locations) ? raw.locations : []) {
    if (object(room)) locations.set(room.id, clean(room.fullName || room.name));
  }
  return {
    raw, runId: row.id, sourceId: row.source, locations,
    products: raw.items.filter(i => ['product','accessory'].includes(clean(i.type)) &&
      !i.isOptional && i.alternateSetId == null && clean(i.changeType) !== 'removed'),
  };
}

type Archive = NonNullable<Awaited<ReturnType<typeof archivedProject>>>;
export function isPartsAllowance(i: Detail) {
  return [i.name, i.model, [i.brand, i.model].join(' ')].some(name =>
    /^extra parts (?:&|and) materials$/.test(clean(name)));
}

// Old spreadsheet imports have no D-Tools line IDs. Require exact identity,
// ownership and quantity, using room names to resolve repeated equipment.
// The caller must reject ties that would give different answers.
export function matchingEquipment(archive: Archive, item: Item) {
  if (item.dtoolsItemId) return archive.products.filter(p => String(p.id) === item.dtoolsItemId);
  const sku = clean(item.modelPartSku), name = clean(item.itemName), brand = clean(item.brand);
  if (!brand) return [];
  const matches = archive.products.filter(p => {
    if (clean(p.brand) !== brand || p.quantity !== item.qtyRequired ||
        (p.isClientSupplied === true) !== (clean(item.whoSuppliesItem) === 'client')) return false;
    const model = clean(p.model);
    const part = clean(p.partNumber);
    if (sku && part) return sku === part;
    return !!model && (sku === model || name === brand + ' ' + model || (!!sku && name === [brand, model, sku].join(' ')));
  });
  if (!clean(item.location)) return matches;
  const sameRoom = matches.filter(p => archive.locations.get(p.locationId) === clean(item.location));
  return sameRoom.length ? sameRoom : matches;
}

export async function archivedEquipmentForItem(db: Db, item: Item): Promise<Detail | undefined> {
  const archive = await archivedProject(db, item.projectId);
  if (!archive) return;
  const matches = matchingEquipment(archive, item);
  const first = matches[0];
  if (first && matches.every(p => p.msrp === first.msrp && p.unitCost === first.unitCost)) return first;
}
