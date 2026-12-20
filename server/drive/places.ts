// Files: where things are and who may do what there (docs/features/files.md, FIL-010..019). Checked on the server
// for every request and every bot tool call.
//
// A folder's "space" comes from its top folder: a company folder (kind 'folder'), a customer's folder or a job's
// folder. Rules:
//   see       Files view; company folders marked "admins only" (and all inside them) only for admins signed in
//             (never bot tokens); customer and job folders also need Customers view (the job hub's level).
//   add       company folders: Files edit; customer and job folders: Files view (technicians add files to the
//             jobs they can see).
//   change    rename, move, trash, restore: Files edit; anyone who may add there may also change what they added.
//   manage    delete forever, empty the trash now: Files manage.
import { sql } from 'drizzle-orm';
import { atLeast, type AccessLevel } from '@shared/modules';
import type { DriveCrumb, DriveLocation } from '@shared/drive';
import { parseLocation } from '@shared/drive';
import type { DriveFolder } from '@shared/schema';
import type { Db } from '../db';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { badRequest, notFound } from '../lib/http';

type Row = Record<string, unknown>;

export type Space =
  | { kind: 'company' }
  | { kind: 'customer'; customerId: string; customerName: string }
  | { kind: 'job'; jobId: string; jobName: string; customerId: string | null; customerName: string | null };

export interface FolderInfo {
  folder: DriveFolder;
  /** From this folder up to its top folder. */
  chain: DriveFolder[];
  space: Space;
  adminsOnly: boolean;
  /** This folder or one above it is in the trash. */
  trashed: boolean;
}

/** A place files can be listed or added: the top level of Files, or a folder. */
export type Place = { kind: 'root' } | { kind: 'customers' } | { kind: 'folder'; info: FolderInfo };

const level = (p: Principal, m: string): AccessLevel => p.access[m] ?? 'none';
const can = (p: Principal, m: string, l: Exclude<AccessLevel, 'none'>) => atLeast(level(p, m), l) && hasScope(p, m, l);

export const seesDrive = (p: Principal) => can(p, 'drive', 'view');
export const seesCustomers = (p: Principal) => seesDrive(p) && can(p, 'crm', 'view');
/** "Admins only" folders: admins signed in, never bot tokens. */
export const isSessionAdmin = (p: Principal) => p.isAdmin && p.via === 'session';

export function canSee(p: Principal, space: Space, adminsOnly: boolean) {
  if (!seesDrive(p)) return false;
  if (adminsOnly && !isSessionAdmin(p)) return false;
  return space.kind === 'company' || can(p, 'crm', 'view');
}

export function canAdd(p: Principal, space: Space, adminsOnly: boolean) {
  if (!canSee(p, space, adminsOnly)) return false;
  return space.kind === 'company' ? can(p, 'drive', 'edit') : hasScope(p, 'drive', 'edit');
}

/** Rename, move, trash or restore something here: Files edit, or the person who added it. */
export function canChange(p: Principal, space: Space, adminsOnly: boolean, addedBy: string | null) {
  if (!canSee(p, space, adminsOnly)) return false;
  if (can(p, 'drive', 'edit')) return true;
  return !!addedBy && addedBy === p.userId && canAdd(p, space, adminsOnly);
}

export const canManage = (p: Principal) => can(p, 'drive', 'manage');

export function placeAllows(p: Principal, place: Place, what: 'see' | 'add') {
  if (place.kind === 'root') return what === 'see' ? seesDrive(p) : seesDrive(p) && can(p, 'drive', 'edit');
  if (place.kind === 'customers') return what === 'see' ? seesCustomers(p) : false;
  const f = place.info;
  return what === 'see' ? canSee(p, f.space, f.adminsOnly) : canAdd(p, f.space, f.adminsOnly);
}

// ---------- Folders ----------

function toFolder(r: Row): DriveFolder {
  const d = (v: unknown) => v instanceof Date ? v : (v ? new Date(String(v)) : null);
  return {
    id: String(r.id), kind: String(r.kind) as DriveFolder['kind'], parentId: (r.parent_id as string | null) ?? null,
    customerId: (r.customer_id as string | null) ?? null, jobId: (r.job_id as string | null) ?? null, name: String(r.name),
    adminsOnly: !!r.admins_only, createdById: (r.created_by_id as string | null) ?? null, createdAt: d(r.created_at)!, updatedAt: d(r.updated_at)!,
    deletedAt: d(r.deleted_at), deletedById: (r.deleted_by_id as string | null) ?? null,
  };
}

/** Folder chains (each folder up to its top folder) for many folders at once. Missing ids are left out. */
export async function folderInfos(db: Db, ids: string[]): Promise<Map<string, FolderInfo>> {
  const out = new Map<string, FolderInfo>();
  const unique = [...new Set(ids)];
  if (!unique.length) return out;
  const rows = (await db.execute(sql`
    with recursive chain as (
      select f.*, f.id as start_id, 0 as depth from core.drive_folders f where f.id in (${sql.join(unique.map((i) => sql`${i}::uuid`), sql`, `)})
      union all
      select p.*, c.start_id, c.depth + 1 from core.drive_folders p join chain c on p.id = c.parent_id where c.depth < 64
    )
    select * from chain order by start_id, depth`)).rows as Row[];
  const chains = new Map<string, DriveFolder[]>();
  for (const r of rows) {
    const list = chains.get(String(r.start_id)) ?? [];
    list.push(toFolder(r));
    chains.set(String(r.start_id), list);
  }
  const tops = [...chains.values()].map((c) => c[c.length - 1]!);
  const customerIds = tops.filter((t) => t.kind === 'customer' && t.customerId).map((t) => t.customerId!);
  const jobIds = tops.filter((t) => t.kind === 'job' && t.jobId).map((t) => t.jobId!);
  const customers = new Map<string, string>();
  const jobs = new Map<string, { name: string; customerId: string | null; customerName: string | null }>();
  if (customerIds.length) {
    for (const r of (await db.execute(sql`select id, display_name from core.customers where id in (${sql.join(customerIds.map((i) => sql`${i}::uuid`), sql`, `)})`)).rows as Row[]) {
      customers.set(String(r.id), String(r.display_name));
    }
  }
  if (jobIds.length) {
    for (const r of (await db.execute(sql`select j.id, j.name, j.customer_id, c.display_name from core.projects j left join core.customers c on c.id = j.customer_id
      where j.id in (${sql.join(jobIds.map((i) => sql`${i}::uuid`), sql`, `)})`)).rows as Row[]) {
      jobs.set(String(r.id), { name: String(r.name), customerId: (r.customer_id as string | null) ?? null, customerName: (r.display_name as string | null) ?? null });
    }
  }
  for (const [id, chain] of chains) {
    const top = chain[chain.length - 1]!;
    // A truncated or cyclic chain cannot establish the inherited visibility of its root.
    if (top.parentId) continue;
    let space: Space | null = null;
    if (top.kind === 'folder') space = { kind: 'company' };
    else if (top.kind === 'customer' && top.customerId && customers.has(top.customerId)) space = { kind: 'customer', customerId: top.customerId, customerName: customers.get(top.customerId)! };
    else if (top.kind === 'job' && top.jobId && jobs.has(top.jobId)) {
      const j = jobs.get(top.jobId)!;
      space = { kind: 'job', jobId: top.jobId, jobName: j.name, customerId: j.customerId, customerName: j.customerName };
    }
    // A customer or job that no longer exists: its folder is out of reach (kept, never shown).
    if (!space) continue;
    out.set(id, { folder: chain[0]!, chain, space, adminsOnly: chain.some((f) => f.adminsOnly), trashed: chain.some((f) => f.deletedAt) });
  }
  return out;
}

export async function folderInfo(db: Db, id: string): Promise<FolderInfo | null> {
  return (await folderInfos(db, [id])).get(id) ?? null;
}

/** The customer a merged duplicate was folded into (D-22), so its files land in the one customer that is shown. */
async function liveCustomer(db: Db, id: string): Promise<{ id: string; name: string } | null> {
  let current = id;
  for (let i = 0; i < 5; i++) {
    const [c] = (await db.execute(sql`select id, display_name, merged_into_id from core.customers where id = ${current}`)).rows as Row[];
    if (!c) return null;
    if (!c.merged_into_id) return { id: String(c.id), name: String(c.display_name) };
    current = String(c.merged_into_id);
  }
  return null;
}

/** The customer's folder, made the first time anyone opens it. */
export async function ensureCustomerFolder(db: Db, customerId: string): Promise<string | null> {
  const c = await liveCustomer(db, customerId);
  if (!c) return null;
  await db.execute(sql`insert into core.drive_folders (kind, customer_id, name) values ('customer', ${c.id}, ${c.name})
    on conflict (customer_id) where kind = 'customer' do nothing`);
  const [row] = (await db.execute(sql`select id from core.drive_folders where kind = 'customer' and customer_id = ${c.id}`)).rows as Row[];
  return row ? String(row.id) : null;
}

/** The job's folder, made the first time anyone opens it. */
export async function ensureJobFolder(db: Db, jobId: string): Promise<string | null> {
  const [j] = (await db.execute(sql`select id, name from core.projects where id = ${jobId}`)).rows as Row[];
  if (!j) return null;
  await db.execute(sql`insert into core.drive_folders (kind, job_id, name) values ('job', ${jobId}, ${String(j.name)})
    on conflict (job_id) where kind = 'job' do nothing`);
  const [row] = (await db.execute(sql`select id from core.drive_folders where kind = 'job' and job_id = ${jobId}`)).rows as Row[];
  return row ? String(row.id) : null;
}

/**
 * Turns a location string into a place, making a customer's or job's folder on first use. Answers 404 for places
 * that do not exist or that this person may not see (the same answer, so ids cannot be probed).
 */
export async function resolvePlace(db: Db, p: Principal, at: unknown, opts: { allowTrashed?: boolean } = {}): Promise<Place> {
  const loc = parseLocation(at);
  if (!loc) throw badRequest('Unknown place in Files.');
  let place: Place;
  if (loc.kind === 'root' || loc.kind === 'customers') place = loc;
  else {
    if (loc.kind !== 'folder' && !seesCustomers(p)) throw notFound();
    const id = loc.kind === 'folder' ? loc.id : loc.kind === 'customer' ? await ensureCustomerFolder(db, loc.id) : await ensureJobFolder(db, loc.id);
    const info = id ? await folderInfo(db, id) : null;
    if (!info || (info.trashed && !opts.allowTrashed)) throw notFound();
    place = { kind: 'folder', info };
  }
  if (!placeAllows(p, place, 'see')) throw notFound();
  return place;
}

// ---------- Names and paths ----------

export function locationOf(f: DriveFolder): DriveLocation {
  if (f.kind === 'customer' && f.customerId) return `customer:${f.customerId}`;
  if (f.kind === 'job' && f.jobId) return `job:${f.jobId}`;
  return `folder:${f.id}`;
}

/** Files › Customers › Smith Residence › Theater › Drawings */
export function breadcrumbs(place: Place, p: Principal): DriveCrumb[] {
  const crumbs: DriveCrumb[] = [{ label: 'Files', at: 'root' }];
  if (place.kind === 'root') return crumbs;
  const customersCrumb: DriveCrumb = { label: 'Customers', at: 'customers' };
  if (place.kind === 'customers') return [...crumbs, customersCrumb];
  const { space, chain } = place.info;
  if (space.kind !== 'company') {
    if (seesCustomers(p)) crumbs.push(customersCrumb);
    if (space.kind === 'customer') crumbs.push({ label: space.customerName, at: `customer:${space.customerId}` });
    else {
      if (space.customerId && space.customerName) crumbs.push({ label: space.customerName, at: `customer:${space.customerId}` });
      crumbs.push({ label: space.jobName, at: `job:${space.jobId}` });
    }
    for (const f of [...chain].reverse().slice(1)) crumbs.push({ label: f.name, at: `folder:${f.id}` });
    return crumbs;
  }
  for (const f of [...chain].reverse()) crumbs.push({ label: f.name, at: `folder:${f.id}` });
  return crumbs;
}

export function placeName(place: Place): string {
  if (place.kind === 'root') return 'Files';
  if (place.kind === 'customers') return 'Customers';
  const { space, folder } = place.info;
  if (folder.kind === 'customer' && space.kind === 'customer') return space.customerName;
  if (folder.kind === 'job' && space.kind === 'job') return space.jobName;
  return folder.name;
}

/** "Customers › Smith Residence › Theater" (where something is, for search and the trash). */
export function whereText(place: Place, p: Principal): string {
  return breadcrumbs(place, p).slice(1).map((c) => c.label).join(' › ') || 'Files';
}
