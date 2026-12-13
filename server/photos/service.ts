// Photos: who may do what, the list with its filters, and the changes (caption, tags, markup, move, delete).
// docs/features/photos.md PHO-0xx. No prices or money anywhere.
import { and, asc, desc, eq, gte, ilike, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { customers, photos, projects, type PhotoRow } from '@shared/schema';
import type { PhotoView } from '@shared/photos';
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
  jobId?: string; customerId?: string; noJob?: boolean; tag?: string; takenById?: string;
  from?: string; to?: string; q?: string; deleted?: boolean; ids?: string[];
}

const TZ = 'America/New_York';

export function filterConditions(f: PhotoFilters): SQL[] {
  const c: SQL[] = [f.deleted ? isNotNull(photos.deletedAt) : isNull(photos.deletedAt)];
  if (f.ids?.length) c.push(sql`${photos.id} in (${sql.join(f.ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
  if (f.jobId) c.push(eq(photos.jobId, f.jobId));
  if (f.customerId) c.push(eq(photos.customerId, f.customerId));
  if (f.noJob) c.push(isNull(photos.jobId));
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
  const [names] = await db.select({ jobName: projects.name, customerName: customers.displayName }).from(photos)
    .leftJoin(projects, eq(projects.id, photos.jobId)).leftJoin(customers, eq(customers.id, photos.customerId)).where(eq(photos.id, row.id));
  return { ...photoView(p, row, names?.jobName ?? null, names?.customerName ?? null), markup: row.markup ?? null, extra: publicExtra(row.extra) };
}

/** Only harmless importer details are shown (CompanyCam comments and the like). */
function publicExtra(extra: Record<string, unknown> | null) {
  if (!extra) return {};
  const out: Record<string, unknown> = {};
  for (const k of ['comments', 'companycamProject', 'description']) if (k in extra) out[k] = extra[k];
  return out;
}

const v = (fileId: string | null) => (fileId ? `?v=${fileId.slice(0, 8)}` : '');

export function photoView(p: Principal, r: PhotoRow, jobName: string | null, customerName: string | null): PhotoView {
  const base = `/api/photos/${r.id}/image`;
  return {
    id: r.id, jobId: r.jobId, jobName, customerId: r.customerId, customerName,
    takenAt: r.takenAt.toISOString(), takenById: r.takenById, takenByName: r.takenByName,
    caption: r.caption, tags: r.tags ?? [], lat: r.lat, lng: r.lng, source: r.source as PhotoView['source'],
    width: r.width, height: r.height, hasMarkup: !!r.annotatedFileId, deletedAt: r.deletedAt?.toISOString() ?? null,
    canEdit: canEditPhoto(p, r),
    urls: {
      thumb: `${base}/thumb${v(r.thumbFileId ?? r.displayFileId ?? r.originalFileId)}`,
      display: `${base}/display${v(r.displayFileId ?? r.originalFileId)}`,
      original: `${base}/original${v(r.originalFileId)}`,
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

export async function facets(db: Db, p: Principal, f: Pick<PhotoFilters, 'customerId'> = {}) {
  assertSee(p);
  const scope = and(isNull(photos.deletedAt), f.customerId ? eq(photos.customerId, f.customerId) : undefined);
  const [jobs, custs, tags, people] = await Promise.all([
    db.select({ id: projects.id, name: projects.name, customerName: customers.displayName, count: sql<number>`count(*)::int`, last: sql<Date>`max(${photos.takenAt})` })
      .from(photos).innerJoin(projects, eq(projects.id, photos.jobId)).leftJoin(customers, eq(customers.id, projects.customerId))
      .where(scope).groupBy(projects.id, projects.name, customers.displayName).orderBy(sql`max(${photos.takenAt}) desc`).limit(300),
    db.select({ id: customers.id, name: customers.displayName, count: sql<number>`count(*)::int` })
      .from(photos).innerJoin(customers, eq(customers.id, photos.customerId)).where(scope).groupBy(customers.id, customers.displayName).orderBy(asc(customers.displayName)).limit(300),
    db.execute(sql`select t as tag, count(*)::int as count from core.photos, unnest(tags) t where deleted_at is null ${f.customerId ? sql`and customer_id = ${f.customerId}` : sql``} group by t order by count(*) desc, t limit 200`),
    db.select({ id: photos.takenById, name: sql<string>`max(${photos.takenByName})`, count: sql<number>`count(*)::int` })
      .from(photos).where(and(scope, isNotNull(photos.takenById))).groupBy(photos.takenById).orderBy(sql`max(${photos.takenByName})`),
  ]);
  return {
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
