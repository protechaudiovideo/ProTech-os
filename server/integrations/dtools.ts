// D-Tools Cloud API client. Read-only by construction: it only ever sends GET requests
// (plan §1: outside systems are only read during the build). Credentials come from settings:
// DTOOLS_API_KEY (X-API-Key header) and DTOOLS_BASIC_AUTH (the full "Basic …" value D-Tools
// publishes for API callers). Nothing is hardcoded (audit A-PRJ-02, A-RCK-01).
import { env } from '../env';

const BASE = 'https://dtcloudapi.d-tools.cloud/api/v1';
export const PAGE_SIZE = 100;

export interface DtAddress {
  name?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
}

export interface DtContact {
  id: string;
  name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  title?: string | null;
  email?: string | null;
  mobile?: string | null;
  phone?: string | null;
  notes?: string | null;
  isActive?: boolean;
  isPrimary?: boolean;
}

export interface DtClientLite {
  id: string;
  name?: string | null;
  modifiedDate?: string | null;
  isActive?: boolean;
}

export interface DtClient extends DtClientLite {
  type?: string | null;
  number?: string | null;
  email?: string | null;
  secondaryEmail?: string | null;
  mobile?: string | null;
  phone?: string | null;
  website?: string | null;
  billingAddress?: DtAddress | null;
  siteAddresses?: DtAddress[] | null;
  contacts?: DtContact[] | null;
}

export interface DtProject {
  id: string;
  clientId?: string | null;
  name?: string | null;
  number?: string | null;
  systemState?: string | null;
  stageGroup?: string | null;
  stage?: string | null;
  price?: number | null;
  projectManager?: string | null;
  completedDate?: string | null;
  createdDate?: string | null;
  modifiedDate?: string | null;
  isArchived?: boolean;
}

export interface DtProduct {
  id: string;
  laborItems?: Array<{ laborType?: string | null; time?: number | null; price?: number | null }> | null;
  name?: string | null;
  brand?: string | null;
  model?: string | null;
  partNumber?: string | null;
  shortDescription?: string | null;
  description?: string | null;
  category?: string | null;
  supplier?: string | null;
  system?: string | null;
  sellUnit?: string | null;
  msrp?: number | null;
  unitCost?: number | null;
  unitPrice?: number | null;
  isTaxable?: boolean;
  isStockItem?: boolean;
  isClientSupplied?: boolean;
  isDiscontinued?: boolean;
  isActive?: boolean;
  upcBarcode?: string | null;
  modifiedDate?: string | null;
  images?: Array<{ url?: string | null; isDefault?: boolean }> | null;
}

export class DToolsError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** The one place that talks to D-Tools. Tests replace it so they never call the real API (plan §7). */
export type DToolsGet = (path: string, query: Record<string, string | number | boolean | undefined>) => Promise<unknown>;

const MIN_GAP_MS = 350; // D-Tools rate-limits bursts; about 3 calls a second stays under it.
const RETRIES = 4;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let lastCallAt = 0;

/**
 * Runs one GET with pacing, and retries when D-Tools answers 429 (too many requests) or 503,
 * waiting as long as its Retry-After header asks (capped), else 2, 4, 8, 16 seconds.
 */
export async function paced(call: () => Promise<Response>, wait: (ms: number) => Promise<void> = sleep): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const gap = lastCallAt + MIN_GAP_MS - Date.now();
    if (gap > 0) await wait(gap);
    lastCallAt = Date.now();
    const res = await call();
    if ((res.status !== 429 && res.status !== 503) || attempt >= RETRIES) return res;
    const after = Number(res.headers.get('retry-after'));
    await wait(Number.isFinite(after) && after > 0 ? Math.min(after, 30) * 1000 : 2000 * 2 ** attempt);
  }
}

let getter: DToolsGet = async (path, query) => {
  const key = env().DTOOLS_API_KEY;
  const basic = env().DTOOLS_BASIC_AUTH;
  if (!key || !basic) throw new DToolsError(0, 'D-Tools is not set up: DTOOLS_API_KEY and DTOOLS_BASIC_AUTH are needed.');
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
  const res = await paced(() =>
    fetch(url, { method: 'GET', headers: { 'X-API-Key': key, Authorization: basic, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) }),
  );
  if (!res.ok) {
    const hint =
      res.status === 401 || res.status === 403 ? ' D-Tools refused the API key or the Basic credential.'
      : res.status === 429 ? ' D-Tools asked ProTech OS to slow down.'
      : '';
    throw new DToolsError(res.status, `D-Tools answered ${res.status}.${hint}`);
  }
  return res.json();
};

export function setDToolsGet(fn: DToolsGet) {
  getter = fn;
}

export function dtoolsConfigured(): boolean {
  return Boolean(env().DTOOLS_API_KEY && env().DTOOLS_BASIC_AUTH);
}

// The ongoing sync must distinguish an explicitly empty list from a broken response.
export async function syncList(path: '/Clients/GetClients'|'/Products/GetProducts'|'/Projects/GetProjects'|'/Opportunities/GetOpportunities'|'/Quotes/GetQuotes'|'/ChangeOrders/GetChangeOrders', query: Parameters<DToolsGet>[1]) {
  return getter(path,query);
}

export const dtools = {
  async clients(page: number, opts: { fromModifiedDate?: string } = {}) {
    const r = (await getter('/Clients/GetClients', { page, pageSize: PAGE_SIZE, includeInactive: true, includeTotalCount: true, sort: 'modifiedDate', ...opts })) as { clients?: DtClientLite[]; totalClients?: number };
    return { items: r.clients ?? [], total: r.totalClients ?? 0 };
  },
  async client(id: string) {
    return (await getter('/Clients/GetClient', { id })) as DtClient;
  },
  async projects(page: number, opts: { fromModifiedDate?: string } = {}) {
    const r = (await getter('/Projects/GetProjects', { page, pageSize: PAGE_SIZE, includeArchived: true, includeTotalCount: true, ...opts })) as { projects?: DtProject[]; totalProjects?: number };
    return { items: r.projects ?? [], total: r.totalProjects ?? 0 };
  },
  async products(page: number, opts: { fromModifiedDate?: string } = {}) {
    const r = (await getter('/Products/GetProducts', { page, pageSize: PAGE_SIZE, includeInactive: true, includeTotalCount: true, ...opts })) as { products?: DtProduct[]; totalProducts?: number };
    return { items: r.products ?? [], total: r.totalProducts ?? 0 };
  },
  // The D-Tools move-out (D-43, server/datamove/dtools) reads these too. Raw answers: the move-out parses them
  // tolerantly (server/datamove/dtools/shapes.ts) and keeps fields it does not know yet.
  async historyPage(kind: 'service' | 'time' | 'order', page: number, projectIds?: string) {
    const [path, field, count] = ({
      service: ['/ServiceContracts/GetServiceContracts', 'serviceContracts', 'totalServiceContracts'],
      time: ['/TimeEntries/GetTimeEntries', 'timeEntries', 'totalTimeEntries'],
      order: ['/PurchaseOrders/GetPurchaseOrders', 'purchaseOrders', 'totalPurchaseOrders'],
    } as const)[kind];
    const r = await getter(path, { page, pageSize: PAGE_SIZE, projectIds, includeTotalCount: true,
      includeArchived: kind === 'service' ? undefined : true }) as Record<string, unknown>;
    if (r[field] == null && r[count] === 0) return {items:[],total:0};
    if (!Array.isArray(r[field])) throw new DToolsError(502, 'Missing D-Tools list.');
    return { items: r[field] as unknown[], total: typeof r[count] === 'number' ? r[count] as number : null };
  },
  async service(id: string) {
    return getter('/ServiceContracts/GetServiceContract', { id });
  },
  async order(id: string) {
    return getter('/PurchaseOrders/GetPurchaseOrder', { id });
  },
  async file(id: string) {
    return getter('/Files/GetFile', { id });
  },
  async opportunity(id: string) {
    return getter('/Opportunities/GetOpportunity', { id });
  },
  async opportunities(page: number) {
    const r = (await getter('/Opportunities/GetOpportunities', { page, pageSize: PAGE_SIZE, includeArchived: true, includeTotalCount: true, sort: 'createdDate' })) as { opportunities?: unknown[]; totalOpportunities?: number };
    return { items: Array.isArray(r?.opportunities) ? r.opportunities : [], total: typeof r?.totalOpportunities === 'number' ? r.totalOpportunities : null };
  },
  async quotes(opportunityId: string) {
    const r = await getter('/Quotes/GetQuotes', { opportunityId });
    return Array.isArray(r) ? r : [];
  },
  async quote(id: string) {
    return getter('/Quotes/GetQuote', { id });
  },
  async project(id: string) {
    return getter('/Projects/GetProject', { id });
  },
  async changeOrders(projectId: string) {
    const r = await getter('/ChangeOrders/GetChangeOrders', { projectId });
    return Array.isArray(r) ? r : [];
  },
  async changeOrder(id: string) {
    return getter('/ChangeOrders/GetChangeOrder', { id });
  },
};
