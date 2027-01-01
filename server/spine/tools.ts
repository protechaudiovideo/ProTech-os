// GrokBot tools for the job spine (SPN-011, SPN-023): read a job's summary and search the shared catalog.
import { z } from 'zod';
import './reconcile-materials';
import { findSpecs } from '../catalog-specs/pages';
import { readPage } from '../catalog-specs/normalize';
import { registerTool } from '../platform/mcp';
import { jobPackages, packageJobs } from './packages';
import { getJobSummary } from './summary';
import { and, desc, eq, sql } from 'drizzle-orm';
import { matchReviews, products } from '@shared/schema';
import { atLeast } from '@shared/modules';
import { JOB_LINK_MODULES, jobLinkReviewSource, type JobLinkModule } from '@shared/job-links';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { forbidden, notFound } from '../lib/http';
import { canEditCatalog, canEditRackFields, createProduct, editProduct, productInput, rackFieldsInput, searchCatalog, versionedProduct } from './catalog';
import { designOwnerFilter, dismissReview, reviewVersion } from './routes';
import { getJobLink } from './links';
import '../connect/mcp';

registerTool({
  name: 'crm_get_job_summary', module: 'crm', access: 'read',
  description: 'One CRM job with customer, site, stage, equipment lines, racks, time entries, packages, intakes confirmed for this job and site, proposals and designs. signDocuments counts non-draft Sign records explicitly linked to this job, including pending documents. It is null without Sign view and sign:read. fieldHistory contains retained completed lists excluded from equipment counts. counts.orders includes noncancelled orders linked through the primary materials list and excludes conflicting job IDs. History separates archived quotes and changes, unlinked material candidates and finance-only invoice review. An absent site requires confirmation. Counts do not prove a signature, payment or job readiness.',
  input: { jobId: z.string().uuid().describe('The CRM project id (crm_get_customer lists them)') },
  async handler({ jobId }, { db, principal }) {
    const s = await getJobSummary(db, jobId, undefined, principal);
    if (!s) throw new Error('Job not found.');
    return s;
  },
});

registerTool({
  name: 'crm_search_catalog', module: 'crm', access: 'read',
  description: 'Search the shared product catalog (from D-Tools) by supplier or product details. Returns supplier, productUrl and rack fields: rack units, depth, width, watts, weight, PoE budget/draw, network ports, outlets, heat. MSRP only, never dealer cost. Set rackOnly for rack-mountable products. Set artworkPendingOnly on its own to include all required illustrations still pending, including shelf equipment. manufacturerSpecs contains automatically collected fields, source, lookup status and optional portReview groups. Check counts, direction, conflicts and sources before wiring. power includes model-specific input conditions, source and needsReview. rackArtwork is derived from the Rack Builder registry.',
  input: { query: z.string().max(100).optional(), rackOnly: z.boolean().optional(), artworkPendingOnly: z.boolean().optional(), specStatus: z.enum(['pending','review','ready']).optional(), page: z.number().int().min(1).max(10000).optional() },
  async handler({ query, rackOnly, artworkPendingOnly, specStatus, page }, { db }) {
    return searchCatalog(db, { q: query, rackOnly, artworkPendingOnly, specStatus, page, pageSize: 25 });
  },
});

const productId = z.string().uuid();
const expectedVersion = z.string().regex(/^[0-9a-f]{64}$/);
const metadata = productInput.pick({ name: true, brand: true, model: true, partNumber: true, category: true, isActive: true, supplier: true, productUrl: true, shortDescription: true });
const manageCatalog = (p: Principal) => canEditCatalog(p) && (p.isAdmin || p.access.crm === 'manage' || hasScope(p, 'proposals', 'manage'));
const nonempty = (patch: object) => Object.keys(patch).length > 0;

registerTool({
  name: 'crm_catalog_product', module: 'crm', access: 'read', strictInput: true,
  description: 'Read an exact product including inactive items, nameOverride, supplier, productUrl, rack specifications, read-only manufacturerSpecs with optional portReview evidence and conflicts, rackArtwork and power evidence, MSRP and edit version. Excludes dealer costs, selling prices and labor.',
  input: { productId },
  async handler({ productId }, { db }) {
    const [row] = await db.select().from(products).where(eq(products.id, productId));
    if (!row) throw notFound();
    return versionedProduct(row);
  },
});

registerTool({
  name: 'crm_preview_product_specs', module: 'crm', access: 'read', strictInput: true,
  permitted: p => p.isAdmin,
  description: 'Admin preview of the manufacturer lookup without creating a product. portReview lists tentative port groups and conflicts, never approved assignments. Public brand and model identifiers only. May contact approved public manufacturer sites. Never send project details.',
  input: { brand: z.string().trim().min(1).max(60), model: z.string().trim().min(2).max(60) },
  async handler({ brand, model }) {
    try {
      const page = await findSpecs({brand,model,sku:'',url:''}, AbortSignal.timeout(18000));
      return page ? readPage(page) : {status:'review', reason:'No exact manufacturer specifications found.'};
    } catch {
      return {status:'review', reason:'The manufacturer site is temporarily unavailable.'};
    }
  },
});

registerTool({
  name: 'crm_create_catalog_product', module: 'crm', access: 'write', strictInput: true, permitted: manageCatalog,
  description: 'Create one local catalog item without prices or labor. Read manufacturerSpecs, power and rackArtwork in the result. A pending illustration needs manufacturer verification and a Rack Builder drawing. Reuse the same request UUID on retries. Requires Customers or Proposals manage.',
  input: { requestId: z.string().uuid(), product: metadata },
  async handler({ requestId, product }, { db, req }) {
    const { row, replayed } = await createProduct(db, req, product, requestId);
    return { ...versionedProduct(row), replayed };
  },
});

registerTool({
  name: 'crm_update_catalog_product', module: 'crm', access: 'write', strictInput: true, permitted: manageCatalog,
  description: 'Edit selected product details with the version from crm_catalog_product. For a name-only cleanup, set preserveSourceUpdates true beside changes to protect that name while retaining existing D-Tools sync settings. Supplier and HTTPS productUrl changes alone also preserve other D-Tools updates. Set isActive false to retire or true to restore a CRM product without deleting it. Status and other metadata edits stop D-Tools sync for this product. Use crm_update_catalog_rack for rack specs alone. Returns recalculated rackArtwork and power.',
  input: { productId, expectedVersion, preserveSourceUpdates: z.boolean().optional(), changes: metadata.partial().refine(nonempty, 'Provide product changes.') },
  async handler({ productId, expectedVersion, changes, preserveSourceUpdates }, { db, req }) {
    return versionedProduct(await editProduct(db, req, productId, { kind: 'metadata', body: changes, preserveSourceUpdates }, expectedVersion));
  },
});

registerTool({
  name: 'crm_update_catalog_rack', module: 'crm', access: 'write', strictInput: true,
  permitted: p => canEditRackFields(p) && (p.access.crm === 'manage' || hasScope(p, 'rackbuilder', 'manage')),
  description: 'Update selected rack specifications using the version from crm_catalog_product. Null clears a saved override. Model defaults still apply. Returns recalculated rackArtwork and power. Requires Customers or Rack Builder manage. Preserves D-Tools sync.',
  input: { productId, expectedVersion, changes: rackFieldsInput.refine(nonempty, 'Provide rack changes.') },
  async handler({ productId, expectedVersion, changes }, { db, req }) {
    return versionedProduct(await editProduct(db, req, productId, { kind: 'rack', body: changes }, expectedVersion));
  },
});

const readParcels = (p: Principal) => atLeast(p.access.protrack ?? 'none', 'view') && hasScope(p, 'protrack', 'view');
registerTool({
  name: 'crm_job_packages', module: 'crm', access: 'read', strictInput: true, permitted: readParcels,
  description: 'With Package Track read access, list incoming parcels linked by equipment or shipment for a CRM job. Separate PO-number candidates need review and cannot prove assignment, receipt or availability.',
  input: { jobId: z.string().uuid() },
  async handler({ jobId }, { db }) { return jobPackages(db, jobId); },
});
registerTool({
  name: 'crm_package_jobs', module: 'crm', access: 'read', strictInput: true, permitted: readParcels,
  description: 'With Package Track read access, find confirmed CRM jobs for one exact package ID, including split shipments. Excludes returns and name or number guesses.',
  input: { packageId: z.string().min(1).max(128) },
  async handler({ packageId }, { db }) { return { jobs: await packageJobs(db, packageId) }; },
});

const sourceModule = z.enum(JOB_LINK_MODULES);
const canReadSource = (p: Principal, module: JobLinkModule) => atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view');
const anySource = (p: Principal) => JOB_LINK_MODULES.some(m => canReadSource(p, m));
const manageReviews = (p: Principal) => p.access.crm === 'manage' && hasScope(p, 'crm', 'manage') && anySource(p);

registerTool({
  name: 'crm_job_link', module: 'crm', access: 'read', strictInput: true, permitted: anySource,
  description: 'Read the CRM job attached to an exact record. Requires read access to its module. Calculator designs are owner-only. For materials lists, admins can supply proposedJobId to check for conflicts and count other lists on that job. A null preflight conflict does not confirm identity or acceptance. historyOfId identifies a retained field list. Manual links require a signed-in session.',
  input: { module: sourceModule, recordId: z.string().trim().min(1).max(128),
    proposedJobId: z.string().uuid().optional().describe('Admin only, module projects. Read-only materials link check.') },
  async handler({ module, recordId, proposedJobId }, { db, principal }) {
    if (!canReadSource(principal, module)) throw forbidden();
    if (proposedJobId && !principal.isAdmin) throw forbidden();
    const owner = designOwnerFilter(module, recordId, principal.userId);
    if (owner && !(await db.execute(sql`select 1 where ${owner}`)).rows.length) throw notFound();
    return getJobLink(db, module, recordId, proposedJobId);
  },
});

registerTool({
  name: 'crm_link_reviews', module: 'crm', access: 'read', strictInput: true, permitted: manageReviews,
  description: 'Customers managers with CRM write scope can review candidate job IDs by source module, or check one review. Requires source read access. Calculator designs are owner-only. An empty review queue does not mean every list is linked. Check job_readiness for a possible materials list and crm_job_link for a known ID. Use the returned version only for the pending decision you reviewed.',
  input: { module: sourceModule, reviewId: z.string().uuid().optional(), status: z.enum(['pending', 'resolved', 'dismissed', 'all']).default('pending'),
    offset: z.number().int().min(0).max(100000).default(0), limit: z.number().int().min(1).max(100).default(25) },
  async handler({ module, reviewId, status, offset, limit }, { db, principal }) {
    if (!canReadSource(principal, module)) throw forbidden();
    const rows = await db.select().from(matchReviews).where(and(eq(matchReviews.source, jobLinkReviewSource(module)),
      reviewId ? eq(matchReviews.id, reviewId) : undefined, status === 'all' ? undefined : eq(matchReviews.status, status),
      designOwnerFilter(module, matchReviews.sourceRef, principal.userId)))
      .orderBy(desc(matchReviews.createdAt), matchReviews.id).limit(limit + 1).offset(offset);
    return { items: rows.slice(0, limit).map(r => {
      const ids = (r.details as { candidateIds?: unknown } | null)?.candidateIds;
      return { reviewId: r.id, module, recordId: r.sourceRef, label: r.label, status: r.status, outcome: r.outcome, reason: r.reason,
        candidateIds: Array.isArray(ids) ? ids.filter(id => z.string().uuid().safeParse(id).success) : [], version: reviewVersion(r) };
    }), nextOffset: rows.length > limit ? offset + limit : null };
  },
});

registerTool({
  name: 'crm_dismiss_link_review', module: 'crm', access: 'write', strictInput: true, permitted: manageReviews,
  description: 'Dismiss one pending item as not a job using the version from crm_link_reviews. This prevents future automatic matching. Choosing a job requires a signed-in session.',
  input: { module: sourceModule, reviewId: z.string().uuid(), expectedVersion },
  async handler({ module, reviewId, expectedVersion }, { db, principal, req }) {
    if (!canReadSource(principal, module)) throw forbidden();
    return dismissReview(db, req, reviewId, { module, expectedVersion });
  },
});
