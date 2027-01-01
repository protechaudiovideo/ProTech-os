// Verify copies after disconnection, without touching the source or advancing an import.
// A successful read proves integrity against the stored digest, not current source coverage.
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../../db';
import { sha256 } from '../../lib/crypto';
import { badRequest } from '../../lib/http';
import { getStorage, type FileStorage } from '../../platform/files';
import { tuning } from './client';
import { photoArchiveReceipt } from './original-audit';

const id = /^[a-zA-Z0-9_-]{1,128}$/;
const digest = /^[a-f0-9]{64}$/;
export const archiveInput = {
  mode: z.enum(['inventory', 'verify']),
  after: z.uuid().optional().describe('Resume with nextAfter and the same filters.'),
  limit: z.number().int().min(1).max(80).optional(),
  sourceIds: z.array(z.string().regex(id)).min(1).max(80).optional(),
  sha256s: z.array(z.string().regex(digest)).min(1).max(80).optional(),
};
const schema = z.object(archiveInput);
type File = { key: string; bytes: number; digest: string; type: string };
type Row = {
  id: string; source: string; source_id: string | null; project: string | null; source_match: boolean | null;
  deleted: boolean; thumb: boolean; annotated: boolean; expected_annotation: boolean; comments: number;
  checked_comments: boolean | null; tags: number; warning: string | null; client: string | null; job: string | null;
  original: File | null; annotation: File | null;
};

function warnings(row: Row) {
  const issues: string[] = [];
  if (row.source === 'companycam' && !row.source_match) issues.push('source_link');
  if (!row.thumb) issues.push('no_thumbnail');
  if (row.expected_annotation && !row.annotated) issues.push('no_annotation');
  // Import errors can contain expiring URLs. Only return recognized categories.
  if (row.warning) {
    const kinds = ['thumbnail', 'comments', 'tags', 'marked-up version', 'web size'].filter(k => row.warning!.includes(k + ':'));
    issues.push(...(kinds.length ? kinds : ['copy_warning']));
  }
  return issues;
}

async function check(storage: FileStorage, file: File | null) {
  if (!file || !file.key.startsWith('photos/') || !digest.test(file.digest) ||
    file.bytes <= 0 || file.bytes > tuning.maxDownloadBytes) return 'invalid_record';
  try {
    const data = await storage.get(file.key);
    if (!data) return 'missing';
    if (data.length !== file.bytes) return 'length_mismatch';
    return sha256(data) === file.digest ? 'verified' : 'checksum_mismatch';
  } catch {
    return 'unavailable';
  }
}

export async function checkArchive(db: Db, args: z.infer<typeof schema>) {
  if (args.sourceIds && args.sha256s) throw badRequest('Choose either source IDs or SHA-256 checksums.');
  const limit = args.limit ?? 40;
  // Only explicit digest searches can match native Photos captures. Never follow an
  // arbitrary object pointer, even if a bad import linked a file from another module.
  const filter = args.sha256s
    ? sql`p.source in ('app', 'companycam') and f.sha256 = any(${sql.param(args.sha256s)}::text[])`
    : sql`p.source='companycam' ${args.sourceIds ? sql`and p.source_ref = any(${sql.param(args.sourceIds.map(x => 'companycam:photo:' + x))}::text[])` : sql``}`;
  const { rows } = await db.execute<Row>(sql`
    select p.id, p.source, p.customer_id as client, p.job_id as job,
      case when p.source='companycam' then substring(p.source_ref from '^companycam:photo:([a-zA-Z0-9_-]{1,128})$') end as source_id,
      p.extra->'companycam'->>'projectId' as project, p.deleted_at is not null as deleted,
      c.status='copied' and c.photo_id=p.id::text and c.cc_project_id=p.extra->'companycam'->>'projectId'
        and c.cc_id=p.extra->'companycam'->>'photoId' and cp.id is not null as source_match,
      c.last_error as warning, p.thumb_file_id is not null as thumb, p.annotated_file_id is not null as annotated,
      (p.extra->'companycam'->>'kinds') ~* 'annotat|markup' as expected_annotation,
      case when jsonb_typeof(p.extra->'comments')='array' then jsonb_array_length(p.extra->'comments') else 0 end as comments,
      r.options->'comments' as checked_comments, cardinality(p.tags) as tags,
      case when f.id is not null then jsonb_build_object('key',f.storage_key,'bytes',f.size,'digest',f.sha256,'type',f.content_type) end as original,
      case when a.id is not null then jsonb_build_object('key',a.storage_key,'bytes',a.size,'digest',a.sha256,'type',a.content_type) end as annotation
    from core.photos p
    left join core.files f on f.id=p.original_file_id and f.module='photos' and f.entity='photo' and f.entity_id=p.id::text
    left join core.files a on a.id=p.annotated_file_id and a.module='photos' and a.entity='photo' and a.entity_id=p.id::text
    left join datamove.companycam_photos c on p.source='companycam' and c.cc_id=substring(p.source_ref from '^companycam:photo:(.+)$')
    left join datamove.companycam_projects cp on cp.cc_id=c.cc_project_id
    left join datamove.companycam_runs r on r.id=c.last_run_id
    where ${filter} ${args.after ? sql`and p.id > ${args.after}::uuid` : sql``}
    order by p.id limit ${limit + 1}`);
  const storage = args.mode === 'verify' ? getStorage() : null;
  // Four workers, capped by count, cumulative size and wall time. Only advance
  // past a contiguous prefix whose reads (including failures) have all settled.
  const start = Date.now();
  let next = 0, bytes = 0;
  const inspect = async (row: Row) => ({
    photoId: row.id, source: row.source, sourceId: row.source_id,
    projectId: row.project && id.test(row.project) ? row.project : null,
    customerId: row.client, jobId: row.job, deleted: row.deleted,
    sha256: row.original?.digest ?? null, bytes: row.original?.bytes ?? null, type: row.original?.type ?? null,
    original: storage ? await check(storage, row.original) : 'unchecked',
    annotation: row.annotated ? storage ? await check(storage, row.annotation) : 'unchecked' : null,
    comments: row.comments, commentsChecked: row.checked_comments, tags: row.tags, warnings: warnings(row),
  });
  const photos: Awaited<ReturnType<typeof inspect>>[] = [];
  async function worker() {
    while (next < limit && next < rows.length) {
      const row = rows[next]!;
      const size = (row.original?.bytes ?? 0) + (row.annotation?.bytes ?? 0);
      if (storage && next && (bytes + size > 96 * 1024 * 1024 || Date.now() - start > 18_000)) break;
      bytes += size;
      const index = next++;
      photos[index] = await inspect(row);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return {
    mode: args.mode, storage: storage?.kind ?? null, photos,
    nextAfter: next < rows.length ? photos.at(-1)!.photoId : null,
    ...(!args.after ? { historicalReceipt: await photoArchiveReceipt(db) } : {}),
  };
}
