// D-Tools Cloud browse/preview for proposal imports (RCK-086..RCK-088), ported as-is and read-only (plan §1):
// only GET requests. The app hardcoded the Basic credential (audit A-RCK-01); ProTech OS reads the same two
// settings the CRM's D-Tools sync uses (server/integrations/dtools.ts): DTOOLS_API_KEY (X-API-Key) and
// DTOOLS_BASIC_AUTH (the full "Basic ..." value D-Tools publishes for API callers).
import { createHash } from "node:crypto";
import { z } from "zod";
import type { ProposalRow } from "../api-zod";
import { env } from "../../env";
import { InputError } from "./proposal-common";
import { checkQuantities } from "./proposal-planner";

const BASE = "https://dtcloudapi.d-tools.cloud";
const lite = z.object({
  id: z.string().guid(), name: z.string().nullable().optional(), number: z.string().nullable().optional(),
  stage: z.string().nullable().optional(), modifiedDate: z.string().nullable().optional(),
});
const item = z.object({
  id: z.number().int(), type: z.string().nullable().optional(),
  brand: z.string().nullable().optional(), model: z.string().nullable().optional(),
  partNumber: z.string().nullable().optional(), name: z.string().nullable().optional(),
  quantity: z.number().int(), locationId: z.number().int().nullable().optional(),
  isLengthBased: z.boolean().optional(), parentId: z.number().int().nullable().optional(),
  packageId: z.number().int().nullable().optional(),
});
const detail = lite.extend({
  items: z.array(item).nullable(), locations: z.array(z.object({
    id: z.number().int(), fullName: z.string().nullable().optional(), name: z.string().nullable().optional(),
  })).nullable(),
});
export type CloudProject = z.infer<typeof lite>;
type CloudPage = { projects: CloudProject[] | null; totalProjects: number };

async function get(path: "/api/v1/Projects/GetProjects" | "/api/v1/Projects/GetProject", params: URLSearchParams): Promise<unknown> {
  const key = env().DTOOLS_API_KEY;
  const basic = env().DTOOLS_BASIC_AUTH;
  if (!key || !basic) throw new InputError("D-Tools Cloud API key is not configured on the server", 503);
  const url = new URL(path, BASE);
  url.search = params.toString();
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET", headers: { Authorization: basic, "X-API-Key": key, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new InputError("D-Tools Cloud is unreachable or timed out", 502);
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new InputError("D-Tools Cloud rejected the configured API key", 502);
    if (response.status === 404) throw new InputError("D-Tools Cloud project not found", 404);
    if (response.status === 429) throw new InputError("D-Tools Cloud rate limit reached; retry later", 503);
    throw new InputError("D-Tools Cloud request failed", 502);
  }
  if (!response.headers.get("content-type")?.toLowerCase().includes("json"))
    throw new InputError("D-Tools Cloud returned an unexpected response", 502);
  // Never read unbounded tenant responses into memory.
  const reader = response.body?.getReader();
  if (!reader) throw new InputError("D-Tools Cloud returned an empty response", 502);
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 3_000_000) {
        await reader.cancel();
        throw new InputError("D-Tools Cloud project is too large to preview", 413);
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (e) {
    if (e instanceof InputError) throw e;
    throw new InputError("D-Tools Cloud returned invalid or incomplete data", 502);
  }
}
export async function listCloudProjects(page: number, pageSize: number, search?: string) {
  const fetchPage = async (remotePage: number, remotePageSize: number): Promise<CloudPage> => {
    const params = new URLSearchParams({
      page: String(remotePage), pageSize: String(remotePageSize), includeTotalCount: "true",
    });
    if (search) params.set("search", search);
    const parsed = z.object({ projects: z.array(lite).nullable(), totalProjects: z.number().int().nonnegative() }).safeParse(
      await get("/api/v1/Projects/GetProjects", params));
    if (!parsed.success) throw new InputError("D-Tools Cloud project list schema changed", 502);
    return parsed.data;
  };
  const result = search
    ? await collectSearchedProjects(page, pageSize, search, remotePage => fetchPage(remotePage, 50))
    : await fetchPage(page, pageSize);
  return {
    projects: (result.projects ?? []).map(p => ({
      id: p.id, name: p.name || p.number || "Untitled project", number: p.number ?? null,
      stage: p.stage ?? null, modifiedDate: p.modifiedDate ?? null,
    })),
    totalProjects: result.totalProjects, page, pageSize,
  };
}
// Cloud exposes a `search` parameter, but its search semantics need not be
// name/number-only. Re-page the bounded remote result and enforce exactly the
// displayed name/number predicate before calculating *our* total and page.
export async function collectSearchedProjects(
  page: number, pageSize: number, search: string, fetchPage: (remotePage: number) => Promise<CloudPage>,
): Promise<CloudPage> {
  const matches: CloudProject[] = [];
  const term = search.trim().toLocaleLowerCase();
  let total: number | null = null;
  for (let remotePage = 1; remotePage <= 20; remotePage++) {
    const result = await fetchPage(remotePage);
    if (total === null) {
      total = result.totalProjects;
      if (total > 1000) throw new InputError("Cloud search exceeds 1,000 projects; use a more specific search", 422);
    }
    if (total !== result.totalProjects) throw new InputError("Cloud project results changed while searching; retry", 409);
    const items = result.projects ?? [];
    if (items.length > 50) throw new InputError("D-Tools Cloud returned an oversized project page", 502);
    for (const item of items) {
      if ([item.name, item.number].some(value => value?.toLocaleLowerCase().includes(term))) matches.push(item);
    }
    if (remotePage * 50 >= total) {
      if ((remotePage - 1) * 50 + items.length < total)
        throw new InputError("D-Tools Cloud returned incomplete search results; retry", 502);
      return { projects: matches.slice((page - 1) * pageSize, page * pageSize), totalProjects: matches.length };
    }
    if (items.length !== 50) throw new InputError("D-Tools Cloud returned incomplete search results; retry", 502);
  }
  throw new InputError("Cloud search exceeds 1,000 projects; use a more specific search", 422);
}
export async function previewCloudProject(projectId: string) {
  return mapCloudProject(await get("/api/v1/Projects/GetProject", new URLSearchParams({ id: projectId })), projectId);
}
export function mapCloudProject(raw: unknown, projectId: string) {
  const parsed = detail.safeParse(raw);
  if (!parsed.success || parsed.data.id.toLowerCase() !== projectId.toLowerCase())
    throw new InputError("D-Tools Cloud project detail schema changed", 502);
  const project = parsed.data;
  const locations = new Map((project.locations ?? []).map(x => [x.id, x.fullName || x.name || ""]));
  const rows: ProposalRow[] = [];
  const warnings: string[] = [];
  const excluded = { nonProduct: 0, lengthBased: 0, incomplete: 0 };
  const byId = new Map((project.items ?? []).map(x => [x.id, x]));
  let linked = 0, uncertainLink = 0;
  let missingLocations = 0;
  for (const x of project.items ?? []) {
    // Labor, packages, subscriptions, allowances and length-based products cannot
    // safely be interpreted as rack equipment or unit quantities.
    if (x.type?.toLowerCase() !== "product") { excluded.nonProduct++; continue; }
    if (x.isLengthBased) { excluded.lengthBased++; continue; }
    const model = (x.model || x.partNumber || "").trim();
    if (!model || x.quantity < 1) { excluded.incomplete++; continue; }
    if (x.parentId != null || x.packageId != null) {
      // Product children are distinct catalog lines, often physical accessories.
      // Excluding them drops rack equipment. Do not fold child quantity into its
      // parent or create an extra copy of the parent line.
      linked++;
      const parent = byId.get(x.parentId ?? x.packageId ?? -1);
      if (!parent || (parent.type === "Product" &&
        (parent.model || parent.partNumber) === model && parent.brand === x.brand))
        uncertainLink++;
    }
    if (x.locationId != null && !locations.has(x.locationId)) missingLocations++;
    if ([model, x.brand ?? "", locations.get(x.locationId ?? -1) ?? ""].some(s => s.length > 200))
      throw new InputError("Cloud equipment fields exceed the supported length", 422);
    rows.push({
      id: `cloud-${project.id}-${x.id}`, manufacturer: (x.brand ?? "").trim(),
      model, quantity: x.quantity, location: locations.get(x.locationId ?? -1) ?? "",
      deviceId: null, matchReason: x.parentId != null || x.packageId != null
        ? "Cloud linked product/add-on — verify this is a distinct physical item and review its library match"
        : "Cloud product — select or review a library match",
    });
  }
  if (excluded.nonProduct) warnings.push(`${excluded.nonProduct} non-Product items (labor, packages, allowances or subscriptions) excluded.`);
  if (linked) warnings.push(`${linked} linked child/add-on Product lines included as separate equipment; review each against its parent to avoid double-counting.`);
  if (uncertainLink) warnings.push(`${uncertainLink} linked Product lines have a missing or same-model parent; verify quantities and duplicates explicitly.`);
  if (excluded.lengthBased) warnings.push(`${excluded.lengthBased} length-based products excluded; lengths cannot safely be treated as unit quantities.`);
  if (excluded.incomplete) warnings.push(`${excluded.incomplete} products missing model/part number or positive quantity excluded.`);
  if (missingLocations) warnings.push(`${missingLocations} Cloud items referenced missing locations; verify location before planning.`);
  warnings.push("Prices ignored. Verify quantities, models, locations, matches and rack suitability before planning.");
  checkQuantities(rows);
  const fingerprint = createHash("sha256").update(JSON.stringify(rows.map(r =>
    [r.id, r.manufacturer, r.model, r.quantity, r.location]))).digest("hex");
  return { project: { id: project.id, name: project.name || project.number || "Untitled project" },
    rows, warnings, modifiedDate: project.modifiedDate ?? null, fingerprint };
}