import sharp from 'sharp';
import { z } from 'zod';
import { LIMITS } from '@shared/proposals/constants';
import type { AppContext, Principal } from '../context';
import { sha256Hex } from '../ids';
import { readAsset, saveAsset, sniffImage } from './assets';
import { searchTextFor } from './catalog';
import { getProduct } from './repo';
import { invalid } from '../http/errors';

const target = z.object({ id: z.string().min(1).max(100), updatedAt: z.string().min(1).max(80) });
export const maintenanceBatch = z.discriminatedUnion('action', [
  z.object({ action: z.literal('photos'), rows: z.array(target).min(1).max(12) }),
  z.object({ action: z.literal('copy'), rows: z.array(target.extend({
    name: z.string().trim().min(1).max(180), description: z.string().trim().min(1).max(3000),
  }).strict()).min(1).max(50) }),
]);

// Resolve only existing catalog references. No arbitrary URL fetch, redirects or forwarded credentials.
export function photoOrigin(raw: string) {
  const u = new URL(raw);
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.search || u.hash ||
    !((u.hostname === 'files.d-tools.com' && u.pathname.startsWith('/Visualizations/')) ||
      (u.hostname === 'dtcloudprodstorage.blob.core.windows.net' && u.pathname.startsWith('/tenants/'))))
    throw invalid('Upload this image from a file instead.');
  return u;
}

export async function downloadPhoto(ctx: AppContext, url: string) {
  const response = await ctx.fetch(photoOrigin(url), { redirect: 'error', signal: AbortSignal.timeout(12000), credentials: 'omit' });
  const max = LIMITS.assetBytes;
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel();
    throw invalid('Image unavailable or too large.');
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > max) throw invalid('Image exceeds upload limit.');
      parts.push(value);
    }
  } finally { await reader.cancel(); }
  let bytes: Buffer = Buffer.concat(parts);
  // Two D-Tools products use AVIF. Preserve the full frame in a supported lossless format.
  if (bytes.toString('ascii', 4, 12) === 'ftypavif') {
    bytes = await sharp(bytes, { limitInputPixels: 25_000_000 }).png().toBuffer();
    if (bytes.length > max) throw invalid('Image exceeds upload limit.');
  }
  const kind = sniffImage(bytes);
  if (!kind) throw invalid('Unsupported device photo.');
  // Decode a thumbnail to reject corrupt/truncated files, keeping the original unchanged.
  await sharp(bytes, { limitInputPixels: 25_000_000, failOn: 'warning' }).resize(32,32,{fit:'inside'}).toBuffer();
  return { bytes, kind };
}

async function privatePhoto(ctx: AppContext, p: Principal, url: string, pending: Map<string, Promise<string>>) {
  const { bytes, kind } = await downloadPhoto(ctx, url);
  const hash = sha256Hex(bytes);
  const existing = pending.get(hash);
  if (existing) return existing;
  const task = (async () => {
    const found = await ctx.db.prepare('SELECT id FROM assets WHERE tenant_id = ? AND sha256 = ? LIMIT 1').get(p.tenantId, hash);
    const asset = found ?? await saveAsset(ctx, p, 'product-' + hash.slice(0,16) + '.' + kind.ext, bytes);
    const saved = await readAsset(ctx, p.tenantId, asset.id);
    if (sha256Hex(saved.bytes) !== hash) throw invalid('Saved image did not match.');
    return '/api/assets/' + asset.id;
  })();
  pending.set(hash, task);
  return task;
}

export async function applyMaintenance(ctx: AppContext, principal: Principal, batch: z.infer<typeof maintenanceBatch>) {
  const pending = new Map<string, Promise<string>>();
  const results: {id: string; status: 'saved' | 'unchanged' | 'conflict' | 'failed'}[] = [];
  const tenant = principal.tenantId;
  const rows = [...batch.rows];
  async function worker() {
    for (let row; (row = rows.shift());) {
      const { id, updatedAt } = row;
      try {
        const product = await getProduct(ctx.db, tenant, id);
        if (!product || product.updatedAt !== updatedAt) {
          results.push({ id, status: 'conflict' }); continue;
        }
        let result;
        if ('name' in row) {
          const { name, description } = row;
          const search = searchTextFor({ ...product, name, description });
          result = await ctx.db.prepare('UPDATE products SET name=?, description=?, search_text=?, updated_at=? WHERE tenant_id=? AND id=? AND updated_at=?')
            .run(name, description, search, ctx.clock.now().toISOString(), tenant, id, updatedAt);
        } else {
          if (!product.imageUrl || product.imageUrl.startsWith('/api/assets/')) {
            results.push({ id, status: 'unchanged' }); continue;
          }
          const url = await privatePhoto(ctx, principal, product.imageUrl, pending);
          result = await ctx.db.prepare("UPDATE products SET image_url=?, source_url=CASE WHEN source_url='' THEN ? ELSE source_url END, updated_at=? WHERE tenant_id=? AND id=? AND updated_at=? AND image_url=?")
            .run(url, product.imageUrl, ctx.clock.now().toISOString(), tenant, id, updatedAt, product.imageUrl);
        }
        results.push({ id, status: result.changes === 1 ? 'saved' : 'conflict' });
      } catch {
        ctx.log.warn('catalog.maintenance_failed', { productId: id, action: batch.action });
        results.push({ id, status: 'failed' });
      }
    }
  }
  await Promise.all(Array.from({length: 4}, worker));
  return { results };
}
