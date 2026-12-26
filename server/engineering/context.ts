// A projection of the saved design. No customer-facing document, pricing, supplier notes,
// raw recording URLs, credentials or unconfirmed job matches are included.
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import type { EngineeringContext, EngineeringLine, EngineeringSource } from '@shared/engineering';
import { catalogManualIndex } from '@shared/projects/catalog-manuals';
import { isLineIncluded } from '@shared/proposals/calc';
import { catalogBrand, normalizePart } from '@shared/proposals/catalogIdentity';
import { isClientSupplied } from '@shared/proposals/catalogPricing';
import { QUOTE_DEFAULTS } from '@shared/proposals/constants';
import { isSafeHttpsUrl, type QuoteContent } from '@shared/proposals/schemas';
import { projects as jobs } from '@shared/schema/core';
import { productManuals, projects as materials } from '@shared/schema/projects';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { conflict, forbidden, notFound } from '../lib/http';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { addConversations, addJobSources, excerpt } from './sources';

type SavedProposal = {
  opportunityId: string; version: number; revision: number; content: string; source: string; transcriptId: string | null;
  parentId: string | null; acceptedChange: number; verified: boolean;
  customerId: string | null; notes: string; opportunityJob: string | null; projectJob: string | null; handedOffJob: string | null;
};

type CatalogRecord = {
  id: string; manufacturer: string; model: string; sku: string; category: string; supplier: string;
  priceCents: number; costCents: number; pricingStatus: 'verified' | 'needs_price' | 'sample'; retired: boolean;
};

async function equipment(db: Db, content: QuoteContent, ctx: EngineeringContext, manuals: boolean) {
  const lines = content.lines.filter(l => l.kind === 'equipment');
  const ids = [...new Set(lines.flatMap(l => l.productId ? [l.productId] : []))];
  const catalog = new Map<string, CatalogRecord>();
  if (ids.length) {
    const result = await db.execute<CatalogRecord>(sql`
      select p.id, p.manufacturer, p.model, p.sku, p.category, p.supplier,
        p.price_cents::float8 as "priceCents", p.cost_cents::float8 as "costCents", p.pricing_status as "pricingStatus",
        (p.core_product_id is not null and (c.is_active is not true or c.is_discontinued)) as retired
      from proposals.products p left join core.products c on c.id=p.core_product_id
      where p.tenant_id=${ctx.tenantId} and p.id in (${sql.join(ids.map(id => sql`${id}`), sql`,`)})`);
    for (const product of result.rows) catalog.set(product.id, product);
  }

  const aligned = new Map<string, CatalogRecord>();
  ctx.lines = lines.map((line): EngineeringLine => {
    let product = line.productId ? catalog.get(line.productId) : undefined;
    // A line is editable. Never let an arbitrary model typed on a line masquerade
    // as a catalog code in either web searches or the reusable equipment index.
    const conflicts = (a: string, b: string) => !!a && normalizePart(a) !== normalizePart(b);
    if (line.productId && (!product || conflicts(catalogBrand(line.manufacturer), catalogBrand(product.manufacturer)) ||
      conflicts(line.sku, product.sku) || conflicts(line.model, product.model || product.sku))) {
      ctx.warnings.push(`Check the exact catalog match for ${line.name}. The saved identity is missing or has changed.`);
      product = undefined;
    }
    if (product?.retired) ctx.warnings.push(`${line.name} is inactive or discontinued. Confirm the proposed model.`);
    if (product) aligned.set(product.id, product);
    return {
      id: line.id, productId: product?.id ?? null, name: line.name,
      manufacturer: product?.manufacturer || line.manufacturer || '', model: product?.model || line.model || '',
      sku: product?.sku || line.sku || '', category: line.category || product?.category || '',
      quantity: line.quantity, location: line.location, system: line.system, description: excerpt(line.description),
      optional: line.optional, optionGroup: line.optionGroup, selected: isLineIncluded(line),
      clientSupplied: line.clientSupplied === true || (!!product && isClientSupplied(product)), manualIds: [],
    };
  });
  if (!manuals || !aligned.size) return;
  const library = await db.select({
    id: productManuals.id, name: productManuals.name, matchName: productManuals.matchName,
    fileUrl: productManuals.fileUrl, fileName: productManuals.fileName,
  }).from(productManuals).where(sql`not exists (select 1 from projects.feature_settings
    where id in ('manuals', 'manual_matching') and not enabled)`).orderBy(asc(productManuals.id));
  const index = catalogManualIndex([...aligned.values()], library);
  const matched = new Set([...index.values()].flat());
  if (!matched.size) return;
  const { manualFileStatuses } = await import('../projects/manual-files');
  const statuses = await manualFileStatuses([...matched]);
  const usable = new Set<string>();
  for (const manual of matched) {
    const url = manual.fileUrl;
    const external = statuses.get(manual.id) === 'link';
    if (statuses.get(manual.id) === 'missing' || (external && !isSafeHttpsUrl(url))) {
      ctx.warnings.push(`The manual “${manual.name}” is unavailable.`);
      continue;
    }
    usable.add(manual.id);
    ctx.sources.push({ kind: 'manual', id: 'manual:' + manual.id, title: manual.name,
      text: 'Catalog match only. Check the relevant pages before relying on this guide.', leadOnly: true,
      url: external ? url : '/api/projects/manuals/' + encodeURIComponent(manual.id) + '/file' });
  }
  for (const line of ctx.lines) {
    if (line.productId) line.manualIds = (index.get(line.productId) ?? []).map(m => m.id).filter(id => usable.has(id));
  }
}

export async function loadContext(db: Db, quoteId: string, principal: Principal): Promise<EngineeringContext> {
  if (principal.via !== 'session' || !atLeast(principal.access.proposals ?? 'none', 'edit')) throw forbidden();
  const view = (module: string) => atLeast(principal.access[module] ?? 'none', 'view');
  const { rows } = await db.execute<SavedProposal>(sql`
    select q.opportunity_id as "opportunityId", q.version::int as version, q.rev::float8 as revision,
      case when q.status='accepted' and p.change_order_revision>0 then core.engineering_quote_content(q.id)::text
        else q.content end as content, q.source,
      case when q.status='accepted' then coalesce(p.change_order_revision,0)::int else 0 end as "acceptedChange",
      (h.core_project_id=p.core_project_id and p.contract_quote::jsonb=core.engineering_quote_content(q.id)) verified,
      q.source_transcript_id as "transcriptId", q.parent_quote_id as "parentId", c.customer_id as "customerId", o.notes,
      o.core_project_id as "opportunityJob", p.core_project_id as "projectJob", h.core_project_id as "handedOffJob"
    from proposals.quotes q
    join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id and o.deleted_at is null
    join proposals.clients c on c.id=o.client_id and c.tenant_id=q.tenant_id
    left join proposals.projects p on p.quote_id=q.id and p.tenant_id=q.tenant_id and p.opportunity_id=o.id and p.client_id=c.id
    left join proposals.job_handoffs h on h.quote_id=q.id and h.project_id=p.id and h.tenant_id=q.tenant_id
    where q.id=${quoteId} and q.tenant_id=${PROTECH_TENANT}`);
  const q = rows[0];
  if (!q) throw notFound('Proposal not found.');
  if (q.acceptedChange && !q.verified) throw conflict('Verify the approved project changes before checking this design.');
  const content = JSON.parse(q.content) as QuoteContent;
  const ctx: EngineeringContext = {
    quoteId, tenantId: PROTECH_TENANT, opportunityId: q.opportunityId, jobId: null, title: content.title,
    ...(q.acceptedChange > 0 && { acceptedChange: q.acceptedChange }),
    version: q.version, quoteRevision: q.revision, origin: q.source === 'dtools' ? 'dtools' : 'protech',
    lines: [], materialsListIds: [], sources: [], warnings: [],
  };
  const sections: [EngineeringSource['kind'], string, string, string][] = [
    ['scope', 'scope', 'Scope of work', content.scope === QUOTE_DEFAULTS.scope ? '' : content.scope],
    ['scope', 'summary', 'Proposal summary', content.summary],
    ['scope', 'assumptions', 'Assumptions to check', content.assumptions],
    ['scope', 'exclusions', 'Excluded from scope', content.exclusions],
    ['opportunity', q.opportunityId, 'Opportunity notes', q.notes],
  ];
  for (const [kind, key, title, value] of sections) {
    const text = excerpt(value);
    if (text) ctx.sources.push({ kind, id: kind + ':' + key, title, text, leadOnly: key === 'assumptions' || key === 'exclusions',
      url: kind === 'scope' ? '/proposals/quotes/' + encodeURIComponent(quoteId) : '/proposals/opportunities' });
  }

  const links = [...new Set(rows.flatMap(r => [r.opportunityJob, r.projectJob, r.handedOffJob]).filter((id): id is string => !!id))];
  if (view('crm') && links.length) {
    const [job] = links.length === 1 ? await db.select({ id: jobs.id, customer: jobs.customerId }).from(jobs).where(eq(jobs.id, links[0]!)) : [];
    if (job && job.customer === q.customerId && q.customerId) ctx.jobId = job.id;
    else ctx.warnings.push('Check the CRM job and client links. Job sources were withheld because the mapping is unclear.');
  }
  await equipment(db, content, ctx, view('projects'));
  await addConversations(db, ctx, q.parentId, q.transcriptId, q.customerId, view('crm') && (!links.length || !!ctx.jobId));
  if (ctx.jobId && q.customerId) {
    if (view('projects')) {
      const lists = await db.select({ id: materials.id }).from(materials).where(and(eq(materials.coreProjectId, ctx.jobId),
        ne(materials.status, 'Archived'))).orderBy(asc(materials.id));
      ctx.materialsListIds = lists.map(r => r.id);
    }
    await addJobSources(db, ctx, ctx.jobId, q.customerId, view);
  }
  return ctx;
}
