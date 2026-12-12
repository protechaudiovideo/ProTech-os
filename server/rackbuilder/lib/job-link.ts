// A rack belongs to a job (D-42, plan 5.10). "Job" here is the ProTech OS job record (core.projects, the D-Tools
// project). This file holds the three places Rack Builder reads other modules:
//  - autoLinkProjects(): links the older Rack Builder projects to their job, by D-Tools project number, else by
//    client name + address (only when exactly one job matches; the rest stay under "Not linked to a job");
//  - jobsByIds()/searchJobs(): job, customer and address for headers, the home list and the job picker;
//  - jobEquipment(): the job's equipment lines from the Projects module, matched to Rack Builder devices.
import { and, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { customers, projects as coreProjects, properties } from '@shared/schema';
import { items as jobItems, projects as fieldJobs } from '@shared/schema/projects';
import { db, devices, projects } from '../db';

export const normalize = (v: string | null | undefined) => (v ?? '').normalize('NFKC').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const digits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');

export interface JobInfo {
  id: string;
  name: string;
  number: string | null;
  status: string;
  customerId: string | null;
  customerName: string | null;
  address: string | null;
}

const address = (p: { address1: string; city: string | null; state: string | null } | null) =>
  p ? [p.address1, [p.city, p.state].filter(Boolean).join(', ')].filter(Boolean).join(', ') : null;

const jobColumns = {
  id: coreProjects.id, name: coreProjects.name, number: coreProjects.number, status: coreProjects.status,
  customerId: coreProjects.customerId, customerName: customers.displayName,
  address1: properties.address1, city: properties.city, state: properties.state,
};
type JobRow = { id: string; name: string; number: string | null; status: string; customerId: string | null; customerName: string | null;
  address1: string | null; city: string | null; state: string | null };
const jobOut = (r: JobRow): JobInfo => ({
  id: r.id, name: r.name, number: r.number, status: r.status, customerId: r.customerId, customerName: r.customerName,
  address: r.address1 ? address({ address1: r.address1, city: r.city, state: r.state }) : null,
});
const jobQuery = () => db.select(jobColumns).from(coreProjects)
  .leftJoin(customers, eq(customers.id, coreProjects.customerId))
  .leftJoin(properties, eq(properties.id, coreProjects.propertyId));

export async function jobsByIds(ids: string[]): Promise<Map<string, JobInfo>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const rows = await jobQuery().where(inArray(coreProjects.id, unique));
  return new Map(rows.map((r) => [r.id, jobOut(r)]));
}

export async function getJob(id: string): Promise<JobInfo | null> {
  return (await jobsByIds([id])).get(id) ?? null;
}

/** Job picker: by job name, number or customer; active jobs first. */
export async function searchJobs(q: string | undefined, limit = 25): Promise<JobInfo[]> {
  const term = q?.trim();
  const rows = await jobQuery()
    .where(term ? or(ilike(coreProjects.name, `%${term}%`), ilike(coreProjects.number, `%${term}%`), ilike(customers.displayName, `%${term}%`)) : undefined)
    .orderBy(sql`case when ${coreProjects.status} = 'active' then 0 else 1 end`, desc(coreProjects.createdAt))
    .limit(limit);
  return rows.map(jobOut);
}

/**
 * Links Rack Builder projects that have no job yet: first by D-Tools project number (= the job's number), else by
 * client name + job address. Only an exact single match links; anything else stays unlinked for a person to pick.
 */
export async function autoLinkProjects(): Promise<number> {
  const unlinked = await db.select().from(projects).where(and(isNull(projects.coreProjectId), eq(projects.archived, false)));
  if (!unlinked.length) return 0;
  const jobs = await db.select({ id: coreProjects.id, number: coreProjects.number, customerId: coreProjects.customerId,
    propertyId: coreProjects.propertyId, customerName: customers.displayName })
    .from(coreProjects).leftJoin(customers, eq(customers.id, coreProjects.customerId));
  if (!jobs.length) return 0;
  const customerIds = [...new Set(jobs.map((j) => j.customerId).filter((v): v is string => !!v))];
  const props = customerIds.length ? await db.select().from(properties).where(inArray(properties.customerId, customerIds)) : [];
  let linked = 0;
  for (const p of unlinked) {
    let match: string | null = null;
    const num = normalize(p.dtoolsProjectNumber);
    if (num) {
      const byNumber = jobs.filter((j) => j.number && (normalize(j.number) === num || (digits(j.number) && digits(j.number) === digits(p.dtoolsProjectNumber))));
      if (byNumber.length === 1) match = byNumber[0]!.id;
    }
    if (!match && normalize(p.clientName)) {
      const where = normalize(p.jobAddress);
      const byClient = jobs.filter((j) => normalize(j.customerName) === normalize(p.clientName));
      const atAddress = byClient.filter((j) => {
        const candidates = props.filter((a) => (j.propertyId ? a.id === j.propertyId : a.customerId === j.customerId));
        return !!where && candidates.some((a) => normalize(a.address1) && where.startsWith(normalize(a.address1)));
      });
      if (atAddress.length === 1) match = atAddress[0]!.id;
      else if (!atAddress.length && byClient.length === 1 && !where) match = byClient[0]!.id;
    }
    if (!match) continue;
    const done = await db.update(projects).set({ coreProjectId: match })
      .where(and(eq(projects.id, p.id), isNull(projects.coreProjectId))).returning({ id: projects.id });
    linked += done.length;
  }
  return linked;
}

export interface JobLine {
  itemId: string;
  name: string;
  brand: string | null;
  model: string | null;
  qty: number;
  device: { id: string; manufacturer: string; model: string; category: string; ru: number | null } | null;
}

type CatalogRow = Pick<typeof devices.$inferSelect, 'id' | 'manufacturer' | 'model' | 'aliases' | 'category' | 'ru' | 'archived' | 'rackMountable'>;

/**
 * THE matching rule for job lines → Rack Builder devices (keep it in this one function). A line matches a device when
 * its model/part number or its name (with or without the brand in front) equals the device's model or one of its
 * aliases, ignoring case, spaces and punctuation; when several devices match, the one whose manufacturer is the line's
 * brand wins; still ambiguous = no match. Later: when core.products carries rack fields, extend this here.
 */
export function matchDevice(line: { name: string | null; brand: string | null; model: string | null }, catalog: CatalogRow[]): CatalogRow | null {
  const brand = normalize(line.brand);
  const name = normalize(line.name);
  const wanted = new Set([normalize(line.model), name, brand && name.startsWith(brand) ? name.slice(brand.length) : ''].filter(Boolean));
  if (!wanted.size) return null;
  const hits = catalog.filter((d) => !d.archived && [d.model, ...d.aliases].some((m) => wanted.has(normalize(m))));
  if (hits.length <= 1) return hits[0] ?? null;
  const byBrand = hits.filter((d) => brand && (normalize(d.manufacturer) === brand || normalize(d.manufacturer).startsWith(brand) || brand.startsWith(normalize(d.manufacturer))));
  return byBrand.length === 1 ? byBrand[0]! : null;
}

let fieldJobLinkColumn: Promise<boolean> | undefined;
/** Projects-module jobs may get a direct core_project_id link (data spine work); use it when the column exists. */
function hasFieldJobLink() {
  fieldJobLinkColumn ??= db.execute(sql`select 1 from information_schema.columns where table_schema = 'projects' and table_name = 'projects' and column_name = 'core_project_id'`)
    .then((r) => r.rows.length > 0).catch(() => false);
  return fieldJobLinkColumn;
}

/** The job's equipment lines (Projects module), each matched to a Rack Builder device where one fits the rule above. */
export async function jobEquipment(coreProjectId: string): Promise<{ lines: JobLine[]; unmatched: number }> {
  const [job] = await db.select({ dtoolsId: coreProjects.dtoolsId, number: coreProjects.number }).from(coreProjects).where(eq(coreProjects.id, coreProjectId));
  if (!job) return { lines: [], unmatched: 0 };
  const clauses = [];
  if (await hasFieldJobLink()) clauses.push(sql`${fieldJobs}.core_project_id = ${coreProjectId}`);
  if (job.dtoolsId) clauses.push(eq(fieldJobs.dtoolsProjectId, job.dtoolsId));
  if (job.number) clauses.push(eq(fieldJobs.dtoolsProjectNumber, job.number));
  if (!clauses.length) return { lines: [], unmatched: 0 };
  const fieldJobIds = (await db.select({ id: fieldJobs.id }).from(fieldJobs).where(or(...clauses))).map((r) => r.id);
  if (!fieldJobIds.length) return { lines: [], unmatched: 0 };
  const rows = await db.select({ id: jobItems.id, name: jobItems.itemName, brand: jobItems.brand, model: jobItems.modelPartSku, qty: jobItems.qtyRequired })
    .from(jobItems).where(inArray(jobItems.projectId, fieldJobIds)).orderBy(jobItems.itemName, jobItems.id);
  const catalog = await db.select({ id: devices.id, manufacturer: devices.manufacturer, model: devices.model, aliases: devices.aliases,
    category: devices.category, ru: devices.ru, archived: devices.archived, rackMountable: devices.rackMountable }).from(devices);
  const lines: JobLine[] = [];
  let unmatched = 0;
  for (const r of rows) {
    if (!r.qty || r.qty < 1) continue;
    const d = matchDevice(r, catalog);
    if (!d || d.rackMountable === false) { unmatched++; continue; }
    lines.push({ itemId: r.id, name: r.name ?? r.model ?? 'Item', brand: r.brand, model: r.model, qty: r.qty,
      device: { id: d.id, manufacturer: d.manufacturer, model: d.model, category: d.category, ru: d.ru } });
  }
  return { lines, unmatched };
}
