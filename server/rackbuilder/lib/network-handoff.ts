import { sql } from 'drizzle-orm';
import { unitKey } from '@shared/rack-inventory';
import type { RackEndpoint } from '@shared/rack-wiring';
import { hardwareFor } from '@shared/network-hardware';
import { latestMap } from '../../engineering/network-map';
import type { Db } from '../../db';
import { PROTECH_TENANT } from '../../proposals/services/tenants';

// A handoff must identify the exact job, proposal line and physical instance.
// Never infer a port from a customer name, room name or approximate model.
export async function attachNetwork(db: Db, jobId: string, endpoints: RackEndpoint[], review: string[]) {
  const records = await db.execute<{ quote: string; line: string; item: string; sku: string }>(sql`
    select h.quote_id as quote,l.line_id as line,l.item_id as item,i.model_part_sku as sku
    from proposals.job_handoffs h join core.engineering_material_links l on l.quote_id=h.quote_id
      join projects.items i on i.id=l.item_id and i.project_id=h.materials_project_id
      join projects.projects p on p.id=i.project_id and p.core_project_id=h.core_project_id
    where h.tenant_id=${PROTECH_TENANT} and h.core_project_id=${jobId}`);
  if (new Set(records.rows.map((r) => r.quote)).size !== 1) return;
  const snapshot = await latestMap(db, records.rows[0].quote);
  if (!snapshot?.plan.nodes.length) return;
  if (snapshot.stale || snapshot.result.status !== 'pass') {
    review.push('Resolve the accepted network plan in Engineering before patching.');
    return;
  }
  const items = new Map(records.rows.map((r) => [r.line, r]));
  const byKey = new Map(endpoints.map((e) => [e.sourceKey, e]));
  const keys = new Map<string, RackEndpoint>();
  for (const n of snapshot.plan.nodes) {
    const item = n.lineId && items.get(n.lineId);
    if (!item) continue;
    const e = byKey.get(unitKey(item.item, Number(n.id.slice(n.id.lastIndexOf('.') + 1)) - 1));
    const expected = hardwareFor(n.sku);
    if (!e || (n.sku !== 'LAN' && (!expected || hardwareFor(item.sku ?? '') !== expected))) {
      review.push('Compare ' + (n.label || n.sku) + ' with the accepted network map. The material or model changed.');
      continue;
    }
    keys.set(n.id, e);
  }
  for (const l of snapshot.result.links) {
    const end = keys.get(l.id);
    const parent = keys.get(l.parent);
    if (end && l.uplink) end.networkUplink = l.uplink;
    if (!l.parent) continue;
    if (end) end.assignedNetwork = true;
    if (!parent) continue;
    const n = snapshot.plan.nodes.find((n) => n.id === l.id);
    if (!n) continue;
    const plugs = (parent.networkClients ??= []);
    plugs.push({
      number: l.port,
      sourceKey: end?.sourceKey ?? 'plan:' + l.id,
      label: [n.room, n.label || n.sku].filter(Boolean).join(' · '),
      watts: l.watts ?? 0,
      // A validated inline injector powers the endpoint, not the switch port.
      ...(n.injector && hardwareFor(n.injector)?.kind === 'injector' && { injector: n.injector }),
    });
  }
}
