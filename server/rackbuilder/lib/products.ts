import { rackPortEvidence } from './signal-evidence';
import { powerFields } from '@shared/rack-power';
// Only expose the physical device fields. Do not send catalog prices to technicians.
import { and, eq, inArray, or, gt, sql } from 'drizzle-orm';
import { products } from '@shared/schema';
import { db, devices, favorites } from '../db';
import { InputError } from './proposal-common';
import type { DeviceSpec } from '@shared/rackbuilder-rules';

export async function catalogProducts(ids?: string[]) {
  if (ids && !ids.length) return [];
  const rows = await db.select({
    id: products.id, manufacturerSpecs: products.manufacturerSpecs, manufacturer: products.brand, name: products.name, model: products.model, sku: products.partNumber,
    category: products.category, ru: products.rackUnits, width: products.rackWidth, rackMountable: products.rackMountable,
    depthIn: products.depthIn, weightLb: products.weightLb, watts: products.watts, btuOverride: products.btuOverride,
    poeDrawW: products.poeDrawW, poeBudgetW: products.poeBudgetW, networkPorts: products.networkPorts, outletCount: products.outletCount,
  }).from(products).where(ids ? inArray(products.id, ids) : and(eq(products.isActive, true),
    or(sql`${products.manufacturerSpecs}->'rack'->'rackUnits' is not null`, gt(products.rackUnits, 0), eq(products.rackMountable, true), gt(products.poeDrawW, 0), gt(products.networkPorts, 0), gt(products.outletCount, 0))));
  return rows.map(({ manufacturerSpecs, ...p }) => ({
    ...p, ...powerFields({ ...p, manufacturerSpecs }), ...rackPortEvidence(manufacturerSpecs),
    ru: p.ru ?? manufacturerSpecs?.rack?.rackUnits ?? null,
    depthIn: p.depthIn ?? manufacturerSpecs?.rack?.depthIn ?? null,
    weightLb: p.weightLb ?? manufacturerSpecs?.rack?.weightLb ?? null,
    networkPorts: p.networkPorts ?? manufacturerSpecs?.rack?.networkPorts ?? null,
    outletCount: p.outletCount ?? manufacturerSpecs?.rack?.outletCount ?? null,
    poeBudgetW: p.poeBudgetW ?? manufacturerSpecs?.rack?.poeBudgetW ?? null, manufacturer: p.manufacturer ?? '', model: p.sku || p.model || p.name, category: p.category ?? 'Equipment',
    width: (p.width === 'half' ? 'half' : 'full') as DeviceSpec['width'],
    aliases: [p.name, p.model, p.sku].filter((s): s is string => !!s), archived: false,
    rackMountable: p.rackMountable ?? !!(p.ru ?? manufacturerSpecs?.rack?.rackUnits),
  }));
}

export async function addFavorite(userId: string, deviceId: string) {
  const [d] = await db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, deviceId), eq(devices.archived, false)));
  if (!d) throw new InputError('Device not found', 404);
  await db.insert(favorites).values({ userId, deviceId: d.id }).onConflictDoNothing();
}
