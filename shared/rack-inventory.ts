import type { Placement } from './rackbuilder-rules';

export type ItemLine = { itemId: string; qty: number; device: { id: string } | null };
export const unitKey = (itemId: string, index: number) => itemId + ':' + index;

// An older rack can contain unlinked manual placements. Count each one only once,
// even when the same SKU appears in different rooms or on different lines.
export function reconcileInventory(lines: ItemLine[], devices: Placement[]) {
  const remaining = new Map<string, string[]>();
  const pending = new Map<string, string[]>();
  const linked = new Set(devices.flatMap(p => p.sourceKey ? [p.sourceKey] : []));
  for (const line of lines) {
    if (!line.device) continue;
    const keys = Array.from({ length: line.qty }, (_, i) => unitKey(line.itemId, i)).filter(key => !linked.has(key));
    remaining.set(line.itemId, keys);
    const group = pending.get(line.device.id) ?? [];
    group.push(...keys);
    pending.set(line.device.id, group);
  }
  const assigned = new Set<string>();
  const placements = devices.map(p => {
    if (p.sourceKey) return p;
    const sourceKey = pending.get(p.modelId)?.shift();
    if (!sourceKey) return p;
    assigned.add(sourceKey);
    return { ...p, sourceKey };
  });
  for (const [id, keys] of remaining) remaining.set(id, keys.filter(key => !assigned.has(key)));
  return { placements, remaining };
}
