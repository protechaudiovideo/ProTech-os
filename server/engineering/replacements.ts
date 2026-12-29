import { sql } from 'drizzle-orm';
import type { EngineeringContext, EngineeringLine, Finding } from '@shared/engineering';
import type { ReplacementPreview, ReplacementSide } from '@shared/engineering-replacements';
import { validateQuoteContent, type QuoteTotals } from '@shared/proposals/calc';
import { catalogIdentity, normalizePart } from '@shared/proposals/catalogIdentity';
import { CLIENT_SUPPLIED } from '@shared/proposals/catalogPricing';
import { catalogLabor } from '@shared/proposals/crew-plan';
import { canonicalJson } from '@shared/proposals/document';
import { applyPricingRules, productLinePrice, type PricingRules } from '@shared/proposals/pricing-rules';
import {
  quoteContentSchema,
  quoteLineSchema,
  type Product,
  type QuoteContent,
  type QuoteLine,
} from '@shared/proposals/schemas';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { mapProduct, type ProductRow } from '../proposals/services/repo';
import { getBusinessRules } from '../rules/store';
import { localReview } from './research-checks';
import { excerpt } from './sources';

type Proposal = { preview: ReplacementPreview; proposed: QuoteContent };
const mountChecks = ['VESA pattern', 'Display weight'];
const lockChecks = ['Door thickness', 'Backset', 'Bore diameter'];
const derived = new Set(['pm', 'mobilization', 'invisible_labor']);

// Only use deterministic failures on the current proposal. A model's
// recommendation, product search hit or past job is never a substitution.
function conflicts(ctx: EngineeringContext) {
  const found = new Map<string, Finding[]>();
  for (const f of localReview(ctx).findings) {
    if (f.status !== 'incompatible' || !(mountChecks.includes(f.title) || lockChecks.includes(f.title))) continue;
    const group = found.get(f.requirementId) ?? [];
    group.push(f);
    found.set(f.requirementId, group);
  }
  return [...found.values()];
}

function profile(p: Product, mount: boolean) {
  const text = [p.name, p.category, p.description].join(' ');
  if (
    /\b(adapter|adaptor|extension|replacement part|spacer|accessor(?:y|ies)|kit|bundle|service|requires?|optional|ceiling|projector|speaker|camera|soundbar|stand)\b/i.test(
      text,
    )
  )
    return;
  const name = p.name + ' ' + p.category;
  if (mount ? !/\b(mounts?|wall brackets?)\b/i.test(name) : !/\b(deadbolts?|locks?|locksets?)\b/i.test(name)) return;
  const features = mount
    ? [
        /\btilt(?:ing)?\b/i,
        /\b(?:full.motion|articulat\w*|swivel)\b/i,
        /\bfixed\b/i,
        /\b(?:motorized|pull.down)\b/i,
        /\boutdoor\b/i,
      ]
    : [
        /\bdeadbolts?\b/i,
        /\bsmart\b/i,
        /\bkeypad\b/i,
        /\bkeyless\b/i,
        /\bwi[ -]?fi\b/i,
        /\bz[ -]?wave\b/i,
        /\bzigbee\b/i,
        /\bmatter\b/i,
        /\bmortise\b/i,
      ];
  return features.map((pattern) => Number(pattern.test(text))).join('');
}

function catalogLine(source: QuoteLine, p: Product, rules: PricingRules): QuoteLine | undefined {
  const priceCents = productLinePrice(p, rules.proposalPricing);
  if (
    p.pricingStatus !== 'verified' ||
    p.supplier === CLIENT_SUPPLIED ||
    p.costCents <= 1 ||
    priceCents == null ||
    priceCents < p.costCents ||
    !/^(ea|each)$/i.test(p.unit) ||
    !p.category.trim() ||
    !p.model.trim() ||
    !p.sku.trim() ||
    !p.manufacturer.trim() ||
    catalogIdentity(p.manufacturer, p.sku).retired
  )
    return;
  const { name, sku, manufacturer, model, description, imageUrl, costCents, taxable, category } = p;
  // Compare old single-rate lines on their saved basis. A proposed swap is
  // a new selection and must never inherit the outgoing model's minutes.
  const labor = p.id === source.productId && !source.deviceLabor
    ? { laborHours: p.laborHours, deviceLabor: undefined }
    : catalogLabor(p, p.laborHours);
  return {
    ...source,
    productId: p.id,
    name,
    sku,
    manufacturer,
    model,
    description,
    imageUrl,
    costCents,
    priceCents,
    laborHours: labor.laborHours,
    deviceLabor: labor.deviceLabor,
    taxable,
    category,
  };
}

// Keep project-specific terms, service plan choices, manual lines, rates and IDs.
// Rebuild only existing, unmodified dependent fees using the editor's own rules.
function recalculate(base: QuoteContent, replacement: QuoteLine, rules: PricingRules) {
  const next = { ...base, lines: base.lines.map((line) => (line.id === replacement.id ? replacement : line)) };
  const fees = base.lines.filter((l) => derived.has(l.ruleKey));
  if (!fees.length) return next;
  if (new Set(fees.map((l) => l.ruleKey)).size !== fees.length) return;
  const rebuild = (c: QuoteContent) => {
    let i = 0;
    return applyPricingRules(c, rules, { newId: (prefix) => prefix + '_' + ++i }).content.lines;
  };
  const old = rebuild(base);
  const updated = rebuild(next);
  for (const fee of fees) {
    const previous = old.find((l) => l.ruleKey === fee.ruleKey);
    const fresh = updated.find((l) => l.ruleKey === fee.ruleKey);
    if (!previous || !fresh || canonicalJson({ ...previous, id: fee.id }) !== canonicalJson(fee)) return;
    next.lines[next.lines.indexOf(fee)] = { ...fresh, id: fee.id };
  }
  return next;
}

function side(line: QuoteLine, totals: QuoteTotals): ReplacementSide {
  const { name, manufacturer, model, sku, priceCents, laborHours } = line;
  return {
    productId: line.productId!,
    name,
    manufacturer,
    model,
    sku,
    description: excerpt(line.description),
    priceCents,
    laborHours,
    laborCents: totals.laborCents,
    totalCents: totals.totalCents,
  };
}

function recheck(ctx: EngineeringContext, line: QuoteLine, dimensions: string[]) {
  const lines = ctx.lines.map((l): EngineeringLine => {
    if (l.id !== line.id) return l;
    const { name, manufacturer, model, sku, productId, category } = line;
    return {
      ...l,
      name,
      manufacturer,
      model,
      sku,
      productId,
      category,
      description: excerpt(line.description),
      manualIds: [],
    };
  });
  const checks = localReview({ ...ctx, lines }).findings.filter((f) => f.lineIds.includes(line.id));
  if (checks.some((f) => f.status === 'incompatible' || (f.critical && f.status !== 'verified'))) return;
  const matched = checks.filter((f) => f.status === 'verified' && dimensions.includes(f.title));
  if (!dimensions.every((title) => matched.some((f) => f.title === title))) return;
  return matched.map((f) => f.title + ' · ' + f.detail);
}

function totals(content: QuoteContent) {
  const result = validateQuoteContent(content);
  return result.issues.length ? null : result.totals;
}

function pinned(ctx: EngineeringContext, content: QuoteContent, line: QuoteLine) {
  const references = [
    content.title,
    content.scope,
    content.summary,
    content.assumptions,
    content.exclusions,
    content.terms,
    content.serviceTerms,
    ...ctx.sources.map((s) => s.text),
    ...content.lines.filter((l) => l.id !== line.id).map((l) => l.name + ' ' + l.description),
  ];
  return references.some(
    (value) =>
      /\b(?:pinned|no substitutions?|do not (?:replace|swap|substitute|change)|must use|client.selected|customer.selected)\b/i.test(
        value,
      ) || [line.model, line.sku].some((part) => normalizePart(value).includes(normalizePart(part))),
  );
}

export function compareCatalog(
  ctx: EngineeringContext,
  input: QuoteContent,
  products: Product[],
  rules: PricingRules,
  failures = conflicts(ctx),
): Proposal[] {
  const parsed = quoteContentSchema.safeParse(input);
  if (!parsed.success || ctx.origin === 'dtools') return [];
  const content = parsed.data;
  if (canonicalJson(content.lines) !== canonicalJson(input.lines)) return [];
  const initial = totals(content);
  if (!initial) return [];
  const proposals: Proposal[] = [];
  const catalog = new Map(products.map((p) => [p.id, p]));
  let attempts = 0;
  for (const group of failures) {
    const { lineIds, title } = group[0];
    const mount = mountChecks.includes(title);
    // The local mount check orders the display first, then the mount.
    const line = content.lines.find((l) => l.id === lineIds[mount ? 1 : 0]);
    if (
      !line ||
      line.kind !== 'equipment' ||
      !line.productId ||
      !line.selected ||
      line.optional ||
      line.optionGroup ||
      !Number.isInteger(line.quantity) ||
      line.ruleKey ||
      line.markupBps != null ||
      line.priceOverride ||
      line.msrpCents != null ||
      line.laborRateCents != null ||
      line.laborCostCents != null ||
      line.laborType ||
      !line.location.trim()
    )
      continue;
    // An unselected variant in the room could invalidate the corrected pairing.
    const related = mount ? /\b(?:tv|display|television|mount|bracket)s?\b/i : /\b(?:deadbolt|lock|lockset)s?\b/i;
    if (
      content.lines.some(
        (l) =>
          (l.optional || l.optionGroup) &&
          l.location.trim() === line.location.trim() &&
          related.test([l.name, l.category, l.model].join(' ')),
      )
    )
      continue;
    const current = catalog.get(line.productId);
    if (!current) continue;
    const expected = catalogLine(line, current, rules);
    if (!expected || canonicalJson(line) !== canonicalJson(expected) || pinned(ctx, content, line)) continue;
    if (
      !lineIds.every((id) => {
        const source = ctx.lines.find((l) => l.id === id);
        const saved = content.lines.find((l) => l.id === id);
        return (
          source &&
          saved &&
          source.productId &&
          source.productId === saved.productId &&
          catalog.has(source.productId) &&
          source.selected &&
          !source.optional &&
          !source.optionGroup &&
          source.quantity === saved.quantity &&
          source.location === saved.location &&
          source.name === saved.name &&
          source.model === saved.model &&
          source.sku === saved.sku &&
          source.description === excerpt(saved.description) &&
          source.description === excerpt(catalog.get(source.productId)!.description)
        );
      })
    )
      continue;
    const signature = profile(current, mount);
    if (!signature) continue;
    for (const candidate of products) {
      if (
        candidate.id === current.id ||
        current.category !== candidate.category ||
        normalizePart(candidate.manufacturer) !== normalizePart(current.manufacturer) ||
        normalizePart(candidate.model) === normalizePart(current.model) ||
        normalizePart(candidate.sku) === normalizePart(current.sku) ||
        profile(candidate, mount) !== signature
      )
        continue;
      const replacement = catalogLine(line, candidate, rules);
      if (!replacement || replacement.taxable !== line.taxable || !quoteLineSchema.safeParse(replacement).success) continue;
      if (++attempts > 50) return proposals;
      const checks = recheck(ctx, replacement, mount ? mountChecks : lockChecks);
      if (!checks) continue;
      const changed = recalculate(content, replacement, rules);
      const proposal = quoteContentSchema.safeParse(changed);
      if (!proposal.success) continue;
      const proposed = proposal.data;
      const final = totals(proposed);
      if (!final) continue;
      const cautions = [
        mount
          ? 'Check screws, attached accessories, wall support, outlet position and clearance.'
          : 'Confirm trim, handing, strike, jamb clearance, finish and controls against the installation template.',
        'Confirm the scope, related plans, accessory list, labor and delivery date. No accessories will be added.',
      ];
      const fees = proposed.lines.filter(
        (l, i) => derived.has(l.ruleKey) && canonicalJson(l) !== canonicalJson(content.lines[i]),
      );
      if (fees.length) cautions.push('Recalculated charges include ' + fees.map((l) => l.name).join(', ') + '.');
      const data = {
        lineId: line.id,
        room: line.location,
        quantity: line.quantity,
        before: side(line, initial),
        after: side(replacement, final),
        reasons: group.map((f) => f.title + ' · ' + f.detail),
        checks,
        cautions,
      };
      // Source visibility changes local finding IDs. Keep them out of the
      // cross-user request key, while binding both exact equipment snapshots,
      // the technical conclusions, revision and full proposed content.
      const id = sha256(
        canonicalJson([ctx.tenantId, ctx.quoteId, ctx.quoteRevision, content, proposed, current, candidate, data]),
      );
      proposals.push({ preview: { id, findingIds: group.map((f) => f.id), ...data }, proposed });
      if (proposals.length >= 6) return proposals;
      break;
    }
  }
  return proposals;
}

export async function replacements(db: Db, ctx: EngineeringContext, input: QuoteContent): Promise<Proposal[]> {
  const failures = conflicts(ctx);
  if (!failures.length || ctx.origin === 'dtools') return [];
  const targets = new Set(failures.flatMap((g) => g[0].lineIds));
  const components = ctx.lines.filter((l) => targets.has(l.id) && l.productId);
  const ids = components.map((l) => l.productId!);
  const affected = new Set(failures.map((g) => g[0].lineIds.at(-1)));
  const swappable = components.filter((l) => affected.has(l.id)).map((l) => l.productId!);
  if (!swappable.length) return [];
  const products = await db.execute<ProductRow & Record<string, unknown>>(sql`
    with originals as (
      select id, manufacturer, category from proposals.products where tenant_id=${ctx.tenantId}
        and id in (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})
    )
    select p.* from proposals.products p
    left join core.products c on c.id=p.core_product_id
    where p.is_active and p.tenant_id=${ctx.tenantId} and (p.core_product_id is null or (c.is_active and not c.is_discontinued))
      and (p.id in (select id from originals) or (
        p.pricing_status='verified' and exists (
          select 1 from originals o where o.manufacturer=p.manufacturer and o.category=p.category
            and o.id in (${sql.join(
              swappable.map((id) => sql`${id}`),
              sql`, `,
            )})
        )
      ))
    order by (p.id in (select id from originals)) desc, p.price_cents, p.id limit 240`);
  const items = products.rows.map((r) =>
    mapProduct({ ...r, taxable: Number(r.taxable), cost_cents: Number(r.cost_cents), price_cents: Number(r.price_cents) }),
  );
  return compareCatalog(ctx, input, items, await getBusinessRules(db), failures);
}
