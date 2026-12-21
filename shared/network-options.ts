import { calculateNetwork, hardwareFor, NETWORK_HARDWARE } from './network-planner';
import type { NetworkPlan, NetworkResult } from './network-types';

const rank = { pass: 0, review: 1, fail: 2 };

export function compareNetwork(plan: NetworkPlan, nodeId: string, prices: Record<string, number> = {}) {
  const target = plan.nodes.find((n) => n.id === nodeId);
  if (!target) return [];
  const current = hardwareFor(target.sku);
  if (!current || !['gateway', 'switch'].includes(current.kind)) return [];
  const base = prices[current.sku];
  return NETWORK_HARDWARE.filter((candidate) => candidate.kind === current.kind && candidate.sku !== current.sku)
    .map((candidate) => {
      const result: NetworkResult = calculateNetwork({
        ...plan,
        nodes: plan.nodes.map((n) => (n.id === nodeId ? { ...n, sku: candidate.sku } : n)),
      });
      const price = prices[candidate.sku];
      return {
        sku: candidate.sku,
        result,
        delta: price != null && base != null ? Math.round((price - base) * 100) / 100 : null,
      };
    })
    .sort(
      (a, b) =>
        rank[a.result.status] - rank[b.result.status] ||
        Number(!prices[a.sku]) - Number(!prices[b.sku]) ||
        (prices[a.sku] ?? 0) - (prices[b.sku] ?? 0) ||
        a.sku.localeCompare(b.sku),
    );
}
