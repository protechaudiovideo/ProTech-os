import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { ManufacturerSpecs } from '@shared/catalog-specs';
import { products } from '@shared/schema';
import type { PortEvidence } from '@shared/signal-types';
import { withPortReview } from '../../catalog-specs/ports';
import { db } from '../db';

function publicSource(value?:string|null) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol==='https:' && !url.username && !url.password) return url.href;
  } catch { /* Keep invalid source links off the installation record. */ }
}

// Never project raw catalog fields, free text from a manual, or pricing into a rack.
export function rackPortEvidence(specs?:ManufacturerSpecs|null): {portEvidence?:PortEvidence} {
  const url = publicSource(specs?.url);
  if (!url || !specs || specs.status==='pending' || !specs.fields) return {};
  const review = withPortReview(specs)?.portReview;
  if (!review) return {};
  const sheet = publicSource(specs.dataSheetUrl);
  return {portEvidence:{
    url, ...(sheet && {sheet}), conflicts:review.conflicts,
    groups:review.groups.map(({kind,label,count,direction,face,source})=>({
      kind,label,count,direction,...(face && {face}),source,
    })),
  }};
}

type Identity = {brand:string|null; model:string|null};
const exact = (s?:string|null)=>s?.trim().toLowerCase() || '';
const key = (item:Identity)=> JSON.stringify([exact(item.brand),exact(item.model)]);

// Match room gear by brand and the full model/part number, retaining region suffixes.
// A shared alias, missing part or conflicting model is a reason to leave it unresolved.
export async function roomPortEvidence(rows:Identity[]) {
  const codes = [...new Set(rows.filter(r=>exact(r.brand)).map(r=>exact(r.model)).filter(Boolean))];
  const facts = new Map<string,ManufacturerSpecs|null>();
  if (codes.length) {
    const matches = await db.select({ brand:products.brand, model:products.model, sku:products.partNumber,
      specs:products.manufacturerSpecs }).from(products).where(and(eq(products.isActive,true),
        or(inArray(sql`lower(trim(${products.model}))`,codes),inArray(sql`lower(trim(${products.partNumber}))`,codes))));
    for (const m of matches) for (const model of new Set([exact(m.model),exact(m.sku)])) {
      if (!model || !exact(m.brand)) continue;
      const id=key({brand:m.brand,model});
      facts.set(id, facts.has(id)?null:m.specs);
    }
  }
  return (item:Identity)=>rackPortEvidence(facts.get(key(item)));
}
