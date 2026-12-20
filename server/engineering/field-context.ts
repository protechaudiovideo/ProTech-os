// Same job link as the materials list. Only project equipment and public technical
// details are projected. No contacts, financials, credential fields or serials.
import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import sharp from 'sharp';
import type { EngineeringContext, EngineeringLine } from '@shared/engineering';
import { catalogManualIndex } from '@shared/projects/catalog-manuals';
import { isSafeHttpsUrl } from '@shared/proposals/schemas';
import { files, photos, projects } from '@shared/schema';
import { items, projects as lists, productManuals } from '@shared/schema/projects';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { badRequest, notFound } from '../lib/http';
import { assertSee } from '../photos/service';
import { getStorage } from '../platform/files';
import { manualFileStatuses } from '../projects/manual-files';
import { enrichManuals } from './manuals';
import { localReview } from './research-checks';
import { excerpt } from './sources';

export async function fieldContext(db: Db, jobId: string, text: string) {
  const rows = await db
    .select({
      id: items.id,
      name: items.itemName,
      model: items.modelPartSku,
      brand: items.brand,
      room: items.location,
      system: items.system,
      category: items.category,
      quantity: items.qtyRequired,
    })
    .from(items)
    .innerJoin(lists, eq(items.projectId, lists.id))
    .where(and(eq(lists.coreProjectId, jobId), or(isNull(lists.status), ne(lists.status, 'Archived'))))
    .orderBy(items.id)
    .limit(500);
  const tokens = new Set(text.toLowerCase().split(/[^a-z0-9._+-]+/));
  const clean = (s: string | null) => excerpt(s).slice(0, 90);
  const lines: EngineeringLine[] = rows
    .map((r) => ({
      id: r.id,
      productId: r.id,
      manufacturer: clean(r.brand),
      name: clean(r.name),
      model: clean(r.model),
      sku: '',
      category: clean(r.category),
      location: clean(r.room),
      system: clean(r.system),
      quantity: r.quantity ?? 0,
      description: '',
      optional: false,
      selected: true,
      optionGroup: '',
      manualIds: [],
    }))
    .filter((l) => l.model || l.name);
  const score = (line: EngineeringLine) =>
    [line.model, line.location, line.manufacturer, line.name].reduce(
      (n, s, i) => n + (s.length > 1 && text.toLowerCase().includes(s.toLowerCase()) ? 8 >> i : 0),
      0,
    );
  lines.sort((a, b) => score(b) - score(a));
  const models = [...new Set(lines.map((l) => l.model).filter(Boolean))];
  const modelNames = models.length === 1 ? models : models.filter((m) => tokens.has(m.toLowerCase()));
  const context: EngineeringContext = {
    jobId,
    quoteId: '',
    tenantId: '',
    opportunityId: '',
    title: '',
    version: 1,
    lines: lines.slice(0, 50),
    sources: [],
    warnings: [],
  };
  const candidates = context.lines.filter((l) => l.manufacturer && l.model).slice(0, 12);
  if (candidates.length) {
    const library = await db
      .select({
        id: productManuals.id,
        name: productManuals.name,
        matchName: productManuals.matchName,
        fileUrl: productManuals.fileUrl,
        fileName: productManuals.fileName,
      })
      .from(productManuals)
      .where(
        sql`not exists (select 1 from projects.feature_settings where id in ('manuals','manual_matching') and not enabled)`,
      );
    const index = catalogManualIndex(candidates, library);
    const matches = [...new Set([...index.values()].flat())].slice(0, 4);
    const statuses = await manualFileStatuses(matches);
    for (const m of matches) {
      const status = statuses.get(m.id);
      if (status !== 'stored' && !(status === 'link' && isSafeHttpsUrl(m.fileUrl))) continue;
      context.sources.push({
        id: 'manual:' + m.id,
        title: m.name,
        kind: 'manual',
        text: '',
        leadOnly: true,
        url: status === 'link' ? m.fileUrl : '/api/projects/manuals/' + encodeURIComponent(m.id) + '/file',
      });
      for (const l of candidates) if (index.get(l.id)?.includes(m)) l.manualIds.push(m.id);
    }
    await enrichManuals(db, context);
  }
  const guides = context.sources.map((s) => ({ title: s.title, url: s.url! }));
  const equipment = context.lines.map(({ name, manufacturer, model, location, quantity, system }) => ({
    name,
    manufacturer,
    model,
    location,
    quantity,
    system,
  }));
  const checks = localReview(context)
    .findings.filter((f) => f.title === 'Channel capacity')
    .map((f) => f.detail + ' ' + f.nextStep);
  return {
    modelNames,
    guides,
    details: {
      equipment,
      checks,
      manuals: context.sources
        .filter((s) => !s.leadOnly && s.text)
        .map((s) => ({ name: clean(s.title), pages: s.text })),
    },
  };
}

// Only previously authorized job photos, never external URLs. Recheck both
// customer and job identity, including when a device retries after being offline.
export async function photoFiles(db: Db, p: Principal, jobId: string, ids: string[]) {
  if (!ids.length) return [];
  assertSee(p);
  const versions = await db
    .select({
      id: photos.id,
      fileId: sql<string>`coalesce(${photos.annotatedFileId},${photos.displayFileId},${photos.originalFileId})`,
      extra: photos.extra,
    })
    .from(photos)
    .innerJoin(projects, eq(projects.id, photos.jobId))
    .where(
      and(
        eq(photos.jobId, jobId),
        sql`${photos.customerId} is not distinct from ${projects.customerId}`,
        isNull(photos.deletedAt),
        inArray(photos.id, ids),
      ),
    );
  if (versions.length !== ids.length || versions.some((v) => v.extra.videoType))
    throw notFound('Select available still photos from this job.');
  return ids.map((id) => versions.find((v) => v.id === id)!.fileId);
}

export async function fieldImages(db: Db, ids: string[]) {
  const images = [];
  for (const id of ids) {
    const [file] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, id), eq(files.module, 'photos')));
    if (!file || !/^image\/(jpeg|png|webp)$/.test(file.contentType) || file.size > 8 * 1024 * 1024)
      throw badRequest('Choose a smaller JPEG, PNG or WebP photo.');
    // Re-encode for bounded input and to remove location and other EXIF metadata.
    const data = await getStorage().get(file.storageKey);
    if (!data) throw notFound('That job photo is unavailable.');
    const jpeg = await sharp(data, { limitInputPixels: 24_000_000 })
      .rotate()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 86 })
      .toBuffer()
      .catch(() => null);
    if (!jpeg) throw badRequest('This photo is unreadable. Retake a close-up of the model and connections.');
    images.push({ type: 'input_image', image_url: 'data:image/jpeg;base64,' + jpeg.toString('base64') });
  }
  return images;
}
