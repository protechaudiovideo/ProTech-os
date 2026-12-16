// D-Tools Cloud fixtures for the move-out tests (D-43). Shapes follow D-Tools' public OpenAPI document
// (GetClientsResult/ClientDetail, GetProductsResult/ProductDetail, GetProjectsResult/ProjectDetail, ChangeOrderLite/
// ChangeOrderDetail, GetOpportunitiesResult/OpportunityLite, QuoteLite, QuoteDetail). No real data.
import { DToolsError, type DToolsGet } from '../../../server/integrations/dtools';

export const clients = [
  {
    id: 'dt-c1', name: 'Smith Residence', type: 'Residential', number: 'C-1001', email: 'jane@smith.example', phone: '(610) 555-0101',
    modifiedDate: '2026-11-01T10:00:00Z', isActive: true,
    billingAddress: { addressLine1: '12 Oak Street', city: 'Bryn Mawr', state: 'PA', postalCode: '19010' },
    contacts: [{ id: 'dt-p1', name: 'Jane Smith', email: 'jane@smith.example', isPrimary: true }],
  },
  { id: 'dt-c2', name: 'Acme Dental', type: 'Commercial', email: 'office@acme.example', phone: '215 555 0102', modifiedDate: '2026-11-02T10:00:00Z', isActive: true, contacts: [] },
];

export const products = [
  {
    id: 'p-tv', name: 'Sony 75" TV', brand: 'Sony', model: 'XR75', partNumber: 'XR-75X90L', category: 'Video>Displays', supplier: 'ADI',
    msrp: 2499, unitCost: 1500, unitPrice: 2299, isActive: true, modifiedDate: '2026-10-01T00:00:00Z',
    laborItems: [{ laborType: 'Install', time: 3600, price: 125 }],
  },
  { id: 'p-arc', name: 'Sonos Arc', brand: 'Sonos', model: 'Arc', partNumber: 'ARCG1US1BLK', category: 'Audio', msrp: 899, unitCost: 600, unitPrice: 899, isActive: true, modifiedDate: '2026-10-01T00:00:00Z' },
];

export const projects = [
  // A won opportunity becomes a project with the same D-Tools id.
  { id: 'o-won', clientId: 'dt-c1', clientName: 'Smith Residence', name: 'Theater', number: 'P-2001', systemState: 'Active', stage: 'Install', price: 2424, createdDate: '2026-10-01T12:00:00Z', modifiedDate: '2026-11-01T12:00:00Z' },
  { id: 'j-done', clientId: 'dt-c2', clientName: 'Acme Dental', name: 'Lobby audio', number: 'P-1001', systemState: 'Completed', completedDate: '2025-06-01T12:00:00Z', createdDate: '2025-05-01T12:00:00Z', modifiedDate: '2025-06-15T12:00:00Z' },
];

const location = { id: 1, name: 'Living Room', fullName: 'First Floor > Living Room', number: null, description: null, parentId: null };
const system = { id: 1, name: 'Entertainment', description: null };

export const projectDetails: Record<string, unknown> = {
  'o-won': {
    ...projects[0], scopeOfWork: '<p>Install the <b>theater</b>.</p>', startDate: '2027-01-10T00:00:00Z',
    siteAddress: { addressLine1: '12 Oak Street', city: 'Bryn Mawr', state: 'PA', postalCode: '19010' },
    locations: [location], systems: [system], changeOrderIds: ['co-1'],
    items: [
      { id: 11, catalogId: 'p-tv', type: 'Product', name: 'Sony 75" TV', brand: 'Sony', model: 'XR75', partNumber: 'XR-75X90L', quantity: 2, unitCost: 1500, unitPrice: 2299, locationId: 1, systemId: 1, isClientSupplied: false },
      { id: 12, catalogId: 'p-gone', type: 'Product', name: 'Old mount', brand: 'Chief', model: 'XTM1U', quantity: 1, unitCost: 80, unitPrice: 150, locationId: 1, systemId: 1, isClientSupplied: false },
      { id: 13, catalogId: null, type: 'Labor', name: 'Install labor', quantity: 6, unitPrice: 125 },
    ],
  },
  'j-done': {
    ...projects[1], locations: [], systems: [], changeOrderIds: [],
    items: [{ id: 21, catalogId: 'p-arc', type: 'Product', name: 'Sonos Arc', brand: 'Sonos', model: 'Arc', partNumber: 'ARCG1US1BLK', quantity: 1, unitCost: 600, unitPrice: 899, isClientSupplied: false }],
  },
};

export const changeOrders: Record<string, unknown[]> = { 'o-won': [{ id: 'co-1', number: 1, name: 'Fewer TVs', state: 'Accepted' }], 'j-done': [] };
export const changeOrderDetails: Record<string, unknown> = {
  'co-1': { id: 'co-1', number: 1, name: 'Fewer TVs', state: 'Accepted', items: [{ id: 11, type: 'Product', quantity: -1, changeType: 'Removed', name: 'Sony 75" TV' }] },
};

export const opportunities = [
  { id: 'o-won', type: 'Residential', clientId: 'dt-c1', clientName: 'Smith Residence', name: 'Theater', number: 'P-2001', systemState: 'Project', stageGroup: 'Closed', stage: 'Won', price: 2424, budget: 3000, owner: 'Ben', probability: 100, estimatedCloseDate: '2026-09-30T00:00:00Z', actualCloseDate: '2026-10-01T00:00:00Z', createdDate: '2026-09-01T00:00:00Z', modifiedDate: '2026-10-01T00:00:00Z', isArchived: false },
  { id: 'o-open', type: 'Residential', clientId: 'dt-c1', clientName: 'Smith Residence', name: 'Kitchen audio', number: 'O-3001', systemState: 'Opportunity', stageGroup: 'Sales', stage: 'Proposal sent', price: 3500, owner: 'Ben', probability: 50, estimatedCloseDate: '2027-01-15T00:00:00Z', createdDate: '2026-11-01T00:00:00Z', modifiedDate: '2026-11-20T00:00:00Z', isArchived: false, someNewField: 'kept raw' },
  { id: 'o-lost', type: 'Commercial', clientId: 'dt-c2', clientName: 'Acme Dental', name: 'Waiting room TV', number: 'O-3002', systemState: 'Opportunity', stageGroup: 'Closed', stage: 'Lost', price: 1800, createdDate: '2026-08-01T00:00:00Z', modifiedDate: '2026-08-20T00:00:00Z', isArchived: false },
  { id: 'o-orphan', type: 'Residential', clientId: 'dt-c-missing', clientName: 'Nobody Known', name: 'Mystery job', number: 'O-3003', systemState: 'Opportunity', stage: 'New', createdDate: '2026-11-05T00:00:00Z', modifiedDate: '2026-11-05T00:00:00Z', isArchived: false },
];

const laborTypes = [{ id: 1, catalogId: 'lt-install', name: 'Install', hourlyCost: 45, hourlyPrice: 125, totalTimeInSeconds: 3600, isTaxable: false }];
const terms = [
  { paymentTermId: 't1', paymentTerm: 'Deposit', isPercent: true, percent: 50 },
  { paymentTermId: 't2', paymentTerm: 'Equipment delivery', isPercent: true, percent: 40 },
  { paymentTermId: 't3', paymentTerm: 'Completion', isPercent: true, percent: 10 },
];

export const quotesByOpportunity: Record<string, unknown[]> = {
  'o-won': [{ id: 'q-won', name: 'Theater', number: '1043', version: 1, state: 'Accepted', price: 2424, acceptedDate: '2026-10-01T00:00:00Z', createdDate: '2026-09-10T00:00:00Z', modifiedDate: '2026-10-01T00:00:00Z' }],
  'o-open': [{ id: 'q-open', name: 'Kitchen audio', number: '1050', version: 1, state: 'Pending', price: 2648, createdDate: '2026-11-10T00:00:00Z', modifiedDate: '2026-11-20T00:00:00Z' }],
  'o-lost': [],
  'o-orphan': [],
};

export const quoteDetails: Record<string, unknown> = {
  'q-won': {
    ...quotesByOpportunity['o-won']![0] as object, opportunityId: 'o-won', scopeOfWork: '<p>Theater install.</p>',
    locations: [location], systems: [system], phases: [], laborTypes, paymentTerms: terms, taxes: [], adjustments: [], servicePlans: [],
    items: [
      { id: 101, catalogId: 'p-tv', type: 'Product', name: 'Sony 75" TV', brand: 'Sony', model: 'XR75', partNumber: 'XR-75X90L', quantity: 1, unitCost: 1500, unitPrice: 2299, msrp: 2499,
        unitLaborTime: 3600, unitLaborPrice: 125, laborTypeId: 1, locationId: 1, systemId: 1, isTaxable: true },
    ],
  },
  'q-open': {
    ...quotesByOpportunity['o-open']![0] as object, opportunityId: 'o-open', scopeOfWork: 'Kitchen speakers.',
    locations: [{ id: 2, name: 'Kitchen', fullName: 'Kitchen' }], systems: [{ id: 2, name: 'Audio' }], phases: [], laborTypes, paymentTerms: terms, taxes: [], adjustments: [],
    servicePlans: [{ name: 'Priority', pricePerMonth: 169, isRecommended: true }],
    items: [
      { id: 201, catalogId: 'p-arc', type: 'Product', name: 'Sonos Arc', brand: 'Sonos', model: 'Arc', partNumber: 'ARCG1US1BLK', quantity: 2, unitCost: 600, unitPrice: 899, locationId: 2, systemId: 2,
        unitLaborTime: 3600, unitLaborPrice: 125, laborTypeId: 1 },
      { id: 202, catalogId: null, type: 'Product', name: 'Custom bracket', quantity: 1, unitCost: 100, unitPrice: 200, locationId: 2, systemId: 2 },
      { id: 203, catalogId: 'p-gone', type: 'Product', name: 'Old mount', brand: 'Chief', model: 'XTM1U', quantity: 1, unitCost: 80, unitPrice: 150, locationId: 2, systemId: 2 },
      { id: 204, catalogId: 'p-arc', type: 'Product', name: 'Sonos Arc (option)', quantity: 1, unitPrice: 899, isOptional: true, isOptionalRecommended: false, locationId: 2 },
      { id: 205, catalogId: null, type: 'Labor', name: 'Programming', quantity: 2, unitPrice: 125 },
      { id: 206, catalogId: 'p-arc', type: 'Product', name: 'Removed line', quantity: 0, unitPrice: 899 },
    ],
  },
};

/** Totals the move-out should rebuild ($): Arc 2×899 + labor 2×125 + bracket 200 + mount 150 + programming 2×125. */
export const Q_OPEN_TOTAL_CENTS = (2 * 899 + 2 * 125 + 200 + 150 + 2 * 125) * 100;

export const calls: string[] = [];

/** A fake D-Tools (GET only), paged like the real API (100 per page by default). */
export function fakeDTools(opts: { pageSize?: number; fail?: (path: string, query: Record<string, unknown>) => unknown } = {}): DToolsGet {
  const size = opts.pageSize ?? 100;
  return async (path, query) => {
    calls.push(`${path}${query.id ? `?id=${query.id}` : query.opportunityId ? `?opportunityId=${query.opportunityId}` : query.projectId ? `?projectId=${query.projectId}` : query.page ? `?page=${query.page}` : ''}`);
    const failed = opts.fail?.(path, query);
    if (failed) throw failed;
    const page = Number(query.page ?? 1);
    const slice = <T,>(all: T[]) => all.slice((page - 1) * size, page * size);
    const need = <T,>(v: T | undefined) => {
      if (v === undefined) throw new DToolsError(404, 'D-Tools answered 404.');
      return v;
    };
    switch (path) {
      case '/Clients/GetClients': return { clients: slice(clients).map(({ id, name, modifiedDate, isActive }) => ({ id, name, modifiedDate, isActive })), totalClients: clients.length };
      case '/Clients/GetClient': return need(clients.find((c) => c.id === query.id));
      case '/Products/GetProducts': return { products: slice(products), totalProducts: products.length };
      case '/Projects/GetProjects': return { projects: slice(projects), totalProjects: projects.length };
      case '/Projects/GetProject': return need(projectDetails[String(query.id)]);
      case '/ChangeOrders/GetChangeOrders': return changeOrders[String(query.projectId)] ?? [];
      case '/ChangeOrders/GetChangeOrder': return need(changeOrderDetails[String(query.id)]);
      case '/Opportunities/GetOpportunities': return { opportunities: slice(opportunities), totalOpportunities: opportunities.length };
      case '/Quotes/GetQuotes': return quotesByOpportunity[String(query.opportunityId)] ?? [];
      case '/Quotes/GetQuote': return need(quoteDetails[String(query.id)]);
      default: throw new Error(`unexpected ${path}`);
    }
  };
}
