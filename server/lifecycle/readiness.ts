import { engineeringBlockers } from '../engineering/bench-sync';
import { fulfillmentEvidence } from '../purchasing/fulfillment';
// Readiness (plan 5.3 "Readiness at T-2", LIF-030..033): for every equipment line of the job, what is required,
// what is on hand (at NextFab, in stock, in the locker, in the van, on site, staged or client supplied) and what
// is still in transit; the pull list for NextFab, Inventory and the locker; and the van sundries checklist. Any
// line short, or any sundry not ticked, blocks "Ready". Field-safe: no costs are read.
import { sql } from 'drizzle-orm';
import type { BusinessRules } from '@shared/business-rules';
import { isAllowance } from '../purchasing/shortage';
import { getBusinessRules } from '../rules/store';
import { COUNTED_ITEM_SQL } from '@shared/projects/item-visibility';
import { equipmentStatusLabel, isClientSupplied, isCoveredEquipmentStatus, isDeliveryStatus } from '@shared/projects/equipment-status';
import type { Db } from '../db';
import { fieldPrivate } from '@shared/field-visits';
import { productCheckHold } from '@shared/product-checks';
import { getLifecycle, getSundriesTemplate } from './store';

type Row = Record<string, unknown>;
type CountedEvidence = Awaited<ReturnType<typeof fulfillmentEvidence>> extends Map<string, infer Counts> ? Counts : never;

export { isDeliveryStatus };
/** Where a line is pulled from before the install. */
const PULL_FROM: Record<string, string> = { staples: 'NextFab', nextfab: 'NextFab', inventory: 'Inventory', locker: 'Locker' };

export interface ReadinessLine {
  id: string; name: string; location: string | null; system: string | null; status: string;
  required: number; onHand: number; inTransit: number; short: number; ready: boolean;
  /** The uncovered units need confirmation, never a purchase instruction. */
  verifyQuantity: boolean;
  staged: boolean; eta: string | null; pickupLocation: string | null; hold: string | null;
}

export interface Readiness {
  lines: ReadinessLine[];
  /** toVerify is a subset of short. Both totals count lines, not units. */
  totals: { lines: number; ready: number; inTransit: number; short: number; toVerify: number };
  pullList: Array<{ from: string; items: Array<{ id: string; name: string; quantity: number; location: string | null; staged: boolean }> }>;
  sundries: Array<{ item: string; checked: boolean; byName: string | null; at: string | null }>;
  /** Plain-language reasons the job is not ready; empty when everything is here. */
  blockers: string[];
  ready: boolean;
  hasMaterialsList: boolean;
}

const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
const yes = (v: unknown) => typeof v === 'string' && v.trim().toLowerCase() === 'yes';

/** A booked courier may refer to units already in transit. Never add them twice. */
export function unitsToReconcile(stock: CountedEvidence): number {
  const dueOnSite = stock.rooms.reduce((n, room) =>
    n + (room.courier ? Math.max(0, room.required - room.received - room.reserved) : 0), 0);
  return stock.received + stock.reserved + Math.max(dueOnSite, stock.inTransit);
}

export function quantityBlockers(lines: ReadinessLine[], forOrdering = false) {
  const gaps = lines.filter(l => l.short > 0);
  const verify = gaps.filter(l => l.verifyQuantity);
  const short = gaps.filter(l => !l.verifyQuantity);
  const sample = (rows: ReadinessLine[]) => rows.slice(0, 3).map(l => l.name).join(', ') + (rows.length > 3 ? '…' : '');
  const messages: string[] = [];
  if (verify.length) messages.push(`Verify quantities on ${verify.length} line${verify.length === 1 ? '' : 's'} · ${sample(verify)}`);
  if (short.length) {
    const unplaced = forOrdering && short.every(line => !line.onHand && !line.inTransit && /^not ordered$/i.test(line.status));
    const count = `${short.length} line${short.length === 1 ? '' : 's'}`;
    messages.push(unplaced ? `${count} not ordered: ${sample(short)}` : `${count} short · ${sample(short)}`);
  }
  return messages;
}

export function lineReadiness(i: Row, evidence?: CountedEvidence): ReadinessLine {
  const counts = evidence?.checkOnly ? undefined : evidence;
  const source = String(i.status ?? '').trim();
  const client = isClientSupplied(source, String(i.who_supplies_item ?? ''));
  const status = client && (!source || /^not ordered$/i.test(source)) ? 'Client Supplied' : source;
  const required = Math.max(0, num(i.qty_required) ?? 0);
  // A place or a tracking update cannot account for a quantity. Preserve explicit
  // all-units checkmarks on older lists only when there is no more precise count.
  const stagedCount = counts?.staged ?? num(i.qty_staged) ?? (yes(i.in_bin_ready) ? required : 0);
  const installedCount = counts?.installed ?? num(i.qty_installed) ?? (yes(i.installed) ? required : 0);
  const staged = required > 0 && Math.max(stagedCount, installedCount) >= required;
  const onHand = Math.min(required, Math.max(0, counts?.usable ?? Math.max(stagedCount, installedCount, num(i.qty_from_locker) ?? 0)));
  const expected = counts?.inTransit ?? (isDeliveryStatus(status) ? (num(i.qty_ordered) ?? 0) - onHand : 0);
  const inTransit = Math.max(0, Math.min(required - onHand, expected));
  const hold = evidence?.hold ? (fieldPrivate.test(evidence.hold) ? 'Review this item with the project manager.' : evidence.hold) : (counts?.pendingTest ? 'Finish the physical test.' : null);
  const short = Math.max(0, required - onHand - inTransit);
  // A status without a count is enough reason to verify first. A real partial
  // count still exposes the missing balance. No field number authorizes buying.
  const labelOnly = !onHand && !inTransit && (isCoveredEquipmentStatus(status) || isDeliveryStatus(status));
  const accounted = counts ? unitsToReconcile(counts) : num(i.qty_ordered) ?? 0;
  const verifyQuantity = short > 0 && (client || labelOnly || accounted >= required);
  return {
    id: String(i.id), name: String(i.item_name || i.model_part_sku || 'Item'), location: (i.location as string | null) ?? null, system: (i.system as string | null) ?? null,
    status: equipmentStatusLabel(status) || 'Not Ordered', required, onHand, inTransit, short, verifyQuantity, ready: onHand >= required && !hold, staged, hold,
    eta: counts?.eta ?? (i.estimated_arrival_date ? String(i.estimated_arrival_date) : null), pickupLocation: (i.pickup_location_1 as string | null) ?? null,
  };
}

export async function jobLines(db: Db, jobId: string, rules?: BusinessRules): Promise<{ rows: Row[]; hasMaterialsList: boolean }> {
  const ids = (await db.execute<{ id: string }>(sql`select id from projects.projects where core_project_id = ${jobId}`)).rows.map(p => p.id);
  if (!ids.length) return { rows: [], hasMaterialsList: false };
  const rows = (await db.execute(sql`select i.id, i.project_id, i.item_name, i.model_part_sku, i.brand, i.location, i.system, i.qty_required, i.qty_ordered, i.qty_from_locker,
      i.qty_staged, i.qty_installed, i.who_supplies_item, i.last_updated_status_1 as status, i.in_bin_ready, i.installed, i.pickup_location_1, i.estimated_arrival_date
    from projects.items i where i.project_id in (${sql.join(ids.map((v) => sql`${v}`), sql`, `)}) and ${sql.raw(COUNTED_ITEM_SQL)}
      and coalesce(i.item_name, '') not like '[Add %' and lower(coalesce(i.last_updated_status_1, '')) <> 'returned'
    order by i.system nulls last, i.location nulls last, i.item_name`)).rows as Row[];
  // Use the buyer's allowance rule in physical pulls, visits and installation
  // checks. The signed allowance and price remain on the original list.
  const active = rules ?? await getBusinessRules(db);
  return {
    rows: rows.filter(row => !isAllowance(String(row.item_name || row.model_part_sku || ''), active)),
    hasMaterialsList: true,
  };
}

export async function computeReadiness(db: Db, jobId: string): Promise<Readiness> {
  const [{ rows, hasMaterialsList }, lifecycle, template] = await Promise.all([jobLines(db, jobId), getLifecycle(db, jobId), getSundriesTemplate(db)]);
  const counted = await fulfillmentEvidence(db, rows.map(r => String(r.id)));
  const lines = rows.map(r => lineReadiness(r, counted.get(String(r.id)))).filter(l => l.required > 0);
  const pull = new Map<string, Readiness['pullList'][number]['items']>();
  rows.forEach((r) => {
    const from = PULL_FROM[String(r.status ?? '').trim().toLowerCase()];
    const l = lineReadiness(r, counted.get(String(r.id)));
    if (!from || l.required <= 0 || l.hold === productCheckHold) return;
    const list = pull.get(from) ?? [];
    list.push({ id: l.id, name: l.name, quantity: l.required, location: l.location, staged: l.staged });
    pull.set(from, list);
  });
  const sundries = template.map((item) => {
    const m = lifecycle.sundries[item];
    return { item, checked: !!m, byName: m?.byName ?? null, at: m?.at ?? null };
  });
  const short = lines.filter((l) => l.short > 0);
  const transit = lines.filter((l) => l.inTransit > 0 && l.short === 0);
  const blockers: string[] = await engineeringBlockers(db, jobId);
  if (!hasMaterialsList) blockers.push('No materials list is linked to this job.');
  else if (!lines.length) blockers.push('No required quantities have been confirmed.');
  for (const l of lines) if (l.hold) blockers.push(l.name + ' · ' + l.hold);
  blockers.push(...quantityBlockers(lines));
  if (transit.length) blockers.push(`${transit.length} line${transit.length === 1 ? '' : 's'} still in transit: ${transit.slice(0, 3).map((l) => l.name).join(', ')}${transit.length > 3 ? '…' : ''}`);
  const unchecked = sundries.filter((s) => !s.checked).length;
  if (unchecked) blockers.push(`Van sundries: ${unchecked} of ${sundries.length} not checked.`);
  return {
    lines,
    totals: { lines: lines.length, ready: lines.filter((l) => l.ready).length, inTransit: transit.length, short: short.length, toVerify: short.filter(l => l.verifyQuantity).length },
    pullList: ['NextFab', 'Inventory', 'Locker'].filter((f) => pull.has(f)).map((from) => ({ from, items: pull.get(from)! })),
    sundries,
    blockers,
    ready: blockers.length === 0,
    hasMaterialsList,
  };
}
