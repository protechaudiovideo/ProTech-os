import { isProjectLibrary } from '@shared/projects/document-names';
// Files: documents other modules already keep for a customer or job, shown read-only in that customer's or job's
// folder as "From <module>" (docs/features/files.md, FIL-030..034). Nothing is copied: each one is read from its own
// table and its own storage key, and each needs its own module's view level (a technician without Sign never sees
// proposal or change-order PDFs, which carry prices).
//   Sign           sign.documents of the customer (signed PDF once completed, else the document as sent); proposal
//                  and change-order signing documents go in their job's folder (core.client_documents,
//                  proposals.signature_requests), the rest in the customer's folder
//   Projects       a job's documents in the Projects module (floor plans, proposals, other)
//   Change orders  photos taken for a job's change-order lines (core.files)
//   Files          any other core.files row filed against the customer or job
//   Consultations  a customer's consultation recordings (Proposals)
import { sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import type { DriveLinkedEntry } from '@shared/drive';
import type { Db } from '../db';
import { hasScope } from '../access/middleware';
import { JOB_SIGN } from '../spine/job-sign';
import type { Principal } from '../access/permissions';
import { isProjectProposal } from '../projects/proposal-documents';

type Row = Record<string, unknown>;
const canReadProjectDocument = (p: Principal, row: Row) =>
  !isProjectLibrary(String(row.category)) &&
  (!isProjectProposal(String(row.category), String(row.file_name)) || (p.isAdmin && p.via !== 'device'));
export const LINKED_SOURCES = ['sign', 'projects', 'files', 'consultations'] as const;
export type LinkedSource = (typeof LINKED_SOURCES)[number];

const reads = (p: Principal, module: string) => atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view');
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const url = (source: LinkedSource, id: string) => `/api/drive/linked/${source}/${id}`;

interface Stored { storageKey: string; name: string; contentType: string; size: number | null; module: string }

function signEntry(r: Row): DriveLinkedEntry {
  const signed = r.status === 'Completed' && r.final_key;
  const base = String(r.title).replace(/\.pdf$/i, '');
  return {
    id: `sign:${r.id}`, name: `${base}${signed ? ' (signed)' : ''}.pdf`, contentType: 'application/pdf', size: null,
    updatedAt: iso(r.updated_at), source: 'Sign', sourceHref: `/sign/documents/${r.id}`, note: signed ? 'Signed' : String(r.status), url: url('sign', String(r.id)),
  };
}

function fileEntry(r: Row): DriveLinkedEntry {
  const co = r.entity === 'change_order_item';
  return {
    id: `files:${r.id}`, name: String(r.filename), contentType: String(r.content_type), size: num(r.size), updatedAt: iso(r.created_at),
    source: co ? 'Change orders' : 'Files', sourceHref: null, note: co ? 'Change-order photo' : null, url: url('files', String(r.id)),
  };
}

const extFor = (type: string) => ({ 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/wav': '.wav', 'audio/webm': '.webm', 'audio/ogg': '.ogg' } as Record<string, string>)[type] ?? '';

/** The read-only documents shown in a customer's folder. */
export async function linkedForCustomer(db: Db, p: Principal, customerId: string): Promise<DriveLinkedEntry[]> {
  const out: DriveLinkedEntry[] = [];
  if (reads(p, 'sign')) {
    const rows = (await db.execute(sql`select d.id, d.title, d.status, d.final_key, d.updated_at from sign.documents d
      where d.customer_id = ${customerId} and d.deleted_at is null and d.status <> 'Voided'
        and d.id not in (select js.doc_id from ${JOB_SIGN} js where js.customer_id=${customerId})
      order by d.updated_at desc limit 200`)).rows as Row[];
    out.push(...rows.map(signEntry));
  }
  const files = (await db.execute(sql`select id, filename, content_type, size, module, entity, created_at from core.files
    where entity = 'customer' and entity_id = ${customerId} order by created_at desc limit 200`)).rows as Row[];
  out.push(...files.filter((r) => reads(p, String(r.module))).map(fileEntry));
  if (reads(p, 'proposals')) {
    const rows = (await db.execute(sql`select id, title, audio_content_type, recorded_at, created_at from proposals.consultations
      where customer_id = ${customerId} and audio_file_key is not null order by coalesce(recorded_at, created_at) desc limit 100`)).rows as Row[];
    out.push(...rows.map((r) => ({
      id: `consultations:${r.id}`, name: `${String(r.title)}${extFor(String(r.audio_content_type ?? ''))}`, contentType: String(r.audio_content_type ?? 'application/octet-stream'),
      size: null, updatedAt: iso(r.recorded_at ?? r.created_at), source: 'Consultations', sourceHref: `/proposals/consultations/${r.id}`, note: 'Recording',
      url: url('consultations', String(r.id)),
    })));
  }
  return out;
}

/** The read-only documents shown in a job's folder. */
export async function linkedForJob(db: Db, p: Principal, jobId: string): Promise<DriveLinkedEntry[]> {
  const out: DriveLinkedEntry[] = [];
  if (reads(p, 'sign')) {
    const rows = (await db.execute(sql`select d.id, d.title, d.status, d.final_key, d.updated_at from sign.documents d
      where d.deleted_at is null and d.status <> 'Voided' and d.id in (select doc_id from ${JOB_SIGN} js where js.job_id = ${jobId})
      order by d.updated_at desc limit 200`)).rows as Row[];
    out.push(...rows.map(signEntry));
  }
  if (reads(p, 'projects')) {
    const rows = (await db.execute(sql`select d.id, d.file_name, d.mime_type, d.file_size, d.category, d.created_at, pp.id as project_id
      from projects.project_documents d join projects.projects pp on pp.id = d.project_id
      where pp.core_project_id = ${jobId} order by d.created_at desc limit 200`)).rows as Row[];
    out.push(...rows.filter(r => canReadProjectDocument(p, r)).map((r) => ({
      id: `projects:${r.id}`, name: String(r.file_name), contentType: String(r.mime_type), size: num(r.file_size), updatedAt: iso(r.created_at),
      source: 'Projects', sourceHref: `/jobs/projects/${r.project_id}`, note: String(r.category), url: url('projects', String(r.id)),
    })));
  }
  const files = (await db.execute(sql`select id, filename, content_type, size, module, entity, created_at from core.files
    where (entity in ('job', 'project') and entity_id = ${jobId})
       or id in (select photo_file_id from core.change_order_items where job_id = ${jobId} and removed_at is null and photo_file_id is not null)
    order by created_at desc limit 300`)).rows as Row[];
  out.push(...files.filter((r) => reads(p, String(r.module))).map(fileEntry));
  return out;
}

/**
 * One linked document's bytes, after checking the person may read it from where it is shown: the same module rule,
 * and the customer or job it belongs to (checked by the caller with Files' own rules).
 */
export async function loadLinked(db: Db, p: Principal, source: LinkedSource, id: string): Promise<(Stored & { customerId: string | null; jobIds: string[] }) | null> {
  if (source === 'sign') {
    if (!reads(p, 'sign')) return null;
    const [r] = (await db.execute(sql`select d.id, d.title, d.status, d.final_key, d.prepared_key, d.customer_id,
        (select array_agg(js.job_id::text) from ${JOB_SIGN} js where js.doc_id = d.id) as job_ids
      from sign.documents d where d.id = ${id} and d.deleted_at is null`)).rows as Row[];
    if (!r) return null;
    const e = signEntry(r);
    const key = r.status === 'Completed' && r.final_key ? String(r.final_key) : String(r.prepared_key);
    return { storageKey: key, name: e.name, contentType: 'application/pdf', size: null, module: 'sign', customerId: (r.customer_id as string | null) ?? null, jobIds: (r.job_ids as string[] | null) ?? [] };
  }
  if (source === 'projects') {
    if (!reads(p, 'projects')) return null;
    const [r] = (await db.execute(sql`select d.file_name, d.category, d.mime_type, d.file_size, d.storage_key, pp.core_project_id from projects.project_documents d
      join projects.projects pp on pp.id = d.project_id where d.id = ${id}`)).rows as Row[];
    if (!r || !r.core_project_id || !canReadProjectDocument(p, r)) return null;
    return { storageKey: `projects/${String(r.storage_key).replace(/^\/+/, '')}`, name: String(r.file_name), contentType: String(r.mime_type), size: num(r.file_size), module: 'projects', customerId: null, jobIds: [String(r.core_project_id)] };
  }
  if (source === 'files') {
    const [r] = (await db.execute(sql`select f.storage_key, f.filename, f.content_type, f.size, f.module, f.entity, f.entity_id,
        (select array_agg(distinct i.job_id::text) from core.change_order_items i where i.photo_file_id = f.id and i.removed_at is null) as co_jobs
      from core.files f where f.id = ${id}`)).rows as Row[];
    if (!r || !reads(p, String(r.module))) return null;
    const jobIds = [...((r.co_jobs as string[] | null) ?? []), ...(['job', 'project'].includes(String(r.entity)) && r.entity_id ? [String(r.entity_id)] : [])];
    const customerId = r.entity === 'customer' && r.entity_id ? String(r.entity_id) : null;
    return { storageKey: String(r.storage_key), name: String(r.filename), contentType: String(r.content_type), size: num(r.size), module: String(r.module), customerId, jobIds };
  }
  if (!reads(p, 'proposals')) return null;
  const [r] = (await db.execute(sql`select title, audio_file_key, audio_content_type, customer_id from proposals.consultations where id = ${id} and audio_file_key is not null`)).rows as Row[];
  if (!r || !r.customer_id) return null;
  const type = String(r.audio_content_type ?? 'application/octet-stream');
  return { storageKey: String(r.audio_file_key), name: `${String(r.title)}${extFor(type)}`, contentType: type, size: null, module: 'proposals', customerId: String(r.customer_id), jobIds: [] };
}
