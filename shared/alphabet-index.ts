/** Keep page boundaries and the client-side letter rail in the same order. */
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export function nameLetter(name: string): string {
  const first = name.trimStart().normalize('NFKD').charAt(0).toUpperCase().charAt(0);
  return /^[A-Z]$/.test(first) ? first : '#';
}

export function compareNames(a: string, b: string): number {
  const first = nameLetter(a);
  const second = nameLetter(b);
  if (first === second) return collator.compare(a.trim(), b.trim());
  if (first === '#') return 1;
  if (second === '#') return -1;
  return first < second ? -1 : 1;
}

export function letterOffsets(names: readonly string[]): Record<string, number> {
  const offsets: Record<string, number> = {};
  names.forEach((name, index) => { offsets[nameLetter(name)] ??= index; });
  return offsets;
}
