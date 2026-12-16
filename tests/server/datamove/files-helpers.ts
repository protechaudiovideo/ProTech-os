// Shared bits for the file-move tests: an in-memory storage that, like the real ones, never overwrites.
import { createHash } from 'node:crypto';
import type { FileStorage } from '../../../server/platform/files';

export function memoryStorage() {
  const files = new Map<string, { data: Buffer; contentType: string }>();
  const puts: string[] = [];
  const storage: FileStorage = {
    kind: 'local',
    async put(key, data, contentType) {
      puts.push(key);
      if (files.has(key)) throw new Error('exists');
      files.set(key, { data: Buffer.from(data), contentType });
    },
    async get(key) {
      return files.get(key)?.data ?? null;
    },
    async delete(key) {
      files.delete(key);
    },
    async exists(key) {
      return files.has(key);
    },
  };
  return { storage, files, puts };
}

export const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** Deterministic bytes of a given size (not random, so failures repeat). */
export function bytes(size: number, seed = 1): Buffer {
  const b = Buffer.alloc(size);
  let x = seed * 2654435761;
  for (let i = 0; i < size; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  return b;
}
