import { assertFeatureEnabled } from "./feature-settings";
import { formatDToolsScope } from "@shared/projects/dtools-scope-format";

const DTOOLS_BASE_URL = "https://dtcloudapi.d-tools.cloud/api/v1";
const DTOOLS_BASIC_AUTH = process.env.DTOOLS_BASIC_AUTH ?? "";

export interface DToolsProject {
  // Keep unknown fields available for forward-compatible responses without
  // logging credentials or upstream response payloads.
  [key: string]: unknown;
  id: string;
  clientId: string;
  clientName: string;
  clientNumber: string;
  name: string;
  number: string;
  systemState: string;
  stageGroup: string;
  stage: string;
  priority: string;
  price: number;
  projectManager: string;
  completedDate: string | null;
  createdDate: string;
  modifiedDate: string;
  isArchived: boolean;
}

export interface DToolsProjectsResponse {
  projects: DToolsProject[];
  totalProjects: number;
}

export interface DToolsAddress {
  name: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
}

export interface DToolsSystem {
  id: number;
  name: string;
  description: string | null;
}

export interface DToolsLocation {
  id: number;
  name: string;
  number: string | null;
  description: string | null;
  fullName: string;
  parentId: number | null;
}

export interface DToolsItem {
  id: number;
  catalogId: string | null;
  type: string;
  name: string;
  brand: string | null;
  model: string | null;
  partNumber: string | null;
  shortDescription: string | null;
  description: string | null;
  category: string | null;
  quantity: number;
  msrp: number | null;
  unitCost: number | null;
  unitPrice: number | null;
  discount: number | null;
  supplier: string | null;
  locationId: number | null;
  systemId: number | null;
  isClientSupplied: boolean;
  orderStatus: string | null;
  installStatus: string | null;
  parentId: number | null;
  packageId: number | null;
}

export interface DToolsProjectDetail extends DToolsProject {
  scopeOfWork: string | null;
  siteAddress: DToolsAddress | null;
  billingAddress: DToolsAddress | null;
  systems: DToolsSystem[];
  locations: DToolsLocation[];
  items: DToolsItem[];
}

const DTOOLS_PROJECT_PAGE_SIZE = 100;

function getHeaders(): Record<string, string> {
  const apiKey = process.env.DTOOLS_API_KEY;
  if (!apiKey) {
    throw new Error("DTOOLS_API_KEY environment variable is not set");
  }
  return {
    "X-API-Key": apiKey,
    "Authorization": DTOOLS_BASIC_AUTH,
    "Content-Type": "application/json",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateProjectsResponse(data: unknown, page: number): DToolsProjectsResponse {
  if (!isRecord(data) || !Array.isArray(data.projects)) {
    throw new Error(`D-Tools API returned a malformed projects array (page ${page})`);
  }
  if (!Number.isSafeInteger(data.totalProjects) || Number(data.totalProjects) < 0) {
    throw new Error(`D-Tools API returned an invalid totalProjects count (page ${page})`);
  }
  const projects = data.projects.map((project, index) => {
    if (!isRecord(project) || typeof project.id !== "string" || project.id.trim() === "") {
      throw new Error(`D-Tools API returned a malformed project record (page ${page}, row ${index})`);
    }
    return project as unknown as DToolsProject;
  });
  if (projects.length > Number(data.totalProjects)) {
    throw new Error(`D-Tools API returned more projects than totalProjects (page ${page})`);
  }
  return {
    projects,
    totalProjects: Number(data.totalProjects),
  };
}

async function fetchDToolsProjectsPage(page: number): Promise<DToolsProjectsResponse> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);
  try {
    const params = new URLSearchParams({
      includeTotalCount: "true",
      page: String(page),
      pageSize: String(DTOOLS_PROJECT_PAGE_SIZE),
    });
    const response = await fetch(`${DTOOLS_BASE_URL}/Projects/GetProjects?${params.toString()}`, {
      method: "GET",
      headers: getHeaders(),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!response.ok) {
      // Do not persist or return the upstream response body. Some API
      // gateways echo request details, and import history is visible to
      // administrators.
      await response.text();
      throw new Error(`D-Tools API error (${response.status})`);
    }

    // D-Tools' OpenAPI contract exposes this endpoint as GetProjects
    // (ProjectLite). Opportunities are returned by the separate
    // Opportunities/GetOpportunities endpoint, so automatic sync starts from
    // this verified project-only list.
    return validateProjectsResponse(await response.json(), page);
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err.name === "AbortError") {
      throw new Error("D-Tools API request timed out (30s)");
    }
    throw err;
  }
}

export async function fetchDToolsProjects(): Promise<DToolsProject[]> {
  await assertFeatureEnabled("dtools");
  const allProjects: DToolsProject[] = [];
  const seenIds = new Set<string>();
  let page = 1;
  let response = await fetchDToolsProjectsPage(page);
  const expectedTotal = response.totalProjects;

  while (true) {
    if (response.totalProjects !== expectedTotal) {
      throw new Error("D-Tools API changed totalProjects while enumerating pages");
    }
    for (const project of response.projects) {
      if (seenIds.has(project.id)) {
        throw new Error(`D-Tools API returned duplicate project id while paging: ${project.id}`);
      }
      seenIds.add(project.id);
      allProjects.push(project);
    }

    if (allProjects.length === expectedTotal) break;
    if (response.projects.length === 0) {
      throw new Error(`D-Tools API pagination ended at ${allProjects.length} of ${expectedTotal} projects`);
    }
    page++;
    if (page > 10000) {
      throw new Error("D-Tools API pagination exceeded the safety limit");
    }
    response = await fetchDToolsProjectsPage(page);
  }

  return allProjects;
}

function validateProjectDetail(data: unknown, projectId: string): DToolsProjectDetail {
  if (!isRecord(data) || typeof data.id !== "string" || data.id !== projectId) {
    throw new Error(`D-Tools API returned malformed detail for project ${projectId}`);
  }
  // The API schema marks items nullable, but an importer cannot distinguish a
  // real empty bill of materials from a truncated/malformed payload. Require a
  // concrete array so no incomplete shell project can be committed.
  if (!Array.isArray(data.items)) {
    throw new Error(`D-Tools API detail for project ${projectId} has no valid items array`);
  }
  for (let index = 0; index < data.items.length; index++) {
    const item = data.items[index];
    if (!isRecord(item) || !Number.isSafeInteger(item.id) || typeof item.quantity !== "number") {
      throw new Error(`D-Tools API detail for project ${projectId} has malformed item ${index}`);
    }
  }
  for (const field of ["systems", "locations"]) {
    if (data[field] !== undefined && data[field] !== null && !Array.isArray(data[field])) {
      throw new Error(`D-Tools API detail for project ${projectId} has malformed ${field}`);
    }
  }
  return data as unknown as DToolsProjectDetail;
}

export async function fetchDToolsProjectDetail(projectId: string): Promise<DToolsProjectDetail | null> {
  await assertFeatureEnabled("dtools");
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(`${DTOOLS_BASE_URL}/Projects/GetProject?id=${projectId}`, {
      method: "GET",
      headers: getHeaders(),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      await response.text();
      throw new Error(`D-Tools API error (${response.status})`);
    }

    return validateProjectDetail(await response.json(), projectId);
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err.name === "AbortError") {
      throw new Error(`D-Tools API request timed out fetching project ${projectId}`);
    }
    throw err;
  }
}

export type DToolsChangeOrderLine = DToolsItem & { changeType: string | null };

export interface DToolsChangeOrder {
  id: string;
  number: string | number | null;
  name: string | null;
  state: string | null;
  items: DToolsChangeOrderLine[];
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function validateChangeOrderLine(value: unknown): DToolsChangeOrderLine | null {
  if (!isRecord(value)) return null;
  const id = value.id;
  if (!(typeof id === "number" && Number.isFinite(id)) && !(typeof id === "string" && id.trim() !== "")) {
    return null;
  }
  if (typeof value.quantity !== "number" || !Number.isFinite(value.quantity)) return null;
  return {
    ...(value as unknown as DToolsItem),
    type: typeof value.type === "string" ? value.type : "",
    changeType: optionalString(value.changeType),
  };
}

function validateChangeOrder(value: unknown): DToolsChangeOrder | null {
  if (!isRecord(value) || typeof value.id !== "string" || value.id.trim() === "") return null;
  const rawItems = Array.isArray(value.items) ? value.items : [];
  const items: DToolsChangeOrderLine[] = [];
  for (const raw of rawItems) {
    const line = validateChangeOrderLine(raw);
    if (line) items.push(line);
  }
  const number = typeof value.number === "string" || typeof value.number === "number" ? value.number : null;
  return {
    id: value.id,
    number,
    name: optionalString(value.name),
    state: optionalString(value.state),
    items,
  };
}

async function dtoolsGetJson(url: string, label: string): Promise<{ status: number; body: unknown }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: getHeaders(),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!response.ok) {
      await response.text();
      return { status: response.status, body: null };
    }
    return { status: response.status, body: await response.json() };
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err.name === "AbortError") {
      throw new Error(`D-Tools API request timed out fetching ${label}`);
    }
    throw err;
  }
}

/**
 * Lists every change order for a D-Tools project with its lines.
 * GET only. Upstream response bodies are never returned on error.
 */
export async function fetchDToolsChangeOrders(projectId: string): Promise<DToolsChangeOrder[]> {
  await assertFeatureEnabled("dtools");
  const list = await dtoolsGetJson(
    `${DTOOLS_BASE_URL}/ChangeOrders/GetChangeOrders?projectId=${encodeURIComponent(projectId)}`,
    `change orders for project ${projectId}`,
  );
  if (list.status === 404) return [];
  if (list.status < 200 || list.status >= 300) {
    throw new Error(`D-Tools API error (${list.status})`);
  }
  if (!Array.isArray(list.body)) {
    throw new Error(`D-Tools API returned a malformed change order list for project ${projectId}`);
  }

  const changeOrders: DToolsChangeOrder[] = [];
  for (const summary of list.body) {
    if (!isRecord(summary) || typeof summary.id !== "string" || summary.id.trim() === "") continue;
    const detail = await dtoolsGetJson(
      `${DTOOLS_BASE_URL}/ChangeOrders/GetChangeOrder?id=${encodeURIComponent(summary.id)}`,
      `change order ${summary.id}`,
    );
    if (detail.status < 200 || detail.status >= 300) {
      throw new Error(`D-Tools API error (${detail.status}) fetching change order ${summary.id}`);
    }
    const changeOrder = validateChangeOrder(detail.body);
    if (!changeOrder) {
      throw new Error(`D-Tools API returned a malformed change order ${summary.id}`);
    }
    changeOrders.push(changeOrder);
  }
  return changeOrders;
}

export function formatDToolsAddress(addr: DToolsAddress | null): string | null {
  if (!addr) return null;
  const parts = [
    addr.addressLine1,
    addr.addressLine2,
    [addr.city, addr.state].filter(Boolean).join(", "),
    addr.postalCode,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join("\n") : null;
}

/** D-Tools HTML to clean plain text; see formatDToolsScope. */
export function stripHtml(html: string | null): string | null {
  return formatDToolsScope(html);
}

export function isDToolsConfigured(): boolean {
  return !!process.env.DTOOLS_API_KEY;
}

export interface DToolsProductEntry {
  itemName: string;
  brand: string | null;
  model: string | null;
  partNumber: string | null;
  category: string | null;
  shortDescription: string | null;
}

let cachedProductLibrary: DToolsProductEntry[] | null = null;
let cacheTimestamp = 0;
const CACHE_TTL = 30 * 60 * 1000;

export async function fetchDToolsProductLibrary(): Promise<DToolsProductEntry[]> {
  await assertFeatureEnabled("dtools");
  if (cachedProductLibrary && Date.now() - cacheTimestamp < CACHE_TTL) {
    return cachedProductLibrary;
  }

  const projects = await fetchDToolsProjects();
  const uniqueItems = new Map<string, DToolsProductEntry>();

  for (const project of projects) {
    try {
      const detail = await fetchDToolsProjectDetail(project.id);
      if (!detail?.items) continue;

      for (const item of detail.items) {
        if (item.type === "Labor") continue;

        const itemName = item.brand && item.model
          ? `${item.brand} ${item.model}`
          : item.name;

        const key = `${(item.brand || "").toLowerCase()}|${(item.model || "").toLowerCase()}|${(item.partNumber || "").toLowerCase()}`;
        if (key === "||") continue;

        if (!uniqueItems.has(key)) {
          uniqueItems.set(key, {
            itemName,
            brand: item.brand,
            model: item.model,
            partNumber: item.partNumber,
            category: item.category ? item.category.split(">")[0].trim() : null,
            shortDescription: item.shortDescription,
          });
        }
      }
    } catch (err) {
      console.log(`DTools product library: failed to fetch project ${project.id}: ${err}`);
    }
  }

  cachedProductLibrary = Array.from(uniqueItems.values());
  cacheTimestamp = Date.now();
  console.log(`DTools product library: cached ${cachedProductLibrary.length} unique products`);
  return cachedProductLibrary;
}

export function clearProductLibraryCache(): void {
  cachedProductLibrary = null;
  cacheTimestamp = 0;
}
