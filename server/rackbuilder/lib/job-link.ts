import { strongFrames } from '@shared/proposal-racks';
import { roomPortEvidence } from './signal-evidence';
// A rack belongs to a job (D-42, plan 5.10). "Job" here is the ProTech OS job record (core.projects, the D-Tools
// project). Reads never link legacy racks. An editor chooses the exact job.
//  - jobsByIds()/searchJobs(): job, customer and address for headers, the home list and the job picker;
//  - jobEquipment(): the job's equipment lines from the Projects module, matched to Rack Builder devices.
import { and, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { originSpeakerSpecs } from '@shared/schema/origin';
import { customers, projects as coreProjects } from '@shared/schema';
import { items as jobItems, projects as fieldJobs } from '@shared/schema/projects';
import { projectSiteAddress } from '../../crm/project-search';
import { attachNetwork } from './network-handoff';
import { rackArtModel } from '@shared/rack-art';
import { unitKey } from '@shared/rack-inventory';
import type { RackEndpoint } from '@shared/rack-wiring';
import { projectSpeakerWires } from '@shared/speaker-wire-evidence';
import type { SpeakerWire } from '@shared/signal-types';
import type { DeviceSpec, RackType } from '@shared/rackbuilder-rules';
import { catalogProducts } from './products';
import { db, devices } from '../db';

export const normalize = (v: string | null | undefined) => (v ?? '').normalize('NFKC').trim().toLowerCase().replace(/[^a-z0-9]/g, '');

export interface JobInfo {
  id: string;
  name: string;
  number: string | null;
  status: string;
  customerId: string | null;
  customerName: string | null;
  address: string | null;
}

const jobColumns = {
  id: coreProjects.id, name: coreProjects.name, number: coreProjects.number, status: coreProjects.status,
  customerId: coreProjects.customerId, customerName: customers.displayName,
  address: projectSiteAddress,
};
const jobQuery = () => db.select(jobColumns).from(coreProjects)
  .leftJoin(customers, eq(customers.id, coreProjects.customerId));

export async function jobsByIds(ids: string[]): Promise<Map<string, JobInfo>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const rows = await jobQuery().where(inArray(coreProjects.id, unique));
  return new Map(rows.map((r) => [r.id, r]));
}

export async function getJob(id: string): Promise<JobInfo | null> {
  return (await jobsByIds([id])).get(id) ?? null;
}

// A partial search page cannot prove that a project number is unique.
export async function jobsByNumber(number: string): Promise<JobInfo[]> {
  const rows = await jobQuery().where(sql`lower(trim(${coreProjects.number})) = lower(${number.trim()})`).limit(2);
  return rows;
}

/** Job picker by job name, number, customer or assigned site. Active jobs first. */
export async function searchJobs(q: string | undefined, limit = 25, offset = 0): Promise<JobInfo[]> {
  const term = q?.trim();
  const rows = await jobQuery()
    .where(term ? or(ilike(coreProjects.name, `%${term}%`), ilike(coreProjects.number, `%${term}%`), ilike(customers.displayName, `%${term}%`), ilike(projectSiteAddress, `%${term}%`)) : undefined)
    .orderBy(sql`case when ${coreProjects.status} = 'active' then 0 else 1 end`, desc(coreProjects.createdAt), coreProjects.id)
    .limit(limit).offset(offset);
  return rows;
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
  speakerWires?: SpeakerWire[];
  lines: JobLine[];
  unmatched: number;
  endpoints: RackEndpoint[];
  enclosures: { heightU: number; type: RackType; location: string | null; included?: number }[];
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
    .where(and(isNull(fieldJobs.historyOfId),
      or(eq(fieldJobs.coreProjectId, coreProjectId), fallback && and(isNull(fieldJobs.coreProjectId), fallback))));
  const fieldJobIds = lists.filter(l => l.linked || !lists.some(x => x.linked)).map(l => l.id);
  if (!fieldJobIds.length) return result;
  const rows = await db.select({ id: jobItems.id, name: jobItems.itemName, brand: jobItems.brand, model: jobItems.modelPartSku, qty: jobItems.qtyRequired,
    description: jobItems.itemDescription, group: jobItems.group,
    category: jobItems.category, location: jobItems.location, system: jobItems.system, kind: jobItems.itemType })
    .from(jobItems).where(inArray(jobItems.projectId, fieldJobIds)).orderBy(jobItems.itemName, jobItems.location, jobItems.id);
  result.lineCount = rows.length;
  if (!rows.length) return result;
  // Resolve cable stock before excluding consumables and splitting racks by room.
  const speakerWires = projectSpeakerWires(rows);
  if (speakerWires.length) result.speakerWires = speakerWires;
  const catalog = await db.select({ id: devices.id, manufacturer: devices.manufacturer, model: devices.model, aliases: devices.aliases,
    category: devices.category, ru: devices.ru, archived: devices.archived, rackMountable: devices.rackMountable, poeDrawW: devices.poeDrawW }).from(devices);
  // Read only the technical columns from the Origin speaker library. The rack
  // can suggest a load type, but does not program a tap or an amplifier.
  const speakerRows = rows.some(r => /^(?:origin(?: acoustics)?|ambisonic(?: systems)?)$/i.test(r.brand?.trim() ?? ''))
    ? await db.select({ name:originSpeakerSpecs.name, brand:originSpeakerSpecs.manufacturer,
      impedance:originSpeakerSpecs.impedanceRaw, low:originSpeakerSpecs.hasLowZ, distributed:originSpeakerSpecs.hasHiZ,
      taps:originSpeakerSpecs.hiZTaps, sub:originSpeakerSpecs.isSubwoofer }).from(originSpeakerSpecs) : [];
  const products = await catalogProducts();
  const evidenceFor = await roomPortEvidence(rows);
  for (const r of rows) {
    if (!r.qty || r.qty < 1 || /^(labor|service|programming)$/i.test(r.kind ?? '')) continue;
    const name = r.name || r.model || 'Item';
    const text = [r.brand, r.model, name, r.category].join(' ');
    const size = text.match(/\b(\d{1,2})\s*U\b/i);
    if (size && /\b(?:floor|cabinet|wall|slide.out|freestanding|standing)\b.*\brack\b|SR-(?:FS|WM[S]?|CAB-SLIDE|CS-RACK)-/i.test(text)
      && !/patch panel|bracket|shelf|vent|blank|rack kit/i.test(text) && Number(size[1]) <= 60 && Number(size[1]) > 0) {
      const included = strongFrames.find(f => f.sku === r.model?.trim().toUpperCase() && f.u === Number(size[1]))?.included;
      for (let i=0; i<Math.min(r.qty, 20); i++) result.enclosures.push({ ...(included && { included }), heightU: Number(size[1]), type: /wall|SR-WM/i.test(text) ? 'wall' : 'floor', location: r.location });
      continue;
    }
    const library = matchDevice(r, catalog);
    const productId = matchDevice(r, products)?.id;
    const product = productId ? products.find(p => p.id === productId) : undefined;
    const d = library ?? product;
    if (!d || d.rackMountable === false) result.unmatched++;
    const rack = d && d.rackMountable !== false;
    const extender = /\b(?:baluns?|extenders?|hdbaset|eARC|HDMI|IR emitter|HDBase-T)\b/i.test(text) && !/\b(?:wire|cable|prewire|cord)\b/i.test(name);
    if (!rack && !extender && /\b(?:cable|wire|bracket|mount|license|labor|connector|cord|prewire|adapter|patch panel)\b/i.test([name,r.model].join(' '))) continue;
    // Portable power and extender pairs can live at either end of a run.
    // Keep them on the wiring review without assuming a rack position.
    const remote = /^(?:WB-250-IPW-2|B-540-EXT-70-SLIM)$/i.test(r.model?.trim() ?? '');
    if (!rack && !d && !remote && /\b(?:nvr|avr|receiver|router|amplifier|ups|pdu|wattbox|rackmount|network switch|ethernet switch|mini pc|matrix switcher|dsp|processor|clickshare|tv box|ir converter|hdbaset extender)\b/i.test(text))
      result.review.push('Confirm rack model and height for ' + name);
    if (rack && /^(?:Mini PC|X1 TV Box|ClickShare C-10)$/i.test(d.model))
      result.review.push('Confirm shelf location and chassis size for ' + name + (r.location ? ' – ' + r.location : ''));
    const speakerMatches = !rack && r.model && r.brand ? speakerRows.filter(s =>
      normalize(s.name) === normalize(r.model) && normalize(s.brand).replace(/^origin$/, 'originacoustics') === normalize(r.brand).replace(/^origin$/, 'originacoustics')) : [];
    const speaker = speakerMatches.length === 1 ? speakerMatches[0] : undefined;
    const qty = Math.min(r.qty, rack ? 300 : 500, 2000 - result.endpoints.length);
    if (qty < r.qty) result.review.push('Review the quantity of ' + name + ' (' + r.qty + ').');
    const evidence = evidenceFor(r);
    for (let i=0; i<qty; i++) result.endpoints.push({
      ...evidence,
      ...(speaker && { speaker: { impedance:speaker.impedance, low:speaker.low, distributed:speaker.distributed,
        sub:speaker.sub || /sub(?:woofer)?/i.test(speaker.name), taps:(Array.isArray(speaker.taps) ? speaker.taps : [])
          .filter(t => t && Number.isFinite(t.wattage) && typeof t.voltage === 'string')
          .map(t=>t.voltage + ' ' + t.wattage + ' W') } }),
      sourceKey: unitKey(r.id, i), sku:r.model || '', name, location: r.location, system: r.system,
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
