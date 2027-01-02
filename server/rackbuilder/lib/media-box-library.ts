// Project materials and core catalog dimensions are different sources. Keep
// the actual project line, even when a technical catalog match is ambiguous.
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { MediaBoxDoc } from '@shared/media-box';
import type { MediaBoxLibrary, MediaCatalogRow } from '@shared/media-box-api';
import { mediaBoxes as boxes, mediaBoxVersions as snapshots } from '@shared/schema/rackbuilder';
import { products } from '@shared/schema';
import { items, projects } from '@shared/schema/projects';
import { atLeast } from '@shared/modules';
import type { Db } from '../../db';
import type { Principal } from '../../access/permissions';
import { hasScope } from '../../access/middleware';
import { badRequest, conflict, forbidden, notFound } from '../../lib/http';
import { getJob, normalize } from './job-link';

const canReadItems = (p: Principal) => p.via !== 'device'
  && atLeast(p.access.projects ?? 'none', 'view') && hasScope(p, 'projects', 'view');

async function materials(db: Db, jobId: string, ids?: string[]) {
  const query = db.select({
    projectItemId: items.id, location: items.location, name: items.itemName, brand: items.brand,
    model: items.modelPartSku, quantity: items.qtyRequired, category: items.category, kind: items.itemType,
  }).from(items).innerJoin(projects, eq(items.projectId, projects.id))
    .where(and(eq(projects.coreProjectId, jobId), isNull(projects.historyOfId),
      sql`lower(coalesce(${projects.status}, '')) <> 'archived'`,
      ids && inArray(items.id, ids))).orderBy(items.location, items.itemName, items.id);
  const rows = await (ids ? query.for('share') : query);
  return rows.filter(r => (r.quantity ?? 0) > 0 &&
    !/^(labor|service|programming|fee|shipping|tax)$/i.test(r.kind?.trim() ?? '') &&
    !/^extra parts (?:&|and) materials$/i.test(r.name?.trim() ?? ''));
}

export async function mediaBoxLibrary(db: Db, p: Principal, jobId?: string): Promise<MediaBoxLibrary> {
  if (jobId && !(await getJob(jobId))) throw notFound('Job not found.');
  const rows = await db.select({
    id: products.id, name: products.name, brand: products.brand, model: products.model, partNumber: products.partNumber,
    watts: products.watts, weightLb: products.weightLb, btu: products.btuOverride, networkPorts: products.networkPorts, outlets: products.outletCount,
    category: products.category, depth: products.depthIn, productUrl: products.productUrl, specs: products.manufacturerSpecs,
  }).from(products).where(eq(products.isActive, true)).orderBy(products.brand, products.name, products.id);
  // No commercial fields. Keep only technical measurements from manufacturer evidence.
  const catalog: MediaCatalogRow[] = rows.map(({ specs, ...product }) => ({
    ...product,
    depth: product.depth ?? specs?.rack?.depthIn ?? null,
    weightLb: product.weightLb ?? specs?.rack?.weightLb ?? null,
    outlets: product.outlets ?? specs?.rack?.outletCount ?? null,
    networkPorts: product.networkPorts ?? specs?.rack?.networkPorts ?? null,
    manufacturerSpecs: specs && {
      status: specs.status, url: specs.url, dataSheetUrl: specs.dataSheetUrl, rack: specs.rack,
      fields: Object.fromEntries(Object.entries(specs.fields ?? {}).filter(([field]) =>
        /dimension|height|width|depth|size|length|measure|clearance/i.test(field)
        && !/freight|ship|packag|price|cost|wholesale|margin/i.test(field))),
    },
  }));
  if (!jobId || !canReadItems(p)) return { catalog, equipment: [] };
  const lines = await materials(db, jobId);
  const locked = await db.select({ doc: snapshots.doc }).from(boxes)
    .innerJoin(snapshots, and(eq(boxes.id, snapshots.boxId), eq(boxes.version, snapshots.version)))
    .where(and(eq(boxes.jobId, jobId), isNotNull(boxes.lockedBy)));
  const reserved = new Map<string, number[]>();
  for (const { doc } of locked) for (const { line, unit } of assignedUnits(doc).values())
    reserved.set(line, [...(reserved.get(line) ?? []), unit]);
  const byModel = new Map<string, MediaCatalogRow[]>();
  for (const product of catalog) {
    for (const key of new Set([product.partNumber, product.model, product.name].map(x => normalize(x)))) {
      if (!key) continue;
      const matches = byModel.get(key) ?? [];
      matches.push(product);
      byModel.set(key, matches);
    }
  }
  return { catalog, equipment: lines.map(line => {
    const key = normalize(line.model) || normalize(line.name);
    const candidates = byModel.get(key)?.filter(c => !line.brand || normalize(c.brand) === normalize(line.brand));
    const match = candidates?.length === 1 ? candidates[0] : undefined;
    return {
      ...match, id: match?.id ?? line.projectItemId, name: line.name || line.model || 'Equipment',
      brand: line.brand ?? match?.brand, model: line.model ?? match?.model,
      category: line.category ?? match?.category, quantity: line.quantity!, location: line.location,
      projectItemId: line.projectItemId, reserved: reserved.get(line.projectItemId) ?? [],
    };
  }) };
}

export function assignedUnits(doc: MediaBoxDoc) {
  const units = new Map<string, { line: string; unit: number; marker: string }>();
  for (const part of [doc.box, ...doc.items]) {
    if (part.sourceKey && part.projectItemId && part.sourceKey !== part.projectItemId)
      throw badRequest('The equipment references disagree.');
    const line = part.projectItemId ?? part.sourceKey;
    if (!line) continue;
    const unit = part.unit ?? 1;
    const key = JSON.stringify([line, unit]);
    if (units.has(key)) throw conflict('This equipment unit is already assigned inside the box.');
    units.set(key, { line, unit, marker: part === doc.box ? 'box' : 'part:' + part.id });
  }
  return units;
}

export async function validateBoxAssignments(db: Db, p: Principal, jobId: string, doc: MediaBoxDoc, before?: MediaBoxDoc) {
  const units = assignedUnits(doc);
  if (!canReadItems(p)) {
    const prior = before ? assignedUnits(before) : new Map<string, { marker: string }>();
    if (units.size !== prior.size || [...units].some(([key, value]) => prior.get(key)?.marker !== value.marker))
      throw forbidden('Projects access is required to change equipment assignments.');
  }
  await validateUnitsAvailable(db, jobId, [...units.values()]);
}

export async function validateIssuedUnits(db: Db, p: Principal, jobId: string, units: { line: string; unit: number }[]) {
  if (units.length && !canReadItems(p)) throw forbidden('Projects access is required to issue linked media box equipment.');
  await validateUnitsAvailable(db, jobId, units);
}

async function validateUnitsAvailable(db: Db, jobId: string, units: { line: string; unit: number }[]) {
  if (!units.length) return;
  const lines = await materials(db, jobId, [...new Set(units.map(row => row.line))]);
  const quantities = new Map(lines.map(row => [row.projectItemId, row.quantity]));
  for (const { line, unit } of units.values()) {
    if (unit > (quantities.get(line) ?? 0))
      throw conflict('A linked item is unavailable on this job. Review its project list and quantity.');
  }
}
