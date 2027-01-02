// Fieldline's agent tools on the one ProTech OS MCP endpoint (plan §5). Each fieldline_<name> tool becomes
// proposals_<name>; read tools need proposals:read, write tools proposals:write, and the token's user needs
// Proposals view or edit. The tools themselves are Fieldline's, unchanged, with their own boundaries
// (no presenting, approving, sending, charging or price changes).
import { z, type ZodObject, type ZodRawShape } from 'zod';
import { billedTechnicians, changeOrderHourlyCents, changeOrderTechnicians } from '@shared/field-change';
import { draftRackLines, proposalRacks } from './os/rack-plans';
import { AppError } from './http/errors';
import { conflict, HttpError } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { AGENT_TOOLS, callAgentTool } from './services/agentTools';
import { proposalsContext } from './index';
import { ensureTenant, PROTECH_TENANT } from './services/tenants';
import type { Principal } from './context';
import { getAcceptedPaymentSchedule } from './os/accepted';
import { changeOrderProposalLinks, rulesFor, searchCustomers } from './os/actions';
import { getPublicationDetail, listPublications, type PublicationSummary } from './services/publications';
import { readHandoff } from './os/handoff';
import { storedSharingStatus } from './os/client-link';
import { deliveryStates } from './portal/delivery';

import { monitoringPlans, servicePlansForTotal, SERVICE_CATALOG } from '@shared/proposals/service-plans';
import { PLAN_TIER_KEYS } from '@shared/service';
import { toCsv } from '@shared/proposals/csv';
import { PRICING_STATUSES } from '@shared/proposals/constants';
import { canRead } from '../crm/hub';
import { hasScope } from '../access/middleware';
import { previewClientLinks } from './customers';
import { tx } from './db';
import { listLibrary, addLibraryProducts, MANUFACTURER_LIBRARY } from './services/library';
import { contentOf, getProduct, getQuote } from './services/repo';
import { calculateQuote } from '@shared/proposals/calc';
import { executeMutation } from './services/workspace';
import { requestIdSchema } from '@shared/proposals/commands';
import { crewPlanSchema, httpsUrlSchema, isSafeHttpsUrl, type QuoteContent } from '@shared/proposals/schemas';
import { summarizeCrew, wiringWork, wireStock } from '@shared/proposals/crew-plan';
import { needsRuleReprice, repriceRuleLines } from '@shared/proposals/pricing-rules';
import { getBusinessRules } from '../rules/store';
import { searchCatalog, findExisting, equipmentInfo, quoteLabor } from './services/catalog';
import { listImports, QUOTE_LABOR_HEADERS, quoteLaborCells, templateCsv } from './services/catalogImport';

export const toolName = (fieldlineName: string) => fieldlineName.replace(/^fieldline_/, 'proposals_');

for (const tool of AGENT_TOOLS) {
  registerTool({
    name: toolName(tool.name),
    module: 'proposals',
    access: tool.annotations.readOnlyHint ? 'read' : 'write',
    strictInput: ['fieldline_edit_proposal', 'fieldline_proposal', 'fieldline_workspace'].includes(tool.name),
    description: tool.description,
    input: (tool.input as unknown as ZodObject<ZodRawShape>).shape,
    async handler(args, { principal: p }) {
      const ctx = proposalsContext();
      const tenantId = await ensureTenant(ctx, { companyName: 'ProTech Audio & Video' });
      const principal: Principal = { userId: p.userId, tenantId, displayName: p.name, email: p.email, via: p.via === 'token' ? 'token' : 'session', scopes: ['agent'], tokenId: p.tokenName, canReadHistory: canRead(p, 'crm') };
      try {
        const result = await callAgentTool(ctx, principal, tool.name, args);
        // Only translate our static guidance. Client data and identifiers remain verbatim.
        if (tool.name === 'fieldline_workspace' && result && typeof result === 'object' && 'guidance' in result && typeof result.guidance === 'string') {
          return { ...result, guidance: result.guidance.replaceAll('fieldline_', 'proposals_').replaceAll('Fieldline', 'ProTech OS') };
        }
        return result;
      } catch (error) {
        if (error instanceof AppError && (error.code === 'quote_protected' ||
            (['fieldline_edit_proposal', 'fieldline_proposal'].includes(tool.name) && error.status >= 400 && error.status < 500)))
          throw new HttpError(error.status, error.message, error.code);
        throw error;
      }
    },
  });
}

// ProTech OS additions (plan 5.9): what GrokBot and the invoicing work read about ProTech OS proposals.
registerTool({
  name: 'proposals_payment_schedule',
  module: 'proposals',
  access: 'read',
  description: 'The accepted ProTech OS proposal of a job (CRM project id): one-time project total and payment milestones (acceptance, all prewire complete for new construction, first actual equipment installation and substantial completion at client handover, or the signed exceptions), each with label, percent, amount in cents, due text and dueEvent. Null when the job has no accepted ProTech OS proposal or the signed customer and job link need review. Never infer a payer from a job number. Recurring fees are separate. Check proposals_snapshot for explicit selections and service_contract_list for coverage. Read only.',
  input: { jobId: z.string().uuid().describe('The CRM project (job) id') },
  async handler({ jobId }, { db }) {
    return { schedule: await getAcceptedPaymentSchedule(db, jobId) };
  },
});

// Keep status queries observational. Do not bootstrap a tenant, reconcile signatures,
// provision a job, issue links, or return approver identities or free-form audit notes.
const read = { module: 'proposals', access: 'read', strictInput: true } as const;
const recordId = z.string().min(1).max(100).regex(/^[A-Za-z0-9_:.\-]+$/);
const source = () => ({ ctx: proposalsContext(), tenantId: PROTECH_TENANT });

function snapshot(row: PublicationSummary, currentFingerprint?: string | null) {
  return {
    publicationId: row.id, quoteId: row.quoteId, quoteNumber: row.quoteNumber, quoteVersion: row.quoteVersion,
    createdAt: row.createdAt, totalCents: row.totalCents, accepted: row.accepted,
    matchesCurrent: currentFingerprint ? row.fingerprint === currentFingerprint : null,
    events: row.events.map(e => ({ kind: e.kind, at: e.createdAt })),
  };
}

async function readProposal<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof AppError) throw new HttpError(error.status, error.message, error.code);
    throw new HttpError(500, 'Unable to read proposal records.');
  }
}

registerTool({
  ...read, name: 'proposals_service_offers',
  description: 'Preview standard residential services at a one-time project total in cents. Includes annual and monthly choices and separate monitoring. Preview only. Use recommendedServiceTier with proposals_edit_proposal on internal drafts to change the recommendation. Definitions and pricing are fixed. No authorization, acceptance or billing.',
  input: { totalCents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), override: z.enum(PLAN_TIER_KEYS).optional() },
  handler: async ({totalCents,override}) => ({
    catalog:SERVICE_CATALOG,
    support:servicePlansForTotal(totalCents,override).map(({tier,name,monthlyCents,annualCents,recommended})=>({tier,name,monthlyCents,annualCents,recommended})),
    monitoring:monitoringPlans().map(({tier,name,monthlyCents})=>({tier,name,monthlyCents})),
  }),
});

registerTool({
  ...read, name: 'proposals_labor_plan',
  description: 'Read internal elapsed crew hours for one quote, including devices, flat wiring, other tasks, priced ' +
    'additional work and unbilled calendar reserve. Supply a complete previewPlan to compare an Open proposal ' +
    'without saving. Do not add loading, procurement or normal closeout twice. Imported figures are line reconstructions. ' +
    'Only the proposal editor can commit added paid hours. No payroll, supplier costs, sends or changes.',
  input: { quoteId: recordId.describe('Proposal ID from proposals_workspace'), previewPlan: crewPlanSchema.optional() },
  handler: ({ quoteId, previewPlan }, { db }) => readProposal(async () => {
    const { ctx, tenantId } = source();
    const quote = await getQuote(ctx.db, tenantId, quoteId);
    if (!quote) throw new HttpError(404, 'Proposal not found.');
    const imported = quote.importedFrom === 'dtools';
    const content = contentOf(quote);
    const totals = calculateQuote(content);
    const amounts = (c: QuoteContent, t = calculateQuote(c)) => ({
      ...summarizeCrew(c, t), laborCents: t.laborCents, totalCents: t.totalCents,
      pmCents: c.lines.filter(l => l.ruleKey === 'pm' && t.lines[l.id].included).reduce((v, l) => v + t.lines[l.id].extendedCents, 0),
      mobilizationCents: c.lines.filter(l => l.ruleKey === 'mobilization' && t.lines[l.id].included).reduce((v, l) => v + t.lines[l.id].extendedCents, 0),
    });
    const saved = amounts(content, totals);
    let preview = null;
    if (previewPlan) {
      if (imported || quote.status !== 'open') throw conflict('Only an open native proposal can preview labor changes.');
      const draft = { ...content, crewPlan: previewPlan };
      const proposed = calculateQuote(draft);
      const next = needsRuleReprice(draft, totals, proposed)
        ? amounts(repriceRuleLines(draft, await getBusinessRules(db))) : amounts(draft, proposed);
      preview = { ...next, changeCents: next.totalCents - totals.totalCents };
    }
    return {
      quoteId, revision: quote.rev, status: quote.status, imported, rateCents: content.laborRateCents,
      plan: content.crewPlan ?? null, saved, preview,
      wiring: content.lines.filter(l => wireStock(l) || wiringWork(l)).map(l => ({
        id: l.id, included: totals.lines[l.id].included, kind: wiringWork(l) ? 'task' : 'stock',
        hours: totals.lines[l.id].laborHundredths / 100, quantity: l.quantity,
        basis: wiringWork(l) || l.laborBasis === 'total' ? 'total' : 'legacy',
      })),
    };
  }),
});

registerTool({
  ...read, name: 'proposals_pricing_check',
  description: 'Read rackPlans for draft rack sizing, expansion, included panels, net vent and shelf requirements by room. Check an Open proposal against current pricing rules, including unresolved pending equipment, crew labor, PM, mobilization, validity, discounts and payment terms. New change orders bill $125 per technician per hour, at most two billed ($250/hour). Supply actual technicians for a read-only hourly preview. Existing terms remain unchanged. For other statuses checked=false and blockingCount=null. This check does not authorize sharing or change pricing.',
  input: {
    quoteId: recordId.describe('Proposal id from proposals_workspace'),
    rackDraft: draftRackLines.optional().describe('Optional unsaved equipment for rack planning only. Saved pricing remains unchanged.'),
    technicians: changeOrderTechnicians.optional().describe('Actual technicians on the change, 1–20. Omit if unknown. Do not cap the input.'),
  },
  handler: ({ quoteId, technicians, rackDraft }, { db }) => readProposal(async () => {
    const r = await rulesFor(db, quoteId, source());
    const checked = r.quoteStatus === 'open';
    return {
      quoteId, quoteStatus: r.quoteStatus, checked, blockingCount: checked ? r.issues.filter(i => i.blocking).length : null,
      issues: r.issues, minimumExpiry: r.minimumExpiry, rackPlans: checked && rackDraft ? await proposalRacks(rackDraft) : r.rackPlans,
      newChangeOrder: {
        rateCents: r.changeOrderRateCents, laborUnit: r.changeOrderLaborUnit, technicianCap: r.changeOrderTechnicianCap,
        technicians: technicians ?? null, billedTechnicians: technicians == null ? null : billedTechnicians(technicians),
        hourlyCents: technicians == null ? null : changeOrderHourlyCents(technicians, r.changeOrderRateCents),
      },
    };
  }),
});

registerTool({
  ...read, name: 'proposals_history',
  description: 'Read currentError (including blocked previews for unresolved products), engineeringHold (a null hold is not proof of review), the estimate review state (required, pending, reviewed or null), stored snapshots and recorded acceptance events for one proposal id from proposals_workspace. When confirmExistingHome is true, a signed-in proposal manager must verify the existing home in Inbox or correct Payment schedule for a new build before presentation. Never answer for the manager. With CRM read permission, original identifies the archived quote amount and local metadata. An archived status alone does not establish a signature or delivery. Use proposals_snapshot for details. Does not import historical records.',
  input: { quoteId: recordId },
  handler: ({ quoteId }, { principal }) => readProposal(async () => {
    const { ctx, tenantId } = source();
    const result = await listPublications(ctx, tenantId, quoteId, canRead(principal, 'crm'));
    return {
      quoteId, quoteStatus: result.quoteStatus, currentError: result.currentError, estimateReview: result.estimateReview, engineeringHold: result.engineeringHold, original: result.original, revision: result.revision,
      ...(result.confirmExistingHome ? { confirmExistingHome: true } : {}),
      publications: result.publications.map(p => snapshot(p, result.current?.fingerprint)),
    };
  }),
});

registerTool({
  ...read, name: 'proposals_snapshot',
  description: 'Read a saved snapshot’s frozen client display settings, expiresOn, recorded acceptance method and dates, proposal status, totals, project fees when available (already included in equipment and allowance), separate service offers and project id. A service choice alone never authorizes billing. matchesCurrent=null means comparison unavailable. Does not record approval or sign.',
  input: { publicationId: recordId },
  handler: ({ publicationId }) => readProposal(async () => {
    const { ctx, tenantId } = source();
    const p = await getPublicationDetail(ctx, tenantId, publicationId);
    const { equipmentCents, allowanceCents, laborCents, taxCents, discountCents, adjustmentCents } = p.document.totals;
    return {
      ...snapshot(p, p.currentFingerprint), quoteStatus: p.quoteStatus, projectId: p.projectId,
      presentation: p.document.presentation, expiresOn: p.document.proposal.expiresOn,
      serviceOffers:(p.document.supportPlans??[]).map(plan=>({
        tier:plan.tier, catalog:plan.catalog, policy:plan.policy, annualCents:plan.annualCents, monthlyCents:plan.monthlyCents,
        explicitChoice:plan.clientChoice===true&&plan.selected, cadence:plan.clientChoice&&plan.selected?plan.cadence:null,
      })),
      includedItemCount: p.document.includedItemCount, projectFees: p.document.totals.projectFees, projectFeesCents: p.document.totals.projectFeesCents, equipmentCents, allowanceCents, laborCents, taxCents, discountCents, adjustmentCents,
    };
  }),
});

registerTool({
  ...read, name: 'proposals_sharing_status',
  description: 'Inspect sharing dates, signature requests and recorded delivery attempts by channel. Sharing is link availability. Sent means provider acceptance only. Empty delivery means no dispatch evidence. When heldForVerification is true, never retry. Only the signed-in owner may verify receipts, release or resend proposals, send sales follow-ups or record offline approval. No recipient, link or message is returned. Verify acceptance with proposals_history.',
  input: { quoteId: recordId },
  handler: ({ quoteId }, { db }) => readProposal(async () => {
    const { ctx, tenantId } = source();
    const row = await ctx.db.prepare('SELECT q.id FROM quotes q JOIN opportunities o ON o.id = q.opportunity_id WHERE q.tenant_id = ? AND q.id = ? AND o.deleted_at IS NULL').get(tenantId, quoteId);
    if (!row) throw new HttpError(404, 'Proposal not found.');
    const result = await storedSharingStatus(ctx, tenantId, quoteId);
    const delivery = (await deliveryStates(db, 'proposal', [quoteId])).get(quoteId);
    return { quoteId, delivery, shared: result.shared.map(({ publicationId, sharedAt, signature }) => ({ publicationId, sharedAt, signature })) };
  }),
});

registerTool({
  ...read, name: 'proposals_handoff',
  description: 'Inspect the existing handoff for a Proposals project id from proposals_workspace or proposals_snapshot. Returns CRM job id, materials project id, equipment count and milestone count. With Projects access, equipmentReview compares accepted equipment against current project materials and flags differences for review. A match is not purchase authorization. A missing or incomplete comparison cannot establish readiness. Use materialsProjectId with projects_get_technician_checklist to inspect draft work and release status with Projects access. Use coreProjectId with job_kickoff_get for the PM package and changed rooms. Null means no handoff found. A conflicting job or customer link requires staff reconciliation before continuing. Planning includes technician work release and task count with Projects access, rack status and IDs with Rack Builder access, and deposit readiness with Purchasing access. Does not create or bill anything.',
  input: { projectId: recordId },
  handler: ({ projectId }, { db, principal }) => readProposal(async () => {
    const { ctx, tenantId } = source();
    const h = await readHandoff(ctx, tenantId, projectId, { db, principal });
    return { projectId, handoff: h ? {
      coreProjectId: h.coreProjectId, materialsProjectId: h.materialsProjectId, equipmentLines: h.equipmentLines,
      ...('planning' in h ? { planning: h.planning } : {}),
      ...('equipmentReview' in h ? { equipmentReview: h.equipmentReview } : {}),
      milestoneCount: h.milestones.length, method: h.method, createdAt: h.createdAt,
    } : null };
  }),
});

registerTool({
  ...read, name: 'proposals_change_order_links',
  description: 'List existing change-order and quote IDs linked to a CRM job id, such as coreProjectId from proposals_handoff. Does not create a proposal or change order.',
  input: { jobId: z.string().uuid() },
  handler: ({ jobId }) => readProposal(async () => ({
    jobId, links: (await changeOrderProposalLinks(jobId, source())).map(({ changeOrderId, kind, refId }) => ({ changeOrderId, kind, refId })),
  })),
});

registerTool({
  ...read, name: 'proposals_customer_search',
  permitted: p => canRead(p, 'crm'),
  description: 'Find up to 20 active CRM customers for a proposal by name, email or phone. Returns names and IDs only. Requires Customers and Proposals view.',
  input: { query: z.string().trim().min(2).max(100) },
  handler: ({ query }, { db }) => readProposal(async () => ({
    customers: (await searchCustomers(db, query, true)).map(({ id, name }) => ({ id, name })),
  })),
});

registerTool({
  ...read, name: 'proposals_client_link_preview',
  permitted: p => p.access.proposals === 'manage' && hasScope(p, 'proposals', 'manage') && canRead(p, 'crm'),
  description: 'Preview unlinked proposal clients in ID order using the CRM matcher and existing reviews. Requires Proposals manage with write scope and CRM view. No customers, links, reviews or timeline entries are written.',
  input: { after: recordId.optional(), limit: z.int().min(1).max(20).default(10) },
  handler: ({ after, limit }, { db }) => readProposal(() => previewClientLinks(proposalsContext(), PROTECH_TENANT, db, limit, after)),
});

registerTool({
  ...read, name: 'proposals_catalog_library',
  description: 'Browse curated manufacturer products and their matching catalog IDs. Missing products can be added unpriced with proposals_catalog_library_add.',
  input: { query: z.string().trim().min(1).max(100).optional(), missingOnly: z.boolean().default(false) },
  handler: ({ query, missingOnly }) => readProposal(async () => {
    const entries = await listLibrary(proposalsContext().db, PROTECH_TENANT);
    return { entries: entries.filter(e => (!missingOnly || !e.inCatalog)
      && (!query || [e.name, e.manufacturer, e.model, e.sku, e.category].join(' ').toLowerCase().includes(query.toLowerCase())))
      .map(({ id, name, sku, model, manufacturer, category, inCatalog, productId }) => ({ id, name, sku, model, manufacturer, category, inCatalog, productId })) };
  }),
});

registerTool({
  ...read, access: 'write', name: 'proposals_catalog_library_add',
  description: 'Add selected curated library IDs as needs_price products and check power and rackArtwork. Existing products are skipped on retries. Never sets approved prices, changes quotes or adds sample pricing.',
  input: { ids: z.array(z.enum(MANUFACTURER_LIBRARY.map(e => e.id))).min(1).max(50) },
  async handler({ ids }) {
    const ctx = proposalsContext();
    const tenantId = await ensureTenant(ctx, { companyName: 'ProTech Audio & Video' });
    const result = await tx(ctx.db, () => addLibraryProducts(ctx.db, tenantId, ids, ctx.clock.now().toISOString()));
    return { added: result.added.map(p => ({ productId: p.id, sku: p.sku, pricingStatus: p.pricingStatus, ...equipmentInfo(p) })), skipped: result.skipped };
  },
});

registerTool({
  ...read, name: 'proposals_catalog_product',
  description: 'Inspect one catalog product by ID including manufacturerSpecs with evidence, fields, lookup status and optional portReview with unverified connector groups and conflicts, model power evidence, isActive (also returns retired items), unpriced items, supplier, sourceUrl, effective laborHours and laborHoursPerUnit for new quotes (zero per box of bulk cable) and storedLaborHours for catalog edits, deviceLabor installMinutes and programmingMinutes per unit when available, last update, internal image asset ID and separate rackArtwork status. Stored prices are informational. Use proposals_catalog for draft eligibility.',
  input: { productId: recordId },
  handler: ({ productId }) => readProposal(async () => {
    const p = await getProduct(proposalsContext().db, PROTECH_TENANT, productId);
    if (!p) throw new HttpError(404, 'Product not found.');
    const { id, name, manufacturer, model, sku, category, unit, taxable, laborHours, pricingStatus, priceCents, updatedAt } = p;
    const assetId = /^\/api\/assets\/([A-Za-z0-9_-]{1,100})$/.exec(p.imageUrl)?.[1] ?? null;
    const labor = quoteLabor(p);
    return { id, isActive: p.isActive, name, manufacturer, model, sku, supplier: p.supplier, sourceUrl: isSafeHttpsUrl(p.sourceUrl) ? p.sourceUrl : '', category, unit, taxable, storedLaborHours: laborHours, laborHours: labor.laborHoursPerUnit, ...labor, pricingStatus, priceCents, updatedAt, assetId, ...equipmentInfo(p) };
  }),
});

registerTool({
  ...read, access: 'write', name: 'proposals_set_catalog_source',
  description: 'Set a Proposals catalog supplier and optionally its HTTPS product page. An empty string clears a field. Use updatedAt from proposals_catalog_product, revision from proposals_workspace and a unique requestId for retries. For a client-supplied product keep the same supplier to edit its URL. Returns current rackArtwork and power evidence. Leaves ownership, prices, shared CRM inventory and quotes unchanged.',
  input: {
    productId: recordId, updatedAt: z.string().min(1).max(64), supplier: z.string().trim().max(180),
    sourceUrl: httpsUrlSchema.optional(), revision: z.int().min(0), requestId: requestIdSchema,
  },
  handler: ({ productId, revision, requestId, ...fields }, { principal: p }) => readProposal(async () => {
    const ctx = proposalsContext();
    const tenantId = await ensureTenant(ctx, { companyName: 'ProTech Audio & Video' });
    const principal: Principal = { userId: p.userId, tenantId, displayName: p.name, email: p.email, via: p.via === 'token' ? 'token' : 'session', scopes: ['agent'], tokenId: p.tokenName };
    const result = await executeMutation(ctx, principal, { revision, requestId, command: { type: 'product.source', id: productId, ...fields } });
    return { productId, revision: result.revision, replayed: result.replayed, rackArtwork: result.rackArtwork, power: result.power };
  }),
});

registerTool({
  ...read, access: 'write', name: 'proposals_set_catalog_active',
  description: 'Retire a Proposals product with isActive false or restore it with true. Returns current rackArtwork and power evidence. Keeps historical quotes, prices and CRM products unchanged. Use updatedAt from proposals_catalog_product, revision from proposals_workspace and a unique requestId.',
  input: {
    productId: recordId, updatedAt: z.string().min(1).max(64), isActive: z.boolean(), revision: z.int().min(0), requestId: requestIdSchema,
  },
  handler: ({ productId, revision, requestId, ...fields }, { principal: p }) => readProposal(async () => {
    const ctx = proposalsContext();
    const tenantId = await ensureTenant(ctx, { companyName: 'ProTech Audio & Video' });
    const principal: Principal = { userId: p.userId, tenantId, displayName: p.name, email: p.email, via: p.via === 'token' ? 'token' : 'session', scopes: ['agent'], tokenId: p.tokenName };
    const result = await executeMutation(ctx, principal, { revision, requestId, command: { type: 'product.active', id: productId, ...fields } });
    return { productId, revision: result.revision, replayed: result.replayed, rackArtwork: result.rackArtwork, power: result.power };
  }),
});

registerTool({
  ...read, name: 'proposals_catalog_export',
  description: 'Export a CSV page of catalog identities, pricing status, update dates and new quote hours with installation and programming minutes per unit when available. Excludes costs, descriptions and URLs. Pass nextOffset as offset to continue.',
  input: {
    query: z.string().trim().min(1).max(200).optional(), pricingStatus: z.enum(PRICING_STATUSES).optional(),
    offset: z.int().min(0).max(1_000_000).default(0), limit: z.int().min(1).max(50).default(25),
  },
  handler: ({ query, pricingStatus, offset, limit }) => readProposal(async () => {
    const { total, products } = await searchCatalog(proposalsContext().db, PROTECH_TENANT, { q: query, pricingStatus, offset, limit });
    const csv = toCsv([['Product ID', 'Manufacturer', 'Model', 'SKU', 'Name', 'Category', 'Pricing status', 'Updated', ...QUOTE_LABOR_HEADERS],
      ...products.map(p => [p.id, p.manufacturer, p.model, p.sku, p.name, p.category, p.pricingStatus, p.updatedAt, ...quoteLaborCells(p)])]);
    const end = offset + products.length;
    return { total, count: products.length, csv, nextOffset: products.length && end < total ? end : null };
  }),
});

registerTool({
  ...read, name: 'proposals_catalog_imports',
  description: 'Read recent catalog import counts, timestamps and status plus a blank CSV template. No filenames, source files or imported rows.',
  input: { limit: z.int().min(1).max(50).default(10) },
  handler: ({ limit }) => readProposal(async () => ({
    templateCsv: templateCsv(),
    imports: (await listImports(proposalsContext(), PROTECH_TENANT, limit))
      .map(({ id, status, added, updated, batches, rowCount, createdAt, updatedAt }) => ({ id, status, added, updated, batches, rowCount, createdAt, updatedAt })),
  })),
});

registerTool({
  ...read, name: 'proposals_catalog_import_preview',
  description: 'Match up to 25 proposed SKU/manufacturer rows against the current catalog. Returns one-based row numbers, matched IDs and preliminary power evidence and rackArtwork for supplied identities. Supply name, model and category for new items. Recheck the saved catalog record after import. Does not validate prices, simulate within-batch changes or import anything.',
  input: { rows: z.array(z.strictObject({ sku: z.string().trim().min(1).max(120), manufacturer: z.string().trim().min(1).max(180).optional(),
    name: z.string().trim().max(180).optional(), model: z.string().trim().max(120).optional(), category: z.string().trim().max(120).optional() })).min(1).max(25) },
  handler: ({ rows }) => readProposal(async () => {
    const results = [];
    for (const [index, input] of rows.entries()) {
      const match = await findExisting(proposalsContext().db, PROTECH_TENANT, input);
      results.push({ row: index + 1, status: !match ? 'new' : match === 'ambiguous' ? 'ambiguous' : 'existing',
        productId: match && match !== 'ambiguous' ? match.id : null,
        ...(match === 'ambiguous' ? { rackArtwork: null, power: null } : equipmentInfo(match ? { ...match, sourceUrl: match.source_url } : input)) });
    }
    return { results };
  }),
});

registerTool({
  ...read, name: 'proposals_assets',
  description: 'List private proposal image metadata or inspect an asset by ID. The relative path requires authenticated Proposals access. No image bytes, filenames, storage keys or public links.',
  input: { assetId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).optional(), offset: z.int().min(0).max(1_000_000).default(0), limit: z.int().min(1).max(50).default(20) },
  handler: ({ assetId, offset, limit }) => readProposal(async () => {
    const rows = await proposalsContext().db.prepare(
      'SELECT id, content_type, size_bytes, created_at FROM assets WHERE tenant_id = ?' + (assetId ? ' AND id = ?' : '') +
      ' ORDER BY created_at DESC, id LIMIT ? OFFSET ?',
    ).all<{ id: string; content_type: string; size_bytes: number; created_at: string }>(
      PROTECH_TENANT, ...(assetId ? [assetId] : []), limit + 1, assetId ? 0 : offset,
    );
    if (assetId && !rows.length) throw new HttpError(404, 'Image not found.');
    return { assets: rows.slice(0, limit).map(a => ({ assetId: a.id, contentType: a.content_type, sizeBytes: a.size_bytes,
      createdAt: a.created_at, authenticatedPath: '/api/proposals/assets/' + encodeURIComponent(a.id) })),
      nextOffset: rows.length > limit ? offset + limit : null };
  }),
});
import './discard-test';
import './delete-opportunity';
