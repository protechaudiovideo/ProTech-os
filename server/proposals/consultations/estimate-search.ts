// Rank independently per request across the full active catalog. The result window
// is applied AFTER matching, so the initial generative shortlist never limits recall.
import { sql } from 'drizzle-orm';
import { CLIENT_SUPPLIED } from '@shared/proposals/catalogPricing';
import { productLinePrice } from '@shared/proposals/pricing-rules';
import { partKey } from '@shared/proposals/catalogIdentity';
import { getBusinessRule } from '../../rules/store';
import type { Db } from '../../db';
import { PROTECH_TENANT } from '../services/tenants';
import { catalog, identity, preferences } from './openai-draft';

export function searchPhrases(phrases: string[], seen?: ReadonlySet<string>) {
  const unique = new Set<string>();
  for (const phrase of phrases) {
    const tokens = (
      phrase
        .toLowerCase()
        .slice(0, 120)
        .match(/[a-z0-9]+/g) ?? []
    )
      .filter(
        (t) =>
          ![
            'for',
            'and',
            'the',
            'with',
            'from',
            'a',
            'is',
            'or',
            'in',
            'by',
            'of',
            'are',
            'to',
            'can',
            'be',
            'compatible',
            'required',
            'missing',
            'please',
            'add',
            'catalog',
          ].includes(t),
      )
      .slice(0, 9);
    // Filter prior attempts before reserving a result slot. Otherwise the
    // same first 32 phrases can crowd out every new correction request.
    const normalized = [...new Set(tokens)].join(' ');
    if (tokens.some((t) => t.length >= 2) && !seen?.has(normalized)) unique.add(normalized);
    if (unique.size >= 32) break;
  }
  return Array.from(unique);
}

export async function searchEstimateCatalog(db: Db, queries: string[], rulesText: string, existing: Set<string>) {
  const normalized = searchPhrases(queries);
  if (!normalized.length) return [];
  const terms = normalized.map((q, i) => ({ i, phrase: q.replace(/ /g, ''), tokens: q.split(' ') }));
  const { rows } = await db.execute<{ id: string }>(sql`
   with source as materialized (
    select p.id, lower(concat_ws(' ',p.manufacturer,p.name,p.model,p.sku,p.category)) as label,
      regexp_replace(lower(concat_ws(' ',p.manufacturer,p.name,p.model,p.sku)), '[^a-z0-9]','','g') as compact,
      regexp_replace(lower(p.sku),'[^a-z0-9]','','g') as code
    from proposals.products p left join core.products c on c.id=p.core_product_id
    where p.is_active and p.tenant_id=${PROTECH_TENANT} and p.pricing_status='verified' and p.price_cents>0
     and (p.core_product_id is null or c.is_active is true) and c.is_discontinued is not true
     and p.supplier is distinct from ${CLIENT_SUPPLIED}
     and p.id::text not in (select jsonb_array_elements_text(${JSON.stringify(Array.from(existing))}::jsonb))
   ), requested as (
    select * from jsonb_to_recordset(${JSON.stringify(terms)}::jsonb) t(i int,phrase text,tokens text[])
   )
   select hit.id from requested r cross join lateral (
    select s.id,row_number() over (order by
      (s.code=r.phrase) desc, (position(r.phrase in s.compact)>0) desc,
      hits.weight desc, length(s.label), s.id) as priority
    from source s cross join lateral (
      select count(*) as n,sum(case when t ~ '[0-9]' then 4 when length(t)>=5 then 3 else 2 end) as weight
      from unnest(r.tokens) t where position(t in s.label)>0
    ) hits
    where hits.n*2>=cardinality(r.tokens) or position(r.phrase in s.compact)>0
    order by priority limit 10
   ) hit order by hit.priority,r.i`);
  const ids = [...new Set(rows.map((r) => r.id))].filter((id) => !existing.has(id)).slice(0, 120);
  const verified = await catalog(db, ids, true, 'masked-parts');
  const pricing = await getBusinessRule(db, 'proposalPricing');
  const preferred = preferences(rulesText);
  return ids.flatMap((id) => {
    const p = verified.get(id);
    if (!p || p.supplier === CLIENT_SUPPLIED || !productLinePrice(p, pricing)) return [];
    const preferredFor = [...preferred]
      .filter(([, rule]) => rule?.key === partKey(p.manufacturer, p.sku))
      .map(([key]) => key);
    return [{ ...identity(p), unit: p.unit, preferredFor }];
  });
}
