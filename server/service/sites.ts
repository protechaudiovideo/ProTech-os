// Client sites and their equipment register (plan 5.8; SVC-020..SVC-026). A site belongs to a customer (usually one
// per property). Its register is filled from the job's installed lines at closeout (serials, MACs, IPs from the
// Projects line) and can be added to by hand. OvrC has no API, so a site keeps a deep link; UniFi device health is
// read from the official Site Manager API (unifi.ts).
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { serviceSites, siteEquipment, type ServiceSite } from '@shared/schema';
import { splitSerialMac } from '@shared/service';
import { COUNTED_ITEM_SQL } from '@shared/projects/item-visibility';
import type { Db } from '../db';
import { conflict, notFound } from '../lib/http';
import { linkedRecords } from '../spine/links';
import { jobOr404, localDate } from '../lifecycle/store';

type Row = Record<string, unknown>;
const s = (v: unknown) => (v == null || v === '' ? null : String(v));

export async function loadSite(db: Db, id: string): Promise<ServiceSite> {
  const [row] = await db.select().from(serviceSites).where(eq(serviceSites.id, id));
  if (!row) throw notFound('No such site.');
  return row;
}

function addressOf(r: Row | undefined): string | null {
  if (!r) return null;
  const cityLine = [r.city, [r.state, r.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [r.address1, r.address2, cityLine].filter(Boolean).join(', ') || null;
}

/** The job's site: the customer's site for the job's property, created when missing. */
export async function ensureSiteForJob(db: Db, jobId: string, userId: string | null): Promise<ServiceSite> {
  const job = await jobOr404(db, jobId);
  if (!job.customerId) throw notFound('This job has no customer, so it has no service site.');
  const [p] = (await db.execute(sql`select property_id from core.projects where id = ${jobId}`)).rows as Row[];
  const propertyWhere = p?.property_id ? sql`id = ${String(p.property_id)}` : sql`customer_id = ${job.customerId}`;
  const properties = (await db.execute(sql`select * from core.properties where ${propertyWhere} and customer_id=${job.customerId}`)).rows as Row[];
  // A separate billing address is not a second installation address.
  const physical=properties.filter(x=>!x.is_billing);
  const candidates=physical.length?physical:properties;
  if (candidates.length>1 || p?.property_id && !candidates.length) throw conflict('Match the project to one property first.');
  const prop=candidates[0];
  const propertyId = s(prop?.id);
  const existing = await db.select().from(serviceSites).where(and(eq(serviceSites.customerId, job.customerId), isNull(serviceSites.archivedAt)));
  const matches=existing.filter(x=>x.propertyId===propertyId);
  if(matches.length>1 || existing.length && !propertyId && !matches.length) throw conflict('Confirm the project site first.');
  const match=matches[0];
  if (match) return match;
  const [row] = await db.insert(serviceSites).values({
    customerId: job.customerId, propertyId, name: s(prop?.label) ?? job.customerName ?? job.name, address: addressOf(prop), createdById: userId,
  }).returning();
  return row!;
}

/** Installed lines of the job's materials lists (a person confirmed them installed). */
export async function installedLines(db: Db, jobId: string) {
  const ids = (await linkedRecords(db, jobId)).projects.map((p) => p.id);
  if (!ids.length) return [];
  return (await db.execute(sql`select i.id, i.item_name, i.brand, i.model_part_sku, i.location, i.qty_required, i.qty_installed, i.installed, i.serial_mac_ip
    from projects.items i where i.project_id in (${sql.join(ids.map((v) => sql`${v}`), sql`, `)}) and ${sql.raw(COUNTED_ITEM_SQL)}
      and coalesce(i.item_name, '') not like '[Add %' and lower(coalesce(i.last_updated_status_1, '')) <> 'returned'
      and (i.installed = 'Yes' or coalesce(i.qty_installed, 0) > 0)
    order by i.location nulls last, i.item_name`)).rows as Row[];
}

/** Copies the job's installed lines into the site register (once per line; later runs update serials and MACs). */
export async function syncRegisterFromJob(db: Db, jobId: string, siteId: string): Promise<{ added: number; updated: number }> {
  const lines = await installedLines(db, jobId);
  let added = 0, updated = 0;
  for (const l of lines) {
    const ids = splitSerialMac(s(l.serial_mac_ip));
    const qty = Number(l.qty_installed ?? 0) || Number(l.qty_required ?? 1) || 1;
    const values = { name: s(l.item_name) ?? 'Item', brand: s(l.brand), model: s(l.model_part_sku), location: s(l.location), quantity: qty, serial: ids.serial, mac: ids.mac, ip: ids.ip };
    const [existing] = await db.select().from(siteEquipment).where(and(eq(siteEquipment.siteId, siteId), eq(siteEquipment.sourceItemId, String(l.id))));
    if (existing) {
      await db.update(siteEquipment).set({ ...values, serial: values.serial ?? existing.serial, mac: values.mac ?? existing.mac, ip: values.ip ?? existing.ip, updatedAt: new Date() }).where(eq(siteEquipment.id, existing.id));
      updated++;
    } else {
      await db.insert(siteEquipment).values({ siteId, jobId, sourceItemId: String(l.id), ...values, installedOn: localDate() });
      added++;
    }
  }
  return { added, updated };
}

export function siteEquipmentList(db: Db, siteId: string) {
  return db.select().from(siteEquipment).where(and(eq(siteEquipment.siteId, siteId), isNull(siteEquipment.removedAt))).orderBy(asc(siteEquipment.location), asc(siteEquipment.name));
}

/** Sites with their customer, equipment count, plan and open tickets. */
export async function listSites(db: Db, q?: string, limit = 300, offset = 0) {
  const like = q ? `%${q.toLowerCase()}%` : null;
  return ((await db.execute(sql`select s.*, c.display_name as customer_name,c.number as customer_number,
      (select count(*)::int from core.site_equipment e where e.site_id = s.id and e.removed_at is null) as equipment,
      (select count(*)::int from core.service_tickets t where t.site_id = s.id and t.status in ('new', 'scheduled', 'in_progress', 'waiting')) as open_tickets,
      (select tier from core.service_plans sp where sp.site_id = s.id and sp.status = 'active' limit 1) as plan_tier
    from core.service_sites s join core.customers c on c.id = s.customer_id
    where s.archived_at is null ${like ? sql`and (lower(s.name) like ${like} or lower(c.display_name) like ${like} or lower(coalesce(s.address, '')) like ${like})` : sql``}
    order by c.display_name, s.name, s.id limit ${limit} offset ${offset}`)).rows as Row[]).map((r) => ({
    id: String(r.id), name: String(r.name), address: s(r.address), customerId: String(r.customer_id), customerNumber:s(r.customer_number), customerName: String(r.customer_name),
    equipment: Number(r.equipment), openTickets: Number(r.open_tickets), planTier: s(r.plan_tier), ovrcUrl: s(r.ovrc_url), unifiHostId: s(r.unifi_host_id),
  }));
}

/** Job logins (labels only) and racks for the site's jobs: the register links to them. */
export async function siteLinks(db: Db, site: ServiceSite) {
  const jobs = ((await db.execute(sql`select distinct j.id, j.name from core.projects j where j.customer_id = ${site.customerId}
    and (j.property_id is null or ${site.propertyId}::uuid is null or j.property_id = ${site.propertyId}::uuid) order by j.name`)).rows as Row[]).map((r) => ({ id: String(r.id), name: String(r.name) }));
  const jobIds = jobs.map((j) => j.id);
  const logins = jobIds.length ? ((await db.execute(sql`select job_id, count(*)::int as n from core.job_logins where archived_at is null and job_id in (${sql.join(jobIds.map((v) => sql`${v}`), sql`, `)}) group by job_id`)).rows as Row[]) : [];
  const racks = jobIds.length ? ((await db.execute(sql`select p.core_project_id as job_id, count(*)::int as n from rackbuilder.project_racks pr join rackbuilder.projects p on p.id = pr.project_id
    where p.archived = false and p.core_project_id in (${sql.join(jobIds.map((v) => sql`${v}`), sql`, `)}) group by p.core_project_id`)).rows as Row[]) : [];
  return jobs.map((j) => ({
    ...j, logins: Number(logins.find((l) => String(l.job_id) === j.id)?.n ?? 0), racks: Number(racks.find((r) => String(r.job_id) === j.id)?.n ?? 0),
  }));
}
