import { jobTitles } from '../crm/job-titles';
// Photos: who may do what, the list with its filters, and the changes (caption, tags, markup, move, delete).
// docs/features/photos.md PHO-0xx. No prices or money anywhere.
import { and, asc, desc, eq, gte, ilike, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { companycamProjects, customers, photos, projects, properties, type PhotoRow } from '@shared/schema';
import { archivedInvoiceClients } from '../crm/client-profiles';
import { clientWorkHistory } from '../crm/client-invoices';
import { photoAddress, photoSites } from './address';
import { visibleCustomer } from '../crm/visible';
import { isVideoType, type PhotoView } from '@shared/photos';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { hasScope } from '../access/middleware';
import { forbidden, notFound } from '../lib/http';

// ---------- Who may do what (PHO-040..045) ----------
// Jobs and customers live in Customers (CRM), so seeing a job's photos also needs Customers "view": the same
// people who can open the job hub. Technicians (Photos "edit") take photos and edit their own; project managers
// and admins (Photos "manage") edit everyone's; only admins delete and restore.

const level = (p: Principal) => p.access.photos ?? 'none';
export const canSeePhotos = (p: Principal) => atLeast(level(p), 'view') && atLeast(p.access.crm ?? 'none', 'view') && hasScope(p, 'photos', 'view');
export const canTakePhotos = (p: Principal) => canSeePhotos(p) && atLeast(level(p), 'edit') && hasScope(p, 'photos', 'edit');
export const editsAllPhotos = (p: Principal) => canTakePhotos(p) && atLeast(level(p), 'manage');
export const canEditPhoto = (p: Principal, row: Pick<PhotoRow, 'takenById' | 'deletedAt'>) =>
  !row.deletedAt && canTakePhotos(p) && (editsAllPhotos(p) || (!!row.takenById && row.takenById === p.userId));
export const canDeletePhotos = (p: Principal) => p.isAdmin && canTakePhotos(p);

export function assertSee(p: Principal) { if (!canSeePhotos(p)) throw forbidden(); }
export function assertTake(p: Principal) { if (!canTakePhotos(p)) throw forbidden('You cannot add photos.'); }

/** A photo this person may see (deleted ones only for admins); the same 404 for "missing" and "not yours". */
export async function loadVisible(db: Db, p: Principal, id: string): Promise<PhotoRow> {
  assertSee(p);
  const [row] = await db.select().from(photos).where(eq(photos.id, id));
  if (!row || (row.deletedAt && !canDeletePhotos(p))) throw notFound('That photo was not found.');
  return row;
}

export async function loadEditable(db: Db, p: Principal, id: string): Promise<PhotoRow> {
  const row = await loadVisible(db, p, id);
  if (!canEditPhoto(p, row)) throw forbidden(row.deletedAt ? 'Restore the photo first.' : 'You can only change your own photos.');
  return row;
}

// ---------- The list ----------

export interface PhotoFilters {
  jobId?: string; customerId?: string; noJob?: boolean; noCustomer?: boolean; tag?: string; takenById?: string;
  from?: string; to?: string; q?: string; deleted?: boolean; ids?: string[]; originalProjectId?: string; folderOnly?: boolean;
}

const TZ = 'America/New_York';

// Resolve the same folder for the directory, timeline, selection, counts and tags.
// An explicit move never changes the CompanyCam source used for recovery/audits.
function archiveRef(alias: 'ph' | 'photos') {
  const t = sql.identifier(alias);
  return sql`case when ${t}.folder_override is not null then ${t}.folder_override->>'archiveId'
    when ${t}.source='companycam' then ${t}.extra->'companycam'->>'projectId' end`;
}
function archiveName(alias: 'ph' | 'photos') {
  const t = sql.identifier(alias);
  return sql`case when ${t}.folder_override is not null then ${t}.folder_override->>'name'
    else ${t}.extra->'companycam'->>'projectName' end`;
}
function archiveFolder(alias: 'ph' | 'photos') {
  const t = sql.identifier(alias);
  const ref = archiveRef(alias);
  return sql`case when ${t}.job_id is null and (${ref}) ~ '^[a-zA-Z0-9_-]{1,100}$'
    and (${t}.customer_id is null or exists (
      select 1 from datamove.companycam_projects site where site.cc_id=(${ref})
        and site.customer_id=${t}.customer_id and site.job_id is null and site.note='Assigned in Photos after recovery.'
    )) then ${ref} end`;
}

export function filterConditions(f: PhotoFilters): SQL[] {
  const c: SQL[] = [f.deleted ? isNotNull(photos.deletedAt) : isNull(photos.deletedAt)];
  if (f.ids?.length) c.push(sql`${photos.id} in (${sql.join(f.ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
  if (f.jobId) c.push(eq(photos.jobId, f.jobId));
  if (f.customerId) c.push(eq(photos.customerId, f.customerId));
  if (f.noJob) c.push(isNull(photos.jobId));
  if (f.noCustomer) c.push(isNull(photos.customerId));
  if (f.originalProjectId) {
    // A stale picker must never pull back a photo that was moved or deleted. Enforce on the
    // server even when the caller did not supply noJob/noCustomer or requests the trash.
    c.push(isNull(photos.deletedAt), isNull(photos.jobId), sql`(${archiveFolder('photos')}) = ${f.originalProjectId}`);
    if (!f.customerId || !f.noJob || f.noCustomer) c.push(isNull(photos.customerId));
  } else if (f.folderOnly && f.noJob) {
    // A direct client folder and a named site can belong to the same client.
    c.push(sql`(${archiveFolder('photos')}) is null`);
  }
  if (f.tag) c.push(sql`${photos.tags} @> array[${f.tag}]::text[]`);
  if (f.takenById) c.push(eq(photos.takenById, f.takenById));
  // Days are ProTech's local days.
  if (f.from) c.push(gte(photos.takenAt, sql`(${f.from}::date)::timestamp at time zone ${TZ}`));
  if (f.to) c.push(lt(photos.takenAt, sql`(${f.to}::date + 1)::timestamp at time zone ${TZ}`));
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
    c.push(or(ilike(photos.caption, like), sql`array_to_string(${photos.tags}, ' ') ilike ${like}`)!);
  }
  return c;
}

const listColumns = { photo: photos, jobName: projects.name, customerName: customers.displayName };

export async function listPhotos(db: Db, p: Principal, f: PhotoFilters, page: { limit: number; offset: number; order?: 'newest' | 'oldest' }) {
  assertSee(p);
  if (f.deleted && !canDeletePhotos(p)) throw forbidden('Only admins see deleted photos.');
  const where = and(...filterConditions(f));
  const rows = await db.select(listColumns).from(photos)
    .leftJoin(projects, eq(projects.id, photos.jobId)).leftJoin(customers, eq(customers.id, photos.customerId))
    .where(where)
    .orderBy(page.order === 'oldest' ? asc(photos.takenAt) : desc(photos.takenAt), page.order === 'oldest' ? asc(photos.id) : desc(photos.id))
    .limit(page.limit).offset(page.offset);
  const [{ total }] = (await db.select({ total: sql<number>`count(*)::int` }).from(photos).where(where)) as [{ total: number }];
  return { photos: rows.map((r) => photoView(p, r.photo, r.jobName, r.customerName)), total: Number(total) };
}

export async function photoWithNames(db: Db, p: Principal, row: PhotoRow) {
  // The job's exact property is authoritative. Never guess from a customer's other sites.
  // Imported photos may also have a saved CompanyCam site. Reject it after a move to a different job or customer.
  const [names] = await db.select({
    jobName: projects.name, customerName: customers.displayName,
    site: {
      address1: properties.address1, address2: properties.address2, city: properties.city,
      state: properties.state, postalCode: properties.postalCode,
    },
    imported: companycamProjects.address, reviewedSite: companycamProjects.photoFolder,
  }).from(photos)
    .leftJoin(projects, eq(projects.id, photos.jobId))
    .leftJoin(customers, eq(customers.id, photos.customerId))
    .leftJoin(properties, and(eq(properties.id, projects.propertyId), eq(properties.customerId, projects.customerId)))
    .leftJoin(companycamProjects, and(
      eq(companycamProjects.ccId, archiveRef('photos')),
      sql`${companycamProjects.jobId} is not distinct from ${photos.jobId}`,
      sql`${companycamProjects.customerId} is not distinct from ${photos.customerId}`,
      or(isNotNull(photos.jobId), isNotNull(photos.customerId), isNotNull(companycamProjects.photoFolder)),
    ))
    .where(eq(photos.id, row.id));
  return {
    ...photoView(p, row, names?.jobName ?? null, names?.customerName ?? null),
    streetAddress: photoAddress(names?.site, !row.jobId && names?.reviewedSite?.site
      ? { street_address_1:names.reviewedSite.site } : names?.imported),
    markup: row.markup ?? null, extra: publicExtra(row.extra),
  };
}

/** Only harmless importer details are shown (CompanyCam comments and the like). */
function publicExtra(extra: Record<string, unknown> | null) {
  if (!extra) return {};
  const out: Record<string, unknown> = {};
  for (const k of ['comments', 'companycamProject', 'description']) if (k in extra) out[k] = extra[k];
  return out;
}

const v = (fileId: string | null) => (fileId ? `?v=${fileId.slice(0, 8)}` : '');

// A reviewed CompanyCam master may be larger than the app's camera-roll
// import. Keep the app file and every existing URL intact. Both download paths
// independently require normal photo visibility and matching file ownership.
export function sourceOriginal(r: PhotoRow): string | null {
  if (r.source !== 'app' || isVideoType(r.extra?.videoType)) return null;
  const meta = r.extra?.companycam;
  if (!meta || typeof meta !== 'object' || !('alternateOriginalFileId' in meta)) return null;
  const id = meta.alternateOriginalFileId;
  return typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) && id !== r.originalFileId ? id : null;
}

export function photoView(p: Principal, r: PhotoRow, jobName: string | null, customerName: string | null): PhotoView {
  const base = `/api/photos/${r.id}/image`;
  const master = sourceOriginal(r);
  return {
    id: r.id, jobId: r.jobId, jobName, customerId: r.customerId, customerName,
    takenAt: r.takenAt.toISOString(), takenById: r.takenById, takenByName: r.takenByName,
    caption: r.caption, tags: r.tags ?? [], lat: r.lat, lng: r.lng, source: r.source as PhotoView['source'],
    width: r.width, height: r.height, hasMarkup: !!r.annotatedFileId, deletedAt: r.deletedAt?.toISOString() ?? null,
    canEdit: canEditPhoto(p, r),
    ...(isVideoType(r.extra?.videoType) && {
      videoType: r.extra.videoType,
      durationMs: typeof r.extra.durationMs === 'number' ? r.extra.durationMs : undefined,
    }),
    urls: {
      thumb: `${base}/thumb${v(r.thumbFileId ?? r.displayFileId ?? r.originalFileId)}`,
      display: `${base}/display${v(r.displayFileId ?? r.originalFileId)}`,
      original: master ? `${base}/companycam${v(master)}` : `${base}/original${v(r.originalFileId)}`,
      ...(master && { appOriginal: `${base}/original${v(r.originalFileId)}` }),
      annotated: r.annotatedFileId ? `${base}/annotated${v(r.annotatedFileId)}` : null,
    },
  };
}

/** The file behind each copy; a missing smaller copy falls back to the next bigger one. */
export function fileFor(r: PhotoRow, variant: 'thumb' | 'display' | 'original' | 'annotated'): string | null {
  switch (variant) {
    case 'thumb': return r.thumbFileId ?? r.displayFileId ?? r.originalFileId;
    case 'display': return r.displayFileId ?? r.originalFileId;
    case 'original': return r.originalFileId;
    case 'annotated': return r.annotatedFileId;
  }
}

// ---------- Filters' choices ----------

// Only expose a source name, ID and live count on Unassigned. Do not serialize the
// importer metadata, which also holds signed URLs, or match a folder by name.
async function originalProjects(db: Db) {
  const groups = await db.execute<{ id: string; name: string | null; count: number }>(sql`
    select ${archiveFolder('ph')} as id,
      max(nullif(btrim(${archiveName('ph')}), '')) as name, count(*)::int as count
    from core.photos ph
    where deleted_at is null and job_id is null and customer_id is null and (${archiveFolder('ph')}) is not null
    group by 1 order by 2, 1`);
  return groups.rows.map(({ id, name, count }) => ({
    id, name: name && !/(?:https?:|www\.|\/\/)/i.test(name) ? name.slice(0, 300) : 'Unnamed project', count,
  }));
}

export async function facets(db: Db, p: Principal, f: Pick<PhotoFilters, 'customerId' | 'jobId' | 'noJob' | 'noCustomer' | 'originalProjectId' | 'folderOnly'> = {}) {
  assertSee(p);
  const scope = and(...filterConditions(f));
  const [jobs, custs, tags, people, originals] = await Promise.all([
    db.select({ id: projects.id, name: projects.name, customerName: customers.displayName, count: sql<number>`count(*)::int`, last: sql<Date>`max(${photos.takenAt})` })
      .from(photos).innerJoin(projects, eq(projects.id, photos.jobId)).leftJoin(customers, eq(customers.id, projects.customerId))
      .where(scope).groupBy(projects.id, projects.name, customers.displayName).orderBy(sql`max(${photos.takenAt}) desc`).limit(300),
    db.select({ id: customers.id, name: customers.displayName, count: sql<number>`count(*)::int` })
      .from(photos).innerJoin(customers, eq(customers.id, photos.customerId)).where(scope).groupBy(customers.id, customers.displayName).orderBy(asc(customers.displayName)).limit(300),
    db.execute(sql`select t as tag, count(*)::int as count from core.photos, unnest(tags) t where ${scope}
      group by t order by count(*) desc, t limit 200`),
    db.select({ id: photos.takenById, name: sql<string>`max(${photos.takenByName})`, count: sql<number>`count(*)::int` })
      .from(photos).where(and(scope, isNotNull(photos.takenById))).groupBy(photos.takenById).orderBy(sql`max(${photos.takenByName})`),
    f.noJob && f.noCustomer && !f.customerId && !f.jobId ? originalProjects(db) : undefined,
  ]);
  return {
    ...(originals && { originalProjects: originals }),
    jobs: jobs.map((j) => ({ id: j.id, name: j.name, customerName: j.customerName, count: Number(j.count) })),
    customers: custs.map((c) => ({ id: c.id, name: c.name, count: Number(c.count) })),
    tags: (tags.rows as Array<{ tag: string; count: number }>).map((t) => ({ tag: t.tag, count: Number(t.count) })),
    people: people.map((x) => ({ id: x.id!, name: x.name ?? 'Unknown', count: Number(x.count) })),
  };
}

/** Jobs for the "Take photos" picker: recent ones for this person first, then active jobs; or a search. */
export async function pickerJobs(db: Db, p: Principal, q?: string, customerId?: string) {
  assertTake(p);
  const cols = sql`p.id, p.name, p.number, p.customer_id, c.display_name as customer_name`;
  if (customerId) {
    const rows = (await db.execute(sql`select ${cols} from core.projects p left join core.customers c on c.id = p.customer_id
      where p.customer_id = ${customerId}::uuid order by (p.status = 'active') desc, p.updated_at desc limit 100`)).rows;
    return rows.map((r) => pickerRow(r, false));
  }
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
    const rows = (await db.execute(sql`select ${cols} from core.projects p left join core.customers c on c.id = p.customer_id
      where p.name ilike ${like} or p.number ilike ${like} or c.display_name ilike ${like}
      order by (p.status = 'active') desc, p.updated_at desc limit 30`)).rows;
    return rows.map((r) => pickerRow(r, false));
  }
  // Recent: jobs this person photographed lately, and jobs they are crewed on around today.
  const recent = (await db.execute(sql`select ${cols}, greatest(
        (select max(ph.created_at) from core.photos ph where ph.job_id = p.id and ph.taken_by_id = ${p.userId}::uuid and ph.created_at > now() - interval '60 days'),
        (select case when l.install_start is not null and l.install_start <= current_date + 7 and coalesce(l.install_end, l.install_start) >= current_date - 7 then now() end
           from core.job_lifecycle l where l.job_id = p.id and ${p.userId}::uuid = any(l.crew_user_ids))
      ) as recent_at
    from core.projects p left join core.customers c on c.id = p.customer_id
    where exists (select 1 from core.photos ph where ph.job_id = p.id and ph.taken_by_id = ${p.userId}::uuid and ph.created_at > now() - interval '60 days')
       or exists (select 1 from core.job_lifecycle l where l.job_id = p.id and ${p.userId}::uuid = any(l.crew_user_ids)
                  and l.install_start is not null and l.install_start <= current_date + 7 and coalesce(l.install_end, l.install_start) >= current_date - 7)
    order by recent_at desc nulls last limit 8`)).rows;
  const seen = new Set(recent.map((r) => String(r.id)));
  const active = (await db.execute(sql`select ${cols} from core.projects p left join core.customers c on c.id = p.customer_id
    where p.status = 'active' order by p.updated_at desc limit 40`)).rows.filter((r) => !seen.has(String(r.id)));
  return [...recent.map((r) => pickerRow(r, true)), ...active.map((r) => pickerRow(r, false))];
}

function pickerRow(r: Record<string, unknown>, recent: boolean) {
  return { id: String(r.id), name: String(r.name), number: (r.number as string | null) ?? null, customerId: (r.customer_id as string | null) ?? null, customerName: (r.customer_name as string | null) ?? null, recent };
}

/** Counts for the job and customer tabs. */
export async function countPhotos(db: Db, f: { jobId?: string; customerId?: string }) {
  const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(photos)
    .where(and(isNull(photos.deletedAt), f.jobId ? eq(photos.jobId, f.jobId) : undefined, f.customerId ? eq(photos.customerId, f.customerId) : undefined))) as [{ n: number }];
  return Number(n);
}

// ---------- Projects (PHO-100..105): the Photos home, organised like CompanyCam ----------
// A "project" is a job (core.projects) with its photos; photos on a customer with no job are grouped per customer
// (CompanyCam projects the importer could only match to a customer land there), and the rare photo with neither is
// "Unassigned". Each has its cover (newest photo), name, customer, address, photo count and last photo time.

export type PhotoProjectKind = 'job' | 'customer' | 'none' | 'archive';
export interface PhotoProject {
  displayProjectName?: string;
  key: string; kind: PhotoProjectKind; id: string | null;
  jobId: string | null; customerId: string | null;
  name: string; number: string | null; customerName: string | null; address: string | null; status: string | null;
  count: number; lastAt: string | null; coverId: string | null; cover: string | null;
}
export interface ProjectListOptions {
  q?: string; sort?: 'recent' | 'name' | 'count'; scope?: 'all' | 'worked' | 'consultations' | 'company' | 'clients';
  limit?: number; offset?: number; only?: { kind: PhotoProjectKind; id: string | null };
}

// A confirmed work record, verified project or invoice covers every folder belonging to that
// client. Only use durable source links, never names, proposals or manual numbers.
async function workFilter(db: Db, worked: boolean) {
  const { rows } = await db.execute<{ id: string; known: boolean }>(sql`
    with owners as (
      select distinct case when ph.job_id is null then ph.customer_id else pj.customer_id end as id
      from core.photos ph left join core.projects pj on pj.id = ph.job_id
      where ph.deleted_at is null
    ), evidence as (
      select customer_id from core.photo_work_confirmations
      union all
      -- D-Tools jobs can exist in CRM, a linked materials list or just the
      -- published Proposals history. The source client ID takes precedence.
      select p.customer_id from core.projects p
      where nullif(trim(p.dtools_id), '') is not null
        or exists (select 1 from projects.projects m where m.core_project_id = p.id
                   and nullif(trim(m.dtools_project_id), '') is not null)
      union all
      select coalesce(source.id, pc.customer_id)
      from proposals.dt_history h
      left join core.customers source on source.dtools_id = h.parent_id
      left join proposals.dt_history client on client.kind = 'client' and client.published
        and client.source_id = h.parent_id
      left join proposals.clients pc on pc.id = client.local_id and pc.tenant_id = 'protech'
      where h.kind = 'project' and h.published and nullif(trim(h.parent_id), '') is not null
      union all
      -- A ProTech invoice counts only once linked to an actual QuickBooks invoice.
      select coalesce(i.customer_id, j.customer_id)
      from core.invoices i
      join core.accounting_links l on l.local_type = 'invoice' and l.local_id = i.id::text
        and l.qbo_type = 'Invoice' and l.state = 'active' and nullif(trim(l.qbo_id), '') is not null
      left join core.projects j on j.id = i.job_id
      where i.amount_cents > 0 and i.status not in ('draft', 'void') and i.voided_at is null
    ), known as (
      select distinct coalesce(c.merged_into_id, c.id) as id
      from evidence e join core.customers c on c.id = e.customer_id
    )
    select o.id, k.id is not null as known
    from owners o join core.customers c on c.id = o.id left join known k on k.id = o.id
    where c.merged_into_id is null and c.removed_at is null order by o.id`);
  const candidates = rows.filter(r => !r.known).map(r => r.id);
  const { billed, unreadable } = await archivedInvoiceClients(db, candidates);
  const history = await clientWorkHistory(db, candidates.filter(id => !billed.has(id)));
  for (const id of history.invoiced) billed.add(id);
  const unclear = new Set([...history.ambiguous, ...unreadable].filter(id => !billed.has(id)));
  const ids = rows.filter(r => !unclear.has(r.id) && (r.known || billed.has(r.id)) === worked).map(r => r.id);
  return { condition: sql`r.customer_id = any(${sql.param(ids)}::uuid[]) and not r.is_company`,
    historyLimited: !history.available, ambiguousClients: unclear.size > 0 };
}

export async function photoProjects(db: Db, p: Principal, o: ProjectListOptions = {}) {
  assertSee(p);
  const conds: SQL[] = [];
  if (o.scope === 'company') conds.push(sql`r.is_company`);
  if (o.scope === 'clients') conds.push(sql`(r.customer_id is not null or r.job_id is not null)`);
  const history = o.scope === 'worked' || o.scope === 'consultations' ? await workFilter(db, o.scope === 'worked') : null;
  if (history) conds.push(history.condition);
  if (o.only) {
    if (o.only.kind === 'job') conds.push(sql`r.job_id = ${o.only.id}::uuid`);
    else if (o.only.kind === 'customer') conds.push(sql`r.kind = 'customer' and r.cust_id = ${o.only.id}::uuid`);
    else if (o.only.kind === 'archive') conds.push(sql`r.archive_id = ${o.only.id}`);
    else conds.push(sql`r.kind = 'none'`);
  }
  if (o.q) {
    const like = `%${o.q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
    conds.push(sql`(r.name ilike ${like} or r.number ilike ${like} or r.customer_name ilike ${like} or r.address ilike ${like} or r.original_label ilike ${like})`);
  }
  const order = o.sort === 'name' ? sql`lower(r.name) asc, r.last_at desc, r.job_id, r.cust_id` : o.sort === 'count' ? sql`r.n desc, r.last_at desc` : sql`r.last_at desc nulls last, lower(r.name)`;
  const limit = Math.min(Math.max(o.limit ?? 40, 1), 200);
  const offset = Math.max(o.offset ?? 0, 0);
  const res = await db.execute(sql`
    with g as (
      select ph.job_id, case when ph.job_id is null then ph.customer_id end as cust_id,
        ${archiveFolder('ph')} as archive_id,
        max(nullif(btrim(${archiveName('ph')}),'')) as source_name,
        min(a.cc_id) filter (where ph.source='companycam' and a.job_id=ph.job_id and a.customer_id=ph.customer_id) as first_site,
        max(a.cc_id) filter (where ph.source='companycam' and a.job_id=ph.job_id and a.customer_id=ph.customer_id) as last_site,
        count(*)::int as n, max(taken_at) as last_at,
        (array_agg(ph.id order by taken_at desc, ph.id desc))[1] as cover_id
      from core.photos ph
      left join datamove.companycam_projects a on a.cc_id=(${archiveRef('ph')})
      where ph.deleted_at is null group by 1, 2, 3
    ), r as (
      select g.*,
        case when g.archive_id is not null then 'archive' when g.job_id is not null then 'job' when g.cust_id is not null then 'customer' else 'none' end as kind,
        (g.archive_id is not null and g.cust_id is null and coalesce(a.photo_folder->>'company','false')='true') as is_company,
        case when g.archive_id is not null and a.name !~* '(https?:|www[.]|//)' then a.name end as original_label,
        case when g.archive_id is not null then
          coalesce(nullif(a.photo_folder->>'title',''),case when coalesce(nullif(btrim(a.name),''),g.source_name) !~* '(https?:|www[.]|//)'
            then left(coalesce(nullif(btrim(a.name),''),g.source_name),300) else 'Unnamed project' end)
          else coalesce(pj.name, c.display_name, 'Unassigned') end as name, pj.number, pj.status,
        coalesce(pj.customer_id, g.cust_id) as customer_id, coalesce(pc.display_name, c.display_name) as customer_name,
        case when pj.property_id is not null then
          (select pr.address from intake.property_keys pr where pr.id=pj.property_id and pr.customer_id=pj.customer_id)
        when g.archive_id is not null and nullif(a.photo_folder->>'site','') is not null then a.photo_folder->>'site'
        when g.archive_id is not null or g.first_site is not null then
          case when a.address::text !~* '(https?:|www[.]|//)' then
            concat_ws(', ',nullif(a.address->>'street_address_1',''),nullif(a.address->>'street_address_2',''),nullif(a.address->>'city',''),nullif(a.address->>'state','')) end
        else (select case
                when count(*) filter (where not pr.is_billing) = 1 then max(pr.address) filter (where not pr.is_billing)
                when g.job_id is null and count(*) = 1 then max(pr.address)
              end from intake.property_keys pr where pr.customer_id = coalesce(pj.customer_id, g.cust_id))
        end as address
      from g
      left join core.projects pj on pj.id = g.job_id
      -- A recovered site outranks a billing address. Never pick between two sites or follow a moved photo.
      left join datamove.companycam_projects a on a.cc_id=coalesce(g.archive_id,
        case when g.first_site=g.last_site then g.first_site end)
        and (g.archive_id is not null or pj.customer_id=a.customer_id)
      left join core.customers pc on pc.id = pj.customer_id
      left join core.customers c on c.id = g.cust_id
    )
    select r.*, count(*) over () as total, ph.thumb_file_id, ph.display_file_id, ph.original_file_id
    from r left join core.photos ph on ph.id = r.cover_id
    ${conds.length ? sql`where ${sql.join(conds, sql` and `)}` : sql``}
    order by ${order}, r.archive_id, r.cover_id
    limit ${limit} offset ${offset}`);
  const rows = res.rows as Array<Record<string, unknown>>;
  const total = rows.length ? Number(rows[0]!.total) : 0;
  const folders = rows.map(projectRow);
  const labels = await jobTitles(db, p, folders.flatMap(f => f.jobId ? [f.jobId] : []));
  for (const folder of folders) if (folder.jobId) folder.displayProjectName = labels.get(folder.jobId);
  return { projects: folders, total, ...(history && {
    historyLimited: history.historyLimited, ambiguousClients: history.ambiguousClients,
  }) };
}

function projectRow(r: Record<string, unknown>): PhotoProject {
  const kind = r.kind as PhotoProjectKind;
  const id = kind === 'archive' ? String(r.archive_id) : kind === 'job' ? String(r.job_id) : kind === 'customer' ? String(r.cust_id) : null;
  const coverId = (r.cover_id as string | null) ?? null;
  const file = (r.thumb_file_id ?? r.display_file_id ?? r.original_file_id) as string | null;
  const last = r.last_at as Date | string | null;
  return {
    key: `${kind}${id ? `-${id}` : ''}`, kind, id,
    jobId: kind === 'job' ? id : null, customerId: (r.customer_id as string | null) ?? null,
    name: String(r.name), number: (r.number as string | null) ?? null, customerName: (r.customer_name as string | null) ?? null,
    address: (r.address as string | null) || null, status: (r.status as string | null) ?? null,
    count: Number(r.n ?? 0), lastAt: last ? new Date(last).toISOString() : null,
    coverId, cover: coverId ? `/api/photos/${coverId}/image/thumb${v(file)}` : null,
  };
}

/** One project's header (also for a job or customer with no photos yet). */
export async function photoProject(db: Db, p: Principal, kind: PhotoProjectKind, id: string | null): Promise<PhotoProject> {
  const { projects: [found] } = await photoProjects(db, p, { only: { kind, id }, limit: 1 });
  if (found) return found;
  if (kind === 'archive') throw notFound('That project was not found.');
  if (kind === 'job' && id) {
    const [job] = await db.select({
      job_id: projects.id, name: projects.name, number: projects.number, status: projects.status,
      customer_id: projects.customerId, customer_name: customers.displayName, propertyId: projects.propertyId,
    }).from(projects).leftJoin(customers, eq(customers.id, projects.customerId))
      .where(and(eq(projects.id, id), visibleCustomer()));
    if (!job) throw notFound('That job was not found.');
    const { address } = await photoSites(db, job.customer_id, job);
    const folder = projectRow({ ...job, address, kind: 'job', n: 0, last_at: null, cover_id: null });
    folder.displayProjectName = (await jobTitles(db, p, [id])).get(id);
    return folder;
  }
  if (kind === 'customer' && id) {
    const [c] = await db.select({ id: customers.id, name: customers.displayName }).from(customers).where(and(eq(customers.id, id), visibleCustomer()));
    if (!c) throw notFound('That customer was not found.');
    const { address } = await photoSites(db, c.id);
    return projectRow({ kind: 'customer', address, cust_id: c.id, customer_id: c.id, name: c.name, customer_name: c.name, n: 0, last_at: null, cover_id: null });
  }
  return projectRow({ kind: 'none', name: 'Unassigned', n: 0, last_at: null, cover_id: null });
}

/** Totals for the Photos home: every live photo, and how many are not on a job. */
export async function photoTotals(db: Db, p: Principal) {
  assertSee(p);
  const [row] = (await db.select({ all: sql<number>`count(*)::int`, noJob: sql<number>`count(*) filter (where ${photos.jobId} is null)::int` })
    .from(photos).where(isNull(photos.deletedAt))) as [{ all: number; noJob: number }];
  return { photos: Number(row.all), noJob: Number(row.noJob) };
}
