import { storage } from "./storage";
import { isFeatureEnabled } from "./feature-settings";

function tokenize(str: string): string[] {
  return str.toLowerCase().replace(/[^a-z0-9]/g, " ").split(/\s+/).filter(token => token.length > 1);
}

function fuzzyMatchScore(itemName: string, manualName: string): number {
  const itemTokens = tokenize(itemName);
  const manualTokens = tokenize(manualName);
  if (itemTokens.length === 0 || manualTokens.length === 0) return 0;

  let itemHits = 0;
  for (const token of itemTokens) {
    if (manualTokens.some(manualToken => manualToken === token || manualToken.includes(token) || token.includes(manualToken))) {
      itemHits++;
    }
  }

  let manualHits = 0;
  for (const token of manualTokens) {
    if (itemTokens.some(itemToken => itemToken === token || itemToken.includes(token) || token.includes(itemToken))) {
      manualHits++;
    }
  }

  const manualCoverage = manualHits / manualTokens.length;
  const itemCoverage = itemHits / itemTokens.length;
  return Math.max(
    manualCoverage * 0.7 + itemCoverage * 0.3,
    itemHits / Math.max(itemTokens.length, manualTokens.length),
  );
}

const MANUAL_MATCH_THRESHOLD = 0.4;

export async function autoMatchManualsForItems(
  itemsList: Array<{ id: string; itemName: string | null; brand?: string | null; modelPartSku?: string | null }>,
): Promise<void> {
  if (!(await isFeatureEnabled("manual_matching"))) return;
  const allManuals = await storage.getProductManuals();
  if (allManuals.length === 0) return;

  for (const item of itemsList) {
    const searchName = [item.itemName, item.brand, item.modelPartSku].filter(Boolean).join(" ");
    if (!searchName.trim()) continue;

    const existingLinks = await storage.getItemManuals(item.id);
    const scoredManuals: Array<{ manual: typeof allManuals[0]; score: number }> = [];
    for (const manual of allManuals) {
      const score = fuzzyMatchScore(searchName, manual.name);
      if (score >= MANUAL_MATCH_THRESHOLD) scoredManuals.push({ manual, score });
    }
    scoredManuals.sort((a, b) => b.score - a.score);
    const bestMatches = scoredManuals.slice(0, 3);

    const autoLinked = existingLinks.filter(link => link.matchScore !== null);
    const manuallyLinked = existingLinks.filter(link => link.matchScore === null);
    const manuallyLinkedIds = new Set(manuallyLinked.map(link => link.manualId));

    for (const old of autoLinked) {
      if (!bestMatches.some(match => match.manual.id === old.manualId)) {
        await storage.unlinkItemManual(old.id);
      }
    }

    for (const { manual, score } of bestMatches) {
      if (manuallyLinkedIds.has(manual.id)) continue;
      if (autoLinked.some(link => link.manualId === manual.id)) continue;
      await storage.linkItemManual(item.id, manual.id, Math.round(score * 100));
    }
  }
}

export async function autoMatchImportedProjects(
  importedProjects: Array<{ id: string }>,
): Promise<void> {
  for (const project of importedProjects) {
    const importedItems = await storage.getItemsByProject(project.id);
    await autoMatchManualsForItems(importedItems.map(item => ({
      id: item.id,
      itemName: item.itemName,
      brand: item.brand,
      modelPartSku: item.modelPartSku,
    })));
  }
}
