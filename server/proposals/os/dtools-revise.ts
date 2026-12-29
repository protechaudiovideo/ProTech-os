// "Revise" a proposal imported from D-Tools (D-43, DTM-025): the imported one stays read-only history; Revise makes
// a new, editable ProTech OS version on the same opportunity. Each line whose D-Tools product is in the one ProTech
// OS catalog (core.products) points at that product (mirrored into the Proposals catalog once, linked by
// core_product_id). Lines without a catalog product stay as custom lines with the imported name and price, marked
// so Ben checks them. Prices stay as quoted in D-Tools until someone applies the pricing rules.
// `proposalProductForCore` is also the way any other ProTech OS code puts a catalog product on a proposal.
import { eq } from 'drizzle-orm';
import { products as coreProducts, type Product as CoreProduct } from '@shared/schema';
import { catalogIdentity } from '@shared/proposals/catalogIdentity';
import { isExcluded } from '../services/catalogExclusions';
import { LIMITS } from '@shared/proposals/constants';
import type { Quote, QuoteContent, QuoteLine } from '@shared/proposals/schemas';
import type { Principal as CorePrincipal } from '../../access/permissions';
import { getDb, type Db } from '../../db';
import type { AppContext } from '../context';
import { conflict, notFound } from '../http/errors';
import { productImage } from '../services/product-image';
import { findExisting, upsertProduct } from '../services/catalog';
import { runMutation } from '../services/env';
import { createQuoteRecord, requireOpenOpportunity, requireQuote } from '../services/quotes';
import { contentOf, getProduct } from '../services/repo';
import { fieldlinePrincipal, os } from './context';

export const NOT_IN_CATALOG = 'Not in the ProTech OS catalog: kept with its imported name and price. Check it.';

/** The Proposals catalog product for a ProTech OS catalog product (made once, then reused). */
export async function proposalProductForCore(pctx: AppContext, tenantId: string, p: CoreProduct): Promise<string | null> {
  if (!p.isActive) return null;
  const linked = await pctx.db.prepare('SELECT id, is_active FROM products WHERE tenant_id = ? AND core_product_id = ?').get(tenantId, p.id) as { id: string; is_active: boolean } | undefined;
  if (linked) return linked.is_active ? linked.id : null;
  const sku = (p.partNumber || p.model || p.name).trim().slice(0, LIMITS.sku) || p.id.slice(0, 8);
  const manufacturer = (p.brand ?? '').slice(0, LIMITS.name);
  const found = await findExisting(pctx.db, tenantId, { manufacturer, sku });
  let id: string;
  if (found && found !== 'ambiguous') {
    if (!found.is_active) return null;
    id = found.id;
  } else {
    if (found === 'ambiguous' || isExcluded(manufacturer, sku) || catalogIdentity(manufacturer, sku).retired) return null;
    const price = p.unitPriceCents ?? p.msrpCents ?? 0;
    const input = {
      name: p.name.slice(0, LIMITS.name), sku, manufacturer, model: (p.model ?? '').slice(0, LIMITS.sku), category: (p.category ?? '').slice(0, LIMITS.group),
      costCents: Math.max(0, p.unitCostCents ?? 0), priceCents: Math.max(0, price), laborHours: Math.min(LIMITS.hoursMax, Math.max(0, p.laborHours ?? 0)),
      taxable: p.isTaxable !== false, description: (p.shortDescription ?? p.description ?? '').slice(0, LIMITS.description), supplier: (p.supplier ?? '').slice(0, LIMITS.name),
      imageUrl: productImage(undefined, p.imageUrl), sourceUrl: p.productUrl ?? '',
      pricingStatus: price > 0 ? ('verified' as const) : ('needs_price' as const),
    };
    const { product } = await upsertProduct(pctx.db, tenantId, input, new Set(Object.keys(input)), pctx.clock.now().toISOString());
    id = product.id;
  }
  await pctx.db.prepare('UPDATE products SET core_product_id = ? WHERE tenant_id = ? AND id = ? AND core_product_id IS NULL').run(p.id, tenantId, id);
  return id;
}

/** The editable content of a revision: lines pointed at catalog products where they exist, the rest marked. */
export async function revisedContentFromImport(db: Db, pctx: AppContext, tenantId: string, q: Quote): Promise<{ content: QuoteContent; custom: number; linked: number }> {
  const content = structuredClone(contentOf(q));
  let custom = 0;
  let linked = 0;
  const lines: QuoteLine[] = [];
  for (const raw of content.lines as Array<QuoteLine & { dtoolsCatalogId?: string | null }>) {
    const { dtoolsCatalogId, ...line } = raw;
    let productId: string | null = null;
    let coreImage: string | null = null;
    if (dtoolsCatalogId) {
      const [p] = await db.select().from(coreProducts).where(eq(coreProducts.dtoolsId, dtoolsCatalogId));
      if (p) {
        productId = await proposalProductForCore(pctx, tenantId, p);
        coreImage = p.imageUrl;
      }
    }
    if (productId) {
      linked++;
      // Refresh display metadata only in this new revision. Preserve imported financial terms.
      const current = await getProduct(pctx.db, tenantId, productId);
      if (current) Object.assign(line, {
        name: current.name, manufacturer: current.manufacturer, model: current.model,
        sku: current.sku, description: current.description,
        imageUrl: productImage(current.imageUrl, coreImage) || productImage(line.imageUrl),
      });
    } else if (line.kind === 'equipment') {
      custom++;
      line.description = `${NOT_IN_CATALOG}${line.description ? `\n${line.description}` : ''}`.slice(0, LIMITS.description);
    }
    lines.push({ ...line, productId });
  }
  if (lines.length > LIMITS.quoteLines) {
    throw conflict(`This imported quote has ${lines.length} lines; a ProTech OS proposal holds up to ${LIMITS.quoteLines}. Start a new proposal for part of it instead.`, 'too_many_lines');
  }
  content.lines = lines;
  content.summary = '';
  content.revisionNote = `Revised from imported quote ${q.number} (version ${q.version}). Prices are as originally quoted${custom ? `; ${custom} line${custom === 1 ? ' is' : 's are'} not in the catalog (marked)` : ''}. Apply the pricing rules to bring it up to date.`.slice(0, LIMITS.revisionNote);
  return { content, custom, linked };
}

/** POST /api/proposals/os/quotes/:id/revise: a new Open version from an imported D-Tools proposal. */
export async function reviseImportedQuote(p: CorePrincipal, quoteId: string) {
  const { ctx, tenantId } = await os();
  const db = getDb();
  let result: { quoteId: string; number: string; version: number; custom: number; linked: number } | null = null;
  await runMutation(ctx, fieldlinePrincipal(p, tenantId), { revision: null, operation: 'dtools.revise', args: { quoteId } }, async (env) => {
    const src = await requireQuote(env, quoteId);
    if (src.importedFrom !== 'dtools') throw notFound('Imported proposal');
    const opp = await requireOpenOpportunity(env, src.opportunityId, 'revising this imported proposal');
    const { content, custom, linked } = await revisedContentFromImport(db, ctx, tenantId, src);
    const q = await createQuoteRecord(env, opp, content, { parentQuoteId: src.id });
    await env.activity('quote.version', `Revised imported ${src.number} as ${q.number} v${q.version}`, 'quote', q.id);
    result = { quoteId: q.id, number: q.number, version: q.version, custom, linked };
    return q.id;
  });
  return result!;
}
