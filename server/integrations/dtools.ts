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

let getter: DToolsGet = async (path, query) => {
  const key = env().DTOOLS_API_KEY;
  const basic = env().DTOOLS_BASIC_AUTH;
  if (!key || !basic) throw new DToolsError(0, 'D-Tools is not set up: DTOOLS_API_KEY and DTOOLS_BASIC_AUTH are needed.');
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-API-Key': key, Authorization: basic, Accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const hint = res.status === 401 || res.status === 403 ? ' D-Tools refused the API key or the Basic credential.' : '';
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
};
