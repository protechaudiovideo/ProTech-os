import type { Pt } from './types';

type Span = [number, number];
type Box = { x: number; y: number; width: number; height: number };

// Intersect sorted runs of clear floor space across successive horizontal strips.
function intersect(a: Span[], b: Span[]) {
  const out: Span[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    const left = Math.max(a[i][0], b[j][0]), right = Math.min(a[i][1], b[j][1]);
    if (left < right) out.push([left, right]);
    if (a[i][1] < b[j][1]) i++;
    else j++;
  }
  return out;
}

/** Find the largest usable interior rectangles once per outline, independent
 * of zoom. A strip ends at every corner, so each side is linear throughout
 * and using the innermost endpoint keeps even angled walls clear. */
export function roomBoxes(points: Pt[]): Box[] {
  if (points.length < 3) return [];
  const ys = points.map(p => p[1]);
  const top = Math.min(...ys), bottom = Math.max(...ys);
  const cuts = new Set(ys);
  // Subdivide long diagonals so triangles have usable interior strips too.
  if (points.some(([x, y], i) => {
    const next = points[(i + 1) % points.length];
    return x !== next[0] && y !== next[1];
  })) {
    for (let i = 1; i < 20; i++) cuts.add(top + (bottom - top) * i / 20);
  }
  const levels = [...cuts].sort((a, b) => a - b);
  const strips = levels.slice(1).map((hi, i) => {
    const lo = levels[i];
    const crossings: Span[] = [];
    for (let j = 0; j < points.length; j++) {
      const [x, y] = points[j], [u, v] = points[(j + 1) % points.length];
      if (Math.min(y, v) > lo || Math.max(y, v) < hi) continue;
      const slope = (u - x) / (v - y);
      crossings.push([x + slope * (lo - y), x + slope * (hi - y)]);
    }
    crossings.sort((a, b) => a[0] + a[1] - b[0] - b[1]);
    const runs: Span[] = [];
    for (let j = 1; j < crossings.length; j += 2) {
      const left = Math.max(...crossings[j - 1]), right = Math.min(...crossings[j]);
      if (left < right) runs.push([left, right]);
    }
    return runs;
  });
  // Only keep boxes which offer more width or height than another choice.
  let boxes: Box[] = [];
  for (let i = 0; i < strips.length; i++) {
    let runs = strips[i];
    for (let j = i; j < strips.length && runs.length; j++) {
      if (j > i) runs = intersect(runs, strips[j]);
      const height = levels[j + 1] - levels[i];
      for (const [left, right] of runs) {
        const width = right - left;
        if (boxes.some(b => b.width >= width && b.height >= height)) continue;
        boxes = boxes.filter(b => b.width > width || b.height > height);
        boxes.push({ x: (left + right) / 2, y: levels[i] + height / 2, width, height });
      }
    }
  }
  return boxes.sort((a, b) => b.width * b.height - a.width * a.height);
}

export function fitRoomName(boxes: Box[], name: string, size: number, measure: (s: string) => number,
  markers: { x: number; y: number; radius: number }[] = []) {
  if (!name.trim()) return null;
  const words = name.trim().split(/\s+/);
  const leading = 1.18 * size;
  for (const box of boxes) {
    const width = box.width - size * 0.65;
    const lines: string[] = [];
    for (const word of words) {
      const last = lines.at(-1);
      if (last && measure(last + ' ' + word) <= width) lines[lines.length - 1] += ' ' + word;
      else lines.push(word);
    }
    // Keep the room number with the preceding word when wrapping a name.
    if (lines.length > 1 && /^\d+$/.test(lines.at(-1)!)) {
      const previous = lines.at(-2)!;
      const split = previous.lastIndexOf(' ');
      const tail = previous.slice(split + 1) + ' ' + lines.at(-1);
      if (split > 0 && measure(tail) <= width) lines.splice(-2, 2, previous.slice(0, split), tail);
    }
    if (lines.length * leading + size * 0.35 > box.height || lines.some(line => measure(line) > width)) continue;
    const w = Math.max(...lines.map(measure)) + size * 0.48;
    const h = lines.length * leading + size * 0.2;
    // Keep the label centered horizontally. Move only as far as necessary
    // above or below an icon, never outside the tested rectangle.
    const blocked = markers.filter(m => Math.abs(m.x - box.x) < w / 2 + m.radius &&
      Math.abs(m.y - box.y) < box.height / 2 + m.radius);
    const candidates = [box.y, ...blocked.flatMap(m => [m.y - m.radius - h / 2, m.y + m.radius + h / 2])];
    candidates.sort((a, b) => Math.abs(a - box.y) - Math.abs(b - box.y));
    const y = candidates.find(c => Math.abs(c - box.y) <= (box.height - h) / 2 &&
      blocked.every(m => Math.abs(m.y - c) + 1e-6 >= h / 2 + m.radius));
    if (y !== undefined) return { x: box.x, y, lines, leading, w, h };
  }
  return null;
}
