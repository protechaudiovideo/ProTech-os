// A rack belongs to a job (D-42, plan 5.10). "Job" here is the ProTech OS job record (core.projects, the D-Tools
// project). This file holds the three places Rack Builder reads other modules:
//  - autoLinkProjects(): links the older Rack Builder projects to their job, by D-Tools project number, else by
//    client name + address (only when exactly one job matches; the rest stay under "Not linked to a job");
//  - jobsByIds()/searchJobs(): job, customer and address for headers, the home list and the job picker;
//  - jobEquipment(): the job's equipment lines from the Projects module, matched to Rack Builder devices.
import { and, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { customers, projects as coreProjects, properties } from '@shared/schema';
import { items as jobItems, projects as fieldJobs } from '@shared/schema/projects';
import { attachNetwork } from './network-handoff';
import { rackArtModel } from '@shared/rack-art';
import { unitKey } from '@shared/rack-inventory';
import type { RackEndpoint } from '@shared/rack-wiring';
import type { DeviceSpec, RackType } from '@shared/rackbuilder-rules';
import { catalogProducts } from './products';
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

// A partial search page cannot prove that a project number is unique.
export async function jobsByNumber(number: string): Promise<JobInfo[]> {
  const rows = await jobQuery().where(sql`lower(trim(${coreProjects.number})) = lower(${number.trim()})`).limit(2);
  return rows.map(jobOut);
}

/** Job picker: by job name, number or customer; active jobs first. */
export async function searchJobs(q: string | undefined, limit = 25, offset = 0): Promise<JobInfo[]> {
  const term = q?.trim();
  const rows = await jobQuery()
    .where(term ? or(ilike(coreProjects.name, `%${term}%`), ilike(coreProjects.number, `%${term}%`), ilike(customers.displayName, `%${term}%`)) : undefined)
    .orderBy(sql`case when ${coreProjects.status} = 'active' then 0 else 1 end`, desc(coreProjects.createdAt), coreProjects.id)
    .limit(limit).offset(offset);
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
  location: string | null;
  product?: DeviceSpec;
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
 * brand wins; still ambiguous = no match. Only infer embedded models for branded, unnumbered lines.
 */
export function matchDevice(line: { name: string | null; brand: string | null; model: string | null }, catalog: CatalogRow[]): CatalogRow | null {
  const brand = normalize(line.brand);
  const name = normalize(line.name);
  const wanted = new Set([normalize(line.model), name, brand && name.startsWith(brand) ? name.slice(brand.length) : ''].filter(Boolean));
  if (!wanted.size) return null;
  const active = catalog.filter(d => !d.archived);
  const hits = active.filter(d => [d.model, ...d.aliases].some(m => {
    if (/SLXD\d+D/i.test(m) && /SLXD\d+D\+/i.test(m) !== /SLXD\d+D\+/i.test([line.model, line.name].join(' '))) return false;
    return wanted.has(normalize(m));
  }));
  if (!hits.length) {
    // Older, edited library entries can lack a current model alias. Reuse only
    // the exact active model. Never turn a support into its amplifier.
    const reference = rackArtModel(line);
    if (reference) {
      const found = active.filter(d => normalize(d.manufacturer) === normalize(reference.manufacturer)
        && normalize(d.model) === normalize(reference.model));
      if (found.length === 1) return found[0]!;
    }
    if (brand === 'elitecoreaudio' && normalize(line.model) === 'rp1ublankce' && name.endsWith('1ucustompanel'))
      return active.find(d => normalize(d.manufacturer) === 'protech' && normalize(d.model) === 'brandedpanel') ?? null;
  }
  if (!hits.length && !normalize(line.model)) {
    // Elite Core produces the custom ProTech faceplate. Reuse a saved panel
    // rather than consuming another U for an automatically generated one.
    if (name === 'elitecoreaudio1ucustompanel' || (brand === 'elitecoreaudio' && name === '1ucustompanel')) {
      return active.find(d => normalize(d.manufacturer) === 'protech' && normalize(d.model) === 'brandedpanel') ?? null;
    }
    // Some imports put the SKU inside the description. Require the complete
    // token and a compatible brand. Never promote a rack kit or a variant.
    if (!brand || /\b(?:kit|bracket|mount|stand|cable|adapter|cover|for|replacement|remote|license)\b/i.test(line.name ?? '')) return null;
    const words = (line.name ?? '').toLowerCase().split(/\s+/).map(w => w.replace(/^[([]|[),\]]$/g, ''));
    const matches = active.filter(d => {
      const maker = normalize(d.manufacturer);
      const model = d.model.toLowerCase().trim();
      return maker && (brand === maker || brand.startsWith(maker)) && model.length >= 5 &&
        /[a-z]/.test(model) && /\d/.test(model) && words.includes(model);
    });
    return matches.length === 1 ? matches[0]! : null;
  }
  if (hits.length <= 1) return hits[0] ?? null;
  const exact = hits.filter(d => brand && normalize(d.manufacturer) === brand);
  if (exact.length === 1) return exact[0]!;
  const byBrand = hits.filter((d) => brand && (normalize(d.manufacturer) === brand || normalize(d.manufacturer).startsWith(brand) || brand.startsWith(normalize(d.manufacturer))));
  return byBrand.length === 1 ? byBrand[0]! : null;
}


export interface JobEquipment {
  lines: JobLine[];
  unmatched: number;
  endpoints: RackEndpoint[];
  enclosures: { heightU: number; type: RackType; location: string | null }[];
  review: string[];
  lineCount: number;
}

export async function jobEquipment(coreProjectId: string): Promise<JobEquipment> {
  const result: JobEquipment = { lines: [], unmatched: 0, endpoints: [], enclosures: [], review: [], lineCount: 0 };
  const [job] = await db.select({ dtoolsId: coreProjects.dtoolsId, number: coreProjects.number }).from(coreProjects).where(eq(coreProjects.id, coreProjectId));
  if (!job) return result;
  const fallback = or(job.dtoolsId ? eq(fieldJobs.dtoolsProjectId, job.dtoolsId) : undefined,
    job.number ? eq(fieldJobs.dtoolsProjectNumber, job.number) : undefined);
  const lists = await db.select({ id: fieldJobs.id, linked: fieldJobs.coreProjectId }).from(fieldJobs)
    .where(or(eq(fieldJobs.coreProjectId, coreProjectId), fallback && and(isNull(fieldJobs.coreProjectId), fallback)));
  const fieldJobIds = lists.filter(l => l.linked || !lists.some(x => x.linked)).map(l => l.id);
  if (!fieldJobIds.length) return result;
  const rows = await db.select({ id: jobItems.id, name: jobItems.itemName, brand: jobItems.brand, model: jobItems.modelPartSku, qty: jobItems.qtyRequired,
    category: jobItems.category, location: jobItems.location, system: jobItems.system, kind: jobItems.itemType })
    .from(jobItems).where(inArray(jobItems.projectId, fieldJobIds)).orderBy(jobItems.itemName, jobItems.location, jobItems.id);
  result.lineCount = rows.length;
  if (!rows.length) return result;
  const catalog = await db.select({ id: devices.id, manufacturer: devices.manufacturer, model: devices.model, aliases: devices.aliases,
    category: devices.category, ru: devices.ru, archived: devices.archived, rackMountable: devices.rackMountable, poeDrawW: devices.poeDrawW }).from(devices);
  const products = await catalogProducts();
  for (const r of rows) {
    if (!r.qty || r.qty < 1 || /^(labor|service|programming)$/i.test(r.kind ?? '')) continue;
    const name = r.name || r.model || 'Item';
    const text = [r.brand, r.model, name, r.category].join(' ');
    const size = text.match(/\b(\d{1,2})\s*U\b/i);
    if (size && /\b(?:floor|cabinet|wall|slide.out|freestanding|standing)\b.*\brack\b|SR-(?:FS|WM[S]?|CAB-SLIDE|CS-RACK)-/i.test(text)
      && !/patch panel|bracket|shelf|vent|blank|rack kit/i.test(text) && Number(size[1]) <= 60 && Number(size[1]) > 0) {
      for (let i=0; i<Math.min(r.qty, 20); i++) result.enclosures.push({ heightU: Number(size[1]), type: /wall|SR-WM/i.test(text) ? 'wall' : 'floor', location: r.location });
      continue;
    }
    const library = matchDevice(r, catalog);
    const productId = matchDevice(r, products)?.id;
    const product = productId ? products.find(p => p.id === productId) : undefined;
    const d = library ?? product;
    if (!d || d.rackMountable === false) result.unmatched++;
    const rack = d && d.rackMountable !== false;
    if (!rack && /\b(?:cable|wire|bracket|mount|license|labor|connector|balun|cord|prewire|adapter|patch panel)\b/i.test([name,r.model].join(' '))) continue;
    // Portable power and extender pairs can live at either end of a run.
    // Keep them on the wiring review without assuming a rack position.
    const remote = /^(?:WB-250-IPW-2|B-540-EXT-70-SLIM)$/i.test(r.model?.trim() ?? '');
    if (!rack && !d && !remote && /\b(?:nvr|avr|receiver|router|amplifier|ups|pdu|wattbox|rackmount|network switch|ethernet switch|mini pc|matrix switcher|dsp|processor|clickshare|tv box|ir converter|hdbaset extender)\b/i.test(text))
      result.review.push('Confirm rack model and height for ' + name);
    if (rack && /^(?:Mini PC|X1 TV Box|ClickShare C-10)$/i.test(d.model))
      result.review.push('Confirm shelf location and chassis size for ' + name + (r.location ? ' – ' + r.location : ''));
    const qty = Math.min(r.qty, rack ? 300 : 500, 2000 - result.endpoints.length);
    if (qty < r.qty) result.review.push('Review the quantity of ' + name + ' (' + r.qty + ').');
    for (let i=0; i<qty; i++) result.endpoints.push({
      sourceKey: unitKey(r.id, i), name, location: r.location, system: r.system,
      model: d?.model || r.model || name, category: r.category || d?.category || null,
      manufacturer: r.brand || d?.manufacturer || null, poeDrawW: product?.poeDrawW ?? catalog.find(c => c.id === d?.id)?.poeDrawW ?? null,
    });
    if (!d || !rack || !qty) continue;
    result.lines.push({ itemId: r.id, name, location: r.location, brand: r.brand, model: r.model, qty,
      ...(!library && product ? { product } : {}),
      device: { id: d.id, manufacturer: d.manufacturer, model: d.model, category: d.category, ru: d.ru } });
  }
  await attachNetwork(db, coreProjectId, result.endpoints, result.review);
  if (result.enclosures.length > 1) result.review.push('Multiple racks specified. Confirm the equipment and network split before installation.');
  return result;
}

// Only split a job when each enclosure has a distinct room and all rack
// equipment can be assigned unambiguously. Never duplicate an endpoint.
const room = (name?: string | null) => name?.trim().toLowerCase() || '';
export function rackLocations(job: JobEquipment) {
  const locations = job.enclosures.map(e => room(e.location));
  if (locations.length < 2 || locations.length > 20 || locations.includes('') ||
      locations.some(l => l.length > 200) || new Set(locations).size !== locations.length ||
      job.lines.some(l => !locations.includes(room(l.location)))) return [];
  return job.enclosures.map(e => e.location!.trim());
}

export function equipmentInRoom(job: JobEquipment, rack: { location?: string; primary?: boolean }): JobEquipment {
  if (!rack.location) return job;
  const rooms = new Set(job.enclosures.map(e => room(e.location)));
  const belongs = (item: {location: string | null}) => room(item.location) === room(rack.location)
    || (!!rack.primary && !rooms.has(room(item.location)));
  const review = [...job.review];
  if (rack.primary && job.endpoints.some(e => !rooms.has(room(e.location))))
    review.push('Devices outside the rack rooms are assigned to this rack. Confirm cable routes.');
  return { ...job, lines: job.lines.filter(belongs), endpoints: job.endpoints.filter(belongs),
    enclosures: job.enclosures.filter(e => room(e.location) === room(rack.location)), review };
}
