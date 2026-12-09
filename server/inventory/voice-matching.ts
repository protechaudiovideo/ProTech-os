import type { Item, VoiceAlias } from "@shared/schema/inventory";

const SPOKEN_NUMBERS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000,
};

const FILLER_WORDS = new Set([
  "of", "the", "a", "an", "some", "need", "to", "please", "i", "want", "would", "like",
  "get", "me", "my", "from", "in", "on", "for", "with", "and", "or", "just", "also"
]);

const SYNONYMS: [string, string][] = [
  ["speaker cable", "speaker wire"],
  ["extension cord", "extension cable"],
  ["hdmi cable", "hdmi cord"],
  ["ethernet cable", "network cable"],
  ["cat6", "cat 6"],
  ["cat5", "cat 5"],
  ["romex", "nm wire"],
];

const WIRE_CONTEXT_WORDS = new Set([
  "speaker", "wire", "cable", "gauge", "awg", "romex", "nm", "thhn", "electrical"
]);

export function replaceSpokenNumbers(text: string): string {
  const words = text.split(/\s+/);
  const result: string[] = [];
  
  for (let i = 0; i < words.length; i++) {
    const word = words[i].toLowerCase();
    const num = SPOKEN_NUMBERS[word];
    
    if (num !== undefined) {
      if (num >= 10 && num < 100) {
        const nextWord = words[i + 1]?.toLowerCase();
        const nextNum = SPOKEN_NUMBERS[nextWord];
        if (nextNum !== undefined && nextNum < 10) {
          const hasWireContext = words.slice(i + 2, i + 5).some(w => 
            WIRE_CONTEXT_WORDS.has(w.toLowerCase())
          );
          if (hasWireContext) {
            result.push(`${num}/${nextNum}`);
            i++;
            continue;
          }
        }
      }
      result.push(String(num));
    } else {
      result.push(words[i]);
    }
  }
  
  return result.join(" ");
}

export function normalizeWireGauge(text: string): string {
  let result = text;
  result = result.replace(/(\d+)\s+(\d+)\s+(speaker|wire|cable|gauge|awg)/gi, "$1/$2 $3");
  result = result.replace(/(\d+)\s+slash\s+(\d+)/gi, "$1/$2");
  result = result.replace(/(\d+)\s*-\s*(\d+)\s+(speaker|wire|cable|gauge|awg)/gi, "$1/$2 $3");
  return result;
}

export function standardizeUnits(text: string): string {
  let result = text;
  result = result.replace(/(\d+)\s*(?:foot|feet|ft\.?)\b/gi, (_, num) => `${num}ft`);
  result = result.replace(/(\d+)\s*(?:inch|inches|in\.?)\b/gi, (_, num) => `${num}in`);
  result = result.replace(/(\d+)\s*(?:meter|meters|m\.?)\b/gi, (_, num) => `${num}m`);
  return result;
}

export function removeFillers(text: string): string {
  return text
    .split(/\s+/)
    .filter(word => !FILLER_WORDS.has(word.toLowerCase()))
    .join(" ");
}

export function applySynonyms(text: string): string[] {
  const variations = [text];
  const lowerText = text.toLowerCase();
  
  for (const [a, b] of SYNONYMS) {
    if (lowerText.includes(a)) {
      variations.push(text.replace(new RegExp(a, "gi"), b));
    }
    if (lowerText.includes(b)) {
      variations.push(text.replace(new RegExp(b, "gi"), a));
    }
  }
  
  return Array.from(new Set(variations));
}

export function singularize(word: string): string {
  if (word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.endsWith("es") && !word.endsWith("ses")) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

export function normalizeSpeechText(text: string): string {
  let result = text.toLowerCase().trim();
  result = result.replace(/[^\w\s\/\-\.]/g, "");
  result = result.replace(/-/g, " ");
  result = result.replace(/\s+/g, " ");
  result = replaceSpokenNumbers(result);
  result = normalizeWireGauge(result);
  result = standardizeUnits(result);
  result = removeFillers(result);
  return result.trim();
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s\-]+/)
    .filter(t => t.length > 0)
    .map(t => singularize(t.replace(/[^\w\/]/g, "")))
    .filter(t => t.length > 0 && !FILLER_WORDS.has(t));
}

export function generateQueryVariants(rawText: string): string[] {
  const variants: string[] = [rawText.toLowerCase()];
  
  const normalized = normalizeSpeechText(rawText);
  variants.push(normalized);
  
  const synonymVariants = applySynonyms(normalized);
  for (const sv of synonymVariants) {
    variants.push(sv);
  }
  
  const noSpaceGauge = normalized.replace(/(\d+)\/(\d+)/g, "$1$2");
  if (noSpaceGauge !== normalized) variants.push(noSpaceGauge);
  
  const spacedGauge = normalized.replace(/(\d+)\/(\d+)/g, "$1 $2");
  if (spacedGauge !== normalized) variants.push(spacedGauge);
  
  return Array.from(new Set(variants));
}

interface ItemAlias {
  itemId: string;
  original: string;
  normalized: string;
  tokens: string[];
}

export function generateItemAliases(item: Item & { folderName?: string; locationName?: string }): ItemAlias[] {
  const aliases: ItemAlias[] = [];
  const sources = [
    item.name,
    item.variantLabel,
    item.groupName,
  ].filter(Boolean) as string[];
  
  for (const source of sources) {
    const normalized = normalizeSpeechText(source);
    const tokens = tokenize(normalized);
    
    aliases.push({
      itemId: item.id,
      original: source,
      normalized,
      tokens,
    });
    
    for (const synVariant of applySynonyms(normalized)) {
      if (synVariant !== normalized) {
        aliases.push({
          itemId: item.id,
          original: source,
          normalized: synVariant,
          tokens: tokenize(synVariant),
        });
      }
    }
    
    const gaugeSpaced = normalized.replace(/(\d+)\/(\d+)/g, "$1 $2");
    if (gaugeSpaced !== normalized) {
      aliases.push({
        itemId: item.id,
        original: source,
        normalized: gaugeSpaced,
        tokens: tokenize(gaugeSpaced),
      });
    }
  }
  
  return aliases;
}

function levenshtein(a: string, b: string): number {
  const matrix: number[][] = [];
  
  for (let i = 0; i <= b.length; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= a.length; j++) {
    matrix[0][j] = j;
  }
  
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        );
      }
    }
  }
  
  return matrix[b.length][a.length];
}

function stringSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  const distance = levenshtein(a, b);
  return 1 - distance / maxLen;
}

function tokenOverlapScore(queryTokens: string[], itemTokens: string[]): number {
  if (queryTokens.length === 0 || itemTokens.length === 0) return 0;
  
  let matches = 0;
  for (const qt of queryTokens) {
    for (const it of itemTokens) {
      if (qt === it) {
        matches++;
        break;
      }
      if (qt.length > 2 && it.length > 2) {
        if (it.includes(qt) || qt.includes(it)) {
          matches += 0.8;
          break;
        }
        if (stringSimilarity(qt, it) > 0.85) {
          matches += 0.7;
          break;
        }
      }
    }
  }
  
  const precision = matches / queryTokens.length;
  const recall = matches / itemTokens.length;
  if (precision + recall === 0) return 0;
  return 2 * (precision * recall) / (precision + recall);
}

export interface MatchCandidate {
  id: string;
  label: string;
  folderId: string;
  folderName: string;
  folderSlug: string;
  locationName: string;
  locationSlug: string;
  quantity: number;
  category: "device" | "equipment" | "consumable" | "wire";
  consumableStatus: "filled" | "good" | "mid" | "low" | "empty" | "ordered" | null;
  score: number;
  matchStage: string;
  matchedVariant?: string;
}

export function resolveAliases(rawItemText: string, aliases: VoiceAlias[]): string[] {
  if (!aliases || aliases.length === 0) return [rawItemText];

  const normalizedInput = normalizeSpeechText(rawItemText);
  const results: string[] = [rawItemText];

  for (const alias of aliases) {
    const normalizedAlias = normalizeSpeechText(alias.spokenName);
    if (normalizedInput === normalizedAlias || rawItemText.toLowerCase().trim() === alias.spokenName.toLowerCase().trim()) {
      results.unshift(alias.canonicalName);
    } else if (stringSimilarity(normalizedInput, normalizedAlias) > 0.85) {
      results.push(alias.canonicalName);
    }
  }

  return Array.from(new Set(results));
}

export function matchItems(
  rawItemText: string,
  items: (Item & { folderName: string; locationName: string })[],
  voiceAliasList?: VoiceAlias[]
): MatchCandidate[] {
  if (!rawItemText || items.length === 0) return [];

  const searchTexts = voiceAliasList && voiceAliasList.length > 0
    ? resolveAliases(rawItemText, voiceAliasList)
    : [rawItemText];

  const candidates: MatchCandidate[] = [];
  const seenIds = new Set<string>();

  for (const searchText of searchTexts) {
    const queryVariants = generateQueryVariants(searchText);
    const queryTokens = tokenize(normalizeSpeechText(searchText));

    for (const item of items) {
      if (seenIds.has(item.id)) continue;

      const itemAliases = generateItemAliases(item);
      let bestScore = 0;
      let bestStage = "";
      let bestVariant = "";

      for (const variant of queryVariants) {
        for (const alias of itemAliases) {
          if (variant === alias.normalized) {
            bestScore = 1.0;
            bestStage = searchText !== rawItemText ? "alias_exact" : "exact";
            bestVariant = variant;
            break;
          }
        }
        if (bestScore === 1.0) break;
      }

      if (bestScore < 1.0) {
        for (const alias of itemAliases) {
          const score = tokenOverlapScore(queryTokens, alias.tokens);
          if (score > bestScore) {
            bestScore = score;
            bestStage = searchText !== rawItemText ? "alias_token" : "token_overlap";
            bestVariant = alias.normalized;
          }
        }
      }

      if (bestScore < 0.5) {
        for (const variant of queryVariants) {
          for (const alias of itemAliases) {
            const score = stringSimilarity(variant, alias.normalized);
            if (score > bestScore) {
              bestScore = score;
              bestStage = searchText !== rawItemText ? "alias_fuzzy" : "fuzzy";
              bestVariant = alias.normalized;
            }
          }
        }
      }

      if (bestScore >= 0.4) {
        seenIds.add(item.id);
        candidates.push({
          id: item.id,
          label: item.name + (item.variantLabel ? ` (${item.variantLabel})` : ""),
          folderId: item.folderId,
          folderName: item.folderName || "",
          folderSlug: (item as any).folderSlug || "",
          locationName: item.locationName || "",
          locationSlug: (item as any).locationSlug || "",
          quantity: item.quantity ?? 0,
          category: item.category,
          consumableStatus: item.consumableStatus || null,
          score: bestScore,
          matchStage: bestStage,
          matchedVariant: bestVariant,
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  return candidates.slice(0, 10);
}
