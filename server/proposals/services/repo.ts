import type { DB } from '../db';
import { PROTECH_TENANT } from './tenants';
import { withProTechCopy } from './proposalDefaults';
import { bookedSiteJoin } from '../os/booked-site';
import { parseJson } from '../db';
import type {
  AcceptanceSnapshot,
  ActivityEntry,
  ChangeOrder,
  Client,
  Company,
  Opportunity,
  Product,
  Project,
  Quote,
  QuoteContent,
  Task,
  Template,
} from '@shared/proposals/schemas';

/**
 * Tenant-scoped row mappers and getters. Every query filters by tenant_id;
 * knowing an ID never grants access to another tenant's record.
 */

export interface TenantRow {
  id: string;
  name: string;
  revision: number;
  company: string;
  company_rev: number;
  sample_data: number;
  next_quote_number: number;
  next_project_number: number;
  next_change_order_number: number;
  next_payment_number: number;
}

export async function getTenant(db: DB, tenantId: string): Promise<TenantRow> {
  const row = await db.prepare('SELECT * FROM tenants WHERE id = ?').get(tenantId) as TenantRow | undefined;
  if (!row) throw new Error('tenant missing');
  return row;
}

export function tenantCompany(t: TenantRow): Company {
  return JSON.parse(t.company) as Company;
}

/** Allocates the next human-friendly number for a counter column. */
export async function nextNumber(db: DB, tenantId: string, column: 'next_quote_number' | 'next_project_number' | 'next_change_order_number' | 'next_payment_number'): Promise<number> {
  const row = await db.prepare(`SELECT ${column} AS n FROM tenants WHERE id = ?`).get(tenantId) as { n: number };
  await db.prepare(`UPDATE tenants SET ${column} = ${column} + 1 WHERE id = ?`).run(tenantId);
  return row.n;
}

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------
interface ClientRow {
  id: string;
  customer_id?: string | null;
  name: string;
  contact: string;
  email: string;
  phone: string;
  address: string;
  rev: number;
  created_at: string;
  updated_at: string;
}
export const mapClient = (r: ClientRow): Client => ({
  id: r.id,
  name: r.name,
  contact: r.contact,
  email: r.email,
  phone: r.phone,
  address: r.address,
  rev: r.rev,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
export async function getClient(db: DB, tenantId: string, id: string): Promise<Client | null> {
  const r = await db.prepare('SELECT * FROM clients WHERE tenant_id = ? AND id = ?').get(tenantId, id) as ClientRow | undefined;
  return r ? mapClient(r) : null;
}
export async function listClients(db: DB, tenantId: string, canReadCrm = false, clientId?: string): Promise<Client[]> {
  const rows = clientId === undefined
    ? await db.prepare('SELECT * FROM clients WHERE tenant_id = ? ORDER BY lower(name)').all<ClientRow>(tenantId)
    : await db.prepare('SELECT * FROM clients WHERE tenant_id = ? AND id = ?').all<ClientRow>(tenantId, clientId);
  // Keep the CRM link off the shared client mapper used for publications and exports.
  return rows.map(row => canReadCrm && row.customer_id ? { ...mapClient(row), customerId: row.customer_id } : mapClient(row));
}

// ---------------------------------------------------------------------------
// Opportunities
// ---------------------------------------------------------------------------
interface OpportunityRow {
  booked_site?: string | null;
  visit_on?: string | null;
  visit_result?: Opportunity['visitResult'];
  id: string;
  client_id: string;
  name: string;
  stage: Opportunity['stage'];
  budget_cents: number;
  target_date: string;
  notes: string;
  rev: number;
  created_at: string;
  updated_at: string;
  source?: string;
}
export const mapOpportunity = (r: OpportunityRow): Opportunity => ({
  ...(r.booked_site != null ? { siteAddress: r.booked_site, visitOn: r.visit_on ?? null, visitResult: r.visit_result } : {}),
  ...(r.source === 'dtools' ? { importedFrom: 'dtools' as const } : {}),
  id: r.id,
  clientId: r.client_id,
  name: r.name,
  stage: r.stage,
  budgetCents: r.budget_cents,
  targetDate: r.target_date,
  notes: r.notes,
  rev: r.rev,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const opportunityQuery = `SELECT o.*, booking.address AS booked_site, booking.visit_on, booking.visit_result FROM opportunities o ${bookedSiteJoin} WHERE o.tenant_id = ? AND o.deleted_at IS NULL`;
export async function getOpportunity(db: DB, tenantId: string, id: string): Promise<Opportunity | null> {
  const r = await db.prepare(opportunityQuery + ' AND o.id = ?').get(tenantId, id) as OpportunityRow | undefined;
  return r ? mapOpportunity(r) : null;
}
export async function listOpportunities(db: DB, tenantId: string): Promise<Opportunity[]> {
  return (await db.prepare(opportunityQuery + ' ORDER BY o.created_at DESC').all(tenantId) as OpportunityRow[]).map(mapOpportunity);
}

// ---------------------------------------------------------------------------
// Quotes
// ---------------------------------------------------------------------------
export interface QuoteRow {
  editable_copy?: boolean;
  id: string;
  opportunity_id: string;
  number: string;
  version: number;
  status: Quote['status'];
  expires_on: string;
  content: string;
  total_cents: number;
  parent_quote_id: string | null;
  source_transcript_id: string | null;
  accepted_publication_id: string | null;
  acceptance_snapshot: string | null;
  rev: number;
  created_at: string;
  updated_at: string;
  /** 'dtools' for proposals imported from D-Tools (read-only history, D-43); '' otherwise. */
  source?: string;
}
/** Content saved before the proposals library (D-01/D-17) has no labor rate name or annual plan prices. */
export function normalizeContent(c: QuoteContent): QuoteContent {
  return { ...c, laborRateName: c.laborRateName ?? '', supportPlans: (c.supportPlans ?? []).map((p) => ({ ...p, annualCents: p.annualCents ?? 0 })) };
}

// This is a read projection, not a historical backfill. Older open drafts
// gain defaults on their next normal save. Do not change shared copies,
// reopened presentations, imported history or closed opportunities.
const quoteQuery = `SELECT q.*,
  CASE WHEN q.tenant_id = ? AND q.status = 'open' AND q.source = ''
    AND q.accepted_publication_id IS NULL AND q.acceptance_snapshot IS NULL
  THEN EXISTS (SELECT 1 FROM opportunities o WHERE o.tenant_id = q.tenant_id
         AND o.id = q.opportunity_id AND o.stage NOT IN ('lost','won'))
    AND NOT EXISTS (SELECT 1 FROM publications p WHERE p.tenant_id = q.tenant_id
         AND p.quote_id = q.id AND p.shared_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM core.engineering_presentations e WHERE e.quote_id = q.id AND e.presented_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.tenant_id = q.tenant_id AND a.ref_type = 'quote'
         AND a.ref_id = q.id AND a.kind IN ('quote.presented','quote.status','quote.accepted'))
  ELSE FALSE END AS editable_copy
  FROM quotes q JOIN opportunities parent ON parent.id = q.opportunity_id AND parent.tenant_id = q.tenant_id
  WHERE q.tenant_id = ? AND parent.deleted_at IS NULL`;

function quoteContent(r: QuoteRow) {
  const content = normalizeContent(JSON.parse(r.content) as QuoteContent);
  return r.editable_copy ? withProTechCopy(content) : content;
}

export const mapQuote = (r: QuoteRow): Quote => ({
  ...quoteContent(r),
  id: r.id,
  opportunityId: r.opportunity_id,
  number: r.number,
  version: r.version,
  status: r.status,
  expiresOn: r.expires_on,
  parentQuoteId: r.parent_quote_id,
  sourceTranscriptId: r.source_transcript_id,
  acceptedPublicationId: r.accepted_publication_id,
  acceptanceSnapshot: parseJson<AcceptanceSnapshot | null>(r.acceptance_snapshot, null),
  ...(r.source === 'dtools' ? { importedFrom: 'dtools' as const } : {}),
  rev: r.rev,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
export async function getQuote(db: DB, tenantId: string, id: string): Promise<Quote | null> {
  const r = await db.prepare(quoteQuery + ' AND q.id = ?').get(PROTECH_TENANT, tenantId, id) as QuoteRow | undefined;
  return r ? mapQuote(r) : null;
}
export async function listQuotes(db: DB, tenantId: string): Promise<Quote[]> {
  return (await db.prepare(quoteQuery + ' ORDER BY q.created_at DESC').all(PROTECH_TENANT, tenantId) as QuoteRow[]).map(mapQuote);
}
export async function quotesForOpportunity(db: DB, tenantId: string, opportunityId: string): Promise<Quote[]> {
  return (await db.prepare(quoteQuery + ' AND q.opportunity_id = ? ORDER BY q.version').all(PROTECH_TENANT, tenantId, opportunityId) as QuoteRow[]).map(mapQuote);
}

/** Extracts the reusable QuoteContent from a quote (drops identity/status fields). */
export function contentOf(q: Quote | QuoteContent): QuoteContent {
  return {
    title: q.title,
    lines: q.lines,
    pendingProducts: q.pendingProducts,
    discountBps: q.discountBps,
    taxBps: q.taxBps,
    laborTaxBps: q.laborTaxBps,
    laborRateCents: q.laborRateCents,
    laborCostCents: q.laborCostCents,
    laborRateName: q.laborRateName ?? '',
    companyIntro: q.companyIntro,
    summary: q.summary,
    scope: q.scope,
    terms: q.terms,
    assumptions: q.assumptions,
    exclusions: q.exclusions,
    serviceTerms: q.serviceTerms,
    revisionNote: q.revisionNote,
    adjustments: q.adjustments,
    paymentSchedule: q.paymentSchedule,
    presentation: q.presentation,
    supportPlans: q.supportPlans,
    coverImageUrl: q.coverImageUrl,
    ...(q.crewPlan ? { crewPlan: q.crewPlan } : {}),
    crew: q.crew ?? '',
    paymentTermsKey: q.paymentTermsKey ?? '',
  };
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------
interface TemplateRow {
  id: string;
  name: string;
  description: string;
  content: string;
  rev: number;
  created_at: string;
  updated_at: string;
}
export const mapTemplate = (r: TemplateRow): Template => ({
  id: r.id,
  name: r.name,
  description: r.description,
  content: JSON.parse(r.content),
  rev: r.rev,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
export async function getTemplate(db: DB, tenantId: string, id: string): Promise<Template | null> {
  const r = await db.prepare('SELECT * FROM templates WHERE tenant_id = ? AND id = ?').get(tenantId, id) as TemplateRow | undefined;
  return r ? mapTemplate(r) : null;
}
export async function listTemplates(db: DB, tenantId: string): Promise<Template[]> {
  return (await db.prepare('SELECT * FROM templates WHERE tenant_id = ? ORDER BY lower(name)').all(tenantId) as TemplateRow[]).map(mapTemplate);
}

// ---------------------------------------------------------------------------
// Projects & tasks
// ---------------------------------------------------------------------------
interface ProjectRow {
  id: string;
  number: string;
  name: string;
  client_id: string;
  opportunity_id: string;
  quote_id: string;
  status: Project['status'];
  accepted: string;
  bom: string;
  contract_cents: number;
  base_contract_cents: number;
  payment_schedule: string;
  contract_quote: string;
  change_order_revision: number;
  applied_change_order_ids: string;
  rev: number;
  created_at: string;
  updated_at: string;
}
interface TaskRow {
  id: string;
  project_id: string;
  title: string;
  due_date: string;
  done: number;
  position: number;
  created_at: string;
  completed_at: string | null;
}
const mapTask = (r: TaskRow): Task => ({ id: r.id, title: r.title, dueDate: r.due_date, done: r.done === 1, createdAt: r.created_at, completedAt: r.completed_at });

function mapProject(r: ProjectRow, tasks: Task[]): Project {
  return {
    id: r.id,
    number: r.number,
    name: r.name,
    clientId: r.client_id,
    opportunityId: r.opportunity_id,
    quoteId: r.quote_id,
    status: r.status,
    accepted: JSON.parse(r.accepted),
    bom: JSON.parse(r.bom),
    contractCents: r.contract_cents,
    baseContractCents: r.base_contract_cents,
    paymentSchedule: JSON.parse(r.payment_schedule),
    contractQuote: JSON.parse(r.contract_quote),
    changeOrderRevision: r.change_order_revision,
    appliedChangeOrderIds: JSON.parse(r.applied_change_order_ids),
    tasks,
    rev: r.rev,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
export async function getProject(db: DB, tenantId: string, id: string): Promise<Project | null> {
  const r = await db.prepare('SELECT * FROM projects WHERE tenant_id = ? AND id = ?').get(tenantId, id) as ProjectRow | undefined;
  if (!r) return null;
  const tasks = (await db.prepare('SELECT * FROM tasks WHERE tenant_id = ? AND project_id = ? ORDER BY position').all(tenantId, id) as TaskRow[]).map(mapTask);
  return mapProject(r, tasks);
}
export async function listProjects(db: DB, tenantId: string, opportunityId?: string): Promise<Project[]> {
  const rows = opportunityId === undefined
    ? await db.prepare('SELECT * FROM projects WHERE tenant_id = ? ORDER BY created_at DESC').all<ProjectRow>(tenantId)
    : await db.prepare('SELECT * FROM projects WHERE tenant_id = ? AND opportunity_id = ? ORDER BY created_at DESC').all<ProjectRow>(tenantId, opportunityId);
  if (!rows.length) return [];
  const taskRows = opportunityId === undefined
    ? await db.prepare('SELECT * FROM tasks WHERE tenant_id = ? ORDER BY project_id, position').all<TaskRow>(tenantId)
    : await db.prepare('SELECT * FROM tasks WHERE tenant_id = ? AND project_id = ANY(?::text[]) ORDER BY project_id, position').all<TaskRow>(tenantId, rows.map(row => row.id));
  const byProject = new Map<string, Task[]>();
  for (const t of taskRows) byProject.set(t.project_id, [...(byProject.get(t.project_id) ?? []), mapTask(t)]);
  return rows.map((r) => mapProject(r, byProject.get(r.id) ?? []));
}
export async function projectForQuote(db: DB, tenantId: string, quoteId: string): Promise<Project | null> {
  const r = await db.prepare('SELECT id FROM projects WHERE tenant_id = ? AND quote_id = ?').get(tenantId, quoteId) as { id: string } | undefined;
  return r ? await getProject(db, tenantId, r.id) : null;
}

// ---------------------------------------------------------------------------
// Change orders
// ---------------------------------------------------------------------------
interface ChangeOrderRow {
  id: string;
  number: string;
  project_id: string;
  title: string;
  reason: string;
  status: ChangeOrder['status'];
  base_revision: number;
  base_contract_cents: number;
  base_lines: string;
  proposed: string;
  delta_cents: number;
  rev: number;
  created_at: string;
  updated_at: string;
  applied_at: string | null;
}
const mapChangeOrder = (r: ChangeOrderRow): ChangeOrder => ({
  id: r.id,
  number: r.number,
  projectId: r.project_id,
  title: r.title,
  reason: r.reason,
  status: r.status,
  baseRevision: r.base_revision,
  baseContractCents: r.base_contract_cents,
  baseLines: JSON.parse(r.base_lines),
  proposed: JSON.parse(r.proposed),
  deltaCents: r.delta_cents,
  rev: r.rev,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  appliedAt: r.applied_at,
});
export async function getChangeOrder(db: DB, tenantId: string, id: string): Promise<ChangeOrder | null> {
  const r = await db.prepare('SELECT * FROM change_orders WHERE tenant_id = ? AND id = ?').get(tenantId, id) as ChangeOrderRow | undefined;
  return r ? mapChangeOrder(r) : null;
}
export async function listChangeOrders(db: DB, tenantId: string): Promise<ChangeOrder[]> {
  return (await db.prepare('SELECT * FROM change_orders WHERE tenant_id = ? ORDER BY created_at DESC').all(tenantId) as ChangeOrderRow[]).map(mapChangeOrder);
}

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------
export async function listActivity(db: DB, tenantId: string, limit = 100): Promise<ActivityEntry[]> {
  return (
    await db.prepare('SELECT id, at, kind, text, ref_type, ref_id FROM activity WHERE tenant_id = ? ORDER BY id DESC LIMIT ?').all(tenantId, limit) as {
      id: number;
      at: string;
      kind: string;
      text: string;
      ref_type: string;
      ref_id: string;
    }[]
  ).map((r) => ({ id: r.id, at: r.at, kind: r.kind, text: r.text, refType: r.ref_type, refId: r.ref_id }));
}

export async function countRows(db: DB, table: string, tenantId: string): Promise<number> {
  const visible = table === 'opportunities' ? ' AND deleted_at IS NULL'
    : table === 'quotes' ? ' AND EXISTS (SELECT 1 FROM opportunities o WHERE o.id = quotes.opportunity_id AND o.deleted_at IS NULL)' : '';
  return (await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ?${visible}`).get(tenantId) as { n: number }).n;
}

// ---------------------------------------------------------------------------
// Products (catalog store; separate from the workspace snapshot)
// ---------------------------------------------------------------------------
export interface ProductRow {
  manufacturer_specs?: Product['manufacturerSpecs'];
  is_active: boolean;
  id: string;
  name: string;
  sku: string;
  manufacturer: string;
  model: string;
  category: string;
  cost_cents: number;
  price_cents: number;
  labor_hours: number;
  taxable: number;
  description: string;
  image_url: string;
  source_url: string;
  supplier: string;
  supplier_sku: string;
  unit: string;
  pricing_status: Product['pricingStatus'];
  created_at: string;
  updated_at: string;
}
export const mapProduct = (r: ProductRow): Product => ({
  ...(r.manufacturer_specs && { manufacturerSpecs: r.manufacturer_specs }),
  id: r.id,
  name: r.name,
  sku: r.sku,
  manufacturer: r.manufacturer,
  model: r.model,
  category: r.category,
  costCents: r.cost_cents,
  priceCents: r.price_cents,
  laborHours: r.labor_hours,
  taxable: r.taxable === 1,
  description: r.description,
  imageUrl: r.image_url,
  sourceUrl: r.source_url,
  supplier: r.supplier,
  supplierSku: r.supplier_sku,
  unit: r.unit,
  pricingStatus: r.pricing_status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
export async function getProduct(db: DB, tenantId: string, id: string) {
  const r = await db.prepare('SELECT * FROM products WHERE tenant_id = ? AND id = ?').get(tenantId, id) as ProductRow | undefined;
  return r ? { ...mapProduct(r), isActive: r.is_active } : null;
}
export async function getProducts(db: DB, tenantId: string, ids: string[]): Promise<Map<string, Product>> {
  const out = new Map<string, Product>();
  // Only new quote references go through this lookup. Historical lines keep their snapshots.
  const stmt = db.prepare('SELECT * FROM products WHERE tenant_id = ? AND id = ? AND is_active');
  for (const id of new Set(ids)) {
    const r = (await stmt.get(tenantId, id)) as ProductRow | undefined;
    if (r) out.set(id, mapProduct(r));
  }
  return out;
}
