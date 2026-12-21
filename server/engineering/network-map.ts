import { AsyncLocalStorage } from 'node:async_hooks';
import type { DraftPlan } from '@shared/schema/consultations';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { isLineIncluded } from '@shared/proposals/calc';
import type { QuoteLine } from '@shared/proposals/schemas';
import { calculateNetwork, hardwareFor } from '@shared/network-planner';
import type { NetworkNode, NetworkPlan, NetworkResult } from '@shared/network-types';
import { stream } from '../proposals/consultations/retention';
import type { Db } from '../db';
import { networkCoverage } from '@shared/network-coverage';
import { PROTECH_TENANT } from '../proposals/services/tenants';
export { networkSku } from '@shared/network-coverage';

export const maxNodes = 500;
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Re-scan local active identities on demand so an import or model edit cannot leave a stale report.
export async function networkCoverageReport(db: Db) {
  type Product = { id: string; sku: string; model: string; name: string; manufacturer: string; category: string };
  const { rows } = await db.execute<Product>(sql`select p.id, p.sku, p.model, p.name, p.manufacturer, p.category
    from proposals.products p left join core.products c on c.id = p.core_product_id
    where p.tenant_id = ${PROTECH_TENANT} and (p.core_product_id is null or c.is_active is true)
      and c.is_discontinued is not true and p.pricing_status <> 'sample'
    order by p.manufacturer, p.sku, p.id`);
  let relevant = 0;
  const gaps = rows.flatMap((row) => {
    const profile = networkCoverage(row);
    if (!profile) return [];
    relevant++;
    return profile.missing.length ? [{ ...row, missing: profile.missing }] : [];
  });
  return { scanned: rows.length, relevant, covered: relevant - gaps.length, gaps };
}

export function connectNetwork(nodes: NetworkNode[]): NetworkPlan {
  const gateways = nodes.filter((n) => hardwareFor(n.sku)?.kind === 'gateway');
  const switches = nodes.filter((n) => hardwareFor(n.sku)?.kind === 'switch');
  const gateway = gateways.length === 1 ? gateways[0] : undefined;
  const main = switches.filter((n) => !hardwareFor(n.sku)?.ports?.some((p) => p.input));
  const root =
    main.length === 1 ? main[0] : switches.length === 1 ? switches[0] : !switches.length ? gateway : undefined;
  const recorder = nodes.filter((n) => /^UNVR/i.test(n.sku));
  for (const node of nodes) {
    if (node.dark || node.parent) continue;
    const kind = hardwareFor(node.sku)?.kind;
    if (kind === 'switch') {
      if (node !== root && root) node.parent = root.id;
      else if (gateway && root) node.parent = gateway.id;
    } else if (kind === 'device' || !kind) {
      if (root) node.parent = root.id;
      const rate = stream(node.sku.toUpperCase());
      if (rate) {
        node.trafficMbps = rate.mbps;
        if (recorder.length === 1) node.destination = recorder[0].id;
      }
    }
  }
  const brand = root && hardwareFor(root.sku)?.brand;
  return { nodes, ...(brand === 'UniFi' || brand === 'Araknis' ? { brand } : {}) };
}

export function fromQuote(lines: QuoteLine[]) {
  const nodes: NetworkNode[] = [];
  for (const line of lines) {
    if (!isLineIncluded(line) || line.kind !== 'equipment' || line.quantity <= 0) continue;
    const sku = networkCoverage(line)?.sku;
    if (!sku) continue;
    if (Math.ceil(line.quantity) + nodes.length > maxNodes) {
      nodes.splice(maxNodes - 1, 1);
      nodes.push({ id: 'oversize', sku: 'UNKNOWN-POE', label: 'Over 500 nodes. Split the design by network.' });
      break;
    }
    for (let i = 1; i <= Math.ceil(line.quantity); i++)
      nodes.push({
        id: line.id + '.' + i,
        lineId: line.id,
        sku,
        room: line.location,
        label: (line.name + (line.quantity > 1 ? ' #' + i : '')).slice(0, 240),
      });
  }
  return connectNetwork(nodes);
}
type Snapshot = {
  plan: NetworkPlan;
  result: NetworkResult;
  basis: string;
  applied: boolean;
  stale: boolean;
  generation: number;
};
export async function latestMap(db: Db, id: string, rev?: number) {
  return (
    await db.execute<Snapshot>(sql`select plan,result,basis,applied,stale,generation::float8 as generation from core.network_plans
    where quote_id=${id} ${rev == null ? sql.raw('') : sql`and revision=${rev}`} order by revision desc limit 1`)
  ).rows[0];
}

export function rebaseMap(base: NetworkPlan, previous?: Snapshot) {
  if (!previous) return { plan: base, stale: false, applied: false };
  if (previous.basis === digest(base)) return { plan: previous.plan, stale: previous.stale, applied: previous.applied };
  const prev = new Map(previous.plan.nodes.map((n) => [n.id, n]));
  const nodes = base.nodes.map((n) => {
    const p = prev.get(n.id);
    return p && p.sku === n.sku ? { ...p, ...n, parent: p.parent, destination: p.destination } : n;
  });
  // Never move a field cable silently across revisions.
  if (previous.applied || previous.stale) {
    nodes.push(...previous.plan.nodes.filter((n) => !n.lineId && !nodes.some((x) => x.id === n.id)));
    return { plan: { ...previous.plan, nodes }, stale: true, applied: false };
  }
  const drops = previous.plan.nodes.filter((n) => n.id.startsWith('drop-')).map((n) => ({ ...n, parent: undefined }));
  return { plan: connectNetwork([...base.nodes, ...drops]), stale: false, applied: false };
}

export async function snapshotNetwork(
  db: Db,
  quoteId: string,
  revision: number,
  lines: QuoteLine[],
  parent?: string | null,
) {
  const base = fromQuote(lines);
  const previous = (await latestMap(db, quoteId)) ?? (parent ? await latestMap(db, parent) : undefined);
  if (!base.nodes.length && !previous && !initialDrops.getStore()?.length) return;
  const drops = initialDrops.getStore();
  const { plan, stale, applied } = drops
    ? { plan: connectNetwork([...base.nodes, ...drops]), stale: false, applied: false }
    : rebaseMap(base, previous);
  const result = calculateNetwork(plan);
  await db.execute(sql`insert into core.network_plans (quote_id,revision,basis,plan,result,stale,applied)
    values (${quoteId},${revision},${digest(base)},${JSON.stringify(plan)}::jsonb,${JSON.stringify(result)}::jsonb,${stale},${applied})
    on conflict (quote_id,revision) do update set plan=excluded.plan,result=excluded.result,basis=excluded.basis,
    stale=excluded.stale,applied=excluded.applied,generation=core.network_plans.generation+1,saved_at=now()`);
}

export function networkTasks(snapshot?: Snapshot) {
  if (!snapshot?.plan.nodes.length) return [];
  if (snapshot.stale || snapshot.result.status !== 'pass')
    return ['Have Engineering verify the network port map before patching. Do not connect unverified power feeds.'];
  const name = (id: string) => {
    const n = snapshot.plan.nodes.find((x) => x.id === id);
    return [n?.room, n?.label || n?.sku || id].filter(Boolean).join(' · ');
  };
  return snapshot.result.links.map((l) =>
    (
      (l.parent ? name(l.parent) + ' port ' + l.port : 'Upstream') +
      ' → ' +
      name(l.id) +
      (l.uplink ? ' port ' + l.uplink : '') +
      ' · ' +
      l.feed +
      ' · ' +
      l.speed +
      ' Mbps. Label and test.'
    ).slice(0, 500),
  );
}

// Only the authenticated consultation writer can supply these initial drops.
// They never enter client-visible descriptions or the public quote schema.
export const initialDrops = new AsyncLocalStorage<NetworkNode[]>();
export function dataDrops(plan: DraftPlan) {
  const drops: NetworkNode[] = [];
  for (const p of plan.prewire ?? []) {
    if (p.status !== 'new' || p.endpoint !== 'data') continue;
    const place = p.room + ' ' + p.evidence;
    if (/\b(?:camera|doorbell|access point|ap)s?\b/i.test(place) && !/\b(?:extra|additional|spare)\b/i.test(place))
      continue;
    const dark =
      /\b(?:dark|unused|spare|future|pre[ -]?wire only|unpatched)\b/i.test(place) ||
      !/\b(?:active|live|jacks?|connect(?:ed)?|wall outlets?|desks?|televisions?|tv|computers?|office|workstations?)\b/i.test(
        place,
      );
    for (let i = 0; i < (p.locations ?? 0) * (p.cablesPerLocation ?? 1) && drops.length < maxNodes; i++)
      drops.push({
        id: 'drop-' + drops.length,
        sku: 'LAN',
        room: p.room,
        label: (dark ? 'Dark prewire ' : 'Data jack ') + (i + 1),
        dark,
      });
  }
  return drops;
}
