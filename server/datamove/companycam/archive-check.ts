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
  original: File | null; annotation: File | null; alternate: boolean; alternate_file: File | null;
};

function warnings(row: Row) {
  const issues: string[] = [];
  if ((row.source === 'companycam' || row.alternate) && !row.source_match) issues.push('source_link');
  if (!row.thumb && !row.alternate) issues.push('no_thumbnail');
  if (row.expected_annotation && (!row.annotated || row.alternate)) issues.push('no_annotation');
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
  // A reviewed alternate lives alongside the app capture, without a second
  // Photos row. A digest search can match either file and still returns one row.
  const filter = args.sha256s
    ? sql`(f.sha256 = any(${sql.param(args.sha256s)}::text[]) or alt.sha256 = any(${sql.param(args.sha256s)}::text[]))`
    : sql`(p.source='companycam' or p.alternate)
        ${args.sourceIds ? sql`and p.source_id = any(${sql.param(args.sourceIds)}::text[])` : sql``}`;
  const { rows } = await db.execute<Row>(sql`
    with entries as (
      select ph.*, ph.extra->'companycam' as cc,
        coalesce(ph.source='app' and ph.extra->'companycam' ? 'alternateOriginalFileId',false) as alternate,
        case when ph.source='companycam' then substring(ph.source_ref from '^companycam:photo:([a-zA-Z0-9_-]{1,128})$')
          when ph.extra->'companycam' ? 'alternateOriginalFileId'
            then substring(ph.extra->'companycam'->>'photoId' from '^[a-zA-Z0-9_-]{1,128}$') end as source_id
      from core.photos ph where ph.source in ('app','companycam')
    )
    select p.id, p.source, p.customer_id as client, p.job_id as job, p.source_id, p.alternate,
      p.cc->>'projectId' as project, p.deleted_at is not null as deleted,
      c.status='copied' and c.photo_id=p.id::text and c.cc_project_id=p.cc->>'projectId'
        and c.cc_id=p.cc->>'photoId' and cp.id is not null
        and (not p.alternate or (p.cc->>'nativeSha256'=f.sha256 and alt.size=c.bytes and alt.sha256<>f.sha256)) as source_match,
      c.last_error as warning, p.thumb_file_id is not null as thumb, p.annotated_file_id is not null as annotated,
      -- Older imports listed an annotation kind even when it pointed to the original.
      (p.cc->>'kinds') ~* 'annotat|markup' and p.cc->'annotationIsOriginal' = 'false'::jsonb as expected_annotation,
      case when p.alternate then case when jsonb_typeof(p.cc->'comments')='array' then jsonb_array_length(p.cc->'comments') else 0 end
        when jsonb_typeof(p.extra->'comments')='array' then jsonb_array_length(p.extra->'comments') else 0 end as comments,
      case coalesce(r.options->'comments', p.cc->'commentsChecked')
        when 'true'::jsonb then true when 'false'::jsonb then false end as checked_comments,
      case when p.alternate then case when jsonb_typeof(p.cc->'tags')='array' then jsonb_array_length(p.cc->'tags') else 0 end
        else cardinality(p.tags) end as tags,
      case when f.id is not null then jsonb_build_object('key',f.storage_key,'bytes',f.size,'digest',f.sha256,'type',f.content_type) end as original,
      case when alt.id is not null then jsonb_build_object('key',alt.storage_key,'bytes',alt.size,'digest',alt.sha256,'type',alt.content_type) end as alternate_file,
      case when a.id is not null then jsonb_build_object('key',a.storage_key,'bytes',a.size,'digest',a.sha256,'type',a.content_type) end as annotation
    from entries p
    left join core.files f on f.id=p.original_file_id and f.module='photos' and f.entity='photo' and f.entity_id=p.id::text
    left join core.files a on a.id=p.annotated_file_id and a.module='photos' and a.entity='photo' and a.entity_id=p.id::text
    left join core.files alt on p.alternate and alt.module='photos' and alt.entity='photo' and alt.entity_id=p.id::text
      and alt.id=case when p.cc->>'alternateOriginalFileId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
        then (p.cc->>'alternateOriginalFileId')::uuid end
      and alt.id<>p.original_file_id and alt.id is distinct from p.annotated_file_id
      and alt.id is distinct from p.thumb_file_id and alt.id is distinct from p.display_file_id
    left join datamove.companycam_photos c on c.cc_id=p.source_id
    left join datamove.companycam_projects cp on cp.cc_id=c.cc_project_id
    left join datamove.companycam_runs r on r.id=c.last_run_id
    where ${filter} ${args.after ? sql`and p.id > ${args.after}::uuid` : sql``}
    order by p.id limit ${limit + 1}`);
  const storage = args.mode === 'verify' ? getStorage() : null;
  // Four workers, capped by count, cumulative size and wall time. Only advance
  // past a contiguous prefix whose reads (including failures) have all settled.
  const start = Date.now();
  let next = 0, bytes = 0;
  const verify = (file: File | null) => storage ? check(storage, file) : 'unchecked';
  const inspect = async (row: Row) => {
    const copy = row.alternate ? row.alternate_file : row.original;
    const original = await verify(copy);
    const markup = row.annotated ? await verify(row.annotation) : null;
    return {
      photoId: row.id, source: row.source, sourceId: row.source_id,
      projectId: row.project && id.test(row.project) ? row.project : null,
      customerId: row.client, jobId: row.job, deleted: row.deleted,
      sha256: copy?.digest ?? null, bytes: copy?.bytes ?? null, type: copy?.type ?? null, original,
      annotation: row.alternate ? null : markup,
      ...(!row.alternate && row.annotation && { annotationSha256: row.annotation.digest, annotationBytes: row.annotation.bytes }),
      ...(row.alternate && {
        storedAs: 'alternate', nativeOriginal: await verify(row.original), nativeAnnotation: markup,
        nativeSha256: row.original?.digest ?? null, nativeBytes: row.original?.bytes ?? null,
      }),
      comments: row.comments, commentsChecked: row.checked_comments, tags: row.tags, warnings: warnings(row),
    };
  };
  const photos: Awaited<ReturnType<typeof inspect>>[] = [];
  async function worker() {
    while (next < limit && next < rows.length) {
      const row = rows[next]!;
      const size = (row.original?.bytes ?? 0) + (row.alternate_file?.bytes ?? 0) + (row.annotation?.bytes ?? 0);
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
