// ProTech OS actions on proposals (plan 5.9): the CRM customer as the client, the pricing rules, a draft job
// for "Design racks", and change-order proposals from the job's lifecycle change orders.
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { billedTechnicians, changeOrderHourlyCents, changeOrderTechnicians } from '@shared/field-change';
import { calculateQuote } from '@shared/proposals/calc';
import { todayIn, compareDateOnly } from '@shared/proposals/dates';
import { termsForConstruction, applyPricingRules, checkPricingRules, CREW_LABELS, minimumExpiry, NEW_PROPOSAL_CREW, type RuleIssue } from '@shared/proposals/pricing-rules';
import { clientInputSchema, quoteContentPatchSchema, type QuoteContentPatch, type QuoteLine, type Adjustment } from '@shared/proposals/schemas';
import { LIMITS, type CrewKey, type PaymentTermsKey } from '@shared/proposals/constants';
import { changeOrderItems, changeOrders, contacts, customers, products, properties, type ClientDocument } from '@shared/schema';
import type { Principal as CorePrincipal } from '../../access/permissions';
import type { Db } from '../../db';
import { badRequest, conflict, notFound } from '../../lib/http';
import { proposalRacks } from './rack-plans';
import { getBusinessRules } from '../../rules/store';
import { addTimeline } from '../../crm/timeline';
import { changeOrderRateCents, currentChangeSite } from '../../lifecycle/change-orders';
import type { AppContext, Principal } from '../context';
import { linkClientsToCustomers } from '../customers';
import { newId } from '../ids';
import { contentOf, getOpportunity, getProduct, getQuote, getTenant } from '../services/repo';
import { runMutation } from '../services/env';
import { saveChangeOrder } from '../services/projects';
import { executeMutation } from '../services/workspace';
import { IMPORTED_READ_ONLY } from '../services/quotes';
import { fieldlinePrincipal, os } from './context';
import { proposalProductForCore } from './dtools-revise';

type Row = Record<string, unknown>;

async function revision(ctx: AppContext, tenantId: string): Promise<number> {
  return Number((await getTenant(ctx.db, tenantId)).revision);
}

async function run(ctx: AppContext, principal: Principal, command: Record<string, unknown>): Promise<string | null> {
  const out = await executeMutation(ctx, principal, { command, revision: await revision(ctx, principal.tenantId) });
  return out.selectedId;
}

// ---------------------------------------------------------------------------------------------------------------
// The CRM customer is the client (no duplicates: one Proposals client per customer)
// ---------------------------------------------------------------------------------------------------------------

/** CRM customers to pick from when starting a proposal (only what the picker needs). */
export async function searchCustomers(db: Db, q: string, activeOnly = false) {
  const term = `%${q.trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const rows = (await db.execute(sql`select c.id, c.display_name, c.email, c.phone, c.mobile,
      (select concat_ws(', ', p.address1, p.city) from core.properties p where p.customer_id = c.id order by p.is_billing asc, p.created_at asc limit 1) as address
    from core.customers c where c.merged_into_id is null and (${!activeOnly} or c.removed_at is null) and (${q.trim() === ''} or c.display_name ilike ${term} or c.email ilike ${term} or c.phone ilike ${term})
    order by c.display_name asc limit 20`)).rows as Row[];
  return rows.map((r) => ({ id: String(r.id), name: String(r.display_name), email: (r.email as string | null) ?? null, phone: ((r.mobile ?? r.phone) as string | null) ?? null, address: (r.address as string | null) || null }));
}

/** The Proposals client for a CRM customer: the linked one, else a new one copied from the customer and linked. */
export async function clientForCustomer(db: Db, p: CorePrincipal, customerId: string, propertyId?: string | null): Promise<string> {
  const { ctx, tenantId } = await os();
  const existing = await ctx.db.prepare('SELECT id FROM clients WHERE tenant_id = ? AND customer_id = ? ORDER BY created_at ASC LIMIT 1').get(tenantId, customerId) as Row | undefined;
  if (existing) return String(existing.id);
  const [c] = await db.select().from(customers).where(eq(customers.id, customerId));
  if (!c) throw notFound('Customer not found.');
  const [contact] = await db.select().from(contacts).where(eq(contacts.customerId, customerId)).orderBy(asc(contacts.createdAt)).limit(1);
  // A lead's site is explicit. Null means unknown, so never guess from another property.
  const [addr] = propertyId === null ? [] : await db.select().from(properties).where(and(
    eq(properties.customerId, customerId), propertyId ? eq(properties.id, propertyId) : undefined,
  )).orderBy(asc(properties.isBilling), asc(properties.createdAt)).limit(1);
  const address = addr ? [addr.address1, addr.address2, [addr.city, [addr.state, addr.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ') : '';
  const full = { name: c.displayName.slice(0, 120), contact: (contact?.name ?? '').slice(0, 120), email: c.email ?? '', phone: c.mobile ?? c.phone ?? '', address: address.slice(0, 500) };
  // A customer's email or phone that Fieldline's stricter rules refuse is left off the client copy (the CRM keeps it).
  const client = clientInputSchema.safeParse(full).success ? full : { ...full, email: clientInputSchema.safeParse({ ...full, phone: '' }).success ? full.email : '', phone: '' };
  const id = await run(ctx, fieldlinePrincipal(p, tenantId), { type: 'client.save', client });
  if (!id) throw new Error('Client was not created');
  await ctx.db.prepare('UPDATE clients SET customer_id = ? WHERE tenant_id = ? AND id = ?').run(customerId, tenantId, id);
  return id;
}

/** "New proposal" for a CRM customer: client (linked, not duplicated), opportunity and an Open proposal. */
export async function newProposalForCustomer(db: Db, p: CorePrincipal, input: {
  customerId: string; name: string; crew?: CrewKey; constructionType?: import('@shared/proposals/constants').ConstructionType;
  paymentTermsKey?: 'standard' | 'newConstruction';
}) {
  const paymentTermsKey = input.constructionType ? termsForConstruction(input.constructionType) : input.paymentTermsKey ?? 'standard';
  if (input.paymentTermsKey && paymentTermsKey !== input.paymentTermsKey)
    throw conflict('Choose a payment schedule that matches the construction type.', 'terms_conflict');
  const { ctx, tenantId } = await os();
  const principal = fieldlinePrincipal(p, tenantId);
  const clientId = await clientForCustomer(db, p, input.customerId);
  const opportunityId = await run(ctx, principal, { type: 'opportunity.create', clientId, name: input.name, stage: 'discovery' });
  const quoteId = await run(ctx, principal, { type: 'quote.create', opportunityId });
  if (!quoteId || !opportunityId) throw new Error('Proposal was not created');
  const applied = await applyRules(db, p, quoteId, { crew: input.crew ?? NEW_PROPOSAL_CREW, paymentTermsKey });
  return { clientId, opportunityId, quoteId, changes: applied.changes };
}

/** Links every Proposals client to its CRM customer with the CRM's matcher (several matches go to Review). */
export async function linkAllClients(db: Db) {
  const { ctx, tenantId } = await os();
  await linkClientsToCustomers(ctx, tenantId, db);
  const r = await ctx.db.prepare('SELECT COUNT(*) AS total, COUNT(customer_id) AS linked FROM clients WHERE tenant_id = ?').get(tenantId) as Row;
  return { total: Number(r.total), linked: Number(r.linked), waiting: Number(r.total) - Number(r.linked) };
}

// ---------------------------------------------------------------------------------------------------------------
// Pricing rules
// ---------------------------------------------------------------------------------------------------------------

/** What the editor needs to show the rules: crews with rates, payment terms, plans, and the check for a proposal. */
export async function rulesFor(db: Db, quoteId?: string, source?: { ctx: AppContext; tenantId: string }) {
  const rules = await getBusinessRules(db);
  const base = {
    crews: (['standard', 'with_alman'] as const).map((k) => ({ key: k, label: CREW_LABELS[k], rateCents: k === 'standard' ? rules.laborRates.standardCents : rules.laborRates.withAlmanCents })),
    paymentTerms: (['standard', 'newConstruction'] as const).map((k) => ({ key: k, name: rules.paymentTerms[k].name, milestones: rules.paymentTerms[k].milestones })),
    proposalPricing: rules.proposalPricing,
    changeOrderRateCents: rules.laborRates.changeOrderTechnicianCents,
    changeOrderTechnicianCap: rules.laborRates.changeOrderTechnicianCap,
    changeOrderLaborUnit: 'capped_technician_hour' as const,
    /** The sections the editor's live check needs (Proposals users see money sections anyway). */
    rules: { laborRates: rules.laborRates, paymentTerms: rules.paymentTerms, proposalPricing: rules.proposalPricing },
  };
  if (!quoteId) return { ...base, quoteStatus: null, rackPlans: [], issues: [] as RuleIssue[], minimumExpiry: null };
  const { ctx, tenantId } = source ?? await os();
  const quote = await getQuote(ctx.db, tenantId, quoteId);
  if (!quote) throw notFound('Proposal not found.');
  const today = todayIn(ctx.config.timeZone, ctx.clock.now());
  const content = contentOf(quote);
  const issues = quote.status === 'open' ? checkPricingRules(content, rules, { today, expiresOn: quote.expiresOn, totals: calculateQuote(content) }) : [];
  return { ...base, quoteStatus: quote.status, rackPlans: quote.status === 'open' ? await proposalRacks(content.lines) : [], issues, minimumExpiry: minimumExpiry(rules, today) };
}

/** Applies the pricing rules to an Open proposal and saves it (through Fieldline's own save, so every check holds). */
export async function applyRules(db: Db, p: CorePrincipal, quoteId: string, opts: { crew?: CrewKey; paymentTermsKey?: PaymentTermsKey; revision?: number }) {
  const { ctx, tenantId } = await os();
  const quote = await getQuote(ctx.db, tenantId, quoteId);
  if (!quote) throw notFound('Proposal not found.');
  if (quote.status !== 'open') throw conflict('Only an Open proposal can change. Reopen it or make a new version first.', 'quote_locked');
  const rules = await getBusinessRules(db);
  const { content, changes } = applyPricingRules(contentOf(quote), rules, { crew: opts.crew, paymentTermsKey: opts.paymentTermsKey, newId: (prefix) => newId(prefix, 8) });
  const today = todayIn(ctx.config.timeZone, ctx.clock.now());
  const minExpiry = minimumExpiry(rules, today);
  const patch: QuoteContentPatch & { expiresOn?: string } = {
    lines: content.lines, discountBps: content.discountBps, adjustments: content.adjustments, laborRateCents: content.laborRateCents,
    laborRateName: content.laborRateName, paymentSchedule: content.paymentSchedule, supportPlans: content.supportPlans, crew: content.crew, paymentTermsKey: content.paymentTermsKey,
  };
  if (!quote.expiresOn || compareDateOnly(quote.expiresOn, minExpiry) < 0) {
    patch.expiresOn = minExpiry;
    changes.push(`Valid through ${minExpiry} (at least ${rules.proposalPricing.minValidityDays} days).`);
  }
  const principal = fieldlinePrincipal(p, tenantId);
  const out = await executeMutation(ctx, principal, { command: { type: 'quote.save', quoteId, patch }, revision: opts.revision ?? (await revision(ctx, tenantId)) });
  const saved = await getQuote(ctx.db, tenantId, quoteId);
  return { changes, revision: out.revision, issues: saved ? checkPricingRules(contentOf(saved), rules, { today, expiresOn: saved.expiresOn }) : [] };
}

// ---------------------------------------------------------------------------------------------------------------
// The job before acceptance ("Design racks")
// ---------------------------------------------------------------------------------------------------------------

/** The proposal's CRM job, made as a draft job (stage Proposal) when there is none yet. */
export async function ensureJobForQuote(db: Db, p: CorePrincipal, quoteId: string): Promise<{ coreProjectId: string; created: boolean }> {
  const { ctx, tenantId } = await os();
  const quote = await getQuote(ctx.db, tenantId, quoteId);
  if (!quote) throw notFound('Proposal not found.');
  // Imported D-Tools history never makes a job (D-43); its job, when there is one, is linked by the move-out.
  if (quote.importedFrom === 'dtools') throw conflict(IMPORTED_READ_ONLY, 'quote_imported');
  const opp = await getOpportunity(ctx.db, tenantId, quote.opportunityId);
  if (!opp) throw notFound('Opportunity not found.');
  const ref = await ctx.db
    .prepare(`SELECT o.core_project_id AS opp_job, (SELECT core_project_id FROM projects WHERE tenant_id = o.tenant_id AND opportunity_id = o.id LIMIT 1) AS project_job, c.customer_id
                FROM opportunities o JOIN clients c ON c.id = o.client_id WHERE o.tenant_id = ? AND o.id = ?`)
    .get(tenantId, opp.id) as Row;
  const known = (ref.opp_job as string | null) ?? (ref.project_job as string | null);
  if (known) {
    const [current] = (await db.execute(sql`select customer_id from core.projects where id=${known}`)).rows;
    if (!ref.customer_id || current?.customer_id !== ref.customer_id ||
        (ref.opp_job && ref.project_job && ref.opp_job !== ref.project_job))
      throw conflict('Review the proposal customer and linked job before continuing.', 'billing_customer_review');
    if (!ref.opp_job) await ctx.db.prepare('UPDATE opportunities SET core_project_id = ? WHERE tenant_id = ? AND id = ?').run(known, tenantId, opp.id);
    return { coreProjectId: known, created: false };
  }
  await linkClientsToCustomers(ctx, tenantId, db).catch(() => undefined);
  const customer = await ctx.db.prepare('SELECT customer_id FROM clients WHERE tenant_id = ? AND id = ?').get(tenantId, opp.clientId) as Row | undefined;
  const customerId = (customer?.customer_id as string | null) ?? null;
  if (!customerId) throw conflict('This client is not linked to a CRM customer yet (it is waiting in Customers → Review). Link it first.', 'no_customer');
  const [job] = (await db.execute(sql`insert into core.projects (customer_id, name, status, created_by_id) values (${customerId}, ${opp.name}, 'active', ${p.via === 'session' ? p.userId : null}) returning id`)).rows as Row[];
  const jobId = String(job!.id);
  await ctx.db.prepare('UPDATE opportunities SET core_project_id = ? WHERE tenant_id = ? AND id = ? AND core_project_id IS NULL').run(jobId, tenantId, opp.id);
  await addTimeline(db, { customerId, kind: 'project', module: 'proposals', sourceRef: `draft-job:${opp.id}`, projectId: jobId, title: `Job started for proposal ${quote.number}: ${opp.name}`, body: 'Made in ProTech OS for the rack design; it stays at the Proposal stage until the client accepts.', actorUserId: p.via === 'session' ? p.userId : null });
  return { coreProjectId: jobId, created: true };
}

// ---------------------------------------------------------------------------------------------------------------
// Change orders as small proposals on the same job
// ---------------------------------------------------------------------------------------------------------------

/**
 * Turns a job's approved lifecycle change order into a
 * change-order proposal on the same job: on the job's ProTech OS project (Fieldline change order, priced against
 * the contract) when the job came from a ProTech OS proposal, else a small proposal of its own for the job. Lines
 * keep their approved rate and billing unit, including older per-technician orders.
 */
export async function changeOrderProposal(db: Db, p: CorePrincipal, lifecycleChangeOrderId: string, signed?: ClientDocument) {
  const { ctx, tenantId } = await os();
  const done = await ctx.db.prepare('SELECT * FROM change_order_links WHERE lifecycle_change_order_id = ?').get(lifecycleChangeOrderId) as Row | undefined;
  if (done) return { kind: String(done.kind) as 'change_order' | 'quote', refId: String(done.ref_id), url: await proposalUrl(ctx, tenantId, String(done.kind), String(done.ref_id)), created: false };
  const [co] = await db.select().from(changeOrders).where(eq(changeOrders.id, lifecycleChangeOrderId));
  if (!co) throw notFound('No such change order.');
  await currentChangeSite(db, co);
  if (!signed && co.status === 'sent') throw conflict('This change was already shared. Use its existing client link.');
  if (co.status === 'declined') throw conflict('This change order was declined.', 'declined');
  if (!['approved', 'sent'].includes(co.status)) throw conflict('Get the owner’s internal approval before creating a proposal.', 'approval_required');
  // The only entry for a new field projection is the signed portal document. Never
  // create a second customer-facing proposal or a second path to acceptance.
  if (co.field && (!signed?.signedAt || !signed.acceptedAt || signed.changeOrderId !== co.id || signed.jobId !== co.jobId || signed.acceptedTotalCents == null)) {
    throw conflict('Use the client link on the field change order to request a signature.', 'field_signature_required');
  }
  const items = await db.select().from(changeOrderItems).where(and(eq(changeOrderItems.changeOrderId, co.id), isNull(changeOrderItems.removedAt))).orderBy(asc(changeOrderItems.createdAt));
  const priced = items.filter((i) => i.kind !== 'note');
  if (!priced.length) throw badRequest('This change order has no lines yet.');
  const rate = co.laborRateCents ?? (await changeOrderRateCents(db));
  const crew = co.laborUnit === 'elapsed_crew_hour';
  const capped = co.laborUnit === 'capped_technician_hour';
  const [job] = (await db.execute(sql`select id, name, customer_id from core.projects where id = ${co.jobId}`)).rows as Row[];
  if (!job) throw notFound('Job not found.');
  const title = `${String(job.name)}: change order ${co.seq}`.slice(0, 120);

  const lines: QuoteLine[] = [];
  const adjustments: Adjustment[] = [];
  const fieldProducts = co.field?.items.length
    ? await db.select().from(products).where(inArray(products.id, co.field.items.map(i => i.productId))) : [];
  if (signed && (signed.declinedAt || !signed.signedAt || !signed.acceptedAt || signed.jobId !== co.jobId || signed.changeOrderId !== co.id ||
    signed.customerId !== job.customer_id || signed.acceptedTotalCents == null)) throw conflict('Review the signed change before applying it.');
  if (signed?.acceptedTotalCents != null) {
    // A signed price is already all-in. A non-taxable adjustment is applied after
    // any original proposal discount. Equipment remains on the project BOM.
    for (let remaining = Math.abs(signed.acceptedTotalCents); remaining > 0; remaining -= LIMITS.adjustmentAbsMax) {
      adjustments.push({ id: newId('adj', 8), label: `Change order ${co.seq}: ${co.field?.description ?? String(job.name)}`.slice(0, 120),
        amountCents: Math.sign(signed.acceptedTotalCents) * Math.min(remaining, LIMITS.adjustmentAbsMax), taxable: false });
    }
  }
  for (const i of priced) {
    const base = { id: newId('ln', 8), productId: null, sku: '', costCents: 0, laborHours: 0, location: '', system: 'Change order', phase: '', category: '', taxable: false, description: i.note ?? '', optional: false, selected: true, optionGroup: '', laborType: '', laborRateCents: null, laborCostCents: null, imageUrl: '', manufacturer: '', model: '', ruleKey: '' as const, msrpCents: null };
    if (co.field) {
      if (i.kind !== 'equipment') continue;
      const core = fieldProducts.find(product => product.id === i.sourceRef);
      const productId = core ? await proposalProductForCore(ctx, tenantId, core) : null;
      const product = productId ? await getProduct(ctx.db, tenantId, productId) : null;
      lines.push({
        ...base, kind: 'equipment', productId, name: i.description.slice(0, LIMITS.name),
        description: `Included in change order ${co.seq}`, quantity: Number(i.quantity), priceCents: 0, priceOverride: true,
        sku: (product?.sku || core?.partNumber || core?.model || '').slice(0, LIMITS.sku),
        model: (product?.model || core?.model || '').slice(0, LIMITS.sku),
        manufacturer: (product?.manufacturer || core?.brand || '').slice(0, LIMITS.name),
        category: (product?.category || core?.category || '').slice(0, LIMITS.group),
        costCents: Math.max(0, core?.unitCostCents ?? product?.costCents ?? 0),
        taxable: core?.isTaxable ?? product?.taxable ?? true,
      });
      continue;
    }
    if (signed) {
      if (i.kind === 'equipment') lines.push({ ...base, kind: 'equipment', name: i.description.slice(0, 120), quantity: Number(i.quantity) || 1,
        description: `Included in change order ${co.seq}`, priceCents: 0, priceOverride: true });
      continue;
    }
    if (i.kind === 'equipment') lines.push({ ...base, kind: 'equipment', name: i.description.slice(0, 120), quantity: Number(i.quantity) || 1, priceCents: i.unitPriceCents ?? 0, taxable: true });
    else if (i.kind === 'labor') {
      if (capped && !changeOrderTechnicians.safeParse(i.technicians).success)
        throw conflict('Confirm the actual number of technicians before converting this change order.');
      const techs = i.technicians ?? 1;
      const hours = Math.round((crew || capped ? 1 : techs) * Number(i.hours ?? 0) * 100) / 100;
      const priceCents = capped ? changeOrderHourlyCents(techs, rate) : rate;
      const hourly = `$${(rate / 100).toFixed(2)}`;
      const description = capped
        ? `${hours} hr, ${techs} on site, ${billedTechnicians(techs)} billed at ${hourly}/hr each`
        : crew ? `${hours} crew hr at ${hourly} per crew hour`
        : `${techs} technician${techs === 1 ? '' : 's'} × ${Number(i.hours ?? 0)} hr at ${hourly}/hr per technician`;
      lines.push({ ...base, kind: 'labor', laborType: 'Change order', name: `Labor: ${i.description}`.slice(0, 120),
        ...(capped ? { changeOrderTechnicians: techs, changeOrderCrewRateCents: priceCents, changeOrderStaffingLocked: true as const } : {}),
        quantity: hours, priceCents, priceOverride: true, description });
    } else if (i.kind === 'credit' && i.creditCents) adjustments.push({ id: newId('adj', 8), label: `Credit: ${i.description}`.slice(0, 120), amountCents: -i.creditCents, taxable: false });
    else lines.push({ ...base, kind: 'allowance', name: i.description.slice(0, 120), quantity: Number(i.quantity) || 1, priceCents: i.unitPriceCents ?? 0 });
  }
  const principal = fieldlinePrincipal(p, tenantId);
  const project = await ctx.db.prepare('SELECT id FROM projects WHERE tenant_id = ? AND core_project_id = ? ORDER BY created_at DESC LIMIT 1').get(tenantId, co.jobId) as Row | undefined;
  let kind: 'change_order' | 'quote';
  let refId: string;
  if (project) {
    kind = 'change_order';
    refId = (await run(ctx, principal, { type: 'changeOrder.create', projectId: String(project.id), title, reason: `From the job's change order ${co.seq} in ProTech OS.` }))!;
    const fresh = await ctx.db.prepare('SELECT proposed FROM change_orders WHERE tenant_id = ? AND id = ?').get(tenantId, refId) as Row;
    const proposed = JSON.parse(String(fresh.proposed)) as { lines: QuoteLine[]; adjustments: Adjustment[] };
    // These lines have already been priced and approved. Keep this exception
    // internal so a submitted draft cannot opt into converted legacy rates.
    const patch = quoteContentPatchSchema.parse({ lines: [...proposed.lines, ...lines], adjustments: [...proposed.adjustments, ...adjustments] });
    await runMutation(ctx, principal, { revision: await revision(ctx, tenantId), operation: 'workspace:changeOrder.save', args: { refId, patch } },
      env => saveChangeOrder(env, refId, { patch }, 'approved_projection'));
  } else {
    if (co.field) throw conflict('This change order is recorded directly on the job.', 'field_job_only');
    if (!job.customer_id) throw conflict('This job has no customer yet; link it to a customer first.', 'no_customer');
    const clientId = await clientForCustomer(db, p, String(job.customer_id));
    const opportunityId = (await run(ctx, principal, { type: 'opportunity.create', clientId, name: title, stage: 'discovery' }))!;
    await ctx.db.prepare('UPDATE opportunities SET core_project_id = ? WHERE tenant_id = ? AND id = ?').run(co.jobId, tenantId, opportunityId);
    kind = 'quote';
    refId = (await run(ctx, principal, { type: 'quote.create', opportunityId, title }))!;
    const rules = await getBusinessRules(db);
    await run(ctx, principal, {
      type: 'quote.save', quoteId: refId,
      patch: {
        lines, adjustments, crew: '', laborRateCents: rate, laborRateName: capped ? 'Change-order labor (per technician, maximum two)'
          : crew ? 'Change-order labor (per crew hour)' : 'Change-order labor (per technician)',
        summary: `Change order ${co.seq} for ${String(job.name)}.`,
        paymentSchedule: [{ id: 'change_order', label: 'Change order', basisPoints: 10_000, due: 'On approval' }],
        expiresOn: minimumExpiry(rules, todayIn(ctx.config.timeZone, ctx.clock.now())),
      },
    });
  }
  await ctx.db.prepare('INSERT INTO change_order_links (lifecycle_change_order_id, tenant_id, core_project_id, kind, ref_id, created_at) VALUES (?,?,?,?,?,?)')
    .run(co.id, tenantId, co.jobId, kind, refId, new Date().toISOString());
  if (job.customer_id) {
    await addTimeline(db, { customerId: String(job.customer_id), kind: 'proposal', module: 'proposals', sourceRef: `co-proposal:${co.id}`, projectId: co.jobId, title: `Change order ${co.seq} turned into a change-order proposal`, actorUserId: p.via === 'session' ? p.userId : null });
  }
  return { kind, refId, url: await proposalUrl(ctx, tenantId, kind, refId), created: true };
}

/** Where a change-order proposal opens in Proposals. */
async function proposalUrl(ctx: AppContext, tenantId: string, kind: string, refId: string): Promise<string> {
  if (kind === 'quote') return `/proposals/quotes/${refId}?tab=quoting`;
  const co = await ctx.db.prepare('SELECT project_id FROM change_orders WHERE tenant_id = ? AND id = ?').get(tenantId, refId) as Row | undefined;
  return co ? `/proposals/projects/${String(co.project_id)}` : '/proposals/projects';
}

/** Which lifecycle change orders of a job already have a proposal. */
export async function changeOrderProposalLinks(jobId: string, source?: { ctx: AppContext; tenantId: string }) {
  const { ctx, tenantId } = source ?? await os();
  const rows = await ctx.db.prepare('SELECT lifecycle_change_order_id, kind, ref_id FROM change_order_links WHERE tenant_id = ? AND core_project_id = ?').all<Row>(tenantId, jobId);
  const out = [];
  for (const r of rows) out.push({ changeOrderId: String(r.lifecycle_change_order_id), kind: String(r.kind) as 'change_order' | 'quote', refId: String(r.ref_id), url: await proposalUrl(ctx, tenantId, String(r.kind), String(r.ref_id)) });
  return out;
}
