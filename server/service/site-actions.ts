import type { Request } from 'express';
import { z } from 'zod';
import { and, eq, sql } from 'drizzle-orm';
import { serviceSites, siteEquipment } from '@shared/schema';
import { runsService, worksTickets } from '@shared/service';
import { currentPrincipal, hasScope } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { activePlan } from './plans';
import { loadSite, siteLinks } from './sites';
import { optUrl } from './ticket-actions';
import { freeWorkSummary, listTickets } from './tickets';
import { unifiHealth } from './unifi';

export async function serviceSummary(db: Db) {
  const [counts] = (await db.execute(sql`select
    (select count(*)::int from core.service_tickets where status in ('new', 'scheduled', 'in_progress', 'waiting')) as open,
    (select count(*)::int from core.service_tickets where status in ('new', 'scheduled', 'in_progress', 'waiting') and priority in ('high', 'urgent')) as urgent,
    (select count(*)::int from core.service_plans where status = 'active') as plans,
    (select count(*)::int from core.service_sites where archived_at is null) as sites`)).rows as Array<Record<string, number>>;
  return { ...counts, freeWork: await freeWorkSummary(db, 30) };
}

export async function siteDetails(db: Db, id: string, includeHealth: boolean) {
  const site = await loadSite(db, id);
  const [customer] = (await db.execute(sql`select display_name from core.customers where id = ${site.customerId}`)).rows;
  const [jobs, tickets, plan, unifi] = await Promise.all([
    siteLinks(db, site), listTickets(db, { status: 'all', siteId: site.id }), activePlan(db, site.customerId,site.id),
    includeHealth ? unifiHealth(db, site.unifiHostId) : null,
  ]);
  return { site, customerName: String(customer?.display_name ?? ''), jobs, tickets: tickets.slice(0, 20), unifi,
    plan: plan ? { id: plan.id, tier: plan.tier, billingPeriod: plan.billingPeriod, renewalDate: plan.renewalDate } : null };
}

export const siteBody = z.object({
  customerId: z.string().uuid(), propertyId: z.string().uuid().nullable().optional(), name: z.string().trim().min(1).max(200),
  address: z.string().trim().max(500).nullable().optional(), ovrcUrl: optUrl, unifiHostId: z.string().trim().max(200).nullable().optional(), notes: z.string().trim().max(2000).nullable().optional(),
});
export const sitePatch = siteBody.omit({ customerId: true }).partial();
export const equipmentBody = z.object({
  name: z.string().trim().min(1).max(300), brand: z.string().trim().max(200).nullable().optional(), model: z.string().trim().max(200).nullable().optional(),
  location: z.string().trim().max(200).nullable().optional(), quantity: z.number().int().min(1).max(10_000).optional(),
  serial: z.string().trim().max(200).nullable().optional(), mac: z.string().trim().max(60).nullable().optional(), ip: z.string().trim().max(60).nullable().optional(),
  installedOn: z.iso.date().nullable().optional(), warrantyUntil: z.iso.date().nullable().optional(), notes: z.string().trim().max(2000).nullable().optional(),
});
export const equipmentPatch = equipmentBody.partial().extend({ removed: z.boolean().optional() });

function requireEditor(req: Request, manage: boolean) {
  const p = currentPrincipal(req);
  if (!(manage ? runsService(p) : worksTickets(p)) || !hasScope(p, 'service', 'edit')) {
    throw forbidden(manage ? 'Service management access required.' : 'Service editing access required.');
  }
  return p;
}

async function validateOwner(db: Db, customerId: string, propertyId?: string | null) {
  const owner = await db.execute(sql`select id from core.customers where id = ${customerId}
    and merged_into_id is null and removed_at is null for share`);
  if (!owner.rows.length) throw badRequest('Pick an active customer.');
  if (propertyId) {
    const property = await db.execute(sql`select id from core.properties where id = ${propertyId} and customer_id = ${customerId} for share`);
    if (!property.rows.length) throw badRequest('Pick a property belonging to this customer.');
  }
}

function editedAt(updatedAt: Date, expected?: string) {
  if (expected && updatedAt.getTime() !== Date.parse(expected)) {
    throw conflict('This record changed. Read it again before editing.', 'stale_record');
  }
  return new Date(Math.max(Date.now(), updatedAt.getTime() + 1));
}

// An MCP request UUID is also the new record's ID. A retry never inserts a second row.
export async function createSite(db: Db, req: Request, body: z.infer<typeof siteBody>, requestId?: string) {
  const p = requireEditor(req, true);
  return db.transaction(async tx => {
    await validateOwner(tx, body.customerId, body.propertyId);
    const [row] = await tx.insert(serviceSites).values({ ...body, id: requestId, ovrcUrl: body.ovrcUrl || null, createdById: p.userId })
      // Concurrent retries can hit either the primary key or the (id, customer_id) service contract index.
      .onConflictDoNothing().returning();
    if (!row) throw conflict('ID already used. Read this requestId with service_site_get before retrying.', 'site_exists');
    await audit(tx, req, { module: 'service', action: 'site.created', entity: 'service_site', entityId: row.id, after: { name: row.name } });
    return row;
  });
}

async function lockedSite(db: Db, id: string) {
  const [site] = await db.select().from(serviceSites).where(eq(serviceSites.id, id)).for('update');
  if (!site || site.archivedAt) throw notFound('No active site with this ID.');
  return site;
}

export async function editSite(db: Db, req: Request, id: string, body: z.infer<typeof sitePatch>, expected?: string) {
  requireEditor(req, true);
  if (!Object.keys(body).length) throw badRequest('Specify a site change.');
  return db.transaction(async tx => {
    const site = await lockedSite(tx, id);
    if ((body.propertyId!==undefined && body.propertyId!==site.propertyId || body.address!==undefined && body.address!==site.address) && (await tx.execute(sql`select id from core.service_contracts where site_id=${id}`)).rowCount) throw conflict('A contracted property requires agreement review before reassignment.');
    if (body.propertyId) await validateOwner(tx, site.customerId, body.propertyId);
    const [row] = await tx.update(serviceSites).set({ ...body, ovrcUrl: body.ovrcUrl === '' ? null : body.ovrcUrl,
      updatedAt: editedAt(site.updatedAt, expected) }).where(eq(serviceSites.id, id)).returning();
    await audit(tx, req, { module: 'service', action: 'site.updated', entity: 'service_site', entityId: id, after: body });
    return row!;
  });
}

export async function addEquipment(db: Db, req: Request, siteId: string, body: z.infer<typeof equipmentBody>, requestId?: string) {
  requireEditor(req, false);
  return db.transaction(async tx => {
    await lockedSite(tx, siteId);
    const [row] = await tx.insert(siteEquipment).values({ ...body, siteId, id: requestId })
      .onConflictDoNothing({ target: siteEquipment.id }).returning();
    if (!row) throw conflict('ID already used. Check service_site_equipment for this requestId before retrying.', 'equipment_exists');
    await audit(tx, req, { module: 'service', action: 'equipment.added', entity: 'service_site', entityId: siteId,
      after: { equipmentId: row.id, name: row.name } });
    return row;
  });
}

export async function editEquipment(db: Db, req: Request, siteId: string, id: string, body: z.infer<typeof equipmentPatch>, expected?: string) {
  requireEditor(req, false);
  if (!Object.keys(body).length) throw badRequest('Specify an equipment change.');
  return db.transaction(async tx => {
    await lockedSite(tx, siteId);
    const where = and(eq(siteEquipment.id, id), eq(siteEquipment.siteId, siteId));
    const [item] = await tx.select().from(siteEquipment).where(where).for('update');
    if (!item || (item.removedAt && body.removed !== false)) throw notFound('No such equipment on this site.');
    const { removed, ...rest } = body;
    const [row] = await tx.update(siteEquipment).set({ ...rest, ...(removed !== undefined ? { removedAt: removed ? new Date() : null } : {}),
      updatedAt: editedAt(item.updatedAt, expected) }).where(where).returning();
    await audit(tx, req, { module: 'service', action: removed ? 'equipment.removed' : 'equipment.updated',
      entity: 'service_site', entityId: siteId, after: { equipmentId: id, ...body } });
    return row!;
  });
}
