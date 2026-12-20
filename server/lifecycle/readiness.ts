import { engineeringBlockers } from '../engineering/bench-sync';
// Readiness (plan 5.3 "Readiness at T-2", LIF-030..033): for every equipment line of the job, what is required,
// what is on hand (at NextFab, in stock, in the locker, in the van, on site, staged or client supplied) and what
// is still in transit; the pull list for NextFab, Inventory and the locker; and the van sundries checklist. Any
// line short, or any sundry not ticked, blocks "Ready". Field-safe: no costs are read.
import { sql } from 'drizzle-orm';
import { COUNTED_ITEM_SQL } from '@shared/projects/item-visibility';
import { equipmentStatusLabel } from '@shared/projects/equipment-status';
import type { Db } from '../db';
import { linkedRecords } from '../spine/links';
import { getLifecycle, getSundriesTemplate } from './store';

type Row = Record<string, unknown>;

const ON_HAND = new Set(['staples', 'nextfab', 'inventory', 'locker', 'van', 'onsite', 'client supplied']);
const IN_TRANSIT = new Set(['ordered', 'couriered', 'in transit']);
/** Where a line is pulled from before the install. */
const PULL_FROM: Record<string, string> = { staples: 'NextFab', nextfab: 'NextFab', inventory: 'Inventory', locker: 'Locker' };

export interface ReadinessLine {
  id: string; name: string; location: string | null; system: string | null; status: string;
  required: number; onHand: number; inTransit: number; short: number; ready: boolean;
  staged: boolean; eta: string | null; pickupLocation: string | null;
}

export interface Readiness {
  lines: ReadinessLine[];
  totals: { lines: number; ready: number; inTransit: number; short: number };
  pullList: Array<{ from: string; items: Array<{ id: string; name: string; quantity: number; location: string | null; staged: boolean }> }>;
  sundries: Array<{ item: string; checked: boolean; byName: string | null; at: string | null }>;
  /** Plain-language reasons the job is not ready; empty when everything is here. */
  blockers: string[];
  ready: boolean;
  hasMaterialsList: boolean;
}

const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
const yes = (v: unknown) => typeof v === 'string' && v.trim().toLowerCase() === 'yes';

export function lineReadiness(i: Row): ReadinessLine {
  const status = String(i.status ?? '').trim();
  const s = status.toLowerCase();
  const required = Math.max(0, num(i.qty_required) ?? 0);
  const staged = yes(i.in_bin_ready) || (required > 0 && (num(i.qty_staged) ?? 0) >= required);
  const installed = yes(i.installed);
  const onHand = installed || staged || ON_HAND.has(s)
    ? required
    : Math.min(required, Math.max(num(i.qty_staged) ?? 0, num(i.qty_installed) ?? 0, num(i.qty_from_locker) ?? 0));
  const inTransit = IN_TRANSIT.has(s) ? Math.max(0, Math.min(required, num(i.qty_ordered) ?? required) - onHand) : 0;
  const short = Math.max(0, required - onHand - inTransit);
  return {
    id: String(i.id), name: String(i.item_name || i.model_part_sku || 'Item'), location: (i.location as string | null) ?? null, system: (i.system as string | null) ?? null,
    status: equipmentStatusLabel(status) || 'Not Ordered', required, onHand, inTransit, short, ready: onHand >= required, staged,
    eta: i.estimated_arrival_date ? String(i.estimated_arrival_date) : null, pickupLocation: (i.pickup_location_1 as string | null) ?? null,
  };
}

export async function jobLines(db: Db, jobId: string): Promise<{ rows: Row[]; hasMaterialsList: boolean }> {
  const links = await linkedRecords(db, jobId);
  const ids = links.projects.map((p) => p.id);
  if (!ids.length) return { rows: [], hasMaterialsList: false };
  const rows = (await db.execute(sql`select i.id, i.item_name, i.model_part_sku, i.brand, i.location, i.system, i.qty_required, i.qty_ordered, i.qty_from_locker,
      i.qty_staged, i.qty_installed, i.last_updated_status_1 as status, i.in_bin_ready, i.installed, i.pickup_location_1, i.estimated_arrival_date
    from projects.items i where i.project_id in (${sql.join(ids.map((v) => sql`${v}`), sql`, `)}) and ${sql.raw(COUNTED_ITEM_SQL)}
      and coalesce(i.item_name, '') not like '[Add %' and lower(coalesce(i.last_updated_status_1, '')) <> 'returned'
    order by i.system nulls last, i.location nulls last, i.item_name`)).rows as Row[];
  return { rows, hasMaterialsList: true };
}

export async function computeReadiness(db: Db, jobId: string): Promise<Readiness> {
  const [{ rows, hasMaterialsList }, lifecycle, template] = await Promise.all([jobLines(db, jobId), getLifecycle(db, jobId), getSundriesTemplate(db)]);
  const lines = rows.map(lineReadiness).filter((l) => l.required > 0);
  const pull = new Map<string, Readiness['pullList'][number]['items']>();
  rows.forEach((r) => {
    const from = PULL_FROM[String(r.status ?? '').trim().toLowerCase()];
    const l = lineReadiness(r);
    if (!from || l.required <= 0) return;
    const list = pull.get(from) ?? [];
    list.push({ id: l.id, name: l.name, quantity: l.required, location: l.location, staged: l.staged });
    pull.set(from, list);
  });
  const sundries = template.map((item) => {
    const m = lifecycle.sundries[item];
    return { item, checked: !!m, byName: m?.byName ?? null, at: m?.at ?? null };
  });
  const short = lines.filter((l) => l.short > 0);
  const transit = lines.filter((l) => !l.ready && l.short === 0);
  const blockers: string[] = await engineeringBlockers(db, jobId);
  if (!hasMaterialsList) blockers.push('No materials list is linked to this job.');
  if (short.length) blockers.push(`${short.length} line${short.length === 1 ? '' : 's'} not ordered or short: ${short.slice(0, 3).map((l) => l.name).join(', ')}${short.length > 3 ? '…' : ''}`);
  if (transit.length) blockers.push(`${transit.length} line${transit.length === 1 ? '' : 's'} still in transit: ${transit.slice(0, 3).map((l) => l.name).join(', ')}${transit.length > 3 ? '…' : ''}`);
  const unchecked = sundries.filter((s) => !s.checked).length;
  if (unchecked) blockers.push(`Van sundries: ${unchecked} of ${sundries.length} not checked.`);
  return {
    lines,
    totals: { lines: lines.length, ready: lines.filter((l) => l.ready).length, inTransit: transit.length, short: short.length },
    pullList: ['NextFab', 'Inventory', 'Locker'].filter((f) => pull.has(f)).map((from) => ({ from, items: pull.get(from)! })),
    sundries,
    blockers,
    ready: blockers.length === 0,
    hasMaterialsList,
  };
}
