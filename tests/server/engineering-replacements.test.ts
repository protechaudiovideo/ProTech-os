import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { DEFAULT_BUSINESS_RULES as rules } from '@shared/business-rules';
import type { EngineeringContext } from '@shared/engineering';
import { catalogLabor } from '@shared/proposals/crew-plan';
import { calculateQuote } from '@shared/proposals/calc';
import { applyPricingRules } from '@shared/proposals/pricing-rules';
import { quoteContentSchema, quoteLineSchema, type Product, type QuoteContent } from '@shared/proposals/schemas';
import { getDb } from '../../server/db';
import { compareCatalog, replacements } from '../../server/engineering/replacements';
import { excerpt } from '../../server/engineering/sources';

function item(model: string, description: string, name = 'Fixed TV wall mount'): Product {
  return {
    id: 'p_' + model,
    model,
    name,
    sku: model,
    description,
    manufacturer: 'Fixture Co',
    category: name,
    unit: 'ea',
    priceCents: 20000,
    costCents: 9000,
    laborHours: 1,
    taxable: true,
    pricingStatus: 'verified',
    imageUrl: '',
    sourceUrl: '',
    supplier: '',
    supplierSku: '',
    updatedAt: '',
    createdAt: '',
  };
}
const tv = item('TV123', 'VESA 400 x 300 mm. Weight 45 lb.', 'TV');
const old = item('AM245', 'VESA 200 x 200 mm. Rated load 30 lb.');
const alt = { ...item('AM901', 'VESA 400 x 300 mm. Rated load 90 lb.'), priceCents: 25000, laborHours: 1.5 };
function quote(products = [tv, old]) {
  return quoteContentSchema.parse({
    title: 'Design',
    taxBps: 600,
    laborRateCents: 10000,
    paymentSchedule: [{ id: 'final', label: 'Final', basisPoints: 10000 }],
    lines: products.map((p) =>
      quoteLineSchema.parse({ ...p, productId: p.id, id: 'line_' + p.id, quantity: 1, location: 'Den' }),
    ),
  });
}
function context(c: QuoteContent): EngineeringContext {
  return {
    title: 'Design',
    quoteId: 'proposal',
    quoteRevision: 1,
    tenantId: 'eng-fixture',
    opportunityId: 'opportunity',
    version: 1,
    jobId: null,
    sources: [],
    warnings: [],
    lines: c.lines
      .filter((l) => l.kind === 'equipment')
      .map((l) => ({ ...l, description: excerpt(l.description), manualIds: [] })),
  };
}

it('uses verified catalog prices, preserves the draft and rechecks both dimensions', () => {
  const content = quote();
  const ctx = context(content);
  const catalog = [old, tv, alt];
  const [result] = compareCatalog(ctx, content, catalog, rules);
  expect(content).toEqual(quote());
  expect(result.proposed.lines[0]).toEqual(content.lines[0]);
  expect(result.proposed.lines[1]).toMatchObject({
    id: content.lines[1].id,
    productId: alt.id,
    location: 'Den',
    priceCents: 25000,
  });
  expect(result.preview.reasons).toHaveLength(2);
  expect(result.preview.checks).toHaveLength(2);
  expect(result.preview.after).toMatchObject({ laborHours: 1.5, laborCents: 25000, totalCents: 72700 });
  expect(JSON.stringify(result.preview)).not.toContain('costCents');
  expect(compareCatalog(ctx, content, catalog, rules)[0].preview.id).toBe(result.preview.id);
  expect(compareCatalog({ ...ctx, quoteRevision: 2 }, content, catalog, rules)[0].preview.id).not.toBe(result.preview.id);
  expect(compareCatalog(ctx, content, [old, tv, { ...alt, priceCents: 26000 }], rules)[0].preview.id).not.toBe(
    result.preview.id,
  );
  expect(compareCatalog(context(result.proposed), result.proposed, catalog, rules)).toEqual([]);
});

it('replaces split labor with the new part defaults and holds manual changes', () => {
  const source = quote();
  Object.assign(source.lines[1], catalogLabor(old, old.laborHours));
  const [result] = compareCatalog(context(source), source, [tv, old, alt], rules);
  expect(result.proposed.lines[1]).toMatchObject(catalogLabor(alt, alt.laborHours));
  expect(source.lines[1]).toMatchObject(catalogLabor(old, old.laborHours));
  source.lines[1].deviceLabor = { installMinutes: 30, programmingMinutes: 30, fixed: true };
  expect(compareCatalog(context(source), source, [tv, old, alt], rules)).toEqual([]);
});

it('uses a shared identity for identical changes reviewed under different source permissions', () => {
  const content = quote();
  const ctx = context(content);
  const catalog = [tv, old, alt];
  const [a] = compareCatalog(ctx, content, catalog, rules);
  ctx.sources.push({ kind: 'consultation', id: 'scope-1', title: 'Scope', text: 'Wall mount the TV.' });
  const [b] = compareCatalog(ctx, content, catalog, rules);
  expect(a.preview.findingIds).not.toEqual(b.preview.findingIds);
  expect(a.preview.id).toEqual(b.preview.id);
});

it('recomputes existing dependent charges while retaining their IDs, terms and unrelated lines', () => {
  let i = 0;
  const content = applyPricingRules(quote(), rules, { newId: () => 'id_' + ++i }).content;
  const [result] = compareCatalog(context(content), content, [tv, old, alt], rules);
  expect(result.proposed.lines.map((l) => l.id)).toEqual(content.lines.map((l) => l.id));
  expect(result.proposed.supportPlans).toEqual(content.supportPlans);
  expect(result.proposed.paymentSchedule).toEqual(content.paymentSchedule);
  const normal = applyPricingRules(quote([tv, alt]), rules, { newId: () => 'id_' + ++i }).content;
  expect(result.preview.after.totalCents).toBe(calculateQuote(normal).totalCents);
  expect(result.preview.cautions.join(' ')).toContain('Recalculated');
  content.lines.find((l) => l.ruleKey === 'pm')!.priceCents += 10;
  expect(compareCatalog(context(content), content, [tv, old, alt], rules)).toEqual([]);
});

it('holds incomplete, unsupported, manually chosen and potentially ambiguous combinations', () => {
  const content = quote();
  const ctx = context(content);
  for (const patch of [
    { description: 'VESA 400 x 300 mm.' },
    { description: 'VESA 400 x 300 mm. Rated load 25 lb.' },
    { priceCents: 0 },
    { pricingStatus: 'sample' as const },
    { model: old.model },
    { costCents: 0 },
    { name: 'Fixed TV mount adapter' },
    { name: 'Tilting TV mount' },
  ])
    expect(compareCatalog(ctx, content, [tv, old, { ...alt, ...patch }], rules)).toEqual([]);
  for (const patch of [
    { priceOverride: true as const },
    { laborHours: 4 },
    { quantity: 2 },
    { optional: true },
    { optionGroup: 'tv' },
    { productId: null },
    { selected: false },
    { markupBps: 10 },
    { description: 'Custom' },
  ])
    expect(
      compareCatalog(
        ctx,
        { ...content, lines: [content.lines[0], { ...content.lines[1], ...patch }] },
        [tv, old, alt],
        rules,
      ),
    ).toEqual([]);
  expect(compareCatalog(ctx, { ...content, scope: 'Use the AM245' }, [tv, old, alt], rules)).toEqual([]);
  expect(compareCatalog({ ...ctx, origin: 'dtools' }, content, [tv, old, alt], rules)).toEqual([]);
  const alternate = { ...content.lines[0], id: 'optional', optional: true, selected: false };
  expect(compareCatalog(ctx, { ...content, lines: [...content.lines, alternate] }, [tv, old, alt], rules)).toEqual([]);
  ctx.sources.push({ kind: 'designer', id: 'notes', title: 'Site', text: 'Recessed box clearance' });
  expect(compareCatalog(ctx, content, [tv, old, alt], rules)).toEqual([]);
});

it('only compares locks with measured door preparation and three supported dimensions', () => {
  const lock = item('LK002', 'Door thickness 30 mm. Backset 60 mm. Bore diameter 54 mm.', 'Deadbolt');
  const other = item('LK003', 'Door thickness 35 to 45 mm. Backset 60 mm. Bore diameter 54 mm.', 'Deadbolt');
  const content = quote([lock]);
  const ctx = context(content);
  ctx.sources.push({ id: 'notes', kind: 'designer', title: 'Notes', text: 'Door thickness 40 mm. Backset 60 mm.' });
  expect(compareCatalog(ctx, content, [lock, other], rules)).toEqual([]);
  ctx.sources[0].text += ' Bore diameter 54 mm.';
  expect(compareCatalog(ctx, content, [lock, other], rules)[0].preview.checks).toHaveLength(3);
});

it('looks up only current verified alternatives in the proposal tenant', async () => {
  await getDb().transaction(async (db) => {
    const content = quote();
    const ctx = context(content);
    await db.execute(sql`insert into proposals.tenants (id, name, company, created_at, updated_at) values
    ('eng-fixture', 'Design', '{}', '', ''), ('other-fixture', 'Other', '{}', '', '')`);
    for (const p of [old, tv, alt, { ...alt, id: 'p_other', priceCents: 10000 }]) {
      await db.execute(sql`insert into proposals.products
      (tenant_id,id,name,manufacturer,manufacturer_norm,model,sku,sku_norm,category,description,
       cost_cents,price_cents,labor_hours,pricing_status,created_at,updated_at)
      values (${p.id === 'p_other' ? 'other-fixture' : 'eng-fixture'}, ${p.id},${p.name},${p.manufacturer},'fixture co',
        ${p.model},${p.sku},lower(${p.sku}),${p.category},${p.description},${p.costCents},${p.priceCents},
        ${p.laborHours},'verified','','')`);
    }
    expect((await replacements(db, ctx, content))[0].preview.after.productId).toEqual(alt.id);
    await db.execute(
      sql`update proposals.products set pricing_status = 'needs_price' where tenant_id=${ctx.tenantId} and id=${alt.id}`,
    );
    expect(await replacements(db, ctx, content)).toEqual([]);
    await db.execute(sql`delete from proposals.products where tenant_id in ('eng-fixture', 'other-fixture');
    delete from proposals.tenants where id in ('eng-fixture', 'other-fixture')`);
  });
});
