import type { InventoryCatalog } from "@shared/inventory-catalog";

type SearchableItem = {
  id: string;
  name: string;
  catalog?: InventoryCatalog | null;
  barcode?: string | null;
  tags?: string[] | null;
  groupName?: string | null;
  variantLabel?: string | null;
  wireNotes?: string | null;
  folderName?: string;
  locationName?: string;
};

type ScoredItem<T> = {
  item: T;
  score: number;
  matchType: string;
};

const FIELD_WEIGHTS = {
  name: 10,
  barcode: 8,
  tags: 7,
  groupName: 5,
  variantLabel: 5,
  folderName: 4,
  locationName: 4,
  wireNotes: 2,
};

const MATCH_SCORES = {
  exact: 100,
  startsWithToken: 80,
  prefixToken: 60,
  acronym: 50,
  tagExact: 45,
  contains: 20,
};

const MIN_CONTAINS_LENGTH = 3;

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[-_/,.()]/g, ' ')
    .replace(/\s+/g, ' ');
}

function tokenize(text: string): string[] {
  return normalizeText(text).split(' ').filter(t => t.length > 0);
}

function getAcronym(text: string): string {
  const tokens = tokenize(text);
  return tokens.map(t => t[0]).join('');
}

function scoreField(
  query: string,
  fieldValue: string | null | undefined,
  fieldWeight: number
): { score: number; matchType: string } {
  if (!fieldValue) return { score: 0, matchType: 'none' };

  const normalizedQuery = normalizeText(query);
  const normalizedField = normalizeText(fieldValue);
  const queryTokens = tokenize(query);
  const fieldTokens = tokenize(fieldValue);

  if (normalizedField === normalizedQuery) {
    return { score: MATCH_SCORES.exact * fieldWeight, matchType: 'exact' };
  }

  for (const token of fieldTokens) {
    if (token === normalizedQuery) {
      return { score: MATCH_SCORES.startsWithToken * fieldWeight, matchType: 'startsWithToken' };
    }
    if (token.startsWith(normalizedQuery)) {
      return { score: MATCH_SCORES.prefixToken * fieldWeight, matchType: 'prefixToken' };
    }
  }

  const acronym = getAcronym(fieldValue);
  if (acronym === normalizedQuery || acronym.startsWith(normalizedQuery)) {
    return { score: MATCH_SCORES.acronym * fieldWeight, matchType: 'acronym' };
  }

  if (normalizedQuery.length >= MIN_CONTAINS_LENGTH && normalizedField.includes(normalizedQuery)) {
    return { score: MATCH_SCORES.contains * fieldWeight, matchType: 'contains' };
  }

  return { score: 0, matchType: 'none' };
}

function scoreTags(
  query: string,
  tags: string[] | null | undefined
): { score: number; matchType: string } {
  if (!tags || tags.length === 0) return { score: 0, matchType: 'none' };

  const normalizedQuery = normalizeText(query);

  for (const tag of tags) {
    const normalizedTag = normalizeText(tag);
    if (normalizedTag === normalizedQuery) {
      return { score: MATCH_SCORES.tagExact * FIELD_WEIGHTS.tags, matchType: 'tagExact' };
    }
    if (normalizedTag.startsWith(normalizedQuery)) {
      return { score: MATCH_SCORES.prefixToken * FIELD_WEIGHTS.tags, matchType: 'tagPrefix' };
    }
  }

  if (normalizedQuery.length >= MIN_CONTAINS_LENGTH) {
    for (const tag of tags) {
      if (normalizeText(tag).includes(normalizedQuery)) {
        return { score: MATCH_SCORES.contains * FIELD_WEIGHTS.tags, matchType: 'tagContains' };
      }
    }
  }

  return { score: 0, matchType: 'none' };
}

function linkedFields(item: SearchableItem) {
  if (item.catalog?.status !== "linked") return [];
  const { name, model, sku } = item.catalog.product;
  return [name, model, sku];
}

export function matchesInventoryText(query: string, item: SearchableItem) {
  const needle = query.toLowerCase();
  return [item.name, item.barcode, item.groupName, item.folderName, ...(item.tags ?? []), ...linkedFields(item)]
    .some(value => value?.toLowerCase().includes(needle));
}

export function scoreItem<T extends SearchableItem>(query: string, item: T): ScoredItem<T> {
  if (!query || query.trim().length === 0) {
    return { item, score: 1, matchType: 'all' };
  }

  let totalScore = 0;
  let bestMatchType = 'none';
  let bestScore = 0;

  const updateBest = (result: { score: number; matchType: string }) => {
    totalScore += result.score;
    if (result.score > bestScore) {
      bestScore = result.score;
      bestMatchType = result.matchType;
    }
  };

  const names = [item.name, ...linkedFields(item)].map(name => scoreField(query, name, FIELD_WEIGHTS.name));
  updateBest(names.reduce((best, next) => next.score > best.score ? next : best));
  updateBest(scoreField(query, item.barcode, FIELD_WEIGHTS.barcode));
  updateBest(scoreTags(query, item.tags));
  updateBest(scoreField(query, item.groupName, FIELD_WEIGHTS.groupName));
  updateBest(scoreField(query, item.variantLabel, FIELD_WEIGHTS.variantLabel));
  updateBest(scoreField(query, item.folderName, FIELD_WEIGHTS.folderName));
  updateBest(scoreField(query, item.locationName, FIELD_WEIGHTS.locationName));
  updateBest(scoreField(query, item.wireNotes, FIELD_WEIGHTS.wireNotes));

  return { item, score: totalScore, matchType: bestMatchType };
}

export function searchAndRank<T extends SearchableItem>(
  query: string,
  items: T[],
  maxResults: number = 50
): T[] {
  if (!query || query.trim().length === 0) {
    return items.slice(0, maxResults);
  }

  const normalizedQuery = normalizeText(query);
  const isShortQuery = normalizedQuery.length <= 2;

  const scored = items
    .map(item => scoreItem(query, item))
    .filter(result => {
      // For short queries (1-2 chars), require a meaningful match (not just contains)
      // For longer queries, keep all items since the caller already filtered
      if (isShortQuery) {
        return result.score > 0;
      }
      return true;
    })
    .sort((a, b) => {
      // Sort by score descending, then alphabetically by name
      if (b.score !== a.score) return b.score - a.score;
      return a.item.name.localeCompare(b.item.name);
    });

  return scored.slice(0, maxResults).map(result => result.item);
}
