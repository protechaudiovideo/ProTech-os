// The drawing is measured in displayed PDF points, regardless of render zoom.
// Require explicit units. Dimension strings and page numbers are not scales.
export function printedScale(lines: string[]): number | undefined {
  const scales = new Set<number>();
  const fractions: Record<string, string> = { '¼': '1/4', '½': '1/2', '¾': '3/4', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' };
  for (const raw of lines) {
    const line = raw.toLowerCase().replace(/[¼½¾⅛⅜⅝⅞]/g, f => fractions[f]!)
      .replace(/[”″“]/g, '"').replace(/[’′‘]/g, "'").replace(/[⁄∕]/g, '/').replace(/[–−]/g, '-')
      .replace(/\s+/g, ' ').trim();
    if (/\b(?:nts|not to scale|as (?:shown|noted)|varies)\b/.test(line)) {
      if (/^((drawing )?scale\s*:?\s*)?(nts|not to scale|as shown|as noted|varies)\.?$/.test(line)) return;
      continue;
    }
    const ratio = /^(?:scale\s*:?\s*)?1\s*:\s*(\d{2,3})(?:\.0+)?$/.exec(line);
    if (ratio) scales.add(864 / Number(ratio[1]));
    for (const match of line.matchAll(/(?:^|[^\d./-])(\d{1,2}(?:\.\d+)?|\.\d+)(?:\s*\/\s*(\d{1,3}))?\s*(?:"|in(?:ches)?\.?)\s*=\s*(\d{1,2})\s*(?:'|ft\.?|feet)(?:\s*-?\s*(\d+(?:\.\d+)?)\s*")?/g)) {
      const inches = Number(match[1]) / Number(match[2] ?? 1);
      const feet = Number(match[3]) + Number(match[4] ?? 0) / 12;
      if (feet > 0 && inches > 0) scales.add(72 * inches / feet);
    }
  }
  const [scale] = scales;
  return scales.size === 1 && scale >= 1 && scale <= 108 ? scale : undefined;
}
