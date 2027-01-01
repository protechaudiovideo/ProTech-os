// A failed thumbnail copy can be retried without restoring, moving or reimporting
// the photo. The admin supplies only the exact source rendition and its bindings.
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { companycamPhotos, files, photos } from '@shared/schema';
import { audit } from '../../core/audit';
import { badRequest, conflict } from '../../lib/http';
import { sha256 } from '../../lib/crypto';
import { canDeletePhotos } from '../../photos/service';
import { getStorage, saveFile } from '../../platform/files';
import { registerTool } from '../../platform/mcp';
import { tuning } from './client';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const mismatch = () => conflict('Check the original, source IDs, thumbnail and outstanding warning again.');

async function thumbnailType(data: Buffer) {
  const { default: sharp } = await import('sharp');
  try {
    const image = sharp(data, { limitInputPixels: 1024 * 1024, failOn: 'warning' });
    const meta = await image.metadata();
    if (meta.format !== 'jpeg' && meta.format !== 'png' && meta.format !== 'webp') return null;
    if (!meta.width || !meta.height || (meta.pages ?? 1) !== 1 || Math.max(meta.width, meta.height) > 1024) return null;
    await image.raw().toBuffer(); // Force a full decode, but store the unmodified source bytes.
    return { contentType: 'image/' + meta.format, ext: meta.format === 'jpeg' ? 'jpg' : meta.format };
  } catch { return null; }
}

registerTool({
  name: 'companycam_repair_thumbnail', module: 'crm', prefix: 'companycam', access: 'write',
  strictInput: true, permitted: canDeletePhotos,
  description: 'Admin, CRM and Photos write. Attach the exact source thumbnail to one verified CompanyCam photo with a sole thumbnail warning. Check source and project IDs, both SHA-256 checksums and the fresh CompanyCam thumbnail first. No import, restoration or replacement. Verify via companycam_archive_check.',
  input: {
    photoId: z.uuid(), sourceId: id, projectId: id, originalSha256: digest, thumbnailSha256: digest,
    thumbnailBase64: z.string().min(4).max(699052).base64(),
  },
  async handler(args, { db, req, principal }) {
    const data = Buffer.from(args.thumbnailBase64, 'base64');
    if (data.length > 512 * 1024 || sha256(data) !== args.thumbnailSha256 || args.thumbnailSha256 === args.originalSha256)
      throw badRequest('Check the source thumbnail and SHA-256 checksum.');
    const kind = await thumbnailType(data);
    if (!kind) throw badRequest('Use a valid JPEG, PNG or WebP thumbnail up to 1024 pixels.');
    const storage = getStorage();
    return db.transaction(async tx => {
      const [row] = await tx.select({ p: photos, c: companycamPhotos, f: files }).from(photos)
        .innerJoin(companycamPhotos, eq(companycamPhotos.ccId, args.sourceId))
        .innerJoin(files, eq(files.id, photos.originalFileId))
        .where(and(eq(photos.id, args.photoId), eq(photos.source, 'companycam'),
          eq(photos.sourceRef, 'companycam:photo:' + args.sourceId))).for('update');
      if (!row) throw mismatch();
      const { p, c, f } = row;
      const cc = p.extra.companycam as Record<string, unknown> | undefined;
      if (c.status !== 'copied' || c.photoId !== p.id || c.ccProjectId !== args.projectId ||
          cc?.photoId !== args.sourceId || cc?.projectId !== args.projectId || f.module !== 'photos' ||
          f.entity !== 'photo' || f.entityId !== p.id || !f.storageKey.startsWith('photos/') ||
          f.size <= 0 || f.size > tuning.maxDownloadBytes || f.sha256 !== args.originalSha256) throw mismatch();
      const original = await storage.get(f.storageKey);
      if (!original || original.length !== f.size || sha256(original) !== f.sha256) throw mismatch();

      const verify = async (file: typeof files.$inferSelect) => {
        if (file.module !== 'photos' || file.entity !== 'photo' || file.entityId !== p.id ||
            !file.storageKey.startsWith('photos/') || file.size !== data.length || file.sha256 !== args.thumbnailSha256) throw mismatch();
        const copy = await storage.get(file.storageKey);
        if (!copy || !copy.equals(data)) throw mismatch();
      };
      const receipt = { id: p.id, sourceId: args.sourceId, thumbnailSha256: args.thumbnailSha256, bytes: data.length };
      if (p.thumbFileId) {
        const recovered = cc.thumbnailRecovery as { digest?: string } | undefined;
        if (c.lastError || recovered?.digest !== args.thumbnailSha256) throw mismatch();
        const [existing] = await tx.select().from(files).where(eq(files.id, p.thumbFileId));
        if (!existing) throw mismatch();
        await verify(existing);
        return { ...receipt, attached: false };
      }
      if (!c.lastError?.startsWith('thumbnail:') || !Array.isArray(cc.notCopied) || cc.notCopied.length !== 1 ||
          typeof cc.notCopied[0] !== 'string' || cc.notCopied[0].slice(0, 500) !== c.lastError || cc.thumbnailRecovery) throw mismatch();

      const now = new Date();
      const thumb = await saveFile(tx, { module: 'photos', filename: p.id + '-thumb.' + kind.ext,
        contentType: kind.contentType, data, entity: 'photo', entityId: p.id, uploadedById: principal.userId });
      try {
        await verify(thumb);
        const { notCopied, ...kept } = cc;
        const thumbnailRecovery = { at: now.toISOString(), digest: args.thumbnailSha256, previousWarning: notCopied[0] };
        await tx.update(photos).set({ thumbFileId: thumb.id, updatedAt: now, updatedById: principal.userId,
          extra: { ...p.extra, companycam: { ...kept, thumbnailRecovery } } }).where(eq(photos.id, p.id));
        await tx.update(companycamPhotos).set({ lastError: null, bytes: sql`${companycamPhotos.bytes} + ${data.length}`,
          updatedAt: now }).where(eq(companycamPhotos.id, c.id));
        await audit(tx, req, { module: 'photos', action: 'companycam.thumbnail_repaired', entity: 'photo',
          entityId: p.id, before: { warning: 'thumbnail' }, after: { fileId: thumb.id, bytes: data.length } });
      } catch (err) {
        // Only this transaction's new, never-committed upload is eligible for cleanup.
        await storage.delete(thumb.storageKey).catch(() => {});
        throw err;
      }
      return { ...receipt, attached: true };
    });
  },
});
