import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { EngineeringContext, EngineeringLine } from '@shared/engineering';
import { networkCoverage } from '@shared/network-coverage';
import { engineeringRuns } from '@shared/schema/engineering';
import type { Db } from '../db';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { catalogPart, prepareResearch, research } from './research';
import { environment, reserveReview } from './settings';
import { recordUsage } from './usage';

// One reservation for the previous UTC day's additions. A second scheduler,
// timeout or restart cannot purchase another batch. No historical catch-up.
export async function catalogResearch(db: Db, now: Date, request: typeof fetch) {
  const until = now.toISOString().slice(0, 10);
  const from = new Date(+now - 86400000).toISOString().slice(0, 10);
  const hash = createHash('sha256')
    .update(JSON.stringify(['network-catalog', environment(), PROTECH_TENANT, from]))
    .digest('hex');
  const id = [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '5' + hash.slice(13, 16),
    '8' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-');
  const { rows } = await db.execute<{
    id: string;
    sku: string;
    model: string;
    manufacturer: string;
    category: string;
    name: string;
  }>(sql`
    select p.id,p.sku,p.model,p.manufacturer,p.category,p.name
    from proposals.products p left join core.products c on c.id=p.core_product_id
    where p.is_active and p.tenant_id=${PROTECH_TENANT} and p.pricing_status='verified' and p.price_cents>0
      and (p.core_product_id is null or c.is_active is true) and c.is_discontinued is not true
      and p.created_at >= ${from} and p.created_at < ${until}
      and lower(trim(p.manufacturer)) in ('unifi','ubiquiti','araknis','araknis networks')
      and not exists(select from core.engineering_runs where id=${id})
    order by p.created_at,p.id limit 1000`);
  const lines: EngineeringLine[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!networkCoverage(row)?.missing.length) continue;
    const line: EngineeringLine = {
      ...row,
      productId: row.id,
      quantity: 1,
      location: '',
      description: '',
      system: 'Network',
      selected: true,
      optional: false,
      optionGroup: '',
      manualIds: [],
    };
    const part = catalogPart(line);
    // Only public network manufacturer part numbers, never arbitrary descriptions.
    if (
      !part ||
      !/^(?:UA-|UVC-|UAP-|U[67]-|USW-|UDM-|UNVR-|UACC-|UP-|UDB-|AN-)/i.test(part.model) ||
      seen.has(part.model.toUpperCase())
    )
      continue;
    seen.add(part.model.toUpperCase());
    lines.push(line);
    if (lines.length === 8) break;
  }
  if (!lines.length) return;
  const ctx: EngineeringContext = {
    tenantId: PROTECH_TENANT,
    quoteId: '',
    opportunityId: '',
    jobId: null,
    title: 'Network catalog',
    version: 1,
    lines,
    sources: [],
    warnings: [],
  };
  const plan = await prepareResearch(db, ctx, false);
  if (!plan.needsRequest || !plan.groups.length) return;
  const reservation = await reserveReview(db, id, undefined, plan.reused, true);
  if (!reservation?.apiKey) return;
  let complete = false;
  try {
    await research(ctx, {
      plan,
      apiKey: reservation.apiKey,
      fetch: request,
      signal: AbortSignal.timeout(75000),
      onUsage: (u) => recordUsage(db, id, u),
    });
    complete = true;
  } finally {
    await db
      .update(engineeringRuns)
      .set({ outcome: complete ? 'completed' : 'failed', incomplete: !complete })
      .where(eq(engineeringRuns.id, id));
  }
}
