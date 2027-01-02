import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Device } from '@shared/conduit/devices';
import { DEVICE_MAP } from '@shared/layout/devices';
import { roomOf } from '@shared/layout/geometry';
import type { PlanDoc } from '@shared/layout/types';
import { atLeast } from '@shared/modules';
import { localPowerCamera, networkSku } from '@shared/network-coverage';
import { hardwareFor } from '@shared/network-hardware';
import { COUNTED_ITEM_SQL } from '@shared/projects/item-visibility';
import { isBulkWire } from '@shared/proposals/bulk-wire';
import { unitKey } from '@shared/rack-inventory';
import type { WiringPlan } from '@shared/rack-wiring';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { networkView } from '../engineering/network';
import { forbidden, HttpError, notFound } from '../lib/http';
import { PROTECH_TENANT } from '../proposals/services/tenants';

type Material = { id: string; name: string; room: string; qty: number; sku: string; category: string };
type Plan = Pick<PlanDoc, 'floors' | 'rooms' | 'devices'> & { id: string };
type Suggestion = Pick<Device, 'suggestions' | 'reason'>;
type Connection = 'rack' | 'planner' | 'review';

const canRead = (p: Principal, module: string) =>
  p.via !== 'device' && atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view');
const clean = (value: string) => value.trim().replace(/\s+/g, ' ').slice(0, 255);
const key = (value: string) => clean(value).toLowerCase();
const stableId = (value: string) => value.length <= 255 ? value : 'id:' + createHash('sha256').update(value).digest('hex');

export async function listProjects(db: Db, principal: Principal, query: string): Promise<{ id: string; name: string }[]> {
  if (!canRead(principal, 'projects')) throw forbidden();
  const term = query.trim().toLowerCase();
  const { rows } = await db.execute<{ id: string; name: string; number: string | null }>(sql`
    select id, name, dtools_project_number as number from projects.projects
    where lower(trim(coalesce(status,''))) <> 'archived'
      and (strpos(lower(name), ${term}) > 0 or strpos(lower(dtools_project_number), ${term}) > 0 or id = ${term})
    order by (lower(status) = 'active') desc nulls last, lower(name), id`);
  return rows.map(({ id, name, number }) => ({
    id,
    name: number && !name.toLowerCase().includes(number.toLowerCase()) ? name + ' · ' + number : name,
  }));
}

function isDevice(item: Material) {
  if (!item.name.trim() || /^\[add\b/i.test(item.name) || isBulkWire(item)) return false;
  return !/\b(?:labor|licen[cs]e|subscriptions?|spools?|conduit|cables?(?! box)|speaker wire|patch panels?|patch cords?|junction box|back[ -]?box|brackets?|mounting kits?|connectors?|sundries|pre[ -]?wire)\b/i.test(item.name);
}

const manual = (reason: string): Suggestion => ({ suggestions: [], reason });
const suggest = (id: string, reason: string): Suggestion => ({ suggestions: [{ id, qty: 1 }], reason });

function suggestCable(name: string, sku: string, network?: Connection): Suggestion {
  const spec = hardwareFor(sku) ?? hardwareFor(name);
  if (network === 'review') return manual('Check the connections for each unit.');
  if (network) return suggest('cat6', network === 'rack'
    ? 'Network connection in the locked rack. Confirm cable type.'
    : 'Copper link in Network Planner. Confirm cable type.');
  if (spec?.kind === 'device' && spec.feed?.startsWith('PoE')) {
    return suggest('cat6', 'PoE device in Network Planner. Confirm cable type.');
  }
  if (spec || /\b(?:switch(?:es)?|gateways?|routers?|injectors?|adapters?|multi[ -]?port|\d+[ -]?ports?)\b/i.test(name)) {
    return manual('Choose the actual connections for this run.');
  }
  const ap = /\b(?:access point|WAP)\b/i.test(name);
  if (localPowerCamera(sku) || localPowerCamera(name) || /\bbatter(?:y|ies)\b/i.test(name) ||
      (!ap && /\b(?:wireless|wi[ -]?fi|bluetooth)\b/i.test(name))) {
    return manual('Check whether a wired connection is needed.');
  }
  if (/\b(?:data|network|ethernet|cat[ -]?6a?) (?:jack|drop|outlet)\b/i.test(name)) {
    return suggest(/\bcat[ -]?6a\b/i.test(name) ? 'cat6a' : 'cat6', 'Data outlet. Check the number of runs.');
  }
  if (ap || /\b(?:poe|ip (?:security )?camera)\b/i.test(name)) {
    return suggest('cat6', 'Likely Ethernet connection. Confirm cable type.');
  }
  if (/\b(?:in[ -]?(?:ceiling|wall)|passive) speakers?\b/i.test(name)) {
    return suggest('speaker-16-2', 'Check gauge and whether speakers share a run.');
  }
  if (/\b(?:wired|sivoia qs|lutron qs)\b/i.test(name + ' ' + sku) && /\bshades?\b/i.test(name) && !/\b(?:wireless|battery)\b/i.test(sku)) {
    return suggest('shade', 'Check the shade wiring and power supply.');
  }
  return manual('Choose cables for this device.');
}

// Match the exact project line and unit, never the room, similar model or all the ports on a switch.
async function connections(db: Db, job: string, project: string) {
  const assigned = new Map<string, Connection>();
  const racks = await db.execute<{ wiring: WiringPlan }>(sql`
    select v.wiring from rackbuilder.projects p
    join rackbuilder.project_racks r on r.project_id=p.id and r.current_version=r.approved_version
    join rackbuilder.rack_versions v on v.rack_id=r.id and v.version=r.current_version
    where p.core_project_id=${job} and not p.archived and not v.unverified_draft and v.wiring is not null`);
  for (const { wiring } of racks.rows) {
    for (const panel of wiring.panels) {
      if (panel.kind !== 'network') continue;
      for (const socket of panel.sockets) {
        if (socket.sourceKey && !socket.reserved) assigned.set(socket.sourceKey, 'rack');
      }
    }
  }
  const { rows } = await db.execute<{ line: string; item: string; sku: string }>(sql`
    select l.line_id as line, i.id as item, coalesce(i.model_part_sku,'') as sku
    from proposals.job_handoffs h
    join proposals.quotes q on q.id=h.quote_id and q.tenant_id=h.tenant_id and q.status='accepted'
    join core.engineering_material_links l on l.quote_id=h.quote_id
    join projects.items i on i.id=l.item_id and i.project_id=h.materials_project_id
    where h.tenant_id=${PROTECH_TENANT} and h.core_project_id=${job} and h.materials_project_id=${project}`);
  if (!rows.length) return assigned;
  const view = await networkView(db, undefined, job).catch((e: unknown) => {
    if (e instanceof HttpError && e.status === 409) return null;
    throw e;
  });
  if (!view?.saved || view.stale || view.result.status !== 'pass') return assigned;
  const materials = new Map(rows.map(row => [row.line, row]));
  const nodes = new Map(view.plan.nodes.map(node => [node.id, node]));
  for (const link of view.result.links) {
    const node = nodes.get(link.id);
    const parent = nodes.get(link.parent);
    if (!node?.lineId || node.dark || !parent) continue;
    const line = materials.get(node.lineId);
    const index = Number(node.id.slice(node.lineId.length + 1)) - 1;
    if (!line || !Number.isInteger(index) || index < 0 || node.id !== node.lineId + '.' + (index + 1)) continue;
    if (networkSku(line.sku) !== node.sku) continue;
    const port = hardwareFor(parent.sku)?.ports?.find(p => p.number === link.port);
    // SFP and combo ports don't tell us if this is fiber, a transceiver or direct attach.
    assigned.set(unitKey(line.item, index), port?.media === 'copper' ? 'planner' : 'review');
  }
  return assigned;
}

function connectionFor(item: Material, assigned: Map<string, Connection>): Connection | undefined {
  const source = assigned.get(unitKey(item.id, 0));
  // Don't multiply a single assignment across a line with multiple devices.
  if (item.qty === 1) return source;
  if (!source) {
    for (const k of assigned.keys()) if (k.startsWith(item.id + ':')) return 'review';
    return undefined;
  }
  if (item.qty > assigned.size) return 'review';
  for (let i = 1; i < item.qty; i++) if (assigned.get(unitKey(item.id, i)) !== source) return 'review';
  return source;
}

function roomFloors(plans: Plan[]) {
  const floors = new Map<string, string>();
  for (const plan of plans) {
    const names = new Map(plan.floors.map(f => [f.id, clean(f.name)]));
    for (const room of plan.rooms) {
      const k = key(room.name);
      const floor = names.get(room.floorId) ?? '';
      if (k) floors.set(k, !floors.has(k) || key(floors.get(k)!) === key(floor) ? floor : '');
    }
  }
  return (room: string) => {
    const parts = room.split(/\s*(?:>|\/|»|:| - )\s*/);
    const explicit = parts.find(s => /^(?:basement|attic|(?:ground|main|first|second|third|fourth|fifth|lower|upper|\d+(?:st|nd|rd|th)?) (?:floor|level)|(?:floor|level) \d+)$/i.test(s));
    return explicit ?? floors.get(key(room)) ?? floors.get(key(parts.at(-1)!)) ?? '';
  };
}

function planDevices(plan: Plan): Device[] {
  const names = new Map(plan.floors.map(f => [f.id, clean(f.name)]));
  return plan.devices.filter(d => !d.flagged && names.has(d.floorId)).map(d => {
    const type = DEVICE_MAP[d.type]?.name || 'Device';
    const name = clean(d.label ? d.label + ' · ' + type : type);
    const room = roomOf(d, plan.rooms);
    const cable = suggestCable(name, '');
    return {
      id: stableId('layout:' + plan.id + ':' + d.id), name, qty: 1,
      room: room ? clean(room.name) : 'Unassigned', floor: names.get(d.floorId)!,
      ...cable, reason: 'Floor plan. ' + cable.reason,
    };
  });
}

export async function projectDevices(db: Db, principal: Principal, projectId: string): Promise<Device[]> {
  if (!canRead(principal, 'projects')) throw forbidden();
  const [project] = (await db.execute<{ job: string | null }>(sql`
    select core_project_id as job from projects.projects
    where id=${projectId} and lower(trim(coalesce(status,''))) <> 'archived'`)).rows;
  if (!project) throw notFound('Project not found.');
  const { job } = project;
  const { rows } = await db.execute<Material>(sql`
    select i.id, coalesce(nullif(trim(i.item_name),''),i.model_part_sku,'') as name,
      coalesce(i.location,'') as room, i.qty_required as qty, coalesce(i.model_part_sku,'') as sku,
      coalesce(i.category,'') as category
    from projects.items i
    where i.project_id=${projectId} and ${sql.raw(COUNTED_ITEM_SQL)} and i.qty_required > 0
      and lower(trim(coalesce(i.item_type,''))) not in ('labor','service','programming','sundries')
    order by i.location, i.item_name, i.id`);
  const items = rows.filter(isDevice);
  const plans = job && canRead(principal, 'layout') ? (await db.execute<Plan>(sql`
    select id, doc->'floors' as floors, doc->'rooms' as rooms, doc->'devices' as devices
    from layout.plans where core_project_id=${job} and deleted_at is null and status='current' order by id`)).rows : [];
  // Drawings can be alternate designs for the same job. Never append symbols to the materials.
  if (!items.length) return plans.length === 1 ? planDevices(plans[0]) : [];
  const floor = roomFloors(plans);
  const assigned = job && canRead(principal, 'rackbuilder') ? await connections(db, job, projectId) : new Map();
  return items.map(item => {
    const room = clean(item.room);
    return {
      id: stableId(item.id), name: clean(item.name), room: room || 'Unassigned',
      floor: floor(room), qty: item.qty, ...suggestCable(item.name, item.sku, connectionFor(item, assigned)),
    };
  });
}
