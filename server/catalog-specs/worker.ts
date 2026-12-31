import { sql } from 'drizzle-orm';
import type { ManufacturerSpecs } from '@shared/catalog-specs';
import type { Db } from '../db';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { canLookup, findSpecs, type Identity } from './pages';
import { readPage } from './normalize';

// Use the product itself as the durable queue. The insert and its lookup
// request commit together, including bulk import and estimator writes.
const catalogs = [
  { table: 'core.products', cols: 'brand, model, part_number as sku, product_url as url', filter: sql`is_active and not coalesce(is_discontinued,false)` },
  { table: 'proposals.products', cols: 'manufacturer as brand, model, sku, source_url as url', filter: sql`is_active and tenant_id=${PROTECH_TENANT} and pricing_status <> 'sample'` },
  { table: 'rackbuilder.devices', cols: "manufacturer as brand, model, '' as sku, product_url as url", filter: sql`not archived` },
] as const;
type Claimed = Identity & { id: string; generation: string; attempt: number };
type Lookup = typeof findSpecs;
const review = (reason: string): ManufacturerSpecs => ({
  status: 'review', reason, fields: {}, checkedAt: new Date().toISOString(), url: null,
});

export async function collectProductSpecs(db: Db, lookup: Lookup = findSpecs) {
  const { rows: [clock] } = await db.execute<{ cutoff: string }>(sql`select clock_timestamp()::text as cutoff`);
  const counts = { ready: 0, review: 0, retry: 0, superseded: 0 };
  const batch = new Map<string, ReturnType<Lookup>>();
  // At most three requests in parallel and two per catalog per tick. Do not
  // hold a row lock over the network. A lost invocation can be reclaimed.
  await Promise.all(catalogs.map(async catalog => {
    const table = sql.raw(catalog.table);
    for (let index = 0; index < 2; index++) {
      const { rows: [job] } = await db.execute<Claimed>(sql`
        with next as (
          select id from ${table} where ${catalog.filter}
          and manufacturer_specs->>'status' = 'pending'
          and (manufacturer_specs->>'due')::timestamptz <= ${clock.cutoff}::timestamptz
          order by (manufacturer_specs->>'due')::timestamptz, id limit 1 for update skip locked
        )
        update ${table} set manufacturer_specs = manufacturer_specs ||
          jsonb_build_object('due', now() + interval '10 minutes',
            'attempt', (manufacturer_specs->>'attempt')::integer+1)
        where id in (select id from next)
        returning id, ${sql.raw(catalog.cols)}, manufacturer_specs->>'generation' as generation,
          (manufacturer_specs->>'attempt')::integer as attempt`);
      if (!job) break;
      const input: Identity = { brand: job.brand?.trim() || '', model: job.model?.trim() || '',
        sku: job.sku?.trim() || '', url: job.url?.trim() || '' };
      let specs: ManufacturerSpecs;
      try {
        if (!canLookup(input)) {
          specs = review('Check the brand and model and add an exact manufacturer product link. This source could not be verified.');
        } else {
          const key = JSON.stringify(input);
          if (!batch.has(key)) batch.set(key, lookup(input, AbortSignal.timeout(18000)));
          const page = await batch.get(key);
          specs = page && Object.keys(page.fields).length ? readPage(page) :
            review('No exact specifications found. Check the model and manufacturer product link.');
        }
      } catch {
        if (job.attempt < 3) { counts.retry++; continue; }
        specs = review('The manufacturer page was unavailable after three attempts. Check the link and update it to try again.');
      }
      const result = await db.execute(sql`
        update ${table} set manufacturer_specs = ${JSON.stringify(specs)}::jsonb
        where id=${job.id} and manufacturer_specs->>'generation'=${job.generation}
          and (manufacturer_specs->>'attempt')::integer=${job.attempt} and ${catalog.filter}`);
      if (!result.rowCount) counts.superseded++;
      else if (specs.status === 'ready') counts.ready++;
      else counts.review++;
    }
  }));
  return counts;
}
