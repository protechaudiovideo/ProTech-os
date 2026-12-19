import type { PDFPageProxy } from 'pdfjs-dist';

// x runs along the type baseline, y runs up. Group spatially rather than assuming
// PDF content order, as CAD exports can paint individual letters out of order.
export type Run = { left: number; right: number; y: number; height: number; text: string; lineGap?: number };
export const mid = (r: Run) => (r.left + r.right) / 2;

function collectLines(parts: Run[]) {
  const lines: Run[] = [];
  parts.sort((a, b) => b.y - a.y);
  for (let i = 0; i < parts.length;) {
    const first = parts[i]!;
    let end = i + 1;
    while (end < parts.length && first.y - parts[end]!.y < first.height * 0.2) end++;
    let line: Run | undefined;
    for (const part of parts.slice(i, end).sort((a, b) => a.left - b.left)) {
      const gap = line ? part.left - line.right : Infinity;
      if (line && gap >= -0.15 * line.height && gap <= line.height &&
          Math.abs(part.height - line.height) < line.height * 0.3) {
        line.right = part.right;
        line.text += (gap > line.height * 0.2 ? ' ' : '') + part.text;
      } else {
        line = part;
        lines.push(line);
      }
    }
    i = end;
  }
  return lines;
}

export async function sheetLines(page: PDFPageProxy) {
  const { items } = await page.getTextContent();
  const groups = new Map<number, Run[]>();
  for (const item of items) {
    if (!('str' in item) || !item.str.trim() || !(item.width > 0 && item.height > 0)) continue;
    const [a, b, , , x, y] = item.transform;
    const angle = Math.round(Math.atan2(b, a) * 180 / Math.PI);
    const u = Math.cos(angle * Math.PI / 180), v = Math.sin(angle * Math.PI / 180);
    const left = x * u + y * v;
    if (!groups.has(angle)) groups.set(angle, []);
    groups.get(angle)!.push({ left, right: left + item.width, y: y * u - x * v, height: item.height, text: item.str });
  }

  for (const [angle, parts] of groups) groups.set(angle, collectLines(parts));
  return groups;
}
