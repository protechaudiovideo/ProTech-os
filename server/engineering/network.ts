import { Router } from 'express';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { calculateNetwork, hardwareFor, NETWORK_HARDWARE } from '@shared/network-planner';
import { calculatePower, powerSchema, UPS_PROFILES } from '@shared/network-power';
import { compareNetwork } from '@shared/network-options';
import type { NetworkPlan } from '@shared/network-types';
import type { QuoteContent, QuoteLine } from '@shared/proposals/schemas';
import { CLIENT_SUPPLIED } from '@shared/proposals/catalogPricing';
import { productLinePrice } from '@shared/proposals/pricing-rules';
import { getBusinessRule } from '../rules/store';
import type { Db } from '../db';
import { currentPrincipal, hasScope, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { badRequest, conflict, forbidden, notFound, parseBody } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { catalog } from '../proposals/consultations/openai-draft';
import { sizeRetention, retentionSkus, stream } from '../proposals/consultations/retention';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { lockProtection, protection } from './protection';
import { digest, fromQuote, latestMap, maxNodes, rebaseMap } from './network-map';

const key = z.string().trim().min(1).max(160);
const port = z.int().min(1).max(128).optional();
const metric = z.number().min(0).max(1e6).optional();
const node = z.strictObject({
  id: key,
  sku: z.string().trim().min(1).max(240),
  label: z.string().max(240).optional(),
  room: z.string().max(120).optional(),
  parent: key.optional(),
  port,
  uplink: port,
  feed: z.enum(['none', 'PoE', 'PoE+', 'PoE++', 'PoE+++', 'AC', 'passive']).optional(),
  speed: metric,
  watts: metric,
  trafficMbps: metric,
  cableMbps: metric,
  requiredMbps: metric,
  injector: key.optional(),
  destination: key.optional(),
  existing: z.boolean().optional(),
  locked: z.boolean().optional(),
  dark: z.boolean().optional(),
  lineId: key.optional(),
});
const scenario = z
  .strictObject({
    nodes: z.array(node).max(maxNodes),
    brand: z.enum(['UniFi', 'Araknis']).optional(),
    reservePercent: z.number().min(0).max(100).optional(),
  })
  .refine((p) => new Set(p.nodes.map((n) => n.id)).size === p.nodes.length, 'Device IDs must be unique.');
const apply = z.strictObject({ proposalId: key, revision: z.string().length(64), plan: scenario });

async function pricing(db: Db) {
  const keys = [...NETWORK_HARDWARE.flatMap((h) => [h.sku, ...(h.aliases ?? [])]), ...retentionSkus];
  const [products, rules] = await Promise.all([
    catalog(
      db,
      keys.map((s) => s.toLowerCase()),
      false,
      true,
      true,
    ),
    getBusinessRule(db, 'proposalPricing'),
  ]);
  const prices: Record<string, number> = {};
  const ambiguous = new Set<string>();
  const drives: { sku: string }[] = [];
  for (const row of products.values()) {
    const price = productLinePrice(row, rules);
    if (row.supplier === CLIENT_SUPPLIED || !price || price <= 0) continue;
    const sku = hardwareFor(row.sku)?.sku;
    if (sku) {
      if (prices[sku] != null) ambiguous.add(sku);
      prices[sku] = price / 100;
    } else drives.push(row);
  }
  for (const sku of ambiguous) delete prices[sku];
  return { prices, drives };
}
function retention(plan: NetworkPlan, drives: { sku: string }[]) {
  const cameras = plan.nodes.filter((n) => !n.dark && /^UVC-/i.test(n.sku)).map((n) => ({ sku: n.sku, quantity: 1 }));
  return cameras.length ? sizeRetention(cameras, drives) : undefined;
}

async function source(db: Db, id: string) {
  const [q] = (
    await db.execute<{ content: string; rev: number; status: string; verified: boolean }>(
      sql`select core.engineering_quote_content(q.id)::text as content,q.rev::float8 as rev,q.status,
        (q.status <> 'accepted' or coalesce(p.change_order_revision,0)=0 or
          (h.core_project_id=p.core_project_id and p.contract_quote::jsonb=core.engineering_quote_content(q.id))) verified
        from proposals.quotes q left join proposals.projects p on p.quote_id=q.id and p.tenant_id=q.tenant_id
        left join proposals.job_handoffs h on h.project_id=p.id and h.quote_id=q.id and h.tenant_id=q.tenant_id
        where q.tenant_id=${PROTECH_TENANT} and q.id=${id}`,
    )
  ).rows;
  if (!q) throw notFound('Proposal not found.');
  if (!q.verified) throw conflict('Verify the approved project changes before checking this map.');
  const base = fromQuote((JSON.parse(q.content) as QuoteContent).lines);
  const prev = await latestMap(db, id, q.rev);
  const revision = digest([id, q.rev, prev?.generation, digest(base)]);
  return { base, prev, revision, ...q, ...rebaseMap(base, prev) };
}

export async function networkView(db: Db, proposalId?: string, projectId?: string) {
  if (projectId) {
    if (proposalId) throw badRequest('Choose a proposal or a job.');
    const ids = await db.execute<{ id: string; currentLines: QuoteLine[]; verified: boolean }>(sql`select distinct h.quote_id as id,
       core.engineering_quote_content(h.quote_id)->'lines' as "currentLines",
       (h.core_project_id=p.core_project_id and p.contract_quote::jsonb=core.engineering_quote_content(h.quote_id)) verified
       from proposals.job_handoffs h
       join proposals.quotes q on q.id=h.quote_id and h.tenant_id=q.tenant_id
       left join proposals.projects p on p.id=h.project_id and p.quote_id=q.id and p.tenant_id=q.tenant_id
       where h.core_project_id=${projectId} and h.tenant_id=${PROTECH_TENANT} and q.status='accepted' limit 2`);
    if (ids.rows.length > 1) throw conflict('Multiple contracts exist. Select the accepted proposal in Engineering.');
    if (ids.rows.length && !ids.rows[0].verified) throw conflict('Verify the approved project changes before checking this map.');
    const saved = ids.rows.length ? await latestMap(db, ids.rows[0].id) : undefined;
    const current = ids.rows.length ? fromQuote(ids.rows[0].currentLines) : { nodes: [] };
    const changed = saved ? saved.basis !== digest(current) : !!current.nodes.length;
    const plan = changed ? current : saved?.plan ?? { nodes: [] };
    return {
      plan,
      result: changed ? calculateNetwork(plan) : saved?.result ?? calculateNetwork(plan),
      prices: {},
      revision: '',
      saved: !!saved,
      stale: changed || !!saved?.stale,
      canApply: false,
    };
  }
  const { prices, drives } = await pricing(db);
  const s = proposalId ? await source(db, proposalId) : null;
  const plan = s?.plan ?? { nodes: [] };
  const canApply = !!proposalId && s?.status === 'open' && (await protection(db, proposalId)).status === 'internal';
  return {
    plan,
    result: calculateNetwork(plan),
    prices,
    drives: drives.map(({ sku }) => ({ sku })),
    retention: retention(plan, drives),
    canApply,
    revision: s?.revision ?? '',
    saved: !!s?.prev?.applied,
    stale: !!s?.stale,
  };
}

export function verifyEquipment(base: NetworkPlan, plan: NetworkPlan) {
  const next = new Map(plan.nodes.map((n) => [n.id, n]));
  for (const line of base.nodes) {
    const n = next.get(line.id);
    if (
      !n ||
      n.sku !== line.sku ||
      n.lineId !== line.lineId ||
      n.room !== line.room ||
      n.label !== line.label ||
      n.dark ||
      n.existing ||
      n.watts != null ||
      n.speed != null ||
      (n.feed && hardwareFor(n.sku)?.kind === 'device') ||
      (n.trafficMbps ?? 0) < (stream(n.sku.toUpperCase())?.mbps ?? 0)
    )
      throw badRequest(
        'The map must include every proposed device at its rated load. Edit equipment in the proposal first.',
      );
    next.delete(line.id);
  }
  for (const n of next.values())
    if (n.lineId || (!n.existing && n.sku !== 'LAN'))
      throw badRequest('Add new equipment to the proposal first or mark installed equipment as existing.');
  const supplies = plan.nodes.filter(
    (n) => ['injector', 'adapter'].includes(hardwareFor(n.sku)?.kind ?? '') && !n.dark,
  );
  for (const n of plan.nodes)
    if (n.injector) {
      const i = supplies.findIndex((s) => hardwareFor(s.sku)?.sku === hardwareFor(n.injector!)?.sku);
      if (i < 0) throw badRequest('Include the selected power supply in the quote or as existing equipment.');
      supplies.splice(i, 1);
    }
  if (plan.nodes.some((n) => n.id === 'oversize'))
    throw badRequest('Divide networks over 500 devices before applying.');
}

export function networkRoutes(db: Db) {
  const r = Router();
  r.use((req, res, next) => {
    if (currentPrincipal(req).via !== 'session') throw forbidden();
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  // @mcp proposals_network_plan rackbuilder_network_plan
  r.get('/', async (req, res) => {
    const p = currentPrincipal(req);
    const { proposalId, projectId } = z
      .strictObject({ proposalId: key.optional(), projectId: z.guid().optional() })
      .parse(req.query);
    if (
      projectId
        ? !atLeast(p.access.projects ?? 'none', 'view') && !atLeast(p.access.rackbuilder ?? 'none', 'view')
        : !atLeast(p.access.proposals ?? 'none', 'edit')
    )
      throw forbidden();
    res.json(await networkView(db, proposalId, projectId));
  });
  // @mcp skip Applying a private scenario requires a signed-in proposal editor. Automated planners are read-only.
  r.post('/', requireModule('proposals', 'edit'), async (req, res) => {
    const { proposalId, revision, plan } = parseBody(apply, req);
    await db.transaction(async (t) => {
      const tx = t as unknown as Db;
      if ((await lockProtection(tx, proposalId)).status !== 'internal')
        throw conflict('Protected design. Use the approval process.');
      const s = await source(tx, proposalId);
      if (s.revision !== revision || s.status !== 'open')
        throw conflict('Proposal or wiring changed. Reopen Network Planner.');
      verifyEquipment(s.base, plan);
      const result = calculateNetwork(plan);
      await tx.execute(sql`insert into core.network_plans(quote_id,revision,generation,basis,plan,result,applied)
      values (${proposalId},${s.rev},1,${digest(s.base)},${JSON.stringify(plan)}::jsonb,${JSON.stringify(result)}::jsonb,true)
      on conflict(quote_id,revision) do update set generation=core.network_plans.generation+1, basis=excluded.basis,
        plan=excluded.plan,result=excluded.result,applied=true,stale=false,saved_at=now()`);
      await audit(tx, req, {
        module: 'proposals',
        action: 'engineering.network.apply',
        entity: 'proposal',
        entityId: proposalId,
        before: { revision },
        after: { status: result.status, devices: result.devices, version: result.version, digest: digest(plan) },
      });
    });
    res.json(await networkView(db, proposalId));
  });
  return r;
}

registerTool({
  name: 'proposals_network_plan',
  module: 'proposals',
  access: 'read',
  strictInput: true,
  permitted: (p) => atLeast(p.access.proposals ?? 'none', 'edit') && hasScope(p, 'proposals', 'edit'),
  description:
    'Read proposalId or simulate a private plan. Consultation maps include confirmed LAN circuits. Check provisional rack port reservations and unknown device power separately in the design review before approval. Supply nodes with id, sku and optional parent ID, port on parent, uplink on child, feed, injector, cableMbps, trafficMbps, destination and requiredMbps. compareId compares switches. Optional power previews rack W, VA, amps and UPS minutes. Enter measuredWatts OR otherWatts plus poeEfficiency (%) with powerFactor (0.01–1). No input lists hardware and US UPS profiles. Local computation only. Requires proposals:write. Never changes quotes or orders.',
  input: {
    proposalId: key.optional(),
    plan: scenario.optional(),
    compareId: key.optional(),
    power: powerSchema.optional(),
  },
  async handler({ proposalId, plan, compareId, power }, { db }) {
    if (proposalId && plan) throw badRequest('Select one source.');
    if (!proposalId && !plan && !power)
      return {
        upsProfiles: UPS_PROFILES,
        hardware: NETWORK_HARDWARE.map(({ sku, name, kind, aliases, verified, source }) => ({
          sku,
          name,
          kind,
          aliases,
          verified,
          source,
        })),
      };
    const view = await networkView(db, proposalId);
    if (plan) {
      view.plan = plan;
      view.result = calculateNetwork(plan);
      view.retention = retention(plan, view.drives ?? []);
    }
    return {
      ...view,
      canApply: false,
      power: power
        ? calculatePower(
            view.plan,
            power,
            plan ? view.result : view.stale && !power.measuredWatts ? { ...view.result, status: 'review' } : undefined,
          )
        : undefined,
      alternatives: compareId
        ? compareNetwork(view.plan, compareId, view.prices).map(({ sku, result, delta }) => ({
            sku,
            status: result.status,
            delta,
            issues: result.issues.slice(0, 3),
            capacity: result.switches.find((s) => s.id === compareId),
          }))
        : undefined,
    };
  },
});
registerTool({
  name: 'rackbuilder_network_plan',
  module: 'rackbuilder',
  access: 'read',
  strictInput: true,
  description:
    'Read the internal network map for a core project ID. An approved change can make earlier port assignments stale. Recheck stale results before patching. Optional power previews rack W, VA, amps and UPS runtime with measuredWatts OR otherWatts plus poeEfficiency (%) and powerFactor (0.01–1). No pricing, approval, ordering or release of work.',
  input: { projectId: z.guid(), power: powerSchema.optional() },
  async handler({ projectId, power }, { db }) {
    const view = await networkView(db, undefined, projectId);
    return {
      ...view,
      power: power
        ? calculatePower(
            view.plan,
            power,
            view.stale && !power.measuredWatts ? { ...view.result, status: 'review' } : undefined,
          )
        : undefined,
    };
  },
});
