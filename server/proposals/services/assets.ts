import { LIMITS } from '@shared/proposals/constants';
import type { AppContext, Principal } from '../context';
import { invalid, notFound, tooLarge } from '../http/errors';
import { newId, sha256Hex } from '../ids';
import { storageFor } from './storage';

/** Uploaded image assets: PNG, JPEG, WebP only (validated from bytes), ≤5 MB, tenant-owned. */

export type ImageKind = { contentType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: 'png' | 'jpg' | 'webp' };

export function sniffImage(bytes: Uint8Array): ImageKind | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return { contentType: 'image/png', ext: 'png' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { contentType: 'image/jpeg', ext: 'jpg' };
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { contentType: 'image/webp', ext: 'webp' };
  }
  return null;
}

export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'image';
  const clean = base.normalize('NFKC').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+/, '').replace(/-+/g, '-').slice(0, 120);
  return clean || 'image';
}

export interface AssetRecord {
  id: string;
  url: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
}

export async function saveAsset(ctx: AppContext, p: Principal, filename: string, bytes: Uint8Array): Promise<AssetRecord> {
  if (bytes.byteLength === 0) throw invalid('The file is empty.');
  if (bytes.byteLength > LIMITS.assetBytes) throw tooLarge('Images must be 5 MB or smaller.');
  const kind = sniffImage(bytes);
  if (!kind) throw invalid('Only PNG, JPEG and WebP images are accepted (checked from the file contents). SVG and other formats are not supported.');
  const id = newId('as', 14);
  const key = `${p.tenantId}/${id}.${kind.ext}`;
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  await storageFor(ctx).put(key, buf, kind.contentType);
  const rec: AssetRecord = {
    id,
    url: `/api/assets/${id}`,
    filename: sanitizeFilename(filename),
    contentType: kind.contentType,
    sizeBytes: bytes.byteLength,
    sha256: sha256Hex(buf),
    createdAt: ctx.clock.now().toISOString(),
  };
  await ctx.db
    .prepare('INSERT INTO assets (id, tenant_id, storage_key, filename, content_type, size_bytes, sha256, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, p.tenantId, key, rec.filename, rec.contentType, rec.sizeBytes, rec.sha256, rec.createdAt);
  ctx.log.info('asset.uploaded', { assetId: id, bytes: rec.sizeBytes, type: rec.contentType });
  return rec;
}

export async function readAsset(ctx: AppContext, tenantId: string, id: string): Promise<{ bytes: Buffer; contentType: string; filename: string }> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw notFound('Image');
  const row = await ctx.db.prepare('SELECT storage_key, content_type, filename FROM assets WHERE tenant_id = ? AND id = ?').get(tenantId, id) as
    | { storage_key: string; content_type: string; filename: string }
    | undefined;
  if (!row) throw notFound('Image');
  const bytes = await storageFor(ctx).get(row.storage_key);
  if (!bytes) throw notFound('Image');
  return { bytes, contentType: row.content_type, filename: row.filename };
}
