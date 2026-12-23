import { isLineIncluded } from '@shared/proposals/calc';
import type { QuoteLine } from '@shared/proposals/schemas';

const RULE_ONLY = new Set(['pm', 'mobilization', 'invisible_labor', 'extra_parts']);

/** The proposal lines that become the job's equipment list. */
export function equipmentLinesOf(bom: QuoteLine[]): QuoteLine[] {
  return bom.filter((l) => isLineIncluded(l) && l.kind === 'equipment' && !RULE_ONLY.has(l.ruleKey ?? '') && l.quantity > 0);
}

type Expected = Pick<QuoteLine, 'id' | 'sku' | 'model' | 'name' | 'location' | 'quantity'>;
export type ReceivedEquipment = {
  id: string;
  lineId: string | null;
  modelPartSku: string | null;
  itemName: string | null;
  location: string | null;
  qtyRequired: number | null;
};
type Finding =
  | { reason: 'empty'; source: 'contract' | 'materials' }
  | { reason: 'incomplete' | 'ambiguous_model'; source: 'contract' | 'materials'; id: string; room: string; sku: string; name: string; model: string; quantity: number | null }
  | { reason: 'quantity' | 'split_or_combined'; room: string; sku: string; expected: number; received: number; expectedRows: number; receivedRows: number };

const clean = (value: string | null) => (value ?? '').trim().replace(/\s+/g, ' ');
const key = (value: string | null) => clean(value).toUpperCase();

/** Compare the saved contract to the current list. Never infer a shortage from an unidentified row. */
export function reviewHandoff(expected: Expected[], received: ReceivedEquipment[]) {
  const findings: Finding[] = [];
  const byLine = new Map(expected.map(line => [line.id, line]));
  const aliases = new Map<string, Set<string>>();
  const groups = new Map<string, { room: string; sku: string; expected: number; received: number; expectedRows: number; receivedRows: number }>();
  if (!expected.length) findings.push({ reason: 'empty', source: 'contract' });
  if (!received.length) findings.push({ reason: 'empty', source: 'materials' });

  function add(source: 'contract' | 'materials', id: string, room: string, sku: string, quantity: number | null, name: string, model: string, ambiguous = false) {
    if (!room || !sku || quantity == null || !Number.isFinite(quantity) || quantity <= 0 || ambiguous) {
      findings.push({ reason: ambiguous ? 'ambiguous_model' : 'incomplete', source, id, room, sku, quantity, name, model });
      return;
    }
    const k = JSON.stringify([key(room), key(sku)]);
    const group = groups.get(k) ?? { room, sku, expected: 0, received: 0, expectedRows: 0, receivedRows: 0 };
    if (source === 'contract') {
      group.expected += quantity;
      group.expectedRows++;
    } else {
      group.received += quantity;
      group.receivedRows++;
    }
    groups.set(k, group);
  }

  for (const line of expected) {
    const sku = clean(line.sku);
    add('contract', line.id, clean(line.location), sku, line.quantity, line.name, clean(line.model));
    for (const alias of [key(line.sku), key(line.model)]) {
      if (!sku || !alias) continue;
      const skus = aliases.get(alias) ?? new Set<string>();
      skus.add(key(sku));
      aliases.set(alias, skus);
    }
  }
  for (const item of received) {
    // Older handoffs stored model before SKU in this combined field. Only map a model
    // back to a SKU when the saved line confirms it or there is one possible SKU.
    const value = clean(item.modelPartSku);
    const linked = item.lineId ? byLine.get(item.lineId) : undefined;
    const confirmed = value && linked && [key(linked.sku), key(linked.model)].includes(key(value)) ? clean(linked.sku) : '';
    const candidates = aliases.get(key(value));
    const ambiguous = !confirmed && !!candidates && candidates.size > 1;
    const sku = confirmed || candidates?.values().next().value || value;
    add('materials', item.id, clean(item.location), ambiguous ? '' : sku, item.qtyRequired, clean(item.itemName), value, ambiguous);
  }

  const incomplete = findings.length > 0;
  if (!incomplete) {
    for (const group of groups.values()) {
      if (Math.abs(group.expected - group.received) > 1e-7) findings.push({ reason: 'quantity', ...group });
      else if (group.expectedRows !== group.receivedRows) findings.push({ reason: 'split_or_combined', ...group });
    }
  }
  return {
    status: incomplete ? 'incomplete' : findings.length ? 'review' : 'match',
    expectedRows: expected.length, receivedRows: received.length,
    findingCount: findings.length, findings: findings.slice(0, 50),
    guidance: incomplete
      ? 'Check room, SKU and quantity. Resolve existing rows by model and name before ordering or creating another line. Quantity comparisons are deferred.'
      : findings.length ? 'Check split or combined rows and reconcile room, SKU and quantity before purchasing. Review approved changes first.' : null,
  };
}
