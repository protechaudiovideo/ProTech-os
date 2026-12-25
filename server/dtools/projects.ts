// Reconcile D-Tools headers by source ID. Keep billing, materials, job workflows
// and the retired cutover completely separate from the read-only source mirror.
import { isDeepStrictEqual } from 'node:util';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { contacts, customers, projects, properties } from '@shared/schema';
import type { Db } from '../db';
import { normEmail, normName, normPhone } from '../crm/matching';
import { sha256 } from '../lib/crypto';
import { seal } from '../lib/seal';
import { decode, label, type Detail, type Row } from '../proposals/os/history-snapshot';

type Outcome = 'created' | 'updated' | 'unchanged' | 'review';
type Kind = 'client' | 'project' | 'change' | 'service';
const key = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const text = z.string().trim().nullish();
const date = text.refine(v => !v || Number.isFinite(Date.parse(v)));
const when = (v?: string | null) => v ? new Date(v) : null;
const base = z.object({ id: key, name: text, number: text, modifiedDate: date });
const address = z.object({
  name: text, addressLine1: text, addressLine2: text, city: text, state: text, postalCode: text, country: text,
});
const client = base.extend({
  type: text, isActive: z.boolean().nullish(), email: text, secondaryEmail: text,
  phone: text, mobile: text, website: text, billingAddress: address.nullish(),
  siteAddresses: z.array(address).nullish(),
  contacts: z.array(z.object({
    id: key.nullish(), name: text, firstName: text, lastName: text, title: text,
    email: text, phone: text, mobile: text, notes: text, isPrimary: z.boolean().nullish(),
  })).nullish(),
});
const project = base.extend({
  clientId: key.nullish(), systemState: text, stage: text, stageGroup: text, isArchived: z.boolean().nullish(),
  price: z.number().finite().nullish(), projectManager: text, createdDate: date, completedDate: date,
});

type Client = z.infer<typeof client>;
type Project = z.infer<typeof project>;

async function possibleDuplicate(db: Db, data: Client) {
  // Even an exact name, email or phone match is only evidence *against*
  // creating a second customer. Never use these as positive identity.
  const phones = [data.mobile, data.phone, ...(data.contacts ?? []).flatMap(c => [c.mobile, c.phone])].map(normPhone).filter(Boolean);
  const emails = [data.email, data.secondaryEmail, ...(data.contacts ?? []).map(c => c.email)].map(normEmail).filter(Boolean);
  const names = (await db.execute<{display_name: string}>(sql`
    select display_name from core.customers where merged_into_id is null and removed_at is null`)).rows;
  if (names.some(c => normName(c.display_name) === normName(data.name))) return true;
  const collision = await db.execute(sql`
    select 1 from (
      select number, email, secondary_email, phone, mobile from core.customers
      union all select null, email, null, phone, mobile from core.contacts
    ) c where number=${data.number || null}
      or lower(trim(email))=any(${sql.param(emails)}::text[])
      or lower(trim(secondary_email))=any(${sql.param(emails)}::text[])
      or right(regexp_replace(phone,'[^0-9]','','g'),10)=any(${sql.param(phones)}::text[])
      or right(regexp_replace(mobile,'[^0-9]','','g'),10)=any(${sql.param(phones)}::text[])
    limit 1`);
  return !!collision.rows.length;
}

function clientFields(data: Client) {
  const commercial = /commercial|business/i.test(data.type || '');
  return {
    displayName: data.name || undefined, number: data.number || undefined,
    kind: data.type ? commercial ? 'commercial' : 'residential' : undefined,
    companyName: commercial ? data.name || undefined : undefined,
    email: data.email || undefined, secondaryEmail: data.secondaryEmail || undefined,
    phone: data.phone || undefined, mobile: data.mobile || undefined, website: data.website || undefined,
    isActive: data.isActive ?? undefined,
  };
}

function related(data: Client) {
  // The legacy import used this address key because D-Tools provides no site ID.
  const sites = new Map<string, Omit<typeof properties.$inferInsert, 'customerId'>>();
  const people = new Map<string, Omit<typeof contacts.$inferInsert, 'customerId'>>();
  for (const a of [...(data.siteAddresses ?? []), data.billingAddress]) {
    if (!a?.addressLine1) continue;
    const hash = sha256([a.addressLine1, a.addressLine2, a.city, a.state, a.postalCode]
      .map(x => (x || '').toLowerCase()).join('|')).slice(0, 32);
    const billing = a === data.billingAddress;
    sites.set(hash, {
      dtoolsKey: hash, address1: a.addressLine1, address2: a.addressLine2 || null,
      label: a.name || (billing ? 'Billing' : 'Site'), isBilling: billing, city: a.city || null,
      state: a.state || null, postalCode: a.postalCode || null, country: a.country || null,
    });
  }
  for (const c of data.contacts ?? []) {
    if (!c.id) continue;
    people.set(c.id, {
      dtoolsId: c.id, name: c.name || [c.firstName, c.lastName].filter(Boolean).join(' ') || '(no name)',
      email: c.email || null, phone: c.phone || null, mobile: c.mobile || null, notes: c.notes || null,
      role: c.title || null, isPrimary: c.isPrimary ?? false,
    });
  }
  return { sites, people };
}

// Do not overwrite a local contact correction or an edited site address. The
// previous source snapshot is the baseline, not the current sync timestamp.
function patchFor(existing: object, next: object, baseline?: object) {
  const patch: Record<string, unknown> = {};
  let review = false;
  for (const [field, value] of Object.entries(next)) {
    if (value === undefined) continue;
    const current = Reflect.get(existing, field);
    // ProTech may deliberately display a different name or phone. Flag it
    // only if both sides changed the same field since the previous snapshot.
    if (current === value || (baseline && Reflect.get(baseline, field) === value)) continue;
    if (baseline ? Reflect.get(baseline, field) === current : current == null) patch[field] = value;
    else review = true;
  }
  return { patch, review };
}

async function syncCustomer(db: Db, d: Client, previous?: Detail): Promise<Outcome> {
  if (!d.name) return 'review';
  const [existing] = await db.select().from(customers).where(eq(customers.dtoolsId, d.id)).for('update');
  const modified = when(d.modifiedDate);
  if (existing?.mergedIntoId || existing?.removedAt) return 'unchanged';
  if (existing?.dtoolsModifiedAt && modified && existing.dtoolsModifiedAt > modified) return 'review';
  const prior = client.safeParse(previous).data;
  // Only clients with proposal activity had sealed history at cutover. An exact
  // CRM source timestamp supplies the first baseline without changing any of the
  // locally curated names, addresses or contact records on that first pass.
  if (modified && existing?.dtoolsModifiedAt?.getTime() === modified.getTime() &&
      (!prior || isDeepStrictEqual(prior, d))) return 'unchanged';
  const fields = clientFields(d);
  let changed = false;
  let review = false;
  let id: string;
  if (!existing) {
    if (await possibleDuplicate(db, d)) return 'review';
    const [row] = await db.insert(customers).values({
      ...fields, source: 'dtools', dtoolsId: d.id, displayName: d.name,
      dtoolsModifiedAt: modified, dtoolsSyncedAt: new Date(),
    }).returning({ id: customers.id });
    id = row.id;
  } else {
    id = existing.id;
    // A newer source can refresh an untouched original CRM import. For
    // hand-entered records or local edits, require the earlier source value.
    const untouched = !existing.updatedById && existing.source === 'dtools' && existing.dtoolsSyncedAt &&
      existing.updatedAt.getTime() <= existing.dtoolsSyncedAt.getTime() + 1;
    const baseline = prior ? clientFields(prior) : untouched ? existing : undefined;
    const result = patchFor(existing, fields, baseline);
    review = result.review;
    if (Object.keys(result.patch).length || (modified && modified.getTime() !== existing.dtoolsModifiedAt?.getTime())) {
      await db.update(customers).set({ ...result.patch, dtoolsModifiedAt: modified ?? existing.dtoolsModifiedAt,
        updatedAt: new Date(), dtoolsSyncedAt: new Date() }).where(eq(customers.id, id));
      changed = true;
    }
  }
  const { sites, people } = related(d);
  const earlier = prior && related(prior);
  if (sites.size) {
    const current = await db.select().from(properties).where(eq(properties.customerId, id)).for('update');
    for (const [hash, v] of sites) {
      const row = current.find(p => p.dtoolsKey === hash);
      if (!row) {
        if (current.some(p => !p.dtoolsKey && p.address1.toLowerCase() === v.address1.toLowerCase())) { review = true; continue; }
        await db.insert(properties).values({ ...v, customerId: id });
      } else {
        const result = patchFor(row, v, earlier?.sites.get(hash));
        review ||= result.review;
        if (!Object.keys(result.patch).length) continue;
        await db.update(properties).set({ ...result.patch, updatedAt: new Date() }).where(eq(properties.id, row.id));
      }
      changed = true;
    }
  }
  if (people.size) {
    const current = await db.select().from(contacts).where(eq(contacts.customerId, id)).for('update');
    for (const [key, v] of people) {
      const row = current.find(c => c.dtoolsId === key);
      if (!row) {
        if (current.some(c => !c.dtoolsId && normName(c.name) === normName(v.name))) { review = true; continue; }
        await db.insert(contacts).values({ ...v, customerId: id });
      } else {
        const result = patchFor(row, v, earlier?.people.get(key));
        review ||= result.review;
        if (!Object.keys(result.patch).length) continue;
        await db.update(contacts).set({ ...result.patch, updatedAt: new Date() }).where(eq(contacts.id, row.id));
      }
      changed = true;
    }
  }
  return review ? 'review' : !existing ? 'created' : changed ? 'updated' : 'unchanged';
}

function stateOf(d: Project, old?: string) {
  const states = [d.systemState, d.stageGroup, d.stage];
  if (d.isArchived || states.some(s => /^(archived|cancelled|canceled|declined|lost)$/i.test(s || ''))) return 'archived';
  if (d.completedDate || states.some(s => /^complete(d)?$/i.test(s || ''))) return 'completed';
  return d.systemState ? 'active' : old || 'active';
}

async function syncJob(db: Db, d: Project, clientId: string): Promise<Outcome> {
  if (!d.name && !d.number) return 'review';
  const [owner] = (await db.execute<{ id: string }>(sql`
    select live.id from core.customers c
      join core.customers live on live.id=coalesce(c.merged_into_id,c.id)
    where c.dtools_id=${clientId} and c.removed_at is null
      and live.removed_at is null and live.merged_into_id is null
    for share`)).rows;
  if (!owner) return 'review';
  const [old] = await db.select().from(projects).where(eq(projects.dtoolsId, d.id)).for('update');
  if (old?.customerId && old.customerId !== owner.id) return 'review';
  const modified = when(d.modifiedDate);
  if (modified && old?.dtoolsModifiedAt && modified < old.dtoolsModifiedAt) return 'review';
  const status = stateOf(d, old?.status);
  const values = {
    customerId: owner.id,
    name: d.name || old?.name || d.number || 'D-Tools project',
    number: d.number || old?.number || null,
    dtoolsStage: d.stage === undefined ? old?.dtoolsStage ?? null : d.stage || null,
    dtoolsStageGroup: d.stageGroup === undefined ? old?.dtoolsStageGroup ?? null : d.stageGroup || null,
    projectManager: d.projectManager === undefined ? old?.projectManager ?? null : d.projectManager || null,
    status, completedAt: d.completedDate !== undefined || status === 'active' ? when(d.completedDate) : old?.completedAt ?? null,
    dtoolsCreatedAt: when(d.createdDate) ?? old?.dtoolsCreatedAt ?? null,
    dtoolsModifiedAt: modified ?? old?.dtoolsModifiedAt ?? null,
    priceCents: d.price == null ? old?.priceCents ?? null : Math.sign(d.price) * Math.round((Math.abs(d.price) + Number.EPSILON) * 100),
  };
  if (values.priceCents !== null && !Number.isSafeInteger(values.priceCents)) return 'review';
  if (!old) {
    // An unlinked native job or existing list for a different core job is a conflict,
    // even when its displayed name or number exactly matches D-Tools.
    const collision = await db.execute(sql`
      select 1 from core.projects where number=${values.number} or
        (customer_id=${owner.id} and dtools_id is null and (
          lower(trim(name))=lower(${values.name}) or
          (status='active' and completed_at is null and ${status}='active')
        ))
      union all select 1 from projects.projects where dtools_project_id=${d.id} and core_project_id is not null
      limit 1`);
    if (collision.rows.length) return 'review';
    await db.insert(projects).values({ ...values, dtoolsId: d.id });
    return 'created';
  }
  // Stage edits can leave modifiedDate unchanged. Compare the actual header.
  if (Object.entries(values).every(([k, v]) => isDeepStrictEqual(Reflect.get(old, k), v))) return 'unchanged';
  await db.update(projects).set({ ...values, updatedAt: new Date() }).where(eq(projects.id, old.id));
  return 'updated';
}

async function mirror(db: Db, kind: Kind, raw: Detail, parent: string | null): Promise<Outcome> {
  const identity = key.safeParse(raw.id);
  if (!identity.success || (parent !== null && !key.safeParse(parent).success)) return 'review';
  const id = identity.data;
  return db.transaction(async tx => {
    const [prior] = (await tx.execute<Row & { published: boolean }>(sql`
      select * from proposals.dt_history where kind=${kind} and source_id=${id} for update`)).rows;
    // Never publish unfinished historical work or relink a source record.
    if (prior && (!prior.published || (prior.parent_id && prior.parent_id !== parent))) return 'review';
    const earlier = prior && decode(prior);
    if (earlier && Date.parse(label(earlier.modifiedDate)) > Date.parse(label(raw.modifiedDate))) return 'review';
    if (kind === 'change' || kind === 'service') {
      if (!parent) return 'review';
      const projectId = kind === 'change' ? parent : raw.projectId;
      const [linked] = (await tx.execute<{ parent_id: string | null }>(sql`
        select parent_id from proposals.dt_history where published and kind=${projectId ? 'project' : 'client'}
        and source_id=${parent} for share`)).rows;
      if (!linked || (projectId && raw.clientId && linked.parent_id !== raw.clientId)) return 'review';
    }

    let result: Outcome = 'unchanged';
    if (kind === 'client') {
      const parsed = client.safeParse(raw);
      result = parsed.success ? await syncCustomer(tx, parsed.data, earlier) : 'review';
    } else if (kind === 'project') {
      const parsed = project.safeParse(raw);
      if (!parsed.success || !parent) return 'review';
      result = await syncJob(tx, parsed.data, parent);
      // The project directory also shows published history without a core row.
      // Publishing an unresolved match would create a duplicate or display a
      // different client's name on an existing job. Keep it in sync records only.
      if (result === 'review') return result;
    }

    // These supplemental lists may not be returned by a project header refresh.
    // Keep previous data when omitted and respect an explicitly empty list.
    const copy = { ...raw };
    if (kind === 'project' && earlier) for (const field of ['timeEntries', 'purchaseOrders', 'changeOrderIds']) {
      if (!(field in copy) && field in earlier) copy[field] = earlier[field];
    }
    if (prior && prior.parent_id === parent && isDeepStrictEqual(copy, earlier)) return result;
    const number = label(copy.number) || prior?.number || '';
    const title = label(copy.name) || label(copy.clientName) || prior?.title || number || kind;
    await tx.execute(sql`insert into proposals.dt_history(kind,source_id,parent_id,title,number,payload,published)
      values (${kind},${id},${parent},${title},${number},${seal(copy)},true)
      on conflict (kind,source_id) do update set parent_id=excluded.parent_id, title=excluded.title,
        number=excluded.number, payload=excluded.payload`);
    return result === 'review' ? result : prior ? 'updated' : 'created';
  });
}

export async function applyProject(db: Db, kind: 'client' | 'project' | 'changeOrder', raw: Detail, parentId: string | null): Promise<Outcome> {
  const sourceParent = kind === 'project' ? raw.clientId : kind === 'changeOrder' ? raw.projectId : null;
  if (sourceParent && parentId && sourceParent !== parentId) return 'review';
  return mirror(db, kind === 'changeOrder' ? 'change' : kind, raw, kind === 'client' ? null : parentId || label(sourceParent) || null);
}

export async function applyService(db: Db, raw: Detail): Promise<Outcome> {
  return mirror(db, 'service', raw, label(raw.projectId) || label(raw.clientId) || null);
}
