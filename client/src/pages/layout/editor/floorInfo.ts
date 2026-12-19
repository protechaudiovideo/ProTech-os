import type { Floor, PlanFileInfo } from '@shared/layout/types';
import type { FloorContext } from './roomLayout';

type Level = FloorContext['level'];

const titles: [string, RegExp][] = [
  ['Basement', /\b(?:basement|bsmt|cellar|lower level|lower floor)\b/],
];
const levels = [
  ['First', 'one', '1st|ground|main'], ['Second', 'two', '2nd|upper'],
  ['Third', 'three', '3rd'], ['Fourth', 'four', '4th'], ['Fifth', 'five', '5th'],
  ['Sixth', 'six', '6th'], ['Seventh', 'seven', '7th'], ['Eighth', 'eight', '8th'], ['Ninth', 'nine', '9th'],
];
for (const [i, [word, cardinal, alias]] of levels.entries()) {
  const pattern = `(?:${word}|${alias}) (?:floor|fl|flr|level)|(?:floor|level) (?:0?${i + 1}|${cardinal})`;
  titles.push([word + ' Floor', new RegExp('\\b(?:' + pattern + ')\\b', 'i')]);
}
const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function explicitFloorName(name: string) {
  const named = clean(name.replace(/ \(\d+\)$/, ''));
  if (/^(first|1st|main)$/.test(named)) return 'First Floor';
  if (/^(second|2nd)$/.test(named)) return 'Second Floor';
  const matches = titles.filter(([, re]) => re.test(named));
  if (matches.length === 1 && !/\bpage \d+$/.test(named)) return matches[0]![0];
}

// A sheet title is stronger evidence than a room stamp like "BASEMENT".
// Elevations and combined sheets with conflicting titles remain unclassified.
export function sheetFloorName(lines: string[]) {
  const plans = new Set<string>();
  const standalone = new Set<string>();
  for (const line of lines) {
    const text = clean(line);
    if (/\b(see|to|from|above|below|elevation|section|stairs?|area|sf|sq|detail)\b/.test(text)) continue;
    for (const [name, re] of titles) {
      if (!re.test(text)) continue;
      if (/\bplan\b/.test(text)) plans.add(name);
      else if (text === text.match(re)?.[0]) standalone.add(name);
    }
  }
  const found = plans.size ? plans : standalone;
  return found.size === 1 ? [...found][0] : undefined;
}

export function detectLevel(name: string, lines: string[] = []): Level {
  // Floor N is a generic import label. Its sequence number says nothing about
  // the physical level for automated placement and whole-home calculations.
  const explicit = /^Floor [1-9]\d*$/.test(name) ? undefined : explicitFloorName(name);
  switch (explicit ?? sheetFloorName(lines)) {
    case 'Basement': return 'basement';
    case 'First Floor': return 'first';
    case 'Second Floor': return 'second';
    case undefined: return 'unknown';
    default: return 'other';
  }
}

/** Reserve detected levels before allocating generic labels to scans. */
export function floorNames(detected: (string | undefined)[], existing: Floor[] = []) {
  const used = new Set(existing.map(f => clean(f.name)));
  const reserved = new Set([...existing.map(f => explicitFloorName(f.name)), ...detected]);
  let next = 1;
  return detected.map(title => {
    let name = title;
    if (name) {
      let copy = 2;
      while (used.has(clean(name))) name = title + ' (' + copy++ + ')';
    } else {
      while (used.has('floor ' + next) || (next <= levels.length && reserved.has(levels[next - 1][0] + ' Floor'))) next++;
      name = 'Floor ' + next++;
    }
    used.add(clean(name));
    return name;
  });
}

export function isImportedFloorName(floor: Floor, file?: PlanFileInfo) {
  if (!file || file.id !== floor.fileId) return false;
  const base = file.name.replace(/\.pdf$/i, '').replace(/_+/g, ' ').trim();
  return floor.name === (file.pageCount === 1 ? base : base + ' – page ' + (floor.pageIndex + 1));
}

/** Only replace exact filename defaults from the old uploader. */
export function simplifyImportedFloors(floors: Floor[], files: PlanFileInfo[]) {
  const defaults = floors.filter(f => isImportedFloorName(f, files.find(file => file.id === f.fileId)));
  if (!defaults.length) return floors;
  const names = floorNames(defaults.map(f => explicitFloorName(f.name)), floors.filter(f => !defaults.includes(f)));
  return floors.map(f => {
    const index = defaults.indexOf(f);
    return index < 0 ? f : { ...f, name: names[index]! };
  });
}

export const footprint = (name: string) => /^(?:exterior|house outline|footprint|exterior footprint|building footprint)$/i.test(name.trim());
