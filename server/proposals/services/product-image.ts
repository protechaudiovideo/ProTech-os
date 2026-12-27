import { isSafeImageUrl } from '@shared/proposals/schemas';

/** Prefer the reviewed proposal photo. Only a directly linked catalog product
 * can supply a fallback. Core catalog links must be HTTPS, never private asset
 * paths. Use this when creating lines, not when reading a published document. */
export function productImage(curated: string | undefined, core?: string | null): string {
  if (curated && isSafeImageUrl(curated)) return curated;
  return core?.startsWith('https://') && isSafeImageUrl(core) ? core : '';
}
