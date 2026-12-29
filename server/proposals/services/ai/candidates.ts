import type { Product } from '@shared/proposals/schemas';
import type { TranscriptSegment } from '@shared/proposals/transcript';
import type { DB } from '../../db';
import { escapeLike } from '../catalog';
import { draftProductPricing } from '../draftPricing';
import { mapProduct, type ProductRow } from '../repo';

/**
 * Bounded catalog retrieval for AI analysis: never sends the whole catalog.
 * Picks up to 40 useful transcript tokens (frequency-ranked, stopwords removed,
 * model-number-like tokens kept) and returns up to 150 priced products ranked by
 * how many token occurrences they match. needs_price products are excluded.
 */
export const CANDIDATE_LIMIT = 150;
export const TOKEN_LIMIT = 40;

const STOPWORDS = new Set(
  `the and for are but not you all any can had her was one our out day get has him his how man new now old see two way who boy did its let put say she too use that with have this will your from they know want been good much some time very when come here just like long make many more only over such take than them well were what into also okay yeah yes like then there their would could should about which other where these those because really think going thing things gonna wanna kind sort maybe right just sure well thanks thank hello call today tomorrow want need needs would we'd we'll i'm it's that's don't can't doesn't
  speaker room rooms house home want wants wanted price prices budget please also around probably something anything everything little whole every each`.split(/\s+/),
);

export function transcriptTokens(segments: TranscriptSegment[], limit = TOKEN_LIMIT): string[] {
  const counts = new Map<string, { n: number; first: number }>();
  let pos = 0;
  for (const s of segments) {
    for (const raw of s.text.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}+-]+/u)) {
      const t = raw.replace(/^[-+]+|[-+]+$/g, '');
      if (!t) continue;
      const hasDigit = /\d/.test(t);
      if (hasDigit ? t.length < 2 : t.length < 3) continue;
      if (STOPWORDS.has(t)) continue;
      if (/^\d+$/.test(t) && t.length < 3) continue;
      const c = counts.get(t);
      if (c) c.n++;
      else counts.set(t, { n: 1, first: pos++ });
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1].n - a[1].n || a[1].first - b[1].first)
    .slice(0, limit)
    .map(([t]) => t);
}

export async function retrieveCandidates(db: DB, tenantId: string, segments: TranscriptSegment[], extraText = ''): Promise<{ products: Product[]; tokens: string[] }> {
  const tokens = transcriptTokens(extraText ? [...segments, { id: 'X', speaker: '', start: '', end: '', text: extraText }] : segments);
  const scores = new Map<string, number>();
  const stmt = db.prepare(
    "SELECT id FROM products WHERE tenant_id = ? AND is_active AND pricing_status != 'needs_price' AND search_text LIKE ? ESCAPE '\\' LIMIT 400",
  );
  for (const [i, t] of tokens.entries()) {
    const weight = TOKEN_LIMIT - i + (/\d/.test(t) ? 10 : 0);
    for (const r of (await stmt.all(tenantId, `%${escapeLike(t)}%`)) as { id: string }[]) scores.set(r.id, (scores.get(r.id) ?? 0) + weight);
  }
  const top = [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, CANDIDATE_LIMIT)
    .map(([id]) => id);
  const get = db.prepare("SELECT * FROM products WHERE tenant_id = ? AND is_active AND id = ? AND pricing_status != 'needs_price'");
  const rows: ProductRow[] = [];
  for (const id of top) {
    const r = (await get.get(tenantId, id)) as ProductRow | undefined;
    if (r) rows.push(r);
  }
  const pricing = await draftProductPricing();
  const products = rows.map(mapProduct).flatMap((product) => {
    const priceCents = pricing(product);
    return priceCents === null ? [] : [{ ...product, priceCents }];
  });
  return { products, tokens };
}
