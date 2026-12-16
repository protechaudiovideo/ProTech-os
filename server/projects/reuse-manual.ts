import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { manualCoverage } from '@shared/projects/catalog-manuals';
import { productManuals } from '@shared/schema/projects';
import { getDb } from '../db';
import { manualLocation } from './mcp-files';

const request = z.object({
  fileName: z.string().max(300).refine(s => !/[\\/\x00-\x1f]/.test(s) && !!manualCoverage(s)),
  size: z.number().int().positive().max(100 * 1024 * 1024),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});

// A same-size file is only a candidate. Keep its storage key, display title, ID and project links.
// Prefix the previous filename with the verified manufacturer and model list for exact matching.
export async function reuseManual(input: unknown, download: (key: string, size: number) => Promise<Buffer>) {
  const parsed = request.safeParse(input);
  if (!parsed.success) return { status: 400, message: 'Check the PDF name, size and fingerprint.' };
  const { fileName, size, digest } = parsed.data;
  const db = getDb();
  const candidates = await db.select().from(productManuals).where(eq(productManuals.fileSize, size)).limit(11);
  if (candidates.length > 10) return { status: 409, message: 'Review same-size manuals first.' };
  const prefix = fileName.split(/\s+-\s+/).slice(0, 2).join(' - ') + ' - ';
  for (const candidate of candidates) {
    const key = manualLocation(candidate.fileUrl).objectName;
    if (!key) continue;
    const data = await download(key, size);
    if (data.length !== size || createHash('sha256').update(data).digest('hex') !== digest) continue;
    if (candidate.fileName.startsWith(prefix)) return { status: 200, reused: true };
    if (manualCoverage(candidate.fileName)) return { status: 409, message: 'This PDF already has different model codes.' };
    const next = prefix + candidate.fileName;
    if (next.length > 500 || !manualCoverage(next)) return { status: 409, message: 'Review the existing PDF filename.' };
    const updated = await db.update(productManuals).set({ fileName: next }).where(and(
      eq(productManuals.id, candidate.id), eq(productManuals.fileUrl, candidate.fileUrl),
      eq(productManuals.fileName, candidate.fileName),
    )).returning({ id: productManuals.id });
    return updated.length ? { status: 200, reused: true } : { status: 409, message: 'Manual changed. Refresh and try again.' };
  }
  return { status: 200, reused: false };
}
