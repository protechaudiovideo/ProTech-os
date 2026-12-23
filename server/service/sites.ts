// Client sites and their equipment register (plan 5.8; SVC-020..SVC-026). A site belongs to a customer (usually one
// per property). Its register is filled from the job's installed lines at closeout (serials, MACs, IPs from the
// Projects line) and can be added to by hand. OvrC has no API, so a site keeps a deep link; UniFi device health is
// read from the official Site Manager API (unifi.ts).
import { and, asc, eq, getTableColumns, isNull, sql } from 'drizzle-orm';
import { serviceSites, siteEquipment, type ServiceSite } from '@shared/schema';
import { splitSerialMac } from '@shared/service';
import { COUNTED_ITEM_SQL } from '@shared/projects/item-visibility';
import type { Db } from '../db';
import { conflict, notFound } from '../lib/http';
import { currentSiteProof } from '../money/handover-proof';
import { jobOr404 } from '../lifecycle/store';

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

// For joins using projects j and registered service_sites s. A stale sync must
// never imply coverage or expose a guide after the property becomes ambiguous.
export const handoverAtProperty = sql`${currentSiteProof('training')} and ${currentSiteProof('programming')}
  and ${currentSiteProof('handover')}`;
export const supportAtProperty = sql`${handoverAtProperty} and ${currentSiteProof('support')}`;
export const registeredSiteMatch = sql`s.customer_id=j.customer_id and s.archived_at is null
  and (j.property_id=s.property_id or (j.property_id is null and not exists (
    select 1 from core.properties pr where pr.customer_id=j.customer_id and not pr.is_billing and pr.id is distinct from s.property_id)))
  and not exists (select 1 from core.service_sites other where other.customer_id=j.customer_id
    and other.archived_at is null and other.id<>s.id and other.property_id is not distinct from s.property_id)`;

/** The job's site: the customer's site for the job's property, created when missing. */
export async function ensureSiteForJob(db: Db, jobId: string, userId: string | null): Promise<ServiceSite> {
  const job = await jobOr404(db, jobId);
  if (!job.customerId) throw notFound('This job has no customer, so it has no service site.');
  await db.execute(sql`select id from core.customers where id=${job.customerId} for update`);
  const [p] = (await db.execute(sql`select property_id from core.projects where id = ${jobId}`)).rows as Row[];
  const propertyWhere = p?.property_id ? sql`id = ${String(p.property_id)}` : sql`customer_id = ${job.customerId}`;
  const properties = (
    await db.execute(sql`select * from core.properties where ${propertyWhere} and customer_id=${job.customerId}`)
  ).rows as Row[];
  // A separate billing address is not a second installation address.
  const physical = properties.filter((x) => !x.is_billing);
  const candidates = physical.length ? physical : properties;
  if (candidates.length > 1 || (p?.property_id && !candidates.length))
    throw conflict('Match the project to one property first.');
  const prop = candidates[0];
  const propertyId = s(prop?.id);
  const existing = await db
    .select()
    .from(serviceSites)
    .where(and(eq(serviceSites.customerId, job.customerId), isNull(serviceSites.archivedAt)));
  const matches = existing.filter((x) => x.propertyId === propertyId);
  if (matches.length > 1 || (existing.length && !propertyId && (existing.length !== 1 || !matches.length)))
    throw conflict('Confirm the project site first.');
  const match = matches[0];
  if (match) return match;
  const [row] = await db
    .insert(serviceSites)
    .values({
      customerId: job.customerId,
      propertyId,
      name: s(prop?.label) ?? job.customerName ?? job.name,
      address: addressOf(prop),
      createdById: userId,
    })
    .returning();
  return row!;
}

/** Verified stock takes precedence for an entire tracked material line.
 * Never mix an old installed check mark with a pending room requirement. */
export async function installedLines(db: Db, jobId: string) {
  return (
    await db.execute(sql`select i.id,i.item_name,i.brand,i.model_part_sku,i.qty_required,
      coalesce(r.room,i.location) location,coalesce(c.quantity,i.qty_installed) qty_installed,
      c.id custody_id,c.replaces_id,c.serial,pc.id is not null product_check_open,
      case when c.id is null then i.serial_mac_ip end serial_mac_ip,
      case when c.id is not null then (
        select (ce.created_at at time zone 'America/New_York')::date::text from purchasing.custody_events ce
        where ce.custody_id=c.id and ce.item_id=i.id and ce.action='install' order by ce.created_at desc limit 1)
        when i.last_updated_status_1='Installed' then (i.status_1_updated_at at time zone 'America/New_York')::date::text end installed_on
    from projects.items i join projects.projects p on p.id=i.project_id and p.core_project_id=${jobId}
    left join purchasing.product_checks pc on pc.item_id=i.id and pc.resolved_at is null
    left join purchasing.room_requirements r on r.project_id=i.project_id and r.item_id=i.id and r.archived_at is null
    left join purchasing.custody c on c.requirement_id=r.id and c.state='installed'
    where coalesce(i.item_name, '') not like '[Add %' and
      (c.id is not null or (r.id is null and ${sql.raw(COUNTED_ITEM_SQL)}
        and lower(coalesce(i.last_updated_status_1,''))<>'returned' and (i.installed='Yes' or coalesce(i.qty_installed,0)>0)))
    order by i.id,c.created_at,c.id`)
  ).rows as Row[];
}

export const installationSource = (item: unknown, lot: unknown) => (lot ? 'lot/' + lot : 'item/' + item);

/** Split identities only when there is one unambiguous entry per unit.
 * A shared serial/MAC must never be assigned to several physical devices. */
function lineIdentifiers(value: string | null, units: number) {
  if (units === 1) return [splitSerialMac(value)];
  const entries = (value ?? '')
    .split(/[\r\n;|]+/)
    .map((v) => v.trim())
    .filter(Boolean);
  if (entries.length !== units) return [];
  const ids = entries.map(splitSerialMac);
  for (const key of ['serial', 'mac', 'ip'] as const) {
    const values = ids.map((record) => record[key]?.toUpperCase()).filter(Boolean);
    if (values.length !== new Set(values).size) return [];
  }
  return ids;
}

export function installedQuantity(line: Row) {
  return Number(line.qty_installed ?? 0) || Number(line.qty_required ?? 1) || 1;
}

/** Count changed source lines for existing callers, even for a three-unit line.
 * Stable unit numbers and row locks make retries idempotent. Never restore a
 * removed unit, erase a technician's edits or overwrite a replacement. */
export async function syncRegisterFromJob(db: Db, jobId: string, siteId: string) {
  return db.transaction(async (tx) => {
    const site =
      await tx.execute(sql`select s.id from core.service_sites s join core.projects j on j.customer_id=s.customer_id
      where s.id=${siteId} and s.archived_at is null and j.id=${jobId} and (j.property_id is null or j.property_id=s.property_id)
      for update of s`);
    if (!site.rowCount) throw conflict('Confirm the installation property before syncing.');
    if (
      (await tx.execute(sql`select 1 from core.site_equipment where job_id=${jobId} and site_id<>${siteId} limit 1`))
        .rowCount
    )
      throw conflict('The register is linked to another site. Check the property first.');
    const lines = await installedLines(tx, jobId);
    // A disputed legacy check mark cannot establish a new unit or supersede
    // earlier service evidence. A recorded custody installation is still physical history.
    const heldLegacy = new Set(lines.filter((line) => line.product_check_open && !line.custody_id).map((line) => line.id));
    const existing = await tx
      .select()
      .from(siteEquipment)
      .where(and(eq(siteEquipment.siteId, siteId), eq(siteEquipment.jobId, jobId)));
    // A quantity correction hides only units no longer installed. Retain
    // individual IDs, warranty evidence and replacement history on a retry.
    const counts = new Map(
      lines.map((line) => [installationSource(line.id, line.custody_id), installedQuantity(line)]),
    );
    const sources = new Map(existing.map((item) => [item.id, item]));
    const changed: string[] = [];
    const nextUnit = new Map<string, number>();
    const indexed = new Map<string, (typeof existing)[number]>();
    const replacements = new Map(existing.filter((e) => e.replacesId).map((e) => [e.replacesId, e]));
    for (const item of existing) {
      if (item.sourceItemId) {
        const key = installationSource(item.sourceItemId, item.custodyId);
        indexed.set(key + '/' + (item.custodyUnit ?? item.sourceUnit), item);
        nextUnit.set(item.sourceItemId, Math.max(nextUnit.get(item.sourceItemId) ?? 0, item.sourceUnit));
      }
      let source = item;
      while (!source.sourceItemId && source.replacesId && sources.has(source.replacesId))
        source = sources.get(source.replacesId)!;
      if (!source.sourceItemId || (!source.custodyId && heldLegacy.has(source.sourceItemId))) continue;
      const current =
        (source.custodyUnit ?? source.sourceUnit) <=
        (counts.get(installationSource(source.sourceItemId, source.custodyId)) ?? 0);
      if (current !== item.sourceCurrent) changed.push(item.id);
    }
    if (changed.length)
      await tx.execute(sql`update core.site_equipment set source_current=not source_current,updated_at=now()
      where id=any(${sql.param(changed)}::uuid[])`);
    const pending: (typeof siteEquipment.$inferInsert)[] = [];
    const added = new Set<string>(),
      updated = new Set<string>();
    for (const line of lines) {
      if (heldLegacy.has(line.id)) continue;
      const qty = installedQuantity(line);
      if (!Number.isInteger(qty) || qty < 1 || qty > 10_000)
        throw conflict('Check the installed quantity before syncing.');
      const id = String(line.id);
      const custodyId = s(line.custody_id);
      const key = installationSource(id, custodyId);
      const identifiers = custodyId
        ? [{ serial: s(line.serial), mac: null, ip: null }]
        : lineIdentifiers(s(line.serial_mac_ip), qty);
      updated.add(id);
      for (let unit = 1; unit <= qty; unit++) {
        const prior = indexed.get(key + '/' + unit);
        const ids = identifiers[unit - 1];
        if (prior) {
          if (prior.removedAt) continue;
          const serials = prior.fieldReviewed
            ? {}
            : {
                serial: ids?.serial ?? (prior.quantity > 1 ? null : prior.serial),
                mac: ids?.mac ?? (prior.quantity > 1 ? null : prior.mac),
                ip: ids?.ip ?? (prior.quantity > 1 ? null : prior.ip),
              };
          if (
            prior.quantity !== 1 ||
            Object.entries(serials).some(([key, v]) => prior[key as 'serial' | 'mac' | 'ip'] !== v)
          )
            await tx
              .update(siteEquipment)
              .set({ quantity: 1, ...serials, updatedAt: new Date() })
              .where(eq(siteEquipment.id, prior.id));
          continue;
        }
        const sourceUnit = custodyId ? (nextUnit.get(id) ?? 0) + 1 : unit;
        nextUnit.set(id, sourceUnit);
        const predecessor = line.replaces_id
          ? indexed.get(installationSource(id, line.replaces_id) + '/' + unit)
          : null;
        const previous = predecessor && replacements.get(predecessor.id);
        const source = { sourceItemId: id, sourceUnit, custodyId, custodyUnit: custodyId ? unit : null };
        if (previous) {
          if (!previous.serial || !ids?.serial || previous.serial.toLowerCase() !== ids.serial.toLowerCase())
            throw conflict('A service replacement already exists. Match its serial with the installed stock first.');
          await tx
            .update(siteEquipment)
            .set({ ...source, sourceCurrent: true, updatedAt: new Date() })
            .where(eq(siteEquipment.id, previous.id));
        } else {
          pending.push({
            siteId,
            jobId,
            ...source,
            replacesId: predecessor?.id,
            quantity: 1,
            name: s(line.item_name) ?? 'Equipment',
            brand: s(line.brand),
            model: s(line.model_part_sku),
            location: s(line.location),
            ...ids,
            installedOn: s(line.installed_on),
          });
          added.add(id);
        }
      }
    }
    for (let i = 0; i < pending.length; i += 300) await tx.insert(siteEquipment).values(pending.slice(i, i + 300));
    return { added: added.size, updated: updated.size - added.size, devicesAdded: pending.length };
  });
}

export function siteEquipmentList(db: Db, siteId: string) {
  // Keep current devices available for support, including service replacements
  // that inherit a source from a retired predecessor. No purchasing details leave this query.
  const productCheckOpen = sql<boolean>`${siteEquipment.id} in (
    with recursive held as (
      select e.id,e.job_id from core.site_equipment e join purchasing.product_checks pc on pc.item_id=e.source_item_id
      where e.site_id=${siteId} and pc.resolved_at is null
      union
      select e.id,e.job_id from core.site_equipment e join held h on h.id=e.replaces_id and h.job_id=e.job_id
      where e.site_id=${siteId} and e.source_item_id is null
    ) select id from held)`;
  return db
    .select({ ...getTableColumns(siteEquipment), productCheckOpen })
    .from(siteEquipment)
    .where(
      and(eq(siteEquipment.siteId, siteId), eq(siteEquipment.sourceCurrent, true), isNull(siteEquipment.removedAt)),
    )
    .orderBy(
      asc(siteEquipment.location),
      asc(siteEquipment.name),
      asc(siteEquipment.sourceUnit),
      asc(siteEquipment.id),
    );
}

/** Sites with their customer, equipment count, plan and open tickets. */
export async function listSites(db: Db, q?: string, limit = 300, offset = 0) {
  const like = q ? `%${q.toLowerCase()}%` : null;
  return (
    (
      await db.execute(sql`select s.*, c.display_name as customer_name,c.number as customer_number,
      (select count(*)::int from core.site_equipment e where e.site_id = s.id and e.source_current and e.removed_at is null) as equipment,
      (select count(*)::int from core.service_tickets t where t.site_id = s.id and t.status in ('new', 'scheduled', 'in_progress', 'waiting')) as open_tickets,
      (select tier from core.service_plans sp where sp.site_id = s.id and sp.status = 'active' limit 1) as plan_tier
    from core.service_sites s join core.customers c on c.id = s.customer_id
    where s.archived_at is null ${like ? sql`and (lower(s.name) like ${like} or lower(c.display_name) like ${like} or lower(coalesce(s.address, '')) like ${like})` : sql``}
    order by c.display_name, s.name, s.id limit ${limit} offset ${offset}`)
    ).rows as Row[]
  ).map((r) => ({
    id: String(r.id),
    name: String(r.name),
    address: s(r.address),
    customerId: String(r.customer_id),
    customerNumber: s(r.customer_number),
    customerName: String(r.customer_name),
    equipment: Number(r.equipment),
    openTickets: Number(r.open_tickets),
    planTier: s(r.plan_tier),
    ovrcUrl: s(r.ovrc_url),
    unifiHostId: s(r.unifi_host_id),
  }));
}

/** Job logins (labels only) and racks for the site's jobs: the register links to them. */
export async function siteLinks(db: Db, site: ServiceSite) {
  const jobs = (
    (
      await db.execute(sql`select distinct j.id, j.name from core.projects j left join core.job_closeout jc on jc.job_id=j.id where j.customer_id = ${site.customerId}
    and (j.property_id = ${site.propertyId}::uuid or (j.property_id is null and jc.register_synced->>'siteId'=${site.id})) order by j.name`)
    ).rows as Row[]
  ).map((r) => ({ id: String(r.id), name: String(r.name) }));
  const jobIds = jobs.map((j) => j.id);
  const logins = jobIds.length
    ? ((
        await db.execute(
          sql`select job_id, count(*)::int as n from core.job_logins where archived_at is null and job_id in (${sql.join(
            jobIds.map((v) => sql`${v}`),
            sql`, `,
          )}) group by job_id`,
        )
      ).rows as Row[])
    : [];
  const racks = jobIds.length
    ? ((
        await db.execute(sql`select p.core_project_id as job_id, count(*)::int as n from rackbuilder.project_racks pr join rackbuilder.projects p on p.id = pr.project_id
    where p.archived = false and p.core_project_id in (${sql.join(
      jobIds.map((v) => sql`${v}`),
      sql`, `,
    )}) group by p.core_project_id`)
      ).rows as Row[])
    : [];
  return jobs.map((j) => ({
    ...j,
    logins: Number(logins.find((l) => String(l.job_id) === j.id)?.n ?? 0),
    racks: Number(racks.find((r) => String(r.job_id) === j.id)?.n ?? 0),
  }));
}
