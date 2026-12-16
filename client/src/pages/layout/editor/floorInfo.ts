import type { FloorContext } from './roomLayout';

type Level = FloorContext['level'];

const titles: [Level, RegExp][] = [
  ['basement', /\b(?:basement|bsmt|cellar|lower level)\b/],
  ['first', /\b(?:(?:first|1st|ground|main) (?:floor|fl|level)|(?:level|floor) 0?1)\b/],
  ['second', /\b(?:(?:second|2nd|upper) (?:floor|fl|level)|(?:level|floor) 0?2)\b/],
  ['other', /\b(?:(?:third|3rd|4th|fourth) (?:floor|level)|(?:floor|level) 0?[3-9])\b/],
];
const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Page numbers are not floor numbers. Multiple titles are common on elevations
// and combined sheets. Leave those for the designer to identify.
export function detectLevel(name: string, lines: string[] = []): Level {
  const named = clean(name);
  const exact: Record<string, Level> = { first: 'first', '1st': 'first', main: 'first', second: 'second', '2nd': 'second' };
  if (Object.hasOwn(exact, named)) return exact[named]!;
  const explicit = titles.filter(([, re]) => re.test(named));
  if (explicit.length === 1 && !/\bpage \d+$/.test(named)) return explicit[0]![0];
  const found = new Set<Level>();
  for (const line of lines) {
    const text = clean(line);
    if (/\b(see|to|from|above|below|elevation|section|stairs?|area|sf|sq|detail)\b/.test(text)) continue;
    for (const [level, re] of titles) {
      if (re.test(text) && (text.includes('plan') || text === text.match(re)?.[0])) found.add(level);
    }
  }
  return found.size === 1 ? [...found][0]! : 'unknown';
}

export const footprint = (name: string) => /^(?:exterior|house outline|footprint|exterior footprint|building footprint)$/i.test(name.trim());
