// Read-only import of D-Tools Cloud customers, projects and products (plan §3: D-Tools supplies
// the master customer and product lists). Runs hourly and on demand. Each run only re-reads what
// changed since the last one, and stops cleanly at a time budget so it fits in one function call;
// the next run continues where it stopped.
import { and, eq, sql } from 'drizzle-orm';
import { contacts, customers, matchReviews, products, projects, properties, syncRuns, timelineEvents } from '@shared/schema';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { dtools, DToolsError, type DtAddress, type DtClient, type DtProduct, type DtProject } from '../integrations/dtools';
import { normEmail, normPhone } from './matching';
import { visibleCustomer } from './visible';

export interface SyncCounts {
  clientsSeen: number;
  customersCreated: number;
  customersUpdated: number;
  customersUnchanged: number;
  propertiesUpserted: number;
  contactsUpserted: number;
  projectsCreated: number;
  projectsUpdated: number;
  productsCreated: number;
  productsUpdated: number;
  possibleDuplicates: number;
  finished: boolean;
}

const cents = (n?: number | null) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) : null);
const when = (s?: string | null) => (s ? new Date(s) : null);
const clean = (s?: string | null) => (s ?? '').trim() || null;

export async function runDToolsSync(db: Db, opts: { trigger: 'schedule' | 'manual'; startedById?: string; budgetMs?: number }) {
  const deadline = Date.now() + (opts.budgetMs ?? 240_000);
  const [run] = await db.insert(syncRuns).values({ source: 'dtools', trigger: opts.trigger, startedById: opts.startedById }).returning();
  const c: SyncCounts = {
    clientsSeen: 0, customersCreated: 0, customersUpdated: 0, customersUnchanged: 0, propertiesUpserted: 0, contactsUpserted: 0,
    projectsCreated: 0, projectsUpdated: 0, productsCreated: 0, productsUpdated: 0, possibleDuplicates: 0, finished: false,
  };
  const outOfTime = () => Date.now() > deadline;
  try {
    // 1. Customers. The list is cheap; the detail (addresses, contacts) is read only when changed.
    for (let page = 1; !outOfTime(); page++) {
      const { items } = await dtools.clients(page);
      for (const lite of items) {
        if (outOfTime()) break;
        c.clientsSeen++;
        const [existing] = await db.select({ id: customers.id, modified: customers.dtoolsModifiedAt }).from(customers).where(eq(customers.dtoolsId, lite.id));
        const modified = when(lite.modifiedDate);
        if (existing && modified && existing.modified && existing.modified >= modified) {
          c.customersUnchanged++;
          continue;
        }
        const detail = await dtools.client(lite.id);
        await upsertCustomer(db, detail, c, Boolean(existing));
      }
      if (items.length === 0 || items.length < 100) break;
    }
    // 2. Projects (the list has every field ProTech OS keeps).
    for (let page = 1; !outOfTime(); page++) {
      const { items } = await dtools.projects(page);
      for (const p of items) await upsertProject(db, p, c);
      if (items.length < 100) break;
    }
    // 3. Products.
    for (let page = 1; !outOfTime(); page++) {
      const { items } = await dtools.products(page);
      for (const p of items) await upsertProduct(db, p, c);
      if (items.length < 100) break;
    }
    c.finished = !outOfTime();
    c.possibleDuplicates = await flagPossibleDuplicates(db);
    await db.update(syncRuns).set({ finishedAt: new Date(), status: 'ok', counts: c }).where(eq(syncRuns.id, run!.id));
    return { runId: run!.id, counts: c };
  } catch (err) {
    // D-Tools still saying "slow down" after the retries: keep what was saved and finish next run.
    if (err instanceof DToolsError && err.status === 429) {
      c.finished = false;
      c.possibleDuplicates = await flagPossibleDuplicates(db);
      await db.update(syncRuns).set({ finishedAt: new Date(), status: 'ok', counts: c, error: 'D-Tools asked to slow down; the rest is read on the next run.' }).where(eq(syncRuns.id, run!.id));
      return { runId: run!.id, counts: c };
    }
    const message = err instanceof Error ? err.message : String(err);
    await db.update(syncRuns).set({ finishedAt: new Date(), status: 'error', counts: c, error: message.slice(0, 2000) }).where(eq(syncRuns.id, run!.id));
    throw err;
  }
}

export async function upsertCustomer(db: Db, d: DtClient, c: SyncCounts, exists: boolean) {
  const commercial = /commercial|business/i.test(d.type ?? '');
  const values = {
    kind: commercial ? 'commercial' : 'residential',
    displayName: clean(d.name) ?? '(no name in D-Tools)',
    companyName: commercial ? clean(d.name) : null,
    email: clean(d.email),
    secondaryEmail: clean(d.secondaryEmail),
    phone: clean(d.phone),
    mobile: clean(d.mobile),
    website: clean(d.website),
    number: clean(d.number),
    isActive: d.isActive !== false,
    dtoolsModifiedAt: when(d.modifiedDate),
    dtoolsSyncedAt: new Date(),
    updatedAt: new Date(),
  };
  const [row] = await db
    .insert(customers)
    .values({ ...values, dtoolsId: d.id, source: 'dtools' })
    .onConflictDoUpdate({ target: customers.dtoolsId, set: values })
    .returning({ id: customers.id });
  if (exists) c.customersUpdated++;
  else c.customersCreated++;
  const customerId = row!.id;

  const addresses: Array<{ a: DtAddress; billing: boolean }> = [
    ...(d.billingAddress ? [{ a: d.billingAddress, billing: true }] : []),
    ...(d.siteAddresses ?? []).map((a) => ({ a, billing: false })),
  ];
  for (const { a, billing } of addresses) {
    const address1 = clean(a.addressLine1);
    if (!address1) continue;
    const key = sha256([address1, a.addressLine2, a.city, a.state, a.postalCode].map((x) => (x ?? '').trim().toLowerCase()).join('|')).slice(0, 32);
    const pv = {
      label: clean(a.name) ?? (billing ? 'Billing' : 'Site'),
      address1, address2: clean(a.addressLine2), city: clean(a.city), state: clean(a.state), postalCode: clean(a.postalCode), country: clean(a.country),
      isBilling: billing, updatedAt: new Date(),
    };
    await db.insert(properties).values({ ...pv, customerId, dtoolsKey: key })
      .onConflictDoUpdate({ target: [properties.customerId, properties.dtoolsKey], set: pv });
    c.propertiesUpserted++;
  }
  for (const ct of d.contacts ?? []) {
    if (!ct.id) continue;
    const name = clean(ct.name) ?? ([ct.firstName, ct.lastName].filter(Boolean).join(' ') || '(no name)');
    const cv = { name, email: clean(ct.email), phone: clean(ct.phone), mobile: clean(ct.mobile), role: clean(ct.title), notes: clean(ct.notes), isPrimary: ct.isPrimary === true, updatedAt: new Date() };
    await db.insert(contacts).values({ ...cv, customerId, dtoolsId: ct.id })
      .onConflictDoUpdate({ target: [contacts.customerId, contacts.dtoolsId], set: cv });
    c.contactsUpserted++;
  }
}

export async function upsertProject(db: Db, p: DtProject, c: SyncCounts) {
  const [existing] = await db.select({ id: projects.id, modified: projects.dtoolsModifiedAt }).from(projects).where(eq(projects.dtoolsId, p.id));
  const modified = when(p.modifiedDate);
  if (existing && modified && existing.modified && existing.modified >= modified) return;
  const [found] = p.clientId ? await db.select({ id: customers.id, mergedIntoId: customers.mergedIntoId }).from(customers).where(eq(customers.dtoolsId, p.clientId)) : [];
  // A project on a duplicate D-Tools record belongs to the customer it was folded into.
  const customer = found ? { id: found.mergedIntoId ?? found.id } : undefined;
  // Same status rule as the Projects app's D-Tools import (feature list PRJ, D-Tools status mapping).
  const status = p.isArchived ? 'archived' : /completed/i.test(p.systemState ?? '') ? 'completed' : 'active';
  const values = {
    customerId: customer?.id ?? null,
    name: clean(p.name) ?? '(no name in D-Tools)',
    number: clean(p.number),
    status,
    dtoolsStage: clean(p.stage),
    dtoolsStageGroup: clean(p.stageGroup),
    priceCents: cents(p.price),
    projectManager: clean(p.projectManager),
    completedAt: when(p.completedDate),
    dtoolsCreatedAt: when(p.createdDate),
    dtoolsModifiedAt: modified,
    updatedAt: new Date(),
  };
  const [row] = await db.insert(projects).values({ ...values, dtoolsId: p.id }).onConflictDoUpdate({ target: projects.dtoolsId, set: values }).returning({ id: projects.id });
  if (existing) c.projectsUpdated++;
  else c.projectsCreated++;
  if (customer && p.createdDate) {
    await db
      .insert(timelineEvents)
      .values({
        customerId: customer.id, projectId: row!.id, kind: 'project', occurredAt: new Date(p.createdDate),
        title: `Project ${values.number ? `${values.number} ` : ''}${values.name} created in D-Tools`, module: 'crm', sourceRef: `dtools:project:${p.id}`,
      })
      .onConflictDoNothing();
  }
}

/**
 * One D-Tools product into the catalog. `force` re-writes it even when D-Tools did not change it (the move-out's
 * full pass); `laborTimePerHour` turns D-Tools labor item times into hours (3600: seconds, unless a dry run found
 * minutes). A product edited in ProTech OS is never written again: ProTech OS is its master from then on (D-43).
 */
export async function upsertProduct(db: Pick<Db, 'select' | 'insert'>, p: DtProduct, c: Pick<SyncCounts, 'productsCreated' | 'productsUpdated'>, opts: { force?: boolean; laborTimePerHour?: number } = {}) {
  const [existing] = await db.select({ id: products.id, modified: products.dtoolsModifiedAt, editedAt: products.editedAt }).from(products).where(eq(products.dtoolsId, p.id));
  const modified = when(p.modifiedDate);
  if (existing?.editedAt) return; // changed in ProTech OS: ProTech OS is the master for it now (D-43)
  if (!opts.force && existing && modified && existing.modified && existing.modified >= modified) return;
  const laborTime = (p.laborItems ?? []).reduce((t, l) => t + (typeof l?.time === 'number' && Number.isFinite(l.time) ? l.time : 0), 0);
  const laborHours = laborTime > 0 ? Math.round((laborTime / (opts.laborTimePerHour ?? 3600)) * 100) / 100 : null;
  const image = (p.images ?? []).find((i) => i.isDefault)?.url ?? p.images?.[0]?.url ?? null;
  const values = {
    name: clean(p.name) ?? ([p.brand, p.model].filter(Boolean).join(' ') || '(no name)'),
    brand: clean(p.brand), model: clean(p.model), partNumber: clean(p.partNumber), shortDescription: clean(p.shortDescription),
    description: clean(p.description), category: clean(p.category), supplier: clean(p.supplier), system: clean(p.system), sellUnit: clean(p.sellUnit),
    msrpCents: cents(p.msrp), unitCostCents: cents(p.unitCost), unitPriceCents: cents(p.unitPrice),
    isTaxable: p.isTaxable ?? null, isStockItem: p.isStockItem ?? null, isClientSupplied: p.isClientSupplied ?? null,
    isDiscontinued: p.isDiscontinued ?? null, isActive: p.isActive !== false, upc: clean(p.upcBarcode), imageUrl: image,
    dtoolsModifiedAt: modified, dtoolsSyncedAt: new Date(), updatedAt: new Date(),
    ...(laborHours !== null ? { laborHours } : {}),
  };
  const [written] = await db.insert(products).values({ ...values, dtoolsId: p.id }).onConflictDoUpdate({
    target: products.dtoolsId,
    set: {
      ...values,
      name: sql`case when ${products.nameOverride} then ${products.name} else excluded.name end`,
      supplier: sql`case when ${products.supplierOverride} then ${products.supplier} else excluded.supplier end`,
    },
    // Recheck ownership under the write lock. Don't carry a curated name across a changed identity.
    setWhere: sql`${products.editedAt} is null and (not ${products.nameOverride} or (
      (${products.brand} is null or lower(trim(${products.brand})) = lower(trim(excluded.brand))) and
      (${products.model} is null or lower(trim(${products.model})) = lower(trim(excluded.model))) and
      (${products.partNumber} is null or lower(trim(${products.partNumber})) = lower(trim(excluded.part_number))) and
      (${products.upc} is null or trim(${products.upc}) = trim(excluded.upc))
    ))`,
  }).returning({ id: products.id });
  if (!written) return 'review' as const;
  if (existing) c.productsUpdated++;
  else c.productsCreated++;
}

/**
 * Customers sharing an email or phone number are probably the same person entered twice. They are
 * never merged automatically: each group goes on the review list once (plan §3).
 */
export async function flagPossibleDuplicates(db: Db): Promise<number> {
  const all = await db.select({ id: customers.id, name: customers.displayName, email: customers.email, phone: customers.phone, mobile: customers.mobile }).from(customers).where(visibleCustomer());
  const groups = new Map<string, Set<string>>();
  const add = (key: string | null, id: string) => {
    if (!key) return;
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key)!.add(id);
  };
  for (const r of all) {
    add(normEmail(r.email) && `email:${normEmail(r.email)}`, r.id);
    add(normPhone(r.phone) && `phone:${normPhone(r.phone)}`, r.id);
    if (normPhone(r.mobile) !== normPhone(r.phone)) add(normPhone(r.mobile) && `phone:${normPhone(r.mobile)}`, r.id);
  }
  const byId = new Map(all.map((r) => [r.id, r]));
  let flagged = 0;
  for (const [key, ids] of groups) {
    if (ids.size < 2) continue;
    const sorted = [...ids].sort();
    const names = sorted.map((id) => byId.get(id)?.name ?? id);
    const inserted = await db
      .insert(matchReviews)
      .values({
        source: 'possible-duplicate', sourceRef: sorted.join(','), reason: 'possible_duplicate',
        label: `${names.join(' / ')} share the same ${key.startsWith('email:') ? 'email' : 'phone number'}`,
        details: { key: key.replace(/^(email|phone):/, ''), kind: key.split(':')[0], customerIds: sorted },
      })
      .onConflictDoNothing()
      .returning({ id: matchReviews.id });
    flagged += inserted.length;
  }
  return flagged;
}

export async function lastDToolsRun(db: Db) {
  const [row] = await db.select().from(syncRuns).where(and(eq(syncRuns.source, 'dtools'))).orderBy(sql`${syncRuns.startedAt} desc`).limit(1);
  return row ?? null;
}
