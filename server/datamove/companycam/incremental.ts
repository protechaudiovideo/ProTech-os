// Owner-reviewed post-archive photos only. No access token, source API,
// scheduler, historical import flags, or credentials enter this path.
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { companycamPhotos, companycamProjects, customers, files, photos, projects } from '@shared/schema';
import { isOperationsOwner } from '../../access/owner';
import { audit } from '../../core/audit';
import { visibleCustomer } from '../../crm/visible';
import type { Db } from '../../db';
import { env } from '../../env';
import { sha256 } from '../../lib/crypto';
import { badRequest, conflict, forbidden } from '../../lib/http';
import { imageSize, savePhoto } from '../../photos/api';
import { editsAllPhotos } from '../../photos/service';
import { getStorage, saveFile } from '../../platform/files';
import { registerTool, type ToolContext } from '../../platform/mcp';
import { CompanyCamClient, renditions } from './client';
import { captionText } from './move';
import { photoArchiveReceipt } from './original-audit';

// Digest of sorted, newline-separated per-asset receipts from the independent
// source download. Only the digest is published, never the source IDs or links.
const reviewed = 'f0458e6a63e44a4c1bc1bae12bdf22b9201f77d8553cb4f0e922509dbeebea87';
// Each reviewed receipt is bound to its client, job, and either an exact
// existing app original or an explicit decision to create a new photo.
const reviewedFilings = '4057328a5ffdbf0dd4ee54a161140ae01abeb0274505901644ad84aa6bafbd72';
// One new equipment photo belongs to the second job at the same property.
// Bind the reviewed source, exact bytes, client, old folder job and destination.
// No general override is available, including to the owner.
const separatePhoto = '9c53359c002b866cf83c16aae858419d2284d786f741e811c30d8c5105b1404b';
const separateFiling = '5f8588af850fa3db2f5e14a9deb805749711a97880b85b0873a98b9888ce22f4';
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const sourceId = z.string().regex(/^[1-9]\d{0,19}$/);
const stamp = z.number().int().positive().max(4102444800);
const text = z.string().max(300);
const uri = z.string().max(1024).regex(/^https:\/\/img\.companycam\.com\/[a-zA-Z0-9_-]{43}\/rs:fit:\d{2,5}:\d{2,5}\/q:\d{1,3}\/(?:[a-zA-Z0-9_-]{16}\/){1,60}[a-zA-Z0-9_-]{1,16}\.jpg$/);
const input = {
  preview: z.boolean(), customerId: z.uuid(), jobId: z.uuid().nullable(), sourceId, projectId: sourceId, sha256: digest,
  native: z.object({ photoId: z.uuid(), sha256: digest }).nullable(),
  filingProof: z.array(digest).length(101).describe('Sorted fingerprints of reviewed destinations and original pairs.'),
  batchProof: z.array(digest).length(101).describe('Sorted fingerprints of the reviewed source originals.'),
  project: z.object({
    id: sourceId, company_id: sourceId, name: text.min(1), status: z.literal('active'), archived: z.literal(false),
    photo_count: z.number().int().positive().max(1_000_000), updated_at: stamp,
    address: z.object({
      street_address_1: text.nullable(), street_address_2: text.nullable(), city: text.nullable(),
      state: text.nullable(), postal_code: text.nullable(), country: text.nullable(),
    }).nullable(),
  }),
  photo: z.object({
    id: sourceId, company_id: sourceId, project_id: sourceId, creator_id: sourceId, creator_type: text, creator_name: text,
    status: z.literal('active'), processing_status: z.literal('processed'), hash: z.string().regex(/^[a-f0-9]{32}$/),
    coordinates: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }).nullable(),
    internal: z.boolean(), photo_url: z.string().max(160), captured_at: stamp, created_at: stamp, updated_at: stamp,
    description: z.union([z.string().max(10000), z.object({
      id: sourceId, plain_text_content: z.string().max(10000), html_content: z.string().max(30000),
    })]).nullable(),
    uris: z.array(z.object({ type: z.enum(['original','web','thumbnail','original_annotation','web_annotation','thumbnail_annotation']), uri })).length(6),
  }),
  comments: z.array(z.object({
    id: sourceId, creator_name: text.nullish(), creator_id: sourceId.nullish(), content: z.string().max(10000),
    status: z.literal('active').optional(), created_at: stamp, updated_at: stamp.optional(), photo_id: sourceId.optional(),
  })).max(200),
  tags: z.array(z.object({ id: sourceId, company_id: sourceId.optional(), display_value: text, value: text.optional() })).max(100),
};
type Input = z.infer<z.ZodObject<typeof input>>;

function checkSource(args: Input) {
  const { photo: p, project, batchProof } = args;
  const urls = p.uris.map(u => u.type + '=' + u.uri).sort();
  const receipt = sha256(JSON.stringify([p.company_id, p.project_id, p.id, p.created_at, p.captured_at,
    p.updated_at, p.creator_id, p.hash, project.photo_count, args.sha256, ...urls]));
  if (sha256(batchProof.join('\n')) !== reviewed || !batchProof.includes(receipt)) {
    throw forbidden('This asset is outside the reviewed CompanyCam transfer.');
  }
  if (p.id !== args.sourceId || p.project_id !== args.projectId || project.id !== p.project_id || p.company_id !== project.company_id ||
      p.photo_url !== 'https://app.companycam.com/assets/Image/' + p.id ||
      args.comments.some(c => c.photo_id && c.photo_id !== p.id) || args.tags.some(t => t.company_id && t.company_id !== p.company_id)) {
    throw badRequest('The source, photo and project must match.');
  }
  const filing = sha256(JSON.stringify([receipt, args.customerId, args.jobId, args.native?.photoId ?? null, args.native?.sha256 ?? null]));
  if (sha256(args.filingProof.join('\n')) !== reviewedFilings || !args.filingProof.includes(filing)) {
    throw conflict('Use the reviewed customer, job and exact app photo, if present.');
  }
  return receipt;
}

const sourceRef = (id: string) => 'companycam:photo:' + id;
async function inspect(db: Db, args: Input) {
  const { customerId, jobId, sourceId, projectId } = args;
  const prior = await photoArchiveReceipt(db);
  if (!prior || !(args.photo.created_at * 1000 > Date.parse(prior.checkedAt))) {
    throw conflict('Only uploads after a verified, disconnected archive are eligible.');
  }
  // Serialize both inspections so concurrent calls never see a ledger
  // read from before a commit alongside photo metadata read afterwards.
  for (const key of ['project:' + projectId, 'photo:' + sourceId, 'digest:' + args.sha256]) {
    await db.execute(sql`select pg_advisory_xact_lock(hashtext('companycam-incremental'), hashtext(${key}))`);
  }
  const [client] = await db.select({ id: customers.id }).from(customers)
    .where(and(eq(customers.id, customerId), eq(customers.isActive, true), visibleCustomer())).for('share');
  if (!client) throw conflict('Select an active client.');
  const [folder] = await db.select().from(companycamProjects).where(eq(companycamProjects.ccId, projectId)).for('share');
  const separate = sha256('source:' + sourceId) === separatePhoto;
  if (folder && (!['resolved', 'matched', 'new_customer'].includes(folder.decision) || folder.photoFolder?.company ||
      folder.customerId !== customerId || (!separate && folder.jobId && folder.jobId !== jobId))) {
    throw conflict('The existing source project has a different filing decision. Check the original project and customer.');
  }
  const [job] = jobId ? await db.select({ site: projects.propertyId }).from(projects)
    .where(and(eq(projects.id, jobId), eq(projects.customerId, customerId))).for('share') : [];
  if (jobId && !job) throw conflict('The job does not belong to this client.');
  if (separate) {
    if (!folder?.jobId || !job?.site || !jobId || jobId === folder.jobId ||
        sha256(JSON.stringify([sourceId, args.sha256, customerId, folder.jobId, jobId])) !== separateFiling) {
      throw conflict('This equipment photo must be filed on its separately verified job.');
    }
    const [previous] = await db.select({ id: projects.id }).from(projects)
      .where(and(eq(projects.id, folder.jobId), eq(projects.customerId, customerId), eq(projects.propertyId, job.site))).for('share');
    if (!previous) throw conflict('The reviewed jobs no longer share one client and site.');
  }
  const [ledger] = await db.select().from(companycamPhotos).where(eq(companycamPhotos.ccId, sourceId));
  const [copy] = await db.select({ id: photos.id, customer: photos.customerId, job: photos.jobId, deleted: photos.deletedAt,
    project: sql<string>`${photos.extra}->'companycam'->>'projectId'`, hash: files.sha256 })
    .from(photos).innerJoin(files, eq(files.id, photos.originalFileId))
    .where(and(eq(photos.source, 'companycam'), eq(photos.sourceRef, sourceRef(sourceId))));
  if (args.native) {
    const [row] = await db.select({ photo: photos, file: files }).from(photos).innerJoin(files, eq(files.id, photos.originalFileId))
      .where(eq(photos.id, args.native.photoId)).for('update');
    if (copy || !row || row.photo.source !== 'app' || row.photo.deletedAt || row.photo.customerId !== customerId ||
        row.photo.jobId !== jobId || row.photo.takenAt.getTime() !== args.photo.captured_at * 1000 ||
        row.file.module !== 'photos' || row.file.entity !== 'photo' || row.file.entityId !== row.photo.id ||
        row.file.sha256 !== args.native.sha256 || row.file.sha256 === args.sha256) {
      throw conflict('The reviewed app original, capture time or filing has changed. No copy was made.');
    }
    const meta = row.photo.extra.companycam as Record<string, unknown> | undefined;
    if (ledger || 'companycam' in row.photo.extra) {
      if (!folder || !ledger || ledger.status !== 'copied' || ledger.photoId !== row.photo.id || ledger.ccProjectId !== projectId ||
          meta?.photoId !== sourceId || meta.projectId !== projectId || typeof meta.alternateOriginalFileId !== 'string') {
        throw conflict('The existing app photo has different or incomplete archive information.');
      }
      const [alt] = await db.select({ id: files.id }).from(files).where(and(eq(files.id, meta.alternateOriginalFileId),
        eq(files.module, 'photos'), eq(files.entity, 'photo'), eq(files.entityId, row.photo.id), eq(files.sha256, args.sha256)));
      if (!alt) throw conflict('The archived alternate must be checked before continuing.');
      return { status: 'already_present', alternate: true, id: row.photo.id } as const;
    }
  } else if (copy || ledger) {
    if (!copy || !folder || copy.deleted || copy.project !== projectId || copy.customer !== customerId || copy.job !== jobId ||
        copy.hash !== args.sha256 || ledger?.photoId !== copy.id || ledger.ccProjectId !== projectId || ledger.status !== 'copied') {
      throw conflict('The source ID already exists with a different, incomplete or deleted record. No change was made.');
    }
    return { status: 'already_present', id: copy.id } as const;
  }
  const [duplicate] = await db.select({ id: photos.id, deleted: photos.deletedAt }).from(photos)
    .innerJoin(files, eq(files.id, photos.originalFileId)).where(eq(files.sha256, args.sha256)).limit(1);
  if (duplicate) return { status: 'hash_conflict', id: duplicate.id, deleted: !!duplicate.deleted } as const;
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(companycamPhotos)
    .where(and(eq(companycamPhotos.ccProjectId, projectId), eq(companycamPhotos.status, 'copied')));
  const local = count!.n;
  if (local >= args.project.photo_count || (!folder && local) || (folder?.ccPhotoCount ?? 0) > args.project.photo_count) {
    throw conflict('The source project count conflicts with the archive. Review the roster.');
  }
  return { status: 'ready', alternate: !!args.native, newProject: !folder, local, expected: args.project.photo_count,
    folderJobId: folder?.jobId ?? null, separate } as const;
}

async function download(args: Input) {
  const client = new CompanyCamClient('', { strictOriginals: true, deadline: Date.now() + 60_000 });
  const r = renditions(args.photo);
  if (!r.original || !r.display || !r.thumbnail || !r.annotated) throw badRequest('Missing CompanyCam image sizes.');
  const jpeg = async (url: string) => {
    const blob = await client.download(url).catch(() => { throw conflict('CompanyCam image unavailable. No photo was added.'); });
    if (blob.contentType !== 'image/jpeg' || !imageSize(blob.data) || blob.data[0] !== 0xff || blob.data[1] !== 0xd8) {
      throw conflict('Expected a complete JPEG image from CompanyCam.');
    }
    return blob;
  };
  const original = await jpeg(r.original);
  if (sha256(original.data) !== args.sha256) throw conflict('The source original does not match its reviewed checksum.');
  if (args.native) {
    if (r.annotated !== r.original) throw conflict('A separate annotated image requires individual review.');
    return { original, display: null, thumbnail: null, annotated: null };
  }
  const display = await jpeg(r.display), thumbnail = await jpeg(r.thumbnail);
  const annotated = r.annotated === r.original ? null : await jpeg(r.annotated);
  return { original, display, thumbnail, annotated };
}

async function importOne(args: Input, { db, principal, req }: ToolContext) {
  if (!await isOperationsOwner(db, principal)) throw forbidden('Only the company owner may verify and import this batch.');
  const receipt = checkSource(args);
  const { photo: p, project, customerId, jobId, sourceId, projectId } = args;
  const status = await db.transaction(tx => inspect(tx, args));
  if (args.preview || status.status !== 'ready') return status;
  const storage = getStorage();
  if (storage.kind !== 'blob' && env().NODE_ENV !== 'test') throw conflict('Private Blob storage is required.');
  const images = await download(args);
  const tags = args.tags.map(t => t.display_value || t.value || '').filter(Boolean);
  const comments = args.comments.map(c => ({ author: c.creator_name ?? null, at: new Date(c.created_at * 1000).toISOString(), text: c.content }));
  const now = new Date(), md5Ok = p.hash === images.original.md5;
  const result = await db.transaction(async tx => {
    if (!await isOperationsOwner(tx, principal)) throw forbidden();
    const checked = await inspect(tx, args);
    if (checked.status !== 'ready') return checked;
    const next = checked.local + 1, complete = next === checked.expected;
    const counts = { ccPhotoCount: checked.expected, photosSeen: next, importState: complete ? 'done' : 'pending',
      verifyState: complete ? 'done' : null, verifiedAt: complete ? now : null, verifiedCcCount: complete ? checked.expected : null,
      verifiedLocalCount: complete ? next : null, verifySeen: next, updatedAt: now, ccUpdatedAt: new Date(project.updated_at * 1000) };
    // Never change the old project's assignment, or move any previous photos.
    if (checked.newProject) {
      await tx.insert(companycamProjects).values({ ccId: projectId, name: project.name, address: project.address,
        decision: 'resolved', method: 'picked', customerId, jobId, resolvedByName: principal.name, resolvedAt: now, ...counts });
    } else {
      await tx.update(companycamProjects).set(counts).where(eq(companycamProjects.ccId, projectId));
    }
    const coord = p.coordinates && (p.coordinates.lat || p.coordinates.lon) ? p.coordinates : null;
    const companycam = {
      companyId: p.company_id, photoId: sourceId, projectId, projectName: project.name, projectArchived: project.archived,
      photoUrl: p.photo_url, internal: p.internal, creatorId: p.creator_id, creatorType: p.creator_type,
      capturedAt: p.captured_at, createdAt: p.created_at, updatedAt: p.updated_at, description: p.description,
      hash: p.hash, md5Matches: md5Ok, kinds: p.uris.map(u => u.type), annotationIsOriginal: !images.annotated,
      commentsChecked: true, comments: args.comments, tags: args.tags, receipt,
      creatorName: p.creator_name, coordinates: p.coordinates,
    };
    let photoId: string;
    let alternateFileId: string | undefined;
    if (args.native) {
      // Keep the original, thumbnails, edits, notes, ownership and all links intact.
      photoId = args.native.photoId;
      const alt = await saveFile(tx, { module: 'photos', entity: 'photo', entityId: photoId,
        filename: `${photoId}-companycam.jpg`, ...images.original, uploadedById: principal.userId });
      alternateFileId = alt.id;
      const extra = { companycam: { ...companycam, alternateOriginalFileId: alt.id, nativeSha256: args.native.sha256 } };
      await tx.update(photos).set({ extra: sql`${photos.extra} || ${JSON.stringify(extra)}::jsonb` }).where(eq(photos.id, photoId));
    } else {
      const saved = await savePhoto(tx, {
        ...images, customerId, jobId, source: 'companycam', sourceRef: sourceRef(sourceId),
        takenAt: new Date(p.captured_at * 1000), takenByName: p.creator_name, tags, lat: coord?.lat, lng: coord?.lon,
        caption: captionText(typeof p.description === 'string' ? p.description : p.description?.plain_text_content || p.description?.html_content),
        extra: { comments, companycam },
      });
      if (!saved.created) throw conflict('This source photo changed during the transfer.');
      photoId = saved.photoId;
    }
    const bytes = Object.values(images).reduce((sum, blob) => sum + (blob?.data.length ?? 0), 0);
    await tx.insert(companycamPhotos).values({ ccId: sourceId, ccProjectId: projectId, photoId,
      status: 'copied', bytes, tags, md5Ok });
    await audit(tx, req, { module: 'photos', action: 'companycam.incremental', entity: 'photo', entityId: photoId,
      after: { sourceId, projectId, customerId, jobId, sha256: args.sha256, bytes, receipt,
        ...(args.native ? { alternate: true, nativeSha256: args.native.sha256 } : {}),
        ...(checked.separate ? { folderJobId: checked.folderJobId, reason: 'Equipment label matches the separate media room list at this site.' } : {}) } });
    return { status: 'imported', id: photoId, alternateFileId, local: next, expected: checked.expected } as const;
  });
  if (result.status !== 'imported') return result;
  // A successful upload is not a successful read. A failed readback needs
  // inspection through companycam_archive_check, never another blind upload.
  const { alternateFileId, ...reply } = result;
  const stored = await db.select().from(files).where(and(eq(files.module, 'photos'), eq(files.entity, 'photo'), eq(files.entityId, result.id),
    alternateFileId ? sql`(${files.id} = ${alternateFileId} or ${files.id} =
      (select ${photos.originalFileId} from ${photos} where ${photos.id} = ${result.id}))` : undefined));
  const expected = Object.values(images).flatMap(b => b ? [sha256(b.data)] : []);
  if (args.native) expected.push(args.native.sha256);
  const read = await Promise.all(stored.map(async f => {
    const data = await storage.get(f.storageKey).catch(() => null);
    return data && data.length === f.size && sha256(data) === f.sha256 ? f.sha256 : '';
  }));
  return { ...reply, alternate: !!args.native, verified: read.sort().join(',') === expected.sort().join(','), sha256: args.sha256, bytes: images.original.data.length };
}

registerTool({
  name: 'companycam_import_one', module: 'crm', prefix: 'companycam', access: 'write',
  strictInput: true, permitted: p => p.isAdmin && editsAllPhotos(p),
  description: 'Owner with CRM and Photos write. Preview or save one exact reviewed post-archive CompanyCam original and its renditions. Supply source photo, project, comments, tags, independent SHA-256 and approved batch and filing proofs. For reviewed app matches supply native ID and SHA-256 to save a private alternate on the existing photo. Verify the exact customer and optional job first. One equipment photo has a separately reviewed job at the same site. Never restores, replaces or moves existing photos. No tokens, scheduled sync or historical import.',
  input, handler: importOne,
});
